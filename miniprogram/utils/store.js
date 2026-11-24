// 田祖记 · 本地数据仓库
// 离线优先：所有读写都先落本地 Storage（弱网/无网可用），再由 sync.js 在联网时备份云端。
//
// 数据结构
// db = {
//   ver, updatedAt,
//   plots:   [{ id, name, area, lat, lng, address, createdAt }],
//   seasons: [{ id, plotId, crop, variety(品种，选填), sowDate, seedRate, tillage, status:'growing'|'done', harvestDate, yieldJin, harvestNote, createdAt }],
//   costs:   [{ id, dir:'out'|'in'(缺省=out), seasonId(兼容), allocations:[{seasonId, amount}], date, cat, sub, amount(=分摊合计), people, unitPrice, note, logId,
//               debt:{ party, dueDate, dueTag, settled, settledAt, paidAmount }, attachments:[{name,localPath,fileID,size}], audit:[{at,action,from,to,src}], deletedAt, createdAt }],
//   logs:    [{ id, seasonId, date, ops:[], text, growth, pest, machine, areaMu, materials:[{type,name,rate,unit}], moisture, fertName/fertRate(旧字段兼容), createdAt }],
//   weather: { [plotId]: { [date]: { t, p, wind, src:'api'|'manual' } } },
//   tasks:   [{ id(=seasonId#ruleKey 或随机), seasonId, plotId, key, source:'stage'|'weather'|'record'|'user'|'advice', title, why[], steps[], ref, ops[], matType, target,
//              dueStart, dueEnd, userDue, status:'open'|'done'|'dismissed'|'expired', logId, doneAt, reason }]   // 农事参谋任务
//   memory:  [{ id, text, plotId, seasonId, kind:'note'|'suppress', ruleKey, source:'对话'|'校准' }]              // 参谋记住的
//   seasons[i].stageCalib: { stage, date, gddAt }                                                              // 生育期校准
//   tags:    { cost: { [catKey]: ['种子', ...] }, income: ['卖粮', ...], log: [{ name, color, costCat, costSub }], logStock: true,
//              templates: [{ id, name, cat, sub, dir, mode:'fixed'|'perMu'|'perDay'|'perJin'|'perMuPrice', unitPrice, amount, people, split:'current'|'area'|'even', note }],
//              stock: [{ id, name, unit, onHand, warnAt, lastPrice, updatedAt }],          // 农资/粮食库存
//              stockInit: true,                                                            // 是否已设过期初（未设时暂不自动扣减）
//              recurring: [{ id, name, cat, sub, dir, mode, unitPrice, amount, freq:'week'|'month'|'quarter'|'year', day, dueTag, startAt, endAt, installment, lastFiredAt, enabled }] }   // 用户自定义类型 + 常用账 + 库存 + 周期账
//   costs[i].deletedAt / logs[i].deletedAt：软删（进回收站），30 天后本机清理
//   costs[i].calc: { mode, unitPrice, mu, people } | undefined   // 金额怎么算出来的（仅展示/回填，落账以 allocations 为准）
//   costs[i].expr: '320+180+95' | undefined                     // 键盘连加表达式
// }
//
// 同步契约：每次变更（upsert/remove/天气/标签）都会把 {col, op, id} 追加进 outbox 队列
// （Storage key: guyuji_outbox，崩溃不丢），sync.js 消费该队列逐条同步到云端对应集合。
// 删除采用墓碑机制：本地物理清除 + outbox 里的 remove 条目广播到云端。
const U = require('./util.js');
const C = require('./const.js');
const auth = require('./auth.js');
const businessDomain = require('./business-domain.js');
const startupTrace = require('./startup-trace.js');
const KEY = 'guyuji_db_v1';
const OUTBOX_KEY = 'guyuji_outbox';

let cache = null;
let persisted = null;
let storageFailed = false;
let cacheOwner = null;
let domainCommit = false;

function account() { return wx.getStorageSync('guyuji_openid') || ''; }
function accountError() { const error = new Error('account_changed'); error.code = 'account_changed'; return error; }
function hasLocal(data) {
  if (!data) return false;
  if (['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].some(name => (data[name] || []).length)) return true;
  if (Object.keys(data.weather || {}).some(key => Object.keys(data.weather[key] || {}).length)) return true;
  if ((data._outbox || []).length || (data._commandJournal || []).some(entry => entry.status !== 'cloudApplied') || (data._sync && ((data._sync.dead || []).length || (data._sync.conflicts || []).length))) return true;
  const normalized = migrate(copy(Object.assign(empty(), data)), true);
  return tagFields(migrate(empty(), true).tags, normalized.tags).length > 0;
}
function ledgerState() {
  const saved = copy(wx.getStorageSync(KEY));
  if (saved && saved._ledgerVersion === 2) {
    if (!saved.accounts || typeof saved.accounts !== 'object' || Array.isArray(saved.accounts)) throw new Error('Invalid local ledger');
    return saved;
  }
  if (saved && saved._ledgerVersion !== undefined) throw new Error('Unsupported local ledger');
  const ledger = { _ledgerVersion: 2, accounts: {}, guest: null, legacy: null, archives: [] };
  const old = saved || {};
  if (!Array.isArray(old._outbox)) old._outbox = copy(wx.getStorageSync(OUTBOX_KEY) || []);
  syncState(old);
  if (!old._sync.dead.length && !old._sync.migratedDead) old._sync.dead = copy(wx.getStorageSync('guyuji_deadletter') || []);
  if (typeof old._owner === 'string' && old._owner) ledger.accounts[old._owner] = old;
  else if (saved || hasLocal(old)) ledger.legacy = old;
  return ledger;
}
function prepare(data, owner) {
  const next = copy(Object.assign(empty(), data || {}));
  next._owner = owner;
  if (!Array.isArray(next._outbox)) next._outbox = [];
  syncState(next);
  next._sync.migratedDead = true;
  next._outbox.concat(next._sync.dead).forEach(entry => {
    if (!entry.version) entry.version = U.uid('legacy');
    if (entry.data === undefined) entry.data = copy(recordOf(next, entry.col, entry.id)) || null;
  });
  return migrate(next);
}
function writeLedger(ledger) {
  try { wx.setStorageSync(KEY, ledger); }
  catch (error) {
    storageFailed = true;
    require('./diagnostics.js').report('local.save', error);
    try { wx.setStorageSync('guyuji_storage_err', 1); } catch (ignored) {}
    throw error;
  }
}
function commit(data, owner) {
  auth.requireSession();
  if (account() !== owner) throw accountError();
  const ledger = ledgerState();
  if (owner) ledger.accounts[owner] = copy(data);
  else ledger.guest = copy(data);
  writeLedger(ledger);
}
function sources(ledger) {
  const result = [];
  if (ledger.legacy && !ledger.legacyClaim && hasLocal(ledger.legacy)) result.push({ key: 'legacy', data: ledger.legacy });
  if (hasLocal(ledger.guest)) result.push({ key: 'guest', data: ledger.guest });
  return result;
}
function localSources() {
  auth.requireSession();
  const reviewed = db()._localReviewed || [];
  return sources(ledgerState()).map(item => ({ key: item.key, owner: item.data._owner || item.data.ownerOpenid || item.data.openid || '', version: item.key + ':' + (item.data.updatedAt || 0), updatedAt: item.data.updatedAt || 0, schemaVersion: item.data.ver || 1, kept: reviewed.includes(item.key + ':' + (item.data.updatedAt || 0)), plots: (item.data.plots || []).length, seasons: (item.data.seasons || []).length, costs: (item.data.costs || []).length, logs: (item.data.logs || []).length, pending: (item.data._outbox || []).length + (item.data._sync && item.data._sync.dead || []).length }));
}
function ownershipPending() {
  if (!account()) return false;
  const reviewed = db()._localReviewed || [];
  return localSources().some(item => !reviewed.includes(item.version));
}
function keepLocal(owner, key) {
  if (!owner || account() !== owner) throw accountError();
  const next = copy(db());
  next._localReviewed = Array.from(new Set((next._localReviewed || []).concat(localSources().filter(item => !key || item.key === key).map(item => item.version))));
  commit(next, owner);
  cache = next;
  persisted = copy(next);
  clearStorageError();
}
function claimLocal(key, owner, expectedVersion) {
  auth.requireSession();
  if (!owner || account() !== owner) throw accountError();
  const ledger = ledgerState();
  const source = sources(ledger).find(item => item.key === key);
  if (!source) throw new Error('local_source_changed');
  if (expectedVersion && expectedVersion !== key + ':' + (source.data.updatedAt || 0)) throw new Error('local_source_changed');
  if (hasLocal(db())) throw new Error('local_import_conflict');
  const next = prepare(source.data, owner);
  delete next._localReviewed;
  next._sync.pullAt = {};
  next._sync.reconcileAt = {};
  next._sync.pullErrors = {};
  next._sync.syncedAt = 0;
  delete next._sync.tagsDocId;
  const baseline = prepare(empty(), owner);
  ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].forEach(name => next[name].forEach(record => enqueue(next, name, 'upsert', record.id, baseline)));
  Object.keys(next.weather).forEach(plotId => Object.keys(next.weather[plotId]).forEach(date => enqueue(next, 'weather', 'upsert', weatherId(plotId, date), baseline)));
  if (tagFields(baseline.tags, next.tags).length) enqueue(next, 'tags', 'upsert', 'tags', baseline);
  if (key === 'legacy') ledger.legacyClaim = { owner, at: Date.now() };
  else {
    if (!Array.isArray(ledger.archives)) ledger.archives = [];
    ledger.archives.push({ source: key, owner, at: Date.now(), data: copy(source.data) });
    ledger.guest = null;
  }
  ledger.accounts[owner] = copy(next);
  writeLedger(ledger);
  cache = next;
  cacheOwner = owner;
  persisted = copy(next);
  clearStorageError();
}
function readLocalSource(key) {
  auth.requireSession();
  const source = sources(ledgerState()).find(item => item.key === key);
  if (!source) throw new Error('local_source_changed');
  return copy(source.data);
}
function importContent(value, omitId = false) {
  if (Array.isArray(value)) return value.map(importContent);
  if (!value || typeof value !== 'object') return value;
  const result = {};
  Object.keys(value).sort().forEach(key => {
    if (!(omitId && key === 'id') && !['_id', '_openid', '_owner', 'createdAt', 'updatedAt', 'syncRevision', 'audit', 'localPath', 'uploadFailed'].includes(key)) result[key] = importContent(value[key]);
  });
  return result;
}
function previewLocalSource(key, owner) {
  auth.requireSession();
  if (account() !== owner) throw accountError();
  const source = sources(ledgerState()).find(item => item.key === key);
  if (!source) throw new Error('local_source_changed');
  const incoming = prepare(source.data, owner), current = db();
  const rows = [], conflicts = [];
  function add(col, id, local, old) {
    // Old tombstones and deletion queues never become current-account deletions.
    if (local && local.deletedAt) return;
    if (old !== undefined && same(importContent(local), importContent(old))) return;
    const row = { key: col + ':' + id, col, id, source: copy(local), current: copy(old) };
    rows.push(row);
    if (old !== undefined) { row.reason = 'same_id'; conflicts.push(row); }
    else if (['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].includes(col)) {
      const duplicate = current[col].find(record => !record.deletedAt && same(importContent(record, true), importContent(local, true)));
      if (duplicate) { row.reason = 'duplicate'; row.duplicateId = duplicate.id; row.current = copy(duplicate); conflicts.push(row); }
    }
  }
  ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].forEach(col => incoming[col].forEach(record => add(col, record.id, record, recordOf(current, col, record.id))));
  Object.keys(incoming.weather).forEach(plot => Object.keys(incoming.weather[plot]).forEach(date => {
    const id = weatherId(plot, date); add('weather', id, incoming.weather[plot][date], recordOf(current, 'weather', id));
  }));
  const defaults = prepare(empty(), owner).tags;
  tagFields(defaults, incoming.tags).forEach(field => add('tags', field, incoming.tags[field], current.tags[field]));
  return { key, owner, version: key + ':' + (source.data.updatedAt || 0), snapshot: JSON.stringify(current), sourceSnapshot: JSON.stringify(source.data), rows, conflicts };
}
function mergeLocalSource(preview, choices) {
  auth.requireSession();
  const fresh = previewLocalSource(preview.key, preview.owner);
  if (fresh.snapshot !== preview.snapshot || fresh.sourceSnapshot !== preview.sourceSnapshot) throw new Error('local_source_changed');
  if (fresh.conflicts.some(row => !['current', 'source'].includes((choices || {})[row.key]))) throw new Error('local_import_conflict');
  const before = copy(db()), next = copy(before), ledger = ledgerState();
  fresh.rows.forEach(row => {
    if ((choices || {})[row.key] === 'current') return;
    if (row.col === 'tags') next.tags[row.id] = copy(row.source);
    else if (row.col === 'weather') {
      const split = row.id.indexOf('@'), plot = row.id.slice(0, split);
      (next.weather[plot] || (next.weather[plot] = {}))[row.id.slice(split + 1)] = copy(row.source);
    } else {
      next[row.col] = next[row.col].filter(item => item.id !== row.id).concat(copy(row.source));
    }
    enqueue(next, row.col, 'upsert', row.col === 'tags' ? 'tags' : row.id, before);
  });
  // Validate the chosen result, not just each source row in isolation.
  const exists = (col, id) => !id || next[col].some(item => item.id === id && !item.deletedAt);
  const changed = fresh.rows.filter(row => (choices || {})[row.key] !== 'current');
  changed.forEach(row => {
    const record = row.source;
    if (row.col === 'tags') return;
    if (row.col === 'weather' && !exists('plots', row.id.slice(0, row.id.indexOf('@')))) throw new Error('local_import_reference');
    if (record.plotId && !exists('plots', record.plotId) || record.seasonId && !exists('seasons', record.seasonId) || record.logId && !exists('logs', record.logId) || (record.allocations || []).some(item => !exists('seasons', item.seasonId))) throw new Error('local_import_reference');
    (record.attachments || []).forEach(item => {
      if (item.fileID && !(row.reason !== 'duplicate' && row.current && row.current.attachments || []).some(existing => existing.fileID === item.fileID)) {
        if (!item.localPath) throw new Error('local_attachment_unavailable');
        const attachment = next.costs.find(cost => cost.id === row.id).attachments.find(value => value.fileID === item.fileID);
        delete attachment.fileID;
      }
    });
  });
  // Enqueue only the validated, account-owned attachment representation.
  changed.filter(row => row.col === 'costs').forEach(row => {
    next._outbox = next._outbox.filter(item => item.col !== 'costs' || item.id !== row.id);
    enqueue(next, row.col, 'upsert', row.id, before);
  });
  next.updatedAt = Math.max(Date.now(), before.updatedAt + 1);
  ledger.archives = ledger.archives || [];
  ledger.archives.push({ source: preview.key, owner: preview.owner, at: Date.now(), data: JSON.parse(fresh.sourceSnapshot), targetBefore: before, choices: copy(choices || {}) });
  if (preview.key === 'legacy') ledger.legacyClaim = { owner: preview.owner, at: Date.now() };
  else ledger.guest = null;
  ledger.accounts[preview.owner] = next;
  writeLedger(ledger);
  cache = next; persisted = copy(next); cacheOwner = preview.owner;
  clearStorageError();
}
function discardAccount(owner) {
  if (!owner || account() !== owner) throw accountError();
  const next = prepare(empty(), owner);
  commit(next, owner);
  cache = next;
  cacheOwner = owner;
  persisted = copy(next);
  clearStorageError();
}

function archiveAccount(owner) {
  if (auth.requireSession(true).openid !== owner) throw accountError();
  const ledger = ledgerState();
  if (ledger.accounts[owner]) {
    ledger.archives = ledger.archives || [];
    ledger.archives.push({ source: 'deleted-account', owner, at: Date.now(), data: copy(ledger.accounts[owner]) });
    delete ledger.accounts[owner];
    writeLedger(ledger);
  }
  cache = null; persisted = null; cacheOwner = null;
}

function copy(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }
function clearStorageError() {
  storageFailed = false;
  try { wx.setStorageSync('guyuji_storage_err', 0); } catch (error) {}
}
function tagFields(left, right) {
  return Array.from(new Set(Object.keys(left || {}).concat(Object.keys(right || {}))))
    .filter(key => key !== 'updatedAt' && key !== 'revision' && !same((left || {})[key], (right || {})[key]));
}
function syncState(data) {
  if (!data._sync) data._sync = {};
  if (!data._sync.dead) data._sync.dead = [];
  if (!data._sync.conflicts) data._sync.conflicts = [];
  if (!data._sync.pullAt) data._sync.pullAt = {};
  if (!data._sync.reconcileAt) data._sync.reconcileAt = {};
  if (!data._sync.pullErrors) data._sync.pullErrors = {};
  return data._sync;
}
function recordOf(data, col, id) {
  if (col === 'tags') return data.tags;
  if (col === 'weather') {
    const split = id.indexOf('@');
    return (data.weather[id.slice(0, split)] || {})[id.slice(split + 1)];
  }
  return (data[col] || []).find(item => item.id === id);
}
function enqueue(data, col, op, id, before) {
  const previous = data._outbox.concat(data._sync.dead).find(entry => entry.col === col && entry.id === id);
  const snapshot = op === 'remove' ? null : copy(recordOf(data, col, id));
  if (previous && previous.op === op && same(previous.data, snapshot)) return;
  const entry = {
    col, op, id, at: Date.now(), version: U.uid('change'),
    base: previous ? previous.base : (copy(recordOf(before, col, id)) || null),
    data: snapshot
  };
  if (col === 'tags') entry.fields = Array.from(new Set((previous && previous.fields || []).concat(tagFields(before.tags, data.tags))));
  data._outbox = data._outbox.filter(item => !(item.col === col && item.id === id)).concat(entry);
  data._sync.dead = data._sync.dead.filter(item => !(item.col === col && item.id === id));
  data._sync.conflicts.filter(item => !item.resolvedAt && item.col === col && item.id === id && item.version !== entry.version).forEach(item => { item.resolvedAt = Date.now(); item.choice = 'superseded'; });
}

function defaultTags() {
  const cost = {};
  C.COST_CATS.forEach(c => { cost[c.key] = c.subs.slice(); });
  return {
    cost, income: C.INCOME_CATS.map(c => c.name), log: C.DEFAULT_LOG_TAGS.map(t => Object.assign({}, t)),
    templates: [], stock: [], stockInit: false, recurring: [], logStock: true,
    accounts: C.DEFAULT_ACCOUNTS.map(a => Object.assign({}, a))
  };
}

// 回收站保留天数
const TRASH_DAYS = 30;

function empty() {
  return { ver: 1, updatedAt: 0, plots: [], seasons: [], costs: [], logs: [], tasks: [], memory: [], weather: {}, tags: defaultTags() };
}

// ---------- outbox（待同步队列） ----------
function outbox() {
  return copy(db()._outbox);
}
// 同一条目的重复变更只保留最新一次（按 col+id 去重）
function notify(col, op, id) {
  save();
  const data = db();
  enqueue(data, col, op, id, persisted || empty());
  save({ silent: true });
}
// 天气记录在云端的确定性 _id（幂等 upsert）
function weatherId(plotId, date) { return plotId + '@' + date; }

function db() {
  if (!['authenticated', 'closing', 'deleted'].includes(auth.state().status)) return prepare(empty(), '');
  const owner = auth.requireView().openid;
  if (cache && cacheOwner === owner) return cache;
  const timing = startupTrace.span('store.db_init');
  const ledger = startupTrace.measure('store.ledger_read', () => ledgerState());
  const data = owner ? ledger.accounts[owner] : ledger.guest;
  if (data && data._owner !== owner) throw accountError();
  cache = startupTrace.measure('store.prepare', () => prepare(data, owner));
  cacheOwner = owner;
  persisted = startupTrace.measure('store.persisted_copy', () => copy(cache));
  startupTrace.dataCounts(cache);
  timing.end();
  return cache;
}

// 结构补齐（本地读取 / 云端恢复 / replaceAll 都走这里）
function migrate(cache, preserveTrash) {
  ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].forEach(k => { if (!Array.isArray(cache[k])) cache[k] = []; });
  if (!cache.weather) cache.weather = {};
  if (!cache.tags) cache.tags = defaultTags();
  if (!cache.tags.cost) cache.tags.cost = defaultTags().cost;
  if (!Array.isArray(cache.tags.log)) cache.tags.log = [];
  if (!Array.isArray(cache.tags.templates)) cache.tags.templates = [];
  if (!Array.isArray(cache.tags.accounts)) cache.tags.accounts = C.DEFAULT_ACCOUNTS.map(a => Object.assign({}, a));
  // 默认账户表升级：只把缺的默认账户补进去，位置按默认表的前后关系插（用户自己加过/改过名的一律不动）
  if (cache.tags.accountsVer !== C.ACCOUNTS_VER) {
    C.DEFAULT_ACCOUNTS.forEach((d, di) => {
      if (cache.tags.accounts.some(a => a && a.name === d.name)) return;
      // 找到默认表里它前面那个已经存在的账户，插到它后面；一个都没有就放最前面
      let at = 0;
      for (let i = di - 1; i >= 0; i--) {
        const j = cache.tags.accounts.findIndex(a => a && a.name === C.DEFAULT_ACCOUNTS[i].name);
        if (j >= 0) { at = j + 1; break; }
      }
      cache.tags.accounts.splice(at, 0, Object.assign({}, d));
    });
    cache.tags.accountsVer = C.ACCOUNTS_VER;
  }
  // 默认记事类型补齐（老库新增「播种/收获/病虫害观察」等）
  C.DEFAULT_LOG_TAGS.forEach(t => {
    if (!cache.tags.log.some(x => x.name === t.name)) cache.tags.log.push(Object.assign({}, t));
  });
  // 老库记事类型补"填写项"：默认类型按名称补默认 fields，自定义类型为空（只填具体情况）
  cache.tags.log.forEach(t => {
    if (!Array.isArray(t.fields)) {
      const def = C.DEFAULT_LOG_TAGS.find(x => x.name === t.name);
      t.fields = def ? def.fields.slice() : [];
      t.matType = def ? def.matType : '';
    }
  });
  if (!Array.isArray(cache.tags.income)) cache.tags.income = C.INCOME_CATS.map(c => c.name);
  if (!Array.isArray(cache.tags.stock)) cache.tags.stock = [];
  cache.tags.stock = cache.tags.stock.map(item => Object.assign({}, item, { id: item.id || 'stock_' + businessDomain.fingerprint({ name: item.name, unit: item.unit }) }));
  if (!Array.isArray(cache.tags.recurring)) cache.tags.recurring = [];
  if (cache.tags.stockInit === undefined) cache.tags.stockInit = false;
  if (cache.tags.logStock === undefined) cache.tags.logStock = true;
  if (!preserveTrash) purgeExpired(cache);
  return cache;
}

// 回收站到期真删（保留 TRASH_DAYS 天）
// ponytail: 本机清理，不广播 remove 到云端；过期文档若被 pull 回来会在下一次 migrate 再被清掉，无副作用
function purgeExpired(cache) {
  const cut = Date.now() - TRASH_DAYS * 86400000;
  const pending = (cache._outbox || []).concat((cache._sync && cache._sync.dead) || []);
  ['costs', 'logs'].forEach(k => { cache[k] = cache[k].filter(x => x.deletedWithSeason || !x.deletedAt || x.deletedAt > cut || pending.some(entry => entry.col === k && entry.id === x.id)); });
}

function save(opts) {
  auth.requireSession();
  const d = db();
  const before = persisted || empty();
  if (!(opts && opts.silent) && !domainCommit) {
    const fields = tagFields(before.tags, d.tags);
    if (fields.length) {
      d.tags.updatedAt = Math.max(Date.now(), ((before.tags || {}).updatedAt || 0) + 1);
      d.tags.revision = ((before.tags || {}).revision || 0) + 1;
      enqueue(d, 'tags', 'upsert', 'tags', before);
    }
    ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].forEach(col => {
      const previous = new Map((before[col] || []).map(item => [item.id, item]));
      d[col].forEach(item => {
        if (!same(previous.get(item.id), item)) {
          item.updatedAt = Math.max(Date.now(), (previous.get(item.id) && previous.get(item.id).updatedAt || 0) + 1);
          enqueue(d, col, 'upsert', item.id, before);
        }
        previous.delete(item.id);
      });
      previous.forEach(item => enqueue(d, col, 'remove', item.id, before));
    });
    const plots = new Set(Object.keys(before.weather || {}).concat(Object.keys(d.weather || {})));
    plots.forEach(plotId => {
      const previous = before.weather[plotId] || {};
      const current = d.weather[plotId] || {};
      new Set(Object.keys(previous).concat(Object.keys(current))).forEach(date => {
        if (!same(previous[date], current[date])) enqueue(d, 'weather', current[date] ? 'upsert' : 'remove', weatherId(plotId, date), before);
      });
    });
    d.updatedAt = Math.max(Date.now(), (before.updatedAt || 0) + 1);
  }
  try {
    commit(d, cacheOwner);
  } catch (e) {
    cache = copy(before);
    storageFailed = true;
    try { wx.setStorageSync('guyuji_storage_err', 1); } catch (e2) {}
    throw e;
  }
  persisted = copy(d);
  clearStorageError();
  if (!(opts && opts.silent)) {
    const app = typeof getApp === 'function' && getApp();
    app && app.onDataChanged && app.onDataChanged();
  }
}

function replaceAll(data) {
  auth.requireSession();
  const owner = account();
  if (data && data._owner !== undefined && data._owner !== owner) throw accountError();
  if (owner && hasLocal(data) && data._owner !== owner) throw new Error('local_owner_required');
  const next = prepare(data, owner);
  commit(next, owner);
  cache = next;
  cacheOwner = owner;
  persisted = copy(next);
  clearStorageError();
}

function updateSync(change) {
  auth.requireSession();
  const data = db();
  change(data, syncState(data));
  save({ silent: true });
}

function acknowledge(entry, uploaded) {
  updateSync(data => {
    const pending = data._outbox.find(item => item.col === entry.col && item.id === entry.id);
    if (!pending) return;
    if (pending.version === entry.version) data._outbox = data._outbox.filter(item => item !== pending);
    else if (uploaded !== undefined) pending.base = copy(uploaded);
  });
}

// ---------- 通用 ----------
function upsert(list, item, prefix) {
  const d = db();
  item.updatedAt = Date.now();
  if (!item.id) {
    item.id = U.uid(prefix);
    item.createdAt = Date.now();
    d[list].push(item);
  } else {
    const i = d[list].findIndex(x => x.id === item.id);
    if (i >= 0) d[list][i] = Object.assign({}, d[list][i], item);
    else d[list].push(item);
  }
  save();
  notify(list, 'upsert', item.id);
  return item;
}
function remove(list, id) {
  const d = db();
  d[list] = d[list].filter(x => x.id !== id);
  save();
  notify(list, 'remove', id);
}
function get(list, id) { return db()[list].find(x => x.id === id); }

// ---------- 软删 / 回收站 / 留痕 ----------
// 删除一律先进回收站：记录保留并打 deletedAt，云端走 upsert（不是 remove），换设备也能恢复
function softRemove(list, id) {
  const d = db();
  const it = d[list].find(x => x.id === id);
  if (!it) return null;
  pushAudit(it, '删除', '', '');
  it.deletedAt = Date.now();
  it.updatedAt = it.deletedAt;
  save();
  notify(list, 'upsert', id);
  return it;
}
function restoreItem(list, id) {
  if (list === 'seasons') return seasons.restore(id);
  const it = get(list, id);
  if (!it) return null;
  if (it.deletedWithSeason) throw new Error('restore_season_first');
  if (it.deletedAt && Date.now() - it.deletedAt >= TRASH_DAYS * 86400000) throw new Error('restore_expired');
  delete it.deletedAt;
  pushAudit(it, '恢复', '', '');
  it.updatedAt = Date.now();
  save();
  notify(list, 'upsert', id);
  return it;
}
// 回收站里所有软删记录（跨 costs / logs），倒序
function trashRows() {
  const rows = [];
  [['costs', '账目'], ['logs', '记事'], ['seasons', '种植季']].forEach(kv => {
    db()[kv[0]].filter(x => x.deletedAt && !x.deletedWithSeason).forEach(x => {
      const daysLeft = Math.max(0, TRASH_DAYS - Math.floor((Date.now() - x.deletedAt) / 86400000));
      let title = kv[1];
      if (kv[0] === 'costs') title = C.catOf(x.cat).name + ' · ' + (x.sub || '') + ' ¥' + U.money(allocTotal(x));
      else if (kv[0] === 'seasons') title = (plots.get(x.plotId) || {}).name + ' · ' + C.cropOf(x.crop).name + ' · ' + x.sowDate;
      else title = '记事：' + ((x.ops || []).join('、') || x.text || '');
      rows.push({ col: kv[0], kind: kv[1], id: x.id, title, at: x.deletedAt, daysLeft, dateText: U.cnDate(x.date || x.sowDate), linkedCount: kv[0] === 'seasons' ? db().logs.concat(db().tasks).filter(item => item.deletedWithSeason === x.id).length : 0 });
    });
  });
  return rows.sort((a, b) => b.at - a.at);
}
let _auditSrc = 'local';
function setAuditSrc(src) { _auditSrc = src || 'local'; }
// 操作留痕：只记关键动作，最多 50 条
function pushAudit(obj, action, from, to) {
  if (!Array.isArray(obj.audit)) obj.audit = [];
  obj.audit.push({ at: Date.now(), action, from: from === undefined ? '' : from, to: to === undefined ? '' : to, src: _auditSrc });
  if (obj.audit.length > 50) obj.audit = obj.audit.slice(-50);
  return obj.audit;
}

// 一笔账的分摊合计（= 整笔金额）
function allocTotal(c) { return c && c.allocationLedger ? businessDomain.totalCents(c) / 100 : Math.round(allocOf(c).reduce((a, x) => a + x.amount, 0) * 100) / 100; }

// ---------- 成本分摊归一化 ----------
// 旧记录 {seasonId, amount} 视为 [{seasonId, amount}]；amount 恒等于分摊合计
function allocOf(c) {
  if (c && Array.isArray(c.allocationLedger)) return businessDomain.activeAllocations(c);
  if (Array.isArray(c.allocations) && c.allocations.length) {
    return c.allocations.filter(a => a && a.seasonId && (+a.amount || 0) > 0)
      .map(a => ({ seasonId: a.seasonId, amount: +a.amount }));
  }
  if (c.seasonId && (+c.amount || 0) > 0) return [{ seasonId: c.seasonId, amount: +c.amount }];
  return [];
}
function allocationPlotId(allocation) {
  if (allocation && allocation.plotId) return allocation.plotId;
  const season = allocation && get('seasons', allocation.seasonId);
  return season && season.plotId || '';
}
// 按权重分摊 total（元，两位小数）：按"分"计算，最后一项吸收尾差，保证 Σ = total
function splitBy(total, weights) {
  const cents = Math.round((+total || 0) * 100);
  const n = weights.length;
  if (!n) return [];
  const w = weights.map(x => (+x > 0 ? +x : 0));
  const sum = w.reduce((a, b) => a + b, 0);
  const ws = sum > 0 ? w : w.map(() => 1);
  const tot = sum > 0 ? sum : n;
  let used = 0;
  return ws.map((x, i) => {
    if (i === n - 1) return (cents - used) / 100;
    const c = Math.floor(cents * x / tot);
    used += c;
    return c / 100;
  });
}

// 删除某些季后收敛成本：只移除对应分摊；仍分摊给其他季的保留并回写，否则整笔删除
function dropAllocations(d, sidSet) {
  const removed = [], updated = [];
  d.costs = d.costs.filter(c => {
    const all = allocOf(c);
    if (!all.some(a => sidSet.indexOf(a.seasonId) >= 0)) return true;
    const rest = all.filter(a => sidSet.indexOf(a.seasonId) < 0);
    if (rest.length) {
      c.allocations = rest;
      c.amount = rest.reduce((s, a) => s + a.amount, 0);
      c.seasonId = rest[0].seasonId;
      c.updatedAt = Date.now();
      updated.push(c.id);
      return true;
    }
    removed.push(c.id);
    return false;
  });
  return { removed, updated };
}

// ---------- 地块 ----------
const plots = {
  all() { return db().plots.slice().sort((a, b) => a.createdAt - b.createdAt); },
  get(id) { return get('plots', id); },
  save(p) { return upsert('plots', p, 'plot'); },
  remove(id) {
    const d = db();
    const sids = d.seasons.filter(s => s.plotId === id).map(s => s.id);
    const lids = d.logs.filter(l => sids.indexOf(l.seasonId) >= 0).map(l => l.id);
    const wdates = Object.keys(d.weather[id] || {});
    const tids = d.tasks.filter(t => sids.indexOf(t.seasonId) >= 0).map(t => t.id);
    d.tasks = d.tasks.filter(t => sids.indexOf(t.seasonId) < 0);
    d.seasons = d.seasons.filter(s => s.plotId !== id);
    const cids = dropAllocations(d, sids);
    d.logs = d.logs.filter(l => sids.indexOf(l.seasonId) < 0);
    delete d.weather[id];
    d.plots = d.plots.filter(p => p.id !== id);
    save();
    cids.removed.forEach(x => notify('costs', 'remove', x));
    cids.updated.forEach(x => notify('costs', 'upsert', x));
    lids.forEach(x => notify('logs', 'remove', x));
    tids.forEach(x => notify('tasks', 'remove', x));
    sids.forEach(x => notify('seasons', 'remove', x));
    wdates.forEach(dt => notify('weather', 'remove', weatherId(id, dt)));
    notify('plots', 'remove', id);
  }
};

// ---------- 种植季 ----------
const seasons = {
  all() { return db().seasons.filter(season => !season.deletedAt).sort((a, b) => (b.sowDate > a.sowDate ? 1 : -1)); },
  growing() { return seasons.all().filter(s => s.status === 'growing'); },
  byPlot(plotId) { return seasons.all().filter(s => s.plotId === plotId); },
  current(plotId) { return seasons.byPlot(plotId).find(s => s.status === 'growing'); },
  get(id) { const season = get('seasons', id); return season && !season.deletedAt ? season : undefined; },
  save(s) {
    const previous = s.id && get('seasons', s.id);
    const status = s.status || previous && previous.status || 'growing';
    const plotId = s.plotId || previous && previous.plotId;
    if (status === 'growing' && seasons.growing().some(season => season.plotId === plotId && season.id !== s.id)) throw new Error('growing_season_conflict');
    return upsert('seasons', Object.assign({}, s, { status }), 'season');
  },
  remove(id) {
    const d = db();
    const season = get('seasons', id);
    if (!season || season.deletedAt) return null;
    if (d.costs.some(cost => cost.allocationLedger && cost.allocationLedger.some(item => item.seasonId === id) || !cost.deletedAt && isIncome(cost) && cost.cat === 'grain' && Array.isArray(cost.saleQtyAllocations) && allocOf(cost).some(item => item.seasonId === id))) return executeBusiness('season.remove', { seasonId: id });
    const stamp = Date.now();
    season.deletionInfo = { version: 1, shares: [] };
    d.costs.filter(cost => !cost.deletedAt).forEach(cost => {
      const allocations = allocOf(cost);
      const own = allocations.filter(allocation => allocation.seasonId === id);
      if (!own.length) return;
      const total = allocTotal(cost);
      const shareAmount = own.reduce((sum, allocation) => sum + allocation.amount, 0);
      const paidShare = cost.debt && total ? Math.round((+cost.debt.paidAmount || 0) * shareAmount / total * 100) / 100 : 0;
      season.deletionInfo.shares.push({ costId: cost.id, allocations: own, paidAmount: paidShare, saleQtyAllocations: (cost.saleQtyAllocations || []).filter(allocation => allocation.seasonId === id) });
      const rest = allocations.filter(allocation => allocation.seasonId !== id);
      cost.originalTotal = cost.originalTotal || allocTotal(cost);
      if (rest.length) {
        cost.allocations = rest;
        cost.amount = rest.reduce((total, allocation) => total + Math.round(allocation.amount * 100), 0) / 100;
        cost.seasonId = rest[0].seasonId;
        if (cost.debt) cost.debt = Object.assign({}, cost.debt, { paidAmount: Math.max(0, Math.round(((+cost.debt.paidAmount || 0) - paidShare) * 100) / 100) });
        if (cost.saleQtyAllocations) cost.saleQtyAllocations = cost.saleQtyAllocations.filter(allocation => allocation.seasonId !== id);
      } else {
        cost.deletedAt = stamp;
        cost.deletedWithSeason = id;
      }
      cost.updatedAt = stamp;
    });
    ['logs', 'tasks'].forEach(collection => d[collection].filter(item => item.seasonId === id && !item.deletedAt).forEach(item => {
      item.deletedAt = stamp; item.deletedWithSeason = id; item.updatedAt = stamp;
    }));
    season.deletedAt = stamp;
    season.updatedAt = stamp;
    save();
    return season;
  },
  restore(id) {
    const season = get('seasons', id);
    if (!season || !season.deletedAt) return null;
    if (season.deletionInfo && season.deletionInfo.version === 2) return executeBusiness('season.restore', { seasonId: id });
    if (Date.now() - season.deletedAt >= TRASH_DAYS * 86400000) throw new Error('restore_expired');
    if (!plots.get(season.plotId)) throw new Error('restore_plot_missing');
    if (season.status === 'growing' && seasons.current(season.plotId)) throw new Error('growing_season_conflict');
    const shares = season.deletionInfo && season.deletionInfo.shares || [];
    shares.forEach(share => {
      const cost = get('costs', share.costId);
      const linkedSeason = cost && cost.deletedWithSeason && get('seasons', cost.deletedWithSeason);
      if (!cost || cost.deletedAt && cost.deletedWithSeason !== id && !(linkedSeason && linkedSeason.deletedAt)) throw new Error('restore_cost_conflict');
      if (!cost.deletedWithSeason && allocOf(cost).some(allocation => allocation.seasonId === id)) throw new Error('restore_allocation_conflict');
    });
    shares.forEach(share => {
      const cost = get('costs', share.costId);
      const isolated = !!cost.deletedWithSeason;
      const allocations = isolated ? share.allocations : allocOf(cost).concat(share.allocations);
      cost.allocations = allocations;
      cost.amount = allocations.reduce((total, allocation) => total + Math.round(allocation.amount * 100), 0) / 100;
      cost.seasonId = allocations[0].seasonId;
      if (cost.debt) cost.debt = Object.assign({}, cost.debt, { paidAmount: isolated ? +share.paidAmount || 0 : Math.round(((+cost.debt.paidAmount || 0) + (+share.paidAmount || 0)) * 100) / 100 });
      if (isolated && Array.isArray(cost.saleQtyAllocations)) cost.saleQtyAllocations = share.saleQtyAllocations || [];
      else if ((share.saleQtyAllocations || []).length) cost.saleQtyAllocations = (cost.saleQtyAllocations || []).concat(share.saleQtyAllocations);
      delete cost.deletedAt; delete cost.deletedWithSeason;
      cost.updatedAt = Date.now();
    });
    ['logs', 'tasks'].forEach(collection => db()[collection].filter(item => item.deletedWithSeason === id).forEach(item => {
      delete item.deletedAt; delete item.deletedWithSeason; item.updatedAt = Date.now();
    }));
    delete season.deletedAt; delete season.deletionInfo;
    season.updatedAt = Date.now();
    save();
    return season;
  },
  purge(id) {
    const season = get('seasons', id);
    if (!season || !season.deletedAt) throw new Error('delete_season_first');
    if (season.deletionInfo && season.deletionInfo.version === 2) return executeBusiness('season.purge', { seasonId: id });
    db().costs = db().costs.filter(cost => {
      if (cost.deletedWithSeason !== id) return true;
      const owner = db().seasons.find(other => other.id !== id && other.deletedAt && ((other.deletionInfo || {}).shares || []).some(share => share.costId === cost.id));
      if (!owner) return false;
      cost.deletedWithSeason = owner.id;
      cost.updatedAt = Date.now();
      return true;
    });
    ['logs', 'tasks'].forEach(collection => { db()[collection] = db()[collection].filter(item => item.deletedWithSeason !== id); });
    db().seasons = db().seasons.filter(item => item.id !== id);
    save();
  },
  saveHarvest(id, change, income) {
    const season = seasons.get(id);
    if (!season) throw new Error('season_missing');
    const patch = Object.assign({}, season, change, { status: 'done' });
    if (!(+patch.yieldJin > 0)) throw new Error('invalid_yield');
    let cost = null;
    if (income) {
      const linkedId = income.id || season.saleCostId || '';
      const previous = linkedId ? costs.get(linkedId) : null;
      if (linkedId && (!previous || previous.deletedAt || !isIncome(previous) || previous.cat !== 'grain' || !allocOf(previous).some(allocation => allocation.seasonId === id))) throw new Error('harvest_income_link_invalid');
      if (previous && allocOf(previous).some(allocation => allocation.seasonId !== id)) throw new Error('harvest_income_shared_requires_review');
      if (!linkedId && season.harvestDate && !income.confirmNew) throw new Error('harvest_income_needs_review');
      const total = allocOf(income).reduce((sum, allocation) => sum + Math.round(allocation.amount * 100), 0) / 100;
      if (!(total > 0) || !Number.isFinite(total)) throw new Error('invalid_harvest_income');
      const paid = previous ? previous.debt ? (+previous.debt.paidAmount || 0) : allocTotal(previous) : 0;
      if (total < paid - 0.005) throw new Error('paid_amount_exceeds_total');
      cost = Object.assign({}, previous || {}, income, { id: linkedId || U.uid('cost'), dir: 'in', cat: 'grain', amount: total, seasonId: id, harvestSeasonId: id, updatedAt: Date.now() });
      delete cost.confirmNew;
      cost.createdAt = previous && previous.createdAt || Date.now();
      if (previous && previous.debt) cost.debt = Object.assign({}, previous.debt, income.debt || {}, { paidAmount: paid, settled: paid >= total - 0.005 });
      else if (previous && total > paid && income.debt) cost.debt = Object.assign({}, income.debt, { paidAmount: paid, settled: false });
      pushAudit(cost, previous ? '更正收获收入' : '收获记收入', previous ? U.money(previous.amount) : '', U.money(total));
      patch.saleCostId = cost.id;
    }
    const before = copy(db());
    try {
      const seasonIndex = db().seasons.findIndex(item => item.id === id);
      patch.updatedAt = Date.now();
      db().seasons[seasonIndex] = patch;
      if (cost) {
        const costIndex = db().costs.findIndex(item => item.id === cost.id);
        if (costIndex < 0) db().costs.push(cost); else db().costs[costIndex] = cost;
      }
      save();
    } catch (error) { cache = before; throw error; }
    return { season: patch, cost };
  },
  // 品种快捷选项：本人历史用过的（按播种日倒序）在前，内置常见品种在后
  varieties(crop) {
    const used = [];
    seasons.all().forEach(s => { const v = (s.variety || '').trim(); if (s.crop === crop && v && used.indexOf(v) < 0) used.push(v); });
    // 品种清单 = 用户自己那份（可加可删，初始就是内置常见品种）+ 历史用过的
    const list = varieties.list(crop);
    const usedOnly = used.filter(v => list.indexOf(v) < 0);
    return { used: usedOnly, list, all: usedOnly.concat(list) };
  },
  // 周期结束日：已收获取收获日，否则取今天
  endDate(s) { return s.status === 'done' && s.harvestDate ? s.harvestDate : U.today(); },
  // 本季预算：total 总预算（元）、perMu 每亩目标成本（元/亩）、cats 分类预算
  // 全为 0/空 = 没设预算；不新增云端集合，直接挂在 season 记录上
  budget(id) {
    const s = get('seasons', id);
    return (s && s.budget) || { total: 0, perMu: 0, cats: {} };
  },
  setBudget(id, b) {
    const s = get('seasons', id);
    if (!s) return null;
    s.budget = {
      total: Math.max(0, +((b && b.total) || 0)),
      perMu: Math.max(0, +((b && b.perMu) || 0)),
      cats: (b && b.cats) || {}
    };
    return upsert('seasons', s, 'season');
  }
};

// ---------- 记账 ----------
// 方向：'out' 支出 / 'in' 收入；旧数据没有 dir，一律当支出（零迁移）
function dirOf(c) { return c && c.dir === 'in' ? 'in' : 'out'; }
function isIncome(c) { return dirOf(c) === 'in'; }
// 未结清、且挂欠款的账
function isDebtOpen(c) { return c && c.settlement ? ['unpaid', 'partial'].includes(c.settlement.state) && businessDomain.remainingCents(c) > 0 : !!(c.debt && c.debt.settled !== true); }

const costs = {
  dirOf,
  isIncome,
  allocTotal,
  bySeason(sid) {
    return db().costs.filter(c => !c.deletedAt && allocOf(c).some(a => a.seasonId === sid))
      .sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : (b.date > a.date ? 1 : -1)));
  },
  // 全部（不含回收站）流水，倒序
  all(filter) {
    return db().costs.filter(c => !c.deletedAt).filter(c => !filter || filter(c))
      .sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : (b.date > a.date ? 1 : -1)));
  },
  income(filter) { return costs.all(c => isIncome(c) && (!filter || filter(c))); },
  expense(filter) { return costs.all(c => !isIncome(c) && (!filter || filter(c))); },
  get(id) { const cost = get('costs', id); return cost && !cost.deletedWithSeason ? cost : undefined; },
  allocOf,
  splitBy,
  // 按地块面积比例分摊到多个种植季
  allocByArea(total, seasonIds) {
    const areas = seasonIds.map(id => { const s = get('seasons', id); const p = s && get('plots', s.plotId); return p ? +p.area || 0 : 0; });
    return splitBy(total, areas).map((amount, i) => ({ seasonId: seasonIds[i], amount }));
  },
  allocByPlotArea(total, plotIds) {
    return splitBy(total, plotIds.map(id => { const plot = get('plots', id); return plot ? +plot.area || 0 : 0; })).map((amount, index) => ({ plotId: plotIds[index], amount }));
  },
  allocPlotEven(total, plotIds) {
    return splitBy(total, plotIds.map(() => 1)).map((amount, index) => ({ plotId: plotIds[index], amount }));
  },
  plotAreaOf(plotIds) {
    return Math.round(plotIds.reduce((sum, id) => { const plot = get('plots', id); return sum + (plot ? +plot.area || 0 : 0); }, 0) * 10) / 10;
  },
  allocationPlotId,
  allocEven(total, seasonIds) {
    return splitBy(total, seasonIds.map(() => 1)).map((amount, i) => ({ seasonId: seasonIds[i], amount }));
  },
  // 这些种植季对应地块的面积合计（按亩计默认亩数）
  areaOf(seasonIds) {
    return Math.round(seasonIds.reduce((a, id) => { const s = get('seasons', id); const p = s && get('plots', s.plotId); return a + (p ? +p.area || 0 : 0); }, 0) * 10) / 10;
  },
  // 某笔账分摊到某季的金额（旧数据按整笔计入其 seasonId）
  amountFor(c, sid) {
    const a = allocOf(c).find(x => x.seasonId === sid);
    return a ? a.amount : 0;
  },
  // 欠款（应收 = 收入未结，应付 = 支出未结）
  debts(dir) {
    return db().costs.filter(c => !c.deletedAt && c.debt && dirOf(c) === dir)
      .sort((a, b) => {
        const as = a.debt.settled === true ? 1 : 0, bs = b.debt.settled === true ? 1 : 0;
        if (as !== bs) return as - bs;
        return a.date > b.date ? -1 : 1;
      });
  },
  debtTotal(dir) { return Math.round(costs.debts(dir).filter(isDebtOpen).reduce((s, c) => s + allocTotal(c) - (+c.debt.paidAmount || 0), 0) * 100) / 100; },
  // 销账：支持部分收款/付款（paidAmount 累加，够了才置 settled）
  settle(id, patch) {
    const c = get('costs', id);
    if (!c) return null;
    const amount = allocTotal(c);
    const paid = patch && patch.amount !== undefined ? (+patch.amount || 0) : amount;
    const prev = c.debt && +c.debt.paidAmount ? +c.debt.paidAmount : 0;
    if (!Number.isFinite(paid) || paid < 0 || paid > amount - prev + 0.005) throw new Error('invalid_settlement');
    const totalPaid = Math.round((prev + paid) * 100) / 100;
    c.debt = Object.assign({}, c.debt, {
      paidAmount: totalPaid,
      settled: totalPaid >= amount - 0.005,
      settledAt: (patch && patch.date) || U.today(),
      method: (patch && patch.method) || (c.debt && c.debt.method) || ''
    });
    pushAudit(c, '销账', U.money(prev), U.money(totalPaid));
    return upsert('costs', c, 'cost');
  },
  // 附件：先本机后云端（上传成功后回填 fileID）
  addAttachment(id, att) {
    const c = get('costs', id);
    if (!c) return null;
    c.attachments = (c.attachments || []).concat([att]);
    pushAudit(c, '加附件', '', att && att.name);
    return upsert('costs', c, 'cost');
  },
  removeAttachment(id, index) {
    const c = get('costs', id);
    if (!c || !Array.isArray(c.attachments)) return null;
    const gone = c.attachments[index];
    c.attachments = c.attachments.filter((_, i) => i !== index);
    pushAudit(c, '删附件', (gone && gone.name) || '', '');
    return upsert('costs', c, 'cost');
  },
  // 附件传完云存储后回填 fileID（换手机能拉回来）
  setAttachmentFile(id, index, fileID, expected) {
    const c = get('costs', id);
    if (!c || !Array.isArray(c.attachments) || !c.attachments[index]) return null;
    if (expected && (c.attachments[index].localPath !== expected.localPath || c.attachments[index].name !== expected.name || c.attachments[index].size !== expected.size)) return null;
    c.attachments[index] = Object.assign({}, c.attachments[index], { fileID });
    delete c.attachments[index].uploadFailed;
    c.attachmentRevision = (c.attachmentRevision || 0) + 1;
    c.updatedAt = Date.now();
    const commands = (db()._commandJournal || []).filter(entry => !['cloudApplied', 'rejected'].includes(entry.status) && entry.changes.some(change => change.collection === 'costs' && change.id === id));
    if (commands.length) {
      const bind = attachments => (attachments || []).forEach(attachment => { if (attachment.localPath === c.attachments[index].localPath && attachment.name === c.attachments[index].name && attachment.size === c.attachments[index].size) { attachment.fileID = fileID; delete attachment.uploadFailed; } });
      commands.forEach(entry => {
        const payload = entry.command.payload;
        bind(payload.attachments);
        if (payload.patch) bind(payload.patch.attachments);
        if (payload.costPayload) bind(payload.costPayload.attachments);
        if (payload.saleIntent) bind(payload.saleIntent.attachments);
        entry.changes.filter(change => change.collection === 'costs' && change.id === id).forEach(change => { if (change.next) bind(change.next.attachments); });
      });
      save({ silent: true });
      return c.attachments[index];
    }
    save();
    notify('costs', 'upsert', id);
    return c.attachments[index];
  },
  save(c) {
    const exist = c.id ? get('costs', c.id) : null;
    if (c.recurringId && c.recurringDate) {
      const previousPeriod = db().costs.find(cost => !cost.deletedAt && cost.recurringId === c.recurringId && cost.recurringDate === c.recurringDate && cost.id !== c.id);
      if (previousPeriod) return previousPeriod;
      if (!c.id) c.id = 'recurring_' + c.recurringId + '_' + c.recurringDate;
    }
    if (!c.dir) c.dir = exist && exist.dir ? exist.dir : 'out';
    const all = allocOf(c);
    if (Array.isArray(c.allocations) && c.allocations.some(allocation => !allocation || !Number.isFinite(+allocation.amount) || allocation.amount < 0)) throw new Error('invalid_allocation');
    if (new Set(all.map(allocation => allocation.seasonId)).size !== all.length) throw new Error('duplicate_allocation');
    c.allocations = all;
    c.amount = all.reduce((s, a) => s + a.amount, 0);
    if (exist && exist.debt && (+exist.debt.paidAmount || 0) > c.amount + 0.005) throw new Error('paid_amount_exceeds_total');
    c.seasonId = all.length ? all[0].seasonId : (c.seasonId || '');
    // 可选字段：未提供时显式清掉（编辑时从"按亩计"改回"直接填"要去掉旧 calc）
    ['calc', 'expr', 'split'].forEach(k => { if (c[k] === undefined || c[k] === null || c[k] === '') c[k] = null; });
    if (exist) {
      if (Math.abs((+exist.amount || 0) - c.amount) > 0.005) pushAudit(c, '改金额', U.money(exist.amount), U.money(c.amount));
      else if (exist.cat !== c.cat || exist.sub !== c.sub) pushAudit(c, '改分类', exist.sub || C.catOf(exist.cat).name, c.sub || C.catOf(c.cat).name);
      else if (exist.date !== c.date) pushAudit(c, '改日期', exist.date, c.date);
      else if ((exist.note || '') !== (c.note || '')) pushAudit(c, '改备注', exist.note || '', c.note || '');
    } else {
      pushAudit(c, '新建', '', '');
    }
    return upsert('costs', c, 'cost');
  },
  remove(id) { return softRemove('costs', id); }
};

// ---------- 农事日志 ----------
// 旧记录的 fertName/fertRate 映射为一条化肥使用明细
function materialsOf(l) {
  if (Array.isArray(l.materials) && l.materials.length) {
    return l.materials.filter(m => m && (m.name || m.rate));
  }
  if (l.fertName) return [{ type: '化肥', name: l.fertName, rate: l.fertRate || '', unit: '斤/亩' }];
  return [];
}
const logs = {
  bySeason(sid) {
    return db().logs.filter(l => !l.deletedAt && l.seasonId === sid)
      .sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : (b.date > a.date ? 1 : -1)));
  },
  get(id) { return get('logs', id); },
  materialsOf,
  save(l) { return upsert('logs', l, 'log'); },
  // 软删：保留 logId 关联，恢复后账↔记事的关系还在（关联是否有效由页面查 store.logs.get 判断）
  remove(id) { return softRemove('logs', id); }
};

// ---------- 回收站 ----------
const trash = {
  all() { return trashRows(); },
  count() { return trashRows().length; },
  restore(col, id) { return restoreItem(col, id); },
  // 彻底删除（单条 / 清空）
  purge(col, id) { if (col === 'seasons') return seasons.purge(id); remove(col, id); },
  empty() {
    trashRows().forEach(r => trash.purge(r.col, r.id));
    return true;
  }
};

// ---------- 库存（农资 / 粮食） ----------
// 存在 tags 里（单文档同步），不新增云端集合
const stock = {
  items() { const t = db().tags; if (!Array.isArray(t.stock)) t.stock = []; return t.stock; },
  inited() { return !!db().tags.stockInit; },
  init(on) { db().tags.stockInit = on !== false; save(); notify('tags', 'upsert', 'tags'); },
  find(name) { return stock.items().find(x => x.name === name); },
  upsert(item) {
    const name = (item.name || '').trim();
    if (!name) return null;
    const list = stock.items();
    const i = list.findIndex(x => x.name === name);
    const prev = i >= 0 ? list[i] : {};
    const pick = (k, dflt) => (item[k] === undefined ? (+prev[k] || dflt) : (+item[k] || 0));
    const rec = {
      name, unit: item.unit || prev.unit || '件',
      warnAt: pick('warnAt', 0), lastPrice: pick('lastPrice', 0), onHand: pick('onHand', 0),
      at: item.at || Date.now()
    };
    if (i >= 0) list[i] = Object.assign({}, list[i], rec);
    else list.push(Object.assign({ id: U.uid('stk') }, rec));
    save(); notify('tags', 'upsert', 'tags');
    return list[i >= 0 ? i : list.length - 1];
  },
  // 出入库：qty 正数入库、负数出库
  applyDelta(name, unit, qty, opts) {
    const it = stock.find(name) || stock.upsert({ name, unit });
    const next = Math.round(((+it.onHand || 0) + (+qty || 0)) * 100) / 100;
    return stock.upsert(Object.assign({}, it, { onHand: next, lastPrice: (opts && opts.price) || it.lastPrice || 0, at: Date.now() }));
  },
  remove(name) {
    const t = db().tags;
    t.stock = stock.items().filter(x => x.name !== name);
    save(); notify('tags', 'upsert', 'tags');
  },
  // 记事里的农资用量 → 库存扣减（可在「类型管理 → 记事类型」关掉）
  // 只认库存里已有的同名品名，不凭记事自动新建品名（避免把备注写进库存）
  // 编辑时先把上次扣的加回来再按新值扣，避免重复扣
  // 注意：删除记事不回滚库存——肥料已经撒地里了，删记事不等于东西回来
  applyLog(log, prevApplied) {
    (prevApplied || []).forEach(a => {
      const it = stock.find(a.name);
      if (it) stock.applyDelta(it.name, it.unit, +a.qty || 0);
    });
    if (!tags.logStock()) return null;
    const area = parseFloat(log.areaMu) || 0;
    if (!(area > 0)) return null;
    const applied = [];
    (log.materials || []).forEach(m => {
      const rate = parseFloat(m.rate);
      const it = m.name ? stock.find(m.name) : null;
      if (!it || !(rate > 0) || m.unit !== it.unit + '/亩') return;
      const qty = Math.round(rate * area * 100) / 100;
      stock.applyDelta(it.name, it.unit, -qty);
      applied.push({ name: it.name, qty });
    });
    return applied.length ? applied : null;
  }
};

// ---------- 资金账户（钱在哪个口袋） ----------
// 挂在 tags 单文档，不新增云端集合；余额 = 期初 + Σ收入 − Σ支出（按分摊后金额）
const accounts = {
  items() {
    const t = db().tags;
    if (!Array.isArray(t.accounts) || !t.accounts.length) t.accounts = C.DEFAULT_ACCOUNTS.map(a => Object.assign({}, a));
    return t.accounts;
  },
  get(key) { return accounts.items().find(a => a.key === key) || null; },
  name(key) { const a = accounts.get(key); return a ? a.name : ''; },
  // 账目挂的账户 key（未指定返回 ''）
  keyOf(c) { return (c && c.account) || ''; },
  save(list) {
    const keys = new Set((list || []).map(account => account.key));
    if (accounts.items().some(account => !keys.has(account.key) && (db().costs.some(cost => cost.account === account.key) || recurring.items().some(item => item.account === account.key)))) throw new Error('account_in_use');
    db().tags.accounts = (list || []).filter(a => a && a.name).map((a, i) => ({
      key: a.key || ('acc' + Date.now() + i),
      name: String(a.name).trim(),
      init: +a.init || 0
    }));
    save(); notify('tags', 'upsert', 'tags');
    return accounts.items();
  }
};

// ---------- 周期账 / 分期 ----------
// 到期只生成「待记」，不自动落账；lastFiredAt 记最近一次生成日期，纯本机判断
// 季/年的"落在哪个月"：优先用户选的 month，其次按起点所在月推算（老数据兼容）
function monthOf(r) {
  const m = +r.month;
  if (m >= 1 && m <= 12) return m;
  if (r.startAt) return U.parse(r.startAt).getMonth() + 1;
  return 1;
}

const recurring = {
  items() { const t = db().tags; if (!Array.isArray(t.recurring)) t.recurring = []; return t.recurring; },
  get(id, date) { const rule = recurring.items().find(x => x.id === id); return date ? businessDomain.effectiveRecurring(rule, date) : rule; },
  save(r) {
    const list = recurring.items();
    const rec = Object.assign({ enabled: true, freq: 'month', dir: 'out' }, r);
    const i = rec.id ? list.findIndex(x => x.id === rec.id) : -1;
    if (i >= 0) list[i] = Object.assign({}, list[i], rec);
    else { rec.id = rec.id || U.uid('rec'); list.push(rec); }
    save(); notify('tags', 'upsert', 'tags');
    return rec;
  },
  remove(id) { db().tags.recurring = recurring.items().filter(x => x.id !== id); save(); notify('tags', 'upsert', 'tags'); },
  // 到期判定：起止区间内，按 freq 落到应记日；已 fire 过就跳过
  // month 语义：周 = 周几(0-6)；月 = 几号；季/年 = 落在哪个月（quarter 每 3 个月一次，从 month 起算）
  dueOn(r, date) {
    r = businessDomain.effectiveRecurring(r, date);
    if (!r || r.enabled === false) return false;
    if (r.startAt && date < r.startAt) return false;
    if (r.endAt && date > r.endAt) return false;
    if ((r.occurrences || []).some(item => !item.releasedAt && item.key === businessDomain.occurrenceKey(r, date))) return false;
    if (!(r.occurrences || []).length && r.lastFiredAt && r.lastFiredAt >= date) return false;
    return businessDomain.recurringDueDate(r, date);
  },
  // 下一次会落在哪天（从 from 起往后找，最多找 3 年）；找不到返回 ''
  nextOn(r, from) {
    if (!r) return '';
    let cur = (r.startAt && (!from || from < r.startAt)) ? r.startAt : (from || U.today());
    for (let i = 0; i < 1100; i++) {
      if (recurring.dueOn(Object.assign({}, r, { lastFiredAt: '' }), cur)) return cur;
      cur = U.addDays(cur, 1);
    }
    return '';
  },
  dueList(date) { return recurring.items().filter(r => recurring.dueOn(r, date)).map(r => businessDomain.effectiveRecurring(r, date)); },
  dueOccurrences(date) {
    const end = date || U.today(), result = [];
    recurring.items().filter(rule => !rule.deletedAt && rule.enabled !== false).forEach(rule => {
      const start = rule.startAt || end;
      const seen = new Set((rule.occurrences || []).filter(item => !item.releasedAt).map(item => item.key));
      U.range(start, rule.endAt && rule.endAt < end ? rule.endAt : end).forEach(day => {
        const key = businessDomain.occurrenceKey(rule, day);
        if (seen.has(key) || !(rule.occurrences || []).length && rule.lastFiredAt && day <= rule.lastFiredAt || !businessDomain.recurringDueDate(rule, day)) return;
        result.push(Object.assign({}, businessDomain.effectiveRecurring(rule, day), { occurrenceKey: key, dueDate: day, late: day < end }));
        seen.add(key);
      });
    });
    return result.sort((left, right) => left.dueDate.localeCompare(right.dueDate));
  },
  fire(id, date) {
    const item = recurring.get(id);
    const stamp = date || U.today();
    if (!item || item.lastFiredAt >= stamp) return item || null;
    if (item.frequency) {
      const cost = db().costs.find(record => record.recurringId === id && record.recurringDate === stamp);
      if (!cost) return null;
      businessDomain.advanceRecurring(item, cost, stamp, 'legacy:' + cost.id);
      save(); return item;
    }
    const patch = { lastFiredAt: stamp };
    if (item.installment) {
      const installment = Object.assign({}, item.installment, { index: item.installment.index + 1 });
      const cents = Math.round(installment.total * 100);
      const regular = Math.floor(cents / installment.periods);
      Object.assign(patch, { installment, enabled: installment.index <= installment.periods, amount: (installment.index === installment.periods ? cents - regular * (installment.periods - 1) : regular) / 100 });
    }
    return recurring.save(Object.assign({}, item, patch));
  }
};

// ---------- 品种 / 整地情况（用户可自选，挂在 tags 单文档里，不新增云端集合） ----------
// 两份清单都是「用户自己的」：初始值 = 内置常见项，之后可以自己加、自己删
const varieties = {
  list(crop) {
    const t = db().tags;
    return t.variety && Array.isArray(t.variety[crop]) ? t.variety[crop] : (C.VARIETIES[crop] || []).slice();
  },
  add(crop, name) {
    name = String(name || '').trim().slice(0, 20);
    if (!name) return varieties.list(crop);
    const list = varieties.list(crop);
    if (list.indexOf(name) < 0) list.push(name);
    const t = db().tags;
    if (!t.variety || typeof t.variety !== 'object') t.variety = {};
    t.variety[crop] = list;
    save(); notify('tags', 'upsert', 'tags');
    return list;
  },
  remove(crop, name) {
    const t = db().tags;
    if (!t.variety || typeof t.variety !== 'object') t.variety = {};
    t.variety[crop] = varieties.list(crop).filter(x => x !== name);
    save(); notify('tags', 'upsert', 'tags');
    return t.variety[crop];
  }
};

const tillage = {
  list() {
    const t = db().tags;
    return Array.isArray(t.tillage) ? t.tillage : C.DEFAULT_TILLAGE.slice();
  },
  add(name) {
    name = String(name || '').trim().slice(0, 12);
    if (!name) return tillage.list();
    const list = tillage.list();
    if (list.indexOf(name) < 0) list.push(name);
    db().tags.tillage = list;
    save(); notify('tags', 'upsert', 'tags');
    return list;
  },
  remove(name) {
    const t = db().tags;
    t.tillage = tillage.list().filter(x => x !== name);
    save(); notify('tags', 'upsert', 'tags');
    return t.tillage;
  }
};

// ---------- 天气 ----------
const weather = {
  ofPlot(plotId) { const d = db(); return d.weather[plotId] || (d.weather[plotId] = {}); },
  get(plotId, date) { return weather.ofPlot(plotId)[date]; },
  // 批量写入 API 数据：不覆盖手工修正过的日期
  // opts.fromCloud：数据来自云端（云函数已写库），只更新本地缓存，不进 outbox
  putApi(plotId, map, opts) {
    const w = weather.ofPlot(plotId);
    const fromCloud = opts && opts.fromCloud;
    Object.keys(map).forEach(date => {
      if (fromCloud && (db()._outbox.concat(db()._sync.dead).some(entry => entry.col === 'weather' && entry.id === weatherId(plotId, date)) || business.pending().some(entry => entry.changes.some(change => change.collection === 'weather' && change.id === weatherId(plotId, date))))) return;
      if (fromCloud && map[date].src === 'manual') {
        if (w[date] && (w[date].updatedAt || 0) > (map[date].updatedAt || 0)) return;
        const incoming = Object.assign({}, map[date]);
        delete incoming._id; delete incoming._openid; delete incoming.plotId; delete incoming.date;
        // Backfill may return the saved manual record, not raw upstream measurements.
        w[date] = incoming;
        return;
      }
      if (w[date] && w[date].src === 'manual') {
        if (w[date].manualOverlay) {
          w[date].apiValues = { t: map[date].t, p: map[date].p, wind: map[date].wind };
          Object.keys(map[date]).forEach(field => {
            if (['_id', '_openid', 'plotId', 'date', 'src', 'updatedAt', 'apiValues', 'manualOverlay'].includes(field)) return;
            if (!Object.prototype.hasOwnProperty.call(w[date].manualOverlay, field)) w[date][field] = map[date][field];
          });
        }
        return;
      }
      const incoming = Object.assign({}, map[date]);
      delete incoming._id; delete incoming._openid; delete incoming.plotId; delete incoming.date;
      incoming.src = fromCloud && map[date].src === 'manual' ? 'manual' : 'api';
      incoming.updatedAt = fromCloud && map[date].updatedAt || Date.now();
      w[date] = incoming;
      if (!fromCloud) notify('weather', 'upsert', weatherId(plotId, date));
    });
    save({ silent: !!fromCloud });
  },
  setManual(plotId, date, t, p, wind) {
    const w = weather.ofPlot(plotId);
    const numeric = value => value !== undefined && value !== null && value !== '' && Number.isFinite(+value) ? +value : null;
    const rec = { t: numeric(t), p: numeric(p), src: 'manual', updatedAt: Date.now() };
    if (rec.p !== null && rec.p < 0) throw new Error('invalid_rainfall');
    if (wind !== undefined && wind !== '' && !isNaN(+wind)) rec.wind = +wind;
    w[date] = rec;
    save();
    notify('weather', 'upsert', weatherId(plotId, date));
  },
  resetToApi(plotId, date) {
    const w = weather.ofPlot(plotId);
    delete w[date];
    save();
    notify('weather', 'remove', weatherId(plotId, date));
  }
};

// ---------- 农事参谋：任务 ----------
// 规则任务 id 固定为 seasonId#ruleKey（同一季同一规则只一条）；刷新时只在内容变化时写入并进 outbox
const TASK_SYNC_FIELDS = ['title', 'dueStart', 'dueEnd', 'status', 'why', 'steps', 'ref', 'ops', 'matType', 'target', 'userDue', 'logId', 'doneAt', 'reason', 'level'];
const tasks = {
  all() { return db().tasks.filter(task => !task.deletedAt); },
  get(id) { return get('tasks', id); },
  bySeason(sid) { return db().tasks.filter(t => !t.deletedAt && t.seasonId === sid); },
  open() { return db().tasks.filter(t => !t.deletedAt && t.status === 'open'); },
  save(t) { if (!t.status) t.status = 'open'; return upsert('tasks', t, 'task'); },
  // 批量合并（规则刷新用）：只写有变化的，统一保存一次
  putMany(list) {
    const d = db(); const changed = [];
    list.forEach(t => {
      const i = d.tasks.findIndex(x => x.id === t.id);
      if (i < 0) { d.tasks.push(Object.assign({ createdAt: Date.now(), updatedAt: Date.now() }, t)); changed.push(t.id); return; }
      const cur = d.tasks[i];
      const diff = TASK_SYNC_FIELDS.some(k => t[k] !== undefined && JSON.stringify(cur[k]) !== JSON.stringify(t[k]));
      if (diff) { d.tasks[i] = Object.assign({}, cur, t, { updatedAt: Date.now() }); changed.push(t.id); }
    });
    if (changed.length) { save(); changed.forEach(id => notify('tasks', 'upsert', id)); }
    return changed.length;
  },
  complete(id, logId, date) { if (!tasks.get(id)) return null; return upsert('tasks', { id, status: 'done', logId: logId || '', doneAt: date || U.today() }); },
  dismiss(id, reason) { if (!tasks.get(id)) return null; return upsert('tasks', { id, status: 'dismissed', reason: reason || '' }); },
  reopen(id) { if (!tasks.get(id)) return null; return upsert('tasks', { id, status: 'open', reason: '' }); },
  setDue(id, start, end) { if (!tasks.get(id)) return null; return upsert('tasks', { id, dueStart: start, dueEnd: end || start, userDue: true, status: 'open' }); },
  rename(id, title) { if (!tasks.get(id)) return null; return upsert('tasks', { id, title }); },
  remove(id) { remove('tasks', id); }
};

// ---------- 农事参谋：记住的 ----------
const memory = {
  all() { return db().memory.slice().sort((a, b) => b.createdAt - a.createdAt); },
  get(id) { return get('memory', id); },
  add(m) {
    const text = (m.text || '').trim(); if (!text) return null;
    const dup = db().memory.find(x => x.text === text && (x.plotId || '') === (m.plotId || ''));
    if (dup) return dup;
    return upsert('memory', { text, plotId: m.plotId || '', seasonId: m.seasonId || '', kind: m.kind || 'note', ruleKey: m.ruleKey || '', source: m.source || '对话' }, 'mem');
  },
  remove(id) { remove('memory', id); },
  suppressed(ruleKey, plotId) { return db().memory.some(x => x.kind === 'suppress' && x.ruleKey === ruleKey && x.plotId === plotId); }
};

// ---------- 自定义类型（tag） ----------
// 记录里直接存类型名称；改名时同步改写历史记录；删除类型时历史记录保留原名
const tags = {
  cost(cat) { const t = db().tags.cost; if (!t[cat]) t[cat] = []; return t[cat]; },
  income() { const t = db().tags; if (!Array.isArray(t.income)) t.income = C.INCOME_CATS.map(c => c.name); return t.income; },
  log() { return db().tags.log; },
  logTag(name) { return db().tags.log.find(t => t.name === name); },
  addCost(cat, name) {
    name = (name || '').trim(); if (!name) return false;
    const list = tags.cost(cat); if (list.indexOf(name) >= 0) return false;
    list.push(name); save(); return true;
  },
  renameCost(cat, from, to) {
    to = (to || '').trim(); const list = tags.cost(cat);
    if (!to || list.indexOf(to) >= 0) return false;
    list[list.indexOf(from)] = to;
    db().costs.forEach(x => {
      if (x.cat === cat && x.sub === from) { x.sub = to; if (x.subtypeName !== undefined) x.subtypeName = to; x.updatedAt = Date.now(); notify('costs', 'upsert', x.id); }
    });
    db().tags.log.forEach(t => { if (t.costCat === cat && t.costSub === from) t.costSub = to; });
    save(); return true;
  },
  removeCost(cat, name) {
    const d = db(); d.tags.cost[cat] = tags.cost(cat).filter(n => n !== name);
    d.tags.log.forEach(t => { if (t.costCat === cat && t.costSub === name) t.costSub = ''; });
    save();
  },
  addIncome(name) {
    name = (name || '').trim(); if (!name) return false;
    const list = tags.income(); if (list.indexOf(name) >= 0) return false;
    list.push(name); save(); return true;
  },
  renameIncome(from, to) {
    to = (to || '').trim(); const list = tags.income();
    if (!to || list.indexOf(to) >= 0) return false;
    const i = list.indexOf(from); if (i < 0) return false;
    list[i] = to;
    db().costs.forEach(x => { if (x.dir === 'in' && x.sub === from) { x.sub = to; if (x.subtypeName !== undefined) x.subtypeName = to; x.updatedAt = Date.now(); notify('costs', 'upsert', x.id); } });
    save(); return true;
  },
  removeIncome(name) { db().tags.income = tags.income().filter(n => n !== name); save(); },
  // 记事里的农资用量是否自动扣库存（默认开）
  logStock() { return db().tags.logStock !== false; },
  setLogStock(on) { db().tags.logStock = !!on; save(); },
  addLog(t) {
    const name = (t.name || '').trim(); if (!name || tags.logTag(name)) return false;
    const list = db().tags.log;
    list.push({ name, color: t.color || C.TAG_COLORS[list.length % C.TAG_COLORS.length], costCat: t.costCat || '', costSub: t.costSub || '', fields: Array.isArray(t.fields) ? t.fields : [], matType: t.matType || '' });
    save(); return true;
  },
  updateLog(from, patch) {
    const t = tags.logTag(from); if (!t) return false;
    const to = (patch.name || from).trim();
    if (!to || (to !== from && tags.logTag(to))) return false;
    if (to !== from) db().logs.forEach(l => {
      if ((l.ops || []).indexOf(from) >= 0) {
        l.ops = l.ops.map(o => (o === from ? to : o));
        l.updatedAt = Date.now(); notify('logs', 'upsert', l.id);
      }
    });
    Object.assign(t, patch, { name: to });
    save(); return true;
  },
  removeLog(name) { const d = db(); d.tags.log = d.tags.log.filter(t => t.name !== name); save(); },
  // ---- 常用账（模板）----
  templates() { const t = db().tags; if (!Array.isArray(t.templates)) t.templates = []; return t.templates; },
  template(id) { return tags.templates().find(x => x.id === id); },
  saveTemplate(tp) {
    const name = (tp.name || '').trim(); if (!name) return null;
    const list = tags.templates();
    const rec = {
      id: tp.id || U.uid('tpl'), name, dir: tp.dir === 'in' ? 'in' : 'out', cat: tp.cat || 'agri', sub: tp.sub || '',
      mode: tp.mode || 'fixed', unitPrice: +tp.unitPrice || 0, amount: +tp.amount || 0, people: +tp.people || 0,
      split: tp.split || 'current', note: tp.note || '',
      subtypeName: tp.subtypeName === undefined ? tp.sub || '' : tp.subtypeName,
      splitMode: tp.splitMode || tp.split || 'current'
    };
    ['qty', 'mu', 'days', 'quantityBasis', 'account', 'debt', 'allocationKind', 'allocationLedger', 'allocations', 'calc'].forEach(field => { if (tp[field] !== undefined) rec[field] = copy(tp[field]); });
    const i = list.findIndex(x => x.id === rec.id);
    if (i >= 0) list[i] = rec; else list.push(rec);
    save(); return rec;
  },
  removeTemplate(id) { const t = db().tags; t.templates = tags.templates().filter(x => x.id !== id); save(); },
  moveTemplate(id, dir) {
    const list = tags.templates(); const i = list.findIndex(x => x.id === id); const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    const tmp = list[i]; list[i] = list[j]; list[j] = tmp; save();
  },
  move(kind, cat, name, dir) {
    const list = kind === 'log' ? db().tags.log : tags.cost(cat);
    const i = list.findIndex(x => (typeof x === 'string' ? x : x.name) === name); const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    const tmp = list[i]; list[i] = list[j]; list[j] = tmp; save();
  },
  resetDefault() {
    const defaults = defaultTags();
    Object.assign(db().tags, { cost: defaults.cost, income: defaults.income, log: defaults.log });
    save();
  },
  colorOf(name) { const t = tags.logTag(name); return t ? t.color : '#9A8F7A'; }
};

function executeBusiness(commandType, payload, options) {
  const session = auth.requireSession();
  const before = copy(db());
  const command = typeof commandType === 'object' ? copy(commandType) : { contractVersion: 2, commandType, payload: copy(payload), commandId: options && options.commandId || U.uid('command'), actionId: options && options.actionId || '', requestId: options && options.requestId || '' };
  if (!command.commandId) command.commandId = U.uid('command');
  if (!command.occurredAtMs) command.occurredAtMs = Date.now();
  const prior = (before._commandJournal || []).find(item => item.command.commandId === command.commandId);
  if (prior) {
    if ((prior.command.archived ? prior.command.payloadHash : businessDomain.fingerprint(prior.command.operations || prior.command.payload)) !== businessDomain.fingerprint(command.operations || command.payload) || prior.command.commandType !== command.commandType) throw Object.assign(new Error('id_conflict'), { code: 'id_conflict' });
    return { ok: true, duplicate: true, receipt: prior.receipt, records: prior.receipt.affectedRecordIds };
  }
  const result = businessDomain.execute(before, command, { today: U.today(), now: Date.now() });
  if (!command.expectedVersions) command.expectedVersions = result.requiredReferences;
  command.payloadHash = businessDomain.fingerprint(command.operations || command.payload);
  const retainedDependencies = new Set((before._commandJournal || []).filter(entry => !['cloudApplied', 'rejected'].includes(entry.status)).flatMap(entry => entry.dependencies || []));
  const journal = (before._commandJournal || []).map(entry => entry.status === 'cloudApplied' && !entry.noOpVerification && !retainedDependencies.has(entry.command.commandId) ? Object.assign({}, entry, { changes: [], legacyDependencies: [], command: { contractVersion: entry.command.contractVersion, commandId: entry.command.commandId, commandType: entry.command.commandType, actionId: entry.command.actionId, requestId: entry.command.requestId, payloadHash: entry.command.payloadHash, archived: true } }) : entry);
  const requiredKeys = new Set(result.requiredReferences.map(reference => reference.collection + ':' + reference.id));
  const dependencies = journal.filter(item => !['cloudApplied', 'rejected'].includes(item.status) && item.changes.some(change => requiredKeys.has(change.collection + ':' + change.id))).map(item => item.command.commandId);
  const legacyDependencies = before._outbox.concat(before._sync.dead).filter(entry => requiredKeys.has(entry.col + ':' + entry.id) && !journal.some(previous => previous.status !== 'cloudApplied' && previous.changes.some(change => change.collection === entry.col && change.id === entry.id))).map(copy);
  const entry = { command, changes: result.changes, dependencies, legacyDependencies, status: 'localSavedAwaitingSync', receipt: result.receipt, at: Date.now(), owner: session.openid };
  journal.push(entry);
  if (JSON.stringify(journal).length > 2000000) throw Object.assign(new Error('CAPACITY_LIMIT'), { code: 'CAPACITY_LIMIT' });
  result.snapshot._commandJournalVersion = 2;
  result.snapshot._commandJournal = journal;
  result.snapshot._outbox = before._outbox || [];
  result.snapshot._sync = before._sync;
  auth.check(session);
  cache = result.snapshot;
  try { domainCommit = true; save(); } catch (error) { cache = before; throw error; } finally { domainCommit = false; }
  return { ok: true, records: result.receipt.affectedRecordIds, receipt: result.receipt, changes: result.changes, command };
}
function verifyLocateNoOp(entry, receipt, verifiedRecords, proof) {
  const unknown = () => { throw auth.error('RESULT_UNKNOWN'); };
  if (!proof || !proof.account) unknown();
  auth.check(proof.account);
  const command = entry.command, identity = proof.commandIdentity;
  if (entry.owner !== proof.account.openid || !identity || identity.owner !== entry.owner || identity.commandId !== command.commandId || identity.commandType !== command.commandType || identity.payloadHash !== command.payloadHash || command.payloadHash !== businessDomain.fingerprint(command.payload)) unknown();
  if (command.commandType !== 'plot.locate' || command.operations || receipt.commandType !== command.commandType || receipt.actionId !== (command.actionId || '') || receipt.actionStatus !== 'cloudApplied' || receipt.source !== 'verified_cloud' || receipt.syncStatus !== 'synced' || !Array.isArray(receipt.affectedRecordIds) || receipt.affectedRecordIds.length || !Array.isArray(proof.changedRefs) || proof.changedRefs.length) unknown();
  const targets = entry.receipt.targetVersions || [], changes = entry.changes || [], references = command.expectedVersions || [];
  if (targets.length !== 1 || changes.length !== 1 || references.length !== 1 || !Array.isArray(verifiedRecords) || verifiedRecords.length !== 1) unknown();
  const target = targets[0], change = changes[0], verified = verifiedRecords[0], reference = references[0], record = verified.record;
  if (target.collection !== 'plots' || target.id !== command.payload.plotId || [change, verified, reference].some(value => value.collection !== target.collection || value.id !== target.id) || !change.next || change.next.id !== target.id || change.next.deletedAt || !record || record.deletedAt || record.id !== target.id || businessDomain.version(change.next) !== target.version || businessDomain.version(record) !== verified.version) unknown();
  const withoutCloudVersion = value => {
    const normalized = businessDomain.stable(Object.assign({}, value, { coordinateSystem: value.coordinateSystem === undefined ? 'gcj02' : value.coordinateSystem }));
    delete normalized.cloudVersion;
    return normalized;
  };
  if (JSON.stringify(withoutCloudVersion(change.next)) !== JSON.stringify(withoutCloudVersion(record))) unknown();
  for (const remote of entry.remoteChanges || []) {
    if (remote.collection !== target.collection || remote.id !== target.id || !remote.record || businessDomain.version(remote.record) !== verified.version) throw auth.error('VERSION_CONFLICT');
  }
  const executableRecord = record.coordinateSystem === undefined ? { ...record, coordinateSystem: 'gcj02' } : record;
  const result = businessDomain.execute({ plots: [executableRecord] }, { commandId: command.commandId, commandType: command.commandType, payload: command.payload }, { now: command.occurredAtMs });
  if (result.changes.length || result.requiredReferences.length !== 1 || result.requiredReferences[0].collection !== target.collection || result.requiredReferences[0].id !== target.id) unknown();
  return { commandIdentity: copy(identity), accountGeneration: proof.account.generation, target: { collection: target.collection, id: target.id, version: verified.version }, verifiedAt: Date.now() };
}
function translateLocateNoOpVersion(data, entry, record) {
  const target = entry.receipt.targetVersions[0], cloudVersion = entry.changes[0].next.cloudVersion;
  const versions = new Map([[target.version, businessDomain.version(record)]]);
  const dependencies = new Set([entry.command.commandId]);
  const translate = value => {
    if (record.cloudVersion === undefined) delete value.cloudVersion;
    else value.cloudVersion = copy(record.cloudVersion);
  };
  for (const next of data._commandJournal || []) {
    if (next.command.actionId || ['cloudApplied', 'rejected'].includes(next.status) || !(next.dependencies || []).some(id => dependencies.has(id))) continue;
    let translated = false;
    for (const reference of next.command.expectedVersions || []) {
      if (reference.collection !== target.collection || reference.id !== target.id || !versions.has(reference.version)) continue;
      reference.version = versions.get(reference.version);
      translated = true;
    }
    if (!translated) continue;
    dependencies.add(next.command.commandId);
    for (const change of next.changes || []) {
      if (change.collection !== target.collection || change.id !== target.id || !change.previous || !versions.has(businessDomain.version(change.previous)) || change.previous.cloudVersion !== cloudVersion || change.next && change.next.cloudVersion !== cloudVersion) continue;
      translate(change.previous);
      if (!change.next) continue;
      const previous = businessDomain.version(change.next);
      translate(change.next);
      const version = businessDomain.version(change.next);
      versions.set(previous, version);
      for (const received of next.receipt.targetVersions || []) {
        if (received.collection === target.collection && received.id === target.id && received.version === previous) received.version = version;
      }
    }
  }
  const local = data.plots.find(value => value.id === target.id);
  if (local && versions.has(businessDomain.version(local))) translate(local);
}
const business = {
  recordState(collection, id) {
    const entries = (db()._commandJournal || []).filter(entry => entry.changes.some(change => change.collection === collection && change.id === id) || (entry.receipt && entry.receipt.targetVersions || []).some(target => target.collection === collection && target.id === id));
    if (entries.some(entry => entry.status === 'conflict')) return '需要核对';
    if (entries.some(entry => !['cloudApplied', 'rejected'].includes(entry.status))) return '已保存';
    if (outbox().some(entry => entry.col === collection && entry.id === id)) return '已保存';
    const latest = entries[entries.length - 1], target = latest && (latest.receipt.targetVersions || []).find(target => target.collection === collection && target.id === id);
    return '已保存';
  },
  pending() { return (db()._commandJournal || []).filter(entry => entry.status !== 'cloudApplied' && entry.status !== 'rejected').map(copy); },
  receipt(commandId) { const entry = (db()._commandJournal || []).find(item => item.command.commandId === commandId); return entry && copy(entry.receipt); },
  entry(commandId) { const entry = (db()._commandJournal || []).find(item => item.command.commandId === commandId); return entry && copy(entry); },
  acknowledge(commandId, receipt, verifiedRecords, noOpProof) {
    updateSync(data => {
      const entry = (data._commandJournal || []).find(item => item.command.commandId === commandId);
      if (!entry) return;
      const unknown = () => { throw Object.assign(new Error('RESULT_UNKNOWN'), { code: 'RESULT_UNKNOWN' }); };
      if (!receipt || receipt.commandId !== commandId) unknown();
      const expected = entry.receipt.targetVersions || [];
      const received = receipt.targetVersions || [];
      if (expected.length && Array.isArray(receipt.targetVersions) && !received.length) {
        const verification = verifyLocateNoOp(entry, receipt, verifiedRecords, noOpProof);
        translateLocateNoOpVersion(data, entry, verifiedRecords[0].record);
        entry.status = 'cloudApplied';
        entry.receipt = Object.assign({}, entry.receipt, receipt, { localStatus: 'saved', syncStatus: 'synced' });
        entry.noOpVerification = verification;
        entry.error = '';
        delete entry.remoteChanges;
        return;
      }
      const key = target => target.collection + ':' + target.id;
      if (expected.length !== received.length || new Set(received.map(key)).size !== received.length) unknown();
      const translations = [];
      for (const target of expected) {
        const actual = received.find(value => key(value) === key(target));
        if (!actual) unknown();
        if (actual.version === target.version) continue;
        if (target.collection === 'tags' && receipt.source === 'verified_cloud' && receipt.actionStatus === 'cloudApplied') {
          translations.push({ ...target, previous: target.version, version: actual.version });
          continue;
        }
        const change = entry.changes.find(value => key(value) === key(target));
        const verified = (verifiedRecords || []).find(value => key(value) === key(target));
        const record = verified && verified.record;
        if (!change || !change.next || !record || target.collection !== 'seasons' || !record.deletionInfo || !Array.isArray(record.deletionInfo.shares) || ![businessDomain.version(record), businessDomain.fingerprint(record)].includes(actual.version) || businessDomain.version(change.next) !== businessDomain.version(record)) unknown();
        translations.push({ ...target, previous: businessDomain.fingerprint(change.next), version: businessDomain.version(record) });
      }
      for (const next of data._commandJournal || []) {
        if (next.command.actionId || !(next.dependencies || []).includes(commandId) || ['cloudApplied', 'rejected'].includes(next.status)) continue;
        for (const reference of next.command.expectedVersions || []) {
          const translation = translations.find(value => key(value) === key(reference) && value.previous === reference.version);
          if (translation) reference.version = translation.version;
        }
      }
      entry.status = 'cloudApplied';
      entry.receipt = Object.assign({}, entry.receipt, receipt, { localStatus: 'saved', syncStatus: 'synced' });
      entry.error = '';
    });
  },
  fail(commandId, error) { updateSync(data => { const entry = (data._commandJournal || []).find(item => item.command.commandId === commandId); if (entry) { entry.error = error.code || error.message || 'network'; entry.status = entry.error === 'VERSION_CONFLICT' || entry.error === 'SYNC_RACE' ? 'conflict' : 'failed'; } }); },
  resolveConflict(commandId, choice) {
    if (!['local', 'remote'].includes(choice)) throw new Error('Choose local or remote');
    const before = copy(db()), root = (before._commandJournal || []).find(entry => entry.command.commandId === commandId && entry.status === 'conflict');
    if (!root || !root.remoteChanges || !root.remoteChanges.length) throw new Error('请先拉取最新云记录再核对');
    const chain = new Set([commandId]);
    (before._commandJournal || []).forEach(entry => { if ((entry.dependencies || []).some(id => chain.has(id))) chain.add(entry.command.commandId); });
    const originals = before._commandJournal.filter(entry => chain.has(entry.command.commandId));
    const next = copy(before);
    const replace = (collection, id, record) => {
      if (collection === 'tags') next.tags = record ? copy(record) : businessDomain.normalizeTags({});
      else if (collection === 'weather') { const split = id.indexOf('@'), plot = id.slice(0, split), date = id.slice(split + 1); next.weather[plot] = next.weather[plot] || {}; if (record) next.weather[plot][date] = copy(record); else delete next.weather[plot][date]; }
      else { next[collection] = next[collection].filter(value => value.id !== id); if (record) next[collection].push(copy(record)); }
    };
    originals.slice().reverse().forEach(entry => entry.changes.forEach(change => replace(change.collection, change.id, change.previous)));
    originals.forEach(entry => (entry.remoteChanges || []).forEach(change => replace(change.collection, change.id, change.record)));
    next._commandJournal.forEach(entry => { if (chain.has(entry.command.commandId)) { entry.status = 'rejected'; entry.resolvedAt = Date.now(); entry.resolution = choice; } });
    if (choice === 'local') {
      const operation = originals.flatMap(entry => entry.command.operations || [{ commandType: entry.command.commandType, payload: entry.command.payload }]);
      const command = { contractVersion: 2, commandId: U.uid('reviewed'), commandType: operation[0].commandType, payload: operation[0].payload, ...(operation.length > 1 ? { operations: operation } : {}), source: 'user_conflict_review', replaces: Array.from(chain) };
      const result = businessDomain.execute(next, command, { today: U.today(), now: Date.now() });
      command.expectedVersions = result.requiredReferences;
      command.payloadHash = businessDomain.fingerprint(command.operations || command.payload);
      Object.assign(next, result.snapshot);
      next._commandJournal.push({ command, changes: result.changes, dependencies: [], legacyDependencies: [], status: 'localSavedAwaitingSync', receipt: result.receipt, owner: auth.requireSession().openid, at: Date.now() });
    }
    try { cache = next; domainCommit = true; save(); } catch (error) { cache = before; throw error; } finally { domainCommit = false; }
    return true;
  }
};
stock.movements = function (itemId) { return (db().tags.stockMoves || []).filter(item => !itemId || item.itemId === itemId).map(copy); };
stock.move = function (payload, options) { const next = Object.assign({ id: U.uid('movement') }, payload); return executeBusiness('stock.move', next, options); };
stock.updateMovement = function (payload, options) { return executeBusiness('stock.movement.update', payload, options); };
stock.initialize = function (payload, options) { return executeBusiness('stock.initialize', payload, options); };
stock.valuation = function (itemId) { const snapshot = copy(db()); return businessDomain.revalueStock(snapshot, itemId); };
costs.settlementOf = businessDomain.settlementOf;
costs.paidCents = businessDomain.paidCents;
costs.remainingAllocations = businessDomain.remainingAllocations;
costs.grainQuantity = businessDomain.grainQuantity;
accounts.summary = function (cutoff) { return businessDomain.accountSummary(db(), cutoff); };

// Guard before mutation, including methods that return live objects from db().
[tasks, memory, tags, costs, stock, accounts, recurring, trash, logs, weather, plots, seasons, varieties, tillage].forEach(group => {
  Object.keys(group).forEach(name => {
    const original = group[name];
    if (typeof original === 'function' && !['inited', 'settlementOf', 'movements'].includes(name) && /^(save|remove|add|rename|update|set|reset|move|put|init|apply|fire|complete|dismiss|reopen|purge|restore|empty|harvest|locate)/.test(name)) group[name] = function (...args) { auth.requireSession(); return original.apply(this, args); };
  });
});
module.exports = { tasks, memory, tags, costs, stock, accounts, recurring, trash, logs, weather, plots, seasons, varieties, tillage, business, executeBusiness, businessDomain, db, save, replaceAll, notify, outbox, updateSync, acknowledge, localSources, ownershipPending, keepLocal, claimLocal, readLocalSource, previewLocalSource, mergeLocalSource, discardAccount, archiveAccount, storageError: () => storageFailed, weatherId, dirOf, isIncome, isDebtOpen, allocTotal, pushAudit, setAuditSrc, softRemove, TRASH_DAYS, KEY, OUTBOX_KEY };

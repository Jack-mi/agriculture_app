const store = require('./store.js');
const constants = require('./const.js');
const diagnostics = require('./diagnostics.js');

let enabled = false;
let flushing = null;
let pulling = null;
let flushingOwner = '';
let pullingOwner = '';
const COLS = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags'];
const HARD_DEL_COLS = ['plots', 'seasons', 'tasks', 'memory'];
const OPENID_KEY = 'guyuji_openid';
const PROFILE_KEY = 'guyuji_profile';
const SUBS_KEY = 'guyuji_subs';
const LOGOUT_KEY = 'guyuji_manual_logout_v1';
const ACCOUNT_STATE_KEY = 'guyuji_account_state_v1';
const MAX_FAILS = 5;
const PULL_OVERLAP_MS = 10 * 60 * 1000;
const CLIENT_PAGE_SIZE = 20;

function account() { return wx.getStorageSync(OPENID_KEY) || ''; }
function accountState() { return wx.getStorageSync(ACCOUNT_STATE_KEY) || { status: 'active' }; }
function manuallyLoggedOut() { return !!wx.getStorageSync(LOGOUT_KEY); }
function syncBlocked() { return manuallyLoggedOut() || accountState().status === 'deleted'; }
function checkIdentity(expected) {
  if (!expected || account() !== expected) { const error = new Error('account_changed'); error.code = 'account_changed'; throw error; }
}
function checkAccount(expected) {
  checkIdentity(expected);
  if (store.db()._owner !== expected || store.ownershipPending()) throw new Error('local_owner_required');
}

function db() { return wx.cloud.database(); }
function copy(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
function clean(value) {
  if (Array.isArray(value)) return value.filter(item => item !== undefined).map(clean);
  if (value && typeof value === 'object') {
    const result = {};
    Object.keys(value).sort().forEach(key => {
      if (value[key] !== undefined && key !== '_id' && key !== '_openid' && key !== '_owner' && key !== '_localReviewed' && key !== '_sync' && key !== '_outbox' && key !== 'uploadFailed') result[key] = clean(value[key]);
    });
    return result;
  }
  return value;
}
function same(left, right) { return JSON.stringify(clean(left)) === JSON.stringify(clean(right)); }
function message(error) { return String(error && (error.errMsg || error.message) || error).slice(0, 200); }
function notFound(error) {
  return error && (error.code === 'DATABASE_DOCUMENT_NOT_EXIST' || /(?:document|record|文档).*(?:does not exist|not exist|not found|不存在)/i.test(message(error)));
}
function init(env) {
  enabled = false;
  if (!env || !wx.cloud) return;
  try { wx.cloud.init({ env, traceUser: true }); enabled = true; } catch (error) { enabled = false; diagnostics.report('app.init', error); }
}
async function login(options) {
  if (!enabled || (manuallyLoggedOut() && !(options && options.reconnect))) return null;
  if (options && options.reconnect) wx.removeStorageSync(LOGOUT_KEY);
  const owner = account();
  let response;
  try { response = await wx.cloud.callFunction({ name: 'login' }); } catch (error) { diagnostics.report('auth.login', error, { owner }); return null; }
  const result = response.result || {};
  if (manuallyLoggedOut() && !(options && options.reconnect)) throw new Error('account_changed');
  const current = account();
  if ((owner && current !== owner) || (!owner && current && current !== result.openid) || (owner && result.openid && result.openid !== owner)) throw new Error('account_changed');
  wx.setStorageSync(ACCOUNT_STATE_KEY, { status: result.status || (result.deleted ? 'deleted' : 'active') });
  if (result.openid) wx.setStorageSync(OPENID_KEY, result.openid);
  if (result.isNew) wx.setStorageSync('guyuji_account_created_notice', 1);
  if (result.deleted || result.status === 'deleted') return null;
  if (result.user) wx.setStorageSync(PROFILE_KEY, { nickName: result.user.nickName || '', avatarUrl: result.user.avatarUrl || '' });
  if (result.user && result.user.subs) wx.setStorageSync(SUBS_KEY, result.user.subs);
  return result.openid || null;
}
function logout() {
  wx.setStorageSync(LOGOUT_KEY, 1);
  [OPENID_KEY, PROFILE_KEY, SUBS_KEY].forEach(key => wx.removeStorageSync(key));
  wx.setStorageSync(ACCOUNT_STATE_KEY, { status: 'logged_out' });
}
async function accountAction(action) {
  const owner = account();
  if (!enabled || !owner) throw new Error('noauth');
  const response = await wx.cloud.callFunction({ name: 'login', data: { action } });
  checkIdentity(owner);
  const result = response.result || {};
  if (!result.ok) throw new Error(result.reason || 'account_action_failed');
  wx.setStorageSync(ACCOUNT_STATE_KEY, { status: result.status || 'active', deletionScheduledAt: result.deletionScheduledAt || 0 });
  return result;
}
function requestDeletion() {
  const current = status();
  if (current.pending || current.dead || current.conflicts || current.pullError || current.attachments) return Promise.reject(new Error('sync_required'));
  return accountAction('requestDeletion');
}
function cancelDeletion() { return accountAction('cancelDeletion'); }
function reactivate() { return accountAction('reactivate'); }
function subs() { return wx.getStorageSync(SUBS_KEY) || {}; }
async function subInc(kind, amount) {
  const owner = account();
  if (enabled && !owner) throw new Error('noauth');
  const current = copy(subs());
  current[kind] = (current[kind] || 0) + (amount || 1);
  wx.setStorageSync(SUBS_KEY, current);
  if (!enabled) return current;
  let response;
  try { response = await wx.cloud.callFunction({ name: 'login', data: { subInc: { [kind]: amount || 1 } } }); } catch (error) { return current; }
  checkIdentity(owner);
  if (response.result && response.result.openid && response.result.openid !== owner) throw new Error('account_changed');
  const user = (response.result || {}).user;
  if (user && user.subs) wx.setStorageSync(SUBS_KEY, user.subs);
  return subs();
}
function profile() { return wx.getStorageSync(PROFILE_KEY) || { nickName: '', avatarUrl: '' }; }
async function updateProfileRaw(patch) {
  const owner = account();
  if (enabled && !owner) throw new Error('noauth');
  const current = profile();
  const next = { nickName: patch.nickName !== undefined ? String(patch.nickName).trim().slice(0, 32) : current.nickName, avatarUrl: patch.avatarUrl !== undefined ? patch.avatarUrl : current.avatarUrl };
  if (enabled && /^(wxfile:\/\/|http:\/\/tmp)/.test(next.avatarUrl)) {
    const uploaded = await wx.cloud.uploadFile({ cloudPath: 'avatars/' + owner + '-' + Date.now() + '.png', filePath: next.avatarUrl });
    checkIdentity(owner);
    if (!uploaded || !uploaded.fileID) throw new Error('Missing avatar fileID');
    next.avatarUrl = uploaded.fileID;
  }
  wx.setStorageSync(PROFILE_KEY, next);
  if (enabled) {
    checkIdentity(owner);
    const response = await wx.cloud.callFunction({ name: 'login', data: next });
    checkIdentity(owner);
    if (response.result && response.result.openid && response.result.openid !== owner) throw new Error('account_changed');
  }
  return next;
}
function updateProfile(patch) {
  const owner = account();
  return updateProfileRaw(patch).catch(error => { diagnostics.report('profile.save', error, { owner }); throw error; });
}
function state() { return store.db()._sync; }
function conflict(data, entry, remote, reason, remoteDocId) {
  const list = data._sync.conflicts;
  if (list.some(item => !item.resolvedAt && item.col === entry.col && item.id === entry.id && item.version === entry.version && same(item.remote, remote))) return;
  list.push({ key: entry.col + ':' + entry.id + ':' + entry.version + ':' + list.length, col: entry.col, id: entry.id, version: entry.version, op: entry.op, local: copy(entry.data), base: copy(entry.base), remote: copy(remote), fields: copy(entry.fields), remoteDocId, at: Date.now(), reason });
}
function conflictError(entry, remote, reason, remoteDocId) {
  store.updateSync(data => conflict(data, entry, remote, reason, remoteDocId));
  const error = new Error(reason);
  error.code = 'SYNC_CONFLICT';
  return error;
}
function reportConflicts(owner) {
  const reported = [];
  state().conflicts.filter(item => !item.resolvedAt && !item.reportedAt).forEach(item => {
    const eventId = diagnostics.report('sync.conflict', { code: 'SYNC_CONFLICT' }, { owner, entityType: ['memory', 'weather', 'tags'].includes(item.col) ? item.col : item.col.slice(0, -1), entityId: item.id });
    if (eventId) reported.push(item.key);
  });
  if (reported.length) store.updateSync((data, sync) => {
    // Persist the receipt per evidence snapshot, not just the logging time window.
    sync.conflicts.filter(item => reported.includes(item.key)).forEach(item => { item.reportedAt = Date.now(); });
  });
}
async function readRemote(name, id, owner) {
  checkAccount(owner);
  // doc.get conflates missing records with permission errors in the client SDK.
  const response = await db().collection(name).where({ _id: id, _openid: owner }).limit(1).get();
  checkAccount(owner);
  if (!response || !Array.isArray(response.data)) throw new Error('Invalid document response');
  return response.data[0] || null;
}
function remoteRecord(record, name) {
  if (!record) return null;
  const result = clean(record);
  if (name !== 'tags' && name !== 'weather') result.id = record._id || result.id;
  return result;
}
function comparable(value) {
  if (!value) return value;
  const result = clean(value);
  delete result.syncRevision;
  if (result.plotId && result.date && result.id === undefined && result.t !== undefined) {
    delete result.plotId;
    delete result.date;
  }
  if (result.src === 'api' && result.t !== undefined && result.p !== undefined) delete result.updatedAt;
  return result;
}
function equalRecord(left, right) { return same(comparable(left), comparable(right)); }
function tagsSnapshot(remote) {
  const cost = {};
  constants.COST_CATS.forEach(category => { cost[category.key] = category.subs.slice(); });
  return Object.assign({
    cost, income: constants.INCOME_CATS.map(category => category.name), log: copy(constants.DEFAULT_LOG_TAGS),
    templates: [], stock: [], stockInit: false, recurring: [], logStock: true,
    accounts: copy(constants.DEFAULT_ACCOUNTS), accountsVer: constants.ACCOUNTS_VER
  }, copy(remote || {}));
}
function expectation(record) {
  const command = db().command;
  const where = { _id: record._id };
  ['updatedAt', 'syncRevision'].forEach(key => { where[key] = record[key] === undefined ? command.exists(false) : record[key]; });
  if (record._openid) where._openid = record._openid;
  return where;
}
async function writeRemote(name, id, previous, next, owner) {
  checkAccount(owner);
  const collection = db().collection(name);
  if (!previous) {
    if (!next) {
      try { await collection.doc(id).remove(); } catch (error) { if (!notFound(error)) throw error; }
      checkAccount(owner);
      return;
    }
    await collection.add({ data: Object.assign({ _id: id }, next) });
    checkAccount(owner);
    return;
  }
  const query = collection.where(expectation(previous));
  let result;
  if (!next) result = await query.remove();
  else {
    const patch = {};
    const command = db().command;
    Object.keys(next).forEach(key => { patch[key] = next[key] && typeof next[key] === 'object' ? command.set(next[key]) : next[key]; });
    Object.keys(clean(previous)).forEach(key => { if (!(key in next)) patch[key] = command.remove(); });
    result = await query.update({ data: patch });
  }
  const count = result && result.stats && result.stats[next ? 'updated' : 'removed'];
  checkAccount(owner);
  if (count !== 1) {
    const error = new Error('Cloud record changed during sync');
    error.code = 'SYNC_RACE';
    throw error;
  }
}
async function pushTags(entry, owner) {
  const records = await pullCol('tags', 0, owner);
  checkAccount(owner);
  const id = state().tagsDocId || records[0] && records[0]._id;
  const previous = records.find(record => record._id === id) || null;
  const remote = remoteRecord(previous, 'tags') || {};
  const next = Object.assign({}, remote);
  if (!entry.fields) {
    if (previous && !equalRecord(remote, entry.data)) throw conflictError(entry, remote, 'Legacy tags change needs conflict review', id);
    Object.assign(next, clean(entry.data || {}));
  } else {
    const snapshot = tagsSnapshot(remote);
    for (const field of entry.fields) {
      if (previous && !same((entry.base || {})[field], snapshot[field]) && !same((entry.data || {})[field], snapshot[field])) throw conflictError(entry, remote, 'Tags field changed on another device: ' + field, id);
      if (Object.prototype.hasOwnProperty.call(entry.data || {}, field)) next[field] = copy(entry.data[field]);
      else delete next[field];
    }
    next.updatedAt = Math.max(Date.now(), (remote.updatedAt || 0) + 1, (entry.data || {}).updatedAt || 0);
    next.revision = Math.max(remote.revision || 0, (entry.data || {}).revision || 0) + 1;
  }
  next.syncRevision = entry.version;
  if (!previous && id) throw conflictError(entry, null, 'Cloud tags document was deleted', id);
  let writtenId = id;
  if (previous) {
    try { await writeRemote('tags', id, previous, clean(next), owner); }
    catch (error) {
      checkAccount(owner);
      if (error.code === 'SYNC_RACE') throw conflictError(entry, remoteRecord(await readRemote('tags', id, owner), 'tags'), message(error), id);
      throw error;
    }
  } else {
    const result = await db().collection('tags').add({ data: clean(next) });
    checkAccount(owner);
    writtenId = result._id;
    if (!writtenId) throw new Error('Missing tags document ID');
  }
  store.updateSync((data, sync) => {
    sync.tagsDocId = writtenId;
    const latest = data._outbox.find(item => item.col === 'tags' && item.id === entry.id);
    if (latest && latest.version === entry.version) {
      data.tags = tagsSnapshot(next);
    }
  });
  return next;
}
async function pushOne(entry, owner) {
  if (entry.col === 'tags') return pushTags(entry, owner);
  const previous = await readRemote(entry.col, entry.id, owner);
  checkAccount(owner);
  const remote = remoteRecord(previous, entry.col);
  const next = entry.op === 'remove' ? null : clean(entry.data);
  if (!next && entry.op !== 'remove') throw new Error('Pending record has no saved payload');
  if ((previous || next) && equalRecord(remote, next)) return remote;
  if (previous && (entry.base === undefined || !equalRecord(remote, entry.base))) throw conflictError(entry, remote, 'Record changed on another device');
  if (!previous && entry.base && next) throw conflictError(entry, null, 'Record deleted on another device');
  if (next) {
    next.syncRevision = entry.version;
    if (entry.col === 'weather') {
      const split = entry.id.indexOf('@');
      next.plotId = entry.id.slice(0, split);
      next.date = entry.id.slice(split + 1);
    }
  }
  try { await writeRemote(entry.col, entry.id, previous, next, owner); }
  catch (error) {
    checkAccount(owner);
    if (error.code === 'SYNC_RACE') throw conflictError(entry, remoteRecord(await readRemote(entry.col, entry.id, owner), entry.col), message(error));
    throw error;
  }
  return next;
}
function markFail(entry, error) {
  if (error.code === 'SYNC_CONFLICT') return;
  diagnostics.report('sync.push', error, { entityType: ['memory', 'weather', 'tags'].includes(entry.col) ? entry.col : entry.col.slice(0, -1), entityId: entry.id });
  store.updateSync((data, sync) => {
    const latest = data._outbox.find(item => item.col === entry.col && item.id === entry.id && item.version === entry.version);
    if (!latest) return;
    latest.fails = (latest.fails || 0) + 1;
    latest.error = message(error);
    if (latest.fails > MAX_FAILS) {
      sync.dead.push(Object.assign({}, copy(latest), { deadAt: Date.now() }));
      data._outbox = data._outbox.filter(item => item !== latest);
    }
  });
}
function retryDead() {
  const count = state().dead.length;
  store.updateSync((data, sync) => {
    sync.dead.forEach(entry => {
      if (!data._outbox.some(item => item.col === entry.col && item.id === entry.id)) data._outbox.push(Object.assign({}, entry, { fails: 0, error: '' }));
    });
    sync.dead = [];
  });
  return count;
}
function attachmentStatus() {
  let attachments = 0;
  let attachmentFailed = 0;
  store.db().costs.forEach(cost => (cost.attachments || []).forEach(item => {
    if (item && item.localPath && !item.fileID) { attachments++; if (item.uploadFailed) attachmentFailed++; }
  }));
  return { attachments, attachmentFailed };
}
function status() {
  const pending = store.outbox();
  const current = state();
  const files = attachmentStatus();
  const conflicts = current.conflicts.filter(item => !item.resolvedAt).length;
  const pullError = Object.values(current.pullErrors).filter(Boolean).join('; ');
  const failed = pending.filter(entry => entry.fails).length + current.dead.length;
  const ownershipPending = store.ownershipPending();
  return Object.assign({ enabled, pending: pending.length, failed, dead: current.dead.length, conflicts, pullError, pullErrors: copy(current.pullErrors), ownershipPending, dirty: !!(ownershipPending || pending.length || current.dead.length || conflicts || files.attachments || pullError || store.storageError()), syncedAt: current.syncedAt || 0, lastPullAt: Math.max(0, ...Object.values(current.pullAt)), collectionPullAt: copy(current.pullAt), storageError: store.storageError(), busy: !!flushing, pulling: !!pulling }, files);
}
function flush() {
  if (!enabled || syncBlocked()) return Promise.resolve(status());
  const owner = account();
  if (!owner) return Promise.resolve(status());
  if (store.ownershipPending()) return Promise.resolve(status());
  if (flushing) return flushingOwner === owner ? flushing : Promise.reject(new Error('account_changed'));
  flushingOwner = owner;
  flushing = (async () => {
    let pushed = 0;
    let errors = 0;
    const uploaded = await require('./attach.js').flushAll();
    checkAccount(owner);
    const queue = store.outbox().sort((left, right) => left.at - right.at);
    for (const entry of queue) {
      checkAccount(owner);
      if (!store.outbox().some(item => item.version === entry.version)) continue;
      if (state().conflicts.some(item => !item.resolvedAt && item.col === entry.col && item.id === entry.id && item.version === entry.version)) continue;
      try {
        const written = await pushOne(entry, owner);
        checkAccount(owner);
        store.acknowledge(entry, written);
        pushed++;
      } catch (error) {
        checkAccount(owner);
        errors++;
        if (store.storageError()) throw error;
        markFail(entry, error);
      }
    }
    reportConflicts(owner);
    const result = status();
    if (!result.dirty && !errors && (pushed || uploaded)) store.updateSync((data, sync) => { sync.syncedAt = Date.now(); });
    return Object.assign(status(), { pushed, uploaded, errors, busy: false });
  })().finally(() => { flushing = null; flushingOwner = ''; });
  return flushing;
}
async function pullCol(name, since, owner) {
  checkAccount(owner);
  const collection = db().collection(name);
  const where = since ? { updatedAt: db().command.gt(since) } : {};
  const before = await collection.where(where).count();
  checkAccount(owner);
  if (!before || !Number.isInteger(before.total)) throw new Error('Missing collection count: ' + name);
  const records = [];
  const ids = new Set();
  let offset = 0;
  while (true) {
    checkAccount(owner);
    const response = await collection.where(where).orderBy('_id', 'asc').skip(offset).limit(CLIENT_PAGE_SIZE).get();
    checkAccount(owner);
    if (!response || !Array.isArray(response.data)) throw new Error('Invalid collection response: ' + name);
    for (const record of response.data) {
      if (!record._id || ids.has(record._id)) throw new Error('Incomplete or repeated page: ' + name);
      ids.add(record._id);
      records.push(record);
    }
    offset += response.data.length;
    if (response.data.length < CLIENT_PAGE_SIZE) break;
    if (offset > before.total) throw new Error('Collection changed during pagination: ' + name);
  }
  const after = await collection.where(where).count();
  checkAccount(owner);
  if (before.total !== after.total || records.length !== after.total) throw new Error('Incomplete collection snapshot: ' + name);
  return records;
}
function mergeCol(data, name, records) {
  records.forEach(record => {
    const incoming = remoteRecord(record, name);
    const index = data[name].findIndex(item => item.id === incoming.id);
    const local = data[name][index];
    const pending = data._outbox.concat(data._sync.dead).find(entry => entry.col === name && entry.id === incoming.id);
    if (pending) {
      if (!equalRecord(incoming, pending.base) && !equalRecord(incoming, pending.data)) conflict(data, pending, incoming, 'Pulled remote change while local change is pending');
      return;
    }
    if (incoming.deletedAt && incoming.deletedAt <= Date.now() - store.TRASH_DAYS * 86400000) {
      if (index >= 0 && (!local.updatedAt || local.updatedAt <= incoming.updatedAt)) data[name].splice(index, 1);
      return;
    }
    if (index < 0) data[name].push(incoming);
    else if ((incoming.updatedAt || 0) >= (local.updatedAt || 0)) data[name][index] = incoming;
  });
}
function mergeWeather(data, records) {
  records.forEach(record => {
    const split = record._id.indexOf('@');
    if (split < 0) return;
    const plotId = record._id.slice(0, split), date = record._id.slice(split + 1);
    const map = data.weather[plotId] || (data.weather[plotId] = {});
    const local = map[date];
    const incoming = clean({ t: record.t, p: record.p, wind: record.wind, src: record.src || 'api', updatedAt: record.updatedAt || 0 });
    const pending = data._outbox.concat(data._sync.dead).find(entry => entry.col === 'weather' && entry.id === record._id);
    if (pending) {
      if (!equalRecord(incoming, pending.base) && !equalRecord(incoming, pending.data)) conflict(data, pending, incoming, 'Pending weather change');
      return;
    }
    if (local && local.src === 'manual' && incoming.src !== 'manual') return;
    if (!local || (incoming.updatedAt || 0) >= (local.updatedAt || 0)) map[date] = incoming;
  });
}
function mergeTags(data, records) {
  const sorted = records.slice().sort((left, right) => (left.updatedAt || 0) - (right.updatedAt || 0) || left._id.localeCompare(right._id));
  const latest = sorted[sorted.length - 1];
  const remoteDocId = latest ? latest._id : data._sync.tagsDocId;
  if (!latest && !remoteDocId) return;
  const remote = latest ? clean(latest) : null;
  if (latest) data._sync.tagsDocId = remoteDocId;
  const pending = data._outbox.concat(data._sync.dead).find(entry => entry.col === 'tags');
  const next = tagsSnapshot(remote);
  if (pending) {
    if (!latest) conflict(data, pending, null, 'Cloud tags document was deleted', remoteDocId);
    if (!pending.fields) {
      if (latest && !equalRecord(remote, pending.data)) conflict(data, pending, remote, 'Legacy pending tags need review', remoteDocId);
      return;
    }
    pending.fields.forEach(field => {
      if (latest && !same((pending.base || {})[field], next[field]) && !same((pending.data || {})[field], next[field])) conflict(data, pending, remote, 'Pending tags field conflicts: ' + field, remoteDocId);
      if (Object.prototype.hasOwnProperty.call(data.tags, field)) next[field] = copy(data.tags[field]);
      else delete next[field];
    });
    ['updatedAt', 'revision'].forEach(field => { if (data.tags[field] !== undefined) next[field] = data.tags[field]; });
  }
  else if (!latest) delete data._sync.tagsDocId;
  data.tags = next;
}
async function reconcile(owner) {
  if (!enabled) return false;
  owner = owner || account();
  if (!owner) return false;
  if (store.ownershipPending()) return false;
  checkAccount(owner);
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  if (HARD_DEL_COLS.every(name => state().reconcileAt[name] === today)) return false;
  const snapshots = {};
  try {
    for (const name of HARD_DEL_COLS) {
      if (state().pullErrors[name]) return false;
      snapshots[name] = await pullCol(name, 0, owner);
    }
  } catch (error) {
    checkAccount(owner);
    diagnostics.report('sync.reconcile', error, { owner });
    store.updateSync((data, sync) => { sync.pullErrors.reconcile = message(error); });
    return false;
  }
  checkAccount(owner);
  store.updateSync((data, sync) => {
    HARD_DEL_COLS.forEach(name => {
      const ids = new Set(snapshots[name].map(record => record._id));
      const pending = data._outbox.concat(sync.dead);
      mergeCol(data, name, snapshots[name]);
      data[name] = data[name].filter(item => ids.has(item.id) || pending.some(entry => entry.col === name && entry.id === item.id));
      sync.reconcileAt[name] = today;
    });
    delete sync.pullErrors.reconcile;
  });
  return true;
}
function pull() {
  if (!enabled || syncBlocked()) return Promise.resolve(status());
  const owner = account();
  if (!owner) return Promise.resolve(status());
  if (store.ownershipPending()) return Promise.resolve(status());
  if (pulling) return pullingOwner === owner ? pulling : Promise.reject(new Error('account_changed'));
  pullingOwner = owner;
  pulling = (async () => {
    for (const name of COLS) {
      checkAccount(owner);
      const since = name === 'tags' ? 0 : Math.max(0, (state().pullAt[name] || 0) - PULL_OVERLAP_MS);
      let records;
      try { records = await pullCol(name, since, owner); }
      catch (error) {
        checkAccount(owner);
        diagnostics.report('sync.pull', error, { owner, entityType: ['memory', 'weather', 'tags'].includes(name) ? name : name.slice(0, -1) });
        store.updateSync((data, sync) => { sync.pullErrors[name] = message(error); });
        continue;
      }
      checkAccount(owner);
      store.updateSync((data, sync) => {
        if (name === 'tags') mergeTags(data, records);
        else if (name === 'weather') mergeWeather(data, records);
        else mergeCol(data, name, records);
        const maxAt = records.reduce((maximum, record) => Math.max(maximum, record.updatedAt || 0), sync.pullAt[name] || 0);
        sync.pullAt[name] = Math.min(Date.now(), maxAt);
        delete sync.pullErrors[name];
      });
    }
    await reconcile(owner);
    checkAccount(owner);
    reportConflicts(owner);
    return Object.assign(status(), { pulling: false });
  })().finally(() => { pulling = null; pullingOwner = ''; });
  return pulling;
}
function conflicts() { return copy(state().conflicts); }
function resolveConflict(key, choice) {
  if (choice !== 'local' && choice !== 'remote') throw new Error('Choose local or remote');
  store.updateSync((data, sync) => {
    const item = sync.conflicts.find(record => record.key === key && !record.resolvedAt);
    if (!item) throw new Error('Conflict not found');
    const current = data._outbox.concat(sync.dead).find(entry => entry.col === item.col && entry.id === item.id);
    if (!current || current.version !== item.version) throw new Error('Local change has advanced; review the latest conflict');
    data._outbox = data._outbox.filter(entry => !(entry.col === item.col && entry.id === item.id));
    sync.dead = sync.dead.filter(entry => !(entry.col === item.col && entry.id === item.id));
    if (choice === 'local') {
      data._outbox.push(Object.assign({}, current, { base: copy(item.remote), fails: 0, error: '' }));
      if (item.col === 'tags' && !item.remote) delete sync.tagsDocId;
    }
    else if (item.col === 'tags') {
      data.tags = tagsSnapshot(item.remote);
      if (!item.remote) delete sync.tagsDocId;
      else if (item.remoteDocId) sync.tagsDocId = item.remoteDocId;
    }
    else if (item.col === 'weather') {
      const split = item.id.indexOf('@');
      const map = data.weather[item.id.slice(0, split)] || (data.weather[item.id.slice(0, split)] = {});
      if (item.remote) map[item.id.slice(split + 1)] = copy(item.remote);
      else delete map[item.id.slice(split + 1)];
    } else {
      data[item.col] = data[item.col].filter(record => record.id !== item.id);
      if (item.remote) data[item.col].push(copy(item.remote));
    }
    sync.conflicts.filter(record => !record.resolvedAt && record.col === item.col && record.id === item.id && record.version === item.version).forEach(record => { record.resolvedAt = Date.now(); record.choice = choice; });
  });
}

module.exports = { init, login, logout, requestDeletion, cancelDeletion, reactivate, accountState, manuallyLoggedOut, flush, pull, status, retryDead, reconcile, profile, updateProfile, subs, subInc, conflicts, resolveConflict };

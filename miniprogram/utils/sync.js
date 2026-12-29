const auth = require('./auth.js');
const store = require('./store.js');
const constants = require('./const.js');
const diagnostics = require('./diagnostics.js');
const startupTrace = require('./startup-trace.js');
const tutorial = require('./tutorial.js');

let enabled = false;
let flushing = null;
let pulling = null;
let flushingOwner = '';
let pullingOwner = '';
const COLS = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags'];
const HARD_DEL_COLS = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'];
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
function syncBlocked() { return !auth.isAuthenticated(); }
function checkIdentity(expected) {
  if (!expected || account() !== expected) { const error = new Error('account_changed'); error.code = 'account_changed'; throw error; }
}
function checkAccount(expected) {
  if (typeof expected === 'object') { auth.check(expected); expected = expected.openid; }
  checkIdentity(expected);
  auth.requireSession();
  if (store.db()._owner !== expected) throw new Error('local_owner_required');
}

function copy(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
function clean(value) {
  if (Array.isArray(value)) return value.filter(item => item !== undefined).map(clean);
  if (value && typeof value === 'object') {
    const result = {};
    Object.keys(value).sort().forEach(key => {
      if (value[key] !== undefined && key !== '_id' && key !== '_openid' && key !== '_owner' && key !== '_localReviewed' && key !== '_sync' && key !== '_outbox' && key !== 'localPath' && key !== 'uploadFailed') result[key] = clean(value[key]);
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
  try { wx.cloud.init({ env, traceUser: true }); enabled = true; auth.installCloud(); } catch (error) { enabled = false; diagnostics.report('app.init', error); }
}
async function login(options) {
  const openid = await auth.login(options);
  if (!openid || !auth.isAuthenticated()) return openid;
  await syncTutorial();
  return openid;
}
async function syncTutorial() {
  if (!auth.isAuthenticated()) return;
  const local = tutorial.completion();
  if (!local) return;
  const cached = auth.userCache().tutorial || {};
  if ((cached.tutorialResetAt || 0) !== local.tutorialResetAt || (cached.tutorialRequiredVersion || 0) > local.tutorialVersion) return;
  const remote = cached.tutorialVersionSeen || 0;
  if (local.tutorialVersion > remote) {
    const snapshot = auth.requireSession();
    if (local.owner !== snapshot.openid) return;
    try {
      const result = (await auth.call({ name: 'login', data: { action: 'tutorial.complete', tutorialVersion: local.tutorialVersion, tutorialResetAt: local.tutorialResetAt } })).result;
      auth.check(snapshot);
      if (!result || !result.ok || !result.user || (result.user.tutorialVersionSeen || 0) < local.tutorialVersion) throw auth.error(result && result.reason || 'tutorial_sync_failed');
      auth.cacheUser(result);
    } catch (error) {
      if (error.code === 'account_changed') throw error;
      // Login and saved records remain usable when this optional state cannot sync.
    }
  }
}
function logout() { auth.logout(); }
async function accountAction(action) {
  auth.requireSession(true);
  const response = await auth.call({ name: 'login', data: { action } }, true);
  const result = response.result || {};
  if (!result.ok) throw auth.error(result.reason || 'account_action_failed');
  auth.lifecycle(result);
  return result;
}
function requestDeletion() {
  const current = status();
  const chat = require('./chatlog.js').status();
  const activity = require('./activity.js').status();
  if (current.dirty || chat.pending || chat.error || activity.pending || activity.error || subscriptionStatus().pending) return Promise.reject(auth.error('sync_required'));
  return accountAction('requestDeletion');
}
function cancelDeletion() { return accountAction('cancelDeletion'); }
function reactivate() { return accountAction('reactivate'); }
function subs() { return auth.isAuthenticated() ? auth.userCache().subs || {} : {}; }
function profile() { return auth.isAuthenticated() ? auth.userCache().profile || { nickName: '', avatarUrl: '' } : { nickName: '', avatarUrl: '' }; }
function subscriptionStatus() {
  if (!auth.isAuthenticated()) return { pending: 0 };
  return { pending: (wx.getStorageSync('guyuji_sub_pending_' + account()) || []).length };
}
function registerSubscriptions(kinds, registrationId) {
  const snapshot = auth.requireSession();
  const key = 'guyuji_sub_pending_' + snapshot.openid;
  const item = { registrationId, kinds };
  const queue = wx.getStorageSync(key) || [];
  if (!queue.some(value => value.registrationId === registrationId)) wx.setStorageSync(key, queue.concat(item));
  return flushSubscriptions();
}
let subscriptionTask;
let subscriptionGeneration;
function flushSubscriptions() {
  const snapshot = auth.requireSession();
  if (subscriptionTask) return subscriptionGeneration === snapshot.generation ? subscriptionTask : Promise.reject(auth.error('account_changed'));
  subscriptionGeneration = snapshot.generation;
  const key = 'guyuji_sub_pending_' + snapshot.openid;
  subscriptionTask = (async () => {
    while ((wx.getStorageSync(key) || []).length) {
      const item = wx.getStorageSync(key)[0];
      const result = (await auth.call({ name: 'userRecords', data: Object.assign({ action: 'registerSubscriptions' }, item) })).result;
      auth.check(snapshot);
      if (!result || !result.ok) throw auth.error(result && result.reason || 'storage');
      auth.cacheUser(result);
      wx.setStorageSync(key, (wx.getStorageSync(key) || []).filter(value => value.registrationId !== item.registrationId));
    }
    return subscriptionStatus();
  })().finally(() => { subscriptionTask = null; });
  return subscriptionTask;
}
async function updateProfile(patch) {
  const snapshot = auth.requireSession();
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(field => !['nickname', 'nickName', 'verifiedAvatarRef', 'avatarUrl', 'profileVersion'].includes(field))) throw auth.error('badargs');
  if (patch.nickname !== undefined && patch.nickName !== undefined && patch.nickname !== patch.nickName || patch.verifiedAvatarRef !== undefined && patch.avatarUrl !== undefined && patch.verifiedAvatarRef !== patch.avatarUrl) throw auth.error('badargs');
  const nickname = patch.nickname === undefined ? patch.nickName : patch.nickname;
  if (nickname !== undefined && (typeof nickname !== 'string' || nickname.length > 32)) throw auth.error('badargs');
  const current = profile();
  const next = { action: 'profile.update', profileVersion: patch.profileVersion === undefined ? auth.userCache().version : patch.profileVersion };
  if (!Number.isSafeInteger(next.profileVersion) || next.profileVersion < 1) throw auth.error('profile_version_required');
  if (nickname !== undefined) next.nickname = nickname.trim();
  if (patch.verifiedAvatarRef !== undefined) {
    if (typeof patch.verifiedAvatarRef !== 'string' || !patch.verifiedAvatarRef.startsWith('cloud://')) throw auth.error('badargs');
    next.verifiedAvatarRef = patch.verifiedAvatarRef;
  } else if (patch.avatarUrl !== undefined) {
    if (typeof patch.avatarUrl !== 'string') throw auth.error('badargs');
    if (patch.avatarUrl && patch.avatarUrl !== current.avatarUrl) next.verifiedAvatarRef = patch.avatarUrl;
    else if (!patch.avatarUrl && current.avatarUrl) throw auth.error('badargs');
  }
  if (next.nickname === undefined && next.verifiedAvatarRef === undefined) {
    if (patch.avatarUrl && patch.avatarUrl === current.avatarUrl) return Object.assign({}, current, { profileVersion: auth.userCache().version, localStatus: 'unchanged', cloudStatus: 'unchanged' });
    throw auth.error('badargs');
  }
  if (next.verifiedAvatarRef && !next.verifiedAvatarRef.startsWith('cloud://')) {
    const uploaded = await module.exports.uploadFile(next.verifiedAvatarRef, 'avatars');
    if (!uploaded || !uploaded.fileID) throw auth.error('Missing avatar fileID');
    next.verifiedAvatarRef = uploaded.fileID;
  }
  auth.check(snapshot);
  const result = (await auth.call({ name: 'login', data: next })).result;
  auth.check(snapshot);
  if (!result || !result.ok) throw auth.error(result && result.reason || 'storage');
  if (result.openid !== snapshot.openid || !result.user || typeof result.user.nickName !== 'string' || typeof result.user.avatarUrl !== 'string' || result.profileVersion !== result.version || !Number.isSafeInteger(result.profileVersion) || result.profileVersion < next.profileVersion || result.cloudStatus === 'saved' && result.profileVersion === next.profileVersion || !['saved', 'unchanged'].includes(result.cloudStatus) || result.localStatus !== 'not_written') throw auth.error('profile_response_invalid');
  try { auth.cacheUser(result); }
  catch (error) { throw Object.assign(auth.error('profile_cache_failed'), { localStatus: 'failed', cloudStatus: 'saved', profileVersion: result.profileVersion }); }
  const cached = auth.userCache();
  if (cached.version < result.profileVersion) throw Object.assign(auth.error('profile_cache_failed'), { localStatus: 'failed', cloudStatus: 'saved', profileVersion: result.profileVersion });
  return Object.assign({}, profile(), { profileVersion: cached.version, localStatus: 'saved', cloudStatus: result.cloudStatus === 'unchanged' ? 'unchanged' : 'saved' });
}
async function uploadFile(filePath, kind, costId) {
  const snapshot = auth.requireSession();
  const info = await new Promise((resolve, reject) => wx.getFileSystemManager().getFileInfo({ filePath, success: resolve, fail: reject }));
  auth.check(snapshot);
  const ticket = (await auth.call({ name: 'userRecords', data: { action: 'prepareFile', kind, costId, size: info.size } })).result;
  if (!ticket || !ticket.ok) throw auth.error(ticket && ticket.reason || 'storage');
  auth.check(snapshot);
  await new Promise((resolve, reject) => wx.uploadFile({ url: ticket.url, filePath, name: 'file', formData: ticket.formData, success: response => response.statusCode >= 200 && response.statusCode < 300 ? resolve() : reject(auth.error('upstream')), fail: reject }));
  auth.check(snapshot);
  const result = (await auth.call({ name: 'userRecords', data: { action: 'commitFile', fileID: ticket.fileID } })).result;
  if (!result || !result.ok) throw auth.error(result && result.reason || 'storage');
  return result;
}
async function fileURLs(fileIDs) {
  const snapshot = auth.requireSession();
  if (!Array.isArray(fileIDs) || !fileIDs.length || fileIDs.length > 20 || fileIDs.some(fileID => typeof fileID !== 'string' || !fileID.startsWith('cloud://'))) throw auth.error('badargs');
  const result = (await auth.call({ name: 'userRecords', data: { action: 'getFileURLs', fileIDs } })).result;
  auth.check(snapshot);
  if (!result || !result.ok || !Array.isArray(result.fileList)) throw auth.error(result && result.reason || 'storage');
  const urls = {};
  result.fileList.forEach(item => { if (fileIDs.includes(item.fileID) && /^https:\/\//.test(item.tempFileURL || '')) urls[item.fileID] = item.tempFileURL; });
  return urls;
}
let syncingAll;
let syncingAllGeneration;
function syncAll() {
  const generation = auth.state().generation;
  if (syncingAll) return syncingAllGeneration === generation ? syncingAll : Promise.reject(auth.error('account_changed'));
  const timing = startupTrace.span('sync.all');
  syncingAllGeneration = generation;
  syncingAll = (async () => {
    if (!auth.isAuthenticated()) await login();
    const snapshot = auth.requireSession();
    syncingAllGeneration = snapshot.generation;
    if (!auth.state().online) throw auth.error('offline');
    await pull(); auth.check(snapshot);
    await flush(); auth.check(snapshot);
    const chatlog = require('./chatlog.js'), activity = require('./activity.js');
    const chatBefore = chatlog.status().pending;
    for (let i = 0; i <= chatBefore && chatlog.status().pending; i++) {
      const before = chatlog.status().pending;
      await chatlog.flush(); auth.check(snapshot);
      if (chatlog.status().pending >= before) break;
    }
    const eventBefore = activity.status().pending;
    for (let i = 0; i <= eventBefore && activity.status().pending; i++) {
      const before = activity.status().pending;
      await activity.flush(); auth.check(snapshot);
      if (activity.status().pending >= before) break;
    }
    try { await flushSubscriptions(); } catch (error) { if (!auth.isAuthenticated()) throw error; }
    auth.check(snapshot);
    const chat = chatlog.status();
    const events = activity.status();
    const result = Object.assign(status(), { chat, events, subscriptions: subscriptionStatus() });
    result.ok = !result.dirty && !chat.pending && !chat.error && !events.pending && !events.error && !result.subscriptions.pending;
    if (result.ok) store.updateSync((data, sync) => { sync.syncedAt = Date.now(); });
    return result;
  })().then(result => { timing.end('complete'); return result; }, error => { timing.end(error && error.code || 'error'); throw error; }).finally(() => { syncingAll = null; });
  return syncingAll;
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
  checkAccount(owner);
  owner = typeof owner === 'object' ? owner.openid : owner;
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
async function recordsCall(data) {
  const result = (await auth.call({ name: 'userRecords', data })).result;
  if (!result || !result.ok) throw auth.error(result && result.reason || 'storage');
  return result;
}
async function readRemote(name, id, owner) {
  checkAccount(owner);
  return (await recordsCall({ action: 'readBusiness', collection: name, id })).record;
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
const RECORD_METADATA = new Set(['updatedAt', 'createdAt', 'syncRevision', 'revision', 'recordVersion', 'businessVersion', 'cloudVersion']);
function businessRecord(value) {
  const result = comparable(value);
  if (result && typeof result === 'object' && !Array.isArray(result)) RECORD_METADATA.forEach(field => delete result[field]);
  return result;
}
function isRuleTask(record, id) {
  return typeof id === 'string' && id.includes('#') && !!record && ['stage', 'weather', 'record'].includes(record.source);
}
function isUserDecidedRuleTask(record) {
  return !!record && (record.userDue === true || ['done', 'dismissed'].includes(record.status));
}
function mergeRuleTask(local, remote, id) {
  if (!isRuleTask(local, id) || !isRuleTask(remote, id)) return null;
  const localDecided = isUserDecidedRuleTask(local);
  const remoteDecided = isUserDecidedRuleTask(remote);
  if (localDecided && !remoteDecided) {
    const merged = copy(local);
    merged.updatedAt = Math.max(Date.now(), local.updatedAt || 0, remote.updatedAt || 0);
    return merged;
  }
  if (remoteDecided && !localDecided) {
    const merged = copy(remote);
    merged.updatedAt = Math.max(Date.now(), local.updatedAt || 0, remote.updatedAt || 0);
    return merged;
  }
  if (localDecided && remoteDecided && !same(businessRecord(local), businessRecord(remote))) return null;
  const merged = (remote.updatedAt || 0) > (local.updatedAt || 0) ? copy(remote) : copy(local);
  merged.updatedAt = Math.max(Date.now(), local.updatedAt || 0, remote.updatedAt || 0);
  return merged;
}
function mergeRecord(base, local, remote, col, id) {
  if (!local || !remote || Array.isArray(local) || Array.isArray(remote)) return null;
  if (same(businessRecord(local), businessRecord(remote))) return copy(remote);
  const merged = copy(remote);
  const fields = new Set(Object.keys(local).concat(Object.keys(remote), Object.keys(base || {})));
  for (const field of fields) {
    if (RECORD_METADATA.has(field)) continue;
    const before = base && base[field], current = local[field], incoming = remote[field];
    if (same(current, incoming) || same(before, current)) continue;
    if (!same(before, incoming)) {
      if (col === 'tasks') return mergeRuleTask(local, remote, id);
      return null;
    }
    if (current === undefined) delete merged[field];
    else merged[field] = copy(current);
  }
  merged.updatedAt = Math.max(Date.now(), local.updatedAt || 0, remote.updatedAt || 0);
  return merged;
}
function replaceLocal(data, col, id, record) {
  if (col === 'weather') {
    const split = id.indexOf('@');
    const map = data.weather[id.slice(0, split)] || (data.weather[id.slice(0, split)] = {});
    map[id.slice(split + 1)] = copy(record);
  } else if (col !== 'tags') {
    const index = data[col].findIndex(item => item.id === id);
    if (index >= 0) data[col][index] = copy(record);
  }
}
function autoResolveConflicts() {
  const pending = copy(state().conflicts).filter(item => !item.resolvedAt && !item.key.startsWith('command:'));
  if (!pending.length) return 0;
  let resolved = 0;
  store.updateSync((data, sync) => {
    for (const item of pending) {
      const current = data._outbox.concat(sync.dead).find(entry => entry.col === item.col && entry.id === item.id && entry.version === item.version);
      if (!current || current.op === 'remove' || !same(current.data, item.local)) continue;
      const merged = mergeRecord(item.base, item.local, item.remote, item.col, item.id);
      if (!merged) continue;
      current.base = copy(item.remote);
      current.data = copy(merged);
      current.fails = 0;
      current.error = '';
      data._outbox = data._outbox.filter(entry => !(entry.col === current.col && entry.id === current.id));
      sync.dead = sync.dead.filter(entry => !(entry.col === current.col && entry.id === current.id));
      data._outbox.push(current);
      replaceLocal(data, current.col, current.id, merged);
      sync.conflicts.filter(record => !record.resolvedAt && record.key === item.key).forEach(record => {
        record.resolvedAt = Date.now();
        record.choice = 'auto_merge';
        record.merged = copy(merged);
      });
      resolved++;
    }
  });
  return resolved;
}
function tagsSnapshot(remote) {
  const cost = {};
  constants.COST_CATS.forEach(category => { cost[category.key] = category.subs.slice(); });
  return Object.assign({
    cost, income: constants.INCOME_CATS.map(category => category.name), log: copy(constants.DEFAULT_LOG_TAGS),
    templates: [], stock: [], stockInit: false, recurring: [], logStock: true,
    accounts: copy(constants.DEFAULT_ACCOUNTS), accountsVer: constants.ACCOUNTS_VER
  }, copy(remote || {}));
}
async function writeRemote(name, id, previous, next, owner) {
  checkAccount(owner);
  await recordsCall({ action: 'writeBusiness', collection: name, id, previous, next });
  checkAccount(owner);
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
    const result = await recordsCall({ action: 'writeBusiness', collection: 'tags', id: 'tags_' + owner.openid, previous: null, next: clean(next) });
    checkAccount(owner);
    writtenId = result._id;
    if (!writtenId) throw new Error('Missing tags document ID');
  }
  store.updateSync((data, sync) => {
    sync.tagsDocId = writtenId;
    const latest = data._outbox.find(item => item.col === 'tags' && item.id === entry.id);
    if (latest && latest.version === entry.version && !pendingCommands(data, 'tags', 'tags').length) {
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
  let next = entry.op === 'remove' ? null : clean(entry.data);
  let merged = null;
  if (!next && entry.op !== 'remove') throw new Error('Pending record has no saved payload');
  if ((previous || next) && equalRecord(remote, next)) return remote;
  if (previous && (entry.base === undefined || !equalRecord(remote, entry.base))) {
    if (entry.base !== undefined) merged = mergeRecord(entry.base, entry.data, remote, entry.col, entry.id);
    if (!merged) throw conflictError(entry, remote, 'Record changed on another device');
    if (equalRecord(merged, remote)) {
      store.updateSync(data => replaceLocal(data, entry.col, entry.id, remote));
      return remote;
    }
    next = clean(merged);
  }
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
  if (merged) store.updateSync(data => replaceLocal(data, entry.col, entry.id, next));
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
  if (!auth.isAuthenticated()) return { enabled, loggedIn: false, dirty: true, pending: 0, dead: 0, conflicts: 0, syncedAt: 0, busy: false };
  const pending = store.outbox();
  const current = state();
  const files = attachmentStatus();
  const commandQueue = store.business.pending();
  const commandConflicts = commandQueue.filter(entry => entry.status === 'conflict').length;
  const conflicts = current.conflicts.filter(item => !item.resolvedAt).length + commandConflicts;
  const pullError = Object.values(current.pullErrors).filter(Boolean).join('; ');
  const failed = pending.filter(entry => entry.fails).length + current.dead.length + commandQueue.filter(entry => entry.status === 'failed').length;
  const ownershipPending = store.ownershipPending();
  return Object.assign({ enabled, loggedIn: true, pending: pending.length + commandQueue.length, failed, dead: current.dead.length, conflicts, commandConflicts, pullError, pullErrors: copy(current.pullErrors), ownershipPending, dirty: !!(commandQueue.length || pending.length || current.dead.length || conflicts || files.attachments || pullError || store.storageError()), syncedAt: current.syncedAt || 0, lastPullAt: Math.max(0, ...Object.values(current.pullAt)), collectionPullAt: copy(current.pullAt), storageError: store.storageError(), busy: !!flushing, pulling: !!pulling }, files);
}
function flush(options = {}) {
  if (!enabled || syncBlocked()) return Promise.resolve(status());
  const owner = auth.requireSession();

  if (flushing) return flushingOwner === owner.generation ? flushing : Promise.reject(new Error('account_changed'));
  flushingOwner = owner.generation;
  const plotId = options.plotId;
  flushing = (async () => {
    autoResolveConflicts();
    checkAccount(owner);
    let pushed = 0;
    let errors = 0;
    const uploaded = plotId ? 0 : await require('./attach.js').flushAll();
    checkAccount(owner);
    const journal = store.business.pending().filter(entry => !plotId || entry.changes.some(change => change.collection === 'plots' && change.id === plotId));
    const frozen = journal.flatMap(requiredLegacyDependencies).filter(entry => !(store.db()._sync.appliedLegacyVersions || []).includes(entry.version));
    const current = store.outbox().filter(entry => (!plotId || entry.col === 'plots' && entry.id === plotId) && !pendingCommands(store.db(), entry.col, entry.id).length);
    const queue = Array.from(new Map(frozen.concat(current).map(entry => [entry.version, entry])).values()).sort((left, right) => left.at - right.at);
    for (const entry of queue) {
      checkAccount(owner);
      if (!store.outbox().some(item => item.version === entry.version) && !frozen.some(item => item.version === entry.version)) continue;
      if (state().conflicts.some(item => !item.resolvedAt && item.col === entry.col && item.id === entry.id && item.version === entry.version)) continue;
      try {
        const written = await pushOne(entry, owner);
        checkAccount(owner);
        store.acknowledge(entry, written);
        store.updateSync((data, state) => { state.appliedLegacyVersions = Array.from(new Set((state.appliedLegacyVersions || []).concat(entry.version))); });
        pushed++;
      } catch (error) {
        checkAccount(owner);
        errors++;
        if (store.storageError()) throw error;
        markFail(entry, error);
      }
    }
    const completedCommands = new Set((store.db()._commandJournal || []).filter(entry => entry.status === 'cloudApplied').map(entry => entry.command.commandId));
    for (const pending of journal) {
      const entry = store.business.entry(pending.command.commandId);
      checkAccount(owner);
      const conflicted = entry.status === 'conflict';
      if (conflicted && entry.command.commandType !== 'plot.locate') continue;
      if ((entry.dependencies || []).some(id => !completedCommands.has(id))) continue;
      if (requiredLegacyDependencies(entry).some(item => !(state().appliedLegacyVersions || []).includes(item.version))) continue;
      if (entry.changes.some(change => (change.next && change.next.attachments || []).some(attachment => !attachment.fileID))) continue;
      try {
        let queried = await recordsCall({ action: 'getBusinessCommand', commandId: entry.command.commandId, command: entry.command });
        checkAccount(owner);
        if (conflicted && (queried.status !== 'cloudApplied' || !queried.receipt)) throw auth.error('VERSION_CONFLICT');
        const result = queried.status === 'cloudApplied' || queried.receipt ? queried : await recordsCall({ action: 'applyBusinessCommand', command: entry.command });
        checkAccount(owner);
        if (!result.ok || result.status !== 'cloudApplied') throw Object.assign(new Error(result.reason || 'RESULT_UNKNOWN'), { code: result.reason || 'RESULT_UNKNOWN' });
        const emptyReceipt = result.receipt && Array.isArray(result.receipt.targetVersions) && !result.receipt.targetVersions.length && (entry.receipt.targetVersions || []).length;
        if (conflicted && !emptyReceipt) throw auth.error('VERSION_CONFLICT');
        if (emptyReceipt) {
          if (entry.command.commandType !== 'plot.locate') throw auth.error('RESULT_UNKNOWN');
          if (!queried.receipt) queried = await recordsCall({ action: 'getBusinessCommand', commandId: entry.command.commandId, command: entry.command });
          checkAccount(owner);
          if (queried.status !== 'cloudApplied' || !same(queried.receipt, result.receipt)) throw auth.error('RESULT_UNKNOWN');
        }
        const verifiedRecords = [];
        for (const target of emptyReceipt ? entry.receipt.targetVersions : result.receipt && result.receipt.targetVersions || []) {
          let record;
          if (target.collection === 'tags') {
            const page = await recordsCall({ action: 'listBusiness', collection: 'tags' });
            if (page.items.length !== 1 || page.nextCursor) throw auth.error('RESULT_UNKNOWN');
            record = remoteRecord(page.items[0], 'tags');
          } else {
            const raw = await readRemote(target.collection, target.id, owner);
            if (emptyReceipt && (!raw || raw._openid !== owner.openid || raw._id !== target.id)) throw auth.error('RESULT_UNKNOWN');
            record = remoteRecord(raw, target.collection);
            if (target.collection === 'weather' && record) { delete record.plotId; delete record.date; }
          }
          checkAccount(owner);
          const domain = store.businessDomain;
          if (!emptyReceipt && domain.version(record) !== target.version && !(record && target.collection === 'seasons' && record.deletionInfo && domain.fingerprint(record) === target.version)) throw auth.error('RESULT_UNKNOWN');
          verifiedRecords.push({ ...target, ...(emptyReceipt ? { version: domain.version(record) } : {}), record });
        }
        store.business.acknowledge(entry.command.commandId, result.receipt, verifiedRecords, emptyReceipt ? { account: owner, commandIdentity: queried.commandIdentity, changedRefs: queried.changedRefs } : undefined);
        completedCommands.add(entry.command.commandId);
        pushed++;
      } catch (error) {
        checkAccount(owner);
        store.business.fail(entry.command.commandId, conflicted ? auth.error('VERSION_CONFLICT') : error);
        errors++;
      }
    }
    reportConflicts(owner);
    const result = status();
    if (!result.dirty && !errors && (pushed || uploaded)) store.updateSync((data, sync) => { sync.syncedAt = Date.now(); });
    return Object.assign(status(), { pushed, uploaded, errors, busy: false });
  })().finally(() => { flushing = null; flushingOwner = ''; });
  return flushing;
}
function requiredLegacyDependencies(entry) {
  const expected = entry.command && entry.command.expectedVersions;
  if (!Array.isArray(expected)) return entry.legacyDependencies || [];
  // Older clients persisted unrelated outbox items; only records read by the command may gate it.
  const required = new Set(expected.map(reference => reference.collection + ':' + reference.id));
  return (entry.legacyDependencies || []).filter(item => required.has(item.col + ':' + item.id));
}
async function pullCol(name, since, owner) {
  checkAccount(owner);
  const records = [];
  const ids = new Set();
  let cursor = '', total;
  do {
    const result = await recordsCall({ action: 'listBusiness', collection: name, since, cursor });
    checkAccount(owner);
    if (total !== undefined && total !== result.total) throw new Error('Collection changed during pagination');
    total = result.total;
    for (const item of result.items) {
      if (!item._id || ids.has(item._id)) throw new Error('Incomplete or repeated page');
      ids.add(item._id); records.push(item);
    }
    if (result.nextCursor && (!result.items.length || result.nextCursor === cursor)) throw new Error('Pagination made no progress');
    cursor = result.nextCursor;
  } while (cursor);
  if (records.length !== total) throw new Error('Incomplete collection snapshot');
  return records;
}
function pendingCommands(data, collection, id) {
  return (data._commandJournal || []).filter(entry => !['cloudApplied', 'rejected'].includes(entry.status) && entry.changes.some(change => change.collection === collection && change.id === id));
}
function protectCommand(data, collection, id, incoming) {
  const commands = pendingCommands(data, collection, id);
  if (!commands.length) return false;
  const hash = store.businessDomain.version(incoming);
  const known = commands.some(entry => entry.changes.some(change => change.collection === collection && change.id === id && [store.businessDomain.version(change.previous), store.businessDomain.version(change.next)].includes(hash)));
  if (!known) {
    const entry = commands[0];
    entry.status = 'conflict'; entry.error = 'VERSION_CONFLICT';
    entry.remoteChanges = (entry.remoteChanges || []).filter(change => change.collection !== collection || change.id !== id).concat({ collection, id, record: copy(incoming) });
  }
  return true;
}
function mergeCol(data, name, records) {
  records.forEach(record => {
    const incoming = remoteRecord(record, name);
    const index = data[name].findIndex(item => item.id === incoming.id);
    const local = data[name][index];
    if (protectCommand(data, name, incoming.id, incoming)) return;
    const pending = data._outbox.concat(data._sync.dead).find(entry => entry.col === name && entry.id === incoming.id);
    if (pending) {
      if (!equalRecord(incoming, pending.base) && !equalRecord(incoming, pending.data)) {
        const merged = name === 'tasks' ? mergeRuleTask(pending.data, incoming, incoming.id) : null;
        if (merged) {
          pending.base = copy(incoming);
          pending.data = copy(merged);
          pending.fails = 0;
          pending.error = '';
          data._outbox = data._outbox.filter(entry => !(entry.col === name && entry.id === incoming.id)).concat(pending);
          data._sync.dead = data._sync.dead.filter(entry => !(entry.col === name && entry.id === incoming.id));
          replaceLocal(data, name, incoming.id, merged);
          data._sync.conflicts.filter(record => !record.resolvedAt && record.col === name && record.id === incoming.id).forEach(record => {
            record.resolvedAt = Date.now();
            record.choice = 'auto_merge';
            record.merged = copy(merged);
          });
        } else {
          conflict(data, pending, incoming, 'Pulled remote change while local change is pending');
        }
      }
      return;
    }
    if (incoming.deletedAt && !incoming.deletedWithSeason && name !== 'seasons' && incoming.deletedAt <= Date.now() - store.TRASH_DAYS * 86400000) {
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
    const incoming = Object.assign({ src: 'api', updatedAt: 0 }, remoteRecord(record, 'weather'));
    delete incoming.plotId;
    delete incoming.date;
    if (protectCommand(data, 'weather', record._id, incoming)) return;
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
  if (protectCommand(data, 'tags', 'tags', store.businessDomain.normalizeTags(remote))) return;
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
  owner = typeof owner === 'object' ? owner : auth.requireSession();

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
    diagnostics.report('sync.reconcile', error, { owner: owner.openid });
    store.updateSync((data, sync) => { sync.pullErrors.reconcile = message(error); });
    return false;
  }
  checkAccount(owner);
  store.updateSync((data, sync) => {
    HARD_DEL_COLS.forEach(name => {
      const ids = new Set(snapshots[name].map(record => record._id));
      const pending = data._outbox.concat(sync.dead);
      mergeCol(data, name, snapshots[name]);
      data[name] = data[name].filter(item => ids.has(item.id) || pending.some(entry => entry.col === name && entry.id === item.id) || pendingCommands(data, name, item.id).length);
      sync.reconcileAt[name] = today;
    });
    delete sync.pullErrors.reconcile;
  });
  return true;
}
function pull() {
  if (!enabled || syncBlocked()) return Promise.resolve(status());
  const owner = auth.requireSession();

  if (pulling) return pullingOwner === owner.generation ? pulling : Promise.reject(new Error('account_changed'));
  pullingOwner = owner.generation;
  pulling = (async () => {
    for (const name of COLS) {
      checkAccount(owner);
      const since = name === 'tags' ? 0 : Math.max(0, (state().pullAt[name] || 0) - PULL_OVERLAP_MS);
      let records;
      try { records = await pullCol(name, since, owner); }
      catch (error) {
        checkAccount(owner);
        diagnostics.report('sync.pull', error, { owner: owner.openid, entityType: ['memory', 'weather', 'tags'].includes(name) ? name : name.slice(0, -1) });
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
function conflicts() {
  return copy(state().conflicts).concat(store.business.pending().filter(entry => entry.status === 'conflict').map(entry => {
    const change = entry.remoteChanges && entry.remoteChanges[0], first = entry.changes[0];
    return { key: 'command:' + entry.command.commandId, commandId: entry.command.commandId, col: change && change.collection || first.collection, id: change && change.id || first.id, local: copy(first.next), remote: change && change.record, reason: '整组命令与云端版本冲突，核对后保留原链证据' };
  }));
}
function resolveConflict(key, choice) {
  if (key.startsWith('command:')) return store.business.resolveConflict(key.slice(8), choice);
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

module.exports = { init, login, logout, requestDeletion, cancelDeletion, reactivate, accountState, manuallyLoggedOut, flush, pull, status, retryDead, reconcile, profile, updateProfile, subs, registerSubscriptions, flushSubscriptions, subscriptionStatus, uploadFile, fileURLs, syncAll, syncTutorial, authState: auth.state, requireSession: auth.requireSession, conflicts, autoResolveConflicts, resolveConflict };

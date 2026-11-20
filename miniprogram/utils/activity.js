const KEY = 'guyuji_activity_pending_v2_';
const STATUS_KEY = 'guyuji_activity_status_v2_';
const errorInfo = require('./error-info.js');
const BUILD_VERSION = require('./build-version.js');
const auth = require('./auth.js');
const MAX_PENDING = 500;
const EVENTS = ['app_open', 'plot_created', 'plot_updated', 'season_created', 'season_updated', 'cost_saved', 'cost_updated', 'cost_deleted', 'cost_restored', 'log_saved', 'log_updated', 'log_deleted', 'log_restored', 'sync_failed', 'sync_recovered', 'restore_completed', 'ai_requested', 'ai_succeeded', 'ai_failed', 'ai_action_confirmed', 'ai_action_rejected', 'ai_chat_opened', 'ai_clarification_shown', 'ai_draft_created', 'ai_action_completed', 'ai_answer_feedback', 'startup_perf'];
EVENTS.push('runtime_error');
const flushing = new Map();
const deleting = new Set();
let currentSource = 'manual';

function owner() {
  try { return auth.requireSession().openid; } catch (e) { return ''; }
}

function pending(account) {
  if (!account) return [];
  return wx.getStorageSync(KEY + account) || [];
}

function record(name, metadata) {
  if (!EVENTS.includes(name)) return null;
  const account = owner();
  if (!account) return null;
  const details = metadata || {};
  const event = { id: details.eventId || 'e_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10), name, at: details.eventAt || Date.now(), version: '1' };
  if (name === 'runtime_error') {
    if (!errorInfo.valid(details.diagnostic)) return null;
    event.diagnostic = Object.assign({}, details.diagnostic);
  }
  if (name === 'startup_perf') {
    if (!details.performance || typeof details.performance !== 'object' || Array.isArray(details.performance)) return null;
    event.performance = JSON.parse(JSON.stringify(details.performance));
  }
  ['entityType', 'entityId', 'reqId', 'status'].forEach(field => {
    if (typeof details[field] === 'string') event[field] = details[field].slice(0, 120);
  });
  try {
    const miniProgram = wx.getAccountInfoSync && wx.getAccountInfoSync().miniProgram;
    if (miniProgram && /^(?:develop|trial|release)$/.test(miniProgram.envVersion)) event.envVersion = miniProgram.envVersion;
  } catch (ignored) {}
  event.appVersion = BUILD_VERSION;
  event.source = ['manual', 'ai', 'test', 'system'].includes(details.source) ? details.source : currentSource;
  try {
    const device = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync ? wx.getSystemInfoSync() : {};
    if (device.platform === 'devtools') event.source = 'test';
  } catch (ignored) {}
  try {
    const queue = pending(account).filter(item => item.name !== 'runtime_error' || item.at >= Date.now() - 14 * 86400000).concat([event]);
    wx.setStorageSync(KEY + account, queue.slice(-MAX_PENDING));
    return event.id;
  } catch (error) {
    try { wx.setStorageSync(STATUS_KEY + account, { error: 'local_storage', at: Date.now() }); } catch (ignored) {}
    return null;
  }
}

function flush() {
  let snapshot;
  try { snapshot = auth.requireSession(); } catch (e) { return Promise.resolve({ pending: 0, error: 'noauth' }); }
  const account = owner();
  if (flushing.has(account)) return flushing.get(account);
  if (deleting.has(account) || !account || !wx.cloud || !wx.cloud.callFunction) return Promise.resolve(status(account));
  const batch = pending(account).slice(0, 50);
  if (!batch.length) return Promise.resolve(status(account));
  const upload = wx.cloud.callFunction({ name: 'userRecords', data: { action: 'putEvents', events: batch, expectedOpenid: account } }).then(response => {
    const result = response && response.result;
    auth.check(snapshot);
    if (!result || !result.ok || !Array.isArray(result.acceptedIds)) throw new Error('events_not_saved');
    if (owner() !== account) throw new Error('account_changed');
    const submitted = new Set(batch.map(event => event.id));
    const accepted = new Set(result.acceptedIds.filter(id => submitted.has(id)));
    wx.setStorageSync(KEY + account, pending(account).filter(event => !accepted.has(event.id)));
    wx.setStorageSync(STATUS_KEY + account, { at: Date.now(), error: '' });
    return status(account);
  }).catch(error => {
    try { auth.check(snapshot); } catch (e) { return status(account); }
    require('./diagnostics.js').report('records.write', error, { owner: account, persist: false });
    try { wx.setStorageSync(STATUS_KEY + account, { at: Date.now(), error: 'upload_failed' }); } catch (ignored) {}
    return status(account);
  }).finally(() => { flushing.delete(account); });
  flushing.set(account, upload);
  return upload;
}

function status(account) {
  account = account === undefined ? owner() : account;
  const state = account && wx.getStorageSync(STATUS_KEY + account) || {};
  return { pending: pending(account).length, error: state.error || '' };
}

async function deleteAll() {
  const snapshot = auth.requireSession();
  const account = owner();
  if (!account || !wx.cloud || !wx.cloud.callFunction) throw new Error('noauth');
  if (deleting.has(account)) throw new Error('busy');
  const cutoff = Date.now();
  deleting.add(account);
  try {
    if (flushing.has(account)) await flushing.get(account);
    auth.check(snapshot);
    if (owner() !== account) throw new Error('account_changed');
    const response = await wx.cloud.callFunction({ name: 'userRecords', data: { action: 'deleteUserEvents', before: cutoff, expectedOpenid: account } });
    auth.check(snapshot);
    if (!response || !response.result || !response.result.ok || owner() !== account) throw new Error('delete_failed');
    wx.setStorageSync(KEY + account, pending(account).filter(event => event.at > cutoff));
    wx.setStorageSync(STATUS_KEY + account, { at: Date.now(), error: '' });
    return status(account);
  } finally {
    deleting.delete(account);
  }
}

function install(store) {
  if (store.__activityInstalled) return;
  Object.defineProperty(store, '__activityInstalled', { value: true });
  const business = store.executeBusiness;
  store.executeBusiness = function (...args) {
    const result = business.apply(this, args);
    if (result.ok && !result.duplicate) (result.changes || []).forEach(change => {
      const names = { plots: ['plot_created', 'plot_updated'], seasons: ['season_created', 'season_updated'], costs: ['cost_saved', 'cost_updated'], logs: ['log_saved', 'log_updated'] };
      const pair = names[change.collection];
      if (pair && change.next) record(change.next.deletedAt && ['costs', 'logs'].includes(change.collection) ? change.collection === 'costs' ? 'cost_deleted' : 'log_deleted' : pair[change.previous ? 1 : 0], { entityType: change.collection.slice(0, -1), entityId: change.id, status: 'saved_local' });
    });
    return result;
  };
  function wrap(group, method, name, exists) {
    const original = store[group][method];
    store[group][method] = function (...args) {
      const existing = exists && args[0] && args[0].id && store[group].get(args[0].id);
      const result = original.apply(this, args);
      if (result !== false && result !== null) {
        const id = result && result.id || typeof args[0] === 'string' && args[0] || args[0] && args[0].id || '';
        record(existing && exists ? exists : name, { entityType: group.slice(0, -1), entityId: id, status: 'saved_local' });
      }
      return result;
    };
  }
  wrap('plots', 'save', 'plot_created', 'plot_updated');
  wrap('seasons', 'save', 'season_created', 'season_updated');
  wrap('costs', 'save', 'cost_saved', 'cost_updated');
  wrap('costs', 'remove', 'cost_deleted');
  wrap('logs', 'save', 'log_saved', 'log_updated');
  wrap('logs', 'remove', 'log_deleted');
  const restore = store.trash.restore;
  store.trash.restore = function (collection, id) {
    const result = restore.call(this, collection, id);
    if (result) record(collection === 'costs' ? 'cost_restored' : 'log_restored', { entityType: collection.slice(0, -1), entityId: id, status: 'saved_local' });
    return result;
  };
}

function withSource(source, operation) {
  const previous = currentSource;
  currentSource = ['manual', 'ai', 'test', 'system'].includes(source) ? source : previous;
  try { return operation(); } finally { currentSource = previous; }
}

module.exports = { record, flush, status, install, withSource, deleteAll, EVENTS, KEY };

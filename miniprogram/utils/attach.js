const store = require('./store.js');
const auth = require('./auth.js');
const diagnostics = require('./diagnostics.js');
const running = new Map();

function account() { return wx.getStorageSync('guyuji_openid') || ''; }
function checkAccount(expected) {
  auth.requireSession();
  if (account() !== expected) { const error = new Error('account_changed'); error.code = 'account_changed'; throw error; }
  if (store.db()._owner !== expected) throw new Error('local_owner_required');
}

function cloudReady() {
  return auth.isAuthenticated() && typeof wx !== 'undefined' && !!wx.cloud;
}
function pendingCount(cost) {
  return ((cost && cost.attachments) || []).filter(item => item && item.localPath && !item.fileID).length;
}
function upload(costId, index, attachment) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(new Error('Attachment upload timed out')), 30000);
    function finish(error, response) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(response);
    }
    try {
      const result = require('./sync.js').uploadFile(attachment.localPath, 'attachments', costId);
      if (result && typeof result.then === 'function') result.then(response => finish(null, response), error => finish(error));
    } catch (error) { finish(error); }
  });
}
function flush(costId) {
  if (!cloudReady()) return Promise.resolve(0);
  const snapshot = auth.requireSession();
  const owner = account();
  const key = owner + ':' + snapshot.generation + ':' + costId;
  if (running.has(key)) return running.get(key);
  if (!cloudReady()) return Promise.resolve(0);
  if (!owner) return Promise.resolve(0);
  const cost = store.costs.get(costId);
  const pending = ((cost && cost.attachments) || []).map((attachment, index) => ({ attachment: Object.assign({}, attachment), index })).filter(item => item.attachment.localPath && !item.attachment.fileID);
  const operation = (async () => {
    let done = 0;
    for (const item of pending) {
      auth.check(snapshot);
      checkAccount(owner);
      const current = store.costs.get(costId);
      const index = current && (current.attachments || []).findIndex(attachment => attachment && attachment.localPath === item.attachment.localPath && attachment.name === item.attachment.name && attachment.size === item.attachment.size && !attachment.fileID);
      if (index === undefined || index < 0) continue;
      let response;
      try {
        response = await upload(costId, index, item.attachment);
        auth.check(snapshot);
        checkAccount(owner);
        if (!response || !response.fileID) throw new Error('Missing attachment fileID');
      } catch (error) {
        auth.check(snapshot);
        checkAccount(owner);
        diagnostics.report('attach.upload', error, { owner, entityType: 'cost', entityId: costId });
        store.updateSync(data => {
          const latest = data.costs.find(record => record.id === costId);
          const attachment = latest && (latest.attachments || []).find(record => record && record.localPath === item.attachment.localPath && record.name === item.attachment.name && !record.fileID);
          if (attachment) attachment.uploadFailed = true;
        });
        continue;
      }
      const latest = store.costs.get(costId);
      const latestIndex = latest && (latest.attachments || []).findIndex(attachment => attachment && attachment.localPath === item.attachment.localPath && attachment.name === item.attachment.name && attachment.size === item.attachment.size && !attachment.fileID);
      if (latestIndex === undefined || latestIndex < 0) continue;
      if (store.costs.setAttachmentFile(costId, latestIndex, response.fileID, item.attachment)) done++;
    }
    return done;
  })().finally(() => running.delete(key));
  running.set(key, operation);
  return operation;
}
async function flushAll() {
  const owner = account();
  if (!owner) return 0;
  if (!auth.isAuthenticated()) return 0;
  const snapshot = auth.requireSession();
  const ids = store.db().costs.filter(cost => pendingCount(cost)).map(cost => cost.id);
  let uploaded = 0;
  for (const id of ids) {
    auth.check(snapshot);
    checkAccount(owner);
    uploaded += await flush(id);
    auth.check(snapshot);
    checkAccount(owner);
  }
  return uploaded;
}

module.exports = { flush, flushAll, pendingCount, cloudReady };

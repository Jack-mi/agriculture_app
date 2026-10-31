const store = require('./store.js');
const diagnostics = require('./diagnostics.js');
const running = new Map();

function account() { return wx.getStorageSync('guyuji_openid') || ''; }
function checkAccount(expected) {
  if (account() !== expected) { const error = new Error('account_changed'); error.code = 'account_changed'; throw error; }
  if (store.db()._owner !== expected || store.ownershipPending()) throw new Error('local_owner_required');
}

function cloudReady() {
  return typeof wx !== 'undefined' && !!(wx.cloud && typeof wx.cloud.uploadFile === 'function');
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
      const result = wx.cloud.uploadFile({ cloudPath: 'attach/' + costId + '/' + index + '_' + Date.now() + '.jpg', filePath: attachment.localPath, success: response => finish(null, response), fail: error => finish(error) });
      if (result && typeof result.then === 'function') result.then(response => finish(null, response), error => finish(error));
    } catch (error) { finish(error); }
  });
}
function flush(costId) {
  const owner = account();
  const key = owner + ':' + costId;
  if (running.has(key)) return running.get(key);
  if (!cloudReady()) return Promise.resolve(0);
  if (!owner) return Promise.resolve(0);
  if (store.ownershipPending()) return Promise.resolve(0);
  const cost = store.costs.get(costId);
  const pending = ((cost && cost.attachments) || []).map((attachment, index) => ({ attachment: Object.assign({}, attachment), index })).filter(item => item.attachment.localPath && !item.attachment.fileID);
  const operation = (async () => {
    let done = 0;
    for (const item of pending) {
      checkAccount(owner);
      const current = store.costs.get(costId);
      const index = current && (current.attachments || []).findIndex(attachment => attachment && attachment.localPath === item.attachment.localPath && attachment.name === item.attachment.name && attachment.size === item.attachment.size && !attachment.fileID);
      if (index === undefined || index < 0) continue;
      let response;
      try {
        response = await upload(costId, index, item.attachment);
        checkAccount(owner);
        if (!response || !response.fileID) throw new Error('Missing attachment fileID');
      } catch (error) {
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
  if (store.ownershipPending()) return 0;
  const ids = store.db().costs.filter(cost => pendingCount(cost)).map(cost => cost.id);
  let uploaded = 0;
  for (const id of ids) {
    checkAccount(owner);
    uploaded += await flush(id);
    checkAccount(owner);
  }
  return uploaded;
}

module.exports = { flush, flushAll, pendingCount, cloudReady };

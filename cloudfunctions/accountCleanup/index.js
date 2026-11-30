const cloud = require('wx-server-sdk');
const auth = require('./auth');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const OWNER_COLLECTIONS = [
  'plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags',
  'advisorThreads', 'advisorMessages', 'advisorRequests', 'advisorActions', 'userEvents', 'plotBoundaries', 'feedback'
];

function notFound(error) {
  return error && (error.errCode === -502005 || error.code === 'DOCUMENT_NOT_FOUND' || /not exist|not found|不存在/i.test(error.message || ''));
}
function escapeRegExp(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

async function removeOwned(collection, openid) {
  await db.collection(collection).where({ _openid: openid }).remove();
  const remaining = await db.collection(collection).where({ _openid: openid }).count();
  if (remaining.total !== 0) throw new Error('cleanup_incomplete:' + collection);
}

async function removeDoc(collection, id) {
  if (!id) return;
  await db.collection(collection).doc(id).remove().catch(error => { if (!notFound(error)) throw error; });
}

async function attachmentIds(openid, avatarUrl) {
  const ids = [];
  let offset = 0;
  while (true) {
    const page = await db.collection('costs').where({ _openid: openid }).skip(offset).limit(100).get();
    page.data.forEach(cost => (cost.attachments || []).forEach(item => {
      if (item && item.fileID && String(item.fileID).startsWith('cloud://')) ids.push(item.fileID);
    }));
    if (page.data.length < 100) break;
    offset += page.data.length;
  }
  if (avatarUrl && String(avatarUrl).startsWith('cloud://')) ids.push(avatarUrl);
  let feedbackOffset = 0;
  while (true) {
    const page = await db.collection('feedback').where({ _openid: openid }).skip(feedbackOffset).limit(100).get();
    page.data.forEach(item => (item.images || []).forEach(fileID => {
      if (fileID && String(fileID).startsWith('cloud://')) ids.push(fileID);
    }));
    if (page.data.length < 100) break;
    feedbackOffset += page.data.length;
  }
  let cursor = '';
  while (true) {
    const filter = { _openid: openid };
    if (cursor) filter._id = db.command.gt(cursor);
    const page = await db.collection('config').where(filter).orderBy('_id', 'asc').limit(100).get();
    page.data.forEach(item => { if (item.fileID) ids.push(item.fileID); });
    if (page.data.length < 100) break;
    cursor = page.data[page.data.length - 1]._id;
  }
  return [...new Set(ids)];
}

async function cleanupUser(user) {
  const openid = user._openid;
  const claimed = await db.runTransaction(async txn => {
    const fresh = await auth.read(txn, 'users', user._id);
    if (!fresh || fresh.status !== 'closing' || fresh.deletionScheduledAt > Date.now()) return null;
    const fileIds = fresh.cleanupStartedAt && Array.isArray(fresh.cleanupFiles) ? fresh.cleanupFiles : await attachmentIds(openid, fresh.avatarUrl);
    await txn.collection('users').doc(user._id).update({ data: { cleanupStartedAt: fresh.cleanupStartedAt || Date.now(), cleanupFiles: fileIds, version: (fresh.version || 1) + 1 } });
    return fileIds;
  });
  if (!claimed) return { openid, deleted: false, skipped: true };
  const fileIds = claimed;
  for (const collection of OWNER_COLLECTIONS) {
    try { await removeOwned(collection, openid); }
    catch (error) {
      if (collection !== 'plotBoundaries' || !(error.errCode === -501009 || error.code === 'COLLECTION_NOT_FOUND' ||
        /(?:collection|table).*not (?:exist|found)/i.test(error.errMsg || error.message || ''))) throw error;
    }
  }
  await removeDoc('config', 'advisor_ai_' + openid);
  await removeDoc('advisorProgress', openid);
  await db.collection('config').where({
    _id: db.RegExp({ regexp: '^rl_(agent|chat)_' + escapeRegExp(openid) + '_' })
  }).remove();
  const rlRemaining = await db.collection('config').where({
    _id: db.RegExp({ regexp: '^rl_(agent|chat)_' + escapeRegExp(openid) + '_' })
  }).count();
  if (rlRemaining.total !== 0) throw new Error('cleanup_incomplete:rate_limits');
  for (let i = 0; i < fileIds.length; i += 50) {
    const result = await cloud.deleteFile({ fileList: fileIds.slice(i, i + 50) });
    if ((result.fileList || []).some(file => file.status && !/not.*(?:exist|found)/i.test(file.errMsg || ''))) throw new Error('cleanup_incomplete:files');
  }
  await removeOwned('config', openid);
  await db.collection('users').doc(user._id).update({
    data: {
      status: 'deleted', nickName: '', avatarUrl: '', subs: { weather: 0, task: 0, alert: 0 },
      deletionRequestedAt: 0, deletionScheduledAt: 0, cleanupFiles: [], deletedAt: Date.now(), lastLoginAt: Date.now(), version: (user.version || 1) + 2
    }
  });
  return { openid, deleted: true, attachments: fileIds.length };
}

exports.main = async (event = {}) => {
  if (!auth.trustedTimer(cloud, event)) return { ok: false, reason: 'noauth' };
  const now = Date.now();
  const users = await db.collection('users').where({ status: 'closing', deletionScheduledAt: db.command.lte(now) }).limit(20).get();
  const results = [];
  for (const user of users.data) {
    try { results.push(await cleanupUser(user)); }
    catch (error) { results.push({ openid: user._openid, deleted: false, error: String(error.message || error) }); }
  }
  return { ok: results.every(item => item.deleted || item.skipped), checked: users.data.length, results };
};

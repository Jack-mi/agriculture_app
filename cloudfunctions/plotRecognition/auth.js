const crypto = require('crypto');
const TTL = 86400000;
function fail(code) { throw Object.assign(new Error(code), { code }); }
function digest(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
async function read(db, col, id) {
  try { return (await db.collection(col).doc(id).get()).data; }
  catch (e) { if (e.code === 'DOCUMENT_NOT_FOUND' || e.errCode === -502005 || /document.*(?:not exist|not found)/i.test(e.message || '')) return null; throw e; }
}
async function verify(db, openid, event, lifecycle) {
  if (!openid || !event || !/^[a-f0-9]{64}$/.test(event.sessionToken || '')) fail('noauth');
  if (event.expectedOpenid !== openid) fail('account_changed');
  const sessionId = 'session_' + digest(event.sessionToken);
  const session = await read(db, 'config', sessionId);
  if (!session || session._openid !== openid || session.revokedAt) fail('session_revoked');
  if (!Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Date.now()) fail('session_expired');
  const user = await read(db, 'users', session.userId);
  if (!user || user._openid !== openid) fail('noauth');
  if ((session.accountEpoch || 1) !== (user.accountEpoch || 1)) fail('session_revoked');
  if (!lifecycle && user.status !== 'active') fail(user.status === 'closing' ? 'account_closing' : 'account_deleted');
  return { session, sessionId, user };
}
async function touch(txn, openid, event, lifecycle) {
  const result = await verify(txn, openid, event, lifecycle);
  // Serialize business commits with logout and account freezing.
  await txn.collection('users').doc(result.user._id).update({ data: { authFence: (result.user.authFence || 0) + 1 } });
  await txn.collection('config').doc(result.sessionId).update({ data: { fence: (result.session.fence || 0) + 1 } });
  return result;
}
async function issue(txn, user, deviceId, token) {
  if (typeof deviceId !== 'string' || !/^[\w-]{1,100}$/.test(deviceId)) fail('badargs');
  const sessionToken = token || crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + TTL;
  await txn.collection('config').doc('session_' + digest(sessionToken)).set({ data: { _openid: user._openid, userId: user._id, deviceId, accountEpoch: user.accountEpoch || 1, expiresAt, revokedAt: 0 } });
  return { ok: true, openid: user._openid, accountStatus: user.status || 'active', status: user.status || 'active', accountEpoch: user.accountEpoch || 1, sessionToken, expiresAt, serverTime: Date.now(), version: user.version || 1, deletionRequestedAt: user.deletionRequestedAt || 0, deletionScheduledAt: user.deletionScheduledAt || 0, user: { nickName: user.nickName || '', avatarUrl: user.avatarUrl || '', subs: user.subs || {}, tutorialVersionSeen: user.tutorialVersionSeen || 0, tutorialShownAt: user.tutorialShownAt || 0, tutorialRequiredVersion: user.tutorialRequiredVersion || 0, tutorialResetAt: user.tutorialResetAt || 0 } };
}
function trustedTimer(cloud, event) {
  const context = cloud.getWXContext() || {};
  return !context.OPENID && !context.SOURCE && event && event.Type === 'Timer' && typeof event.TriggerName === 'string' && !!event.TriggerName && typeof event.Time === 'string';
}
module.exports = { verify, touch, issue, read, digest, fail, TTL, trustedTimer };

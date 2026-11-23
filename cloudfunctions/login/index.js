const cloud = require('wx-server-sdk');
const auth = require('./auth');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const GRACE = 15 * 86400000;

async function profileResponse(txn, user, deviceId, token, changed, existingSession) {
  // auth.touch already updated this session; do not set the same document again in one cloud transaction.
  if (existingSession && (existingSession.accountEpoch || 1) !== (user.accountEpoch || 1)) {
    await txn.collection('config').doc('session_' + auth.digest(token)).update({ data: { accountEpoch: user.accountEpoch || 1 } });
  }
  const result = existingSession ? {
    ok: true, openid: user._openid, accountStatus: user.status || 'active', status: user.status || 'active', accountEpoch: user.accountEpoch || 1,
    sessionToken: token, expiresAt: existingSession.expiresAt, serverTime: Date.now(), version: user.version || 1,
    deletionRequestedAt: user.deletionRequestedAt || 0, deletionScheduledAt: user.deletionScheduledAt || 0,
    user: { nickName: user.nickName || '', avatarUrl: user.avatarUrl || '', subs: user.subs || {}, tutorialVersionSeen: user.tutorialVersionSeen || 0, tutorialShownAt: user.tutorialShownAt || 0, tutorialRequiredVersion: user.tutorialRequiredVersion || 0, tutorialResetAt: user.tutorialResetAt || 0 }
  } : await auth.issue(txn, user, deviceId, token);
  return Object.assign(result, { profileVersion: result.version, localStatus: 'not_written', cloudStatus: changed ? 'saved' : 'unchanged' });
}

async function verifiedAvatar(txn, openid, fileID) {
  if (typeof fileID !== 'string' || !fileID.startsWith('cloud://') || fileID.length > 1000) auth.fail('badargs');
  const file = await auth.read(txn, 'config', 'file_' + auth.digest(fileID));
  const prefix = 'private/' + auth.digest(openid) + '/avatars/';
  if (!file || file._openid !== openid || file.fileID !== fileID || file.kind !== 'avatars' || file.verified !== true || file.deletedAt || file.revokedAt || typeof file.cloudPath !== 'string' || !file.cloudPath.startsWith(prefix) || !fileID.endsWith('/' + file.cloudPath)) auth.fail('forbidden');
  return fileID;
}

exports.main = async (event = {}) => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  if (!openid) return { ok: false, reason: 'noauth' };
  try {
    if (event.expectedOpenid && event.expectedOpenid !== openid) auth.fail('account_changed');
    if (event.action === 'revoke') {
      if (event.expectedOpenid !== openid || !/^[a-f0-9]{64}$/.test(event.sessionToken || '')) auth.fail('noauth');
      return await db.runTransaction(async txn => {
        const id = 'session_' + auth.digest(event.sessionToken);
        const session = await auth.read(txn, 'config', id);
        if (session && session._openid !== openid) auth.fail('noauth');
        if (session) await txn.collection('config').doc(id).update({ data: { revokedAt: Date.now() } });
        return { ok: true };
      });
    }
    if (event.action || event.nickName !== undefined || event.avatarUrl !== undefined || event.nickname !== undefined || event.verifiedAvatarRef !== undefined || event.profileVersion !== undefined || event.subInc) {
      return await db.runTransaction(async txn => {
        const canonicalProfile = event.action === 'profile.update';
        const { user, session } = await auth.touch(txn, openid, event, !!event.action && !canonicalProfile);
        const patch = { version: (user.version || 1) + 1 };
        if (event.action === 'requestDeletion') {
          if (user.status && user.status !== 'active') auth.fail('account_closing');
          Object.assign(patch, { status: 'closing', deletionRequestedAt: Date.now(), deletionScheduledAt: Date.now() + GRACE });
        } else if (event.action === 'cancelDeletion') {
          if (user.status !== 'closing' || user.cleanupStartedAt) auth.fail('not_closing');
          Object.assign(patch, { status: 'active', deletionRequestedAt: 0, deletionScheduledAt: 0 });
        } else if (event.action === 'reactivate') {
          if (user.status !== 'deleted') auth.fail('not_deleted');
          Object.assign(patch, { status: 'active', accountEpoch: (user.accountEpoch || 1) + 1, nickName: '', avatarUrl: '', subs: { weather: 0, task: 0, alert: 0 }, notified: {}, deletedAt: 0, cleanupStartedAt: 0 });
        } else if (event.action === 'tutorial.complete') {
          if (user.status && user.status !== 'active') auth.fail(user.status === 'deleted' ? 'account_deleted' : 'account_closing');
          if (Object.keys(event).some(field => !['action', 'tutorialVersion', 'tutorialResetAt', 'sessionToken', 'expectedOpenid', 'deviceId', 'tcbContext', 'userInfo'].includes(field))) auth.fail('badargs');
          if (!Number.isSafeInteger(event.tutorialVersion) || event.tutorialVersion < 1) auth.fail('badargs');
          if (event.tutorialVersion < (user.tutorialRequiredVersion || 0)) auth.fail('tutorial_version_required');
          if (event.tutorialResetAt !== undefined && (!Number.isSafeInteger(event.tutorialResetAt) || event.tutorialResetAt < 0)) auth.fail('badargs');
          if ((user.tutorialResetAt || 0) !== (event.tutorialResetAt || 0)) auth.fail('tutorial_reset_required');
          if ((user.tutorialVersionSeen || 0) >= event.tutorialVersion) return profileResponse(txn, user, session.deviceId, event.sessionToken, false, session);
          patch.tutorialVersionSeen = event.tutorialVersion;
          patch.tutorialShownAt = Date.now();
        } else if (canonicalProfile) {
          // The mini-program host injects tcbContext/userInfo; neither is an identity authority.
          if (Object.keys(event).some(field => !['action', 'nickname', 'verifiedAvatarRef', 'profileVersion', 'sessionToken', 'expectedOpenid', 'deviceId', 'tcbContext', 'userInfo'].includes(field))) auth.fail('badargs');
          if (event.nickname === undefined && event.verifiedAvatarRef === undefined) auth.fail('badargs');
          if (!Number.isSafeInteger(event.profileVersion) || event.profileVersion < 1) auth.fail('badargs');
          if (event.profileVersion !== (user.version || 1)) auth.fail('PROFILE_VERSION_CONFLICT');
          if (event.nickname !== undefined) {
            if (typeof event.nickname !== 'string' || event.nickname.length > 32) auth.fail('badargs');
            patch.nickName = event.nickname.trim();
          }
          if (event.verifiedAvatarRef !== undefined) patch.avatarUrl = await verifiedAvatar(txn, openid, event.verifiedAvatarRef);
        } else if (event.action) auth.fail('bad_action');
        else {
          if (event.nickname !== undefined || event.verifiedAvatarRef !== undefined || event.profileVersion !== undefined) auth.fail('bad_action');
          if (event.subInc) auth.fail('bad_action');
          if (event.nickName !== undefined) { if (typeof event.nickName !== 'string' || event.nickName.length > 32) auth.fail('badargs'); patch.nickName = event.nickName.trim(); }
          if (event.avatarUrl !== undefined) {
            if (typeof event.avatarUrl !== 'string') auth.fail('badargs');
            if (event.avatarUrl && event.avatarUrl !== user.avatarUrl) await verifiedAvatar(txn, openid, event.avatarUrl);
            patch.avatarUrl = event.avatarUrl;
          }
        }
        if (canonicalProfile && (patch.nickName === undefined || patch.nickName === (user.nickName || '')) && (patch.avatarUrl === undefined || patch.avatarUrl === (user.avatarUrl || ''))) return profileResponse(txn, user, session.deviceId, event.sessionToken, false, session);
        await txn.collection('users').doc(user._id).update({ data: patch });
        return profileResponse(txn, Object.assign({}, user, patch), session.deviceId, event.sessionToken, true, session);
      });
    }
    const records = await db.collection('users').where({ _openid: openid }).limit(2).get();
    if (records.data.length > 1) auth.fail('storage');
    let user = records.data[0];
    let isNew = false;
    if (!user) {
      user = { _openid: openid, nickName: '', avatarUrl: '', subs: { weather: 0, task: 0, alert: 0 }, tutorialVersionSeen: 0, tutorialShownAt: 0, status: 'active', version: 1, createdAt: Date.now() };
      try { user._id = (await db.collection('users').add({ data: user }))._id; isNew = true; }
      catch (e) { const retry = await db.collection('users').where({ _openid: openid }).limit(2).get(); if (retry.data.length !== 1) throw e; user = retry.data[0]; }
    }
    return await db.runTransaction(async txn => {
      const fresh = await auth.read(txn, 'users', user._id);
      if (event.sessionToken) {
        const existing = await auth.verify(txn, openid, event, true);
        if (existing.session.deviceId !== event.deviceId || existing.user._id !== fresh._id) auth.fail('account_changed');
      }
      const patch = { status: fresh.status || 'active', lastLoginAt: Date.now(), version: (fresh.version || 0) + 1 };
      await txn.collection('users').doc(user._id).update({ data: patch });
      return Object.assign(await profileResponse(txn, Object.assign({}, fresh, patch), event.deviceId, event.sessionToken, false), { isNew });
    });
  } catch (error) { return { ok: false, reason: error.code || 'storage' }; }
};

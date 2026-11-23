const crypto = require('crypto');
const auth = require('./auth');
const { removeForPlot } = require('./plot-boundaries');
const domain = require('./business-domain');
const COLLECTIONS = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags'];
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const result = {};
    Object.keys(value).sort().forEach(field => { if (!['_id', '_openid', 'localPath', 'uploadFailed'].includes(field)) result[field] = canonical(value[field]); });
    return result;
  }
  return value;
}
function validId(id) { if (typeof id !== 'string' || !/^[\w@#.:/-]{1,160}$/.test(id)) auth.fail('badargs'); return id; }
function payload(value, depth = 0) {
  if (depth > 10) auth.fail('badargs');
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length <= 64000) return value;
  if (Array.isArray(value) && value.length <= 1000) return value.map(item => payload(item, depth + 1));
  if (!value || typeof value !== 'object') auth.fail('badargs');
  const result = {};
  Object.keys(value).forEach(field => {
    if (!/^[\w\u4e00-\u9fff :@#/-]{1,160}$/.test(field) || ['__proto__', 'constructor', 'prototype', '_openid', '_owner', '_sync', '_outbox'].includes(field)) auth.fail('badargs');
    if (!['_id', 'localPath', 'uploadFailed'].includes(field)) result[field] = payload(value[field], depth + 1);
  });
  return result;
}
function createBusiness(db, storage) {
  async function dispatch(openid, event) {
    if (event.action === 'getFileURLs') {
      if (!Array.isArray(event.fileIDs) || !event.fileIDs.length || event.fileIDs.length > 20 || event.fileIDs.some(fileID => typeof fileID !== 'string' || !/^cloud:\/\/[^\s]{1,990}$/.test(fileID))) auth.fail('badargs');
      const { user } = await auth.verify(db, openid, event);
      const fileIDs = [...new Set(event.fileIDs)];
      for (const fileID of fileIDs) {
        const ticket = await auth.read(db, 'config', 'file_' + auth.digest(fileID));
        if (ticket) {
          if (ticket._openid !== openid || ticket.fileID !== fileID || !ticket.verified) auth.fail('forbidden');
        } else {
          // Unticketed private uploads cannot be legitimized by a legacy reference.
          if (fileID.includes('/private/')) auth.fail('forbidden');
          if (user.avatarUrl !== fileID) {
            const owned = await db.collection('costs').where({ _openid: openid, 'attachments.fileID': fileID }).limit(1).get();
            if (!owned.data.length) auth.fail('forbidden');
          }
        }
      }
      const result = await storage.getTempFileURL({ fileList: fileIDs.map(fileID => ({ fileID, maxAge: 300 })) });
      await auth.verify(db, openid, event);
      return { ok: true, fileList: fileIDs.map(fileID => {
        const item = (result.fileList || []).find(file => file.fileID === fileID);
        const tempFileURL = item && (!item.code || item.code === 'SUCCESS') && /^https:\/\//.test(item.tempFileURL || '') ? item.tempFileURL : '';
        return { fileID, tempFileURL, error: tempFileURL ? '' : 'storage' };
      }) };
    }
    if (event.action === 'registerSubscriptions') {
      validId(event.registrationId);
      if (!Array.isArray(event.kinds) || !event.kinds.length || event.kinds.length > 3 || new Set(event.kinds).size !== event.kinds.length || event.kinds.some(kind => !['weather', 'task', 'alert'].includes(kind))) auth.fail('badargs');
      return db.runTransaction(async txn => {
        const { user } = await auth.touch(txn, openid, event);
        const receiptId = 'subscription_' + auth.digest(openid + '\0' + event.registrationId);
        const previous = await auth.read(txn, 'config', receiptId);
        if (previous && JSON.stringify(previous.kinds) !== JSON.stringify(event.kinds)) auth.fail('id_conflict');
        const subs = Object.assign({ weather: 0, task: 0, alert: 0 }, user.subs);
        let version = user.version || 1;
        if (!previous) {
          event.kinds.forEach(kind => { subs[kind]++; }); version++;
          await txn.collection('users').doc(user._id).update({ data: { subs, version } });
          await txn.collection('config').doc(receiptId).set({ data: { _openid: openid, kinds: event.kinds, at: Date.now() } });
        }
        return { ok: true, openid, version, user: { nickName: user.nickName || '', avatarUrl: user.avatarUrl || '', subs } };
      });
    }
    if (event.action === 'prepareFile') {
      if (!['avatars', 'attachments'].includes(event.kind) || !Number.isSafeInteger(event.size) || event.size < 1 || event.size > 5 * 1024 * 1024) auth.fail('badargs');
      if (event.kind === 'attachments') validId(event.costId);
      await auth.verify(db, openid, event);
      const cloudPath = 'private/' + auth.digest(openid) + '/' + event.kind + '/' + crypto.randomBytes(24).toString('hex') + '.jpg';
      const result = await storage.getUploadMetadata({ cloudPath });
      const data = result.data;
      if (!data || !data.fileId || !data.url || !data.authorization || !data.token) auth.fail('storage');
      await db.runTransaction(async txn => {
        await auth.touch(txn, openid, event);
        await txn.collection('config').doc('file_' + auth.digest(data.fileId)).set({ data: { _openid: openid, fileID: data.fileId, cloudPath, kind: event.kind, costId: event.costId || '', size: event.size, expiresAt: Date.now() + 600000, verified: false } });
      });
      return { ok: true, fileID: data.fileId, url: data.url, formData: { key: cloudPath, Signature: data.authorization, 'x-cos-security-token': data.token, 'x-cos-meta-fileid': data.cosFileId } };
    }
    if (event.action === 'commitFile') {
      if (typeof event.fileID !== 'string' || event.fileID.length > 1000) auth.fail('badargs');
      await auth.verify(db, openid, event);
      const docId = 'file_' + auth.digest(event.fileID), ticket = await auth.read(db, 'config', docId);
      if (!ticket || ticket._openid !== openid || ticket.expiresAt < Date.now()) auth.fail('forbidden');
      const file = await storage.downloadFile({ fileID: event.fileID });
      const bytes = file.fileContent;
      if (!Buffer.isBuffer(bytes) || bytes.length !== ticket.size || bytes.length > 5 * 1024 * 1024 || !(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 || bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))) auth.fail('bad_file');
      return db.runTransaction(async txn => {
        await auth.touch(txn, openid, event);
        const fresh = await auth.read(txn, 'config', docId);
        if (!fresh || fresh._openid !== openid || fresh.expiresAt < Date.now()) auth.fail('forbidden');
        await txn.collection('config').doc(docId).update({ data: { verified: true } });
        return { ok: true, fileID: event.fileID };
      });
    }
    if (!COLLECTIONS.includes(event.collection)) auth.fail('badargs');
    const col = event.collection;
    await auth.verify(db, openid, event);
    if (event.action === 'listBusiness') {
      if (event.since !== undefined && (!Number.isSafeInteger(event.since) || event.since < 0)) auth.fail('badargs');
      const base = { _openid: openid };
      // Full owner snapshots include old documents without updatedAt.
      const filter = Object.assign({}, base);
      if (event.cursor) filter._id = db.command.gt(validId(event.cursor));
      const total = (await db.collection(col).where(base).count()).total;
      const page = await db.collection(col).where(filter).orderBy('_id', 'asc').limit(100).get();
      await auth.verify(db, openid, event);
      return { ok: true, total, items: page.data, nextCursor: page.data.length === 100 ? page.data[99]._id : null };
    }
    const id = validId(event.id);
    if (event.action === 'readBusiness') {
      const record = await auth.read(db, col, id);
      if (record && record._openid !== openid) auth.fail('forbidden');
      await auth.verify(db, openid, event);
      return { ok: true, record };
    }
    if (event.action !== 'writeBusiness' || event.previous === undefined || event.next === undefined) auth.fail('badargs');
    const next = event.next === null ? null : payload(event.next);
    if (next && JSON.stringify(next).length > 250000) auth.fail('badargs');
    if (next && !['weather', 'tags'].includes(col) && next.id !== id) auth.fail('badargs');
    return db.runTransaction(async txn => {
      await auth.touch(txn, openid, event);
      const previous = await auth.read(txn, col, id);
      if (previous && previous._openid !== openid) auth.fail('forbidden');
      if (JSON.stringify(canonical(previous)) !== JSON.stringify(canonical(event.previous))) auth.fail('SYNC_RACE');
      if (col === 'costs' && previous && ['totalCents', 'allocationLedger', 'settlement', 'settlements', 'legacyPaidCents', 'grainAllocations', 'soldQtyJinDecimal'].some(field => previous[field] !== undefined)) {
        const protectedFields = value => {
          const result = domain.stable(value);
          if (result) { delete result.note; delete result.attachments; delete result.sub; delete result.subtypeName; }
          return result;
        };
        if (!next || previous.subtypeName !== undefined && (typeof next.subtypeName !== 'string' || next.subtypeName !== next.sub) || JSON.stringify(protectedFields(previous)) !== JSON.stringify(protectedFields(next))) auth.fail('SYNC_RACE');
      }
      for (const attachment of next && next.attachments || []) {
        if (!attachment.fileID) auth.fail('attachment_pending');
        const file = await auth.read(txn, 'config', 'file_' + auth.digest(attachment.fileID));
        const existing = (previous && previous.attachments || []).some(item => item.fileID === attachment.fileID);
        if (!existing && (!file || file._openid !== openid || file.kind !== 'attachments' || file.costId !== id || !file.verified)) auth.fail('forbidden');
      }
      if (next) await txn.collection(col).doc(id).set({ data: Object.assign({}, next, { _openid: openid }) });
      else if (previous) {
        if (col === 'plots') await removeForPlot(txn, openid, id);
        await txn.collection(col).doc(id).remove();
      }
      return { ok: true, _id: id };
    });
  }
  return { dispatch };
}
module.exports = { createBusiness, COLLECTIONS };

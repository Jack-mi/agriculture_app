const { authenticate, clientFixture } = require('./account-test-db');
const test = require('node:test');
const assert = require('node:assert/strict');

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
const mem = {};
let cloudData = {};
let failWrites = false;
let failRemoves = false;
let failStorage = '';
let failReads = null;
let repeatPages = false;
let pageSize = 100;
let beforeUpdate = null;
let afterWrite = null;
let calls = [];
let uploads = 0;
let failUploads = false;
let serviceBridge;
const marker = (kind, value) => ({ kind, value });
const command = {
  gt: value => marker('gt', value), exists: value => marker('exists', value),
  set: value => marker('set', value), remove: () => marker('remove')
};
function matches(record, where) {
  return Object.entries(where).every(([key, value]) => {
    if (value && value.kind === 'gt') return record[key] > value.value;
    if (value && value.kind === 'exists') return (record[key] !== undefined) === value.value;
    if (key === '_openid' && record[key] === undefined) return value === mem.guyuji_openid;
    return record[key] === value;
  });
}
function collection(name) {
  function query(where = {}, offset = 0, limit = 100) {
    function rows() { return (cloudData[name] || []).filter(record => matches(record, where)).sort((left, right) => left._id.localeCompare(right._id)); }
    function writeGuard() { if (failWrites) throw new Error('Permission denied'); }
    return {
      where: conditions => query(conditions, offset, limit),
      orderBy: () => query(where, offset, limit),
      skip: next => query(where, next, limit),
      limit: next => query(where, offset, next),
      async count() {
        calls.push({ name, type: 'count', where });
        if (failReads && failReads(name, 'count', offset)) throw new Error('Read unavailable');
        return { total: rows().length };
      },
      async get() {
        calls.push({ name, type: 'get', where, offset, limit });
        if (failReads && failReads(name, 'get', offset)) throw new Error('Read unavailable');
        return { data: clone(rows().slice(repeatPages ? 0 : offset, (repeatPages ? 0 : offset) + Math.min(limit, pageSize))) };
      },
      async update({ data }) {
        writeGuard();
        if (beforeUpdate) await beforeUpdate(name);
        const selected = rows();
        selected.forEach(record => {
          Object.entries(data).forEach(([key, value]) => {
            if (value && value.kind === 'remove') delete record[key];
            else record[key] = clone(value && value.kind === 'set' ? value.value : value);
          });
        });
        if (afterWrite) await afterWrite(name);
        return { stats: { updated: selected.length } };
      },
      async remove() {
        if (failRemoves || failWrites) throw new Error('Remove permission denied');
        if (beforeUpdate) await beforeUpdate(name);
        const selected = rows();
        cloudData[name] = (cloudData[name] || []).filter(record => !selected.includes(record));
        return { stats: { removed: selected.length } };
      },
      async add({ data }) {
        writeGuard();
        if (Object.prototype.hasOwnProperty.call(data, '_openid')) throw new Error('Invalid Key Name: _openid');
        const id = data._id || name + '-new';
        if ((cloudData[name] || []).some(record => record._id === id)) throw new Error('Duplicate document');
        cloudData[name] = (cloudData[name] || []).concat(Object.assign({ _id: id, _openid: mem.guyuji_openid }, clone(data)));
        if (afterWrite) await afterWrite(name);
        return { _id: id };
      },
      doc(id) {
        return {
          async get() {
            if (failReads && failReads(name, 'doc', 0)) throw new Error('Read unavailable');
            const data = (cloudData[name] || []).find(record => record._id === id);
            if (!data) { const error = new Error('Document does not exist'); error.code = 'DATABASE_DOCUMENT_NOT_EXIST'; throw error; }
            return { data: clone(data) };
          },
          async set({ data }) {
            writeGuard();
            cloudData[name] = (cloudData[name] || []).filter(record => record._id !== id).concat(Object.assign({ _id: id }, clone(data)));
            if (afterWrite) await afterWrite(name);
            return {};
          },
          async remove() {
            if (failRemoves || failWrites) throw new Error('Remove permission denied');
            cloudData[name] = (cloudData[name] || []).filter(record => record._id !== id);
            return { stats: { removed: 1 } };
          }
        };
      }
    };
  }
  return query();
}
let fixtureVersion = 1;
async function invoke({ name, data = {} }) {
  if (serviceBridge && name === 'userRecords') {
    try { return { result: await serviceBridge.dispatch(mem.guyuji_openid, data) }; }
    catch (error) { return { result: { ok: false, reason: error.code || 'storage' } }; }
  }
  if (name === 'login') {
    if (data.action === 'revoke') return { result: { ok: true } };
    if (data.action === 'profile.update') {
      const previous = (mem['guyuji_user_cache_' + mem.guyuji_openid] || {}).profile || {};
      const version = ++fixtureVersion;
      return { result: { ok: true, openid: mem.guyuji_openid || 'test-user', version, profileVersion: version, localStatus: 'not_written', cloudStatus: 'saved', user: { nickName: data.nickname === undefined ? previous.nickName || '' : data.nickname.trim(), avatarUrl: data.verifiedAvatarRef === undefined ? previous.avatarUrl || '' : data.verifiedAvatarRef, subs: {} } } };
    }
    return { result: { ok: true, openid: mem.guyuji_openid || 'test-user', accountStatus: 'active', sessionToken: 'a'.repeat(64), serverTime: Date.now(), expiresAt: Date.now() + 86400000, version: ++fixtureVersion, user: { nickName: String(data.nickName || '').trim(), avatarUrl: data.avatarUrl || '', subs: {} } } };
  }
  const database = wx.cloud.database(), col = database.collection(data.collection);
  if (data.action === 'listBusiness') {
    const base = { _openid: mem.guyuji_openid };
    const total = (await col.where(base).count()).total;
    const filter = Object.assign({}, base);
    if (data.cursor && !repeatPages) filter._id = command.gt(data.cursor);
    if (data.cursor && failReads && failReads(data.collection, 'get', 100)) throw new Error('Read unavailable');
    const items = (await col.where(filter).orderBy('_id', 'asc').limit(100).get()).data;
    return { result: { ok: true, items, total, nextCursor: items.length === 100 ? items[items.length - 1]._id : null } };
  }
  if (data.action === 'readBusiness') return { result: { ok: true, record: (await col.where({ _id: data.id, _openid: mem.guyuji_openid }).get()).data[0] || null } };
  if (data.action === 'writeBusiness') {
    if (failWrites || data.next === null && failRemoves) throw new Error('Permission denied');
    if (beforeUpdate) await beforeUpdate(data.collection);
    const prior = (cloudData[data.collection] || []).find(row => row._id === data.id) || null;
    if (JSON.stringify(prior) !== JSON.stringify(data.previous)) return { result: { ok: false, reason: 'SYNC_RACE' } };
    if (data.next === null) cloudData[data.collection] = (cloudData[data.collection] || []).filter(row => row._id !== data.id);
    else cloudData[data.collection] = (cloudData[data.collection] || []).filter(row => row._id !== data.id).concat(Object.assign({ _id: data.id, _openid: mem.guyuji_openid }, clone(data.next)));
    if (afterWrite) await afterWrite(data.collection);
    return { result: { ok: true, _id: data.id } };
  }
  if (data.action === 'registerSubscriptions') return { result: { ok: false, reason: 'storage' } };
  throw new Error('Unexpected fixture call: ' + data.action);
}
global.wx = {
  getStorageSync: key => clone(mem[key]),
  setStorageSync(key, value) { if (key === failStorage) throw new Error('Storage full'); mem[key] = clone(value); },
  removeStorageSync(key) { delete mem[key]; },
  cloud: {
    init() {},
    callFunction: invoke,
    uploadFile: async ({ cloudPath }) => { uploads++; if (failUploads) throw new Error('Upload offline'); return { fileID: 'cloud://test/' + cloudPath }; },
    database: () => ({ command, collection })
  }
};
global.getApp = () => null;
authenticate();
const store = require('../utils/store.js');
const sync = require('../utils/sync.js');
const realUploadFile = sync.uploadFile;
const attach = require('../utils/attach.js');

function reset(data = {}) {
  Object.keys(mem).forEach(key => delete mem[key]); authenticate();
  mem.guyuji_openid = 'test-user'; authenticate('test-user');
  cloudData = {};
  failWrites = false;
  failRemoves = false;
  failStorage = '';
  failReads = null;
  repeatPages = false;
  pageSize = 100;
  beforeUpdate = null;
  afterWrite = null;
  calls = [];
  uploads = 0;
  failUploads = false;
  serviceBridge = null;
  store.replaceAll(Object.assign({ _owner: mem.guyuji_openid }, data));
  sync.init('test-env');
  seedProfile({ nickName: '', avatarUrl: '' });
  sync.uploadFile = (filePath, kind, costId) => new Promise((resolve, reject) => {
    const result = wx.cloud.uploadFile({ cloudPath: kind + '/' + costId, success: resolve, fail: reject });
    if (result && result.then) result.then(resolve, reject);
  });
}
function seedProfile(profile, subs = {}) {
  mem['guyuji_user_cache_' + mem.guyuji_openid] = { version: 1, profile, subs };
}
function clearPending() { store.updateSync(data => { data._outbox = []; }); }
function reload() { store.replaceAll(clone(mem[store.KEY].accounts[mem.guyuji_openid])); }
function sampleTags() {
  return { _id: 'tags-user', cost: { agri: ['custom'] }, income: ['custom-income'], log: [], templates: [{ id: 'template-user' }], accounts: [{ id: 'bank-user', name: 'custom-bank', initial: 55 }], accountsVer: 999, stock: [{ id: 'stock-user', onHand: 90 }], stockInit: true, logStock: false, recurring: [{ id: 'rec-user' }], budget: { season: 500 }, varieties: { wheat: ['custom-variety'] }, tillage: ['custom-tillage'], unknownExtension: { nested: 44 }, updatedAt: 10, revision: 7 };
}

test('actual business service accepts AI action keys and attachment edits without false conflicts', async () => {
  reset();
  const { createAccountDatabase } = require('./account-test-db');
  const db = createAccountDatabase(), auth = require('../../cloudfunctions/login/auth');
  const owner = mem.guyuji_openid;
  const user = { _id: owner, _openid: owner, status: 'active', accountEpoch: 1 };
  await db.collection('users').doc(owner).set({ data: user });
  await db.runTransaction(txn => auth.issue(txn, user, 'device', 'a'.repeat(64)));
  const bytes = Buffer.from([255, 216, 255, 0]);
  const fileID = 'cloud://test/private/' + auth.digest(owner) + '/attachments/receipt.jpg';
  serviceBridge = require('../../cloudfunctions/userRecords/service').createService(db, undefined, {
    getUploadMetadata: async () => ({ data: { fileId: fileID, url: 'https://storage.test/upload', authorization: 'signed', token: 'ticket', cosFileId: 'receipt' } }),
    downloadFile: async () => ({ fileContent: bytes })
  });
  const upload = sync.uploadFile;
  wx.getFileSystemManager = () => ({ getFileInfo: options => options.success({ size: bytes.length }) });
  wx.uploadFile = options => options.success({ statusCode: 204 });
  sync.uploadFile = realUploadFile;
  try {
    store.costs.save({ id: 'c1', note: 'first', aiActions: { 'legacy:card': true, 'req:a0': true }, attachments: [{ name: 'receipt', localPath: '/tmp/receipt.jpg', size: bytes.length }] });
    await sync.flush();
    assert.equal(sync.status().pending, 0);
    assert.equal(db.dump('costs')[0].attachments[0].localPath, undefined);
    assert.equal(db.dump('costs')[0].aiActions['req:a0'], true);
    assert.equal(store.costs.get('c1').attachments[0].localPath, '/tmp/receipt.jpg');
    store.costs.save({ ...store.costs.get('c1'), note: 'edited' });
    await sync.pull(); await sync.flush();
    assert.equal(sync.status().conflicts, 0);
    assert.equal(sync.status().dead, 0);
    assert.equal(sync.status().pending, 0);
    assert.equal(db.dump('costs')[0].note, 'edited');
    const session = { sessionToken: 'a'.repeat(64), expectedOpenid: owner };
    for (const key of ['unsafe.field', '__proto__', '_openid']) {
      await assert.rejects(serviceBridge.dispatch(owner, { ...session, action: 'writeBusiness', collection: 'tags', id: 'unsafe', previous: null, next: JSON.parse('{"' + key + '":true}') }), { code: 'badargs' });
    }
  } finally { serviceBridge = null; sync.uploadFile = upload; delete wx.uploadFile; delete wx.getFileSystemManager; }
});

test('authenticated file resolver keeps signed URLs out of persistent profile and business data', async () => {
  reset();
  const { createAccountDatabase } = require('./account-test-db');
  const db = createAccountDatabase(), auth = require('../../cloudfunctions/userRecords/auth');
  const fileID = 'cloud://test/private/test-user/avatars/avatar.jpg';
  const user = { _id: 'test-user', _openid: 'test-user', status: 'active', accountEpoch: 1, avatarUrl: fileID };
  await db.collection('users').doc(user._id).set({ data: user });
  await db.runTransaction(txn => auth.issue(txn, user, 'device', 'a'.repeat(64)));
  await db.collection('config').doc('file_' + auth.digest(fileID)).set({ data: { _openid: user._openid, fileID, verified: true } });
  seedProfile({ nickName: 'farmer', avatarUrl: fileID });
  const before = clone(mem);
  serviceBridge = require('../../cloudfunctions/userRecords/service').createService(db, undefined, {
    getTempFileURL: async () => ({ fileList: [{ fileID, tempFileURL: 'https://storage.test/signed' }] })
  });
  try {
    assert.deepEqual(await sync.fileURLs([fileID]), { [fileID]: 'https://storage.test/signed' });
    assert.deepEqual(mem, before);
    assert.equal(sync.profile().avatarUrl, fileID);
    await assert.rejects(sync.fileURLs(['cloud://test/foreign']), /forbidden/);
    const session = require('../utils/auth');
    session.invalidateFixture('logged_out');
    await assert.rejects(sync.fileURLs([fileID]), /noauth/);
  } finally { serviceBridge = null; authenticate(); }
});

test('file resolver rejects signed-link callbacks after an account switch', async () => {
  reset();
  const owner = mem.guyuji_openid, fileID = 'cloud://test/private/test-user/avatars/avatar.jpg';
  let complete;
  serviceBridge = { dispatch: () => new Promise(resolve => { complete = resolve; }) };
  try {
    const pending = sync.fileURLs([fileID]);
    authenticate('other');
    complete({ ok: true, fileList: [{ fileID, tempFileURL: 'https://storage.test/old-owner' }] });
    await assert.rejects(pending, /account_changed/);
  } finally { serviceBridge = null; authenticate(owner); }
});

test('remote record reads are owner-filtered and missing doc permission errors cannot block new writes', async () => {
  reset();
  failReads = (name, type) => type === 'doc';
  store.plots.save({ id: 'p1', name: 'new' });
  await sync.flush();
  assert.equal(store.outbox().length, 0);
  assert.equal(cloudData.plots[0]._openid, 'test-user');
  assert.ok(calls.some(call => call.type === 'get' && call.where._id === 'p1' && call.where._openid === 'test-user'));
});

test('unchanged API weather timestamps and default tags do not create false conflicts', async () => {
  reset();
  cloudData.tags = [{ _id: 'tags-user', updatedAt: 10 }];
  cloudData.weather = [{ _id: 'p1@2026-10-30', plotId: 'p1', date: '2026-10-30', t: 20, p: 1, wind: 2, src: 'api', updatedAt: 10 }];
  await sync.pull();
  store.weather.putApi('p1', { '2026-10-30': { t: 20, p: 1, wind: 2 } });
  store.db().tags.logStock = false;
  store.save();
  await sync.pull();
  assert.equal(sync.status().conflicts, 0);
  await sync.flush();
  assert.equal(sync.status().conflicts, 0);
  assert.equal(store.outbox().length, 0);
  assert.equal(cloudData.tags[0].logStock, false);
});

test('unresolved conflicts retain pending payload without automatic retry or deadletter churn', async () => {
  reset();
  cloudData.plots = [{ _id: 'p1', name: 'base', updatedAt: 1 }];
  await sync.pull();
  store.plots.save({ id: 'p1', name: 'local' });
  cloudData.plots[0].name = 'remote';
  cloudData.plots[0].updatedAt = 2;
  await sync.flush();
  const evidence = clone(store.outbox());
  const reads = calls.length;
  for (let attempt = 0; attempt < 8; attempt++) await sync.flush();
  assert.deepEqual(store.outbox(), evidence);
  assert.equal(calls.length, reads);
  assert.equal(sync.status().dead, 0);
  assert.equal(sync.status().conflicts, 1);
  assert.equal(cloudData.plots[0].name, 'remote');
});

test('legacy task status merges automatically when only cloud metadata changed', async () => {
  reset();
  store.tasks.save({ id: 'task', title: '去巡一次田，看看长势', status: 'open' });
  await sync.flush();
  store.db().tasks[0].status = 'expired';
  store.save();
  cloudData.tasks[0].updatedAt++;
  cloudData.tasks[0].businessVersion = 'cloud-metadata';
  await sync.pull();
  assert.equal(sync.status().conflicts, 1);
  const result = await sync.flush();
  assert.equal(result.conflicts, 0);
  assert.equal(result.pending, 0);
  assert.equal(cloudData.tasks[0].status, 'expired');
  assert.equal(cloudData.tasks[0].title, '去巡一次田，看看长势');
  assert.equal(store.tasks.get('task').status, 'expired');
  assert.equal(sync.conflicts()[0].choice, 'auto_merge');
});

test('derived rule task conflicts auto-merge cleanly while user decisions remain protected', async () => {
  reset();
  const baseTask = { id: 'season_1#any.frost', seasonId: 'season_1', plotId: 'p1', source: 'weather', status: 'open', dueStart: '2026-12-26', dueEnd: '2026-12-27', title: '降温霜冻防护', updatedAt: 100 };
  cloudData.tasks = [{ ...baseTask, _id: baseTask.id }];
  await sync.pull();
  // Local device refreshes rule task date
  store.updateSync(data => {
    const idx = data.tasks.findIndex(t => t.id === baseTask.id);
    const localTask = { ...baseTask, dueStart: '2026-12-29', dueEnd: '2026-12-30', updatedAt: 200 };
    if (idx >= 0) data.tasks[idx] = localTask;
    else data.tasks.push(localTask);
    data._outbox.push({ col: 'tasks', op: 'upsert', id: baseTask.id, version: 'v_local', at: 200, base: { ...baseTask }, data: localTask });
  });
  // Cloud already received another refresh
  cloudData.tasks[0] = { ...baseTask, _id: baseTask.id, dueStart: '2026-12-28', dueEnd: '2026-12-29', updatedAt: 300 };
  await sync.pull();
  assert.equal(sync.status().conflicts, 0);
  await sync.flush();
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().conflicts, 0);

  // User-decided rule task beats pure derived remote state
  const decidedLocal = { ...baseTask, dueStart: '2026-12-31', dueEnd: '2026-12-31', status: 'done', updatedAt: 400 };
  store.updateSync(data => {
    const idx = data.tasks.findIndex(t => t.id === baseTask.id);
    data.tasks[idx] = decidedLocal;
    data._outbox.push({ col: 'tasks', op: 'upsert', id: baseTask.id, version: 'v_decided', at: 400, base: { ...baseTask }, data: decidedLocal });
  });
  cloudData.tasks[0] = { ...baseTask, _id: baseTask.id, dueStart: '2026-12-28', dueEnd: '2026-12-29', status: 'open', updatedAt: 500 };
  await sync.pull();
  await sync.flush();
  assert.equal(sync.status().conflicts, 0);
  assert.equal(cloudData.tasks[0].status, 'done');
  assert.equal(cloudData.tasks[0].dueStart, '2026-12-31');
});

test('legacy three-way merge keeps disjoint local and remote field edits', async () => {
  reset();
  store.tasks.save({ id: 'task', title: '原待办', status: 'open' });
  await sync.flush();
  store.db().tasks[0].status = 'done';
  store.save();
  cloudData.tasks[0].title = '另一设备改的标题';
  cloudData.tasks[0].updatedAt++;
  await sync.pull();
  await sync.flush();
  assert.equal(cloudData.tasks[0].title, '另一设备改的标题');
  assert.equal(cloudData.tasks[0].status, 'done');
  assert.equal(store.tasks.get('task').title, '另一设备改的标题');
  assert.equal(store.tasks.get('task').status, 'done');
  assert.equal(sync.status().conflicts, 0);
});

test('business-identical records discard only stale local metadata without a cloud rewrite', async () => {
  reset();
  store.tasks.save({ id: 'task', title: '同一待办', status: 'open' });
  await sync.flush();
  store.db().tasks[0].updatedAt++;
  store.save();
  cloudData.tasks[0].businessVersion = 'server-version';
  cloudData.tasks[0].updatedAt += 2;
  const before = clone(cloudData.tasks[0]);
  await sync.pull();
  await sync.flush();
  assert.equal(sync.status().conflicts, 0);
  assert.equal(sync.status().pending, 0);
  assert.deepEqual(cloudData.tasks[0], before);
  assert.equal(store.tasks.get('task').businessVersion, 'server-version');
});

test('cloud weather merge respects pending manual edits and preserves remote manual provenance', () => {
  reset();
  store.weather.setManual('p1', '2026-10-29', 99, 5);
  store.weather.putApi('p1', { '2026-10-29': { t: 20, p: 1 }, '2026-10-30': { t: 21, p: 2, src: 'manual', updatedAt: 10 } }, { fromCloud: true });
  assert.equal(store.weather.ofPlot('p1')['2026-10-29'].t, 99);
  assert.equal(store.weather.ofPlot('p1')['2026-10-30'].src, 'manual');
  assert.equal(store.weather.ofPlot('p1')['2026-10-30'].updatedAt, 10);
  assert.equal(store.outbox().length, 1);
});

test('cloud weather retains high low temperatures and all extended daily fields', async () => {
  reset();
  cloudData.weather = [{ _id: 'p1@2026-11-24', plotId: 'p1', date: '2026-11-24', t: 1, tmin: -1.4, tmax: 4.7, p: 0, wind: 3, weatherCode: 3, precipProbabilityPct: 10, businessVersion: 'weather-version', src: 'api', updatedAt: 10 }];
  await sync.pull();
  const pulled = store.weather.get('p1', '2026-11-24');
  assert.equal(pulled.tmin, -1.4);
  assert.equal(pulled.tmax, 4.7);
  assert.equal(pulled.weatherCode, 3);
  assert.equal(pulled.precipProbabilityPct, 10);
  assert.equal(pulled.businessVersion, 'weather-version');
  store.weather.putApi('p1', { '2026-11-25': { t: 2, tmin: -2, tmax: 6, p: 0, wind: 2, weatherCode: 1, precipProbabilityPct: 20, src: 'api', updatedAt: 11 } }, { fromCloud: true });
  assert.equal(store.weather.get('p1', '2026-11-25').tmin, -2);
  assert.equal(store.weather.get('p1', '2026-11-25').tmax, 6);
  assert.equal(store.weather.get('p1', '2026-11-25').precipProbabilityPct, 20);
});

test('backfill preserves saved manual overlays and never promotes them to upstream values', () => {
  reset();
  const day = { t: null, p: null, wind: 2, src: 'manual', apiValues: { t: null, p: null, wind: null }, manualOverlay: { p: null, wind: 2 }, updatedAt: 10 };
  const map = { '2026-10-30': { ...day, _id: 'p1@2026-10-30', _openid: mem.guyuji_openid, plotId: 'p1', date: '2026-10-30' } };
  store.weather.putApi('p1', map, { fromCloud: true });
  store.weather.putApi('p1', map, { fromCloud: true });
  assert.deepEqual(store.weather.get('p1', '2026-10-30'), day);
  assert.equal(store.outbox().length, 0);
  store.weather.putApi('p1', { '2026-10-30': { ...day, t: 99, updatedAt: 9 } }, { fromCloud: true });
  assert.deepEqual(store.weather.get('p1', '2026-10-30'), day);
});

test('conflict reporting survives restart and time windows without losing new remote evidence', async () => {
  reset();
  const diagnostics = require('../utils/diagnostics.js');
  const original = diagnostics.report;
  const clock = Date.now;
  const reported = [];
  diagnostics.report = (stage, error, metadata) => {
    if (stage !== 'sync.conflict') return null;
    reported.push(metadata);
    return 'receipt_' + reported.length;
  };
  try {
    cloudData.plots = [{ _id: 'p1', name: 'base', updatedAt: 1 }];
    await sync.pull();
    store.plots.save({ id: 'p1', name: 'local' });
    cloudData.plots[0] = { _id: 'p1', name: 'remote', updatedAt: 2 };
    await sync.flush();
    assert.equal(reported.length, 1);
    const evidence = clone(sync.conflicts());
    const pending = clone(store.outbox());
    reload();
    Date.now = () => clock() + 6 * 60 * 1000;
    for (let attempt = 0; attempt < 3; attempt++) { await sync.pull(); await sync.flush(); }
    assert.equal(reported.length, 1);
    assert.deepEqual(sync.conflicts(), evidence);
    assert.deepEqual(store.outbox(), pending);
    cloudData.plots[0] = { _id: 'p1', name: 'new remote', updatedAt: 3 };
    await sync.pull();
    assert.equal(reported.length, 2);
    assert.equal(sync.conflicts().length, 2);
    assert.equal(sync.conflicts()[1].local.name, 'local');
    assert.equal(sync.conflicts()[1].base.name, 'base');
    assert.equal(sync.conflicts()[1].remote.name, 'new remote');
    assert.equal(sync.status().dead, 0);
  } finally { diagnostics.report = original; Date.now = clock; }
});

test('deadletter keeps payload and does not mark synced; retry writes actual cloud data', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'local', area: 10 });
  failWrites = true;
  for (let index = 0; index < 6; index++) await sync.flush();
  assert.equal(store.outbox().length, 0);
  assert.equal(sync.status().dead, 1);
  assert.equal(sync.status().dirty, true);
  assert.equal(sync.status().syncedAt, 0);
  await sync.pull();
  assert.equal(store.plots.get('p1').name, 'local');
  failWrites = false;
  assert.equal(sync.retryDead(), 1);
  const result = await sync.flush();
  assert.equal(result.pending, 0);
  assert.equal(result.dead, 0);
  assert.equal(cloudData.plots[0].name, 'local');
  assert.ok(result.syncedAt > 0);
});

test('reconcile removes confirmed ghost but preserves pending new record', async () => {
  reset({ plots: [{ id: 'ghost', name: 'ghost', updatedAt: 1 }] });
  store.plots.save({ id: 'pending', name: 'not-uploaded' });
  await sync.pull();
  assert.deepEqual(store.db().plots.map(record => record.id), ['pending']);
});

test('reconcile removes hard-deleted costs and logs while preserving their pending creates', async () => {
  reset({ costs: [{ id: 'ghost-cost', updatedAt: 1 }], logs: [{ id: 'ghost-log', updatedAt: 1 }] });
  store.costs.save({ id: 'pending-cost', note: 'not-uploaded' });
  store.logs.save({ id: 'pending-log', text: 'not-uploaded' });
  await sync.pull();
  assert.deepEqual(store.db().costs.map(record => record.id), ['pending-cost']);
  assert.deepEqual(store.db().logs.map(record => record.id), ['pending-log']);
  assert.ok(store.db()._sync.reconcileAt.costs);
  assert.ok(store.db()._sync.reconcileAt.logs);
});

test('reconcile is daily only after all collections were read and saved', async () => {
  reset({ plots: [{ id: 'p1', name: 'ghost' }] });
  failReads = (name, type) => name === 'tasks' && type === 'count';
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
  assert.equal(store.db()._sync.reconcileAt.plots, undefined);
  failReads = null;
  await sync.pull();
  assert.equal(store.db().plots.length, 0);
  store.plots.save({ id: 'p2' });
  clearPending();
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
});

test('profile temporary avatar becomes fileID before persistent readback', async () => {
  reset();
  await sync.updateProfile({ nickName: '  farmer  ', avatarUrl: 'wxfile://temporary' });
  assert.equal(sync.profile().nickName, 'farmer');
  assert.match(sync.profile().avatarUrl, /^cloud:\/\//);
  const before = uploads;
  await sync.updateProfile({ avatarUrl: sync.profile().avatarUrl });
  assert.equal(uploads, before);
});

test('full tags schema and unknown fields survive pull then real cloud rewrite', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  await sync.pull();
  for (const field of ['accounts', 'income', 'templates', 'stock', 'recurring', 'budget', 'unknownExtension', 'varieties', 'tillage']) assert.deepEqual(store.db().tags[field], sampleTags()[field]);
  const tagAt = store.db().tags.updatedAt;
  store.plots.save({ id: 'p1', name: 'business-write' });
  assert.equal(store.db().tags.updatedAt, tagAt);
  store.db().tags.budget.season = 650;
  store.save();
  assert.deepEqual(store.outbox().find(entry => entry.col === 'tags').fields, ['budget']);
  await sync.flush();
  assert.equal(cloudData.tags.length, 1);
  assert.equal(cloudData.tags[0].budget.season, 650);
  for (const field of ['accounts', 'income', 'templates', 'stock', 'recurring', 'unknownExtension', 'varieties', 'tillage']) assert.deepEqual(cloudData.tags[0][field], sampleTags()[field]);
  reload();
  assert.equal(store.db().tags.budget.season, 650);
});

test('complete tags snapshot removes synced extension and aiActions without requeue', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  delete cloudData.tags[0].unknownExtension;
  delete cloudData.tags[0].aiActions;
  cloudData.tags[0].updatedAt = 20;
  await sync.pull();
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.deepEqual(store.db().tags.stock, sampleTags().stock);
  assert.equal(store.outbox().length, 0);
  reload();
  store.plots.save({ id: 'p1', name: 'unrelated-save' });
  assert.equal(store.outbox().some(entry => entry.col === 'tags'), false);
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
});

test('latest complete tags document does not revive deleted fields from older duplicates', async () => {
  reset();
  const older = Object.assign(sampleTags(), { _id: 'tags-old', aiActions: { oldAction: true } });
  const latest = Object.assign(sampleTags(), { updatedAt: 20 });
  delete latest.unknownExtension;
  cloudData.tags = [older, latest];
  await sync.pull();
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.equal(store.db()._sync.tagsDocId, latest._id);
  assert.equal(store.outbox().length, 0);
});

test('pending tags fields survive while unrelated synced deletions apply', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  const pending = store.outbox();
  delete cloudData.tags[0].unknownExtension;
  delete cloudData.tags[0].aiActions;
  cloudData.tags[0].updatedAt = 20;
  await sync.pull();
  assert.deepEqual(store.outbox(), pending);
  assert.equal(store.db().tags.budget.season, 650);
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.equal(sync.status().conflicts, 0);
});

test('pending and dead tags retain deleted-field payloads and full conflict evidence', async () => {
  for (const queue of ['pending', 'dead']) {
    reset();
    cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
    await sync.pull();
    store.db().tags.unknownExtension = { nested: 99 };
    store.db().tags.aiActions.newAction = true;
    store.save();
    if (queue === 'dead') {
      failWrites = true;
      for (let attempt = 0; attempt < 6; attempt++) await sync.flush();
      failWrites = false;
    }
    const evidence = clone(queue === 'dead' ? store.db()._sync.dead : store.outbox());
    delete cloudData.tags[0].unknownExtension;
    delete cloudData.tags[0].aiActions;
    cloudData.tags[0].stock = [{ id: 'stock-user', onHand: 123 }];
    cloudData.tags[0].updatedAt = 20;
    await sync.pull();
    assert.deepEqual(queue === 'dead' ? store.db()._sync.dead : store.outbox(), evidence);
    assert.deepEqual(store.db().tags.unknownExtension, { nested: 99 });
    assert.deepEqual(store.db().tags.aiActions, { oldAction: true, newAction: true });
    assert.equal(store.db().tags.stock[0].onHand, 123);
    const item = sync.conflicts().find(record => !record.resolvedAt);
    assert.deepEqual(item.local, evidence[0].data);
    assert.deepEqual(item.base, evidence[0].base);
    assert.equal(item.remote.unknownExtension, undefined);
    assert.equal(item.remote.aiActions, undefined);
    assert.equal(item.remote.stock[0].onHand, 123);
    await sync.pull();
    assert.equal(sync.conflicts().filter(record => !record.resolvedAt).length, 1);
    sync.resolveConflict(item.key, 'remote');
    assert.equal(store.db().tags.unknownExtension, undefined);
    assert.equal(store.db().tags.aiActions, undefined);
    assert.equal(sync.status().pending, 0);
    assert.equal(sync.status().dead, 0);
    assert.deepEqual(sync.conflicts()[0].local, evidence[0].data);
    assert.equal(sync.conflicts()[0].choice, 'remote');
  }
});

test('complete remote tags deletion resets config without reuploading stale fields', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  cloudData.tags = [];
  await sync.pull();
  for (const field of ['unknownExtension', 'aiActions', 'budget', 'varieties', 'tillage']) assert.equal(store.db().tags[field], undefined);
  assert.deepEqual(store.db().tags.stock, []);
  assert.deepEqual(store.db().tags.recurring, []);
  assert.deepEqual(store.db().tags.templates, []);
  assert.equal(store.db().tags.accounts.some(account => account.id === 'bank-user'), false);
  assert.ok(Array.isArray(store.tags.cost('agri')));
  assert.ok(Array.isArray(store.db().tags.log));
  assert.equal(store.db()._sync.tagsDocId, undefined);
  reload();
  store.plots.save({ id: 'p1', name: 'unrelated-save' });
  assert.equal(store.outbox().some(entry => entry.col === 'tags'), false);
  await sync.flush();
  assert.deepEqual(cloudData.tags, []);
});

test('complete tags deletion keeps pending and dead evidence until explicit conflict resolution', async () => {
  for (const queue of ['pending', 'dead']) {
    reset();
    cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
    await sync.pull();
    store.db().tags.budget = { season: 650 };
    store.save();
    if (queue === 'dead') {
      failWrites = true;
      for (let attempt = 0; attempt < 6; attempt++) await sync.flush();
      failWrites = false;
    }
    const evidence = clone(queue === 'dead' ? store.db()._sync.dead : store.outbox());
    cloudData.tags = [];
    await sync.pull();
    assert.deepEqual(queue === 'dead' ? store.db()._sync.dead : store.outbox(), evidence);
    assert.equal(store.db().tags.budget.season, 650);
    assert.equal(store.db().tags.unknownExtension, undefined);
    assert.equal(store.db().tags.aiActions, undefined);
    assert.equal(store.db()._sync.tagsDocId, 'tags-user');
    const item = sync.conflicts().find(record => !record.resolvedAt);
    assert.equal(item.remote, null);
    assert.equal(item.remoteDocId, 'tags-user');
    assert.deepEqual(item.local, evidence[0].data);
    assert.deepEqual(item.base, evidence[0].base);
    if (queue === 'dead') sync.retryDead();
    await sync.flush();
    assert.deepEqual(cloudData.tags, []);
    sync.resolveConflict(item.key, 'remote');
    assert.equal(store.db().tags.budget, undefined);
    assert.equal(store.db()._sync.tagsDocId, undefined);
    assert.equal(sync.status().pending, 0);
    assert.equal(sync.status().dead, 0);
    assert.equal(sync.status().conflicts, 0);
    assert.deepEqual(sync.conflicts()[0].local, evidence[0].data);
    await sync.flush();
    assert.deepEqual(cloudData.tags, []);
  }
});

test('explicit local tags resolution may recreate deleted config without unrelated old fields', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  cloudData.tags = [];
  await sync.pull();
  const item = sync.conflicts().find(record => !record.resolvedAt);
  assert.ok(item);
  sync.resolveConflict(item.key, 'local');
  await sync.flush();
  assert.equal(cloudData.tags.length, 1);
  assert.equal(cloudData.tags[0].budget.season, 650);
  assert.equal(cloudData.tags[0].unknownExtension, undefined);
  assert.equal(cloudData.tags[0].aiActions, undefined);
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().conflicts, 0);
  assert.equal(sync.conflicts()[0].remote, null);
  assert.equal(sync.conflicts()[0].choice, 'local');
});

test('legacy tags changes preserve their full payload when remote config is deleted', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  store.updateSync(data => { delete data._outbox[0].fields; });
  const pending = store.outbox();
  const local = clone(store.db().tags);
  cloudData.tags = [];
  await sync.pull();
  assert.deepEqual(store.outbox(), pending);
  assert.deepEqual(store.db().tags, local);
  const item = sync.conflicts().find(record => !record.resolvedAt);
  assert.equal(item.remote, null);
  assert.deepEqual(item.local, pending[0].data);
  assert.deepEqual(item.base, pending[0].base);
});

test('failed tags snapshot read never applies config deletion', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  const before = clone(store.db().tags);
  cloudData.tags = [];
  failReads = name => name === 'tags';
  const result = await sync.pull();
  assert.deepEqual(store.db().tags, before);
  assert.equal(store.db()._sync.tagsDocId, 'tags-user');
  assert.ok(result.pullErrors.tags);
});

test('tags upload receipt replaces synced fields deleted remotely without a preceding pull', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  delete cloudData.tags[0].unknownExtension;
  delete cloudData.tags[0].aiActions;
  cloudData.tags[0].updatedAt = 20;
  await sync.flush();
  assert.equal(store.db().tags.budget.season, 650);
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.equal(cloudData.tags[0].unknownExtension, undefined);
  assert.equal(cloudData.tags[0].aiActions, undefined);
  assert.equal(sync.status().pending, 0);
});

test('choosing remote tags conflict replaces unrelated synced fields as a complete snapshot', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  delete cloudData.tags[0].unknownExtension;
  delete cloudData.tags[0].aiActions;
  cloudData.tags[0].budget = { season: 800 };
  cloudData.tags[0].updatedAt = 20;
  await sync.flush();
  const item = sync.conflicts().find(record => !record.resolvedAt);
  sync.resolveConflict(item.key, 'remote');
  assert.equal(store.db().tags.budget.season, 800);
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().conflicts, 0);
  assert.deepEqual(sync.conflicts()[0].local.unknownExtension, sampleTags().unknownExtension);
  assert.deepEqual(sync.conflicts()[0].local.aiActions, { oldAction: true });
});

test('default local fields never overwrite unread cloud configuration on budget push', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  store.db().tags.budget = { season: 700 };
  store.save();
  const before = clone(cloudData.tags);
  const result = await sync.flush();
  assert.equal(result.conflicts, 1);
  assert.deepEqual(cloudData.tags, before);
  assert.equal(store.db().tags.budget.season, 700);
  sync.resolveConflict(sync.conflicts()[0].key, 'local');
  await sync.flush();
  assert.equal(cloudData.tags[0].budget.season, 700);
  assert.deepEqual(cloudData.tags[0].accounts, sampleTags().accounts);
  assert.deepEqual(cloudData.tags[0].unknownExtension, sampleTags().unknownExtension);
});

test('all saved direct tags changes auto enqueue with independent revision', () => {
  reset();
  const fields = ['budget', 'accounts', 'income', 'templates', 'stock', 'stockInit', 'logStock', 'recurring', 'cost', 'log', 'varieties', 'tillage', 'extension'];
  fields.forEach((field, index) => {
    store.db().tags[field] = { changed: index };
    store.save();
    const entry = store.outbox().find(item => item.col === 'tags');
    assert.ok(entry.fields.includes(field), field);
    assert.equal(store.db().tags.revision, index + 1);
  });
});

test('failed tags discovery cannot create duplicate document', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  store.db().tags.budget = { season: 650 };
  store.save();
  failReads = name => name === 'tags';
  await sync.flush();
  assert.equal(cloudData.tags.length, 1);
  assert.equal(sync.status().pending, 1);
  assert.equal(sync.status().syncedAt, 0);
});

test('independent watermarks retry failed collection despite newer successful collection', async () => {
  reset();
  cloudData.costs = [{ _id: 'c1', amount: 5, updatedAt: 5000 }];
  cloudData.logs = [{ _id: 'l1', text: 'saved', updatedAt: 900000 }];
  failReads = name => name === 'costs';
  await sync.pull();
  assert.equal(sync.status().collectionPullAt.costs, undefined);
  assert.equal(sync.status().collectionPullAt.logs, 900000);
  assert.match(sync.status().pullError, /Read unavailable/);
  failReads = null;
  await sync.pull();
  assert.equal(store.costs.get('c1').amount, 5);
  assert.equal(sync.status().collectionPullAt.costs, 5000);
});

test('pagination beyond 2000 rows restores everything before reconciliation', async () => {
  reset();
  cloudData.plots = Array.from({ length: 2105 }, (_, index) => ({ _id: 'p' + String(index).padStart(4, '0'), area: index, updatedAt: 20 }));
  await sync.pull();
  assert.equal(store.db().plots.length, 2105);
  assert.equal(store.plots.get('p2104').area, 2104);
  assert.ok(calls.some(call => call.name === 'plots' && call.where._id && call.where._id.value === 'p2099'));
});

test('page read failure and truncation never advance watermark or delete local data', async () => {
  reset({ plots: [{ id: 'ghost' }] });
  cloudData.plots = Array.from({ length: 110 }, (_, index) => ({ _id: 'p' + index, updatedAt: 100 }));
  failReads = (name, type, offset) => name === 'plots' && type === 'get' && offset > 0;
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
  assert.equal(sync.status().collectionPullAt.plots, undefined);
  failReads = null;
  pageSize = 10;
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
  assert.equal(sync.status().collectionPullAt.plots, undefined);
  pageSize = 100;
  await sync.pull();
  assert.equal(store.db().plots.length, 110);
});

test('repeated pagination page is an error rather than loop or partial snapshot', async () => {
  reset({ plots: [{ id: 'ghost' }] });
  cloudData.plots = Array.from({ length: 110 }, (_, index) => ({ _id: 'p' + index, updatedAt: 100 }));
  repeatPages = true;
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
  assert.match(sync.status().pullError, /repeated page/);
});

test('remove permission failures stay pending even when remote document is absent', async () => {
  reset({ plots: [{ id: 'p1', name: 'existing', updatedAt: 1 }] });
  store.plots.remove('p1');
  failRemoves = true;
  const result = await sync.flush();
  assert.equal(result.pending, 1);
  assert.equal(result.syncedAt, 0);
  failRemoves = false;
  await sync.flush();
  assert.equal(sync.status().pending, 0);
});

test('notfound delete is idempotent but ordinary read failures cannot count as notfound', async () => {
  reset({ plots: [{ id: 'p1', updatedAt: 1 }] });
  store.plots.remove('p1');
  failReads = (name, type) => name === 'plots' && type === 'get';
  await sync.flush();
  assert.equal(sync.status().pending, 1);
  failReads = null;
  await sync.flush();
  assert.equal(sync.status().pending, 0);
});

test('soft-deleted records restore on fresh device until 30 days, never hard remove', async () => {
  reset();
  cloudData.costs = [{ _id: 'c1', amount: 20, date: '2026-10-01', deletedAt: Date.now() - 2 * 86400000, updatedAt: 10 }];
  cloudData.logs = [{ _id: 'old-log', deletedAt: Date.now() - 31 * 86400000, updatedAt: 10 }];
  await sync.pull();
  assert.equal(store.trash.count(), 1);
  assert.equal(store.costs.get('c1').amount, 20);
  assert.equal(store.logs.get('old-log'), undefined);
  store.trash.restore('costs', 'c1');
  await sync.flush();
  assert.equal(cloudData.costs[0].deletedAt, undefined);
});

test('expired pending trash is protected; acknowledged expired trash purges after reload', async () => {
  reset();
  store.logs.save({ id: 'l1', text: 'offline', date: '2026-10-01' });
  store.logs.remove('l1');
  const dump = clone(store.db());
  dump.logs[0].deletedAt = Date.now() - 31 * 86400000;
  store.replaceAll(dump);
  assert.equal(store.trash.count(), 1);
  clearPending();
  reload();
  assert.equal(store.trash.count(), 0);
});

test('pending record survives newer remote pull; conflict saves both versions and blocks push', async () => {
  reset();
  cloudData.costs = [{ _id: 'c1', note: 'original', amount: 5, updatedAt: 1 }];
  await sync.pull();
  store.costs.save({ id: 'c1', note: 'offline-local', amount: 5 });
  cloudData.costs[0].note = 'other-device';
  cloudData.costs[0].updatedAt = Date.now() + 100000;
  await sync.pull();
  assert.equal(store.costs.get('c1').note, 'offline-local');
  const result = await sync.flush();
  assert.equal(result.conflicts, 1);
  assert.equal(cloudData.costs[0].note, 'other-device');
  assert.equal(sync.conflicts()[0].local.note, 'offline-local');
  assert.equal(sync.conflicts()[0].remote.note, 'other-device');
  sync.resolveConflict(sync.conflicts()[0].key, 'remote');
  assert.equal(store.costs.get('c1').note, 'other-device');
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().conflicts, 0);
  assert.equal(sync.conflicts().length, 1);
});

test('tags pending fields preserve local but merge unrelated cloud fields without blind LWW', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  cloudData.tags[0].stock = [{ id: 'stock-user', onHand: 123 }];
  cloudData.tags[0].updatedAt = Date.now() + 1000;
  await sync.pull();
  assert.equal(store.db().tags.budget.season, 650);
  assert.equal(store.db().tags.stock[0].onHand, 123);
  await sync.flush();
  assert.equal(cloudData.tags[0].stock[0].onHand, 123);
  assert.equal(cloudData.tags[0].budget.season, 650);
});

test('choosing remote tags removes locally edited fields deleted in cloud without requeue', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  delete cloudData.tags[0].budget;
  cloudData.tags[0].updatedAt = Date.now() + 1000;
  await sync.pull();
  const item = sync.conflicts().find(record => !record.resolvedAt);
  assert.equal(item.local.budget.season, 650);
  assert.equal(item.remote.budget, undefined);
  sync.resolveConflict(item.key, 'remote');
  assert.equal(store.db().tags.budget, undefined);
  assert.equal(sync.status().pending, 0);
  await sync.flush();
  assert.equal(cloudData.tags[0].budget, undefined);
  reload();
  assert.equal(store.db().tags.budget, undefined);
});

test('conditional update rejects race without overwriting concurrent remote change', async () => {
  reset();
  cloudData.logs = [{ _id: 'l1', text: 'base', updatedAt: 1 }];
  await sync.pull();
  store.logs.save({ id: 'l1', text: 'local' });
  beforeUpdate = async name => {
    if (name === 'logs') { cloudData.logs[0].text = 'racing-device'; cloudData.logs[0].updatedAt = Date.now() + 1000; beforeUpdate = null; }
  };
  await sync.flush();
  assert.equal(cloudData.logs[0].text, 'racing-device');
  assert.equal(sync.status().conflicts, 1);
});

test('save and queue are persisted atomically; failed storage throws and rolls cache back', () => {
  reset();
  failStorage = store.KEY;
  assert.throws(() => store.plots.save({ id: 'p1', name: 'unsaved' }), /Storage full/);
  assert.equal(store.plots.get('p1'), undefined);
  assert.equal(store.outbox().length, 0);
  assert.equal(mem[store.KEY].accounts[mem.guyuji_openid].plots.length, 0);
  assert.equal(mem.guyuji_storage_err, 1);
  failStorage = '';
  store.plots.save({ id: 'p2', name: 'saved' });
  assert.equal(mem[store.KEY].accounts[mem.guyuji_openid].plots[0].id, 'p2');
  assert.equal(mem[store.KEY].accounts[mem.guyuji_openid]._outbox[0].id, 'p2');
  assert.equal(sync.status().storageError, false);
  assert.equal(mem.guyuji_storage_err, 0);
});

test('acknowledgment storage failure leaves payload queued for idempotent retry', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'saved' });
  afterWrite = async () => { failStorage = store.KEY; };
  await assert.rejects(sync.flush(), /Storage full/);
  assert.equal(store.outbox().length, 1);
  assert.equal(sync.status().syncedAt, 0);
  failStorage = '';
  afterWrite = null;
  await sync.flush();
  assert.equal(store.outbox().length, 0);
  assert.equal(cloudData.plots.length, 1);
});

test('edit during upload is not dequeued and next retry uses acknowledged base', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'first' });
  afterWrite = async () => {
    afterWrite = null;
    store.plots.save({ id: 'p1', name: 'second' });
  };
  await sync.flush();
  assert.equal(store.outbox().length, 1);
  assert.equal(cloudData.plots[0].name, 'first');
  await sync.flush();
  assert.equal(cloudData.plots[0].name, 'second');
  assert.equal(store.outbox().length, 0);
});

test('flush uploads attachments once and reports failed attachment even after record push', async () => {
  reset();
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] });
  failUploads = true;
  const failed = await sync.flush();
  assert.equal(uploads, 1);
  assert.equal(failed.attachments, 1);
  assert.equal(failed.attachmentFailed, 1);
  assert.equal(failed.syncedAt, 0);
  assert.equal(failed.dirty, true);
  failUploads = false;
  const succeeded = await sync.flush();
  assert.equal(uploads, 2);
  assert.equal(succeeded.attachments, 0);
  assert.match(cloudData.costs[0].attachments[0].fileID, /^cloud:\/\//);
  assert.ok(succeeded.syncedAt > 0);
});

test('attachment flush accepts promises and callback mocks without duplicate upload', async () => {
  reset();
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] });
  const original = wx.cloud.uploadFile;
  wx.cloud.uploadFile = options => { uploads++; options.success({ fileID: 'cloud://callback' }); return {}; };
  try {
    await Promise.all([attach.flush('c1'), attach.flush('c1')]);
    assert.equal(uploads, 1);
    assert.equal(store.costs.get('c1').attachments[0].fileID, 'cloud://callback');
  } finally { wx.cloud.uploadFile = original; }
});

test('attachment fileID storage failure rejects without reporting saved success', async () => {
  reset();
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] });
  failStorage = store.KEY;
  await assert.rejects(attach.flush('c1'), /Storage full/);
  assert.equal(store.costs.get('c1').attachments[0].fileID, undefined);
  assert.equal(attach.pendingCount(store.costs.get('c1')), 1);
  assert.equal(mem[store.KEY].accounts[mem.guyuji_openid].costs[0].attachments[0].fileID, undefined);
  failStorage = '';
  assert.equal(await attach.flush('c1'), 1);
});

test('attachment callback from previous account cannot attach its fileID to current account', async () => {
  reset();
  mem.guyuji_openid = 'accountA'; authenticate('accountA');
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] });
  const original = wx.cloud.uploadFile;
  let complete;
  wx.cloud.uploadFile = () => new Promise(resolve => { complete = resolve; });
  try {
    const pending = attach.flush('c1');
    mem.guyuji_openid = 'accountB'; authenticate('accountB');
    store.replaceAll({ _owner: mem.guyuji_openid, costs: [{ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] }] });
    complete({ fileID: 'cloud://previous-account/receipt' });
    await assert.rejects(pending, /account_changed/);
    assert.equal(store.costs.get('c1').attachments[0].fileID, undefined);
    assert.equal(store.outbox().length, 0);
  } finally { wx.cloud.uploadFile = original; }
});

test('old attachment upload failure cannot mark another account attachment failed', async () => {
  reset();
  mem.guyuji_openid = 'accountA'; authenticate('accountA');
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] });
  const original = wx.cloud.uploadFile;
  let fail;
  wx.cloud.uploadFile = () => new Promise((resolve, reject) => { fail = reject; });
  try {
    const pending = attach.flush('c1');
    mem.guyuji_openid = 'accountB'; authenticate('accountB');
    store.replaceAll({ _owner: mem.guyuji_openid, costs: [{ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] }] });
    fail(new Error('old account upload failed'));
    await assert.rejects(pending, /account_changed/);
    assert.equal(store.costs.get('c1').attachments[0].uploadFailed, undefined);
  } finally { wx.cloud.uploadFile = original; }
});

test('attachment upload deduplication is scoped per account even with the same cost ID', async () => {
  reset();
  mem.guyuji_openid = 'accountA'; authenticate('accountA');
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] });
  const original = wx.cloud.uploadFile;
  const complete = [];
  wx.cloud.uploadFile = () => new Promise(resolve => { complete.push(resolve); });
  let first;
  let second;
  try {
    first = attach.flush('c1');
    mem.guyuji_openid = 'accountB'; authenticate('accountB');
    store.replaceAll({ _owner: mem.guyuji_openid, costs: [{ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] }] });
    second = attach.flush('c1');
    assert.notEqual(first, second);
    assert.equal(complete.length, 2);
    complete[0]({ fileID: 'cloud://accountA/receipt' });
    complete[1]({ fileID: 'cloud://accountB/receipt' });
    await assert.rejects(first, /account_changed/);
    assert.equal(await second, 1);
    assert.equal(store.costs.get('c1').attachments[0].fileID, 'cloud://accountB/receipt');
  } finally {
    complete.forEach(resolve => resolve({ fileID: 'cloud://cleanup-test' }));
    await Promise.allSettled([first, second].filter(Boolean));
    wx.cloud.uploadFile = original;
  }
});

test('account change during upload prevents old cloud acknowledgment from mutating new outbox', async () => {
  reset();
  mem.guyuji_openid = 'accountA'; authenticate('accountA');
  store.plots.save({ id: 'p1', name: 'old owner' });
  afterWrite = async () => {
    mem.guyuji_openid = 'accountB'; authenticate('accountB');
    store.replaceAll({ _owner: mem.guyuji_openid });
    store.plots.save({ id: 'new', name: 'new owner' });
  };
  await assert.rejects(sync.flush(), /account_changed/);
  assert.equal(store.plots.get('new').name, 'new owner');
  assert.equal(store.outbox().length, 1);
  assert.equal(store.db()._sync.syncedAt, undefined);
  assert.equal(store.db()._sync.dead.length, 0);
});

test('account change during cloud read prevents old records from merging into new account', async () => {
  reset();
  mem.guyuji_openid = 'accountA'; authenticate('accountA');
  cloudData.plots = [{ _id: 'old', name: 'old cloud', updatedAt: 10 }];
  const original = wx.cloud.database;
  wx.cloud.database = () => {
    const database = original();
    return { command: database.command, collection(name) {
      const result = database.collection(name);
      if (name !== 'plots') return result;
      const count = result.count;
      result.count = async () => {
        mem.guyuji_openid = 'accountB'; authenticate('accountB');
        store.replaceAll({ _owner: mem.guyuji_openid, plots: [{ id: 'new', name: 'new local' }] });
        return count();
      };
      result.where = () => result;
      return result;
    } };
  };
  try {
    await assert.rejects(sync.pull(), /account_changed/);
    assert.equal(store.plots.get('old'), undefined);
    assert.equal(store.plots.get('new').name, 'new local');
    assert.deepEqual(store.db()._sync.pullErrors, {});
  } finally { wx.cloud.database = original; }
});

test('same-account logout and reconnect cannot acknowledge an earlier upload', async () => {
  reset();
  const auth = require('../utils/auth');
  store.plots.save({ id: 'p1', name: 'keep queued' });
  const version = store.outbox()[0].version;
  afterWrite = async () => { auth.invalidateFixture('logged_out'); authenticate('test-user'); };
  await assert.rejects(sync.flush(), /account_changed/);
  assert.equal(store.outbox()[0].version, version);
  assert.equal(store.outbox()[0].fails || 0, 0);
  assert.equal(store.db()._sync.dead.length, 0);
});

test('same-account logout and reconnect cannot merge an earlier cloud snapshot', async () => {
  reset();
  const auth = require('../utils/auth');
  cloudData.plots = [{ _id: 'old', name: 'late snapshot', updatedAt: 10 }];
  failReads = (name, type) => {
    if (name === 'plots' && type === 'count') { auth.invalidateFixture('logged_out'); authenticate('test-user'); }
    return false;
  };
  await assert.rejects(sync.pull(), /account_changed/);
  assert.equal(store.plots.get('old'), undefined);
  assert.deepEqual(store.db()._sync.pullErrors, {});
});

test('logged out sync never uploads records or attachments under implicit cloud credentials', async () => {
  reset();
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] });
  sync.logout();
  await sync.flush(); await sync.pull();
  assert.equal(await attach.flushAll(), 0);
  assert.equal(uploads, 0);
  assert.equal(cloudData.costs, undefined);
  assert.throws(() => store.costs.save({ id: 'guest' }), /noauth/);
});

test('avatar upload ending after account change never overwrites current profile or calls profile save', async () => {
  reset();
  mem.guyuji_openid = 'accountA'; authenticate('accountA');
  seedProfile({ nickName: 'old', avatarUrl: '' });
  const original = wx.cloud.uploadFile;
  let complete;
  wx.cloud.uploadFile = () => new Promise(resolve => { complete = resolve; });
  try {
    const pending = sync.updateProfile({ avatarUrl: 'wxfile://old-avatar' });
    mem.guyuji_openid = 'accountB'; authenticate('accountB');
    seedProfile({ nickName: 'new', avatarUrl: 'cloud://new-avatar' });
    complete({ fileID: 'cloud://old-avatar' });
    await assert.rejects(pending, /account_changed/);
    assert.deepEqual(sync.profile(), { nickName: 'new', avatarUrl: 'cloud://new-avatar' });
  } finally { wx.cloud.uploadFile = original; }
});

test('late login response does not log in again after explicit local logout', async () => {
  const { readFileSync } = require('node:fs'), vm = require('node:vm');
  const memory = {}; let complete;
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(require.resolve('../utils/auth'), 'utf8'), {
    module, Date, Promise, setTimeout, clearTimeout,
    wx: { getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = value; }, removeStorageSync: key => { delete memory[key]; }, cloud: { callFunction: () => new Promise(resolve => { complete = resolve; }) } }
  });
  const auth = module.exports; auth.installCloud();
  const pending = auth.login({ reconnect: true }); await new Promise(resolve => setImmediate(resolve));
  auth.logout();
  complete({ result: { ok: true, openid: 'accountA', accountStatus: 'active', sessionToken: 'a'.repeat(64), expiresAt: Date.now() + 86400000, serverTime: Date.now() } });
  await assert.rejects(pending, /account_changed/);
  assert.equal(memory.guyuji_openid, undefined);
  assert.equal(auth.state().status, 'logged_out');
});

test('different cached identity cannot authorize local data', () => {
  reset();
  mem.guyuji_openid = 'accountB';
  assert.throws(() => store.db(), /account_changed/);
});

test('reconnect observers see the cleared manual logout flag', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const memory = { guyuji_manual_logout_v1: 1 }, observed = [];
  const context = { module: { exports: {} }, Date, Promise, setTimeout, clearTimeout, wx: {
    getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = value; }, removeStorageSync: key => { delete memory[key]; },
    cloud: { callFunction: async () => ({ result: { ok: true, openid: 'one', accountStatus: 'active', sessionToken: 'a'.repeat(64), expiresAt: Date.now() + 86400000, serverTime: Date.now() } }) }
  } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve('../utils/auth'), 'utf8'), context);
  const session = context.module.exports; session.installCloud();
  session.subscribe(state => observed.push({ authenticated: state.status === 'authenticated', manual: !!memory.guyuji_manual_logout_v1 }));
  await session.login({ reconnect: true });
  assert.deepEqual(observed.at(-1), { authenticated: true, manual: false });
});

test('login restores the ledger tab after a substantive action, using switchTab not navigateTo', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const memory = {}, routes = [];
  let definition;
  // Capture a tab requested while authentication is still checking.
  const context = { module: { exports: {} }, Date, Promise, setTimeout, clearTimeout, Page(value) { definition = value; }, wx: {
    getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = value; }, removeStorageSync: key => { delete memory[key]; },
    switchTab: value => routes.push({ method: 'switchTab', url: value.url }), navigateTo: value => routes.push({ method: 'navigateTo', url: value.url }),
    cloud: { callFunction: async () => ({ result: { ok: true, openid: 'one', accountStatus: 'active', sessionToken: 'a'.repeat(64), expiresAt: Date.now() + 86400000, serverTime: Date.now() } }) }
  } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve('../utils/auth'), 'utf8'), context);
  const session = context.module.exports;
  session.installCloud(); session.installPages();
  context.Page({ data: {}, onLoad() {}, addCost() {} });
  definition.onLoad.call({ route: 'pages/ledger/ledger' }, {});
  definition.addCost.call({ route: 'pages/ledger/ledger' });
  await session.login({ reconnect: true });
  routes.length = 0;
  session.restoreRoute();
  assert.deepEqual(routes, [{ method: 'switchTab', url: '/pages/ledger/ledger' }]);
});

test('avatar response must contain fileID before local profile save', async () => {
  reset();
  seedProfile({ nickName: 'old', avatarUrl: 'cloud://existing' });
  const original = wx.cloud.uploadFile;
  wx.cloud.uploadFile = async () => ({});
  try {
    await assert.rejects(sync.updateProfile({ avatarUrl: 'wxfile://new-avatar' }), /Missing avatar fileID/);
    assert.equal(sync.profile().avatarUrl, 'cloud://existing');
  } finally { wx.cloud.uploadFile = original; }
});

test('pending subscription registration is scoped to the authenticated owner', async () => {
  reset();
  authenticate('accountA');
  const original = wx.cloud.callFunction;
  wx.cloud.callFunction = async () => ({ result: { ok: false, reason: 'storage' } });
  try {
    await assert.rejects(sync.registerSubscriptions(['weather'], 'receipt'), /storage/);
    authenticate('accountB');
    assert.equal(sync.subscriptionStatus().pending, 0);
    assert.equal(mem.guyuji_sub_pending_accountA.length, 1);
  } finally { wx.cloud.callFunction = original; }
});

test('subscription registration cannot reuse a previous session task', async () => {
  reset();
  let complete;
  serviceBridge = { dispatch: () => new Promise(resolve => { complete = resolve; }) };
  const pending = sync.registerSubscriptions(['weather'], 'old-receipt');
  try {
    authenticate('accountB');
    const current = sync.registerSubscriptions(['task'], 'new-receipt');
    assert.notEqual(current, pending);
    const rejected = assert.rejects(current, /account_changed/);
    complete({ ok: true });
    await rejected;
    await assert.rejects(pending, /account_changed/);
    assert.equal(mem.guyuji_sub_pending_accountB.length, 1);
    assert.equal(mem['guyuji_sub_pending_test-user'].length, 1);
  } finally {
    if (complete) complete({ ok: true });
    await Promise.allSettled([pending]);
    serviceBridge = null;
  }
});

test('full sync cannot reuse a previous session task or finish after session change', async () => {
  reset();
  let complete;
  mem['guyuji_sub_pending_test-user'] = [{ registrationId: 'old-receipt', kinds: ['weather'] }];
  serviceBridge = { dispatch: (owner, event) => event.action === 'registerSubscriptions'
    ? new Promise(resolve => { complete = resolve; }) : { ok: true, items: [], total: 0, nextCursor: null } };
  const pending = sync.syncAll();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof complete, 'function');
    authenticate('accountB');
    const current = sync.syncAll();
    assert.notEqual(current, pending);
    const rejected = assert.rejects(current, /account_changed/);
    complete({ ok: true });
    await rejected;
    await assert.rejects(pending, /account_changed/);
    assert.equal(store.db()._sync.syncedAt, undefined);
  } finally {
    if (complete) complete({ ok: true });
    await Promise.allSettled([pending]);
    serviceBridge = null;
  }
});

test('local ownership metadata never becomes remotely writable business fields', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'owned', _owner: 'test-user', _localReviewed: ['legacy:123'] });
  await sync.flush();
  assert.equal(cloudData.plots[0].name, 'owned');
  assert.equal(cloudData.plots[0]._owner, undefined);
  assert.equal(cloudData.plots[0]._localReviewed, undefined);
});

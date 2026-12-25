const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const path = require('path');
const { createAccountDatabase } = require('./account-test-db');

function loadCloudFunction(name, openid, db, extras = {}) {
  const filename = path.join(__dirname, '../../cloudfunctions', name, 'index.js');
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return Object.assign({
      init() {}, DYNAMIC_CURRENT_ENV: 'test', database: () => db,
      getWXContext: () => ({ OPENID: openid })
    }, extras);
    return original.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(filename)];
    return require(filename).main;
  } finally { Module._load = original; }
}

test('login rejects missing identity and retains unexpected duplicate profiles', async () => {
  const db = createAccountDatabase();
  assert.equal((await loadCloudFunction('login', '', db)({})).reason, 'noauth');
  await db.collection('users').add({ data: { _openid: 'one', nickName: 'first' } });
  await db.collection('users').add({ data: { _openid: 'one', nickName: 'second' } });
  assert.equal((await loadCloudFunction('login', 'one', db)({})).reason, 'storage');
  assert.equal(db.dump('users').length, 2);
});

test('unique owner constraint admits concurrent logins once and returns fresh subscription quota', async () => {
  const db = createAccountDatabase();
  const collection = db.collection.bind(db);
  db.collection = name => {
    const col = collection(name);
    const add = col.add.bind(col);
    col.add = async options => {
      if (db.dump(name).some(row => row._openid === options.data._openid)) throw new Error('duplicate owner');
      return add(options);
    };
    return col;
  };
  const login = loadCloudFunction('login', 'one', db);
  const results = await Promise.all(Array.from({ length: 8 }, () => login({ deviceId: 'device' })));
  assert.equal(results.filter(result => result.isNew).length, 1);
  assert.equal(db.dump('users').length, 1);
  assert.equal(db.dump('users')[0].subs.weather, 0);
  assert.equal(db.dump('config').length, 8);
  assert.equal(results.filter(result => !result.isNew).every(result => result.user.subs.weather === 0), true);
});

test('login supports closing, cancellation, tombstone and explicit reactivation', async () => {
  const db = createAccountDatabase();
  const login = loadCloudFunction('login', 'accountA', db);
  const created = await login({ deviceId: 'device' });
  const session = { sessionToken: created.sessionToken, expectedOpenid: 'accountA', deviceId: 'device' };
  assert.equal(created.isNew, true);
  assert.equal(created.status, 'active');
  const requested = await login({ ...session, action: 'requestDeletion' });
  assert.equal(requested.status, 'closing');
  assert.ok(requested.deletionScheduledAt - requested.deletionRequestedAt >= 15 * 86400000 - 1000);
  assert.equal((await login({ ...session, action: 'cancelDeletion' })).status, 'active');
  await login({ ...session, action: 'requestDeletion' });
  assert.equal((await login(session)).status, 'closing');
  await db.collection('users').doc(db.dump('users')[0]._id).update({ data: { status: 'deleted', nickName: 'old' } });
  const deleted = await login(session);
  assert.equal(deleted.status, 'deleted');
  assert.equal(deleted.user.nickName, 'old');
  const reactivated = await login({ ...session, action: 'reactivate' });
  assert.equal(reactivated.status, 'active');
  const fresh = await login({ deviceId: 'fresh-device' });
  assert.equal(fresh.user.nickName, '');
  assert.equal(fresh.user.subs.weather, 0);
});

test('profile update reuses the touched session instead of rewriting it in the same transaction', async () => {
  const db = createAccountDatabase();
  const login = loadCloudFunction('login', 'one', db);
  const created = await login({ deviceId: 'device' });
  const updated = await login({ action: 'profile.update', profileVersion: created.version, nickname: '新昵称', expectedOpenid: 'one', sessionToken: created.sessionToken });
  assert.equal(updated.ok, true);
  assert.equal(updated.expiresAt, created.expiresAt);
  assert.equal(updated.profileVersion, created.version + 1);
  const session = db.dump('config').find(row => row.deviceId === 'device');
  assert.equal(session.expiresAt, created.expiresAt);
  assert.equal(session.fence, 1);
});

test('release client logs in against actual cloud handlers and keeps all business access session-authenticated', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const db = createAccountDatabase(), owner = 'release-owner';
  await db.collection('users').add({ data: { _openid: owner, status: 'active', nickName: 'saved farmer', version: 1 } });
  const login = loadCloudFunction('login', owner, db);
  const service = require('../../cloudfunctions/userRecords/service').createService(db);
  assert.equal((await login({})).reason, 'badargs');
  const memory = {}, calls = [], modules = new Map();
  const wx = {
    getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    removeStorageSync: key => { delete memory[key]; },
    cloud: {
      init() {}, database() { throw new Error('release client must not access ADMINONLY collections directly'); },
      async callFunction(request) {
        calls.push(request);
        try { return { result: request.name === 'login' ? await login(request.data) : await service.dispatch(owner, request.data) }; }
        catch (error) { return { result: { ok: false, reason: error.code || 'storage' } }; }
      }
    }
  };
  function load(filename) {
    filename = require.resolve(filename);
    if (modules.has(filename)) return modules.get(filename).exports;
    const module = { exports: {} }; modules.set(filename, module);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, wx, Date, Promise, JSON, setTimeout, clearTimeout, getApp: () => null,
      require: name => load(path.resolve(path.dirname(filename), name))
    }, { filename });
    return module.exports;
  }
  const sync = load(path.join(__dirname, '../utils/sync.js'));
  const auth = load(path.join(__dirname, '../utils/auth.js'));
  const store = load(path.join(__dirname, '../utils/store.js'));
  sync.init('test');
  assert.equal(await sync.login({ reconnect: true }), owner);
  assert.equal(auth.isAuthenticated(), true);
  assert.equal(sync.profile().nickName, 'saved farmer');
  assert.match(calls[0].data.deviceId, /^d_/);
  await sync.updateProfile({ nickName: 'updated farmer' });
  assert.equal(sync.profile().nickName, 'updated farmer');
  store.costs.save({ id: 'release-cost', note: 'release fixture', amount: 1 });
  await sync.flush();
  assert.equal(sync.status().pending, 0);
  assert.equal(db.dump('costs')[0]._openid, owner);
  assert.equal(db.dump('costs')[0].note, 'release fixture');
  await sync.pull();
  assert.equal(sync.status().pullError, '');
  assert.equal(calls.filter(call => call.name === 'userRecords').every(call => call.data.expectedOpenid === owner && /^[a-f0-9]{64}$/.test(call.data.sessionToken)), true);
  sync.logout();
  const afterLogout = calls.length;
  await sync.pull();
  assert.equal(calls.slice(afterLogout).some(call => call.name === 'userRecords'), false);
  assert.equal(await sync.login({ reconnect: true }), owner);
  assert.equal(store.costs.get('release-cost').note, 'release fixture');
  assert.equal(sync.profile().nickName, 'updated farmer');
});

test('cleanup removes only the deleted account, attachments and rate limits', async () => {
  const db = createAccountDatabase();
  const deletedFiles = [];
  const cleanup = loadCloudFunction('accountCleanup', '', db, { deleteFile: async ({ fileList }) => { deletedFiles.push(...fileList); return {}; } });
  await db.collection('users').add({ data: { _openid: 'target', status: 'closing', deletionScheduledAt: 1, avatarUrl: 'cloud://avatar' } });
  await db.collection('users').add({ data: { _openid: 'other', status: 'active' } });
  const owned = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags', 'advisorThreads', 'advisorMessages', 'advisorRequests', 'advisorActions', 'userEvents', 'plotBoundaries', 'feedback'];
  for (const name of owned) {
    await db.collection(name).add({ data: { _openid: 'target', attachments: [{ fileID: 'cloud://attachment' }], images: name === 'feedback' ? ['cloud://feedback-shot'] : [] } });
    await db.collection(name).add({ data: { _openid: 'other' } });
  }
  await db.collection('config').doc('advisor_ai_target').set({ data: { apiKey: 'secret' } });
  await db.collection('config').doc('advisor_ai').set({ data: { apiKey: 'global' } });
  await db.collection('config').doc('rl_agent_target_2026-10-30').set({ data: { n: 3 } });
  await db.collection('advisorProgress').doc('target').set({ data: { reqId: 'old' } });
  const result = await cleanup({ Type: 'Timer', TriggerName: 'accountCleanupDaily', Time: new Date().toISOString() });
  assert.equal(result.ok, true);
  for (const name of owned) assert.deepEqual(db.dump(name).map(item => item._openid), ['other']);
  assert.equal(db.dump('config').some(item => item._id === 'advisor_ai_target'), false);
  assert.equal(db.dump('config').some(item => item._id === 'rl_agent_target_2026-10-30'), false);
  assert.equal(db.dump('config').find(item => item._id === 'advisor_ai').apiKey, 'global');
  assert.deepEqual(deletedFiles.sort(), ['cloud://attachment', 'cloud://avatar', 'cloud://feedback-shot']);
  assert.equal(db.dump('advisorProgress').length, 0);
  const users = db.dump('users');
  assert.equal(users.find(item => item._openid === 'target').status, 'deleted');
  assert.equal(users.find(item => item._openid === 'other').status, 'active');
});

test('cleanup failure leaves closing for retry instead of claiming deletion', async () => {
  const db = createAccountDatabase();
  let fail = true;
  const cleanup = loadCloudFunction('accountCleanup', '', db, { deleteFile: async () => { if (fail) throw new Error('storage failed'); return {}; } });
  await db.collection('users').add({ data: { _openid: 'target', status: 'closing', deletionScheduledAt: 1, avatarUrl: 'cloud://avatar' } });
  const first = await cleanup({ Type: 'Timer', TriggerName: 'accountCleanupDaily', Time: new Date().toISOString() });
  assert.equal(first.ok, false);
  assert.equal(db.dump('users')[0].status, 'closing');
  fail = false;
  const second = await cleanup({ Type: 'Timer', TriggerName: 'accountCleanupDaily', Time: new Date().toISOString() });
  assert.equal(second.ok, true);
  assert.equal(db.dump('users')[0].status, 'deleted');
});

test('reactivation followed by a second deletion removes the new epoch files', async () => {
  const db = createAccountDatabase(), files = [];
  const login = loadCloudFunction('login', 'target', db);
  const cleanup = loadCloudFunction('accountCleanup', '', db, { deleteFile: async ({ fileList }) => { files.push(...fileList); return {}; } });
  const timer = { Type: 'Timer', TriggerName: 'accountCleanupDaily', Time: new Date().toISOString() };
  const created = await login({ deviceId: 'device' });
  const userId = db.dump('users')[0]._id;
  let session = { expectedOpenid: 'target', sessionToken: created.sessionToken };
  await login({ ...session, action: 'requestDeletion' });
  await db.collection('users').doc(userId).update({ data: { deletionScheduledAt: 1, avatarUrl: 'cloud://first' } });
  assert.equal((await cleanup(timer)).ok, true);
  const deleted = await login({ deviceId: 'device' });
  session = { expectedOpenid: 'target', sessionToken: deleted.sessionToken };
  assert.equal((await login({ ...session, action: 'reactivate' })).accountEpoch, 2);
  await db.collection('users').doc(userId).update({ data: { avatarUrl: 'cloud://second-avatar' } });
  await db.collection('costs').doc('new-cost').set({ data: { _openid: 'target', attachments: [{ fileID: 'cloud://second-cost' }] } });
  await db.collection('config').doc('new-file').set({ data: { _openid: 'target', fileID: 'cloud://second-ticket' } });
  assert.equal((await login({ ...session, action: 'requestDeletion' })).status, 'closing');
  await db.collection('users').doc(userId).update({ data: { deletionScheduledAt: 1 } });
  assert.equal((await cleanup(timer)).ok, true);
  assert.deepEqual(files.sort(), ['cloud://first', 'cloud://second-avatar', 'cloud://second-cost', 'cloud://second-ticket']);
  assert.equal(db.dump('users')[0].status, 'deleted');
});

test('pages without lifecycle hooks cannot bypass login by opening directly', () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const memory = {}, routes = []; let definition;
  const wx = {
    getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = value; },
    switchTab: options => routes.push(options.url), showToast() {}
  };
  const context = { module: { exports: {} }, wx, Date, Promise, setTimeout, clearTimeout, Page: value => { definition = value; }, require: name => name.includes('startup-trace') ? { pageLifecycle() {} } : {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../utils/auth.js'), 'utf8'), context);
  context.module.exports.installPages();
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../pages/profile-setup/profile-setup.js'), 'utf8'), context);
  const page = Object.assign({}, definition, { route: 'pages/profile-setup/profile-setup' });
  assert.equal(typeof page.onLoad, 'function');
  assert.equal(typeof page.onShow, 'function');
  page.onLoad({}); page.onShow();
  assert.deepEqual(routes, ['/pages/mine/mine', '/pages/mine/mine']);
});

test('native confirmation callbacks cannot apply old intents after account or generation changes', () => {
  const fs = require('node:fs'), vm = require('node:vm');
  for (const nextOwner of ['B', 'A']) {
    const memory = {}, modals = []; let definition, deleted = 0, auth;
    const wx = { getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = value; }, removeStorageSync: key => { delete memory[key]; }, showModal: options => { modals.push(options); }, showToast() {} };
    const context = { module: { exports: {} }, wx, Date, Promise, setTimeout, clearTimeout, Page: value => { definition = value; }, require: name => name.includes('auth') ? auth : name.includes('store') ? { db: () => ({ costs: [{ id: 'fixture', deletedAt: 1 }], seasons: [], logs: [], tasks: [] }), executeBusiness: () => { deleted++; return { ok: true }; }, trash: { empty: () => { deleted++; }, all: () => [{ col: 'costs', id: 'fixture', dateText: '2026-11-05' }] } } : { toast() {}, cnDate: value => value, recordQuery: value => value, confirmIrreversible: options => { const session = auth.requireSession(); wx.showModal({ ...options, success: first => { if (!first.confirm) return; try { auth.check(session); } catch (error) { return; } wx.showModal({ ...options, success: second => { if (second.confirm) { try { auth.check(session); } catch (error) { return; } options.success(second); } } }); } }); } } };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../utils/auth.js'), 'utf8') + '\nmodule.exports.acceptFixture = accept; module.exports.invalidateFixture = invalidate;', context);
    auth = context.module.exports;
    function login(owner) { auth.acceptFixture({ ok: true, openid: owner, accountStatus: 'active', sessionToken: 'a'.repeat(64), expiresAt: Date.now() + 86400000, serverTime: Date.now() }, auth.state().generation); }
    login('A'); auth.installPages();
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../subpackages/finance/trash/trash.js'), 'utf8'), context);
    const page = Object.assign({}, definition, { route: 'subpackages/finance/trash/trash', data: { count: 1 }, setData() {} });
    page.empty();
    auth.invalidateFixture('checking'); login(nextOwner);
    modals[0].success({ confirm: true });
    assert.equal(deleted, 0, nextOwner);
    page._authSnapshot = null;
    page.empty(); modals[1].success({ confirm: true });
    assert.equal(deleted, 0);
    modals[2].success({ confirm: true });
    assert.equal(deleted, 1);
  }
});

test('private file reads authorize verified owner tickets or legacy owner references only', async () => {
  const db = createAccountDatabase(), auth = require('../../cloudfunctions/userRecords/auth');
  const login = loadCloudFunction('login', 'one', db);
  const loggedIn = await login({ deviceId: 'device' });
  const credentials = { expectedOpenid: 'one', sessionToken: loggedIn.sessionToken };
  const avatar = 'cloud://test/avatars/legacy.jpg', attachment = 'cloud://test/attachments/legacy.jpg';
  const verified = 'cloud://test/private/one/attachments/verified.jpg', foreign = 'cloud://test/private/two/attachments/foreign.jpg';
  const pending = 'cloud://test/private/one/attachments/pending.jpg', missing = 'cloud://test/private/one/attachments/missing.jpg';
  await db.collection('users').doc(db.dump('users')[0]._id).update({ data: { avatarUrl: avatar } });
  await db.collection('costs').doc('own').set({ data: { _openid: 'one', attachments: [attachment, foreign, pending, missing].map(fileID => ({ fileID })) } });
  await db.collection('costs').doc('other').set({ data: { _openid: 'two', attachments: [{ fileID: 'cloud://test/attachments/foreign.jpg' }] } });
  for (const [fileID, owner, committed] of [[verified, 'one', true], [foreign, 'two', true], [pending, 'one', false]]) await db.collection('config').doc('file_' + auth.digest(fileID)).set({ data: { fileID, _openid: owner, verified: committed, expiresAt: 1 } });
  let signed = [];
  const service = require('../../cloudfunctions/userRecords/service').createService(db, undefined, {
    getTempFileURL: async ({ fileList }) => { signed.push(fileList); return { fileList: fileList.map(({ fileID }) => ({ fileID, tempFileURL: 'https://storage.test/' + encodeURIComponent(fileID) })) }; }
  });
  const read = fileIDs => service.dispatch('one', { ...credentials, action: 'getFileURLs', fileIDs });
  assert.equal((await read([avatar, attachment, verified, verified])).fileList.length, 3);
  assert.equal(signed.length, 1);
  assert.equal(signed[0].every(file => file.maxAge === 300), true);
  for (const fileID of [foreign, pending, missing, 'cloud://test/attachments/foreign.jpg', 'cloud://unknown/file']) await assert.rejects(read([fileID]), { code: 'forbidden' });
  for (const fileIDs of [[], Array(21).fill(avatar), ['https://storage.test/file'], [null]]) await assert.rejects(read(fileIDs), { code: 'badargs' });
  await assert.rejects(service.dispatch('one', { action: 'getFileURLs', fileIDs: [verified] }), { code: 'noauth' });
  await assert.rejects(service.dispatch('two', { ...credentials, action: 'getFileURLs', fileIDs: [verified] }), { code: 'account_changed' });
  assert.equal(signed.length, 1, 'rejected requests never reach privileged storage');
  const userId = db.dump('users')[0]._id;
  await db.collection('users').doc(userId).update({ data: { status: 'closing' } });
  await assert.rejects(read([verified]), { code: 'account_closing' });
  await db.collection('users').doc(userId).update({ data: { status: 'deleted' } });
  await assert.rejects(read([verified]), { code: 'account_deleted' });
});

test('file signing reports unavailable files and rechecks session before returning links', async () => {
  const db = createAccountDatabase();
  const loggedIn = await loadCloudFunction('login', 'one', db)({ deviceId: 'device' });
  const fileID = 'cloud://test/avatars/legacy.jpg';
  const userId = db.dump('users')[0]._id;
  await db.collection('users').doc(userId).update({ data: { avatarUrl: fileID } });
  let freeze = false;
  const service = require('../../cloudfunctions/userRecords/service').createService(db, undefined, {
    getTempFileURL: async () => {
      if (freeze) await db.collection('users').doc(userId).update({ data: { status: 'closing' } });
      return { fileList: [{ fileID, tempFileURL: '', code: 'FILE_NOT_FOUND' }] };
    }
  });
  const event = { action: 'getFileURLs', fileIDs: [fileID], expectedOpenid: 'one', sessionToken: loggedIn.sessionToken };
  assert.deepEqual((await service.dispatch('one', event)).fileList, [{ fileID, tempFileURL: '', error: 'storage' }]);
  freeze = true;
  await assert.rejects(service.dispatch('one', event), { code: 'account_closing' });
});

test('avatar and attachment views surface signed-link failures and ignore old-account results', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  let owner = 'one', complete, failed = false;
  const auth = { requireSession: () => ({ openid: owner }), check: snapshot => { if (snapshot.openid !== owner) throw new Error('account_changed'); }, error: reason => new Error(reason) };
  const sync = { fileURLs: () => failed ? Promise.reject(new Error('offline')) : new Promise(resolve => { complete = resolve; }) };
  function page(name) {
    let definition;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages', name, name + '.js'), 'utf8'), {
      Page: value => { definition = value; }, require: name => name.includes('/auth') ? auth : name.includes('/sync') ? sync : {}, Date, setTimeout, wx: {}
    });
    return Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)), setData(patch) { Object.assign(this.data, patch); } });
  }
  const fileID = 'cloud://test/private/one/image.jpg';
  const mine = page('mine'); mine._avatarGeneration = 1;
  let pending = mine.loadAvatar(fileID, 1);
  owner = 'two'; complete({ [fileID]: 'https://storage.test/one' }); await pending;
  assert.equal(mine.data.avatarSrc, '');
  owner = 'one';
  pending = mine.loadAvatar(fileID, 1); complete({ [fileID]: 'https://storage.test/one' }); await pending;
  assert.equal(mine.data.avatarSrc, 'https://storage.test/one');
  failed = true; await mine.loadAvatar(fileID, 1);
  assert.match(mine.data.avatarState, /失败/);
  const detail = page('cost-edit'); detail._fileGeneration = 1;
  const atts = [{ fileID, src: '', name: 'receipt', loading: true }];
  await detail.loadAttachments(atts, 1);
  assert.equal(detail.data.fileReadError, true);
  assert.equal(detail.data.atts[0].error, true);
  failed = false;
  pending = detail.loadAttachments(atts, 1);
  detail._fileGeneration = 2; complete({ [fileID]: 'https://storage.test/stale' }); await pending;
  assert.equal(detail.data.atts[0].src, '');
  pending = detail.loadAttachments(atts, 2);
  owner = 'two'; complete({ [fileID]: 'https://storage.test/one' }); await pending;
  assert.equal(detail.data.atts[0].src, '');
});

test('sessions reject forged owner, missing, expired, revoked and previous account epochs', async () => {
  const db = createAccountDatabase();
  const auth = require('../../cloudfunctions/login/auth');
  const login = loadCloudFunction('login', 'one', db);
  const first = await login({ deviceId: 'first' });
  const second = await login({ deviceId: 'second' });
  const session = { expectedOpenid: 'one', sessionToken: first.sessionToken };
  await assert.rejects(auth.verify(db, 'one', {}), { code: 'noauth' });
  await assert.rejects(auth.verify(db, 'other', session), { code: 'account_changed' });
  assert.equal((await login({ ...session, action: 'revoke' })).ok, true);
  await assert.rejects(auth.verify(db, 'one', session), { code: 'session_revoked' });
  const fresh = { expectedOpenid: 'one', sessionToken: second.sessionToken };
  assert.equal((await auth.verify(db, 'one', fresh)).user.status, 'active');
  const userId = db.dump('users')[0]._id;
  await db.collection('users').doc(userId).update({ data: { status: 'closing' } });
  await assert.rejects(auth.verify(db, 'one', fresh), { code: 'account_closing' });
  assert.equal((await auth.verify(db, 'one', fresh, true)).user.status, 'closing');
  await db.collection('users').doc(userId).update({ data: { status: 'active', accountEpoch: 2 } });
  await assert.rejects(auth.verify(db, 'one', fresh, true), { code: 'session_revoked' });
  await db.collection('users').doc(userId).update({ data: { accountEpoch: 1 } });
  await db.collection('config').doc('session_' + auth.digest(second.sessionToken)).update({ data: { expiresAt: Date.now() - 1 } });
  await assert.rejects(auth.verify(db, 'one', fresh), { code: 'session_expired' });
});

test('all independently deployed session verifiers match the canonical verifier', () => {
  const fs = require('node:fs');
  const canonical = fs.readFileSync(path.join(__dirname, '../../cloudfunctions/login/auth.js'), 'utf8');
  for (const name of ['userRecords', 'advisorAgent', 'advisorChat', 'weatherBackfill', 'weatherForecast', 'weatherDaily', 'accountCleanup', 'plotRecognition']) {
    assert.equal(fs.readFileSync(path.join(__dirname, '../../cloudfunctions', name, 'auth.js'), 'utf8'), canonical, name);
  }
});

test('business writes and subscriptions require a valid session and are owner-scoped and idempotent', async () => {
  const { createDatabase } = require('./ai-records-db');
  const db = createDatabase(), auth = require('../../cloudfunctions/login/auth');
  await db.collection('users').doc('one').set({ data: { _openid: 'one', status: 'active', version: 1, subs: {} } });
  const result = await db.runTransaction(txn => auth.issue(txn, { _id: 'one', _openid: 'one', status: 'active' }, 'device'));
  const session = { expectedOpenid: 'one', sessionToken: result.sessionToken };
  const service = require('../../cloudfunctions/userRecords/service').createService(db);
  const event = { action: 'writeBusiness', collection: 'plots', id: 'p1', previous: null, next: { id: 'p1', name: 'mine' } };
  await assert.rejects(service.dispatch('one', event), { code: 'noauth' });
  await service.dispatch('one', { ...session, ...event });
  await assert.rejects(service.dispatch('one', { ...session, ...event, next: { id: 'p1', name: 'stale' } }), { code: 'SYNC_RACE' });
  await db.collection('plots').doc('foreign').set({ data: { _openid: 'other', id: 'foreign' } });
  assert.equal((await service.dispatch('one', { ...session, action: 'listBusiness', collection: 'plots' })).items.length, 1);
  await assert.rejects(service.dispatch('one', { ...session, action: 'readBusiness', collection: 'plots', id: 'foreign' }), { code: 'forbidden' });
  const registration = { ...session, action: 'registerSubscriptions', registrationId: 'r1', kinds: ['weather', 'task'] };
  const receipts = await Promise.all(Array.from({ length: 5 }, () => service.dispatch('one', registration)));
  assert.equal(receipts.every(value => value.user.subs.weather === 1 && value.user.subs.task === 1), true);
  await assert.rejects(service.dispatch('one', { ...registration, kinds: ['alert'] }), { code: 'id_conflict' });
  await db.collection('users').doc('one').update({ data: { status: 'closing' } });
  await assert.rejects(service.dispatch('one', { ...session, ...event }), { code: 'account_closing' });
  assert.equal(db.dump('plots').find(value => value._id === 'p1').name, 'mine');
});

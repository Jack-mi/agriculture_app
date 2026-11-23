const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(updateProfile, profile = {}) {
  let definition;
  const state = { loading: false, back: 0, messages: [], owner: 'one', restored: 0 };
  const auth = {
    requireSession: () => ({ openid: state.owner }),
    check(snapshot) { if (snapshot.openid !== state.owner) throw Object.assign(new Error('account_changed'), { code: 'account_changed' }); },
    restoreRoute() { state.restored++; }
  };
  const sync = { updateProfile, profile: () => profile, fileURLs: async fileIDs => ({ [fileIDs[0]]: 'https://storage.test/avatar' }) };
  const wx = {
    showLoading() { state.loading = true; },
    hideLoading() { state.loading = false; },
    showToast(message) { state.messages.push(message.title); },
    navigateBack(options) { state.back++; if (options.success) options.success(); },
    switchTab(options) { state.back++; if (options.success) options.success(); }
  };
  const filename = path.join(__dirname, '../pages/profile-setup/profile-setup.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Page(value) { definition = value; }, require(name) { return name.includes('/auth') ? auth : sync; }, wx }, { filename });
  const page = Object.assign({}, definition, { data: { ...definition.data, nickName: '农户' }, setData(value) { Object.assign(this.data, value); } });
  return { page, state, sync };
}

test('资料保存失败解除loading并保留输入，不返回上一页或提示成功', async () => {
  const { page, state } = setup(async () => { throw new Error('offline'); });
  await page.done();
  assert.equal(state.loading, false);
  assert.equal(page.data.saving, false);
  assert.equal(page.data.nickName, '农户');
  assert.equal(state.back, 0);
  assert.deepEqual(state.messages, ['保存未完成，请重试']);
});

test('连续点击保存及保存中跳过不能产生重复提交', async () => {
  let complete;
  let calls = 0;
  const { page, state } = setup(() => { calls++; return new Promise(resolve => { complete = resolve; }); });
  const first = page.done();
  await page.done();
  page.skip();
  assert.equal(calls, 1);
  assert.equal(state.back, 0);
  complete({ nickName: '农户' });
  await first;
  assert.equal(state.loading, false);
  assert.equal(state.back, 1);
});

test('没有资料输入时不调用保存，可正常返回', async () => {
  let calls = 0;
  const { page, state } = setup(async () => { calls++; });
  page.data.nickName = '';
  await page.done();
  assert.equal(calls, 0);
  assert.equal(state.back, 1);
});

test('profile setup restores saved nickname and resolves private avatar without changing fileID', async () => {
  const { page } = setup(async () => {}, { nickName: 'saved', avatarUrl: 'cloud://one/avatar' });
  await page.onLoad();
  assert.equal(page.data.nickName, 'saved');
  assert.equal(page.data.avatarUrl, 'cloud://one/avatar');
  assert.equal(page.data.avatarSrc, 'https://storage.test/avatar');
});

test('failed avatar preview preserves saved profile and a late preview never replaces a new choice', async () => {
  const { page, sync } = setup(async () => {}, { nickName: 'saved', avatarUrl: 'cloud://one/avatar' });
  sync.fileURLs = async () => { throw new Error('offline'); };
  await page.onLoad();
  assert.equal(page.data.avatarUrl, 'cloud://one/avatar');
  let complete;
  sync.fileURLs = () => new Promise(resolve => { complete = resolve; });
  const pending = page.onLoad();
  page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://new' } });
  complete({ 'cloud://one/avatar': 'https://storage.test/old' });
  await pending;
  assert.equal(page.data.avatarSrc, 'wxfile://new');
});

test('nickname form value saves WeChat autofill without an input event and restores requested route', async () => {
  let saved;
  const { page, state } = setup(async patch => { saved = patch; });
  page.data.nickName = '';
  await page.done({ detail: { value: { nickName: 'WeChat name' } } });
  assert.equal(saved.nickName, 'WeChat name');
  assert.equal(state.restored, 1);
});

test('account switch during profile save never navigates the new account or reports success', async () => {
  let complete;
  const { page, state } = setup(() => new Promise(resolve => { complete = resolve; }));
  const pending = page.done();
  state.owner = 'two';
  complete();
  await pending;
  assert.equal(state.back, 0);
  assert.equal(state.loading, false);
  assert.deepEqual(state.messages, []);
});

function setupLoginNotice(profile = {}) {
  let definition;
  const memory = {}, state = { owner: 'one', authenticated: true, modals: [], routes: [], restored: 0, failNavigation: false };
  const auth = {
    installPages() {}, isAuthenticated: () => state.authenticated,
    requireSession: () => ({ openid: state.owner }),
    check(snapshot) { if (!state.authenticated || snapshot.openid !== state.owner) throw new Error('account_changed'); },
    restoreRoute() { state.restored++; }
  };
  const wx = {
    getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = value; },
    showModal(options) { state.modals.push(options); },
    navigateTo(options) { state.routes.push(options.url); if (state.failNavigation) options.fail(); else options.success(); }
  };
  const filename = path.join(__dirname, '../app.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    App(value) { definition = value; }, wx,
    require(name) { if (name.includes('startup-trace')) return { start() {}, mark() {} }; return name.includes('/auth') ? auth : name.includes('/sync') ? { profile: () => profile } : {}; }
  }, { filename });
  return { app: Object.assign({}, definition), state, memory };
}

test('login notice explains profile limits once per account and opens existing setup on confirmation', () => {
  const { app, state, memory } = setupLoginNotice({ nickName: 'saved' });
  memory.guyuji_profile_guide_one = 1;
  assert.equal(app._maybeProfileSetup(), true);
  assert.equal(app._maybeProfileSetup(), true);
  assert.equal(state.modals.length, 1);
  assert.match(state.modals[0].content, /不能|不允许/);
  assert.match(state.modals[0].content, /自动恢复/);
  assert.match(state.modals[0].content, /不设置也能使用/);
  state.modals[0].success({ confirm: true });
  assert.deepEqual(state.routes, ['/pages/profile-setup/profile-setup']);
  assert.equal(app._maybeProfileSetup(), false);
  state.owner = 'two';
  assert.equal(app._maybeProfileSetup(), true);
  assert.equal(state.modals.length, 2);
});

test('complete saved profile needs no setup and unauthenticated users never receive profile prompts', () => {
  const { app, state } = setupLoginNotice({ nickName: 'saved', avatarUrl: 'cloud://one/avatar' });
  assert.equal(app._maybeProfileSetup(), false);
  state.authenticated = false;
  assert.equal(app._maybeProfileSetup(), false);
  assert.equal(state.modals.length, 0);
});

test('skipping profile notice restores destination without profile writes and failed navigation remains retryable', () => {
  const { app, state, memory } = setupLoginNotice();
  app._maybeProfileSetup();
  state.modals[0].success({ cancel: true });
  assert.equal(state.restored, 1);
  assert.equal(memory.guyuji_profile_guide_v2_one, 1);
  state.owner = 'two'; state.failNavigation = true;
  app._maybeProfileSetup();
  state.modals[1].success({ confirm: true });
  assert.equal(memory.guyuji_profile_guide_v2_two, undefined);
  assert.equal(app._maybeProfileSetup(), true);
});

test('old account notice cannot navigate or mark new account guided after switching accounts', () => {
  const { app, state, memory } = setupLoginNotice();
  app._maybeProfileSetup();
  state.owner = 'two';
  state.modals[0].success({ confirm: true });
  assert.equal(state.routes.length, 0);
  assert.equal(memory.guyuji_profile_guide_v2_two, undefined);
  assert.equal(app._maybeProfileSetup(), true);
});

function setupRelogin() {
  let definition;
  const state = { modals: [], logins: 0, prompts: 0, restored: 0, syncs: 0, shown: 0, messages: [] };
  const sync = { login: async () => { state.logins++; return 'one'; } };
  const backgroundJobs = { kick: () => { state.syncs++; } };
  const auth = { isAuthenticated: () => true, cancelLogin() {}, restoreRoute() { state.restored++; } };
  const filename = path.join(__dirname, '../pages/mine/mine.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page(value) { definition = value; },
    require(name) { return name.includes('/auth') ? auth : name.includes('/sync') ? sync : name.includes('/background-jobs') ? backgroundJobs : name.includes('/util') ? { toast(message) { state.messages.push(message); } } : {}; },
    wx: { showModal(options) { assert.ok(!options.confirmText || Array.from(options.confirmText).length <= 4); assert.ok(!options.cancelText || Array.from(options.cancelText).length <= 4); state.modals.push(options); } },
    getApp: () => ({ _maybeProfileSetup() { state.prompts++; return false; } })
  }, { filename });
  const page = Object.assign({}, definition, { data: { login: { ok: false } }, onShow() { state.shown++; } });
  return { page, state };
}

test('relogin explains automatic saved profile restore before confirmation and cancellation creates no session', () => {
  const { page, state } = setupRelogin();
  page.relogin(); page.relogin();
  assert.equal(state.modals.length, 1);
  assert.match(state.modals[0].content, /自动加载.*头像和昵称/);
  assert.match(state.modals[0].content, /不能静默读取/);
  assert.equal(state.logins, 0);
  state.modals[0].success({ cancel: true });
  assert.equal(state.logins, 0);
  page.relogin();
  assert.equal(state.modals.length, 2);
});

test('confirmed relogin resumes sync and uses the shared profile notice without another login request', async () => {
  const { page, state } = setupRelogin();
  page.relogin(); state.modals[0].success({ confirm: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.logins, 1);
  assert.equal(state.prompts, 1);
  assert.equal(state.restored, 1);
  assert.equal(state.syncs, 1);
  assert.equal(page._loggingIn, false);
});

test('native login-dialog failure is visible, unlocks the button and remains retryable', () => {
  const { page, state } = setupRelogin();
  page.relogin();
  state.modals[0].fail({ errMsg: 'showModal:fail unavailable' });
  assert.equal(page._loggingIn, false);
  assert.deepEqual(state.messages, ['登录确认未打开，请重试']);
  assert.equal(state.logins, 0);
  page.relogin();
  assert.equal(state.modals.length, 2);
});

async function setupC24() {
  const Module = require('node:module');
  const { createAccountDatabase } = require('./account-test-db');
  const db = createAccountDatabase();
  const memory = {};
  const state = { owner: 'profile-owner', calls: [], uploads: [], bytes: new Map(), failUpload: false, failCache: false, beforeLogin: null, beforeCommit: null, afterLogin: null, pauseUpload: false };
  const loginFile = path.join(__dirname, '../../cloudfunctions/login/index.js');
  const cloudModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(loginFile, 'utf8'), {
    module: cloudModule, exports: cloudModule.exports,
    require(name) { return name === 'wx-server-sdk' ? { init() {}, database: () => db, getWXContext: () => ({ OPENID: state.owner }) } : Module.createRequire(loginFile)(name); }
  }, { filename: loginFile });
  const storage = {
    async getUploadMetadata({ cloudPath }) { return { data: { fileId: 'cloud://test/' + cloudPath, url: 'https://storage.test/upload', authorization: 'fixture', token: 'fixture' } }; },
    async downloadFile({ fileID }) { return { fileContent: state.bytes.get(fileID) }; }
  };
  const business = require('../../cloudfunctions/userRecords/business').createBusiness(db, storage);
  const wx = {
    getStorageSync: key => memory[key] === undefined ? undefined : JSON.parse(JSON.stringify(memory[key])),
    setStorageSync(key, value) { if (state.failCache && key.startsWith('guyuji_user_cache_')) throw new Error('Storage full'); memory[key] = JSON.parse(JSON.stringify(value)); },
    removeStorageSync: key => { delete memory[key]; },
    getFileSystemManager: () => ({ getFileInfo: options => options.success({ size: 4 }) }),
    uploadFile(options) { state.uploads.push(options); if (state.failUpload) return options.fail(new Error('upload failed')); state.bytes.set(options.formData['x-cos-meta-fileid'] || 'cloud://test/' + options.formData.key, Buffer.from([255, 216, 255, 0])); if (!state.pauseUpload) options.success({ statusCode: 204 }); },
    cloud: { init() {}, async callFunction(request) {
      state.calls.push(JSON.parse(JSON.stringify(request)));
      if (request.name === 'login') {
        if (request.data.action === 'profile.update' && state.beforeLogin) await state.beforeLogin(request);
        const result = await cloudModule.exports.main(request.data);
        if (request.data.action === 'profile.update' && state.afterLogin) return { result: state.afterLogin(result) };
        return { result };
      }
      if (request.data.action === 'commitFile' && state.beforeCommit) await state.beforeCommit(request);
      try { return { result: await business.dispatch(state.owner, request.data) }; }
      catch (error) { return { result: { ok: false, reason: error.code || 'storage' } }; }
    } }
  };
  const modules = new Map();
  function load(filename) {
    filename = require.resolve(filename);
    if (modules.has(filename)) return modules.get(filename).exports;
    const module = { exports: {} }; modules.set(filename, module);
    if (filename.endsWith('.json')) { module.exports = JSON.parse(fs.readFileSync(filename, 'utf8')); return module.exports; }
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Date, Promise, JSON, setTimeout, clearTimeout, setInterval, clearInterval, getApp: () => null,
      require: name => name.startsWith('.') ? load(path.resolve(path.dirname(filename), name)) : Module.createRequire(filename)(name)
    }, { filename });
    return module.exports;
  }
  const sync = load(path.join(__dirname, '../utils/sync.js'));
  const auth = load(path.join(__dirname, '../utils/auth.js'));
  sync.init('fixture');
  await sync.login({ reconnect: true });
  return { sync, auth, state, memory, db, login: cloudModule.exports.main, wx, load };
}

test('C24 canonical nickname writes users only, optional nickname and empty patch semantics are explicit', async () => {
  const fixture = await setupC24();
  const { sync, auth, state, db } = fixture;
  const firstVersion = auth.userCache().version;
  const saved = await sync.updateProfile({ nickname: '  种地人  ' });
  assert.equal(saved.nickName, '种地人');
  assert.equal(saved.localStatus, 'saved'); assert.equal(saved.cloudStatus, 'saved');
  assert.equal(saved.profileVersion, firstVersion + 1);
  const request = state.calls.find(item => item.data.action === 'profile.update');
  assert.equal(request.data.nickname, '种地人'); assert.equal(request.data.profileVersion, firstVersion);
  assert.equal(request.data.avatarUrl, undefined); assert.equal(request.data.nickName, undefined);
  assert.equal(db.dump('users')[0].nickName, '种地人'); assert.equal(db.dump('tags').length, 0);
  const count = state.calls.length;
  await assert.rejects(sync.updateProfile({}), { code: 'badargs' });
  assert.equal(state.calls.length, count);
  const empty = await sync.updateProfile({ nickname: '' });
  assert.equal(empty.nickName, '');
  const unchanged = await sync.updateProfile({ nickname: '' });
  assert.equal(unchanged.cloudStatus, 'unchanged'); assert.equal(unchanged.profileVersion, empty.profileVersion);
});

test('C24 native avatar uses prepare, upload, verified commit and users authority without nickname requirement', async () => {
  const { sync, auth, state, db } = await setupC24();
  await sync.updateProfile({ nickname: '原昵称' });
  const before = auth.userCache().version;
  const saved = await sync.updateProfile({ avatarUrl: 'wxfile://selected-avatar' });
  assert.equal(saved.nickName, '原昵称'); assert.match(saved.avatarUrl, /^cloud:\/\/test\/private\//);
  assert.equal(saved.profileVersion, before + 1);
  assert.deepEqual(state.calls.slice(-3).map(call => call.data.action), ['prepareFile', 'commitFile', 'profile.update']);
  assert.equal(state.calls.at(-1).data.nickname, undefined);
  const ticket = db.dump('config').find(item => item.fileID === saved.avatarUrl);
  assert.equal(ticket.verified, true); assert.equal(ticket.kind, 'avatars'); assert.equal(ticket._openid, state.owner);
  assert.equal(db.dump('users')[0].avatarUrl, saved.avatarUrl);
  const unchanged = await sync.updateProfile({ avatarUrl: saved.avatarUrl });
  assert.equal(unchanged.localStatus, 'unchanged'); assert.equal(state.uploads.length, 1);
});

test('C24 forged, unverified, wrong-kind and foreign avatar tickets cannot change saved identity', async () => {
  const { sync, auth, state, db } = await setupC24();
  await sync.updateProfile({ nickname: '旧值' });
  const crypto = require('node:crypto');
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  for (const [suffix, values] of [['fake', null], ['unverified', { verified: false }], ['kind', { kind: 'attachments' }], ['owner', { _openid: 'other' }], ['file', { fileID: 'cloud://wrong/file' }], ['path', { cloudPath: 'private/other/avatars/file.jpg' }]]) {
    const cloudPath = 'private/' + digest(state.owner) + '/avatars/' + suffix + '.jpg';
    const fileID = 'cloud://test/' + cloudPath;
    if (values) await db.collection('config').doc('file_' + digest(fileID)).set({ data: { _openid: state.owner, fileID, cloudPath, kind: 'avatars', verified: true, ...values } });
    await assert.rejects(sync.updateProfile({ nickname: '不可覆盖', verifiedAvatarRef: fileID }), { code: 'forbidden' });
    assert.equal(sync.profile().nickName, '旧值'); assert.equal(db.dump('users')[0].nickName, '旧值');
    assert.equal(db.dump('users')[0].version, auth.userCache().version);
  }
});

test('C24 avatar upload failure and commit failure preserve old nickname and avatar', async () => {
  const { sync, state } = await setupC24();
  await sync.updateProfile({ nickname: '原值', avatarUrl: 'wxfile://original' });
  const previous = JSON.stringify(sync.profile());
  state.failUpload = true;
  await assert.rejects(sync.updateProfile({ nickname: '新值', avatarUrl: 'wxfile://failed' }));
  assert.equal(JSON.stringify(sync.profile()), previous);
  state.failUpload = false;
  state.beforeCommit = request => { state.bytes.set(request.data.fileID, Buffer.from([0, 0, 0, 0])); };
  await assert.rejects(sync.updateProfile({ avatarUrl: 'wxfile://bad-image' }), { code: 'bad_file' });
  assert.equal(JSON.stringify(sync.profile()), previous);
});

test('C24 stale profile version and concurrent device writes are CAS conflicts without overwrite', async () => {
  const { sync, auth, db, login } = await setupC24();
  await sync.updateProfile({ nickname: '本机原值' });
  const version = auth.userCache().version;
  const snapshot = auth.requireSession();
  const session = { expectedOpenid: snapshot.openid, sessionToken: snapshot.token };
  const foreignWrite = await login({ ...session, action: 'profile.update', profileVersion: version, nickname: '另一设备的新值' });
  assert.equal(foreignWrite.ok, true);
  await assert.rejects(sync.updateProfile({ nickname: '迟到覆盖', profileVersion: version }), { code: 'PROFILE_VERSION_CONFLICT' });
  assert.equal(sync.profile().nickName, '本机原值'); assert.equal(db.dump('users')[0].nickName, '另一设备的新值');
});

test('C24 account switch or logout fences uploaded avatar and late cloud response from new-account cache', async () => {
  const { sync, auth, state, memory } = await setupC24();
  await sync.updateProfile({ nickname: '旧账号' });
  let release;
  state.beforeLogin = () => new Promise(resolve => { release = resolve; });
  const pending = sync.updateProfile({ nickname: '迟到值' });
  await new Promise(resolve => setImmediate(resolve));
  sync.logout();
  state.owner = 'new-owner'; memory.guyuji_openid = 'new-owner';
  release();
  await assert.rejects(pending, error => ['account_changed', 'noauth', 'session_revoked'].includes(error.code));
  assert.equal(auth.isAuthenticated(), false);
  assert.equal(memory['guyuji_user_cache_new-owner'], undefined);
  assert.equal(memory['guyuji_user_cache_profile-owner'].profile.nickName, '旧账号');
});

test('C24 cache failure reports cloud saved separately and does not pretend local readback succeeded', async () => {
  const { sync, state, db, memory } = await setupC24();
  await sync.updateProfile({ nickname: '原值' });
  const cached = JSON.stringify(memory['guyuji_user_cache_profile-owner']);
  state.failCache = true;
  await assert.rejects(sync.updateProfile({ nickname: '云端新值' }), error => error.code === 'profile_cache_failed' && error.localStatus === 'failed' && error.cloudStatus === 'saved');
  assert.equal(db.dump('users')[0].nickName, '云端新值');
  assert.equal(JSON.stringify(memory['guyuji_user_cache_profile-owner']), cached);
});

test('C24 old login clients remain compatible and protected canonical payload cannot mutate arbitrary fields', async () => {
  const { login, auth, db } = await setupC24();
  const snapshot = auth.requireSession();
  const session = { expectedOpenid: snapshot.openid, sessionToken: snapshot.token };
  const legacy = await login({ ...session, nickName: '旧客户端' });
  assert.equal(legacy.ok, true); assert.equal(legacy.user.nickName, '旧客户端');
  assert.equal(legacy.profileVersion, legacy.version);
  assert.equal((await login({ ...session, action: 'profile.update', profileVersion: legacy.version })).reason, 'badargs');
  assert.equal((await login({ ...session, action: 'profile.update', profileVersion: legacy.version, nickname: '新', subs: { weather: 100 } })).reason, 'badargs');
  assert.equal((await login({ ...session, action: 'profile.update', profileVersion: legacy.version, nickname: '新', expectedOpenid: 'other' })).reason, 'account_changed');
  assert.equal((await login({ ...session, nickname: '无专用动作' })).reason, 'bad_action');
  assert.equal(db.dump('users')[0].nickName, '旧客户端');
});

test('C24 host-injected context fields are accepted but never override the trusted openid', async () => {
  const { login, auth, db } = await setupC24();
  const snapshot = auth.requireSession(), session = { expectedOpenid: snapshot.openid, sessionToken: snapshot.token }, version = auth.userCache().version;
  const result = await login({ ...session, action: 'profile.update', profileVersion: version, nickname: '平台上下文字段', tcbContext: { OPENID: 'forged-context' }, userInfo: { openId: 'forged-user' } });
  assert.equal(result.ok, true);
  assert.equal(result.openid, snapshot.openid);
  assert.equal(result.user.nickName, '平台上下文字段');
  assert.equal(db.dump('users').filter(row => row._openid === snapshot.openid).length, 1);
  assert.equal(db.dump('users').some(row => row._openid.startsWith('forged')), false);
});

test('C24 simultaneous profile writes with one version admit exactly one cloud commit', async () => {
  const { auth, login, db } = await setupC24();
  const snapshot = auth.requireSession();
  const payload = { action: 'profile.update', profileVersion: auth.userCache().version, expectedOpenid: snapshot.openid, sessionToken: snapshot.token };
  const results = await Promise.all(['first', 'second'].map(nickname => login({ ...payload, nickname })));
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.filter(result => result.reason === 'PROFILE_VERSION_CONFLICT').length, 1);
  assert.equal(db.dump('users')[0].version, payload.profileVersion + 1);
});

test('C24 old avatar upload finishing after logout cannot commit ticket or submit profile update', async () => {
  const { sync, state, memory } = await setupC24();
  await sync.updateProfile({ nickname: '原账号' });
  state.pauseUpload = true;
  const pending = sync.updateProfile({ avatarUrl: 'wxfile://late-avatar' });
  await new Promise(resolve => setImmediate(resolve));
  const count = state.calls.length;
  const cached = JSON.stringify(memory['guyuji_user_cache_profile-owner']);
  sync.logout();
  state.uploads.at(-1).success({ statusCode: 204 });
  await assert.rejects(pending, error => ['noauth', 'account_changed', 'session_revoked'].includes(error.code));
  assert.equal(state.calls.slice(count).some(call => ['commitFile', 'profile.update'].includes(call.data.action)), false);
  assert.equal(JSON.stringify(memory['guyuji_user_cache_profile-owner']), cached);
});

test('C24 malformed profile response never reaches the local authority cache', async () => {
  const { sync, state, memory } = await setupC24();
  const before = JSON.stringify(memory['guyuji_user_cache_profile-owner']);
  state.afterLogin = result => ({ ...result, profileVersion: result.version + 1 });
  await assert.rejects(sync.updateProfile({ nickname: '不能错误回读' }), { code: 'profile_response_invalid' });
  assert.equal(JSON.stringify(memory['guyuji_user_cache_profile-owner']), before);
});

test('C24 profile works while ledger ownership is unresolved and does not claim legacy records', async () => {
  const { sync, load, memory } = await setupC24();
  memory.guyuji_db_v1 = { plots: [{ id: 'legacy', name: '未认领地块' }] };
  const store = load(path.join(__dirname, '../utils/store.js'));
  assert.equal(store.ownershipPending(), true);
  const previous = JSON.stringify(memory.guyuji_db_v1);
  const receipt = await sync.updateProfile({ nickname: '独立资料' });
  assert.equal(receipt.cloudStatus, 'saved'); assert.equal(receipt.localStatus, 'saved');
  assert.equal(store.ownershipPending(), true);
  assert.equal(JSON.stringify(memory.guyuji_db_v1), previous);
});

test('C24 mine conflict preserves edited name and avatar, and serializes clicks', async () => {
  const filename = path.join(__dirname, '../pages/mine/mine.js');
  const state = { owner: 'one', messages: [], calls: 0 };
  const previous = { nickName: '旧昵称', avatarUrl: 'cloud://old/avatar' };
  const auth = { requireSession: () => ({ openid: state.owner }), userCache: () => ({ version: 1 }), check(snapshot) { if (snapshot.openid !== state.owner) throw new Error('account_changed'); } };
  let rejectSave;
  const sync = { profile: () => ({ ...previous }), updateProfile() { state.calls++; return new Promise((resolve, reject) => { rejectSave = reject; }); } };
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Page(value) { definition = value; }, require(name) { if (name.includes('/auth')) return auth; if (name.includes('/sync')) return sync; if (name.includes('/util')) return { toast: value => state.messages.push(value) }; return {}; } }, { filename });
  const page = Object.assign({}, definition, { data: { profile: previous, avatarSrc: 'old-preview' }, setData(patch) { Object.assign(this.data, patch); }, onShow() {} });
  page.beginProfileEdit();
  const saving = page.onNickBlur({ detail: { value: '新昵称' } });
  page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://another' } });
  assert.equal(state.calls, 1);
  rejectSave(Object.assign(new Error('PROFILE_VERSION_CONFLICT'), { code: 'PROFILE_VERSION_CONFLICT' }));
  await saving;
  assert.equal(page.data.profile.nickName, '新昵称'); assert.equal(page.data.avatarSrc, 'old-preview');
  assert.equal(page._profileSaving, false);
  assert.match(state.messages[0], /资料已变化.*输入保留/);
});

test('C24 rejects missing version, empty edits and invalid aliases before uploads or cache writes', async () => {
  const { sync, state, memory, auth, login, db } = await setupC24();
  const before = JSON.stringify(memory['guyuji_user_cache_profile-owner']);
  const count = state.calls.length;
  for (const patch of [null, [], {}, { profileVersion: 1 }, { nickname: null }, { nickname: 'x'.repeat(33) }, { nickname: 'one', nickName: 'two' }, { verifiedAvatarRef: '' }, { verifiedAvatarRef: 'https://fake/avatar' }, { avatarUrl: 123 }, { nickname: 'new', profileVersion: 0 }, { nickname: 'new', profileVersion: 1.5 }]) {
    await assert.rejects(sync.updateProfile(patch));
  }
  assert.equal(state.calls.length, count);
  assert.equal(state.uploads.length, 0);
  assert.equal(JSON.stringify(memory['guyuji_user_cache_profile-owner']), before);
  const snapshot = auth.requireSession();
  const session = { sessionToken: snapshot.token, expectedOpenid: snapshot.openid };
  const version = auth.userCache().version;
  assert.equal((await login({ ...session, action: 'profile.update', nickname: 'missing' })).reason, 'badargs');
  assert.equal((await login({ ...session, profileVersion: version })).reason, 'bad_action');
  assert.equal((await login({ action: 'profile.update', nickname: 'unauthenticated', profileVersion: version })).reason, 'noauth');
  assert.equal(db.dump('users')[0].version, version);
});

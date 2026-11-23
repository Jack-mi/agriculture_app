const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const filename = path.join(__dirname, '../pages/mine/mine.js');
const source = fs.readFileSync(filename, 'utf8');

function fixture() {
  let session = { openid: 'one', generation: 1, token: 'one-token' };
  let cached = { version: 7, profile: { nickName: 'Saved', avatarUrl: 'cloud://fixture/avatar' } };
  let listener;
  const saves = [], previews = [], messages = [], effects = [];
  const auth = {
    requireSession() { if (!session.token) throw Object.assign(new Error('noauth'), { code: 'noauth' }); return { ...session }; },
    check(original) { const current = this.requireSession(); if (JSON.stringify(current) !== JSON.stringify(original)) throw Object.assign(new Error('account_changed'), { code: 'account_changed' }); },
    userCache: () => structuredClone(cached),
    state: () => ({ ...session, status: session.token ? 'authenticated' : 'logged_out', online: true }),
    isAuthenticated: () => !!session.token,
    subscribe(callback) { listener = callback; return () => { listener = null; }; },
    consumeLoginRequest: () => false,
    error: code => Object.assign(new Error(code), { code })
  };
  const sync = {
    profile: () => session.token ? structuredClone(cached.profile) : { nickName: '', avatarUrl: '' },
    updateProfile(patch) {
      return new Promise((resolve, reject) => saves.push({ patch: structuredClone(patch), session: { ...session }, resolve, reject }));
    },
    fileURLs(fileIDs) { return new Promise((resolve, reject) => previews.push({ fileIDs, resolve, reject })); },
    status: () => ({ enabled: true }),
    subscriptionStatus: () => ({ pending: 0 }),
    manuallyLoggedOut: () => !session.token
  };
  let definition;
  vm.runInNewContext(source, {
    Page: value => { definition = value; },
    require: name => name.endsWith('/auth.js') ? auth : name.endsWith('/sync.js') ? sync : name.endsWith('/util.js') ? { toast: message => messages.push(message) } : name.endsWith('/store.js') ? { localSources: () => [] } : name.endsWith('/data-status.js') ? { describe: () => ({ ok: true, state: 'Ready' }) } : name.endsWith('/submsg.js') ? { credits: () => ({}) } : { status: () => ({}) },
    wx: { getStorageSync() {}, navigateTo: value => effects.push(value) },
    getApp: () => ({ globalData: { cloudEnv: 'fixture', online: true } })
  }, { filename });
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    setData(patch) { effects.push(structuredClone(patch)); Object.assign(this.data, patch); }
  });
  page.onShow();
  effects.length = 0;
  function accept(index = saves.length - 1, cloudStatus = 'saved') {
    const save = saves[index];
    cached = { version: cached.version + (cloudStatus === 'saved' ? 1 : 0), profile: { ...cached.profile, ...(save.patch.nickname !== undefined ? { nickName: save.patch.nickname } : {}), ...(save.patch.avatarUrl ? { avatarUrl: 'cloud://fixture/updated-avatar' } : {}) } };
    if (listener) listener();
    save.resolve({ ...cached.profile, profileVersion: cached.version, localStatus: 'saved', cloudStatus });
  }
  return { page, saves, previews, messages, effects, auth, sync, accept,
    switchAccount() { session = { openid: 'two', generation: session.generation + 1, token: 'two-token' }; cached = { version: 3, profile: { nickName: 'Other', avatarUrl: '' } }; if (listener) listener(); },
    rotateSession() { session = { ...session, generation: session.generation + 1, token: 'rotated-token' }; if (listener) listener(); },
    changeProfile() { cached = { version: cached.version + 1, profile: { ...cached.profile, nickName: 'Changed elsewhere' } }; if (listener) listener(); }
  };
}
const value = text => ({ detail: { value: text } });

test('mine nickname save sends the editing profileVersion and keeps dedicated service result', async () => {
  const f = fixture(); f.page.beginProfileEdit();
  f.page.onNickInput(value('  Edited  '));
  const saving = f.page.onNickBlur(value('  Edited  '));
  assert.equal(f.saves.length, 1);
  assert.deepEqual(f.saves[0].patch, { nickname: 'Edited', profileVersion: 7 });
  assert.equal(f.page.data.profileSaving, true);
  f.accept(); await saving;
  assert.equal(f.page.data.profile.nickName, 'Edited');
  assert.equal(f.page.data.profile.avatarUrl, 'cloud://fixture/avatar');
  assert.equal(f.page._profileTarget, null); assert.equal(f.page._profileDraft, null);
  assert.equal(f.page.data.profileSaving, false);
  assert.match(f.messages.at(-1), /已存云端和本机/);
});

test('nickname confirm followed by blur and avatar callback never submit twice', async () => {
  const f = fixture(); f.page.beginProfileEdit();
  const pending = f.page.onNickBlur(value('Edited'));
  await f.page.onNickBlur(value('Edited'));
  await f.page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://second' } });
  assert.equal(f.saves.length, 1);
  f.accept(); await pending;
  await f.page.onNickBlur(value('Edited'));
  assert.equal(f.saves.length, 1);
});

test('same nickname and cancelled avatar selection make no profile update', () => {
  const f = fixture(); f.page.beginProfileEdit();
  f.page.onNickBlur(value('Saved')); f.page.onChooseAvatar({ detail: {} });
  assert.equal(f.saves.length, 0);
  assert.equal(f.page.data.profile.nickName, 'Saved');
  assert.equal(f.page.data.profile.avatarUrl, 'cloud://fixture/avatar');
});

test('offline failure retains nickname draft and saved avatar across refresh and explicit retry', async () => {
  const f = fixture(); f.page.beginProfileEdit(); f.page.onNickInput(value('Edited'));
  const pending = f.page.onNickBlur(value('Edited'));
  f.saves[0].reject(new Error('offline')); await pending;
  assert.equal(f.page.data.profileSaving, false);
  assert.equal(f.page.data.profile.nickName, 'Edited');
  assert.equal(f.sync.profile().nickName, 'Saved');
  assert.equal(f.page.data.profile.avatarUrl, 'cloud://fixture/avatar');
  f.page.onShow(); assert.equal(f.page.data.profile.nickName, 'Edited');
  const retry = f.page.onNickBlur(value('Edited'));
  assert.equal(f.saves[1].patch.profileVersion, 7);
  f.accept(); await retry;
});

test('avatar failure retains selection, does not change saved fileID and retries dedicated update', async () => {
  const f = fixture(); f.page.beginProfileEdit();
  const pending = f.page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://selected' } });
  f.saves[0].reject(new Error('offline')); await pending;
  assert.equal(f.page.data.avatarSrc, 'wxfile://selected');
  assert.equal(f.page.data.profile.avatarUrl, 'cloud://fixture/avatar');
  assert.equal(f.page._profileDraft.avatarUrl, 'wxfile://selected');
  assert.match(f.page.data.avatarState, /未保存.*重试/);
  const retry = f.page.retryAvatar();
  assert.deepEqual(f.saves[1].patch, { avatarUrl: 'wxfile://selected', profileVersion: 7 });
  f.accept(); await retry;
});

test('profile changed during editing rejects before any profile service call without rebase', () => {
  const f = fixture(); f.page.beginProfileEdit(); f.page.onNickInput(value('Edited'));
  f.changeProfile();
  f.page.onNickBlur(value('Edited'));
  assert.equal(f.saves.length, 0); assert.equal(f.page._profileTarget.profileVersion, 7);
  assert.equal(f.page.data.profile.nickName, 'Edited');
  assert.equal(f.sync.profile().nickName, 'Changed elsewhere');
  assert.match(f.messages.at(-1), /资料已变化/);
});

test('server version conflict and cloud-saved cache failure never report successful local save', async () => {
  for (const error of [Object.assign(new Error('conflict'), { code: 'PROFILE_VERSION_CONFLICT' }), Object.assign(new Error('cache'), { code: 'profile_cache_failed', cloudStatus: 'saved' })]) {
    const f = fixture(); f.page.beginProfileEdit();
    const pending = f.page.onNickBlur(value('Edited'));
    f.saves[0].reject(error); await pending;
    assert.equal(f.page.data.profile.nickName, 'Edited');
    assert.equal(f.page.data.profileSaving, false);
    assert.equal(f.sync.profile().nickName, 'Saved');
    assert.ok(!f.messages.some(message => /已存云端和本机/.test(message)));
    assert.match(f.messages.at(-1), error.cloudStatus === 'saved' ? /云端已保存.*本机回读失败/ : /资料已变化/);
  }
});

test('old-account and old-generation native callbacks never capture the new account', async () => {
  for (const transition of ['switchAccount', 'rotateSession']) {
    const f = fixture(); f.page.beginProfileEdit(); f[transition]();
    f.page.onNickInput(value('Old input'));
    await f.page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://old-selection' } });
    await f.page.onNickBlur(value('Old input'));
    assert.equal(f.saves.length, 0); assert.equal(f.messages.length, 0);
  }
});

test('late old save neither replaces new account data nor unlocks its new save', async () => {
  const f = fixture(); f.page.beginProfileEdit();
  const old = f.page.onNickBlur(value('Old edit'));
  f.switchAccount(); f.page.beginProfileEdit();
  const current = f.page.onNickBlur(value('New edit'));
  f.saves[0].resolve({ cloudStatus: 'saved' }); await old;
  assert.equal(f.page.data.profileSaving, true); assert.equal(f.page._profileSaving, true);
  assert.equal(f.page.data.profile.nickName, 'New edit'); assert.equal(f.messages.length, 0);
  f.accept(1); await current;
  assert.equal(f.page.data.profile.nickName, 'New edit'); assert.equal(f.page.data.profileSaving, false);
});

test('unload or hide suppress late save feedback, retaining retry input on failed hidden save', async () => {
  for (const lifecycle of ['onUnload', 'onHide']) {
    const f = fixture(); f.page.beginProfileEdit();
    const pending = f.page.onNickBlur(value('Edited'));
    f.page[lifecycle](); f.effects.length = 0;
    f.saves[0].reject(new Error('offline')); await pending;
    assert.equal(f.messages.length, 0);
    if (lifecycle === 'onUnload') assert.equal(f.effects.length, 0);
    else { f.page.onShow(); assert.equal(f.page.data.profile.nickName, 'Edited'); }
  }
});

test('late saved-avatar preview never overwrites a selected avatar or another account', async () => {
  const f = fixture(); const oldPreview = f.previews[0];
  f.page.beginProfileEdit(); const saving = f.page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://selected' } });
  oldPreview.resolve({ 'cloud://fixture/avatar': 'https://fixture/old-avatar' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(f.page.data.avatarSrc, 'wxfile://selected');
  f.switchAccount(); f.saves[0].resolve({ cloudStatus: 'saved' }); await saving;
  assert.equal(f.page.data.profile.nickName, 'Other'); assert.equal(f.page.data.avatarSrc, '');
});

test('native controls capture session before input and disable editing while saving', () => {
  const wxml = fs.readFileSync(path.join(__dirname, '../pages/mine/mine.wxml'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../pages/mine/mine.js'), 'utf8');
  assert.match(wxml, /open-type="chooseAvatar"[^>]*bindtap="beginProfileEdit"/);
  assert.match(wxml, /disabled="\{\{profileSaving\}\}"/);
  assert.match(wxml, /class="nick" bindtap="editProfile"/);
  assert.match(js, /editProfile\(\) \{[\s\S]*?this\.goProfile\(\)/);
});

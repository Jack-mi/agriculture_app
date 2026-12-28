const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture(authenticated = true) {
  let definition;
  const modals = [], toasts = [];
  let deletions = 0;
  let resolveDeletion;
  const session = { openid: 'one', generation: 1 };
  const auth = {
    isAuthenticated: () => authenticated,
    requireSession() { if (!authenticated) throw Object.assign(new Error('noauth'), { code: 'noauth' }); return { ...session }; },
    check(snapshot) { if (!authenticated || snapshot.openid !== session.openid || snapshot.generation !== session.generation) throw Object.assign(new Error('account_changed'), { code: 'account_changed' }); }
  };
  const activity = { deleteAll: () => { deletions += 1; return new Promise(resolve => { resolveDeletion = resolve; }); } };
  const filename = path.join(__dirname, '../subpackages/legal/privacy.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: value => { definition = value; },
    require: name => name.endsWith('/auth.js') ? auth : activity,
    wx: { showModal: value => modals.push(value), showToast: value => toasts.push(value.title) }
  }, { filename });
  const page = Object.assign({}, definition, { data: { ...definition.data }, setData(value) { Object.assign(this.data, value); } });
  return { page, modals, toasts, auth, session, resolve: () => resolveDeletion(), deletions: () => deletions };
}

test('privacy page is registered and readable without pulling guests into login', () => {
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'));
  const legal = (app.subpackages || []).find(pkg => pkg.root === 'subpackages/legal');
  assert.ok(legal && legal.pages.includes('privacy') && legal.pages.includes('terms'));
  assert.equal(app.pages.includes('pages/privacy/privacy'), false);
  const auth = require('../utils/auth');
  assert.equal(auth.canBrowse('subpackages/legal/privacy', 'onShow'), true);
  assert.equal(auth.canBrowse('subpackages/legal/privacy', 'clearRecords'), false);
  assert.equal(auth.canBrowse('subpackages/legal/terms', 'onShow'), true);
  const guest = fixture(false);
  guest.page.onShow();
  assert.equal(guest.page.data.canUse, false);
  assert.throws(() => guest.page.clearRecords(), /noauth/);
  assert.equal(guest.modals.length, 0);
  assert.equal(guest.deletions(), 0);
});

test('clearing usage records requires login and an explicit confirmation', async () => {
  const f = fixture();
  f.page.onShow();
  f.page.clearRecords();
  assert.equal(f.modals.length, 1);
  assert.match(f.modals[0].content, /不影响你的地块、账目、农事和参谋问答/);
  f.modals[0].success({ cancel: true });
  assert.equal(f.deletions(), 0);
  f.modals[0].success({ confirm: true });
  assert.equal(f.deletions(), 1);
  f.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.toasts, ['使用记录已清除']);
});

test('a late clear completion cannot report success into another account session', async () => {
  const f = fixture();
  f.page.clearRecords();
  f.modals[0].success({ confirm: true });
  f.session.generation += 1;
  f.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.toasts, []);
});

test('privacy policy covers feedback data without a contact field and links to the service terms', () => {
  const privacy = fs.readFileSync(path.join(__dirname, '../subpackages/legal/privacy.wxml'), 'utf8');
  const terms = fs.readFileSync(path.join(__dirname, '../subpackages/legal/terms.wxml'), 'utf8');
  const voice = fs.readFileSync(path.join(__dirname, '../subpackages/legal/voice.wxml'), 'utf8');
  const mine = fs.readFileSync(path.join(__dirname, '../pages/mine/mine.wxml'), 'utf8');
  const advisor = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
  assert.doesNotMatch(privacy, /手机号/);
  assert.match(privacy, /反馈信息：问题分类、正文、截图/);
  assert.match(privacy, /意见反馈/);
  assert.match(privacy, /subpackages\/legal\/terms/);
  assert.match(privacy, /subpackages\/legal\/voice/);
  assert.match(terms, /用户服务协议/);
  assert.match(terms, /AI 回答和天气预报可能不准确/);
  assert.match(terms, /subpackages\/legal\/privacy/);
  assert.match(terms, /subpackages\/legal\/voice/);
  assert.match(voice, /声纹授权协议/);
  assert.match(voice, /收集目的与使用用途/);
  assert.match(voice, /收集方式与处理流程/);
  assert.match(voice, /不保存你的原始语音文件/);
  assert.match(mine, /subpackages\/legal\/voice/);
  assert.match(advisor, /声纹授权协议/);
});

test('independent voiceprint agreement is registered, browseable by guests, and isolates consent per account', () => {
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'));
  const legal = (app.subpackages || []).find(pkg => pkg.root === 'subpackages/legal');
  assert.ok(legal && legal.pages.includes('voice'));
  const auth = require('../utils/auth');
  assert.equal(auth.canBrowse('subpackages/legal/voice', 'onShow'), true);
  assert.equal(auth.canBrowse('subpackages/legal/voice', 'revokeConsent'), false);
  const store = {};
  global.wx = {
    getStorageSync: key => store[key],
    setStorageSync: (key, val) => { store[key] = val; },
    removeStorageSync: key => { delete store[key]; }
  };
  const voiceConsent = require('../utils/voice-consent');
  assert.equal(voiceConsent.hasConsented('u1'), false);
  voiceConsent.grant('u1');
  assert.equal(voiceConsent.hasConsented('u1'), true);
  assert.equal(voiceConsent.hasConsented('u2'), false);
  voiceConsent.revoke('u1');
  assert.equal(voiceConsent.hasConsented('u1'), false);
});

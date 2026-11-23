const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const wxml = fs.readFileSync(path.join(__dirname, '../pages/mine/mine.wxml'), 'utf8');
const wxss = fs.readFileSync(path.join(__dirname, '../pages/mine/mine.wxss'), 'utf8');

function stateFixture(options = {}) {
  const authenticated = options.authenticated !== false;
  const sessionStatus = options.sessionStatus || (authenticated ? 'authenticated' : 'logged_out');
  const lifecycle = options.lifecycle || { status: 'active' };
  let definition;
  const auth = {
    isAuthenticated: () => authenticated,
    requireSession: () => ({ openid: 'owner' }),
    state: () => ({ status: sessionStatus, online: true }),
    subscribe: () => () => {},
    consumeLoginRequest: () => false,
    userCache: () => ({ version: 1 })
  };
  const sync = {
    status: () => ({ enabled: true, syncedAt: Date.now() }),
    profile: () => authenticated ? { nickName: '种粮大户', avatarUrl: '' } : { nickName: '', avatarUrl: '' },
    subscriptionStatus: () => ({ pending: options.subscriptionPending || 0 }),
    manuallyLoggedOut: () => sessionStatus === 'logged_out',
    accountState: () => lifecycle
  };
  const store = { localSources: () => options.localSources || [] };
  const U = require('../utils/util.js');
  const messages = [];
  const filename = path.join(__dirname, '../pages/mine/mine.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page(value) { definition = value; },
    require(name) {
      if (name.endsWith('/auth.js')) return auth;
      if (name.endsWith('/sync.js')) return sync;
      if (name.endsWith('/store.js')) return store;
      if (name.endsWith('/util.js')) return { ...U, toast(message) { messages.push(message); } };
      if (name.endsWith('/submsg.js')) return { credits: () => options.credits || {} };
      if (name.endsWith('/data-status.js')) return { describe: () => ({ ok: true, state: '已同步' }) };
      return { status: () => ({}) };
    },
    wx: { getStorageSync() { return authenticated ? 'owner' : ''; }, showToast() {} },
    getApp: () => ({ globalData: { cloudEnv: 'fixture', online: true } })
  }, { filename });
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch); }
  });
  page.onShow();
  return { page, messages };
}

test('mine hero uses the optimized text-free asset at the design height', () => {
  const hero = wxml.slice(wxml.indexOf('class="mine-hero"'), wxml.indexOf('class="mine-content"'));
  assert.match(hero, /src="\/assets\/heroes\/mine-hero\.webp"/);
  assert.doesNotMatch(hero, /我的|个人信息/);
  assert.match(wxss, /\.mine-hero\s*\{[^}]*height:\s*196px/);
  assert.match(wxss, /\.mine-hero-fade\s*\{[^}]*linear-gradient/);
  const heroFile = path.join(__dirname, '../assets/heroes/mine-hero.webp');
  assert.ok(fs.statSync(heroFile).size < 80 * 1024);
  assert.equal(fs.readFileSync(heroFile).subarray(0, 4).toString('ascii'), 'RIFF');
});

test('mine follows the design section order and keeps every menu on an existing action', () => {
  const ordered = ['应用使用教程', '记录与提醒', '数据与参谋', '分享与关于', '账号管理'];
  assert.deepEqual(ordered.map(label => wxml.indexOf(label)).every((position, index, positions) => position >= 0 && (!index || position > positions[index - 1])), true);
  for (const handler of ['goGuide', 'goLedgerSettings', 'askSubs', 'syncNow', 'goAdvisorSettings', 'reviewLocalData', 'dataPrivacy', 'showTutorial', 'about', 'logout', 'cancelDeletion', 'reactivateAccount']) {
    assert.match(wxml, new RegExp('bindtap="' + handler + '"'));
  }
  assert.match(wxml, /open-type="share"/);
  assert.match(wxml, /bindtap="reviewSelectedSource"/);
  assert.match(wxml, /bindtap="syncNow"/);
  assert.doesNotMatch(wxml, /注销账号|15 天内可撤销|bindtap="requestDeletion"/);
});

test('mine local images and event bindings all resolve', () => {
  for (const match of wxml.matchAll(/src="(\/assets\/[^"]+)"/g)) {
    assert.equal(fs.existsSync(path.join(__dirname, '..', match[1])), true, match[1]);
  }
  const { page } = stateFixture();
  for (const match of wxml.matchAll(/\b(?:bind|catch|capture-bind|capture-catch):?([a-zA-Z]+)\s*=\s*"([^"{}]+)"/g)) {
    assert.equal(typeof page[match[2]], 'function', match[2]);
  }
});

test('mine does not copy prototype switches, fixed version, counts or timestamps', () => {
  assert.doesNotMatch(wxml, /v1\.4\.0|3 分钟|已开启 2 项|主动解读已开启|12月6日|导出我的数据|<switch|toggle/);
  assert.match(wxml, /\{\{subHint\}\}/);
  assert.match(wxml, /\{\{claimBadge\}\}/);
  assert.match(wxml, /sync\.state/);
  assert.match(wxml, /\{\{deletionHint\}\}/);
});

test('logged-in state exposes real reminder quota and the number of records awaiting ownership review', () => {
  const { page } = stateFixture({
    credits: { weather: 2, alert: 1, task: 3 },
    localSources: [{ key: 'legacy', plots: 1, seasons: 1, costs: 4, logs: 2 }]
  });
  assert.equal(page.data.canUse, true);
  assert.equal(page.data.isGuest, false);
  assert.equal(page.data.profileInitial, '种');
  assert.equal(page.data.subHint, '天气 2 · 预警 1 · 任务 3');
  assert.equal(page.data.claimBadge, '8 条待认领');
  assert.equal(page.data.localSources.length, 1);
});

test('guest and session-checking states stay distinct and never expose another account local sources', () => {
  const { page: guest } = stateFixture({ authenticated: false, localSources: [{ key: 'private', plots: 9 }] });
  assert.equal(guest.data.isGuest, true);
  assert.equal(guest.data.canUse, false);
  assert.equal(guest.data.localSources.length, 0);
  assert.equal(guest.data.claimHint, '登录后核对');
  const { page: checking } = stateFixture({ authenticated: false, sessionStatus: 'checking' });
  assert.equal(checking.data.sessionChecking, true);
  assert.equal(checking.data.isGuest, false);
});

test('closing lifecycle uses the stored deletion time and keeps revocation available', () => {
  const deletionScheduledAt = Date.now() + 5 * 86400000;
  const { page } = stateFixture({ authenticated: false, sessionStatus: 'closing', lifecycle: { status: 'closing', deletionScheduledAt } });
  assert.equal(page.data.accountLifecycle.status, 'closing');
  assert.equal(page.data.login.state, '注销处理中，可撤销');
  assert.equal(page.data.isGuest, false);
  assert.match(page.data.deletionHint, /到期；在此之前可撤销/);
  assert.match(wxml, /wx:if="\{\{accountLifecycle\.status === 'closing'\}\}"[\s\S]*?bindtap="cancelDeletion"/);
});

test('empty and unavailable claim states give feedback without reading protected local records', () => {
  const empty = stateFixture();
  empty.page.reviewLocalData();
  assert.deepEqual(empty.messages, ['没有待认领的本机数据']);
  const guest = stateFixture({ authenticated: false, localSources: [{ key: 'private', plots: 1 }] });
  guest.page.reviewLocalData();
  assert.deepEqual(guest.messages, ['请先登录，再确认数据归属']);
});

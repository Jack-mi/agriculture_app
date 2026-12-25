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
  const modals = [], navigations = [];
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
    wx: { getStorageSync() { return authenticated ? 'owner' : ''; }, showToast() {}, showModal(value) { modals.push(value); }, navigateTo(value) { navigations.push(value.url); } },
    getApp: () => ({ globalData: { cloudEnv: 'fixture', online: true } })
  }, { filename });
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch); }
  });
  page.onShow();
  return { page, messages, modals, navigations };
}

test('mine hero uses the optimized static text-free asset at the design height', () => {
  const hero = wxml.slice(wxml.indexOf('class="mine-hero"'), wxml.indexOf('class="mine-content"'));
  assert.match(hero, /src="\/assets\/heroes\/mine-hero\.jpg"/);
  assert.doesNotMatch(hero, /我的|个人信息/);
  assert.match(wxss, /\.mine-hero\s*\{[^}]*height:\s*196px/);
  assert.match(wxss, /\.mine-hero-fade\s*\{[^}]*linear-gradient/);
  assert.match(wxss, /\.mine-hero-fade\s*\{[^}]*var\(--paper\) 0%, rgba\(244,241,232,\.82\) 12%, rgba\(244,241,232,0\) 38%[^}]*var\(--paper\) 92%/);
  assert.match(wxss, /\.mine-content\s*\{[^}]*margin-top: -12rpx;[^}]*background: var\(--paper\)/);
  const heroFile = path.join(__dirname, '../assets/heroes/mine-hero.jpg');
  assert.ok(fs.statSync(heroFile).size < 80 * 1024);
  assert.equal(fs.readFileSync(heroFile).subarray(0, 3).toString('hex'), 'ffd8ff');
});

test('mine follows the design section order and keeps every menu on an existing action', () => {
  const ordered = ['应用使用教程', '记录与提醒', '分享与关于', '账号管理'];
  assert.deepEqual(ordered.map(label => wxml.indexOf(label)).every((position, index, positions) => position >= 0 && (!index || position > positions[index - 1])), true);
  for (const handler of ['goGuide', 'goTrash', 'askSubs', 'showTutorial', 'about', 'logout', 'cancelDeletion', 'reactivateAccount']) {
    assert.match(wxml, new RegExp('bindtap="' + handler + '"'));
  }
  assert.match(wxml, /open-type="share"/);
  assert.doesNotMatch(wxml, /注销账号|15 天内可撤销|bindtap="requestDeletion"/);
  assert.doesNotMatch(wxml, /数据与参谋|数据保存状态|本机待认领数据|数据与隐私|profile-sync/);
});

test('mine takes signed-in users straight to deleted records without exposing bookkeeping configuration', () => {
  assert.match(wxml, /wx:if="{{canUse}}" class="menu-section">\s*<view class="menu-section-title">记录与提醒<\/view>\s*<view class="menu-card">\s*<view class="menu-item" bindtap="goTrash"/);
  assert.match(wxml, /<view class="menu-label">回收站<\/view>/);
  assert.doesNotMatch(wxml, /记账设置|类型 \/ 键盘|goLedgerSettings/);
  const { page, navigations } = stateFixture();
  page.goTrash();
  assert.deepEqual(navigations, ['/subpackages/finance/trash/trash']);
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
  assert.match(wxml, /\{\{deletionHint\}\}/);
});

test('logged-in state exposes reminder quota without technical ownership counters', () => {
  const { page } = stateFixture({
    credits: { weather: 2, alert: 1, task: 3 },
    localSources: [{ key: 'legacy', plots: 1, seasons: 1, costs: 4, logs: 2 }]
  });
  assert.equal(page.data.canUse, true);
  assert.equal(page.data.isGuest, false);
  assert.equal(page.data.profileInitial, '种');
  assert.equal(page.data.subHint, '天气 2 · 预警 1 · 任务 3');
  assert.equal(page.data.claimBadge, undefined);
  assert.equal(page.data.localSources, undefined);
});

test('guest and session-checking states stay distinct and never expose another account local sources', () => {
  const { page: guest } = stateFixture({ authenticated: false, localSources: [{ key: 'private', plots: 9 }] });
  assert.equal(guest.data.isGuest, true);
  assert.equal(guest.data.canUse, false);
  assert.equal(guest.data.localSources, undefined);
  assert.equal(guest.data.claimHint, undefined);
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

test('about opens the independent privacy page only after explicit confirmation', () => {
  const { page, modals, navigations } = stateFixture();
  page.about();
  assert.equal(modals.length, 1);
  assert.equal(modals[0].confirmText, '隐私政策');
  modals[0].success({ cancel: true });
  assert.deepEqual(navigations, []);
  modals[0].success({ confirm: true });
  assert.deepEqual(navigations, ['/subpackages/legal/privacy']);
});

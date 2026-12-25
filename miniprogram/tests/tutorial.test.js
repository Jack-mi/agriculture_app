const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { createAccountDatabase } = require('./account-test-db');
const source = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));

function harness(owner = 'guest', saved = {}) {
  const memory = clone(saved), routes = [], listeners = [], timers = new Map(), pending = [];
  let generation = 0, timerId = 0, syncCalls = 0, current;
  const app = { globalData: {} };
  const auth = {
    state: () => ({ status: owner === 'guest' ? 'guest' : 'authenticated', openid: owner === 'guest' ? '' : owner, generation }),
    isAuthenticated: () => owner !== 'guest', canRestore: () => false,
    subscribe: listener => { listeners.push(listener); }
  };
  const wx = {
    getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = clone(value); },
    getWindowInfo: () => ({ windowWidth: 320, windowHeight: 640, safeArea: { top: 20, bottom: 600, left: 0, right: 320 } }),
    switchTab: options => { routes.push(options.url); pending.push(options); },
    navigateTo: options => { routes.push(options.url); pending.push(options); }
  };
  const module = { exports: {} };
  const requireStub = name => name === './auth.js' ? auth : name === './sync.js' ? { syncTutorial: () => { syncCalls++; return Promise.resolve(); } } : require(name);
  vm.runInNewContext(source('utils/tutorial.js'), { module, wx, require: requireStub, Date, getApp: () => app,
    setTimeout: callback => { timers.set(++timerId, callback); return timerId; }, clearTimeout: id => timers.delete(id) });
  const tutorial = module.exports;
  function page(route, rect = { left: 20, top: 100, width: 280, height: 100 }) {
    const definition = tutorial.decorate({ data: {} }, route, route === 'pages/index/index');
    return Object.assign({}, definition, { route, data: clone(definition.data), rect, popHeight: 250,
      setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback(); },
      createSelectorQuery() {
        const query = { select: selector => { this.selector = selector; return query; }, boundingClientRect: callback => { this.measure = callback; return query; }, exec: () => { if (!this.defer) this.measure(this.rect); } };
        return query;
      },
      selectComponent() { return { measure: callback => { this.popMeasure = callback; if (!this.deferPopover) callback({ height: this.popHeight }); } }; }
    });
  }
  function enter(page, ready = true) { current = page; page.onShow(); if (ready) page.onReady(); return page; }
  function arrive(page, successFirst = false) {
    const navigation = pending.shift();
    const previous = current;
    if (successFirst) navigation.success();
    previous.onHide();
    enter(page);
    if (!successFirst) navigation.success();
    if (previous.route === 'pages/chat/chat') previous.onUnload();
  }
  return { tutorial, memory, wx, app, auth, page, enter, arrive, routes, pending, timers,
    syncCalls: () => syncCalls,
    account(next) { owner = next; generation++; listeners.forEach(listener => listener()); },
    expire() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback()); }
  };
}

test('one current catalog drives guide and all registered real page anchors', () => {
  const { tutorial } = harness(), app = JSON.parse(source('app.json'));
  assert.equal(tutorial.VERSION, 3);
  assert.equal(tutorial.steps().length, 4);
  for (const step of tutorial.steps()) {
    const route = step.url.slice(1);
    assert.ok(app.pages.includes(route));
    assert.equal(step.method, app.tabBar.list.some(item => item.pagePath === route) ? 'switchTab' : 'navigateTo');
    const template = source(route + '.wxml') + (route.includes('/chat/') ? source('utils/advisor-template.wxml') : '');
    assert.ok(template.includes(step.selector.slice(1)), step.selector);
    assert.match(source(route + '.js'), /tutorial\.decorate/);
    assert.match(source(route + '.wxml'), /<coach-guide id="tutorial-coach"/);
    assert.equal(JSON.parse(source(route + '.json')).usingComponents['coach-guide'], '/components/coach-guide/coach-guide');
    assert.ok(step.details.length >= 3);
    assert.ok(step.image.endsWith('/step-' + step.id + '.jpg'));
    assert.ok(step.marker && step.caption);
  }
  assert.match(source('subpackages/guide/guide.js'), /steps: tutorial\.steps\(\)/);
  assert.match(source('subpackages/guide/guide.wxml'), /class="guide-image" src="\{\{item\.image\}\}"/);
  assert.doesNotMatch(source('subpackages/guide/guide.wxml'), /item\.details|item\.desc/);
  assert.doesNotMatch(source('pages/index/index.js') + source('pages/index/index.wxml'), /tutorialPreview/);
  const buttons = [...source('components/coach-guide/coach-guide.wxml').matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)];
  assert.deepEqual(buttons.map(match => match[2]), ['跳过', '下一步']);
  buttons.forEach(match => assert.doesNotMatch(match[1], /wx:if|wx:elif|disabled/));
  assert.match(source('components/coach-guide/coach-guide.wxss'), /#FCFBF5/);
  assert.match(source('components/coach-guide/coach-guide.wxss'), /#2E5B34/);
});

for (const owner of ['guest', 'account-a']) {
  test(owner + ': every page can skip on the first run, and replay remains available', () => {
    for (let target = 0; target < 4; target++) {
      const run = harness(owner);
      let page = run.enter(run.page('pages/index/index'));
      for (let index = 1; index <= target; index++) { page.onTutorialNext(); page = run.page(run.tutorial.steps()[index].url.slice(1)); run.arrive(page); }
      assert.equal(page.data.tutorialModel.index, target);
      assert.equal(page.data.tutorialModel.ready, true);
      page.onTutorialSkip();
      assert.equal(page.data.tutorialModel.visible, false);
      assert.equal(run.tutorial.read().tutorialVersionSeen, 3);
      assert.ok(run.tutorial.read().tutorialShownAt > 0);
      assert.equal(run.syncCalls(), owner === 'guest' ? 0 : 1);
      run.app.globalData.tutorialReplay = { owner, generation: run.auth.state().generation };
      const replay = run.enter(run.page('pages/index/index'));
      assert.equal(replay.data.tutorialModel.visible, true);
      replay.onTutorialSkip();
    }
  });
  test(owner + ': last next completes without login, and cross-page lifecycle waits for navigation', () => {
    const run = harness(owner);
    let page = run.enter(run.page('pages/index/index'));
    for (let index = 1; index < 4; index++) {
      page.onTutorialNext(); page.onTutorialNext();
      assert.equal(run.routes.length, index);
      assert.equal(run.tutorial.shouldShow(), true);
      page = run.page(run.tutorial.steps()[index].url.slice(1));
      run.arrive(page, index % 2 === 0);
      assert.equal(page.data.tutorialModel.ready, true);
    }
    page.onTutorialNext(); page.onTutorialNext();
    assert.equal(run.tutorial.shouldShow(), false);
    assert.deepEqual(run.routes, ['/pages/plots/plots', '/pages/chat/chat', '/pages/ledger/ledger']);
    assert.equal(run.pending.length, 0);
  });
}

test('device v2, cloud v2 and cloud zero all need v3; guest and accounts never migrate', () => {
  const run = harness('guest', { guyuji_tutorial_state_v1: { tutorialVersionSeen: 2, tutorialShownAt: 99 } });
  assert.equal(run.tutorial.shouldShow(), true);
  run.tutorial.markSeen();
  assert.equal(run.tutorial.completion(), null);
  run.account('a');
  assert.equal(run.tutorial.shouldShow(), true);
  run.tutorial.syncFromAccount({ openid: 'a', user: { tutorialVersionSeen: 2, tutorialShownAt: 99 } });
  assert.equal(run.tutorial.shouldShow(), true);
  assert.equal(run.tutorial.completion(), null);
  run.tutorial.markSeen();
  assert.ok(run.tutorial.read().tutorialShownAt > 99);
  run.account('b');
  run.tutorial.syncFromAccount({ openid: 'b', user: { tutorialVersionSeen: 0 } });
  assert.equal(run.tutorial.shouldShow(), true);
  assert.equal(run.tutorial.completion(), null);
  run.tutorial.syncFromAccount({ openid: 'a', user: { tutorialVersionSeen: 3 } });
  assert.equal(run.tutorial.shouldShow(), true);
  run.account('a');
  assert.equal(run.tutorial.shouldShow(), false);
});

test('offline pending completion belongs to this account and this reset only', () => {
  const run = harness('a');
  const user = { tutorialVersionSeen: 0, tutorialRequiredVersion: 3, tutorialResetAt: 100 };
  run.tutorial.syncFromAccount({ openid: 'a', user });
  run.tutorial.markSeen();
  run.tutorial.syncFromAccount({ openid: 'a', user });
  assert.equal(run.tutorial.completion().tutorialResetAt, 100);
  run.tutorial.syncFromAccount({ openid: 'a', user: { ...user, tutorialResetAt: 200 } });
  assert.equal(run.tutorial.completion(), null);
  assert.equal(run.tutorial.shouldShow(), true);
  run.tutorial.syncFromAccount({ openid: 'a', user });
  assert.equal(run.tutorial.shouldShow(), true);
  run.tutorial.markSeen();
  assert.equal(run.tutorial.completion().tutorialResetAt, 200);
  run.tutorial.syncFromAccount({ openid: 'a', user: { ...user, tutorialVersionSeen: 3, tutorialShownAt: 300, tutorialResetAt: 200 } });
  assert.equal(run.tutorial.completion(), null);
  assert.equal(run.tutorial.read().tutorialShownAt, 300);
});

test('future completion remains monotonic on replay but an explicit reset is authoritative', () => {
  const run = harness('a');
  run.tutorial.syncFromAccount({ openid: 'a', user: { tutorialVersionSeen: 5, tutorialShownAt: 100 } });
  run.tutorial.markSeen();
  assert.equal(run.tutorial.read().tutorialVersionSeen, 5);
  assert.equal(run.tutorial.read().tutorialShownAt, 100);
  assert.equal(run.tutorial.completion(), null);
  run.tutorial.syncFromAccount({ openid: 'a', user: { tutorialVersionSeen: 4, tutorialShownAt: 99 } });
  assert.equal(run.tutorial.read().tutorialVersionSeen, 5);
  run.tutorial.syncFromAccount({ openid: 'a', user: { tutorialVersionSeen: 0, tutorialRequiredVersion: 3, tutorialResetAt: 101 } });
  assert.equal(run.tutorial.shouldShow(), true);
  assert.equal(run.tutorial.completion(), null);
});

test('a new reset gate cancels an active tour and permits automatic restart in the same account generation', () => {
  for (const phase of ['visible', 'anchor', 'popover', 'navigation']) {
    const run = harness('a'), page = run.page('pages/index/index');
    run.tutorial.syncFromAccount({ openid: 'a', user: { tutorialVersionSeen: 2, tutorialShownAt: 99 } });
    page.defer = phase === 'anchor';
    page.deferPopover = phase === 'popover';
    run.enter(page);
    if (phase === 'navigation') page.onTutorialNext();
    const oldAnchor = page.measure, oldPopover = page.popMeasure;
    const oldNavigation = run.pending[0], oldTimers = [...run.timers.values()];
    const generation = run.auth.state().generation;
    const reset = { openid: 'a', user: { tutorialVersionSeen: 0, tutorialShownAt: 0, tutorialRequiredVersion: 3, tutorialResetAt: 100 } };
    run.tutorial.syncFromAccount(reset);
    assert.equal(page.data.tutorialModel.visible, false, phase);
    assert.equal(run.timers.size, 0, phase);
    assert.equal(run.tutorial.shouldShow(), true, phase);
    assert.equal(run.tutorial.completion(), null, phase);
    page.onTutorialSkip(); page.onTutorialNext();
    oldAnchor(page.rect);
    if (oldPopover) oldPopover({ height: 200 });
    if (oldNavigation) oldNavigation.success();
    oldTimers.forEach(callback => callback());
    assert.equal(page.data.tutorialModel.visible, false, phase);
    assert.equal(run.syncCalls(), 0, phase);
    page.defer = false; page.deferPopover = false;
    page.onHide(); page.onShow(); page.maybeStartTutorial();
    assert.equal(run.auth.state().generation, generation, phase);
    assert.equal(page.data.tutorialModel.ready, true, phase);
    assert.equal(page.data.tutorialModel.index, 0, phase);
    oldAnchor(page.rect);
    if (oldPopover) oldPopover({ height: 200 });
    if (oldNavigation) { oldNavigation.success(); oldNavigation.fail(); }
    oldTimers.forEach(callback => callback());
    assert.equal(page.data.tutorialModel.visible, true, phase);
    assert.equal(page.data.tutorialModel.ready, true, phase);
    assert.equal(page.data.tutorialModel.index, 0, phase);
    assert.equal(run.tutorial.shouldShow(), true, phase);
    assert.equal(run.tutorial.read().tutorialShownAt, 0, phase);
    assert.equal(run.tutorial.completion(), null, phase);
    assert.equal(run.syncCalls(), 0, phase);
    page.closeTutorial();
    run.tutorial.syncFromAccount(reset);
    page.onHide(); page.onShow(); page.maybeStartTutorial();
    assert.equal(page.data.tutorialModel.visible, false, phase);
  }
});

test('first ready waits for lifecycle; explicit guest replay works even with restorable login', () => {
  const run = harness(), page = run.enter(run.page('pages/index/index'), false);
  assert.equal(page.data.tutorialModel.visible, false);
  page.onReady(); page.onShow();
  assert.equal(page.data.tutorialModel.index, 0);
  assert.equal(page.data.tutorialModel.ready, true);
  page.onTutorialSkip(); page.onHide(); page.onShow();
  assert.equal(page.data.tutorialModel.visible, false);
  run.auth.canRestore = () => true;
  run.app.globalData.tutorialReplay = { owner: 'guest', generation: run.auth.state().generation };
  page.onShow();
  assert.equal(page.data.tutorialModel.ready, true);
  page.onTutorialSkip();
});

test('replay request is identity bound, clears failed navigation and cannot survive background or resize', () => {
  const run = harness('a');
  run.tutorial.markSeen(); run.tutorial.replay();
  assert.equal(run.routes[0], '/pages/index/index');
  run.pending.shift().fail();
  assert.equal(run.app.globalData.tutorialReplay, undefined);
  run.tutorial.replay(); run.account('b');
  const replacement = run.enter(run.page('pages/index/index'));
  assert.equal(run.app.globalData.tutorialReplay, undefined);
  assert.equal(replacement.data.tutorialModel.ready, true);
  replacement.onResize();
  assert.equal(replacement.data.tutorialModel.visible, false);
  assert.equal(run.tutorial.shouldShow(), true);
  run.tutorial.replay(); run.tutorial.background();
  assert.equal(run.app.globalData.tutorialReplay, undefined);
});

test('all real page definitions retain business lifecycle while coordinating the same tour', () => {
  const run = harness('a');
  const stubs = {
    '../../utils/tutorial.js': run.tutorial,
    '../../utils/startup-trace.js': { mark() {} },
    '../../utils/map-position.js': require('../utils/map-position.js'),
    '../../utils/home-weather.js': { start() {}, subscribe: () => () => {} },
    '../../utils/auth.js': run.auth,
    '../../utils/store.js': { plots: { all: () => [] } },
    '../../utils/advisor-runtime.js': { data: {}, onLoad() {}, onShow() {}, onHide() {}, onUnload() {} }
  };
  function realPage(route) {
    let definition;
    vm.runInNewContext(source(route + '.js'), { require: name => stubs[name] || {}, Page: value => { definition = value; }, wx: run.wx, setTimeout, clearTimeout });
    const page = run.page(route);
    Object.assign(page, definition, { route, data: clone(definition.data) });
    page.render = () => page.maybeStartTutorial();
    page.rememberPosition = () => {};
    return page;
  }
  run.auth.isAuthenticated = () => false;
  let page = run.enter(realPage('pages/index/index'));
  assert.equal(page.data.tutorialModel.ready, true);
  for (let index = 1; index < 4; index++) {
    page.onTutorialNext();
    page = realPage(run.tutorial.steps()[index].url.slice(1));
    run.arrive(page);
    assert.equal(page.data.tutorialModel.ready, true, page.route);
  }
  page.onTutorialNext();
  assert.equal(run.tutorial.read().tutorialVersionSeen, 3);
});

test('guest page auth keeps tour and guide browsing public but retains private write guards', () => {
  const module = { exports: {} }, pages = [], memory = {};
  const wx = { getStorageSync: key => memory[key], switchTab() { throw new Error('unexpected_login'); } };
  const globals = { module, wx, Date, setTimeout, clearTimeout, Page: value => pages.push(value), require: () => ({ authStart() {}, authEnd() {}, pageLifecycle() {} }) };
  vm.runInNewContext(source('utils/auth.js'), globals);
  const auth = module.exports;
  auth.installPages();
  for (const route of ['pages/index/index', 'pages/plots/plots', 'pages/chat/chat', 'pages/ledger/ledger', 'subpackages/guide/guide']) {
    for (const method of ['onLoad', 'onShow', 'onReady'].concat(route.includes('/guide/') ? ['go'] : ['maybeStartTutorial', 'onTutorialNext', 'onTutorialSkip'])) {
      assert.equal(auth.canBrowse(route, method), true, route + ':' + method);
      let called = 0;
      globals.Page({ data: {}, [method]() { called++; } });
      const page = pages.pop(); page.route = route; page.setData = () => {};
      page[method]();
      assert.equal(called, 1);
    }
  }
  assert.equal(auth.canBrowse('pages/chat/chat', 'confirmCard'), false);
  assert.equal(auth.canBrowse('pages/plots/plots', 'addPlot'), false);
});

test('missing, hidden, offscreen anchors and failed geometry close safely without completion', () => {
  for (const rect of [null, { left: 20, top: 100, width: 0, height: 10 }, { left: 20, top: 1000, width: 200, height: 80 }]) {
    const run = harness(), page = run.enter(run.page('pages/index/index', rect));
    assert.equal(page.data.tutorialModel.visible, false);
    assert.equal(run.tutorial.shouldShow(), true);
    assert.deepEqual(run.routes, []);
    page.maybeStartTutorial();
    assert.equal(page.data.tutorialModel.visible, false);
  }
  const run = harness(), page = run.page('pages/index/index');
  page.popHeight = 0; run.enter(page);
  assert.equal(page.data.tutorialModel.visible, false);
});

test('navigation failure, timeout, user exit, background and identity changes invalidate late work', () => {
  for (const failure of ['fail', 'timeout', 'exit', 'background', 'account']) {
    const run = harness(), page = run.enter(run.page('pages/index/index'));
    page.onTutorialNext();
    if (failure === 'fail') run.pending[0].fail();
    if (failure === 'timeout') run.expire();
    if (failure === 'exit') { const other = run.enter(run.page('pages/ledger/ledger')); other.onHide(); }
    if (failure === 'background') run.tutorial.background();
    if (failure === 'account') run.account('b');
    run.pending[0].success();
    assert.equal(page.data.tutorialModel.visible, false);
    assert.equal(run.tutorial.shouldShow(), true);
  }
  const run = harness(), page = run.page('pages/index/index');
  page.defer = true; run.enter(page); page.onHide();
  page.measure(page.rect);
  assert.equal(page.data.tutorialModel.visible, false);
  assert.equal(run.tutorial.shouldShow(), true);
  const pop = harness(), delayed = pop.page('pages/index/index');
  delayed.deferPopover = true; pop.enter(delayed); pop.account('b');
  delayed.popMeasure({ height: 200 });
  assert.equal(delayed.data.tutorialModel.visible, false);
});

test('shared coach buttons retain centered typography and height against ledger global button resets on all four pages', () => {
  const styles = source('components/coach-guide/coach-guide.wxss');
  const declarations = styles.match(/\.coach-button\s*\{([^}]+)\}/)[1];
  for (const expected of [
    /display:\s*flex\s*;/, /align-items:\s*center\s*;/, /justify-content:\s*center\s*;/,
    /height:\s*72rpx\s*;/, /min-height:\s*72rpx\s*;/, /padding:\s*0 12rpx\s*;/,
    /font:\s*500 27rpx\/1\.4[^;]+;/, /line-height:\s*1\.4\s*;/, /text-align:\s*center\s*;/
  ]) assert.match(declarations, expected);
  assert.match(source('pages/ledger/ledger.wxss'), /button\s*\{[^}]*font:\s*inherit;[^}]*line-height:\s*inherit;[^}]*text-align:\s*inherit;/);
  const buttons = [...source('components/coach-guide/coach-guide.wxml').matchAll(/<button\b[^>]*class="([^"]+)"[^>]*>([^<]+)<\/button>/g)];
  assert.equal(buttons.length, 2);
  buttons.forEach(button => assert.ok(button[1].split(/\s+/).includes('coach-button')));
  for (const step of harness().tutorial.steps()) {
    const route = step.url.slice(1);
    assert.match(source(route + '.wxml'), /<coach-guide id="tutorial-coach"/);
    assert.equal(JSON.parse(source(route + '.json')).usingComponents['coach-guide'], '/components/coach-guide/coach-guide');
  }
});

test('safe area, screenTop, narrow screen and long copy stay bounded with reachable fixed actions', () => {
  const { tutorial } = harness();
  const style = tutorial.layout({ left: -10, top: 400, width: 330, height: 60 }, 900, { windowWidth: 280, windowHeight: 520, screenTop: 40, safeArea: { top: 60, bottom: 540, left: 0, right: 280 } });
  assert.ok(style);
  assert.match(style.popoverStyle, /left:12px;right:12px;top:20px;max-height:480px/);
  assert.match(style.rectStyle, /left:12px/);
  assert.equal(tutorial.layout({ left: 0, top: 1, width: 100, height: 1 }, 200, { windowWidth: 100, windowHeight: 200 }), null);
  assert.match(source('components/coach-guide/coach-guide.wxss'), /coach-copy[^}]*overflow-y: auto/);
  assert.match(source('components/coach-guide/coach-guide.wxss'), /coach-actions[^}]*flex-shrink: 0/);
});

function loadLogin(openid, db) {
  const filename = path.join(__dirname, '../../cloudfunctions/login/index.js'), original = Module._load;
  Module._load = function (request, parent, main) {
    if (request === 'wx-server-sdk') return { init() {}, DYNAMIC_CURRENT_ENV: 'test', database: () => db, getWXContext: () => ({ OPENID: openid }) };
    return original.call(this, request, parent, main);
  };
  try { delete require.cache[require.resolve(filename)]; return require(filename).main; }
  finally { Module._load = original; }
}

test('server completion preserves legacy compatibility, auth, reset gate, transaction and idempotency', async () => {
  const db = createAccountDatabase(), login = loadLogin('tutorial-owner', db);
  const created = await login({ deviceId: 'device' });
  const session = { sessionToken: created.sessionToken, expectedOpenid: 'tutorial-owner', deviceId: 'device' };
  assert.equal(created.user.tutorialVersionSeen, 0);
  assert.equal((await login({ ...session, action: 'tutorial.complete', tutorialVersion: 2 })).user.tutorialVersionSeen, 2);
  const user = db.dump('users')[0], protectedVersion = user.version;
  await db.collection('users').doc(user._id).update({ data: { tutorialVersionSeen: 0, tutorialShownAt: 0, tutorialRequiredVersion: 3, tutorialResetAt: 100 } });
  assert.equal((await login({ ...session, action: 'tutorial.complete', tutorialVersion: 2 })).reason, 'tutorial_version_required');
  assert.equal((await login({ ...session, action: 'tutorial.complete', tutorialVersion: 3 })).reason, 'tutorial_reset_required');
  assert.equal((await login({ ...session, action: 'tutorial.complete', tutorialVersion: 3, tutorialResetAt: 99 })).reason, 'tutorial_reset_required');
  assert.equal(db.dump('users')[0].version, protectedVersion);
  const completed = await login({ ...session, action: 'tutorial.complete', tutorialVersion: 3, tutorialResetAt: 100 });
  assert.equal(completed.user.tutorialVersionSeen, 3);
  assert.equal(completed.user.tutorialRequiredVersion, 3);
  assert.equal(completed.user.tutorialResetAt, 100);
  assert.ok(completed.user.tutorialShownAt > 0);
  const repeated = await login({ ...session, action: 'tutorial.complete', tutorialVersion: 3, tutorialResetAt: 100 });
  assert.equal(repeated.user.tutorialShownAt, completed.user.tutorialShownAt);
  assert.equal(repeated.version, completed.version);
  assert.equal((await login({ ...session, action: 'tutorial.complete', tutorialVersion: 0 })).reason, 'badargs');
  assert.equal((await login({ action: 'tutorial.complete', tutorialVersion: 3 })).ok, false);
  await db.collection('users').doc(user._id).update({ data: { status: 'closing' } });
  assert.equal((await login({ ...session, action: 'tutorial.complete', tutorialVersion: 3, tutorialResetAt: 100 })).reason, 'account_closing');
});

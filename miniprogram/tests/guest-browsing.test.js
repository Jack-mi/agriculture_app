const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

function setup(saved = {}) {
  const memory = JSON.parse(JSON.stringify(saved));
  const state = { cloudCalls: [], routes: [], modals: [], definitions: [], pages: [], network: null, locationCalls: 0, map: null, badges: [] };
  const wx = {
    getStorageSync: key => memory[key] === undefined ? undefined : JSON.parse(JSON.stringify(memory[key])),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    removeStorageSync: key => { delete memory[key]; },
    showModal: options => {
      for (const field of ['confirmText', 'cancelText']) {
        if (options[field] && Array.from(options[field]).length > 4) {
          if (options.fail) options.fail({ errMsg: 'showModal:fail ' + field + ' length should not larger than 4 Chinese characters' });
          return;
        }
      }
      state.modals.push(options);
    },
    showToast() {},
    showLoading() {},
    hideLoading() {},
    switchTab: options => { state.routes.push({ method: 'switchTab', url: options.url }); if (options.success) options.success(); },
    navigateTo: options => { state.routes.push({ method: 'navigateTo', url: options.url }); if (options.success) options.success(); },
    navigateBack: options => { state.routes.push({ method: 'navigateBack' }); if (options && options.success) options.success(); },
    reLaunch: options => { state.routes.push({ method: 'reLaunch', url: options.url }); },
    getNetworkType: options => options.success({ networkType: 'wifi' }),
    getLocation: options => { state.locationCalls++;options.fail({ errMsg: 'getLocation:fail auth deny' }); },
    chooseLocation: options => { state.map = options; },
    onNetworkStatusChange: callback => { state.network = callback; },
    stopPullDownRefresh() {},
    setTabBarBadge: options => state.badges.push(['set', options.text]),
    removeTabBarBadge: options => state.badges.push(['remove', options.index]),
    cloud: {
      init() {},
      async callFunction(options) {
        state.cloudCalls.push(options);
        if (state.loginError && options.name === 'login') return { result: { ok: false, reason: state.loginError } };
        return { result: { ok: true, openid: 'one', accountStatus: 'active', sessionToken: 'a'.repeat(64), serverTime: Date.now(), expiresAt: Date.now() + 86400000, version: 1, user: {} } };
      }
    }
  };
  const modules = {};
  let app;
  const context = vm.createContext({
    wx, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    getCurrentPages: () => state.pages,
    getApp: () => app || { globalData: { online: true, cloudEnv: 'test' } },
    requirePlugin: () => state.voicePlugin || null,
    Page: value => { state.definitions.push(value); },
    App: value => { app = value; }
  });
  function load(filename) {
    const resolved = path.resolve(__dirname, '..', filename);
    if (modules[resolved]) return modules[resolved].exports;
    const module = { exports: {} };
    modules[resolved] = module;
    const requireNative = Module.createRequire(resolved);
    const localRequire = name => {
      if (!name.startsWith('.')) return requireNative(name);
      const target = requireNative.resolve(name);
      if (target.endsWith('.json')) return JSON.parse(fs.readFileSync(target, 'utf8'));
      return load(path.relative(path.resolve(__dirname, '..'), target));
    };
    const source = fs.readFileSync(resolved, 'utf8');
    const execute = vm.runInContext('(function(require, module, exports) {' + source + '\n})', context, { filename: resolved });
    execute(localRequire, module, module.exports);
    return module.exports;
  }
  const FINANCE_PAGES = new Set(['report', 'stock', 'recurring', 'tags', 'trash', 'funds', 'budget', 'keypanel', 'balance', 'ledger-settings']);
  function page(name, query = {}) {
    const route = name === 'plot-edit'
      ? 'subpackages/plot/edit'
      : name === 'guide'
        ? 'subpackages/guide/guide'
        : FINANCE_PAGES.has(name)
          ? 'subpackages/finance/' + name + '/' + name
          : 'pages/' + name + '/' + name;
    load(route + '.js');
    const definition = state.definitions.at(-1);
    const instance = Object.assign({}, definition, {
      route,
      data: JSON.parse(JSON.stringify(definition.data || {})),
      setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback(); }
    });
    state.pages = [instance];
    instance.onLoad(query);
    if (instance.onShow) instance.onShow();
    return instance;
  }
  const auth = load('utils/auth.js');
  auth.installCloud(); auth.installPages();
  return { memory, state, auth, load, page, launch() { load('app.js'); app.onLaunch(); app.onShow(); return app; } };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('first launch requests current location but foreground and network recovery never log in or create guest records', async () => {
  const harness = setup({ guyuji_openid: 'old-cached-identity' });
  harness.launch();
  harness.state.network({ isConnected: true });
  await tick();
  assert.equal(harness.auth.state().status, 'guest');
  assert.equal(harness.state.locationCalls, 1);
  assert.equal(harness.state.cloudCalls.length, 0);
  assert.equal(harness.state.routes.length, 0);
  assert.equal(harness.state.modals.length, 0);
  assert.equal(harness.memory.guyuji_device_v1, undefined);
  assert.equal(harness.memory.guyuji_db_v1, undefined);
});

test('public current-location forecast is the only guest cloud access and cannot carry private fields', async () => {
  const harness = setup();
  await harness.auth.publicForecast({ lat: 31, lng: 121, coordinateSystem: 'wgs84', plotId: 'must-not-send' });
  const call = harness.state.cloudCalls.at(-1);
  assert.equal(call.name, 'weatherForecast');
  assert.deepEqual(JSON.parse(JSON.stringify(call.data)), { mode: 'current_location', lat: 31, lng: 121, coordinateSystem: 'wgs84' });
  assert.equal(harness.auth.state().status, 'guest');
  assert.deepEqual(harness.memory, {});
  await assert.rejects(harness.auth.publicForecast({ lat: NaN, lng: 121 }), /badargs/);
  await assert.rejects(harness.auth.call({ name: 'userRecords', data: { action: 'list' } }), /noauth/);
  assert.equal(harness.state.cloudCalls.length, 1);
});
test('cancelled map after account change settles the old operation instead of hanging',async()=>{
  const harness=setup(),weather=harness.load('utils/home-weather.js');
  const pending=weather.choose();assert.ok(harness.state.map);
  await harness.auth.login({reconnect:true});
  harness.state.map.fail({errMsg:'chooseLocation:fail cancel'});
  await pending;
  assert.equal(weather.state().status,'locationFailed');
  assert.equal(harness.state.cloudCalls.filter(call=>call.name==='weatherForecast').length,0);
});

test('all browsing pages load real empty views without login, cloud calls or local writes', async () => {
  for (const name of ['index', 'ledger', 'plots', 'mine', 'chat', 'report', 'stock', 'budget', 'funds', 'balance', 'recurring', 'tags', 'ledger-settings', 'keypanel', 'trash']) {
    const harness = setup();
    harness.page(name);
    await tick();
    assert.equal(harness.state.routes.length, 0, name);
    assert.equal(harness.state.modals.length, 0, name);
    assert.equal(harness.state.cloudCalls.length, 0, name);
    assert.deepEqual(harness.memory, {}, name);
  }
});

test('guest can open the report debt segment without login, cloud calls or local writes', async () => {
  for (const query of [{ view: 'debt' }, { view: 'debt', dir: 'out' }, { view: 'debt', range: encodeURIComponent(JSON.stringify({ mode: 'all' })) }]) {
    const harness = setup();
    const report = harness.page('report', query);
    await tick();
    assert.equal(report.data.view, 'debt', JSON.stringify(query));
    assert.equal(report.data.guest, true);
    assert.equal(harness.state.routes.length, 0);
    assert.equal(harness.state.modals.length, 0);
    assert.equal(harness.state.cloudCalls.length, 0);
    assert.deepEqual(harness.memory, {});
  }
  // 浏览类操作：切换分段、切换还没收到 / 还没付、关闭弹层，都不该要求登录
  const harness = setup();
  const report = harness.page('report');
  await tick();
  assert.equal(report.data.view, 'report');
  report.setView({ currentTarget: { dataset: { view: 'debt' } } });
  assert.equal(report.data.view, 'debt');
  report.setDebtTab({ currentTarget: { dataset: { k: 'out' } } });
  assert.equal(report.data.debtTab, 'out');
  report.closeSheet();
  report.goDebt({ currentTarget: { dataset: { dir: 'in' } } });
  assert.equal(report.data.debtTab, 'in');
  report.setView({ currentTarget: { dataset: { view: 'report' } } });
  assert.equal(report.data.view, 'report');
  assert.equal(harness.state.routes.length, 0);
  assert.equal(harness.state.cloudCalls.length, 0);
  assert.deepEqual(harness.memory, {});
});

test('guest cannot settle, add or open a debt from the report segment without login', async () => {
  // 欠款并入报表页后，写操作与业务操作必须和原欠款页一样要求登录
  const harness = setup();
  const report = harness.page('report', { view: 'debt' });
  await tick();
  assert.equal(report.data.view, 'debt');
  const event = dataset => ({ currentTarget: { dataset } });
  const guarded = [
    ['openDetail', [event({ id: 'c1' })]],
    ['doSettle', []],
    ['addDebt', []],
    ['urge', []],
    ['pickAccount', [event({ k: 'cash' })]],
    ['goCost', [event({ id: 'c1' })]]
  ];
  for (const [method, args] of guarded) {
    const before = harness.state.routes.length;
    report[method](...args);
    assert.equal(harness.state.routes.length, before + 1, method + ' 应当被导向登录');
    assert.match(harness.state.routes.at(-1).url, /pages\/mine\/mine/, method);
  }
  assert.equal(report.data.sheet, '');
  assert.equal(report.data.detail, null);
  assert.equal(harness.state.cloudCalls.length, 0);
  assert.deepEqual(harness.memory, {});
});

test('guest sees one labeled sample day without writing it, then login opens add plot', async () => {
  const harness = setup();
  const sample = harness.load('utils/guest-sample.js');
  const home = harness.page('index');
  assert.equal(home.data.guest, true);
  assert.equal(home.data.sample.plot, sample.plot);
  assert.equal(home.data.sampleOpen, false);
  home.peekSample();
  assert.equal(home.data.sampleOpen, true);
  const chat = harness.page('chat');
  assert.equal(chat.data.msgs[0].text, sample.ask);
  assert.equal(chat.data.msgs[1].text, sample.answer);
  assert.equal(chat.data.msgs.every(message => message.sample), true);
  chat.onUnload();
  assert.equal(harness.load('utils/store.js').db().plots.length, 0);
  assert.equal(JSON.stringify(harness.memory).includes(sample.plot), false);
  home.startMine();
  const mine = harness.page('mine');
  assert.equal(harness.state.modals.at(-1).confirmText, '同意登录');
  harness.state.modals.at(-1).success({ confirm: true });
  await tick();
  assert.equal(harness.auth.isAuthenticated(), true);
  harness.state.routes.length = 0;
  harness.auth.restoreRoute();
  assert.equal(harness.state.routes.at(-1).url, '/subpackages/plot/boundary');
  assert.equal(harness.load('utils/store.js').db().plots.length, 0);
});

test('guest list filters, calendars and AI composer remain browseable', () => {
  const harness = setup();
  const ledger = harness.page('ledger');
  ledger.setView({ currentTarget: { dataset: { v: 'cal' } } });
  ledger.onQ({ detail: { value: '化肥' } });
  ledger.onSearch();
  ledger.openFilter(); ledger.fClear(); ledger.fApply(); ledger.weekNext();
  assert.equal(ledger.data.view, 'cal');
  const chat = harness.page('chat');
  chat.onInput({ detail: { value: '帮我记一笔' } });
  chat.toggleType();
  assert.equal(chat.data.text, '帮我记一笔');
  assert.equal(harness.state.routes.length, 0);
  assert.equal(harness.state.cloudCalls.length, 0);
});

test('guest can open the shared inventory from plots without logging in', () => {
  const harness = setup();
  const plots = harness.page('plots');
  plots.goStock();
  assert.equal(harness.state.routes.at(-1).url, '/subpackages/finance/stock/stock');
  assert.equal(harness.state.cloudCalls.length, 0);
});

test('attaching the home advisor does not prompt guests, while adding a plot asks for login', () => {
  const harness = setup();
  const home = harness.page('index');
  assert.equal(home.onHomeKeyboard, undefined);
  assert.equal(home.data.homeKeyboard, undefined);
  assert.deepEqual(harness.state.routes, []);
  home.homeCapability({ currentTarget: { dataset: { intent: 'plotAdd' } } });
  assert.deepEqual(harness.state.routes, [{ method: 'switchTab', url: '/pages/mine/mine' }]);
  assert.equal(harness.state.cloudCalls.length, 0);
  assert.equal(harness.state.modals.length, 0);
});

test('home does not redraw the native tab badge when the task count is unchanged', () => {
  const harness = setup();
  const home = harness.page('index');
  const calls = harness.state.badges.length;
  home.render();
  home.render();
  assert.equal(harness.state.badges.length, calls);
});

test('guest opens the guide from home and returns without a login redirect', () => {
  const harness = setup();
  const home = harness.page('index');
  home.openGuide();
  assert.deepEqual(harness.state.routes.at(-1), { method: 'navigateTo', url: '/subpackages/guide/guide' });
  const guide = harness.page('guide');
  assert.equal(guide.data.steps.length, 4);
  const destinations = [
    ['switchTab', '/pages/index/index'],
    ['switchTab', '/pages/plots/plots'],
    ['navigateTo', '/pages/chat/chat'],
    ['switchTab', '/pages/ledger/ledger']
  ];
  guide.data.steps.forEach((step, index) => {
    guide.go({ currentTarget: { dataset: { id: step.id } } });
    assert.deepEqual(harness.state.routes.at(-1), { method: destinations[index][0], url: destinations[index][1] });
  });
  guide.back();
  assert.deepEqual(harness.state.routes.at(-1), { method: 'navigateBack' });
  assert.equal(harness.state.routes.some(route => route.url === '/pages/mine/mine'), false);
  assert.equal(harness.state.modals.length, 0);
  assert.equal(harness.state.cloudCalls.length, 0);
});

test('guest can expand real setup guidance and start plot creation through the insight primary action', async () => {
  const harness = setup();
  const home = harness.page('index');
  home.toggleHomeInsight();
  assert.equal(home.data.homeInsightEvidenceOpen, true);
  assert.equal(home.data.homeInsight.sample, false);
  assert.match(home.data.homeInsight.evidence[0].text, /先添加地块和作物/);
  assert.equal(harness.state.routes.length, 0);
  home.homeInsightPrimary();
  const mine = harness.page('mine');
  assert.equal(harness.state.modals.at(-1).confirmText, '同意登录');
  harness.state.modals.at(-1).success({ confirm: true });
  await tick();
  assert.equal(harness.auth.isAuthenticated(), true);
  harness.state.routes.length = 0;
  harness.auth.restoreRoute();
  assert.equal(harness.state.routes.at(-1).url, '/subpackages/plot/boundary');
});

test('guest can scroll homepage, open history drawer, and browse all four capability cards without login', () => {
  const harness = setup();
  const home = harness.page('index');
  const openedIntents = [];
  const previewKeys = [];
  home.selectComponent = () => ({
    openHomeIntent: intent => openedIntents.push(intent),
    showGuestPreview: key => previewKeys.push(key)
  });

  // Scrolling the homepage context must NEVER trigger a login redirect or modal
  home.onHomeContextScroll({ detail: { scrollTop: 180 } });
  home.onAdvisorScrollAnchor({ detail: { target: 'work' } });
  assert.deepEqual(harness.state.routes, []);
  assert.equal(harness.state.modals.length, 0);

  // Opening and browsing sample history drawer stays guest-safe
  home.openHomeHistory();
  assert.equal(home.data.homeHistoryOpen, true);
  assert.equal(home.data.homeHistoryGroups.length, 1);
  home.selectHomeHistorySession({ currentTarget: { dataset: { key: 'guest-sample-cost' } } });
  assert.equal(home.data.homeHistoryOpen, false);
  assert.deepEqual(previewKeys, ['guest-sample-cost']);

  // Browsing all 4 homepage capability cards opens preview cards with 0 login redirects
  for (const intent of ['photo', 'log', 'cost', 'ask']) {
    home.homeCapability({ currentTarget: { dataset: { intent } } });
  }
  assert.deepEqual(openedIntents, ['photo', 'log', 'cost', 'ask']);
  assert.deepEqual(harness.state.routes, []);
  assert.equal(harness.state.modals.length, 0);
  assert.equal(harness.state.cloudCalls.length, 0);
  assert.deepEqual(harness.memory, {});

  // Plot creation and advisor memory settings still explicitly request login
  for (const intent of ['plotAdd', 'advisor']) {
    const gated = setup();
    const gatedHome = gated.page('index');
    gatedHome.selectComponent = () => assert.fail('guest must not touch the authenticated composer for ' + intent);
    gatedHome.homeCapability({ currentTarget: { dataset: { intent } } });
    assert.deepEqual(gated.state.routes, [{ method: 'switchTab', url: '/pages/mine/mine' }]);
    assert.equal(gated.state.cloudCalls.length, 0);
  }
  home.goAdvisorMemory();
  assert.deepEqual(harness.state.routes, [{ method: 'switchTab', url: '/pages/mine/mine' }]);
});

test('authenticated home routes the first three cards into the inline collect surface', async () => {
  const harness = setup();
  await harness.auth.login({ reconnect: true });
  const home = harness.page('index');
  const calls = [];
  home.selectComponent = () => ({ openHomeIntent: intent => calls.push(intent) });
  for (const intent of ['plotAdd', 'log', 'cost', 'advisor']) home.homeCapability({ currentTarget: { dataset: { intent } } });
  assert.deepEqual(calls, ['plotAdd', 'log', 'cost', 'advisor']);
  assert.deepEqual(harness.state.routes, []);
});

test('guest standalone drafts persist in memory across scope changes and return without logging in', () => {
  const harness = setup();
  const context = { sourcePage: 'index', ledgerRange: { filter: { currentGrowing: true }, version: 1 } };
  const first = harness.page('chat', { context: encodeURIComponent(JSON.stringify(context)) });
  first.onInput({ detail: { value: '先写着，未发送' } });
  assert.equal(harness.auth.canBrowse('pages/chat/chat', 'chooseScope'), true);
  first.returnToday();
  first.onUnload();
  const next = harness.page('chat', { context: encodeURIComponent(JSON.stringify(context)) });
  assert.equal(next.data.text, '先写着，未发送');
  assert.equal(next.data.contextLabel, '全部在种季');
  assert.equal(harness.state.routes.filter(item => item.url === '/pages/mine/mine').length, 0);
  assert.equal(harness.state.cloudCalls.length, 0);
  assert.deepEqual(harness.memory, {});
  next.onUnload();
});

test('AI requests, capture, bookkeeping and every business editor are gated before side effects', () => {
  for (const [name, method] of [
    ['index', 'addCost'], ['index', 'addLog'], ['index', 'addPlot'], ['index', 'newSeason'],
    ['ledger', 'addCost'], ['ledger', 'goCatchup'], ['plots', 'addPlot'],
    ['chat', 'sendText'], ['chat', 'tapPrompt'], ['chat', 'holdStart'], ['chat', 'photo'], ['chat', 'confirm'],
    ['stock', 'initStock'], ['stock', 'openMove'], ['stock', 'save'],
    ['funds', 'add'], ['funds', 'save'], ['budget', 'save'], ['recurring', 'openNew'],
    ['tags', 'addCost'], ['tags', 'toggleLogStock'], ['keypanel', 'pickPreset'], ['trash', 'empty']
  ]) {
    const harness = setup();
    const page = harness.page(name);
    page[method]({ currentTarget: { dataset: {} }, detail: {} });
    assert.equal(harness.state.routes.at(-1).url, '/pages/mine/mine', name + '.' + method);
    assert.equal(harness.state.cloudCalls.length, 0, name + '.' + method);
    assert.deepEqual(harness.memory, {}, name + '.' + method);
  }
  for (const name of ['plot-edit', 'cost-edit', 'log-edit', 'season-new', 'harvest', 'profile-setup', 'season', 'task', 'alert']) {
    const harness = setup();
    harness.page(name, { id: 'private' });
    assert.equal(harness.state.routes.at(-1).url, '/pages/mine/mine', name);
    assert.equal(harness.state.cloudCalls.length, 0, name);
    assert.deepEqual(harness.memory, {}, name);
  }
});

test('action opens login once, cancellation retains browsing and clears old destination', async () => {
  const harness = setup();
  harness.page('ledger').addCost();
  const mine = harness.page('mine');
  assert.equal(harness.state.modals.length, 1);
  assert.equal(harness.state.modals[0].cancelText, '暂不登录');
  harness.state.modals[0].success({ cancel: true });
  mine.continueBrowsing();
  assert.equal(harness.state.routes.at(-1).url, '/pages/index/index');
  assert.equal(harness.state.cloudCalls.length, 0);
  await harness.auth.login({ reconnect: true });
  harness.state.routes.length = 0;
  harness.auth.restoreRoute();
  assert.equal(harness.state.routes.length, 0);
});

test('mine login uses native-valid labels and all guest business entry points can reopen the consent dialog', () => {
  for (const [name, method] of [['index', 'addCost'], ['index', 'addPlot'], ['ledger', 'addCost'], ['chat', 'sendText']]) {
    const harness = setup();
    harness.page(name)[method]();
    const mine = harness.page('mine');
    assert.equal(harness.state.modals.length, 1, name + '.' + method);
    const dialog = harness.state.modals[0];
    assert.equal(dialog.confirmText, '同意登录');
    assert.ok(Array.from(dialog.cancelText).length <= 4);
    dialog.success({ cancel: true });
    mine.relogin();
    assert.equal(harness.state.modals.length, 2);
    assert.equal(harness.state.cloudCalls.length, 0);
  }
});

test('explicit login persists consent and restores a private deep link only after login', async () => {
  const harness = setup();
  harness.page('cost-edit', { id: 'receipt', note: '田&地' });
  const mine = harness.page('mine');
  assert.equal(harness.state.cloudCalls.length, 0);
  harness.state.modals[0].success({ confirm: true });
  await tick();
  assert.equal(harness.memory.guyuji_login_consent_v1, 1);
  assert.equal(harness.auth.isAuthenticated(), true);
  assert.equal(mine._loggingIn, false);
  harness.auth.restoreRoute();
  const destination = harness.state.routes.find(route => route.url.includes('/pages/cost-edit/cost-edit?'));
  assert.ok(destination);
  assert.match(destination.url, /id=receipt/);
  assert.match(destination.url, /note=%E7%94%B0%26%E5%9C%B0/);
});

test('logout masks all private, old guest and legacy data without modifying their storage', async () => {
  const privateData = { _ledgerVersion: 2, accounts: { one: { _owner: 'one', plots: [{ id: 'private' }], costs: [{ id: 'secret' }] } }, guest: { plots: [{ id: 'old-guest' }] }, legacy: { plots: [{ id: 'old-legacy' }] }, archives: [] };
  const harness = setup({ guyuji_db_v1: privateData });
  const store = harness.load('utils/store.js');
  const baseline = JSON.stringify(harness.memory.guyuji_db_v1);
  assert.equal(store.db().plots.length, 0);
  assert.throws(() => store.plots.save({ id: 'forbidden' }), /noauth/);
  assert.throws(() => harness.load('utils/pref.js').set({ vibrate: false }), /noauth/);
  await assert.rejects(harness.auth.call({ name: 'advisorAgent', data: {} }), /noauth/);
  await harness.auth.login({ reconnect: true });
  assert.equal(store.db().plots[0].id, 'private');
  harness.auth.logout();
  assert.equal(store.db().plots.length, 0);
  assert.equal(store.db().costs.length, 0);
  assert.equal(store.outbox().length, 0);
  assert.equal(JSON.stringify(harness.memory.guyuji_db_v1), baseline);
  assert.equal(await harness.auth.login(), null);
});

test('late guest page writes cannot change a logged-in view or revive a logged-out account', async () => {
  const harness = setup();
  const page = harness.page('ledger');
  const staleWrite = page.setData;
  await harness.auth.login({ reconnect: true });
  staleWrite({ q: 'late guest' });
  assert.equal(page.data.q, '');
  page.onShow();
  assert.equal(harness.state.routes.at(-1).method, 'reLaunch');
  staleWrite({ q: 'late guest after refresh' });
  assert.equal(page.data.q, '');
  harness.auth.logout();
  staleWrite({ q: 'private data' });
  assert.equal(page.data.q, '');
});

test('startup restored authentication replaces the tokenless guest view even within the same generation', async () => {
  const harness = setup({ guyuji_login_consent_v1: 1 });
  harness.launch();
  const context = { sourcePage: 'index', ledgerRange: { filter: { currentGrowing: true }, version: 1 } };
  const query = { context: encodeURIComponent(JSON.stringify(context)) };
  const page = harness.page('chat', query);
  assert.equal(page._authSnapshot.token, '');
  page.onInput({ detail: { value: 'guest must not be claimed' } });
  const staleWrite = page.setData;
  await tick();
  assert.equal(harness.auth.state().status, 'authenticated');
  const url = harness.state.routes.at(-1).url;
  assert.ok(url.startsWith('/pages/chat/chat?context='));
  const received = JSON.parse(decodeURIComponent(url.split('?context=')[1]));
  assert.equal(received.sourcePage, 'index');
  assert.equal(received.ledgerRange.filter.currentGrowing, true);
  assert.equal(harness.state.routes.filter(item => item.method === 'reLaunch' && item.url.startsWith('/pages/chat/chat')).length, 1);
  staleWrite({ text: 'old guest callback' });
  assert.notEqual(page.data.text, 'old guest callback');
  page.onUnload();
  const signedIn = harness.page('chat', query);
  assert.equal(signedIn.data.text, '');
});

test('previous explicit consent restores login, but manual logout suppresses startup restore', async () => {
  const harness = setup({ guyuji_login_consent_v1: 1 });
  harness.launch();
  await tick();
  assert.equal(harness.auth.isAuthenticated(), true);
  assert.equal(harness.state.cloudCalls.filter(call => call.name === 'login').length, 1);
  assert.equal(harness.state.modals.length, 0);
  const loggedOut = setup({ guyuji_login_consent_v1: 1, guyuji_manual_logout_v1: 1 });
  loggedOut.launch();
  await tick();
  assert.equal(loggedOut.state.cloudCalls.length, 0);
  assert.equal(loggedOut.auth.isAuthenticated(), false);
});

test('logout clears the visible account and returns protected editors to guest browsing', async () => {
  for (const name of ['ledger', 'cost-edit']) {
    const harness = setup();
    const app = harness.launch();
    await harness.auth.login({ reconnect: true });
    const page = harness.page(name);
    page.setData({ q: 'private input', note: 'private note' });
    harness.auth.logout();
    assert.equal(page._closed, true);
    assert.notEqual(page.data.note, 'private note');
    assert.equal(harness.state.routes.at(-1).url, name === 'ledger' ? '/pages/ledger/ledger' : '/pages/index/index');
    assert.equal(app._syncTimer, undefined);
  }
});

test('login failure stays browseable, sets no consent and does not resume silently', async () => {
  const harness = setup();
  harness.state.loginError = 'badargs';
  const mine = harness.page('mine');
  mine.relogin();
  harness.state.modals.at(-1).success({ confirm: true });
  await tick();
  assert.equal(harness.auth.state().status, 'error');
  assert.equal(mine._loggingIn, false);
  mine.continueBrowsing();
  assert.equal(harness.auth.canRestore(), false);
  const ledger = harness.page('ledger');
  ledger.openFilter(); ledger.closeSheet();
  assert.equal(harness.memory.guyuji_login_consent_v1, undefined);
  const calls = harness.state.cloudCalls.length;
  assert.equal(await harness.auth.login(), null);
  assert.equal(harness.state.cloudCalls.length, calls);
});

test('stopping voice on logout cannot submit or prompt login from a stale recording', async () => {
  const harness = setup();
  harness.launch();
  let stops = 0;
  const recorder = { stop() { stops++; this.onStop({ result: '帮我记账' }); } };
  harness.state.voicePlugin = { getRecordRecognitionManager: () => recorder };
  await harness.auth.login({ reconnect: true });
  harness.page('chat');
  await tick();
  const modals = harness.state.modals.length;
  const calls = harness.state.cloudCalls.length;
  harness.auth.logout();
  assert.equal(stops, 1);
  assert.equal(harness.state.modals.length, modals);
  assert.equal(harness.state.cloudCalls.slice(calls).filter(call => call.name !== 'login').length, 0);
  assert.equal(harness.auth.consumeLoginRequest(), false);
  assert.equal(harness.state.routes.at(-1).url, '/pages/chat/chat');
});

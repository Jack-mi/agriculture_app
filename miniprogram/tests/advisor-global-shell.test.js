'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { authenticate, clientFixture } = require('./account-test-db');

clientFixture();
const auth = require('../utils/auth');
const store = require('../utils/store');
const chatlog = require('../utils/chatlog');
const homeSessions = require('../utils/home-sessions');
const advisorHub = require('../utils/advisor-hub');
const advisorWidgets = require('../utils/advisor-widgets');
const runtime = require('../utils/advisor-runtime');
const voiceConsent = require('../utils/voice-consent');
const U = require('../utils/util');

let memory = {};
let toasts = [];
let routes = [];
let cloudCalls = [];

function reset(openid = 'farmer_c1') {
  memory = {};
  toasts = [];
  routes = [];
  cloudCalls = [];
  global.wx = {
    getStorageSync: key => (memory[key] === undefined ? '' : JSON.parse(JSON.stringify(memory[key]))),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    removeStorageSync: key => { delete memory[key]; },
    showToast: opts => toasts.push(opts),
    showModal: opts => { if (opts && opts.success) opts.success({ confirm: false }); },
    navigateTo: opts => routes.push({ method: 'navigateTo', url: opts.url }),
    switchTab: opts => routes.push({ method: 'switchTab', url: opts.url }),
    getWindowInfo: () => ({ statusBarHeight: 44, windowHeight: 844 }),
    getMenuButtonBoundingClientRect: () => ({ bottom: 80 }),
    cloud: {
      callFunction: async opts => {
        cloudCalls.push(opts);
        return { result: { ok: true, acceptedIds: (opts.data && opts.data.messages || []).map(m => m.id), items: [] } };
      }
    }
  };
  advisorHub._resetForTest();
  if (openid) {
    authenticate(openid);
    store.replaceAll({ _owner: openid });
  } else {
    auth.logout();
    memory = {};
  }
}

function makePanel(ctx, extras = {}) {
  const data = Object.assign(JSON.parse(JSON.stringify(runtime.data)), {
    mode: extras.mode || 'stream',
    page: extras.page || 'chat',
    embedded: extras.embedded !== undefined ? extras.embedded : true
  });
  const panel = Object.assign({}, runtime, {
    embedded: extras.embedded !== undefined ? extras.embedded : true,
    ctx: ctx || { sourcePage: 'index', originScene: 'home', scopeType: 'allPlots', homeConversation: true, threadKey: advisorHub.MAIN_THREAD_KEY },
    data,
    history: [],
    cards: {},
    _account: wx.getStorageSync('guyuji_openid') || '',
    _closed: false,
    _sessionGeneration: 1,
    _events: []
  });
  panel.setData = patch => { Object.assign(panel.data, patch); };
  panel.triggerEvent = (name, detail) => { panel._events.push({ name, detail }); };
  panel.requireLogin = () => auth.isAuthenticated();
  panel.saveDraft = () => {};
  panel.startThinkTimer = () => {};
  panel.stopThinkTimer = () => {};
  panel.startProgressPoll = () => {};
  panel.stopProgressPoll = () => {};
  panel.startPendingPoll = reqId => { panel._polledReqId = reqId; };
  panel.stopPendingPoll = () => {};
  return panel;
}

test('advisor-hub defaults fresh user to global_advisor_stream, persists active thread, and resets cleanly on logout without touching stored data', () => {
  reset('farmer_a');
  assert.equal(advisorHub.activeThreadKey(), 'global_advisor_stream');

  store.plots.save({ id: 'p1', name: '东大块', area: 30 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-01', status: 'growing' });
  store.costs.save({ id: 'c1', seasonId: 's1', date: U.today(), cat: 'agri', sub: '复合肥', dir: 'out', amount: 1800, allocations: [{ seasonId: 's1', amount: 1800 }] });
  chatlog.save({ threadKey: 'global_advisor_stream' }, {
    msgs: [{ id: 'u1', role: 'me', text: '东地花了多少？', reqId: 'r1', at: 1000, originScene: 'home' }],
    cards: {}
  });

  advisorHub.startTask({ reqId: 'r1', threadKey: 'global_advisor_stream', title: '东地花了多少', originScene: 'home' });
  assert.equal(advisorHub.getRunningTask().reqId, 'r1');

  const dbSnapshot = JSON.stringify(memory.guyuji_db_v1);
  const chatSnapshot = JSON.stringify(memory['guyuji_chat_v2_farmer_a']);

  // Logout clears in-memory hub task/state (PF-010) while keeping all persisted user DB & chat records untouched
  auth.logout();
  assert.equal(advisorHub.getRunningTask(), null);
  assert.equal(JSON.stringify(memory.guyuji_db_v1), dbSnapshot);
  assert.equal(JSON.stringify(memory['guyuji_chat_v2_farmer_a']), chatSnapshot);
});

test('pre-upgrade existing users seamlessly resume latest hs_* thread and legacy running task with zero data loss', async () => {
  reset('farmer_legacy');
  const oldCtx = { sourcePage: 'index', homeConversation: true, threadKey: 'hs_ask_before_upgrade' };
  chatlog.saveSessionMeta(oldCtx, { title: '小麦浇水建议', intent: 'ask', badge: '已解答' });
  chatlog.save(oldCtx, {
    msgs: [
      { id: 'u_old', role: 'me', text: '东地小麦明天要浇水吗？', reqId: 'r_old', at: 5000 },
      { id: 'ai:r_old', role: 'ai', text: '建议先查墒情再浇。', reqId: 'r_old', status: 'succeeded', at: 6000, effectiveScope: { scopeType: 'allPlots', label: '全部地块', scopeDigest: 'dig1' } }
    ],
    cards: {}
  });

  // First open after upgrading (no guyuji_active_thread_v1_* yet) resumes the existing home conversation automatically
  assert.equal(advisorHub.activeThreadKey(), 'hs_ask_before_upgrade');
  assert.equal(chatlog.load(oldCtx).msgs.length, 2);

  // Legacy running task saved before upgrade is also recovered instead of orphaned
  homeSessions.saveActiveTask('farmer_legacy', { reqId: 'req_legacy_bg', threadKey: 'hs_ask_before_upgrade', title: '查结款', intent: 'ask', status: 'running' });
  const recoveredTask = advisorHub.getRunningTask();
  assert.ok(recoveredTask);
  assert.equal(recoveredTask.reqId, 'req_legacy_bg');
  assert.equal(recoveredTask.threadKey, 'hs_ask_before_upgrade');

  // Paginated global-history-drawer loads ALL cloud pages (>30 threads) so older sessions are never hidden
  const drawerPath = require.resolve('../components/global-history-drawer/global-history-drawer.js');
  let compDef;
  const origCall = chatlog.call;
  const fetchedCursors = [];
  chatlog.call = async (action, data) => {
    if (action === 'getThreads') {
      fetchedCursors.push(data.cursor || null);
      if (!data.cursor) {
        return {
          items: Array.from({ length: 30 }, (_, i) => ({ threadKey: 'hs_p1_' + i, title: '会话' + i, updatedAt: 10000 - i, count: 2 })),
          nextCursor: 'page2'
        };
      }
      return {
        items: [{ threadKey: 'hs_p2_oldest', title: '更早的重要记录', updatedAt: 100, count: 4 }],
        nextCursor: null
      };
    }
    return origCall(action, data);
  };
  try {
    vm.runInNewContext(fs.readFileSync(drawerPath, 'utf8'), {
      Component: def => { compDef = def; },
      require: name => require(path.resolve(path.dirname(drawerPath), name)),
      wx: global.wx
    }, { filename: drawerPath });
    const drawer = Object.assign({ properties: { open: true, activeKey: '' }, data: { groups: [] }, setData(p) { Object.assign(this.data, p); } }, compDef.methods);
    await drawer.loadHistory();
    assert.deepEqual(fetchedCursors, [null, 'page2']);
    const allKeys = drawer._flat.map(item => item.key);
    assert.ok(allKeys.includes('hs_ask_before_upgrade'), 'local pre-upgrade thread must remain visible');
    assert.ok(allKeys.includes('hs_p2_oldest'), 'page-2 older cloud thread must remain visible');
  } finally {
    chatlog.call = origCall;
  }
});

test('cross-tab ledger ask shares unified stream and appears naturally on home with originScene divider', () => {
  reset('farmer_cross');
  const sharedCtx = {
    sourcePage: 'ledger',
    originScene: 'ledger',
    threadKey: advisorHub.MAIN_THREAD_KEY,
    ledgerRange: { filter: { currentGrowing: true }, version: 1 }
  };
  chatlog.save(sharedCtx, {
    msgs: [
      { id: 'u_led', role: 'me', text: '全部在种季哪些记录的结款情况需要核对', reqId: 'r_led', at: Date.now() - 2000, originScene: 'ledger' },
      { id: 'ai:r_led', role: 'ai', text: '共 1 笔待付需核对。', reqId: 'r_led', status: 'succeeded', at: Date.now() - 1000, originScene: 'ledger', scopeLabel: '全部在种季' }
    ],
    cards: {}
  });

  // Switch back to Home stream panel — ledger turn renders immediately without opening History
  const homePanel = makePanel({ sourcePage: 'index', originScene: 'home', scopeType: 'allPlots', homeConversation: true, threadKey: advisorHub.MAIN_THREAD_KEY }, { mode: 'stream', page: 'chat' });
  homePanel.restoreRecords = () => {};
  homePanel.onLoad(homePanel.ctx);

  assert.equal(homePanel.data.msgs.length, 2);
  assert.equal(homePanel.data.msgs[0].originScene, 'ledger');
  assert.equal(homePanel.data.msgs[0].originLabel, '在账本说的');
  assert.equal(homePanel.data.msgs[0].showSceneDivider, true);
  assert.equal(homePanel.data.msgs[1].status, 'succeeded');
  assert.match(homePanel.data.msgs[1].text, /待付需核对/);
});

test('async recovery renders live thinking steps and never produces static dead fallback copy', async () => {
  reset('farmer_async');
  const ctx = { sourcePage: 'index', originScene: 'home', scopeType: 'allPlots', homeConversation: true, threadKey: advisorHub.MAIN_THREAD_KEY };
  const panel = makePanel(ctx, { mode: 'stream', page: 'chat' });

  // 1. applyPack with an in-flight request renders thinking: true + liveSteps (never static "问题已保留，点查询结果查看。")
  panel.applyPack({
    msgs: [{ id: 'u_run', role: 'me', text: '核对本季未结款', reqId: 'req_live', at: Date.now() - 4000, originScene: 'ledger' }],
    cards: {},
    requests: { req_live: { reqId: 'req_live', status: 'running', at: Date.now() - 4000, toolNames: ['query_debts'] } }
  });
  const pendingMsg = panel.data.msgs.find(m => m.role === 'ai' && m.reqId === 'req_live');
  assert.ok(pendingMsg);
  assert.equal(pendingMsg.thinking, true);
  assert.equal(pendingMsg.thinkOpen, true);
  assert.ok(Array.isArray(pendingMsg.liveSteps) && pendingMsg.liveSteps.length >= 1);
  assert.equal(panel._polledReqId, 'req_live');
  assert.doesNotMatch(JSON.stringify(panel.data.msgs), /问题已保留，点查询结果查看|还在处理，请稍后查看/);

  // 2. queryResult on still-running request refreshes liveSteps and never shows "还在处理，请稍后查看" toast
  const origCall = chatlog.call;
  chatlog.call = async () => ({
    request: { reqId: 'req_live', status: 'running', startedAt: Date.now() - 6000, toolNames: ['query_debts', 'query_costs'] }
  });
  try {
    await panel.queryResult({ currentTarget: { dataset: { req: 'req_live' } } });
    const updated = panel.data.msgs.find(m => m.role === 'ai' && m.reqId === 'req_live');
    assert.equal(updated.thinking, true);
    assert.equal(toasts.some(t => /还在处理/.test(t && t.title || '')), false);
  } finally {
    chatlog.call = origCall;
  }
});

test('A2UI settlement card uses only real unpaid costs, executes canonical debt.settle with inline confirmation, preserves unrelated records, and guards opening-balance conflicts', () => {
  reset('farmer_settle');
  const today = U.today();
  store.plots.save({ id: 'p1', name: '东大块', area: 25 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-01', status: 'growing' });
  store.costs.save({
    id: 'cost_unpaid_1',
    seasonId: 's1',
    date: '2026-10-20',
    cat: 'mach',
    sub: '机耕旋耕费',
    dir: 'out',
    amount: 1200,
    allocations: [{ seasonId: 's1', amount: 1200 }],
    debt: { party: '王师傅', settled: false, paidAmount: 0 },
    settlement: { state: 'unpaid', party: '王师傅' }
  });
  store.costs.save({
    id: 'cost_other_paid',
    seasonId: 's1',
    date: '2026-10-15',
    cat: 'agri',
    sub: '麦种',
    dir: 'out',
    amount: 800,
    allocations: [{ seasonId: 's1', amount: 800 }],
    settlement: { state: 'settled' }
  });
  const otherBefore = JSON.stringify(store.costs.get('cost_other_paid'));

  // Zero fabricated data when no unpaid debt exists or question is unrelated
  assert.equal(advisorWidgets.buildSettlementCard({ role: 'ai', status: 'succeeded', text: '明天晴天适合下地' }, store, { userQuestion: '明天天气如何' }), null);

  // Real unpaid cost renders A2UI settlement card
  const aiMsg = {
    id: 'ai:r_settle',
    role: 'ai',
    status: 'succeeded',
    reqId: 'r_settle',
    text: '本季还有 1 笔待付结款需要核对。',
    toolNames: ['query_debts'],
    references: [{ id: 'cost_unpaid_1' }]
  };
  const card = advisorWidgets.buildSettlementCard(aiMsg, store, { userQuestion: '核对结款' });
  assert.ok(card);
  assert.equal(card.openCount, 1);
  assert.equal(card.items.length, 1);
  assert.equal(card.items[0].costId, 'cost_unpaid_1');
  assert.equal(card.items[0].amountText, '1,200');

  // Inline confirmation executes canonical debt.settle via store.executeBusiness
  const panel = makePanel({ sourcePage: 'ledger', originScene: 'ledger', threadKey: advisorHub.MAIN_THREAD_KEY }, { mode: 'dock', page: 'ledger' });
  panel.setData({ msgs: panel._decorateMessages([aiMsg]) });
  panel.requestSettleItem({ currentTarget: { dataset: { costId: 'cost_unpaid_1', msgId: 'ai:r_settle' } } });
  assert.equal(panel.data.pendingSettle.costId, 'cost_unpaid_1');
  assert.ok(panel.data.pendingSettle.paymentId);
  assert.equal(store.isDebtOpen(store.costs.get('cost_unpaid_1')), true, 'requestSettleItem alone must not mutate ledger');

  panel.confirmSettleItem();
  assert.equal(panel.data.pendingSettle, null);
  assert.equal(store.isDebtOpen(store.costs.get('cost_unpaid_1')), false);
  assert.equal(JSON.stringify(store.costs.get('cost_other_paid')), otherBefore, 'unrelated records must remain completely untouched');
  assert.ok(panel._events.some(ev => ev.name === 'datachanged' && ev.detail.costId === 'cost_unpaid_1'));
  assert.equal(panel.data.msgs[0].settlementCard.openCount, 0);
  assert.equal(panel.data.msgs[0].settlementCard.items[0].settled, true);

  // Same-day opening balance conflict does NOT guess openingInclusion; routes user to debt page instead
  store.costs.save({
    id: 'cost_opening_conflict',
    seasonId: 's1',
    date: '2026-10-22',
    cat: 'agri',
    sub: '化肥赊账',
    dir: 'out',
    amount: 500,
    accountKey: 'cash',
    allocations: [{ seasonId: 's1', amount: 500 }],
    debt: { party: '农资店', settled: false, paidAmount: 0 },
    settlement: { state: 'unpaid', party: '农资店', accountKey: 'cash' }
  });
  const origOpening = store.accounts && store.accounts.opening;
  store.accounts = Object.assign({}, store.accounts || {}, { opening: key => key === 'cash' ? { date: today, revision: 1 } : null });
  try {
    panel.requestSettleItem({ currentTarget: { dataset: { costId: 'cost_opening_conflict', msgId: 'ai:r_settle' } } });
    panel.confirmSettleItem();
    assert.equal(store.isDebtOpen(store.costs.get('cost_opening_conflict')), true, 'must not settle when same-day opening balance exists');
    assert.equal(routes.at(-1).url, '/subpackages/finance/report/report?view=debt');
  } finally {
    if (origOpening) store.accounts.opening = origOpening;
    else delete store.accounts.opening;
  }

  // Unauthenticated guest cannot settle
  auth.logout();
  panel.requestSettleItem({ currentTarget: { dataset: { costId: 'cost_opening_conflict' } } });
  assert.equal(panel.data.pendingSettle, null);
});

test('PF-007 independent voice consent gate still blocks dock holdStart until explicitly accepted', () => {
  reset('farmer_voice');
  assert.equal(voiceConsent.hasConsented('farmer_voice'), false);
  const panel = makePanel({ sourcePage: 'ledger', originScene: 'ledger', threadKey: advisorHub.MAIN_THREAD_KEY }, { mode: 'dock', page: 'ledger' });
  panel.data.hasVoice = true;
  let started = false;
  panel.rec = { start: () => { started = true; }, stop: () => {} };

  panel.holdStart({ touches: [{ clientY: 600 }] });
  assert.equal(started, false, 'holdStart must not start recording before independent voice consent');
  assert.equal(panel.data.voiceConsentOpen, true);
});

test('advisor-panel never triggers recursive observer setData on homeInsight and imports advisor-template for WXML templates', () => {
  reset('farmer_comp');
  const panelWxml = fs.readFileSync(path.join(__dirname, '../components/advisor-panel/advisor-panel.wxml'), 'utf8');
  const chatWxml = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.wxml'), 'utf8');
  assert.match(panelWxml, /<import src="\.\.\/\.\.\/utils\/advisor-template\.wxml" \/>/);
  assert.match(panelWxml, /<include src="\.\.\/\.\.\/utils\/advisor-template\.wxml" \/>/);
  assert.match(chatWxml, /<import src="\.\.\/\.\.\/utils\/advisor-template\.wxml" \/>/);
  assert.match(chatWxml, /<include src="\.\.\/\.\.\/utils\/advisor-template\.wxml" \/>/);

  // Simulate WeChat Component where setData synchronously invokes matching observers (would OOM if setData wrote homeInsight/context)
  const compPath = require.resolve('../components/advisor-panel/advisor-panel.js');
  let compDef;
  vm.runInNewContext(fs.readFileSync(compPath, 'utf8'), {
    Component: def => { compDef = def; },
    require: name => require(path.resolve(path.dirname(compPath), name)),
    wx: global.wx
  }, { filename: compPath });

  const propNames = Object.keys(compDef.properties);
  const dataNames = Object.keys(compDef.data);
  const overlap = propNames.filter(k => dataNames.includes(k));
  assert.deepEqual(overlap, [], 'Component.data must have 0 keys overlapping with Component.properties');

  let setDataCount = 0;
  const inst = Object.assign({
    properties: {
      context: { sourcePage: 'index', originScene: 'home', homeConversation: true, threadKey: advisorHub.MAIN_THREAD_KEY },
      embedded: true,
      mode: 'stream',
      page: 'chat',
      homeInsight: { title: '今日简报', detail: '适合下地' },
      panelHeight: 220
    },
    data: JSON.parse(JSON.stringify(compDef.data)),
    triggerEvent() {},
    createSelectorQuery: () => ({ select: () => ({ boundingClientRect: () => {} }), exec: cb => cb && cb([]) }),
    setData(patch) {
      setDataCount += 1;
      if (setDataCount > 25) throw new Error('infinite_setData_observer_recursion');
      for (const propKey of propNames) {
        assert.equal(Object.prototype.hasOwnProperty.call(patch, propKey), false, 'must not write component property ' + propKey + ' via setData');
      }
      Object.assign(this.data, patch);
      Object.keys(patch).forEach(k => {
        if (compDef.observers && typeof compDef.observers[k] === 'function') {
          compDef.observers[k].call(this, patch[k]);
        }
      });
    }
  }, compDef.methods);

  compDef.lifetimes.attached.call(inst);
  inst.properties.homeInsight = { title: '更新后的简报', detail: '无雨' };
  compDef.observers.homeInsight.call(inst, inst.properties.homeInsight);
  compDef.observers.context.call(inst, inst.properties.context);
  compDef.observers.mode.call(inst, 'dock');
  compDef.observers.page.call(inst, 'ledger');
  compDef.observers.embedded.call(inst, true);
  assert.ok(setDataCount > 0 && setDataCount < 10);
  assert.equal(inst._runtime.data.homeInsight.title, '更新后的简报');
  assert.equal(inst._runtime.data.mode, 'dock');
  assert.equal(inst._runtime.data.page, 'ledger');
  compDef.lifetimes.detached.call(inst);
});

test('real-device touch hardening: dock chips avoid enhanced scroll-view, custom-tab-bar renders zero nodes, segment-nav has reLaunch fallback, and guest/busy tapDockIntent behaves reliably', () => {
  reset('');
  const tplWxml = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
  const dockScrollTags = tplWxml.match(/<scroll-view[^>]*class="dock-chip-scroll"[^>]*>/g) || [];
  assert.ok(dockScrollTags.length >= 2);
  for (const tag of dockScrollTags) {
    assert.doesNotMatch(tag, /\benhanced\b/, 'dock-chip-scroll must not use enhanced scroll-view');
  }
  assert.match(tplWxml, /catchtap="tapDockIntent"/);
  assert.match(tplWxml, /catchtap="tapDockQuickAction"/);

  const ctbWxml = fs.readFileSync(path.join(__dirname, '../custom-tab-bar/index.wxml'), 'utf8');
  const ctbWxss = fs.readFileSync(path.join(__dirname, '../custom-tab-bar/index.wxss'), 'utf8');
  assert.match(ctbWxml, /wx:if="\{\{false\}\}"/);
  assert.match(ctbWxss, /:host\s*\{[^}]*pointer-events:\s*none/);

  const segWxml = fs.readFileSync(path.join(__dirname, '../components/segment-nav/segment-nav.wxml'), 'utf8');
  const segWxss = fs.readFileSync(path.join(__dirname, '../components/segment-nav/segment-nav.wxss'), 'utf8');
  const segPath = require.resolve('../components/segment-nav/segment-nav.js');
  assert.match(segWxml, /catchtap="switchView"/);
  assert.match(segWxss, /:host\s*\{[^}]*display:\s*block[^}]*flex-shrink:\s*0/);

  let segDef;
  const relaunched = [];
  const switchCalls = [];
  vm.runInNewContext(fs.readFileSync(segPath, 'utf8'), {
    Component: def => { segDef = def; },
    require: name => require(path.resolve(path.dirname(segPath), name)),
    setTimeout,
    clearTimeout,
    wx: {
      switchTab: opts => { switchCalls.push(opts.url); if (opts.fail) opts.fail(new Error('switchTab:fail')); },
      reLaunch: opts => { relaunched.push(opts.url); if (opts.success) opts.success(); }
    }
  }, { filename: segPath });
  const segInst = Object.assign({ properties: { active: 'chat' }, data: segDef.data }, segDef.methods);
  segInst.switchView({ currentTarget: { dataset: { key: 'plots' } } });
  assert.deepEqual(switchCalls, ['/pages/plots/plots']);
  assert.deepEqual(relaunched, ['/pages/plots/plots']);

  // Guest mode tapDockIntent produces unique IDs, rich nodes, and scrollTo
  const guestPanel = makePanel({ sourcePage: 'index', originScene: 'home', scopeType: 'allPlots', homeConversation: true, threadKey: advisorHub.MAIN_THREAD_KEY }, { mode: 'stream', page: 'chat' });
  guestPanel.tapDockIntent({ currentTarget: { dataset: { t: '核对本季未结款' } } });
  assert.equal(guestPanel.data.msgs.length, 2);
  assert.match(guestPanel.data.msgs[0].id, /^sample-q-\d+$/);
  assert.match(guestPanel.data.msgs[1].id, /^sample-a-\d+$/);
  assert.ok(Array.isArray(guestPanel.data.msgs[1].nodes) && guestPanel.data.msgs[1].nodes.length > 0);
  assert.equal(guestPanel.data.scrollTo, guestPanel.data.msgs[1].id);

  // Busy (sending: true) tapDockIntent shows user-facing toast instead of silent drop
  guestPanel.data.sending = true;
  guestPanel.tapDockIntent({ currentTarget: { dataset: { t: '今天适合下地干啥' } } });
  assert.ok(toasts.some(t => /稍等/.test(t && t.title || '')));

  // Authenticated send() lazily recovers empty _account
  reset('farmer_recover');
  const authPanel = makePanel({ sourcePage: 'index', originScene: 'home', scopeType: 'allPlots', homeConversation: true, threadKey: advisorHub.MAIN_THREAD_KEY }, { mode: 'stream', page: 'chat' });
  authPanel._account = '';
  authPanel.persist = () => false; // stop right after _account recovery and push
  authPanel.send('查一下账本', 'manual');
  assert.equal(authPanel._account, 'farmer_recover');
});

test('0.16.34 polish: ES5 WXS draggable dock sheet, ChatGPT brand-nav icon, clean home header, and cross-tab reply recovery', () => {
  // 1. Strict ES5 WXS check (and zero rpx units in setStyle)
  const wxsSrc = fs.readFileSync(path.join(__dirname, '../utils/dock-sheet.wxs'), 'utf8');
  assert.doesNotMatch(wxsSrc, /\b(let|const|class)\s+/);
  assert.doesNotMatch(wxsSrc, /=>/);
  assert.doesNotMatch(wxsSrc, /`/);
  assert.doesNotMatch(wxsSrc, /Date\.now\(/);
  assert.doesNotMatch(wxsSrc, /\drpx\b/, 'WXS setStyle must use px instead of rpx');
  assert.match(wxsSrc, /getDate\(\)\.getTime\(\)/);
  assert.match(wxsSrc, /onSheetStateChange/);
  assert.match(wxsSrc, /onHeadStart/);
  assert.match(wxsSrc, /onPullStart/);
  assert.match(wxsSrc, /onDockTouchStart/);
  assert.match(wxsSrc, /onBodyTouchStart/);
  assert.match(wxsSrc, /onBodyTouchMove/);
  assert.match(wxsSrc, /onBodyTouchEnd/);

  // Simulate WXS syntax validity in strict ES5 VM with getDate stub
  const wxsMod = { exports: {} };
  vm.runInNewContext(wxsSrc, { module: wxsMod, exports: wxsMod.exports, getDate: () => ({ getTime: () => 1000 }) });
  assert.equal(typeof wxsMod.exports.onSheetStateChange, 'function');
  assert.equal(typeof wxsMod.exports.onHeadEnd, 'function');
  assert.equal(typeof wxsMod.exports.onPullEnd, 'function');
  assert.equal(typeof wxsMod.exports.onDockTouchEnd, 'function');
  assert.equal(typeof wxsMod.exports.onBodyTouchStart, 'function');
  assert.equal(typeof wxsMod.exports.onBodyTouchMove, 'function');
  assert.equal(typeof wxsMod.exports.onBodyTouchEnd, 'function');

  // 2. WXML wiring: <wxs> MUST live in host WXMLs, NOT in <include>'d advisor-template.wxml
  const tplWxml = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
  const panelWxml = fs.readFileSync(path.join(__dirname, '../components/advisor-panel/advisor-panel.wxml'), 'utf8');
  const chatWxml = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.wxml'), 'utf8');
  assert.doesNotMatch(tplWxml, /<wxs\b/, 'WXS tag inside <include> template is stripped by wcc');
  assert.match(panelWxml, /<wxs src="\.\.\/\.\.\/utils\/dock-sheet\.wxs" module="dockSheet"/);
  assert.match(chatWxml, /<wxs src="\.\.\/\.\.\/utils\/dock-sheet\.wxs" module="dockSheet"/);
  assert.match(tplWxml, /change:prop="\{\{dockSheet\.onSheetStateChange\}\}"/);
  assert.match(tplWxml, /class="dock-grabber-bar"/);
  assert.match(tplWxml, /class="dock-pull-bar"/);
  assert.match(tplWxml, /catch:touchstart="\{\{dockSheet\.onHeadStart\}\}"/);
  assert.match(tplWxml, /bind:touchstart="\{\{dockSheet\.onDockTouchStart\}\}"/);
  assert.match(tplWxml, /bind:touchstart="\{\{dockSheet\.onBodyTouchStart\}\}"/);
  assert.match(tplWxml, /bindscroll="onDockBodyScroll"/);

  // 3. brand-nav circular two-bar ChatGPT-style history icon (no "历史" label)
  const navWxml = fs.readFileSync(path.join(__dirname, '../components/brand-nav/brand-nav.wxml'), 'utf8');
  const navWxss = fs.readFileSync(path.join(__dirname, '../components/brand-nav/brand-nav.wxss'), 'utf8');
  assert.doesNotMatch(navWxml, />历史</);
  assert.match(navWxml, /brand-nav-bar long/);
  assert.match(navWxml, /brand-nav-bar short/);
  assert.match(navWxml, /catchtap="onHistoryTap"/);
  assert.match(navWxss, /border-radius:\s*50%/);

  // 4. index.wxml removes pulse-pills and keeps #tutorial-home
  const idxWxml = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  assert.doesNotMatch(idxWxml, /class="pulse-pills"/);
  assert.match(idxWxml, /id="tutorial-home"/);

  // 5. dockSheet gesture sync + cross-tab _responseCtxFor + duplicate thinking bubble cleanup
  reset('farmer_34');
  const panel = makePanel({ sourcePage: 'index', originScene: 'home', scopeType: 'allPlots', homeConversation: true, threadKey: advisorHub.MAIN_THREAD_KEY }, { mode: 'dock', page: 'plots' });
  panel._setDockSheet(true, 'half');
  assert.equal(panel.data.sheetOpen, true);
  assert.equal(panel.data.dockSheetSnap, 'half');
  const seq1 = panel.data.dockSheetState.seq;
  assert.equal(seq1, 1);

  panel.onDockSheetGestureEnd({ open: true, snap: 'tall' });
  assert.equal(panel.data.sheetOpen, true);
  assert.equal(panel.data.dockSheetSnap, 'tall');
  assert.equal(panel.data.dockSheetState.seq, seq1);
  assert.equal(panel.data.dockSheetState.fromGesture, true);
  assert.equal(panel.data.dockBodyAtTop, true);

  panel.onDockBodyScroll({ detail: { scrollTop: 32 } });
  assert.equal(panel.data.dockBodyAtTop, false);
  panel.onDockBodyScroll({ detail: { scrollTop: 2 } });
  assert.equal(panel.data.dockBodyAtTop, true);

  panel.onDockSheetGestureEnd({ open: false, snap: 'closed' });
  assert.equal(panel.data.sheetOpen, false);
  assert.equal(panel.data.dockSheetSnap, 'closed');

  // Cross-tab plots query recovered on home page disables homeConversation guard
  panel.data.msgs = [
    { id: 'user:r_plot', role: 'me', reqId: 'r_plot', originScene: 'plots', text: '大山口村01现在该怎么管' },
    { id: 'm_orphan', role: 'ai', thinking: true, thinkOpen: true, text: '' },
    { id: 'pending:r_plot', role: 'ai', reqId: 'r_plot', thinking: true, thinkOpen: true, text: '' }
  ];
  const rCtx = panel._responseCtxFor('r_plot', {});
  assert.equal(rCtx.homeConversation, false);

  const chat = require('../utils/chat');
  const parsed = chat.responseResult({ ok: true, reqId: 'r_plot', reply: '建议先巡田查看墒情。', actions: [] }, rCtx);
  assert.equal(parsed.status, 'succeeded');
  assert.doesNotMatch(parsed.reply, /当前首页地块范围暂不可用/);

  panel.persist = () => true;
  panel.reply(parsed, null, 'r_plot', Date.now());
  const thinkingLeft = panel.data.msgs.filter(m => m.thinking);
  assert.equal(thinkingLeft.length, 0);
  assert.equal(panel.data.msgs.filter(m => m.role === 'ai' && m.reqId === 'r_plot').length, 1);

  // Deterministic pending:<reqId> thinking bubble IDs in runtime source
  const rtSrc = fs.readFileSync(path.join(__dirname, '../utils/advisor-runtime.js'), 'utf8');
  const pendingMatches = rtSrc.match(/id:\s*'pending:'\s*\+\s*reqId,\s*role:\s*'ai',\s*reqId,\s*thinking:\s*true/g) || [];
  assert.equal(pendingMatches.length, 3);
});

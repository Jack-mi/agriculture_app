const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { authenticate, clientFixture } = require('./account-test-db');
const { createDatabase, createAuthenticatedService } = require('./ai-records-db');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');

clientFixture();
const store = require('../utils/store');
const chatlog = require('../utils/chatlog');
const homeSessions = require('../utils/home-sessions');
const runtime = require('../utils/advisor-runtime');

let memory;
function resetClient() {
  memory = { guyuji_openid: 'farmer1' };
  global.wx = {
    getStorageSync: key => (memory[key] === undefined ? '' : JSON.parse(JSON.stringify(memory[key]))),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    showToast() {},
    showModal() {},
    navigateTo() {},
    chooseMedia() {}
  };
  authenticate('farmer1');
  store.replaceAll({ _owner: 'farmer1' });
}

function makeEmbeddedPanel(ctx) {
  const events = [];
  const data = JSON.parse(JSON.stringify(runtime.data));
  const instance = Object.assign({}, runtime, {
    embedded: true,
    data,
    ctx: ctx || homeSessions.createSessionContext('ask', { blankHome: true }),
    history: [],
    cards: {},
    _account: 'farmer1',
    _closed: false,
    sent: null,
    chosenPhoto: null,
    events
  });
  instance.setData = update => { Object.assign(instance.data, update); };
  instance.triggerEvent = (name, detail) => { events.push({ name, detail }); };
  instance.requireLogin = () => true;
  instance.saveDraft = () => {};
  instance.send = (text, source, pending) => {
    instance.sent = { text, source, pending };
    instance.setData({ homeWorkspaceActive: true });
    instance.emitScrollAnchor('work');
  };
  return instance;
}

test('home-sessions creates isolated hs_* contexts and cleans draft suffixes into farmer-friendly titles', () => {
  const c1 = homeSessions.createSessionContext('cost');
  const c2 = homeSessions.createSessionContext('photo');
  assert.match(c1.threadKey, /^hs_cost_/);
  assert.match(c2.threadKey, /^hs_photo_/);
  assert.notEqual(c1.threadKey, c2.threadKey);
  assert.equal(c1.homeConversation, true);
  assert.equal(c1.sessionIntent, 'cost');

  const cleaned = homeSessions.cleanTitle('今天支出 360 元，类目「农资」。请拟成账目草稿，保存前给我核对。', 'cost');
  assert.equal(cleaned, '今天支出 360 元，类目「农资」');
  assert.equal(homeSessions.cleanTitle('查看图片', 'photo'), '拍照识别');
  assert.equal(homeSessions.badgeForActionType('cost.create'), '已记账');
  assert.equal(homeSessions.badgeForActionType('log.create'), '已记农活');
});

test('mergeAndGroupThreads merges local+cloud sessions into Today / Yesterday / Earlier and preserves legacy home-advisor', () => {
  const today = '2026-12-26';
  const tsToday = new Date('2026-12-26T11:20:00+08:00').getTime();
  const tsYesterday = new Date('2026-12-25T16:40:00+08:00').getTime();
  const tsEarlier = new Date('2026-12-20T09:00:00+08:00').getTime();

  const local = [
    { threadKey: 'hs_cost_1', title: '买除草剂 3 瓶 · ¥360', intent: 'cost', badge: '已记账', count: 2, updatedAt: tsToday },
    { threadKey: 'home-advisor', preview: '东大块什么时候追肥', count: 4, updatedAt: tsEarlier }
  ];
  const remote = [
    { threadKey: 'hs_log_2', title: '东大块打药浇水', intent: 'log', badge: '已记农活', count: 2, updatedAt: tsYesterday },
    { threadKey: 'hs_cost_1', preview: '已保存', count: 2, updatedAt: tsToday - 1000 }
  ];

  const { flat, groups } = homeSessions.mergeAndGroupThreads(local, remote, today);
  assert.equal(flat.length, 3);
  assert.deepEqual(groups.map(g => g.label), ['今天', '昨天', '以前']);
  assert.equal(groups[0].items[0].title, '买除草剂 3 瓶 · ¥360');
  assert.equal(groups[0].items[0].badge, '已记账');
  assert.equal(groups[1].items[0].title, '东大块打药浇水');
  assert.equal(groups[2].items[0].key, 'home-advisor');
  assert.equal(groups[2].items[0].title, '东大块什么时候追肥');
});

test('embedded homepage starts cleanly idle and opens top-anchored photo/ask guide cards with scrollanchor events', () => {
  resetClient();
  store.plots.save({ id: 'p1', name: '东大块', area: 28 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-10', status: 'growing' });

  const panel = makeEmbeddedPanel();
  panel.setHello();
  assert.equal(panel.data.homeWorkspaceActive, false);
  assert.equal(panel.data.msgs.length, 0);

  // Open photo guide card
  panel.openHomeIntent('photo');
  assert.equal(panel.data.homeCollect, 'photo');
  assert.equal(panel.data.homeWorkspaceActive, true);
  assert.equal(panel.data.photoScenes.length, 3);
  assert.equal(panel.events.at(-1).name, 'scrollanchor');

  // Tap receipt scene injects structured bookkeeping photo prompt
  let photoArgs = null;
  panel.photo = opts => { photoArgs = opts; };
  panel.tapPhotoScene({ currentTarget: { dataset: { id: 'receipt' } } });
  assert.equal(panel.data.homeCollect, '');
  assert.match(photoArgs.promptOverride, /记账草稿/);
  assert.equal(photoArgs.titleOverride, '拍农资小票 / 卖粮单');

  // Open ask guide card with dynamic plot/crop questions
  panel.openHomeIntent('ask');
  assert.equal(panel.data.homeCollect, 'ask');
  assert.equal(panel.data.askOptions.length, 3);
  assert.match(panel.data.askOptions[1].title, /明天东大块能不能下地打药/);
  assert.match(panel.data.askOptions[2].title, /小麦发黄/);

  // Tap ask option sends immediately
  panel.tapAskOption({ currentTarget: { dataset: { id: 'cost' } } });
  assert.equal(panel.data.homeCollect, '');
  assert.match(panel.sent.text, /今年一共花了多少钱/);

  // Collapse returns to clean homepage
  panel.collapseHomeWorkspace();
  assert.equal(panel.data.homeWorkspaceActive, false);
  assert.equal(panel.events.at(-1).name, 'sessionchange');
  assert.equal(panel.events.at(-1).detail.action, 'reset');
});

test('chatlog persists local session metadata and lists local threads immediately for offline history sidebar', () => {
  resetClient();
  const ctx = homeSessions.createSessionContext('cost');
  chatlog.saveSessionMeta(ctx, { title: '除草剂 3 瓶 · ¥360', intent: 'cost', badge: '待确认', createdAt: Date.now() });
  chatlog.save(ctx, { msgs: [{ id: 'u1', role: 'me', text: '买除草剂花了360', at: Date.now() }], cards: {} });
  const list = chatlog.listLocalThreads();
  assert.equal(list.length, 1);
  assert.equal(list[0].threadKey, ctx.threadKey);
  assert.equal(list[0].title, '除草剂 3 瓶 · ¥360');
  assert.equal(list[0].intent, 'cost');
  assert.equal(list[0].badge, '待确认');
});

test('backend advisorAgent records and userRecords service store readable thread title, intent, and lifecycle badge', async () => {
  const db = createDatabase();
  const records = createRecords(db);
  const service = createAuthenticatedService(db);

  // 1. advisorAgent begins a session with intent and user prompt, then finishes with a draft action -> badge = '待确认'
  const threadKey = 'hs_cost_backend1';
  const beginRes = await records.begin('one', {
    reqId: 'req-s1',
    ctxKey: threadKey,
    message: '今天支出 360 元，类目「农资」。请拟成账目草稿，保存前给我核对。',
    context: { homeConversation: true, sessionIntent: 'cost' }
  });
  assert.equal(beginRes.ok, true);
  await records.finish('one', 'req-s1', {
    ok: true,
    reply: '已帮你拟好 360 元账目草稿。',
    actions: [{ type: 'cost.create', dir: 'out', amount: 360, cat: 'agri' }]
  }, 'test-model');

  let threads = await service.dispatch('one', { action: 'getThreads', limit: 10 });
  let row = threads.items.find(t => t.threadKey === threadKey);
  assert.ok(row);
  assert.equal(row.title, '今天支出 360 元，类目「农资」');
  assert.equal(row.intent, 'cost');
  assert.equal(row.badge, '待确认');

  // 2. Client saves sessionMeta via putMessages
  const tk2 = 'hs_ask_backend2';
  await service.dispatch('one', {
    action: 'putMessages',
    threadKey: tk2,
    sessionMeta: { title: '明天东大块能不能打药', intent: 'ask', badge: '已解答' },
    messages: [{ id: 'm1', role: 'user', text: '明天东大块能不能打药？', at: Date.now() }]
  });
  threads = await service.dispatch('one', { action: 'getThreads', limit: 10 });
  const row2 = threads.items.find(t => t.threadKey === tk2);
  assert.equal(row2.title, '明天东大块能不能打药');
  assert.equal(row2.intent, 'ask');
  assert.equal(row2.badge, '已解答');
});

test('homepage template omits redundant chip rows and includes shared left slide-in history drawer', () => {
  const indexWxml = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const drawerWxml = fs.readFileSync(path.join(__dirname, '../components/global-history-drawer/global-history-drawer.wxml'), 'utf8');
  const advisorWxml = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
  assert.match(indexWxml, /<global-history-drawer[^>]*bind:select="selectHomeHistorySession"[^>]*bind:newsession="startFreshHomeSession"/);
  assert.match(drawerWxml, /history-drawer-mask/);
  assert.doesNotMatch(indexWxml, /使用教程|意见反馈|farm-guide/);
  assert.match(advisorWxml, /wx:if="\{\{conversationScope && !keyboardHeight && !sending && homeSuggestions\.length\}\}"/);
  assert.match(advisorWxml, /catchtap="tapDockQuickAction" data-kind="camera"/);
  assert.match(advisorWxml, /catchtap="tapDockQuickAction" data-kind="log"/);
  assert.match(advisorWxml, /catchtap="tapDockQuickAction" data-kind="cost"/);
  assert.match(advisorWxml, /bindtap="pickAttachCamera"/);
  assert.match(advisorWxml, /bindtap="pickAttachAlbum"/);
  assert.match(advisorWxml, /bindtap="pickAttachFile"/);
});

test('guest embedded homepage shows labeled sample Q&A and previews photo/ask/log/cost without login or writes', () => {
  memory = {};
  global.wx = {
    getStorageSync: key => (memory[key] === undefined ? '' : JSON.parse(JSON.stringify(memory[key]))),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    removeStorageSync: key => { delete memory[key]; },
    showToast() {},
    showModal() { throw new Error('guest preview must not open modal'); },
    switchTab() { throw new Error('guest preview must not switchTab'); },
    navigateTo() {},
    chooseMedia() { throw new Error('guest preview must not open camera'); }
  };
  const auth = require('../utils/auth');
  auth.logout();
  memory = {};

  const panel = makeEmbeddedPanel(homeSessions.createSessionContext('ask', { blankHome: true }));
  panel._account = '';
  let loginCalls = 0;
  panel.requireLogin = () => { loginCalls += 1; return false; };

  // Initial load shows visible labeled sample Q&A on embedded homepage
  panel.onLoad(panel.ctx);
  assert.equal(panel.data.homeWorkspaceActive, true);
  assert.equal(panel.data.msgs.length, 2);
  assert.equal(panel.data.msgs.every(m => m.sample === true), true);

  // Photo card & scene tap produce labeled sample reply with 0 login prompts
  panel.openHomeIntent('photo');
  assert.equal(panel.data.homeCollect, 'photo');
  panel.tapPhotoScene({ currentTarget: { dataset: { id: 'receipt' } } });
  assert.equal(panel.data.homeCollect, '');
  assert.match(panel.data.msgs[1].text, /示例预览/);

  // Ask card & option tap produce labeled sample reply with 0 login prompts
  panel.openHomeIntent('ask');
  assert.equal(panel.data.homeCollect, 'ask');
  panel.tapAskOption({ currentTarget: { dataset: { id: 'cost' } } });
  assert.match(panel.data.msgs[1].text, /示例预览/);

  // Cost & log cards open in-memory sample form without login; only submitCollect requires login
  panel.openHomeIntent('cost');
  assert.equal(panel.data.homeCollect, 'cost');
  assert.equal(panel.data.collectPlots[0].id, 'sample-plot');
  assert.equal(loginCalls, 0);
  panel.onCollectInput({ currentTarget: { dataset: { field: 'amount' } }, detail: { value: '120' } });
  panel.submitCollect();
  assert.equal(loginCalls, 1);

  // Guest history preview switches displayed sample Q&A with 0 login prompts
  panel.showGuestPreview('guest-sample-cost');
  assert.match(panel.data.msgs[1].text, /示例预览/);
  assert.equal(loginCalls, 1);
  assert.equal(Object.keys(memory).filter(k => !k.includes('logout')).length, 0);
});

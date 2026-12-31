const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { authenticate, clientFixture } = require('./account-test-db');
clientFixture();
const entry = require('../utils/advisor-entry');
const chatlog = require('../utils/chatlog');
const store = require('../utils/store');
const chat = require('../utils/chat');
const runtime = require('../utils/advisor-runtime');
let memory;
function reset() {
  memory = { guyuji_openid: 'one' };
  global.wx = {
    getStorageSync: key => memory[key] && JSON.parse(JSON.stringify(memory[key])),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    showToast() {}, showModal() {}
  };
  authenticate('one');
  store.replaceAll({});
}
function instance(definition = runtime) {
  return Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)), ctx: {}, history: [], cards: {}, _account: 'one', setData(update) { Object.assign(this.data, update); } });
}
function read(file) { return fs.readFileSync(path.join(__dirname, '..', file), 'utf8'); }
function homepage() {
  const filename = path.join(__dirname, '../pages/index/index.js');
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Page: value => { definition = value; }, require: name => require(path.resolve(path.dirname(filename), name)), wx }, { filename });
  const home = instance(definition);
  home.setData = function(update, callback) { Object.assign(this.data, update); if (callback) callback(); };
  return home;
}
function swipe(panel, surface, horizontal, vertical) {
  const touch = { identifier: 1, clientX: 100, clientY: 200 };
  panel.onAdvisorTouchStart({ currentTarget: { dataset: { advisorSurface: surface } }, touches: [touch] });
  const moved = { identifier: 1, clientX: touch.clientX + horizontal, clientY: touch.clientY + vertical };
  panel.onAdvisorTouchMove({ touches: [moved] });
  panel.onAdvisorTouchEnd({ changedTouches: [moved] });
}

test('returning from draft edit keeps a matching unexecuted cloud draft confirmable', async () => {
  reset();
  const originalCall = chatlog.call;
  const originalReceipt = chatlog.actionReceipt;
  const panel = instance();
  const card = { id: 'edited-draft', type: 'cost.create', draftVersion: 2, draftHash: 'new-hash', scopeDigest: 'scope', metadata: { payloadHash: 'new-hash' } };
  panel.cards[card.id] = card;
  panel.data.msgs = [{ cards: [{ id: card.id, state: 'open' }] }];
  const action = { status: 'draft', draftVersion: 2, draftHash: 'new-hash', scopeDigest: 'scope' };
  let local;
  try {
    chatlog.call = async () => ({ action });
    chatlog.actionReceipt = () => local;
    await panel.reconcileCards();
    assert.equal(panel.data.msgs[0].cards[0].state, 'open');
    for (const update of [{ status: 'cancelled' }, { status: 'localSaving', confirmedCommand: {} }, { draftVersion: 1 }, { draftHash: 'old-hash' }, { scopeDigest: 'other-scope' }]) assert.equal(panel.isUnexecutedDraft(card, { ...action, ...update }), false);
    local = { status: 'cloudClaimed', commandId: 'already-started' };
    assert.equal(panel.isUnexecutedDraft(card, action), false);
    local = undefined;
    const originalReconcile = chatlog.reconcileAction;
    try {
      chatlog.reconcileAction = async () => ({ action });
      panel.setCardState(card.id, 'uncertain');
      await panel.reconcileCard({ currentTarget: { dataset: { id: card.id } } });
      assert.equal(panel.data.msgs[0].cards[0].state, 'open');
    } finally { chatlog.reconcileAction = originalReconcile; }
  } finally { chatlog.call = originalCall; chatlog.actionReceipt = originalReceipt; }
});

test('late automatic and manual reconciliation cannot reopen a revised card or another account view', async () => {
  reset();
  const originalCall = chatlog.call;
  const originalReceipt = chatlog.actionReceipt;
  const originalReconcile = chatlog.reconcileAction;
  try {
    for (const method of ['reconcileCards', 'reconcileCard']) {
    for (const change of ['revision', 'account', 'generation', 'closed', 'busy']) {
      const panel = instance();
      const card = { id: 'draft', type: 'cost.create', draftVersion: 1 };
      panel.cards[card.id] = card;
      panel.data.msgs = [{ cards: [{ id: card.id, state: 'no' }] }];
      let release;
      chatlog.call = () => new Promise(resolve => { release = resolve; });
      chatlog.reconcileAction = () => new Promise(resolve => { release = resolve; });
      chatlog.actionReceipt = () => null;
      const pending = method === 'reconcileCards' ? panel.reconcileCards() : panel.reconcileCard({ currentTarget: { dataset: { id: card.id } } });
      if (change === 'revision') panel.cards[card.id] = { ...card, draftVersion: 2 };
      if (change === 'account') panel._account = 'two';
      if (change === 'generation') panel._sessionGeneration = 2;
      if (change === 'closed') panel._closed = true;
      if (change === 'busy') panel._busy = card.id;
      release({ action: { status: 'draft', draftVersion: 1 } });
      await pending;
      assert.equal(panel.data.msgs[0].cards[0].state, 'no', method + ':' + change);
    }
    }
  } finally { chatlog.call = originalCall; chatlog.actionReceipt = originalReceipt; chatlog.reconcileAction = originalReconcile; }
});
test('参谋删地卡仅打开专用核对页，不直接删除或宣称已完成', async () => {
  reset();
  store.plots.save({ id: 'delete-plot', name: '待核对地块', area: 2 });
  const panel = instance();
  const card = { id: 'remove-card', type: 'plot.remove', payload: { plotId: 'delete-plot' } };
  panel.cards[card.id] = card;
  panel.data.msgs = [{ cards: [{ id: card.id, state: 'open' }] }];
  let destination;
  wx.navigateTo = options => { destination = options.url; };
  const original = entry.prepareReview;
  entry.prepareReview = async value => entry.putReview(value);
  try { await panel.confirm({ currentTarget: { dataset: { id: card.id } } }); }
  finally { entry.prepareReview = original; }
  assert.match(destination, /^\/subpackages\/plot\/edit\?id=delete-plot&reviewToken=/);
  assert.equal(entry.readReview(decodeURIComponent(destination.split('reviewToken=')[1]), 'plot.remove').command.payload.plotId, 'delete-plot');
  assert.equal(panel.data.msgs[0].cards[0].state, 'open');
  assert.ok(store.plots.get('delete-plot'));
  assert.deepEqual(await chat.executeConfirmed(card), { ok: false, reason: 'PLOT_REMOVAL_DEDICATED_SERVICE' });
});
test('永久季账农事回收站与期次释放都进入各自专用核对页', async () => {
  const cases = [
    [{ type: 'season.purge', payload: { seasonId: 'season-old' } }, 'col=seasons&id=season-old', 'SEASON_PURGE_DEDICATED_SERVICE'],
    [{ type: 'recycle.purge', payload: { collection: 'costs', id: 'cost-old' } }, 'col=costs&id=cost-old', 'RECYCLE_PURGE_DEDICATED_SERVICE'],
    [{ type: 'recycle.empty', payload: { targets: [] } }, 'review=empty', 'RECYCLE_EMPTY_DEDICATED_SERVICE'],
    [{ type: 'recurring.releaseOccurrence', payload: { ruleId: 'rule', occurrenceKey: 'rule:M:2026-10', deletedCostRef: { costId: 'cost-old' } } }, 'ruleId=rule&occurrenceKey=rule%3AM%3A2026-10', 'RECURRING_RELEASE_DEDICATED_SERVICE']
  ];
  for (const [definition, expectedUrl, reason] of cases) {
    reset();
    const panel = instance(), card = { id: 'dedicated', ...definition };
    panel.cards[card.id] = card;
    panel.data.msgs = [{ cards: [{ id: card.id, state: 'open' }] }];
    let destination;
    wx.navigateTo = options => { destination = options.url; };
    const original = entry.prepareReview;
    entry.prepareReview = async () => 'review-fixture';
    try {
    await panel.confirm({ currentTarget: { dataset: { id: card.id } } });
    assert.ok(destination.includes(expectedUrl), destination);
    assert.deepEqual(await chat.executeConfirmed(card), { ok: false, reason });
    assert.equal(panel.data.msgs[0].cards[0].state, 'open');
    } finally { entry.prepareReview = original; }
  }
});

test('cancelled native map selection reopens the original draft without executing it', async () => {
  reset();
  const panel = instance(), card = { id: 'location', type: 'plot.locate', payload: { plotId: 'plot' } };
  panel.cards[card.id] = card;
  panel.data.msgs = [{ cards: [{ id: card.id, state: 'open' }] }];
  wx.chooseLocation = options => options.fail({ errMsg: 'chooseLocation:fail cancel' });
  await panel.confirm({ currentTarget: { dataset: { id: card.id } } });
  assert.equal(panel._busy, '');
  assert.equal(panel.data.msgs[0].cards[0].state, 'open');
  assert.equal(store.business.pending().length, 0);
});

test('canonical command cards retain their strict payload marker across local conversation reload', () => {
  reset();
  const card = { id: 'canonical', actionId: 'canonical', type: 'configuration.apply', canonicalCommand: true, payload: { kind: 'preference', operation: 'update', values: { logStock: false } } };
  const ctx = { threadKey: 'canonical-test' };
  chatlog.save(ctx, { cards: { canonical: card }, msgs: [{ id: 'message', role: 'ai', cards: [{ id: card.id, state: 'open' }] }] });
  const restored = chatlog.load(ctx).cards.canonical;
  assert.equal(restored.canonicalCommand, true);
  assert.deepEqual(restored.payload, card.payload);
  assert.equal(chat.cardOperations(restored)[0].commandType, 'configuration.apply');
});

test('same-request recovery repairs an unconfirmed legacy-filtered canonical card without a new request', () => {
  reset();
  const panel = instance();
  const previous = { id: 'request:0', actionId: 'request:0', reqId: 'request', type: 'configuration.apply', payload: {}, draftVersion: 1 };
  panel.cards[previous.id] = previous;
  panel.data.msgs = [{ id: 'ai:request', status: 'succeeded', cards: [{ id: previous.id, state: 'uncertain' }] }];
  const original = chatlog.actionReceipt;
  chatlog.actionReceipt = () => null;
  panel.reconcileCards = async () => {};
  try {
    panel.reply({ status: 'succeeded', cards: [{ ...previous, canonicalCommand: true, payload: { kind: 'preference', operation: 'update', values: { logStock: false } } }] }, null, 'request');
    assert.equal(panel.cards[previous.id].canonicalCommand, true);
    assert.equal(panel.cards[previous.id].payload.values.logStock, false);
    assert.equal(panel.data.msgs.length, 1);
  } finally { chatlog.actionReceipt = original; }
});
test('模型永久操作草稿只生成专用核对卡，普通规范命令保留统一确认卡', () => {
  reset();
  const result = chat.fromLLM({ reply: '已拟好', actions: [
    { type: 'recycle.purge', payload: { collection: 'costs', id: 'old-cost' } },
    { type: 'stock.item.create', payload: { id: 'fert', name: '尿素', baseUnit: '袋' } }
  ] }, {});
  assert.equal(result.cards.length, 2);
  assert.equal(result.cards[0].ok, '去核对');assert.equal(result.cards[0].tagCls, 'red');
  assert.match(result.cards[0].warn, /再次核对/);
  assert.equal(result.cards[1].ok, '确认保存');assert.equal(result.cards[1].title, '新建库存品项');
});

test('legacy memory.add preserves full text and explicit plot and season scope', () => {
  reset();
  store.plots.save({ id: 'context-plot', name: '当前地', area: 10 });
  store.seasons.save({ id: 'context-season', plotId: 'context-plot', crop: 'wheat', sowDate: '2026-10-01' });
  const text = '北地小麦返青后需要先查看苗情再决定是否追肥，这条完整说明必须原样保留，不能截断成前四十个字。';
  assert.ok(text.length > 40);
  const result = chat.fromLLM({ reply: '已拟好', actions: [{ type: 'memory.add', text, plotId: 'target-plot', seasonId: 'target-season' }] }, { seasonId: 'context-season' });
  assert.equal(result.cards.length, 1);
  assert.deepEqual(result.cards[0].payload, { text, plotId: 'target-plot', seasonId: 'target-season' });
  assert.equal(result.cards[0].title, text);
  assert.equal(chat.execute(result.cards[0]).ok, true);
  const saved = store.memory.all()[0];
  assert.equal(saved.text, text);
  assert.equal(saved.plotId, 'target-plot');
  assert.equal(saved.seasonId, 'target-season');
});

test('embedded business panels preserve conversation state during click and swipe expansion', () => {
  reset();
  const panel = instance();
  panel.embedded = true;
  panel.ctx = { plotId: 'south', returnState: { scrollTop: 240 } };
  panel.data.text = '还没说完';
  panel.data.typing = true;
  panel.data.msgs = [{ id: 'saved', text: '这季花费' }];
  panel.history = [{ role: 'user', content: '问过的话' }];
  panel.cards = { card: { state: 'open' } };
  panel._messageHeight = 180;
  panel._following = false;
  const context = panel.ctx, messages = panel.data.msgs, history = panel.history, cards = panel.cards;
  for (const expand of [() => panel.toggleExpanded(), () => swipe(panel, 'header', 3, -90), () => swipe(panel, 'messages', 3, -90)]) {
    expand();
    assert.equal(panel.data.expanded, true);
    swipe(panel, 'header', 2, 90);
    assert.equal(panel.data.expanded, false);
    assert.equal(panel.ctx, context);
    assert.equal(panel.data.msgs, messages);
    assert.equal(panel.history, history);
    assert.equal(panel.cards, cards);
    assert.equal(panel.data.text, '还没说完');
    assert.equal(panel.data.typing, true);
    assert.equal(panel._following, false);
  }
});

test('short, horizontal, cancelled, multi-touch and standalone gestures do not toggle the panel', () => {
  reset();
  const panel = instance();
  panel.embedded = true;
  panel.triggerEvent = name => { if (name === 'expand') assert.fail('rejected gesture must not emit expansion'); };
  for (const surface of ['header', 'messages']) {
    for (const [horizontal, vertical] of [[0, -47], [100, -60], [0, 90], [0, 0]]) swipe(panel, surface, horizontal, vertical);
    const start = { currentTarget: { dataset: { advisorSurface: surface } }, touches: [{ identifier: 1, clientX: 100, clientY: 200 }] };
    const end = { changedTouches: [{ identifier: 1, clientX: 100, clientY: 100 }] };
    panel.onAdvisorTouchStart(start);
    panel.onAdvisorTouchCancel();
    panel.onAdvisorTouchEnd(end);
    panel.onAdvisorTouchStart(start);
    panel.onAdvisorTouchMove({ touches: [{ identifier: 1 }, { identifier: 2 }] });
    panel.onAdvisorTouchEnd(end);
    panel.onAdvisorTouchStart(start);
    panel.onAdvisorTouchEnd({ changedTouches: [{ identifier: 2, clientX: 100, clientY: 100 }] });
    panel.onAdvisorTouchStart(start);
    panel.onHide();
    panel.onAdvisorTouchEnd(end);
    assert.equal(panel.data.expanded, false);
  }
  panel.embedded = false;
  swipe(panel, 'header', 0, -100);
  assert.equal(panel.data.expanded, false);
});

test('homepage delegates the embedded advisor gestures to the shared component', () => {
  reset();
  const home = homepage();
  for (const name of ['onAdvisorExpand', 'onAdvisorKeyboard', 'onAdvisorSwipeStart', 'onAdvisorSwipeMove', 'onAdvisorSwipeEnd', 'measureAdvisor']) assert.equal(home[name], undefined);
  const markup = read('pages/index/index.wxml');
  assert.match(markup, /<advisor-panel[^>]*id="home-advisor"/);
  assert.doesNotMatch(markup, /bindtouchstart|home-panel-toggle/);
});

test('expanded messages scroll in either direction without collapsing or retriggering expansion', () => {
  reset();
  const panel = instance();
  panel.embedded = true;
  panel.data.expanded = true;
  panel.triggerEvent = () => assert.fail('normal message scroll cannot toggle expansion');
  for (const vertical of [-100, 100]) {
    swipe(panel, 'messages', 0, vertical);
    panel.onMessageScroll({ detail: { scrollHeight: 1600, scrollTop: 300 } });
    assert.equal(panel.data.expanded, true);
  }
  swipe(panel, 'header', 0, -100);
  assert.equal(panel.data.expanded, true);
});

test('workbench uses independent native scrolling and leaves shared panels available for business pages', () => {
  assert.match(read('pages/index/index.wxss'), /\.home-shell \{[^}]*flex: 1;[^}]*min-height: 0;[^}]*height: 0/);
  assert.match(read('pages/index/index.wxss'), /\.home-stream-panel \{[^}]*flex: 1;[^}]*min-height: 0;[^}]*height: 0/);
  assert.doesNotMatch(read('pages/index/index.js'), /hideTabBar|showTabBar/);
  const shared = read('utils/advisor-template.wxml');
  assert.doesNotMatch(shared, /panel-header|data-advisor-surface="header"/);
  assert.match(shared, /data-advisor-surface="messages"[^>]*bindtouchmove="onAdvisorTouchMove"/);
  assert.doesNotMatch(shared.match(/<scroll-view[^>]*class="body"[^>]*>/)[0], /catchtouchmove/);
});

test('standalone entry accepts encoded or native-decoded context and legacy season routes', () => {
  reset();
  const filename = path.join(__dirname, '../pages/chat/chat.js');
  let page;
  const contexts = [];
  vm.runInNewContext(read('pages/chat/chat.js'), { Page: value => { page = value; }, require: name => name.includes('tutorial.js') ? require('../utils/tutorial.js') : ({ data: {}, onLoad(context) { contexts.push(context); } }), wx }, { filename });
  const context = { sourcePage: 'index', seasonId: 'past', note: '50% 地块', ledgerRange: { filter: { currentGrowing: true } } };
  page.onLoad({ context: encodeURIComponent(JSON.stringify(context)) });
  page.onLoad({ context: JSON.stringify(context) });
  page.onLoad({ seasonId: 'legacy', taskId: 'task', history: '1' });
  for (const invalid of ['broken%xx', 'null', '[]', '3']) {
    page.onLoad({ context: invalid });
    assert.equal(contexts.at(-1).ledgerRange.filter.currentGrowing, true);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(contexts[0])), context);
  assert.deepEqual(JSON.parse(JSON.stringify(contexts[1])), context);
  assert.deepEqual(contexts[2], { seasonId: 'legacy', taskId: 'task', history: '1' });
});

test('scope and history selection keep expanded layout and save the outgoing unsent text', () => {
  reset();
  for (const selection of ['scope', 'history']) {
    const panel = instance();
    panel.embedded = true;
    panel.ctx = { plotId: 'south' };
    panel.data.expanded = true;
    panel.data.text = '南地待发送';
    panel.data.typing = true;
    panel.data.threadList = [{ key: 's_old' }];
    let loaded;
    panel.onLoad = context => { loaded = context; panel.ctx = context; };
    if (selection === 'scope') {
      panel.chooseScope();
      const index = panel.data.scopeOptions.findIndex(option => option.title === '全部在种季');
      panel.selectScope({ currentTarget: { dataset: { index } } });
      assert.ok(loaded.ledgerRange);
    } else {
      panel.chooseHistory({ currentTarget: { dataset: { key: 's_old' } } });
      assert.equal(loaded.seasonId, 'old');
    }
    assert.equal(panel.data.expanded, true);
    assert.equal(panel.data.typing, true);
    assert.equal(chatlog.loadDraft({ plotId: 'south' }), '南地待发送');
  }
});

test('page and embedded panel reuse one runtime and one message/card/composer template', () => {
  assert.match(read('pages/chat/chat.js'), /require\('\.\.\/\.\.\/utils\/advisor-runtime.js'\)/);
  assert.match(read('pages/chat/chat.js'), /Page\(tutorial\.decorate\(Object.assign\(\{\}, runtime/);
  assert.match(read('components/advisor-panel/advisor-panel.js'), /require\('\.\.\/\.\.\/utils\/advisor-runtime.js'\)/);
  assert.equal(read('pages/chat/chat.wxml').replace(/<coach-guide\b[^>]*\/>/, '').trim(), read('components/advisor-panel/advisor-panel.wxml').trim());
  assert.match(read('pages/chat/chat.wxml'), /<coach-guide id="tutorial-coach"/);
  assert.match(read('pages/chat/chat.wxss'), /advisor-template.wxss/);
  assert.match(read('components/advisor-panel/advisor-panel.wxss'), /advisor-template.wxss/);
});

test('shared advisor keeps only the scope selector, conversation and unified composer', () => {
  const template = read('utils/advisor-template.wxml');
  assert.doesNotMatch(template, /class="chips"|bindtap="tapChip"/);
  assert.doesNotMatch(read('utils/advisor-template.wxss'), /\.chips\s*\{/);
  assert.doesNotMatch(template, /panel-header|context-line|standalone-return|删除本段对话|只重试保存/);
  assert.match(template, /class="scope-selector" bindtap="chooseScope"/);
  assert.match(template, /class="tin"/);
  assert.match(template, /class="advisor-composer"/);
  assert.doesNotMatch(template, /legacyQuarantined|syncError|retrySync|待上传|待同步|回执/);
});

test('legacy opening cards never render ahead of the first real user query', () => {
  reset();
  const page = instance();
  page.applyPack({ msgs: [{ id: 'm0', role: 'ai', text: '旧开场提示' }, { id: 'user:1', role: 'me', text: '真实问题' }], cards: {} });
  assert.equal(page.data.msgs.length, 1);
  assert.equal(page.data.msgs[0].role, 'me');
  assert.deepEqual(page.history, [{ role: 'user', content: '真实问题' }]);
});

test('draft token preserves complete form data, validates kind before one-time consumption and isolates owner', () => {
  reset();
  const payload = { allocations: [{ seasonId: 'old', amount: 12 }, { seasonId: 'new', amount: 7 }], calc: { qty: 3, price: 6 }, debt: { amount: 19 }, materials: [{ name: '尿素', rate: 2, unit: '袋' }] };
  const token = entry.putDraft({ kind: 'cost', payload, context: { returnState: { scrollTop: 340 } } });
  assert.equal(entry.takeDraft(token, 'log'), null);
  memory.guyuji_openid = 'two'; authenticate('two');
  assert.equal(entry.takeDraft(token, 'cost'), null);
  memory.guyuji_openid = 'one'; authenticate('one');
  assert.deepEqual(entry.takeDraft(token, 'cost').payload, payload);
  assert.equal(entry.takeDraft(token, 'cost'), null);
});

test('draft expires without admitting stale business form data', () => {
  reset();
  const token = entry.putDraft({ kind: 'log', payload: { text: '旧草稿' } });
  const clock = Date.now;
  Date.now = () => clock() + entry.TTL + 1;
  try { assert.equal(entry.takeDraft(token, 'log'), null); } finally { Date.now = clock; }
});

test('thread scopes preserve legacy keys and isolate objects and filters, not return scroll or snapshots', () => {
  reset();
  assert.equal(chatlog.threadKey({}), 'g');
  assert.equal(chatlog.threadKey({ seasonId: 'old' }), 's_old');
  assert.equal(chatlog.threadKey({ taskId: 'task' }), 't_task');
  const first = { ledgerRange: { filter: { from: '2026-01-01', plotId: 'p' }, q: '尿素' } };
  const same = { ledgerRange: { q: '尿素', filter: { plotId: 'p', from: '2026-01-01' } }, returnState: { scrollTop: 44 }, rangeSnapshot: { capturedAt: 234 } };
  assert.equal(chatlog.threadKey(first), chatlog.threadKey(same));
  assert.notEqual(chatlog.threadKey(first), chatlog.threadKey({ ledgerRange: { filter: { plotId: 'p' }, q: '种子' } }));
  assert.notEqual(chatlog.threadKey({ plotId: 'p' }), chatlog.threadKey({ plotId: 'q' }));
});

test('unsent text survives thread and account switching without cloud upload', () => {
  reset();
  chatlog.saveDraft({ plotId: 'p' }, '还没说完');
  chatlog.saveDraft({ plotId: 'q' }, '另一块地');
  assert.equal(chatlog.loadDraft({ plotId: 'p' }), '还没说完');
  assert.equal(chatlog.status().pending, 0);
  memory.guyuji_openid = 'two'; authenticate('two');
  assert.equal(chatlog.loadDraft({ plotId: 'p' }), '');
  memory.guyuji_openid = 'one'; authenticate('one');
  assert.equal(chatlog.loadDraft({ plotId: 'q' }), '另一块地');
});

test('form draft tokens cannot survive a recreated account epoch', () => {
  reset();
  const token = entry.putDraft({ kind: 'cost', payload: { amount: 10 } });
  memory.guyuji_account_epoch_one = 2;
  assert.equal(entry.takeDraft(token, 'cost'), null);
});

test('message following uses the measured viewport rather than a fixed fallback height', () => {
  reset();
  const page = instance();
  page.createSelectorQuery = () => ({ select() { return this; }, boundingClientRect(callback) { callback({ height: 50 }); return this; }, exec() {} });
  page.onMessageScroll({ detail: { scrollHeight: 500, scrollTop: 100 } });
  assert.equal(page._following, false);
  page.onMessageScroll({ detail: { scrollHeight: 500, scrollTop: 460 } });
  assert.equal(page._following, true);
});

test('standalone Today return saves unsent text and reentry restores the same scoped draft', () => {
  reset();
  const restore = runtime.restoreRecords;
  runtime.restoreRecords = () => {};
  let destination;
  wx.switchTab = options => { destination = options.url; };
  try {
    const page = instance();
    const context = { sourcePage: 'index', ledgerRange: { filter: { currentGrowing: true }, version: 1 } };
    page.onLoad(context);
    page.onInput({ detail: { value: '还没写完，不发送' } });
    page.onKeyboardHeight({ detail: { height: 240 } });
    page.returnToday();
    assert.equal(destination, '/pages/index/index');
    assert.equal(chatlog.loadDraft(entry.normalizeContext(context)), '还没写完，不发送');
    page.onUnload();
    const reentered = instance();
    reentered.onLoad(context);
    assert.equal(reentered.data.text, '还没写完，不发送');
    assert.equal(reentered.data.typing, true);
    reentered.onUnload();
  } finally { runtime.restoreRecords = restore; }
});

test('guest drafts survive standalone navigation and scope changes without persistent or account storage', () => {
  reset();
  const auth = require('../utils/auth');
  const authenticated = auth.isAuthenticated, state = auth.state;
  let generation = 100;
  auth.isAuthenticated = () => false;
  auth.state = () => ({ status: 'guest', generation });
  wx.switchTab = () => {};
  wx.showActionSheet = options => options.success({ tapIndex: 0 });
  try {
    const context = { sourcePage: 'index', ledgerRange: { filter: { currentGrowing: true }, version: 1 } };
    const page = instance();
    page.onLoad(context);
    page.onInput({ detail: { value: '游客还没说完' } });
    const before = JSON.stringify(memory);
    page.chooseScope();
    assert.equal(page.data.text, '游客还没说完');
    page.returnToday();
    page.onUnload();
    const next = instance();
    next.onLoad(context);
    assert.equal(next.data.text, '游客还没说完');
    assert.equal(JSON.stringify(memory), before);
    next.onUnload();
    generation += 1;
    const newSession = instance();
    newSession.onLoad(context);
    assert.equal(newSession.data.text, '');
    newSession.onUnload();
  } finally { auth.isAuthenticated = authenticated; auth.state = state; }
});

test('standalone history selection reports the chosen thread back to the homepage', () => {
  reset();
  const page = instance();
  page.ctx = { sourcePage: 'index', returnState: { scrollTop: 240 } };
  page.data.threadList = [{ key: 's_past' }];
  page.onLoad = context => { page.ctx = context; };
  let event;
  page.getOpenerEventChannel = () => ({ emit: (name, context) => { event = { name, context }; } });
  page.chooseHistory({ currentTarget: { dataset: { key: 's_past' } } });
  assert.equal(event.name, 'advisorScope');
  assert.equal(event.context.threadKey, 's_past');
  assert.equal(event.context.seasonId, 'past');
  assert.equal(event.context.returnState.scrollTop, 240);
});

test('standalone history loads real pages and opens advisor memory from the same sheet', async () => {
  reset();
  const page = instance();
  page.requireLogin = () => true;
  const original = chatlog.call;
  const calls = [];
  chatlog.call = async (action, input) => {
    calls.push({ action, input });
    return input.cursor ? { items: [{ threadKey: 's_two', title: '西地', messageCount: 4 }] } : { items: [{ threadKey: 's_one', title: '东地', messageCount: 2 }], nextCursor: 'next' };
  };
  let destination;
  wx.navigateTo = value => { destination = value.url; };
  try {
    await page.openHistory();
    assert.equal(page.data.historyOpen, true);
    assert.deepEqual(page.data.threadList.map(item => item.key), ['s_one', 's_two']);
    assert.deepEqual(calls.map(call => call.input.cursor), [undefined, 'next']);
    page.goAdvisorMemory();
    assert.equal(destination, '/pages/advisor-settings/advisor-settings');
  } finally { chatlog.call = original; }
});

test('legacy conversations use one plain-language ownership decision', async () => {
  reset();
  memory[chatlog.LEGACY_KEY] = { g: { msgs: [{ id: 'old', role: 'me', text: '旧问题' }], cards: {}, updatedAt: 1 } };
  const page = instance();
  page.ctx = {};
  const modals = [];
  wx.showModal = value => modals.push(value);
  page.reviewLegacyOwnership();
  assert.equal(modals.length, 1);
  assert.match(modals[0].content, /带入当前账号/);
  assert.doesNotMatch(modals[0].content, /上传|同步|回执|隔离/);
  modals[0].success({ cancel: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(chatlog.legacyStatus().quarantined, false);
  assert.equal(memory.guyuji_chat_legacy_owner, undefined);
});

test('stop waiting leaves a queryable request and never invokes cancellation', () => {
  reset();
  const page = instance();
  page._activeReqId = 'req';
  page.data.sending = true;
  page.data.msgs = [{ id: 'thinking', thinking: true, role: 'ai' }];
  page.stopWaiting();
  assert.equal(page.data.sending, false);
  assert.equal(page.data.msgs[0].status, 'running');
  assert.equal(page.data.msgs[0].reqId, 'req');
  assert.match(page.data.msgs[0].text, /处理可能仍在继续/);
});

test('fresh home panel starts in voice mode while saved drafts and standalone keep text input', () => {
  reset();
  const filename = path.join(__dirname, '../utils/advisor-runtime.js');
  const sandbox = { module: { exports: {} }, require: name => require(path.resolve(path.dirname(filename), name)), requirePlugin: () => ({ getRecordRecognitionManager: () => ({}) }), wx, setInterval, clearInterval };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  const context = { sourcePage: 'index', homeConversation: true, threadKey: 'home-advisor' };
  const panel = instance(sandbox.module.exports);
  panel.embedded = true;
  panel.restoreRecords = () => {};
  panel.onLoad(context);
  assert.equal(panel.data.hasVoice, true);
  assert.equal(panel.data.typing, false);
  panel.toggleType();
  assert.equal(panel.data.typing, true);
  panel.toggleType();
  assert.equal(panel.data.typing, false);
  chatlog.saveDraft(context, '还没发出的提问');
  const restored = instance(sandbox.module.exports);
  restored.embedded = true;
  restored.restoreRecords = () => {};
  restored.onLoad(context);
  assert.equal(restored.data.text, '还没发出的提问');
  assert.equal(restored.data.typing, true);
  const standalone = instance(sandbox.module.exports);
  standalone.restoreRecords = () => {};
  standalone.onLoad({ ...context, threadKey: 'standalone-voice-default' });
  assert.equal(standalone.data.typing, true);
});

test('voice recognition requires independent voiceprint agreement before mic authorization and denied permission returns to text', () => {
  reset();
  const filename = path.join(__dirname, '../utils/advisor-runtime.js');
  let failInit = false;
  let authorizeCalls = 0;
  const recorder = { start() { throw new Error('must not start'); } };
  const sandbox = { module: { exports: {} }, require: name => require(path.resolve(path.dirname(filename), name)), requirePlugin: () => ({ getRecordRecognitionManager: () => { if (failInit) throw new Error('device recorder unavailable'); return recorder; } }), wx, setInterval, clearInterval };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  const page = instance(sandbox.module.exports);
  page.send = () => assert.fail('voice must not send automatically');
  page.initVoice();
  recorder.onStop({ result: '今天打药。' });
  assert.equal(page.data.text, '今天打药');
  assert.equal(page.data.voiceReview, true);
  assert.equal(chatlog.loadDraft({}), '今天打药');

  // Before consenting to 《声纹授权协议》, holdStart opens consent modal without calling wx.authorize
  wx.authorize = () => { authorizeCalls += 1; };
  page.holdStart();
  assert.equal(page.data.voiceConsentOpen, true);
  assert.equal(page.data.voiceConsentChecked, false);
  assert.equal(authorizeCalls, 0);

  // Accepting without checking the box stays blocked
  page.acceptVoiceConsent();
  assert.equal(page.data.voiceConsentOpen, true);
  assert.equal(authorizeCalls, 0);

  // Opening agreement navigates to independent subpackages/legal/voice page
  let navUrl = '';
  wx.navigateTo = opts => { navUrl = opts.url; };
  page.openVoiceAgreement();
  assert.equal(navUrl, '/subpackages/legal/voice');

  // Checking box and accepting records consent and requests scope.record
  page.toggleVoiceConsentCheck();
  assert.equal(page.data.voiceConsentChecked, true);
  wx.authorize = options => { authorizeCalls += 1; options.success(); };
  page.acceptVoiceConsent();
  assert.equal(page.data.voiceConsentOpen, false);
  assert.equal(authorizeCalls, 1);

  // After consent, denied mic permission cleanly falls back to text
  wx.authorize = options => options.fail();
  page.holdStart();
  assert.equal(page.data.typing, true);
  assert.equal(page.data.recording, false);
  failInit = true;
  wx.authorize = options => options.success();
  page.holdStart();
  assert.equal(page.data.hasVoice, false);
  assert.equal(page.data.recording, false);
  assert.equal(page.data.typing, true);
  assert.equal(page._voiceHeld, false);
});

test('editing a card passes only token in URL and leaves the card confirmable', () => {
  reset();
  const page = instance();
  const card = { id: 'card', type: 'cost.create', payload: { allocations: [{ seasonId: 'old', amount: 75 }], note: '私密备注' } };
  page.cards.card = card;
  page.data.msgs = [{ cards: [{ id: 'card', state: 'open' }] }];
  let url;
  wx.navigateTo = options => { url = options.url; };
  page.edit({ currentTarget: { dataset: { id: 'card' } } });
  assert.match(url, /^\/pages\/cost-edit\/cost-edit\?draftToken=/);
  assert.ok(!url.includes('私密备注'));
  const token = decodeURIComponent(url.split('draftToken=')[1]);
  assert.deepEqual(entry.takeDraft(token, 'cost').payload, card.payload);
  assert.equal(page.cardOpen('card'), true);
});

test('oversized and unsupported photos are rejected before any inference or encoding', () => {
  reset();
  const page = instance();
  page.newRequest = () => assert.fail('invalid photo cannot begin request');
  for (const file of [{ tempFilePath: '/tmp/photo.jpg', size: 6 * 1024 * 1024 }, { tempFilePath: '/tmp/photo.gif', size: 100 }, { tempFilePath: '/tmp/photo.png', size: 0 }]) {
    wx.chooseMedia = options => options.success({ tempFiles: [file] });
    page.photo();
  }
  const toasts = [];
  wx.showToast = options => toasts.push(options.title);
  wx.chooseMedia = options => options.fail({ errMsg: 'chooseMedia:fail auth deny' });
  page.photo();
  assert.equal(page.data.typing, true);
  assert.match(toasts.at(-1), /文字/);
  wx.chooseMedia = options => options.fail({ errMsg: 'chooseMedia:fail cancel' });
  page.photo();
  assert.equal(toasts.length, 1);
});

test('request forwards the selected season snapshot without unrelated season metadata', async () => {
  reset();
  store.plots.save({ id: 'p', name: '南地', area: 10 });
  store.seasons.save({ id: 'old', plotId: 'p', crop: 'wheat', sowDate: '2025-10-01', status: 'done' });
  store.seasons.save({ id: 'new', plotId: 'p', crop: 'wheat', sowDate: '2026-10-01', status: 'growing' });
  const snapshot = { title: '南地往季', records: [{ id: 'cost', amount: 12 }], seasons: [{ id: 'old', seasonId: 'old', plotId: 'p' }] };
  let seen;
  wx.cloud = { callFunction: async options => { seen = options.data; return { result: { ok: true, reqId: 'request', reply: '已读', actions: [] } }; } };
  await chat.ask('看往季', { plotId: 'p', ledgerRange: { filter: { seasonId: 'old' } }, rangeSnapshot: snapshot }, null, [], 'request');
  assert.deepEqual(seen.context.rangeSnapshot, snapshot);
  assert.equal(seen.context.seasons.length, 1);
  assert.equal(seen.context.seasons[0].id, 'old');
  assert.equal(seen.context.plots.length, 1);
  assert.ok(seen.context.seasons.every(season => season.id === season.seasonId && season.plotId === 'p'));
});

test('plot, growing-only and global scopes each send matching model metadata and memory', async () => {
  reset();
  store.plots.save({ id: 'p', name: '南地', area: 10 });
  store.plots.save({ id: 'q', name: '北地', area: 20 });
  store.seasons.save({ id: 'past', plotId: 'p', crop: 'wheat', sowDate: '2025-10-01', status: 'done' });
  store.seasons.save({ id: 'current-p', plotId: 'p', crop: 'wheat', sowDate: '2026-10-01', status: 'growing' });
  store.seasons.save({ id: 'current-q', plotId: 'q', crop: 'corn', sowDate: '2026-09-01', status: 'growing' });
  store.memory.add({ text: '南地往季记忆', plotId: 'p', seasonId: 'past' });
  store.memory.add({ text: '北地在种记忆', plotId: 'q', seasonId: 'current-q' });
  store.memory.add({ text: '全局记忆' });
  wx.cloud = { callFunction: async options => ({ result: { ok: true, reqId: options.data.reqId, reply: '已读', actions: [] } }) };
  async function contextFor(context, reqId) {
    await chat.ask('看看', context, null, [], reqId);
    return chatlog.requestInput(context, reqId).context;
  }
  const plot = await contextFor({ plotId: 'p' }, 'scope-plot');
  assert.deepEqual(plot.plots.map(item => item.plotId), ['p']);
  assert.deepEqual(plot.seasons.map(item => item.id).sort(), ['current-p', 'past']);
  assert.deepEqual(plot.memory.map(item => item.text).sort(), ['南地往季记忆', '全局记忆'].sort());
  const growing = await contextFor({ ledgerRange: { filter: { currentGrowing: true } } }, 'scope-growing');
  assert.deepEqual(growing.seasons.map(item => item.id).sort(), ['current-p', 'current-q']);
  assert.deepEqual(growing.memory.map(item => item.text).sort(), ['北地在种记忆', '全局记忆'].sort());
  const global = await contextFor({}, 'scope-global');
  assert.equal(global.plots.length, 2);
  assert.equal(global.seasons.length, 3);
  assert.equal(global.memory.length, 3);
  const ledger = await contextFor({ scopeType: 'ledger' }, 'scope-ledger');
  assert.equal(ledger.scopeType, 'ledger');
  assert.equal(ledger.ledgerRange, null);
  assert.equal(ledger.seasons.length, 3);
  assert.notEqual(chatlog.threadKey({ scopeType: 'ledger' }), chatlog.threadKey({}));
});

test('homepage renders three farm pulse pills, full-height advisor stream and tutorial guide', () => {
  const home = read('pages/index/index.wxml');
  assert.match(home, /class="pulse-pills"/);
  assert.match(home, /weatherTemp.*weatherPlaceShort/);
  assert.match(home, /homeTaskCount/);
  assert.match(home, /unpaidPayableText/);
  assert.equal((home.match(/<advisor-panel /g) || []).length, 1);
  assert.match(home, /mode="stream"/);
  assert.match(home, /<global-history-drawer/);
  assert.match(home, /<coach-guide/);
  assert.ok(!/class="mbar|class="alertbar|class="card sbs/.test(home));
});

test('home insight follow-up only prefill the shared advisor and never sends automatically', () => {
  reset();
  const panel = instance();
  panel.ctx = { homeConversation: true, threadKey: 'home-advisor' };
  const before = JSON.stringify(panel.data.msgs);
  panel.openHomeIntent('advisor', { prompt: '东地：查苗，今天该怎么安排？' });
  assert.equal(panel.data.text, '东地：查苗，今天该怎么安排？');
  assert.equal(panel.data.homeFocus, true);
  assert.equal(JSON.stringify(panel.data.msgs), before);
  assert.equal(panel._activeReqId, undefined);
});

test('home insight follow-up preserves a non-empty draft unless replacement is explicitly confirmed', () => {
  reset();
  const panel = instance();
  panel.data.text = '还没发送的原草稿';
  let dialog;
  wx.showModal = options => { dialog = options; };
  panel.openHomeIntent('advisor', { prompt: '新的追问' });
  assert.equal(panel.data.text, '还没发送的原草稿');
  assert.equal(dialog.confirmText, '替换');
  assert.equal(dialog.cancelText, '保留');
  dialog.success({ confirm: false });
  assert.equal(panel.data.text, '还没发送的原草稿');
  panel.openHomeIntent('advisor', { prompt: '新的追问' });
  dialog.success({ confirm: true });
  assert.equal(panel.data.text, '新的追问');
});

test('inline context switch keeps each draft and suppresses stale runtime rendering', () => {
  reset();
  const filename = path.join(__dirname, '../components/advisor-panel/advisor-panel.js');
  let component;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Component: definition => { component = definition; }, require: name => require(path.resolve(path.dirname(filename), name)), wx }, { filename });
  const panel = Object.assign({}, component.methods, { properties: { context: { plotId: 'p' } }, data: {}, events: [], setData(update) { Object.assign(this.data, update); }, triggerEvent(name, detail) { this.events.push({ name, detail }); } });
  const restore = runtime.restoreRecords;
  runtime.restoreRecords = () => {};
  try {
    component.lifetimes.attached.call(panel);
    panel.onInput({ detail: { value: '南地还没写完' } });
    const first = panel._runtime;
    panel.setContext({ plotId: 'q' });
    assert.notEqual(panel._runtime, first);
    assert.equal(first._closed, true);
    assert.equal(panel.data.text, '');
    first.setData({ text: '迟到的旧线程结果' });
    assert.equal(panel.data.text, '');
    panel.onInput({ detail: { value: '北地草稿' } });
    panel.setContext({ plotId: 'p', returnState: { scrollTop: 20 } });
    assert.equal(panel.data.text, '南地还没写完');
    const same = panel._runtime;
    panel.setContext({ plotId: 'p', returnState: { scrollTop: 900 } });
    assert.equal(panel._runtime, same);
    assert.equal(panel._runtime.ctx.returnState.scrollTop, 900);
    panel.toggleExpanded();
    panel.setContext({ plotId: 'q' });
    assert.equal(panel.data.expanded, true);
    assert.equal(panel._runtime.data.expanded, true);
    assert.equal(panel.data.text, '北地草稿');
    panel.setContext({ plotId: 'p' });
    assert.equal(panel.data.expanded, true);
    assert.equal(panel.data.text, '南地还没写完');
    component.lifetimes.detached.call(panel);
    assert.equal(chatlog.loadDraft({ plotId: 'p' }), '南地还没写完');
    assert.equal(chatlog.loadDraft({ plotId: 'q' }), '北地草稿');
  } finally { runtime.restoreRecords = restore; }
});

test('inline panel rejects cached identity as a session and reinitializes on session change', () => {
  reset();
  const auth = require('../utils/auth');
  const authenticated = auth.isAuthenticated, state = auth.state, restore = runtime.restoreRecords;
  let live = false;
  auth.isAuthenticated = () => live;
  auth.state = () => ({ status: live ? 'authenticated' : 'guest', generation: live ? 2 : 1 });
  runtime.restoreRecords = () => {};
  const filename = path.join(__dirname, '../components/advisor-panel/advisor-panel.js');
  let component;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Component: value => { component = value; }, require: name => require(path.resolve(path.dirname(filename), name)), wx }, { filename });
  const panel = Object.assign({}, component.methods, { properties: { context: {} }, data: {}, setData(update) { Object.assign(this.data, update); }, triggerEvent() {} });
  try {
    component.lifetimes.attached.call(panel);
    component.pageLifetimes.show.call(panel);
    assert.equal(panel.data.guest, true);
    const guest = panel._runtime;
    live = true;
    component.pageLifetimes.show.call(panel);
    assert.notEqual(panel._runtime, guest);
    assert.equal(panel.data.guest, false);
    component.lifetimes.detached.call(panel);
  } finally { auth.isAuthenticated = authenticated; auth.state = state; runtime.restoreRecords = restore; }
});

test('inline close returns original view state and keyboard/expand events remain component-scoped', () => {
  reset();
  const page = instance();
  page.ctx.returnState = { view: 'calendar', scrollTop: 240 };
  const events = [];
  page.triggerEvent = (name, detail) => events.push({ name, detail });
  page.onKeyboardHeight({ detail: { height: 260 } });
  page.toggleExpanded();
  page.closePanel();
  assert.deepEqual(events, [{ name: 'keyboard', detail: { height: 260 } }, { name: 'expand', detail: { expanded: true } }, { name: 'close', detail: { returnState: { view: 'calendar', scrollTop: 240 } } }]);
  page.onHide();
  assert.equal(events.at(-1).detail.height, 0);
});

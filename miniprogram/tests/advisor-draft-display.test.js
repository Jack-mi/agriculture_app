const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticate, clientFixture } = require('./account-test-db');
clientFixture();
const runtime = require('../utils/advisor-runtime');
const chat = require('../utils/chat');
const chatlog = require('../utils/chatlog');
const store = require('../utils/store');
const activity = require('../utils/activity');

const event = (id, value) => ({ currentTarget: { dataset: { id, req: id, value } } });
function panel(card) {
  const memory = {};
  const toasts = [];
  global.wx = {
    getStorageSync: key => memory[key],
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    showToast: options => toasts.push(options.title),
    showModal: options => { memory.modal = options; }
  };
  authenticate('display-fixture');
  store.replaceAll({});
  const instance = Object.assign({}, runtime, {
    ctx: {}, cards: { [card.id]: card }, history: [], _account: 'display-fixture', _closed: false,
    data: { msgs: [] }, setData(update) { Object.assign(this.data, update); }, persist() {},
    memory, toasts
  });
  instance.data.msgs = [{ id: 'answer', reqId: card.id, cards: [instance.viewCard(card)] }];
  return instance;
}

test('more expands only the view and survives projection without changing the canonical card or receipt', () => {
  const card = { id: 'edit', type: 'cost.update', draftVersion: 3, payload: { costId: 'original' }, rows: ['金额 10 元'], warn: '请核对结款' };
  const instance = panel(card);
  const before = JSON.stringify(card);
  assert.equal(instance.data.msgs[0].cards[0].moreOpen, false);
  assert.equal(instance.data.msgs[0].cards[0].hasOriginal, true);
  instance.toggleCardMore(event(card.id));
  const view = instance.data.msgs[0].cards[0];
  assert.equal(view.moreOpen, true);
  assert.equal(instance.viewCard(view).moreOpen, true);
  assert.equal(instance.viewCard(view).hasOriginal, true);
  instance.checkCard(event(card.id));
  assert.equal(instance.memory.modal.title, '核对后再确认');
  assert.equal(instance.memory.modal.content, '金额 10 元\n请核对结款');
  let destination;
  wx.navigateTo = options => { destination = options.url; };
  instance.originalRecord(event(card.id));
  assert.equal(destination, '/pages/cost-detail/cost-detail?id=original');
  instance.toggleCardMore(event(card.id));
  assert.equal(instance.data.msgs[0].cards[0].moreOpen, false);
  assert.equal(JSON.stringify(card), before);
  assert.equal(chatlog.actionReceipt(card), null);
});

test('new drafts hide unrelated parent records and proposed targets, completed receipts remain reachable', () => {
  for (const type of ['cost.create', 'log.create', 'task.create', 'plot.create']) {
    const card = { id: type, type, payload: { plotId: 'parent', seasonId: 'parent' } };
    const instance = panel(card);
    assert.equal(instance.viewCard(card).hasOriginal, false);
    const entityType = type.split('.')[0];
    chatlog.prepareLocal(card, { status: 'prepared', targets: [{ entityType, entityId: 'proposed' }] });
    assert.equal(instance.viewCard(card).hasOriginal, false);
    chatlog.prepareLocal(card, { status: 'completed', targets: [{ entityType, entityId: 'saved' }] });
    instance.toggleCardMore(event(card.id));
    assert.equal(instance.data.msgs[0].cards[0].hasOriginal, true);
  }
});

test('receipt aliases keep saved original records reachable without exposing proposed create targets', () => {
  const routes = { grainSale: 'cost-detail', debt: 'cost-detail', stage: 'season', harvest: 'season' };
  for (const [entityType, route] of Object.entries(routes)) {
    const card = { id: entityType, type: entityType + '.create', payload: {} };
    const instance = panel(card);
    const before = JSON.stringify(card);
    const target = { entityType, entityId: 'saved/' + entityType };
    let destination;
    wx.navigateTo = options => { destination = options.url; };
    for (const status of ['prepared', 'completed', 'cloudApplied', 'localSavedAwaitingSync']) {
      chatlog.prepareLocal(card, { status, targets: [target] });
      const receipt = JSON.stringify(chatlog.actionReceipt(card));
      const hasOriginal = status !== 'prepared';
      assert.equal(instance.viewCard(card).hasOriginal, hasOriginal, entityType + ' ' + status);
      instance.toggleCardMore(event(card.id));
      const view = instance.data.msgs[0].cards[0];
      assert.equal(view.moreOpen, true);
      assert.equal(view.hasOriginal, hasOriginal);
      assert.equal(instance.viewCard(view).hasOriginal, hasOriginal);
      if (hasOriginal) {
        instance.originalRecord(event(card.id));
        assert.equal(destination, '/pages/' + route + '/' + route + '?id=' + encodeURIComponent(target.entityId));
      }
      instance.toggleCardMore(event(card.id));
      assert.equal(JSON.stringify(chatlog.actionReceipt(card)), receipt);
      assert.equal(JSON.stringify(card), before);
    }
    chatlog.prepareLocal(card, { status: 'cloudApplied', targets: [{ entityType, entityId: '' }] });
    assert.equal(instance.viewCard(card).hasOriginal, false);
  }
});

test('task preview cancellation is still reversible and never saves a task', () => {
  const card = { id: 'preview', type: 'task.create', payload: {} };
  const instance = panel(card);
  instance.ctx = { homeConversation: true };
  instance.data.msgs[0].cards = [instance.viewCard(card)];
  assert.equal(instance.data.msgs[0].cards[0].taskPreview, true);
  instance.toggleCardMore(event(card.id));
  instance.closeTaskPreview(event(card.id));
  assert.equal(instance.data.msgs[0].cards[0].state, 'closed');
  instance.reopenTaskPreview(event(card.id));
  assert.equal(instance.cardOpen(card.id), true);
  assert.equal(store.tasks.all().length, 0);
  assert.equal(chatlog.actionReceipt(card), null);
});

test('icon feedback sends the original payload once per request and preserves the chosen state', () => {
  for (const value of ['helpful', 'unhelpful']) {
    const instance = panel({ id: value, type: 'cost.create' });
    instance.feedback(event(value, 'invalid'));
    assert.equal(instance.data.msgs[0].feedback, undefined);
    instance.feedback(event(value, value));
    instance.feedback(event(value, value === 'helpful' ? 'unhelpful' : 'helpful'));
    assert.equal(instance.data.msgs[0].feedback, value);
    const events = instance.memory[activity.KEY + 'display-fixture'];
    assert.equal(events.length, 1);
    const { name, source, reqId, status, entityType, entityId } = events[0];
    assert.deepEqual({ name, source, reqId, status, entityType, entityId }, {
      name: 'ai_answer_feedback', source: 'ai', reqId: value, status: value, entityType: 'request', entityId: value
    });
  }
});

test('original confirm rejects missing fields and draft conflicts before any business write', async () => {
  const claim = chatlog.claimAction;
  const call = chatlog.call;
  try {
    for (const scenario of ['missing', 'conflict']) {
      const card = { id: scenario, actionId: scenario, reqId: scenario, type: 'plot.create', draftVersion: 1, payload: { name: scenario === 'missing' ? '' : '东地', area: 10 } };
      const instance = panel(card);
      chatlog.claimAction = async () => ({ claimed: true, claimToken: 'fixture', action: { status: 'claimed', draftVersion: scenario === 'conflict' ? 2 : 1 } });
      chatlog.call = async () => assert.fail('invalid cards must not prepare a canonical command');
      instance.toggleCardMore(event(card.id));
      await instance.confirm(event(card.id));
      assert.equal(store.plots.all().length, 0);
      assert.notEqual(instance.data.msgs[0].cards[0].state, 'done');
      assert.equal(chatlog.actionReceipt(card).command, undefined);
      assert.equal(store.business.entry('ai_' + card.actionId + ':command'), undefined);
      if (scenario === 'conflict') {
        assert.equal(instance.cardOpen(card.id), true);
        assert.match(instance.toasts.at(-1), /草稿已变化/);
      } else {
        assert.equal(instance.data.msgs[0].cards[0].state, 'uncertain');
      }
    }
  } finally { chatlog.claimAction = claim; chatlog.call = call; }
});

test('unknown confirmation blocks repeat saves and queries the original action before reopening', async () => {
  const card = { id: 'unknown', actionId: 'unknown', reqId: 'unknown', type: 'plot.create', draftVersion: 1, payload: { name: '东地', area: 10 } };
  const instance = panel(card);
  const claim = chatlog.claimAction;
  const reconcile = chatlog.reconcileAction;
  let attempts = 0;
  try {
    chatlog.claimAction = async () => { attempts += 1; throw new Error('result unknown'); };
    await instance.confirm(event(card.id));
    assert.equal(instance.data.msgs[0].cards[0].state, 'uncertain');
    await instance.confirm(event(card.id));
    assert.equal(attempts, 1);
    chatlog.reconcileAction = async original => {
      assert.equal(original, card);
      return { action: { status: 'draft', draftVersion: 1 } };
    };
    await instance.reconcileCard(event(card.id));
    assert.equal(instance.cardOpen(card.id), true);
    assert.equal(store.plots.all().length, 0);
    assert.match(instance.toasts.at(-1), /尚未执行/);
  } finally { chatlog.claimAction = claim; chatlog.reconcileAction = reconcile; }
});

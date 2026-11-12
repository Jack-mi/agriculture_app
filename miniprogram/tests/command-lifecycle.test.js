const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticate, clientFixture } = require('./account-test-db');
clientFixture();
const memory = {};
global.wx = { getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = value; }, removeStorageSync: key => { delete memory[key]; } };
const store = require('../utils/store');

function setup() {
  authenticate();
  store.replaceAll({});
  store.executeBusiness('plot.create', { id: 'plot', name: '东地', areaDecimal: '10' });
  store.executeBusiness('season.start', { id: 'season', plotId: 'plot', crop: 'wheat', sowDate: '2026-01-01' });
}

test('task.reopen恢复原待办并保留其他状态', () => {
  setup();
  store.executeBusiness('task.create', { id: 'task', seasonId: 'season', title: '浇地', dueStart: '2026-11-01', source: 'user' });
  store.executeBusiness('task.complete', { taskId: 'task', date: '2026-11-01' });
  store.executeBusiness('task.reopen', { taskId: 'task', reason: '实际还没完成' });
  assert.equal(store.tasks.get('task').status, 'open');
  assert.equal(store.tasks.get('task').doneAt, '');
  assert.equal(store.business.pending().at(-1).command.commandType, 'task.reopen');
});

test('memory edit updates both stored text fields so history and page do not show stale content', () => {
  setup();
  store.executeBusiness('memory.create', { id: 'memory', userText: '原说明', scope: {}, sourceMessageId: 'manual' });
  store.executeBusiness('memory.update', { memoryId: 'memory', userText: '新说明', sourceMessageId: 'manual' });
  assert.equal(store.memory.get('memory').text, '新说明');
  assert.equal(store.memory.get('memory').userText, '新说明');
});

test('recurring.toggle只启停提醒，recurring.remove不影响已存账', () => {
  setup();
  store.executeBusiness('recurring.create', { id: 'rule', name: '地租', dir: 'out', category: 'asset', frequency: 'month', day: 1, startAt: '2026-01-01', calc: { mode: 'fixed', amount: 100 }, enabled: true });
  store.executeBusiness('cost.create', { id: 'cost', dir: 'out', date: '2026-11-01', category: 'asset', totalCents: 10000, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unknown' } });
  store.executeBusiness('recurring.toggle', { ruleId: 'rule', enabled: false });
  assert.equal(store.recurring.get('rule').enabled, false);
  store.executeBusiness('recurring.toggle', { ruleId: 'rule', enabled: true });
  assert.equal(store.recurring.get('rule').enabled, true);
  store.executeBusiness('recurring.remove', { ruleId: 'rule' });
  assert.ok(store.recurring.get('rule').deletedAt);
  assert.equal(store.costs.get('cost').totalCents, 10000);
});

test('a paused rule permits explicit missed-period bookkeeping without resuming reminders', () => {
  setup();
  store.executeBusiness('recurring.create', { id: 'rule', name: '地租', dir: 'out', category: 'asset', frequency: 'month', day: 1, startAt: '2026-01-01', calc: { mode: 'fixed', amount: 100 }, enabled: false });
  const costPayload = { id: 'missed-cost', dir: 'out', date: '2026-11-01', category: 'asset', totalCents: 10000, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 10000, attributionState: 'active' }], calc: { mode: 'fixed' }, settlement: { state: 'unknown' } };
  store.executeBusiness('recurring.recordOccurrence', { ruleId: 'rule', occurrenceKey: 'rule:M:2026-11', date: '2026-11-01', costPayload });
  assert.equal(store.costs.get('missed-cost').totalCents, 10000); assert.equal(store.recurring.get('rule').enabled, false);
  assert.throws(() => store.executeBusiness('recurring.recordOccurrence', { ruleId: 'rule', occurrenceKey: 'rule:M:2026-11', date: '2026-11-01', costPayload: { ...costPayload, id: 'duplicate' } }), error => error.code === 'OCCURRENCE_ALREADY_RECORDED');
  assert.equal(store.costs.get('duplicate'), undefined);
});

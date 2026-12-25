const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { authenticate } = require('./account-test-db');

const storage = {}, modals = [], routes = [], messages = [], writes = [];
global.wx = {
  getStorageSync: key => storage[key],
  setStorageSync: (key, value) => { storage[key] = JSON.parse(JSON.stringify(value)); },
  removeStorageSync: key => { delete storage[key]; },
  showModal: options => modals.push(options),
  showToast: options => messages.push(options.title),
  navigateTo: options => routes.push(options),
  navigateBack() {}, setNavigationBarTitle() {}
};
global.getApp = () => null;
const auth = authenticate('one');
const store = require('../utils/store');
const U = require('../utils/util');
const pref = require('../utils/pref');
U.today = () => '2026-11-10';
const executeBusiness = store.executeBusiness;
store.executeBusiness = (...args) => {
  const result = executeBusiness(...args);
  writes.push({ owner: auth.requireSession().openid, command: result.command });
  return result;
};

function seed({ owner = 'one', installment = false, sub } = {}) {
  authenticate(owner);
  store.replaceAll({ _owner: owner, plots: [{ id: 'p1', name: 'Field', area: 10 }], seasons: [{ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-11-01', status: 'growing' }] });
  const payload = { id: 'rule', name: 'Original rule', dir: 'out', category: 'asset', frequency: 'month', day: 31, startAt: '2026-01-31', calc: { mode: 'fixed', amount: 100 }, enabled: true };
  if (sub !== undefined) payload.sub = sub;
  if (installment) Object.assign(payload, { installTotalCents: 120000, installPeriods: 12 });
  store.executeBusiness('recurring.create', payload);
  if (installment) {
    store.executeBusiness('recurring.recordOccurrence', { ruleId: 'rule', occurrenceKey: 'rule:I:1', date: '2026-01-31', costPayload: { id: 'paid-period', dir: 'out', date: '2026-01-31', category: 'asset', totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 10000, attributionState: 'active' }], calc: { mode: 'fixed' }, settlement: { state: 'unknown' } } });
  }
  storage[pref.accountKey('guyuji_last_cat')] = { dir: 'out', cat: 'asset', sub: 'Recent machinery' };
  modals.length = 0; routes.length = 0; messages.length = 0; writes.length = 0;
}

const FINANCE_PAGES = new Set(['report', 'stock', 'recurring', 'tags', 'trash', 'funds', 'budget', 'keypanel', 'balance', 'ledger-settings']);
function page(name, query = {}) {
  const filename = FINANCE_PAGES.has(name)
    ? path.join(__dirname, '../subpackages/finance', name, name + '.js')
    : path.join(__dirname, '../pages', name, name + '.js');
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: Module.createRequire(filename), Page: value => { definition = value; }, wx: global.wx, getApp: global.getApp, setTimeout: () => 0, clearTimeout }, { filename });
  const instance = Object.assign({}, definition, {
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        const segments = key.replace(/\[(\d+)\]/g, '.$1').split('.');
        let target = this.data;
        for (const segment of segments.slice(0, -1)) target = target[segment] || (target[segment] = {});
        target[segments.at(-1)] = value;
      }
    },
    getOpenerEventChannel() { return { emit() {} }; }
  });
  instance.onLoad(query);
  if (instance.onShow) instance.onShow();
  return instance;
}
const event = id => ({ currentTarget: { dataset: { id } } });
const changedRule = () => { store.recurring.get('rule').name = 'Changed elsewhere'; };

test('period prefill keeps March 31 and blank rule subtype without choosing the current season', async () => {
  seed();
  const recurring = page('recurring'); recurring.choosePeriod(event('rule'));
  modals.at(-1).success({ confirm: true, content: '2026-03-31' });
  const query = Object.fromEntries(new URLSearchParams(routes.at(-1).url.split('?')[1]));
  const editor = page('cost-edit', query);
  assert.equal(editor.data.recurringDate, '2026-03-31'); assert.equal(editor.data.date, '2026-03-31');
  assert.equal(editor.data.sub, ''); assert.equal(editor.data.total, 100);
  assert.equal(editor.data.picked.length, 0);
  await editor.save(false); assert.equal(writes.length, 0);
  editor.toggleSeason(event('p1'));
  await editor.save(false);
  assert.equal(writes.length, 1);
  const saved = store.costs.all()[0];
  assert.equal(saved.date, '2026-03-31'); assert.equal(saved.recurringDate, '2026-03-31');
  assert.equal(saved.occurrenceKey, 'rule:M:2026-03'); assert.equal(saved.subtypeName, '');
  assert.equal(saved.allocationLedger[0].plotId, 'p1');
  assert.equal(saved.allocationLedger[0].seasonId, null);
  assert.equal(store.recurring.get('rule').occurrences.length, 1);
});

test('explicit rule subtype and explicitly selected season survive period prefill', () => {
  seed({ sub: 'Rule subtype' });
  const editor = page('cost-edit', { recurring: 'rule', recurringDate: '2026-03-31', seasonId: 's1' });
  assert.equal(editor.data.sub, 'Rule subtype'); assert.deepEqual(Array.from(editor.data.picked), ['p1']);
});

test('canonical and legacy billed acreage stays at 12 mu when selecting a 10 mu season', () => {
  for (const mode of ['perMu', 'perMuPrice']) {
    for (const areaSource of ['canonical', 'legacy-calc', 'legacy-rule']) {
      seed();
      const rule = store.recurring.get('rule');
      Object.assign(rule, { mode, dir: mode === 'perMuPrice' ? 'in' : 'out', category: mode === 'perMuPrice' ? 'service' : 'asset', amount: 0, unitPrice: 30, calc: { mode, unitPriceDecimal: '30' } });
      if (areaSource === 'canonical') Object.assign(rule.calc, { areaMuDecimal: '12', mu: 99 });
      if (areaSource === 'legacy-calc') rule.calc.mu = 12;
      if (areaSource === 'legacy-rule') rule.mu = 12;
      const before = JSON.stringify(rule);
      const editor = page('cost-edit', { recurring: 'rule', recurringDate: '2026-03-31' });
      assert.equal(editor.data.muExpr, '12'); assert.equal(editor.data.muTouched, true);
      editor.toggleSeason(event('p1'));
      assert.equal(store.plots.get('p1').area, 10);
      assert.equal(editor.data.muExpr, '12'); assert.equal(editor.data.total, 360);
      assert.equal(JSON.stringify(rule), before); assert.equal(writes.length, 0);
    }
  }
});

test('saveRec can create a new rule from a valid period form without changing the original binding', () => {
  seed();
  const editor = page('cost-edit', { recurring: 'rule', recurringDate: '2026-03-31', seasonId: 's1' });
  const original = JSON.stringify(store.recurring.get('rule'));
  const target = editor._recurringTarget;
  editor.openRec(); editor.saveRec();
  assert.equal(writes.length, 1); assert.equal(writes[0].command.commandType, 'recurring.create');
  assert.notEqual(writes[0].command.payload.id, 'rule');
  assert.equal(writes[0].command.payload.startAt, '2026-03-31');
  assert.equal(JSON.stringify(store.recurring.get('rule')), original);
  assert.equal(editor._recurringTarget, target);
  assert.equal(editor.checkRecurring().id, 'rule');
});

test('February recorded period rejects duplicate selection while March remains available', () => {
  seed();
  store.recurring.get('rule').occurrences.push({ key: 'rule:M:2026-02', costId: 'february', date: '2026-02-28' });
  const recurring = page('recurring'); recurring.choosePeriod(event('rule'));
  modals.at(-1).success({ confirm: true, content: '2026-02-28' });
  assert.equal(routes.length, 0); assert.equal(writes.length, 0);
  recurring.choosePeriod(event('rule')); modals.at(-1).success({ confirm: true, content: '2026-03-31' });
  assert.equal(routes.length, 1);
});

for (const change of ['version', 'account', 'date', 'period', 'target', 'deleted']) {
  test('period save refuses ' + change + ' drift without changing the rule or writing a bill', async () => {
    seed();
    const editor = page('cost-edit', { recurring: 'rule', recurringDate: '2026-03-31', seasonId: 's1' });
    if (change === 'version') changedRule();
    if (change === 'deleted') store.recurring.get('rule').deletedAt = 1;
    if (change === 'account') seed({ owner: 'two' });
    if (change === 'date') editor.data.date = '2026-11-10';
    if (change === 'period') editor.data.recurringDate = '2026-04-30';
    if (change === 'target') editor.data.recurringId = 'other';
    const before = JSON.stringify(store.db());
    await editor.save(false);
    assert.equal(writes.length, 0); assert.equal(JSON.stringify(store.db()), before);
    assert.match(messages.at(-1), /已变化/);
    editor.openRec(); editor.saveRec();
    assert.equal(writes.length, 0); assert.equal(JSON.stringify(store.db()), before);
    assert.match(messages.at(-1), /已变化/);
  });
}

test('stale recurring editor never overwrites changed fields or reenables a paused rule', () => {
  seed(); const recurring = page('recurring'); recurring.openEdit(event('rule'));
  changedRule(); store.recurring.get('rule').enabled = false;
  recurring.save(); assert.equal(writes.length, 0);
  assert.equal(store.recurring.get('rule').name, 'Changed elsewhere'); assert.equal(store.recurring.get('rule').enabled, false);
});

test('unchanged recurring edits and toggle save normally, new editor stays account-bound', () => {
  seed(); const recurring = page('recurring'); recurring.openEdit(event('rule'));
  recurring.toggleEnabled(); recurring.save();
  assert.equal(writes.length, 1); assert.equal(store.recurring.get('rule').enabled, false);
  recurring.openNew(); recurring.setData({ 'edit.name': 'New rule', 'edit.amount': '10' });
  seed({ owner: 'two' }); recurring.save(); assert.equal(writes.length, 0);
});

for (const method of ['remove', 'choosePeriod']) {
  for (const change of ['version', 'account', 'cancel']) {
    test(method + ' rejects ' + change + ' after native dialog opens', () => {
      seed(); const recurring = page('recurring'); recurring[method](event('rule'));
      const modal = modals.at(-1);
      if (change === 'version') changedRule();
      if (change === 'account') seed({ owner: 'two' });
      const before = JSON.stringify(store.db());
      modal.success({ confirm: change !== 'cancel', content: '2026-03-31' });
      assert.equal(writes.length, 0); assert.equal(routes.length, 0); assert.equal(JSON.stringify(store.db()), before);
    });
  }
}

test('unchanged recurring remove targets only the original rule', () => {
  seed(); const recurring = page('recurring'); recurring.remove(event('rule'));
  modals.at(-1).success({ confirm: true });
  assert.equal(writes.length, 1); assert.equal(writes[0].command.payload.ruleId, 'rule');
  assert.ok(store.recurring.get('rule').deletedAt);
});

for (const change of ['form', 'target', 'version', 'account', 'cancel']) {
  test('installment final confirmation refuses ' + change + ' drift', () => {
    seed({ installment: true }); const recurring = page('recurring'); recurring.openEdit(event('rule'));
    recurring.setData({ 'edit.installTotal': '1300' }); recurring.save();
    const first = modals.at(-1); first.success({ confirm: true });
    const second = modals.at(-1); assert.notEqual(first, second);
    if (change === 'form') recurring.setData({ 'edit.installTotal': '1400' });
    if (change === 'target') recurring.openNew();
    if (change === 'version') changedRule();
    if (change === 'account') seed({ owner: 'two' });
    const before = JSON.stringify(store.db());
    second.success({ confirm: change !== 'cancel' });
    assert.equal(writes.length, 0); assert.equal(JSON.stringify(store.db()), before);
  });
}

test('installment confirmation rechecks first stage and unchanged double confirmation saves once', () => {
  seed({ installment: true }); const recurring = page('recurring'); recurring.openEdit(event('rule'));
  recurring.setData({ 'edit.installTotal': '1300' }); recurring.save();
  changedRule(); modals.at(-1).success({ confirm: true });
  assert.equal(modals.length, 1); assert.equal(writes.length, 0);
  seed({ installment: true });
  // 固定规则日期，避免 12 期按真实日期全部开始而让“改总额”被拒
  const rule = store.recurring.get('rule'); rule.startAt = '2026-12-01'; rule.installment.firstDueDate = '2026-12-01'; rule.occurrences[0].date = '2026-12-01';
  const fresh = page('recurring'); fresh.openEdit(event('rule'));
  fresh.setData({ 'edit.installTotal': '1300' }); fresh.save();
  modals.at(-1).success({ confirm: true }); const final = modals.at(-1);
  final.success({ confirm: true }); final.success({ confirm: true });
  assert.equal(writes.length, 1);
  assert.equal(store.recurring.get('rule').pendingSchedule.installTotalCents, 130000);
});

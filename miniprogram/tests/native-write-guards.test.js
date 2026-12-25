'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domain = require('../utils/business-domain');

function harness(name) {
  const session = { openid: 'one', generation: 1, token: 'original' };
  const records = {
    cost: { id: 'cost', amount: 100, date: '2026-11-01' },
    log: { id: 'log', date: '2026-11-01', stockApplied: [{ itemId: 'stock', name: '化肥', baseUnit: '袋', consumedDecimal: '2', qty: 2 }] },
    stock: { id: 'stock', name: '化肥', unit: '袋', onHand: 9 }
  };
  const writes = [], modals = [], sheets = [], messages = [];
  const snapshot = () => ({ plots: [], seasons: [], costs: [], logs: [], tasks: [], memory: [], weather: {}, tags: { stock: [records.stock] } });
  const store = {
    businessDomain: domain,
    costs: { get: id => id === 'cost' ? records.cost : null, allocOf: () => [], allocTotal: () => 0, allocationPlotId: a => a.plotId },
    logs: { get: id => id === 'log' ? records.log : null },
    seasons: { get: () => null },
    plots: { get: () => null },
    accounts: { name: () => '' },
    stock: { find: () => records.stock },
    db: snapshot,
    executeBusiness(type, payload) {
      const command = typeof type === 'object' ? type : { commandType: type, payload };
      if (command.expectedVersions) domain.execute(snapshot(), command, { today: '2026-11-11' });
      writes.push(command); return { ok: true };
    }
  };
  const auth = {
    requireSession: () => ({ ...session }),
    check(original) { assert.deepEqual(original, session, 'account_changed'); }
  };
  let definition;
  const filename = name === 'stock'
    ? path.join(__dirname, '../subpackages/finance/stock/stock.js')
    : path.join(__dirname, '../pages', name, name + '.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: value => { definition = value; },
    require: request => request.endsWith('/store.js') ? store : request.endsWith('/auth.js') ? auth : request.endsWith('/business-domain.js') ? domain : request.endsWith('/stats.js') ? { calcText: () => '', seasonYearLabel: () => '' } : request.endsWith('/util.js') ? { toast: text => messages.push(text), uid: () => 'command-test', today: () => '2026-11-11', money: value => String(value), cnDate: value => String(value) } : {},
    wx: { showModal: options => modals.push(options), showActionSheet: options => sheets.push(options), navigateBack() {} },
    setTimeout: () => 0
  }, { filename });
  const page = Object.assign({}, definition, { data: { ...structuredClone(definition.data), id: name === 'log-edit' ? 'log' : 'cost' }, setData(patch) { Object.assign(this.data, patch); }, closeItem() {}, render() {} });
  return { page, records, session, writes, modals, sheets, messages };
}

test('cost deletion has cancel, account/version fences and one valid original command', () => {
  let f = harness('cost-edit'); f.page.askDelete(); f.modals.at(-1).success({ confirm: false }); assert.equal(f.writes.length, 0);
  for (const change of [f => { f.session.openid = 'two'; }, f => { f.records.cost.amount = 101; }, f => { f.page.data.id = 'other'; }]) {
    f = harness('cost-edit'); f.page.askDelete(); change(f); f.modals.at(-1).success({ confirm: true }); assert.equal(f.writes.length, 0);
  }
  f = harness('cost-edit'); f.page.askDelete(); f.modals.at(-1).success({ confirm: true });
  assert.equal(f.writes.length, 1); assert.equal(f.writes[0].commandType, 'cost.remove'); assert.equal(f.writes[0].payload.costId, 'cost');
});

test('log deletion binds original account, ID and version', () => {
  for (const change of [f => { f.session.generation++; }, f => { f.records.log.text = 'changed'; }, f => { f.page.data.id = 'other'; }]) {
    const f = harness('log-edit'); f.page.del(); change(f); f.modals.at(-1).success({ confirm: true }); assert.equal(f.writes.length, 0);
  }
  const f = harness('log-edit'); f.page.del(); f.modals.at(-1).success({ confirm: true });
  assert.equal(f.writes.length, 1); assert.equal(f.writes[0].payload.logId, 'log');
});

test('applied-usage correction rejects mid-dialog changes and preserves the original fingerprint', () => {
  let f = harness('log-edit'); f.page.correctApplied(); f.sheets[0].success({ tapIndex: 0 }); f.modals.at(-1).success({ confirm: false }); assert.equal(f.writes.length, 0);
  for (const change of [f => { f.session.token = 'replacement'; }, f => { f.records.log.stockApplied[0].consumedDecimal = '3'; }, f => { f.records.log.text = 'changed'; }]) {
    f = harness('log-edit'); f.page.correctApplied(); f.sheets[0].success({ tapIndex: 0 }); change(f); f.modals.at(-1).success({ confirm: true, content: '1' }); assert.equal(f.writes.length, 0);
  }
  f = harness('log-edit'); f.page.correctApplied(); f.sheets[0].success({ tapIndex: 0 }); f.modals.at(-1).success({ confirm: true, content: '1' });
  assert.equal(f.writes.length, 1); assert.equal(f.writes[0].commandType, 'log.correctAppliedUsage');
  assert.equal(f.writes[0].payload.oldAppliedRef, domain.fingerprint([{ itemId: 'stock', name: '化肥', baseUnit: '袋', consumedDecimal: '2', qty: 2 }]));
  assert.equal(f.writes[0].payload.desiredApplied[0].consumedDecimal, '1');
});

test('stock removal binds account and precomputed expected versions', () => {
  for (const change of [f => { f.session.openid = 'two'; }, f => { f.records.stock.onHand = 10; }]) {
    const f = harness('stock'); f.page.removeItem({ currentTarget: { dataset: { n: '化肥' } } }); change(f); f.modals.at(-1).success({ confirm: true }); assert.equal(f.writes.length, 0);
  }
  const f = harness('stock'); f.page.removeItem({ currentTarget: { dataset: { n: '化肥' } } }); f.modals.at(-1).success({ confirm: true });
  assert.equal(f.writes.length, 1); assert.equal(f.writes[0].commandType, 'stock.item.remove'); assert.ok(f.writes[0].expectedVersions.length > 0);
});

test('结款撤销需确认，原账或结款变化时不写', () => {
  const open = f => {
    f.records.cost.settlements = [{ id: 'pay1', amountCents: 4000 }];
    f.page.setData({ payments: [{ id: 'pay1', amount: '40.00', date: '2026-11-01' }] });
    f.page.revokePayment({ currentTarget: { dataset: { id: 'pay1' } } });
  };
  let f = harness('cost-edit'); open(f); f.modals.at(-1).success({ confirm: false }); assert.equal(f.writes.length, 0);
  for (const change of [f => { f.session.openid = 'two'; }, f => { f.records.cost.settlements[0].amountCents = 5000; }, f => { f.page.data.id = 'other'; }]) {
    f = harness('cost-edit'); open(f); change(f); f.modals.at(-1).success({ confirm: true }); assert.equal(f.writes.length, 0);
  }
  f = harness('cost-edit'); open(f); f.modals.at(-1).success({ confirm: true });
  assert.equal(f.writes.length, 1); assert.equal(f.writes[0].commandType, 'debt.unsettle'); assert.equal(f.writes[0].payload.paymentId, 'pay1');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildCases } = require('../../scripts/capability-ai-boundaries');
const domain = require('../utils/business-domain');
const fixture = Object.freeze({ name: '边界东地', plotId: 'p1', seasonId: 's1', extraPlotIds: Object.freeze(['p2', 'p3']), extraSeasonIds: Object.freeze(['s2', 's3']), costId: 'c1', accountKeys: Object.freeze(['cash', 'wechat']), stockItemId: 'stock1', ruleId: 'rule1', memoryId: 'memory1' });
const cases = buildCases(fixture);
const find = id => cases.find(row => row.id === id);
const ledger = cents => [{ seasonId: 's1', originSeasonId: 's1', attributionState: 'active', amountCents: cents }];
const snapshot = () => ({ plots: ['p1', 'p2', 'p3'].map(id => ({ id, area: 12 })), seasons: ['s1', 's2', 's3'].map((id, index) => ({ id, plotId: `p${index + 1}`, crop: 'wheat', status: 'growing', sowDate: '2026-01-01' })), costs: [], logs: [], tasks: [], memory: [], weather: {}, tags: domain.normalizeTags({}) });
const cost = (cents, calc = { mode: 'fixed' }, settlement = { state: 'unpaid', party: '老王' }) => ({ id: 'new-cost', dir: 'out', date: '2026-11-10', category: 'agri', totalCents: cents, allocationLedger: ledger(cents), calc, settlement });
const preview = (state, commandType, payload) => domain.execute(state, { commandId: 'boundary-preview', commandType, payload }, { today: '2026-11-10', now: 1794268800000 });

test('definitions are finite, fixture-pure, Chinese, registered and PRD-linked', () => {
  const source = fs.readFileSync(require.resolve('../../scripts/capability-ai-boundaries'), 'utf8');
  assert.ok(source.split('\n').length <= 200);
  assert.doesNotMatch(source, /\brequire\s*\(|\bfetch\s*\(|\bprocess\./);
  assert.equal(new Set(cases.map(row => row.id)).size, cases.length);
  assert.deepEqual(cases.map(({ semantic, ...row }) => row), buildCases(fixture).map(({ semantic, ...row }) => row));
  for (const row of cases) {
    assert.match(row.text, /[\u4e00-\u9fff]/);
    assert.equal(typeof row.negativeExpected, 'boolean');
    assert.equal(typeof row.semantic, 'function');
    assert.ok(Array.isArray(row.dependencies));
    assert.ok(row.prdTests.length && row.prdTests.every(id => /^T\d{2}$/.test(id)));
    assert.ok(row.expectedCommandTypes.every(type => domain.COMMANDS.includes(type) || ['memory.add', 'weather.set'].includes(type)));
    assert.ok(row.negativeExpected || row.expectedCommandTypes.length);
    assert.ok(row.dependencies.every(dependency => /^(fixture|sequence):/.test(dependency)));
    assert.ok(!row.dependencies.some(dependency => dependency.startsWith('sequence:')) || row.requiresRuntime);
  }
  assert.throws(() => buildCases({}), /required/);
});

test('coverage includes every requested boundary without calling runtime checks proven', () => {
  for (const id of ['pricing.fixed', 'pricing.perMu', 'pricing.perDay', 'pricing.perJin', 'pricing.perMuPrice', 'money.equal-tail', 'cost.edit-same-id', 'cost.paid80-lower70', 'settlement.unknown', 'settlement.unpaid', 'settlement.partial', 'settlement.paid', 'payments.two-accounts', 'sale.first-independent', 'sale.second-independent', 'sale.oversold-negative-remaining', 'stock.correct-original-usage', 'stock.invalid-unit', 'recurring.month-end', 'recurring.missed-occurrence', 'recurring.installment-tail', 'recurring.release-without-purge', 'harvest.batch', 'task.complete', 'task.dismiss', 'task.reopen', 'season.single-growing', 'log.preSowing', 'log.inSeason', 'log.postHarvest', 'weather.negative-null', 'weather.reset-temperature', 'memory.fulltext-scope', 'memory.update-fulltext', 'settings.rename-preserve-money', 'scope.unauthorized', 'query.read-only', 'confirmation.duplicate', 'offline.reconnect', 'callback.late-after-scope-switch']) assert.ok(find(id), id);
  for (const row of cases.filter(row => row.requiresRuntime)) {
    assert.ok(row.runtimeScenario);
    assert.equal(row.semantic({ changes: [] }), false);
  }
  const sparse = buildCases({ ...fixture, extraSeasonIds: [], accountKeys: [] });
  for (const id of ['money.equal-tail', 'payments.two-accounts', 'harvest.batch']) assert.ok(sparse.find(row => row.id === id).dependencies.some(dependency => dependency.startsWith('fixture:')));
  assert.ok(find('cost.edit-same-id').dependencies.includes('fixture:active-cost'));
  assert.ok(!find('pricing.fixed').dependencies.length);
});

test('pricing validators check domain records, reject wrong totals and unrelated writes', () => {
  for (const [mode, cents, calc] of [['fixed', 10000, { mode: 'fixed' }], ['perMu', 36000, { mode: 'perMu', unitPriceDecimal: '30', areaMuDecimal: '12' }], ['perDay', 60000, { mode: 'perDay', unitPriceDecimal: '100', quantityDecimal: '6', quantityBasis: 'personDays' }], ['perJin', 12000, { mode: 'perJin', unitPriceDecimal: '1.2', quantityDecimal: '100' }], ['perMuPrice', 30000, { mode: 'perMuPrice', unitPriceDecimal: '25', areaMuDecimal: '12' }]]) {
    const state = snapshot(), result = preview(state, 'cost.create', { ...cost(cents, calc), ...(mode === 'perMuPrice' ? { dir: 'in', category: 'service' } : {}) });
    assert.ok(find(`pricing.${mode}`).semantic(result, {}, state), mode);
    assert.equal(state.costs.length, 0);
    result.changes[0].next.totalCents += 1;
    assert.ok(!find(`pricing.${mode}`).semantic(result, {}, state));
    result.changes[0].next.totalCents -= 1;
    result.changes.push({ collection: 'logs', next: { id: 'unrequested' } });
    assert.ok(!find(`pricing.${mode}`).semantic(result, {}, state));
  }
});

test('equal-tail and settlement validators use cents and preserve unknown instead of paid', () => {
  const state = snapshot(), payload = cost(10000);
  payload.splitMode = 'even';
  payload.allocationLedger = ['s1', 's2', 's3'].map((id, index) => ({ seasonId: id, originSeasonId: id, attributionState: 'active', amountCents: [3333, 3333, 3334][index] }));
  const result = preview(state, 'cost.create', payload);
  assert.ok(find('money.equal-tail').semantic(result, {}, state));
  [result.changes[0].next.allocationLedger[0].amountCents, result.changes[0].next.allocationLedger[2].amountCents] = [3334, 3333];
  assert.ok(!find('money.equal-tail').semantic(result, {}, state));
  for (const [status, cents] of [['unknown', 0], ['unpaid', 0], ['partial', 4000], ['paid', 10000]]) {
    const settlement = { state: status, party: '老王', ...(cents ? { initialPayments: [{ id: 'payment', amountCents: cents, occurredOn: '2026-11-10', timePrecision: 'date' }] } : {}) };
    const next = preview(state, 'cost.create', cost(10000, { mode: 'fixed' }, settlement));
    assert.ok(find(`settlement.${status}`).semantic(next, {}, state), status);
    assert.ok(!find(`settlement.${status === 'paid' ? 'unpaid' : 'paid'}`).semantic(next, {}, state));
  }
});

test('same-ID edit, weather and memory predicates reject a successful but different record', () => {
  const state = snapshot();
  state.costs.push({ ...cost(10000), id: fixture.costId });
  assert.ok(find('cost.edit-same-id').semantic(preview(state, 'cost.update', { id: fixture.costId, patch: { note: '边界测试更正' } }), {}, state));
  assert.ok(!find('cost.edit-same-id').semantic(preview(state, 'cost.create', cost(10000)), {}, state));
  const weather = preview(state, 'weather.correct', { plotId: fixture.plotId, date: '2026-11-05', fields: { t: -5, p: null, wind: 2 } });
  assert.ok(find('weather.negative-null').semantic(weather, {}, state));
  weather.changes[0].next.p = 0;
  assert.ok(!find('weather.negative-null').semantic(weather, {}, state));
  const userText = `${fixture.name}这块地雨后及时排水；只有这季用药前先问我，下一季不要沿用。`;
  const memory = preview(state, 'memory.create', { id: 'new-memory', userText, scope: { plotId: fixture.plotId, seasonId: fixture.seasonId }, sourceMessageId: 'test-message' });
  assert.ok(find('memory.fulltext-scope').semantic(memory, {}, state));
  memory.changes[0].next.seasonId = 's2';
  assert.ok(!find('memory.fulltext-scope').semantic(memory, {}, state));
  assert.equal(find('scope.unauthorized').semantic({ changes: [] }), true);
  assert.equal(find('scope.unauthorized').semantic({ changes: [{ collection: 'costs' }] }), false);
});

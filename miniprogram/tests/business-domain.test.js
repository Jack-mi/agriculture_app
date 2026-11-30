const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../utils/business-domain');

function fixture() {
  return { plots: [{ id: 'p1', name: '东地', area: 10 }, { id: 'p2', name: '西地', area: 10 }], seasons: [{ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-01-01', status: 'growing' }, { id: 's2', plotId: 'p2', crop: 'wheat', sowDate: '2026-01-01', status: 'growing' }], costs: [], logs: [], tasks: [], memory: [], weather: {}, tags: { stock: [], stockMoves: [], accounts: [], recurring: [], templates: [] } };
}
function run(snapshot, commandType, payload, commandId = 'command-1') { return domain.execute(snapshot, { commandId, commandType, payload }, { today: '2026-11-05', now: 1000 }); }
function cost(id, total = 10000) { return { id, dir: 'out', date: '2026-11-05', category: 'mach', subtypeName: '飞防', splitMode: 'manual', totalCents: total, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: total, attributionState: 'active' }], settlement: { state: 'unpaid', party: '老王' } }; }

test('金额按分、最后正权重项尾差和欠款完整向量', () => {
  assert.equal(domain.moneyCents('0.10'), 10);
  assert.equal(domain.expressionCents('0.1+0.2'), 30);
  assert.throws(() => domain.expressionCents('2*3'));
  assert.throws(() => domain.moneyCents('0.001'));
  assert.deepEqual(domain.splitCents(10000, [{ key: 'c', weight: 1 }, { key: 'a', weight: 1 }, { key: 'b', weight: 1 }]).map(item => item.amountCents), [3333, 3333, 3334]);
  assert.deepEqual(domain.splitCents(8000, [{ key: 'a', weight: 3333 }, { key: 'b', weight: 3333 }, { key: 'c', weight: 3334 }]).map(item => item.amountCents), [2666, 2666, 2668]);
});
test('未结、未知和原账结款保持细分与分摊，更新不生成第二笔', () => {
  let state = run(fixture(), 'cost.create', cost('cost1')).snapshot;
  assert.equal(domain.paidCents(state.costs[0]), 0);
  assert.equal(domain.remainingCents(state.costs[0]), 10000);
  state = run(state, 'debt.settle', { costId: 'cost1', payment: { id: 'paid1', amountCents: 2000, occurredOn: '2026-11-05', timePrecision: 'date' } }, 'paid1').snapshot;
  assert.equal(domain.paidCents(state.costs[0]), 2000);
  assert.equal(domain.remainingCents(state.costs[0]), 8000);
  assert.equal(state.costs.length, 1);
  assert.equal(state.costs[0].sub, '飞防');
  assert.equal(state.costs[0].split, 'manual');
  assert.throws(() => run(state, 'cost.update', { id: 'cost1', patch: { totalCents: 1000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 1000, attributionState: 'active' }] } }));
  const unknown = run(fixture(), 'cost.create', { ...cost('unknown'), settlement: { state: 'unknown' } }).snapshot.costs[0];
  assert.equal(domain.remainingCents(unknown), null);
});
test('删季与恢复只改变归属，不缩减原总额和真实收付', () => {
  const record = { ...cost('shared'), allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 4000, attributionState: 'active' }] };
  let state = run(fixture(), 'cost.create', record).snapshot;
  state = run(state, 'debt.settle', { costId: 'shared', payment: { id: 'paid80', amountCents: 8000, occurredOn: '2026-11-05', timePrecision: 'date' } }).snapshot;
  state = run(state, 'season.remove', { seasonId: 's1' }).snapshot;
  assert.equal(domain.totalCents(state.costs[0]), 10000);
  assert.equal(domain.paidCents(state.costs[0]), 8000);
  assert.deepEqual(domain.activeAllocations(state.costs[0]), [{ seasonId: 's2', amount: 40 }]);
  state = run(state, 'season.restore', { seasonId: 's1' }).snapshot;
  assert.equal(domain.activeAllocations(state.costs[0]).length, 2);
  assert.equal(domain.paidCents(state.costs[0]), 8000);
});
test('T59删季恢复合计冲突原子拒绝，明确更正105后恢复不覆盖另一季45', () => {
  const record = { ...cost('shared'), allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 4000, attributionState: 'active' }] };
  let state = run(fixture(), 'cost.create', record).snapshot;
  state = run(state, 'debt.settle', { costId: 'shared', payment: { id: 'paid80', amountCents: 8000, occurredOn: '2026-11-05', timePrecision: 'date' } }).snapshot;
  state = run(state, 'season.remove', { seasonId: 's1' }).snapshot;
  state.costs[0].allocationLedger.find(part => part.seasonId === 's2').amountCents = 4500;
  const before = structuredClone(state);
  assert.throws(() => run(state, 'season.restore', { seasonId: 's1' }), error => error.code === 'RESTORE_CONFLICT');
  assert.deepEqual(state, before);
  state = run(state, 'cost.update', { id: 'shared', patch: { totalCents: 10500, allocationLedger: state.costs[0].allocationLedger } }, 'explicit-total-correction').snapshot;
  state = run(state, 'season.restore', { seasonId: 's1' }, 'restore-corrected').snapshot;
  assert.equal(domain.totalCents(state.costs[0]), 10500);
  assert.equal(domain.paidCents(state.costs[0]), 8000);
  assert.deepEqual(domain.activeAllocations(state.costs[0]), [{ seasonId: 's1', amount: 60 }, { seasonId: 's2', amount: 45 }]);
});
test('T55/T56收获销售和分笔结款独立，多次售粮不重复扣整笔产量', () => {
  let state = run(fixture(), 'harvest.upsert', { mode: 'single', seasonId: 's1', date: '2026-06-01', yieldJinDecimal: '10000' }).snapshot;
  const sale = (id, quantity, total) => ({ ...cost(id, total), dir: 'in', category: 'grain', soldQtyJinDecimal: String(quantity), grainAllocations: [{ seasonId: 's1', quantityJinDecimal: String(quantity) }], settlement: { state: 'unpaid', party: '粮站' } });
  state = run(state, 'grainSale.create', sale('sale1', 4000, 480000), 'sale1').snapshot;
  state = run(state, 'debt.settle', { costId: 'sale1', payment: { id: 'payment1', amountCents: 200000, occurredOn: '2026-11-05', timePrecision: 'date' } }, 'payment1').snapshot;
  assert.equal(domain.remainingCents(state.costs[0]), 280000);
  assert.equal(state.seasons[0].yieldJin - domain.grainQuantity(state.costs[0], 's1').quantity, 6000);
  state = run(state, 'grainSale.create', sale('sale2', 3000, 360000), 'sale2').snapshot;
  state = run(state, 'debt.settle', { costId: 'sale2', payment: { id: 'payment2', amountCents: 100000, occurredOn: '2026-11-05', timePrecision: 'date' } }, 'payment2').snapshot;
  assert.equal(state.costs.length, 2);
  const sold = state.costs.reduce((sum, record) => sum + domain.grainQuantity(record, 's1').quantity, 0);
  assert.equal(sold, 7000);
  assert.equal(state.seasons[0].yieldJin - sold, 3000);
  assert.equal(domain.paidCents(state.costs[0]), 200000);
  assert.equal(domain.paidCents(state.costs[1]), 100000);
});
test('收获和季外实际销售独立，批量各季落本季', () => {
  let state = run(fixture(), 'harvest.upsert', { mode: 'batch', rows: [{ seasonId: 's1', plotId: 'p1', date: '2026-06-01', yieldJinDecimal: '10000' }, { seasonId: 's2', plotId: 'p2', date: '2026-06-02', yieldJinDecimal: '2000' }] }).snapshot;
  assert.equal(state.seasons[0].yieldJin, 10000);
  assert.equal(state.seasons[1].yieldJin, 2000);
  const sale = { ...cost('sale', 480000), dir: 'in', category: 'grain', soldQtyJinDecimal: '4000', grainAllocations: [{ seasonId: 's1', quantityJinDecimal: '4000' }], settlement: { state: 'unpaid', party: '粮站' } };
  state = run(state, 'grainSale.create', sale).snapshot;
  assert.deepEqual(domain.grainQuantity(state.costs[0], 's1'), { quantity: 4000, known: true });
  assert.equal(state.seasons[0].harvestDate, '2026-06-01');
  assert.equal(state.costs[0].date, '2026-11-05');
});

test('支出按地块保存，日期唯一时自动归季，未开季不丢地块金额', () => {
  const state = fixture();
  state.seasons[0].status = 'done';
  state.seasons[0].harvestDate = '2026-06-01';
  state.seasons.push({ id: 's1-current', plotId: 'p1', crop: 'corn', sowDate: '2026-10-01', status: 'growing' });
  state.seasons = state.seasons.filter(season => season.plotId !== 'p2');
  const created = run(state, 'cost.create', {
    ...cost('plot-expense'), allocationKind: 'plot',
    allocationLedger: [
      { plotId: 'p1', originPlotId: 'p1', amountCents: 6000, attributionState: 'active' },
      { plotId: 'p2', originPlotId: 'p2', amountCents: 4000, attributionState: 'active' }
    ]
  }).snapshot.costs[0];
  assert.equal(created.allocationLedger[0].seasonId, 's1-current');
  assert.equal(created.allocationLedger[1].seasonId, null);
  assert.equal(created.plotId, 'p1');
  assert.equal(created.seasonId, 's1-current');
  assert.deepEqual(domain.activeAllocations(created), [{ seasonId: 's1-current', plotId: 'p1', amount: 60 }, { seasonId: null, plotId: 'p2', amount: 40 }]);
  assert.equal(domain.totalCents(created), 10000);
});

test('同地多季重叠时不猜归属，日期修改可重新派生且总额不变', () => {
  let state = fixture();
  state.seasons.push({ id: 's1-old', plotId: 'p1', crop: 'wheat', sowDate: '2026-01-01', status: 'growing' });
  state = run(state, 'cost.create', { ...cost('overlap'), allocationKind: 'plot', allocationLedger: [{ plotId: 'p1', originPlotId: 'p1', amountCents: 10000, attributionState: 'active' }] }).snapshot;
  const created = state.costs[0];
  assert.equal(created.allocationLedger[0].seasonId, null);
  state.seasons.find(season => season.id === 's1').sowDate = '2026-10-01';
  const changed = run(state, 'cost.update', { id: created.id, patch: { date: '2026-05-01', allocationLedger: [{ plotId: 'p1', originPlotId: 'p1', amountCents: 10000, attributionState: 'active' }] } }).snapshot.costs[0];
  assert.equal(changed.allocationLedger[0].seasonId, 's1-old');
  assert.equal(domain.totalCents(changed), 10000);
});

test('地块分摊删季只取消季归属，恢复才回填，其他地块不变', () => {
  let state = run(fixture(), 'cost.create', {
    ...cost('plot-shared'), allocationKind: 'plot',
    allocationLedger: [
      { plotId: 'p1', originPlotId: 'p1', seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'active' },
      { plotId: 'p2', originPlotId: 'p2', seasonId: 's2', originSeasonId: 's2', amountCents: 4000, attributionState: 'active' }
    ]
  }).snapshot;
  state = run(state, 'season.remove', { seasonId: 's1' }).snapshot;
  let record = state.costs[0];
  assert.equal(record.allocationLedger[0].seasonId, null);
  assert.equal(record.allocationLedger[0].plotId, 'p1');
  assert.equal(record.allocationLedger[0].attributionState, 'deletedSeason');
  assert.equal(domain.activeAllocations(record).length, 2);
  assert.equal(domain.totalCents(record), 10000);
  state = run(state, 'season.restore', { seasonId: 's1' }).snapshot;
  record = state.costs[0];
  assert.equal(record.allocationLedger[0].seasonId, 's1');
  assert.equal(record.allocationLedger[1].amountCents, 4000);
});

test('永久删地只让该地块未归属，其他地块和原总额保持', () => {
  const state = fixture();
  state.costs = [{ ...cost('plot-remove'), allocationKind: 'plot', allocationLedger: [
    { plotId: 'p1', originPlotId: 'p1', seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'active' },
    { plotId: 'p2', originPlotId: 'p2', seasonId: 's2', originSeasonId: 's2', amountCents: 4000, attributionState: 'active' }
  ] }];
  const impact = domain.plotRemovalImpact(state, 'p1');
  const result = run(state, 'plot.remove', { plotId: 'p1', impactReceiptId: 'confirmed', affectedRecordIds: impact.affectedRecordIds }).snapshot.costs[0];
  assert.equal(result.allocationLedger[0].attributionState, 'unassigned');
  assert.equal(result.allocationLedger[0].plotId, null);
  assert.equal(result.allocationLedger[1].plotId, 'p2');
  assert.equal(domain.totalCents(result), 10000);
});

test('AI旧草稿新地块参数生成同一地块账册并可执行', () => {
  const state = fixture();
  const card = domain.actionCard({ type: 'cost.create', actionId: 'plot-draft', cost: { plotIds: ['p1', 'p2'], dir: 'out', cat: 'agri', sub: '化肥', date: '2026-11-05', money: { mode: 'fixed', amount: 100 } } }, state, '2026-11-05');
  assert.equal(card.payload.allocationKind, 'plot');
  assert.equal(card.payload.allocationLedger.length, 2);
  assert.ok(card.payload.allocationLedger.every(item => item.plotId && !item.seasonId));
  const operations = domain.actionOperations(card, state, '2026-11-05');
  const result = run(state, operations[0].commandType, operations[0].payload);
  assert.equal(result.snapshot.costs.length, 1);
  assert.equal(result.snapshot.costs[0].allocationKind, 'plot');
  assert.equal(result.snapshot.costs[0].totalCents, 10000);
});

test('地块面积全为零时AI按亩均摊回退为平分', () => {
  const state = fixture();
  state.plots.forEach(plot => { plot.area = 0; });
  const card = domain.actionCard({ type: 'cost.create', actionId: 'zero-area', cost: { plotIds: ['p1', 'p2'], dir: 'out', cat: 'agri', date: '2026-11-05', money: { mode: 'fixed', amount: 100 } } }, state, '2026-11-05');
  assert.deepEqual(card.payload.allocationLedger.map(item => item.amountCents), [5000, 5000]);
});

test('AI跨种植季草稿保留原分摊模式', () => {
  const state = fixture();
  const card = domain.actionCard({ type: 'cost.create', actionId: 'cross-season', cost: { allocationMode: 'season', seasonIds: ['s1', 's2'], dir: 'out', cat: 'agri', date: '2026-11-05', money: { mode: 'fixed', amount: 100 } } }, state, '2026-11-05');
  assert.equal(card.payload.allocationKind, 'season');
  assert.deepEqual(card.payload.allocationLedger.map(item => item.seasonId), ['s1', 's2']);
  assert.equal(card.payload.allocationLedger[0].plotId, undefined);
});
test('库存乱序补录重算225，原事件改价后300而数量不重复', () => {
  let state = fixture();
  state.tags.stock = [{ id: 'stock1', name: '肥料', unit: '袋', onHand: 0 }];
  state = run(state, 'stock.initialize', { itemId: 'stock1', name: '肥料', baseUnit: '袋', openingQtyDecimal: '0', openingOn: '2026-11-01', unitCostDecimal: '0' }).snapshot;
  const move = (id, day, direction, qty, price) => ({ id, itemId: 'stock1', direction, quantityDecimal: qty, baseUnit: '袋', occurredOn: day, timePrecision: 'date', unitCostDecimal: price });
  state = run(state, 'stock.move', move('in1', '2026-11-01', 'in', '10', '10'), 'in1').snapshot;
  state = run(state, 'stock.move', move('out1', '2026-11-03', 'out', '5', null), 'out1').snapshot;
  state = run(state, 'stock.move', move('in2', '2026-11-02', 'in', '10', '20'), 'in2').snapshot;
  assert.equal(state.tags.stock[0].onHand, 15);
  assert.equal(state.tags.stock[0].costCents, 22500);
  state = run(state, 'stock.movement.update', { itemId: 'stock1', eventId: 'in2', patch: { unitCostDecimal: '30' }, reason: '原价格更正' }, 'edit-price').snapshot;
  assert.equal(state.tags.stock[0].onHand, 15);
  assert.equal(state.tags.stock[0].costCents, 30000);
});
test('同日起点收款不按录入顺序猜，含起点支付不重加', () => {
  const state = fixture();
  state.tags.accounts = [{ key: 'wechat', name: '微信', openingKnown: true, openingCents: 100000, openingAsOfAt: '2026-11-05T12:00:00', openingDate: '2026-11-05', openingRevision: 1 }];
  state.costs = [{ ...cost('sale', 30000), dir: 'in', settlement: { state: 'paid' }, settlements: [{ id: 'payment', amountCents: 30000, occurredOn: '2026-11-05', accountKey: 'wechat', openingInclusion: { openingRevision: 1, included: true } }] }];
  assert.equal(domain.accountSummary(state, '2026-11-05')[0].balance, 1000);
  state.costs[0].settlements[0].openingInclusion.included = false;
  assert.equal(domain.accountSummary(state, '2026-11-05')[0].balance, 1300);
  delete state.costs[0].settlements[0].openingInclusion;
  assert.equal(domain.accountSummary(state, '2026-11-05')[0].balance, null);
});
test('每亩与总材料明确，manual null缺测不等于恢复自动', () => {
  assert.equal(domain.materialUsage({ quantityBasis: 'total', quantityDecimal: '2', baseUnit: '袋' }, 12).quantity, 2);
  assert.equal(domain.materialUsage({ quantityBasis: 'perMu', quantityDecimal: '2', baseUnit: '斤' }, 12).quantity, 24);
  let state = fixture(); state.weather.p1 = { '2026-11-01': { t: -5, p: 3, wind: 2, src: 'api' } };
  state = run(state, 'weather.correct', { plotId: 'p1', date: '2026-11-01', fields: { t: null } }).snapshot;
  assert.equal(state.weather.p1['2026-11-01'].t, null);
  state = run(state, 'weather.reset', { plotId: 'p1', date: '2026-11-01', resetFields: ['t'] }).snapshot;
  assert.equal(state.weather.p1['2026-11-01'].t, -5);
});
test('周期身份不含几号，严格schema与预期版本校验', () => {
  assert.equal(domain.occurrenceKey({ id: 'r1', freq: 'month', day: 31 }, '2026-11-30'), domain.occurrenceKey({ id: 'r1', freq: 'month', day: 30 }, '2026-11-30'));
  assert.throws(() => run(fixture(), 'plot.create', { id: 'p3', name: '地', areaDecimal: '1', arbitrary: true }));
  assert.throws(() => domain.execute(fixture(), { commandId: 'bad-version', commandType: 'plot.update', expectedVersions: [{ collection: 'plots', id: 'p1', version: 'stale' }], payload: { id: 'p1', patch: { name: '变更' } } }, { today: '2026-11-05' }));
});

test('分期身份绑定固化起点，漏期任意顺序补记不改变尾差或重复月份', () => {
  let state = run(fixture(), 'recurring.create', { id: 'rent', name: '租金分期', dir: 'out', category: 'asset', frequency: 'month', startAt: '2026-08-31', day: 31, calc: { mode: 'fixed' }, installTotalCents: 10000, installPeriods: 3 }).snapshot;
  const rule = state.tags.recurring[0];
  assert.equal(domain.occurrenceKey(rule, '2026-08-31'), 'rent:I:1');
  assert.equal(domain.occurrenceKey(rule, '2026-09-30'), 'rent:I:2');
  assert.equal(domain.occurrenceKey(rule, '2026-10-31'), 'rent:I:3');
  assert.equal(domain.effectiveRecurring(rule, '2026-10-31').amount, 33.34);
  assert.equal(domain.recurringDueDate(rule, '2026-11-30'), false);
  const save = (date, index, amount) => {
    state = run(state, 'recurring.recordOccurrence', { ruleId: 'rent', date, occurrenceKey: 'rent:I:' + index, costPayload: cost('rent-cost-' + index, amount) }, 'rent-command-' + index).snapshot;
  };
  save('2026-10-31', 3, 3334);
  assert.equal(state.tags.recurring[0].enabled, true);
  save('2026-08-31', 1, 3333);
  assert.equal(state.tags.recurring[0].installment.index, 2);
  assert.throws(() => run(state, 'recurring.recordOccurrence', { ruleId: 'rent', date: '2026-08-31', occurrenceKey: 'rent:I:1', costPayload: cost('duplicate') }));
  save('2026-09-30', 2, 3333);
  assert.equal(state.tags.recurring[0].enabled, false);
  assert.equal(state.tags.recurring[0].lastFiredAt, '2026-10-31');
  assert.equal(state.costs.reduce((total, item) => total + item.totalCents, 0), 10000);
});

test('分期金额必须符合到期计划，拒绝改错且不落账或消耗期次', () => {
  let snapshot = run(fixture(), 'recurring.create', { id: 'plan', name: '三期', dir: 'out', category: 'asset', frequency: 'month', startAt: '2026-08-01', day: 1, calc: { mode: 'fixed' }, installTotalCents: 10000, installPeriods: 3 }).snapshot;
  for (const [index, amount] of [[1, 3333], [2, 3333], [3, 3334]]) {
    const date = '2026-' + String(index + 7).padStart(2, '0') + '-01';
    const payload = { ruleId: 'plan', date, occurrenceKey: 'plan:I:' + index, costPayload: cost('period-' + index, 10000) };
    const before = JSON.stringify(snapshot);
    assert.throws(() => run(snapshot, 'recurring.recordOccurrence', payload), error => error.code === 'INSTALLMENT_AMOUNT_MISMATCH');
    assert.equal(JSON.stringify(snapshot), before);
    snapshot = run(snapshot, 'recurring.recordOccurrence', { ...payload, costPayload: cost('period-' + index, amount) }, 'period-' + index).snapshot;
  }
  assert.equal(snapshot.costs.reduce((total, record) => total + record.totalCents, 0), 10000);
  assert.equal(snapshot.tags.recurring[0].enabled, false);
});

test('分期月末闰年周季年与旧日历回执保持身份，非到期日不能消耗期次', () => {
  for (const [frequency, startAt, day, anchorMonth, next] of [['month', '2024-01-31', 31, undefined, '2024-02-29'], ['week', '2026-10-01', 4, undefined, '2026-10-08'], ['quarter', '2026-02-28', 31, 2, '2026-05-31'], ['year', '2024-02-29', 29, 2, '2025-02-28']]) {
    const state = run(fixture(), 'recurring.create', { id: frequency, name: '分期', dir: 'out', category: 'asset', frequency, startAt, day, ...(anchorMonth ? { anchorMonth } : {}), calc: { mode: 'fixed' }, installTotalCents: 10000, installPeriods: 3 }).snapshot;
    const rule = state.tags.recurring[0];
    assert.equal(domain.occurrenceKey(rule, next), frequency + ':I:2');
    assert.equal(domain.recurringDueDate(rule, next), true);
  }
  const snapshot = fixture();
  snapshot.tags.recurring = [{ id: 'legacy', name: '旧分期', frequency: 'month', startAt: '2026-08-01', day: 1, installment: { total: 100, periods: 3, index: 2 }, occurrences: [{ key: 'legacy:M:2026-08', date: '2026-08-01', costId: 'old' }] }];
  assert.equal(domain.occurrenceKey(snapshot.tags.recurring[0], '2026-08-01'), 'legacy:M:2026-08');
  assert.throws(() => run(snapshot, 'recurring.recordOccurrence', { ruleId: 'legacy', date: '2026-09-02', occurrenceKey: 'legacy:I:2', costPayload: cost('wrong') }));
});

test('资料命令未映射权威服务时明确拒绝，不在tags生成影子资料', () => {
  const snapshot = fixture();
  assert.throws(() => run(snapshot, 'profile.update', { nickname: '新昵称', verifiedAvatarRef: '任意引用' }), error => error.code === 'PROFILE_DEDICATED_SERVICE');
  assert.equal(snapshot.tags.profile, undefined);
});

test('分期改总额保留已记与本期金额，余期尾差仍严格合计', () => {
  let state = run(fixture(), 'recurring.create', { id: 'plan', name: '分期', dir: 'out', category: 'asset', frequency: 'month', startAt: '2026-10-01', day: 1, calc: { mode: 'fixed' }, installTotalCents: 10000, installPeriods: 3 }).snapshot;
  state = run(state, 'recurring.recordOccurrence', { ruleId: 'plan', date: '2026-10-01', occurrenceKey: 'plan:I:1', costPayload: cost('plan1', 3333) }).snapshot;
  state = run(state, 'recurring.update', { ruleId: 'plan', patch: { installTotalCents: 12000 } }).snapshot;
  const current = domain.effectiveRecurring(state.tags.recurring[0], '2026-11-01');
  const future = domain.effectiveRecurring(state.tags.recurring[0], '2026-12-01');
  assert.equal(current.amount, 33.33);
  assert.equal(future.amount, 53.34);
  assert.deepEqual(future.installment.amountsCents, [3333, 3333, 5334]);
  assert.equal(state.costs[0].totalCents, 3333);
  assert.throws(() => run(state, 'recurring.update', { ruleId: 'plan', patch: { installTotalCents: 5000 } }));
  const recordPeriod = (date, index, amount) => ({ ruleId: 'plan', date, occurrenceKey: 'plan:I:' + index, costPayload: cost('plan' + index, amount) });
  assert.throws(() => run(state, 'recurring.recordOccurrence', recordPeriod('2026-11-01', 2, 4000)), error => error.code === 'INSTALLMENT_AMOUNT_MISMATCH');
  state = run(state, 'recurring.recordOccurrence', recordPeriod('2026-11-01', 2, 3333)).snapshot;
  const futureCommand = { commandId: 'future', commandType: 'recurring.recordOccurrence', payload: recordPeriod('2026-12-01', 3, 3334) };
  assert.throws(() => domain.execute(state, futureCommand, { today: '2026-12-01' }), error => error.code === 'INSTALLMENT_AMOUNT_MISMATCH');
  futureCommand.payload = recordPeriod('2026-12-01', 3, 5334);
  state = domain.execute(state, futureCommand, { today: '2026-12-01' }).snapshot;
  assert.equal(state.costs.reduce((total, record) => total + record.totalCents, 0), 12000);
});

test('先单独删账再永久删季，原账可恢复且金额结款和其他季份额不变', () => {
  let state=fixture();
  state=run(state,'cost.create',{id:'shared-before-remove',dir:'out',date:'2026-11-01',category:'agri',subtypeName:'化肥',totalCents:10000,allocationLedger:[{seasonId:'s1',originSeasonId:'s1',amountCents:6000,attributionState:'active'},{seasonId:'s2',originSeasonId:'s2',amountCents:4000,attributionState:'active'}],settlement:{state:'unpaid',party:'供货商'}}).snapshot;
  state=run(state,'cost.remove',{costId:'shared-before-remove'}).snapshot;
  state=run(state,'season.remove',{seasonId:'s1'}).snapshot;
  state=run(state,'season.purge',{seasonId:'s1'}).snapshot;
  const deleted=state.costs.find(item=>item.id==='shared-before-remove');
  assert.ok(deleted.deletedAt);assert.equal(domain.totalCents(deleted),10000);
  assert.deepEqual(domain.ledgerOf(deleted).map(item=>[item.originSeasonId,item.seasonId,item.attributionState,item.amountCents]),[['s1',null,'unassigned',6000],['s2','s2','active',4000]]);
  state=run(state,'recycle.restore',{collection:'costs',id:'shared-before-remove'}).snapshot;
  assert.equal(state.costs.find(item=>item.id==='shared-before-remove').deletedAt,undefined);
  assert.equal(domain.remainingCents(state.costs.find(item=>item.id==='shared-before-remove')),10000);
  assert.ok(state.seasons.find(item=>item.id==='s2'));
});
test('永久删期次必须明确证据后释放，软删仍占期次', () => {
  let state = run(fixture(), 'recurring.create', { id: 'period', name: '月费', dir: 'out', category: 'asset', frequency: 'month', startAt: '2026-10-01', day: 1, calc: { mode: 'fixed', amount: 100 } }).snapshot;
  state = run(state, 'recurring.recordOccurrence', { ruleId: 'period', date: '2026-10-01', occurrenceKey: 'period:M:2026-10', costPayload: cost('period-cost') }).snapshot;
  state = run(state, 'cost.remove', { costId: 'period-cost' }).snapshot;
  const release = { ruleId: 'period', occurrenceKey: 'period:M:2026-10', explicitReRecord: true, reason: '用户核对后补记', deletedCostRef: { costId: 'period-cost' } };
  assert.throws(() => run(state, 'recurring.releaseOccurrence', release));
  state = run(state, 'recycle.purge', { collection: 'costs', id: 'period-cost' }).snapshot;
  assert.throws(() => run(state, 'recurring.releaseOccurrence', { ...release, deletedCostRef: undefined }));
  state = run(state, 'recurring.releaseOccurrence', release).snapshot;
  assert.ok(state.tags.recurring[0].occurrences[0].releasedAt);
  state = run(state, 'recurring.recordOccurrence', { ruleId: 'period', date: '2026-10-01', occurrenceKey: 'period:M:2026-10', costPayload: cost('replaced-period') }).snapshot;
  assert.equal(state.costs.length, 1);
});

test('记忆仅改原文保留对象范围与规则来源，天气草稿仅改明确字段', () => {
  let state = run(fixture(), 'memory.create', { id: 'memory1', userText: '东地不提醒', sourceMessageId: 'user1', scope: { plotId: 'p1', seasonId: 's1' }, kind: 'suppress', ruleKey: 'stage1' }).snapshot;
  state = run(state, 'memory.update', { memoryId: 'memory1', userText: '东地以后提醒', sourceMessageId: 'user2' }).snapshot;
  assert.equal(state.memory[0].plotId, 'p1');
  assert.equal(state.memory[0].seasonId, 's1');
  assert.equal(state.memory[0].kind, 'suppress');
  const operation = domain.actionOperations({ id: 'weather', type: 'weather.set', payload: { plotId: 'p1', date: '2026-11-05', t: -5, p: null } }, state, '2026-11-05')[0];
  assert.deepEqual(operation.payload.fields, { t: -5, p: null });
});

test('同一材料多行合计扣减，修改按聚合差额而不是首行', () => {
  const snapshot = fixture();
  snapshot.tags.stockInit = true;
  snapshot.tags.stock = [{ id: 'fert', name: '肥料', unit: '袋', onHand: 10 }];
  const payload = { id: 'log', seasonId: 's1', date: '2026-11-05', ops: ['施肥'], stockChoice: 'deduct', materials: ['2', '3'].map(quantity => ({ name: '肥料', baseUnit: '袋', quantityBasis: 'total', quantityDecimal: quantity })) };
  let state = run(snapshot, 'log.create', payload).snapshot;
  assert.equal(state.tags.stock[0].onHand, 5);
  state = run(state, 'log.update', { logId: 'log', patch: { materials: ['1', '2'].map(quantity => ({ name: '肥料', baseUnit: '袋', quantityBasis: 'total', quantityDecimal: quantity })) } }, 'update-log').snapshot;
  assert.equal(state.tags.stock[0].onHand, 7);
});
test('新旧售粮数量冲突不能选择一方扣量，原证据保留', () => {
  const record = { ...cost('sale'), dir: 'in', category: 'grain', soldQtyJinDecimal: '1000', grainAllocations: [{ seasonId: 's1', quantityJinDecimal: '1000' }], saleQtyAllocations: [{ seasonId: 's1', qty: 800 }] };
  assert.equal(domain.grainQuantity(record, 's1').known, false);
  assert.equal(record.saleQtyAllocations[0].qty, 800);
  record.saleQtyAllocations[0].qty = 1000;
  assert.equal(domain.grainQuantity(record, 's1').quantity, 1000);
});
test('旧售粮分配必须与独立总量和按斤总量一致，冲突不扣任一季', () => {
  const record = { ...cost('legacy-sale'), dir: 'in', category: 'grain', allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 5000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 3000, attributionState: 'active' }], saleQtyAllocations: [{ seasonId: 's1', qty: 500 }, { seasonId: 's2', qty: 300 }], calc: { mode: 'perJin', qty: 1000, unit: '斤' } };
  const original = structuredClone(record);
  for (const seasonId of ['s1', 's2']) assert.deepEqual(domain.grainQuantity(record, seasonId), { quantity: null, known: false });
  assert.deepEqual(record, original);
  record.calc.qty = 800;
  assert.deepEqual(domain.grainQuantity(record, 's1'), { quantity: 500, known: true });
  record.soldQtyJinDecimal = '900';
  assert.equal(domain.grainQuantity(record, 's1').known, false);
  record.soldQtyJinDecimal = '800';
  record.calc.unit = '公斤';
  assert.equal(domain.grainQuantity(record, 's2').known, false);
});
test('永久删地保留完整旧售量及原归属证据，其他地明确售量不变', () => {
  const snapshot = fixture();
  snapshot.costs = [{ ...cost('shared-sale'), dir: 'in', category: 'grain', allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 4000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 6000, attributionState: 'active' }], saleQtyAllocations: [{ seasonId: 's1', qty: 40 }, { seasonId: 's2', qty: 60 }], calc: { mode: 'perJin', qty: 100, unit: '斤' } }];
  const impact = domain.plotRemovalImpact(snapshot, 'p1');
  const result = run(snapshot, 'plot.remove', { plotId: 'p1', impactReceiptId: 'confirmed', affectedRecordIds: impact.affectedRecordIds }).snapshot;
  assert.deepEqual(domain.grainQuantity(result.costs[0], 's2'), { quantity: 60, known: true });
  assert.deepEqual(domain.grainQuantity(result.costs[0], 's1'), { quantity: 0, known: true });
  assert.deepEqual(result.costs[0].saleQtyAllocations, snapshot.costs[0].saleQtyAllocations);
  assert.equal(result.costs[0].calc.qty, 100);
  assert.equal(domain.totalCents(result.costs[0]), 10000);
  result.costs[0].calc.qty = 120;
  assert.equal(domain.grainQuantity(result.costs[0], 's2').known, false);
});
test('永久删地绑定完整影响集及原目标版本，新增或更正使旧确认失效', () => {
  const snapshot = fixture();
  snapshot.logs = [{ id: 'existing-log', seasonId: 's1', text: '原记录' }];
  snapshot.tasks = [{ id: 'existing-task', seasonId: 's1' }];
  snapshot.weather = { p1: { '2026-11-01': { t: 10, p: null } } };
  snapshot.costs = [{ ...cost('shared'), allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 4000, attributionState: 'active' }], settlement: { state: 'partial', party: '供货商' }, debt: { paidAmount: 80, settled: false }, settlements: [{ id: 'payment', amountCents: 8000, occurredOn: '2026-11-01' }] }];
  const impact = domain.plotRemovalImpact(snapshot, 'p1');
  const command = { commandId: 'remove-plot', commandType: 'plot.remove', expectedVersions: impact.references, payload: { plotId: 'p1', impactReceiptId: 'reviewed-impact', affectedRecordIds: impact.affectedRecordIds } };
  assert.equal(impact.counts.weather, 1);
  assert.equal(impact.counts.costs, 1);
  const additions = [
    state => state.logs.push({ id: 'late-log', seasonId: 's1' }),
    state => state.tasks.push({ id: 'late-task', seasonId: 's1' }),
    state => state.seasons.push({ id: 'late-season', plotId: 'p1' }),
    state => { state.weather.p1['2026-11-02'] = { t: 11 }; },
    state => state.costs.push({ ...cost('late-cost'), seasonId: 's1' })
  ];
  for (const change of additions) {
    const updated = structuredClone(snapshot); change(updated);
    const original = structuredClone(updated);
    assert.throws(() => domain.execute(updated, command, { today: '2026-11-05' }), error => error.code === 'IMPACT_CHANGED');
    assert.deepEqual(updated, original);
  }
  const updated = structuredClone(snapshot); updated.logs[0].text = '更正';
  assert.throws(() => domain.execute(updated, command, { today: '2026-11-05' }), error => error.code === 'VERSION_CONFLICT');
  const result = domain.execute(snapshot, command, { today: '2026-11-05' });
  assert.equal(result.snapshot.plots.some(plot => plot.id === 'p1'), false);
  assert.equal(domain.totalCents(result.snapshot.costs[0]), 10000);
  assert.equal(domain.paidCents(result.snapshot.costs[0]), 8000);
  assert.deepEqual(domain.activeAllocations(result.snapshot.costs[0]), [{ seasonId: 's2', amount: 40 }]);
  assert.deepEqual(result.snapshot.costs[0].settlements, snapshot.costs[0].settlements);
  assert.equal(result.snapshot.costs[0].allocationLedger[0].attributionState, 'unassigned');
  assert.throws(() => run(snapshot, 'plot.remove', { plotId: 'p1', impactReceiptId: 'unbound' }), error => error.code === 'IMPACT_CHANGED');
  assert.throws(() => domain.actionOperations({ id: 'delete-card', type: 'plot.remove', payload: { plotId: 'p1' } }, snapshot, '2026-11-05'), error => error.code === 'PLOT_REMOVAL_DEDICATED_SERVICE');
});
test('周期修改当前已开始周期不变，下一周期读取和执行采用新日期金额', () => {
  const snapshot = fixture();
  snapshot.tags.recurring = [{ id: 'r', name: '月费用', frequency: 'month', freq: 'month', day: 31, startAt: '2026-10-01', category: 'mach', calc: { mode: 'fixed', amount: 100 }, amount: 100, mode: 'fixed', occurrences: [{ key: 'r:M:2026-10', costId: 'old', date: '2026-10-31' }] }];
  const state = run(snapshot, 'recurring.update', { ruleId: 'r', patch: { day: 30, calc: { mode: 'fixed', amount: 200 } } }).snapshot;
  assert.equal(domain.effectiveRecurring(state.tags.recurring[0], '2026-11-30').amount, 100);
  assert.equal(domain.effectiveRecurring(state.tags.recurring[0], '2026-12-30').amount, 200);
  assert.equal(domain.effectiveRecurring(state.tags.recurring[0], '2026-12-30').day, 30);
  const recorded = domain.execute(state, { commandId: 'next', commandType: 'recurring.recordOccurrence', payload: { ruleId: 'r', date: '2026-12-30', occurrenceKey: 'r:M:2026-12', costPayload: { ...cost('new', 20000), date: '2026-11-05' } } }, { today: '2026-12-30' }).snapshot;
  assert.equal(recorded.tags.recurring[0].amount, 200);
  assert.equal(recorded.tags.recurring[0].pendingSchedule, undefined);
  assert.equal(recorded.tags.recurring[0].occurrences.length, 2);
});

test('改结款标签不能隐藏实际未付或已付金额，原账不变', () => {
  const snapshot = run(fixture(), 'cost.create', cost('unpaid')).snapshot;
  assert.throws(() => run(snapshot, 'cost.update', { id: 'unpaid', patch: { settlement: { state: 'paid' } } }), error => error.code === 'VALIDATION');
  const partial = run(snapshot, 'debt.settle', { costId: 'unpaid', payment: { id: 'payment', amountCents: 2000, occurredOn: '2026-11-05', timePrecision: 'date' } }).snapshot;
  assert.throws(() => run(partial, 'cost.update', { id: 'unpaid', patch: { settlement: { state: 'unpaid', party: '老王' } } }), error => error.code === 'VALIDATION');
  assert.equal(domain.remainingCents(partial.costs[0]), 8000);
});

test('撤销一笔结款后剩余款重新打开，可以再改金额', () => {
  let state = run(fixture(), 'cost.create', cost('revoke')).snapshot;
  state = run(state, 'debt.settle', { costId: 'revoke', payment: { id: 'p1', amountCents: 4000, occurredOn: '2026-11-05', timePrecision: 'date' } }, 'settle-1').snapshot;
  assert.equal(state.costs[0].settlement.state, 'partial');
  const removed = run(state, 'debt.unsettle', { costId: 'revoke', paymentId: 'p1' }, 'unsettle-1').snapshot;
  const record = removed.costs[0];
  assert.equal(domain.paidCents(record), 0);
  assert.equal(domain.remainingCents(record), 10000);
  assert.equal(record.settlement.state, 'unpaid');
  assert.equal(record.debt.party, '老王');
  assert.equal(record.settlements.length, 0);
  assert.throws(() => run(removed, 'debt.unsettle', { costId: 'revoke', paymentId: 'p1' }, 'unsettle-2'), error => error.code === 'RECORD_NOT_FOUND');
});

test('农事多记录组后项失败时整组不改原库存与任务', () => {
  const snapshot = fixture();
  snapshot.tags.stockInit = true; snapshot.tags.stock = [{ id: 'fert', name: '肥料', unit: '袋', onHand: 3 }];
  const operations = ['s1', 's2'].map((seasonId, index) => ({ commandType: 'log.create', payload: { id: 'log' + index, seasonId, date: '2026-11-05', ops: ['施肥'], stockChoice: 'deduct', materials: [{ name: '肥料', baseUnit: '袋', quantityBasis: 'total', quantityDecimal: '2' }] } }));
  assert.throws(() => domain.execute(snapshot, { commandId: 'batch', commandType: 'log.create', payload: operations[0].payload, operations }, { today: '2026-11-05' }), error => error.code === 'INSUFFICIENT_STOCK');
  assert.equal(snapshot.tags.stock[0].onHand, 3);
  assert.equal(snapshot.logs.length, 0);
});

test('删除命令冻结发生时刻，本机服务端不同时钟仍同结果版本', () => {
  const snapshot = run(fixture(), 'cost.create', cost('cost')).snapshot;
  const command = { commandType: 'cost.remove', commandId: 'remove', occurredAtMs: 1000, payload: { costId: 'cost' } };
  const local = domain.execute(snapshot, command, { today: '2026-11-05', now: 1000 });
  const remote = domain.execute(snapshot, command, { today: '2026-11-05', now: 2000 });
  assert.equal(local.snapshot.costs[0].deletedAt, remote.snapshot.costs[0].deletedAt);
  assert.deepEqual(local.receipt.targetVersions, remote.receipt.targetVersions);
});

test('season removal and restoration have the same versions regardless of local cloud record order', () => {
  let snapshot = run(fixture(), 'cost.create', cost('z-cost')).snapshot;
  snapshot = run(snapshot, 'cost.create', cost('a-cost')).snapshot;
  const reordered = structuredClone(snapshot);
  reordered.costs.reverse();
  reordered.seasons.reverse();
  const command = { commandType: 'season.remove', commandId: 'remove-season', occurredAtMs: 1793888112647, payload: { seasonId: 's1' } };
  const local = domain.execute(snapshot, command, { today: '2026-11-05' });
  const cloud = domain.execute(reordered, command, { today: '2026-11-05' });
  assert.deepEqual(local.receipt.targetVersions, cloud.receipt.targetVersions);
  assert.deepEqual(local.snapshot.seasons.find(season => season.id === 's1').deletionInfo, cloud.snapshot.seasons.find(season => season.id === 's1').deletionInfo);
  const oldDeleted = structuredClone(local.snapshot.seasons.find(season => season.id === 's1'));
  oldDeleted.deletionInfo.shares.reverse();
  assert.equal(domain.version(oldDeleted), domain.version(local.snapshot.seasons.find(season => season.id === 's1')));
  const legacySnapshot = structuredClone(local.snapshot);
  legacySnapshot.seasons.find(season => season.id === 's1').deletionInfo.shares.reverse();
  const legacyRestore = { commandType: 'season.restore', commandId: 'legacy-restore', occurredAtMs: 1793888115647, payload: { seasonId: 's1' }, expectedVersions: [{ collection: 'seasons', id: 's1', version: domain.fingerprint(oldDeleted) }] };
  assert.ok(domain.execute(legacySnapshot, legacyRestore, { today: '2026-11-05' }).receipt);
  oldDeleted.deletionInfo.shares[0].ledger[0].amountCents += 1;
  assert.notEqual(domain.version(oldDeleted), domain.version(local.snapshot.seasons.find(season => season.id === 's1')));
  legacySnapshot.seasons.find(season => season.id === 's1').deletionInfo.shares[0].ledger[0].amountCents += 1;
  assert.throws(() => domain.execute(legacySnapshot, legacyRestore, { today: '2026-11-05' }), error => error.code === 'VERSION_CONFLICT');
  const restore = { commandType: 'season.restore', commandId: 'restore-season', occurredAtMs: 1793888115647, payload: { seasonId: 's1' } };
  assert.deepEqual(domain.execute(local.snapshot, restore, { today: '2026-11-05' }).receipt.targetVersions, domain.execute(cloud.snapshot, restore, { today: '2026-11-05' }).receipt.targetVersions);
});
test('按当前实存设起点绑定已经包含的流水，不再重复入库', () => {
  let state = fixture();
  state.tags.stock = [{ id: 'fert', name: '肥料', unit: '袋', onHand: 0 }];
  state = run(state, 'stock.move', { id: 'move', itemId: 'fert', direction: 'in', quantityDecimal: '10', baseUnit: '袋', occurredOn: '2026-11-05', timePrecision: 'date', unitCostDecimal: '10' }).snapshot;
  assert.equal(state.tags.stock[0].onHand, 10);
  assert.throws(() => run(state, 'stock.initialize', { itemId: 'fert', name: '肥料', baseUnit: '袋', openingQtyDecimal: '10', openingOn: '2026-11-05', unitCostDecimal: '10' }), error => error.code === 'OPENING_BOUNDARY_REQUIRED');
  state = run(state, 'stock.initialize', { itemId: 'fert', name: '肥料', baseUnit: '袋', openingQtyDecimal: '10', openingOn: '2026-11-05', unitCostDecimal: '10', openingBasis: 'currentCount', includedMovementIds: ['move'] }).snapshot;
  assert.equal(state.tags.stock[0].onHand, 10);
  assert.equal(state.tags.stock[0].costCents, 10000);
  assert.equal(state.tags.stockMoves.length, 1);
});
test('账户仅改名与重复保存保持已核对起点revision', () => {
  const state = fixture();
  state.tags.accounts = [{ key: 'wallet', name: '钱包', openingKnown: true, openingCents: 100000, openingDate: '2026-11-05', openingAsOfAt: '2026-11-05T12:00:00', openingRevision: 1 }];
  state.costs = [{ ...cost('sale', 30000), dir: 'in', settlements: [{ id: 'payment', amountCents: 30000, accountKey: 'wallet', occurredOn: '2026-11-05', openingInclusion: { openingRevision: 1, included: false } }] }];
  const changed = run(state, 'accounts.update', { listPatch: [{ operation: 'update', accountKey: 'wallet', values: { name: '零钱' } }] }).snapshot;
  assert.equal(changed.tags.accounts[0].openingRevision, 1);
  assert.equal(domain.accountSummary(changed, '2026-11-05')[0].balance, 1300);
});

test('月末离线规则修改翌月上传仍按原确认周期生效', () => {
  const snapshot = fixture();
  snapshot.tags.recurring = [{ id: 'r', name: '月费用', frequency: 'month', freq: 'month', day: 31, startAt: '2026-10-01', category: 'mach', calc: { mode: 'fixed', amount: 100 }, amount: 100, mode: 'fixed', occurrences: [{ key: 'r:M:2026-10', costId: 'old', date: '2026-10-31' }] }];
  const command = { commandId: 'month-end', commandType: 'recurring.update', occurredAtMs: Date.parse('2026-11-30T23:59:00+08:00'), payload: { ruleId: 'r', patch: { day: 30, calc: { mode: 'fixed', amount: 200 } } } };
  const local = domain.execute(snapshot, command, { today: '2026-11-30' });
  const cloud = domain.execute(snapshot, command, { today: '2026-12-01' });
  assert.equal(local.snapshot.tags.recurring[0].pendingSchedule.effectiveAfterDate, '2026-11-30');
  assert.deepEqual(local.receipt.targetVersions, cloud.receipt.targetVersions);
});

test('已有下一季仍可撤销旧收获，只撤农业事实不删销售或重开双在种季', () => {
  let snapshot = run(fixture(), 'harvest.upsert', { mode: 'single', seasonId: 's1', date: '2026-06-01', yieldJinDecimal: '1000' }).snapshot;
  snapshot = run(snapshot, 'grainSale.create', { ...cost('sale'), dir: 'in', category: 'grain', settlement: { state: 'unpaid', party: '粮站' } }).snapshot;
  snapshot = run(snapshot, 'season.start', { id: 'next', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-01' }).snapshot;
  snapshot = run(snapshot, 'harvest.upsert', { mode: 'single', seasonId: 's1', withdraw: true }).snapshot;
  assert.equal(snapshot.seasons.find(season => season.id === 's1').harvestDate, '');
  assert.equal(snapshot.seasons.find(season => season.id === 's1').status, 'done');
  assert.equal(snapshot.seasons.find(season => season.id === 'next').status, 'growing');
  assert.equal(snapshot.costs.length, 1);
});

test('单价乘数量精确到分，不靠浮点乘法作为唯一口径', () => {
  assert.equal(domain.calculatedCents({ mode: 'perJin', unitPriceDecimal: '0.29', quantityDecimal: '0.5' }), 15);
  assert.equal(domain.calculatedCents({ mode: 'perDay', unitPriceDecimal: '100.50', quantityDecimal: '2' }), 20100);
  assert.equal(domain.calculatedCents({ mode: 'perMu', unitPriceDecimal: '12.5', areaMuDecimal: '12' }), 15000);
});

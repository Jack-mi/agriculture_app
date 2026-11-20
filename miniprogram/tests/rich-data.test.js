const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticate } = require('./account-test-db');
const storage = {};
global.wx = { getStorageSync: key => storage[key], setStorageSync: (key, value) => { storage[key] = value; } };
global.getApp = () => null;
authenticate();
const store = require('../utils/store');
const range = require('../utils/ledger-range');
const stats = require('../utils/stats');

function seed() {
  Object.keys(storage).forEach(key => delete storage[key]);
  authenticate();
  store.replaceAll({ _owner: wx.getStorageSync('guyuji_openid') });
  store.plots.save({ id: 'p1', name: '东地', area: 10 });
  store.plots.save({ id: 'p2', name: '西地', area: 20 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'corn', sowDate: '2026-11-01' });
  store.seasons.save({ id: 's2', plotId: 'p2', crop: 'wheat', sowDate: '2026-11-01' });
  return store.costs.save({ id: 'c1', date: '2026-11-01', cat: 'agri', sub: '化肥', allocations: [{ seasonId: 's1', amount: 33.33 }, { seasonId: 's2', amount: 66.67 }], debt: { party: '供货商', paidAmount: 40, settled: false } });
}

test('范围按季金额和部分结款比例一致，搜索涵盖地名', () => {
  const cost = seed();
  const scoped = range.normalize({ seasonId: 's1', amtMax: 34 });
  assert.equal(range.amountFor(cost, scoped), 33.33);
  assert.equal(range.rows(scoped).length, 1);
  assert.equal(range.summary(scoped).payable, 19.99);
  assert.equal(range.rows(range.normalize({}, '东地')).length, 1);
  assert.equal(range.snapshot(scoped).records[0].total, 100);
  assert.equal(range.snapshot(scoped).records[0].amount, 33.33);
});

test('地块范围包含未归季支出，指定季不会猜测纳入', () => {
  seed();
  store.executeBusiness('cost.create', { id: 'plot-only', dir: 'out', date: '2026-11-05', category: 'agri', totalCents: 6000, allocationKind: 'plot', allocationLedger: [{ plotId: 'p1', originPlotId: 'p1', amountCents: 6000, attributionState: 'active' }], settlement: { state: 'unpaid', party: '供货商' } });
  const record = store.costs.get('plot-only');
  assert.equal(record.allocationLedger[0].seasonId, 's1');
  record.allocationLedger[0].seasonId = null;
  const plotRange = range.normalize({ plotId: 'p1' });
  assert.equal(range.amountFor(record, plotRange), 60);
  assert.equal(range.summary(plotRange).expense, 93.33);
  assert.equal(range.summary(plotRange).payable, 79.99);
  assert.equal(range.amountFor(record, range.normalize({ seasonId: 's1' })), 0);
});

test('报表按地块合并同地多季，指定季单列未归季金额', () => {
  seed();
  store.plots.save({ id: 'p3', name: '未开季地', area: 12 });
  store.executeBusiness('cost.create', { id: 'no-season', dir: 'out', date: '2026-11-05', category: 'agri', totalCents: 12000, allocationKind: 'plot', allocationLedger: [{ plotId: 'p3', originPlotId: 'p3', amountCents: 12000, attributionState: 'active' }], settlement: { state: 'unknown' } });
  const filter = stats.scopeFilter('all', {});
  const rows = stats.byPlotRows(filter);
  assert.equal(rows.length, 3);
  assert.equal(rows.find(row => row.plotId === 'p1').expense, 33.33);
  assert.equal(rows.find(row => row.plotId === 'p3').expense, 120);
  const selected = stats.scopeFilter('season', { season: store.seasons.get('s1') });
  assert.equal(stats.unassignedSeasonSummary(selected).amount, 120);
});

function snapshotSeed() {
  seed();
  store.replaceAll({ ...store.db(), costs: [], _outbox: [], _commandJournal: [] });
}

function snapshotCost(id = 'snapshot-cost', seasonId = 's1') {
  return { id, dir: 'out', date: '2026-11-05', category: 'mach', totalCents: 36000, calc: { mode: 'perMu', areaMuDecimal: '12', unitPriceDecimal: '30' }, allocationLedger: [{ seasonId, originSeasonId: seasonId, amountCents: 36000, attributionState: 'active' }], settlement: { state: 'unpaid', party: 'Supplier' } };
}

test('range snapshot preserves new and edited canonical calc and original local business version', () => {
  snapshotSeed();
  const created = store.executeBusiness('cost.create', snapshotCost());
  const selected = { filter: { seasonId: 's1' } };
  const first = range.snapshot(selected), original = store.costs.get('snapshot-cost');
  assert.equal(first.pending, true);
  assert.equal(first.pendingCommands.length, 1);
  assert.equal(first.pendingCommands[0].commandId, created.command.commandId);
  assert.deepEqual(first.records[0].calc, original.calc);
  assert.notEqual(first.records[0].calc, original.calc);
  assert.equal(first.records[0].businessVersion, store.businessDomain.version(original));
  assert.notEqual(first.records[0].businessVersion, store.businessDomain.version(first.records[0]));
  const previousVersion = first.records[0].businessVersion;
  const edited = store.executeBusiness('cost.update', { id: original.id, patch: { note: 'Updated' } });
  const second = range.snapshot(selected);
  assert.equal(second.pending, true);
  assert.ok(second.pendingCommands.some(entry => entry.commandId === edited.command.commandId));
  assert.notEqual(second.records[0].businessVersion, previousVersion);
  assert.equal(second.records[0].businessVersion, store.businessDomain.version(store.costs.get(original.id)));
  assert.deepEqual(second.records[0].calc, snapshotCost().calc);
  first.records[0].calc.areaMuDecimal = '99';
  assert.equal(store.costs.get(original.id).calc.areaMuDecimal, '12');
});

test('range snapshot marks modern soft deletion pending by its previous matching record', () => {
  snapshotSeed();
  store.replaceAll({ ...store.db(), costs: [snapshotCost()] });
  const removed = store.executeBusiness('cost.remove', { costId: 'snapshot-cost' });
  const selected = { filter: { seasonId: 's1', from: '2026-11-01', to: '2026-11-10', dir: 'out' } };
  assert.ok(store.costs.get('snapshot-cost').deletedAt);
  const snapshot = range.snapshot(selected);
  assert.equal(snapshot.pending, true);
  assert.equal(snapshot.records.length, 0);
  assert.equal(snapshot.summary.expense, 0);
  assert.deepEqual(snapshot.pendingCommands.map(entry => entry.commandId), [removed.command.commandId]);
  assert.equal(snapshot.pendingCommands[0].status, 'localSavedAwaitingSync');
});

test('range snapshot detects a pending edit that moves the original record out of the date range', () => {
  snapshotSeed();
  store.replaceAll({ ...store.db(), costs: [snapshotCost()] });
  const edited = store.executeBusiness('cost.update', { id: 'snapshot-cost', patch: { date: '2026-11-10' } });
  const snapshot = range.snapshot({ filter: { seasonId: 's1', to: '2026-11-09' } });
  assert.equal(snapshot.pending, true);
  assert.equal(snapshot.records.length, 0);
  assert.equal(snapshot.pendingCommands[0].commandId, edited.command.commandId);
});

test('range snapshot marks legacy create edit and soft delete pending from current rows or outbox base', () => {
  snapshotSeed();
  store.costs.save({ id: 'legacy', date: '2026-11-05', cat: 'agri', note: 'Selected', allocations: [{ seasonId: 's1', amount: 100 }] });
  const selected = { filter: { seasonId: 's1', from: '2026-11-01', to: '2026-11-10' }, q: 'Selected' };
  const created = range.snapshot(selected);
  assert.equal(created.pending, true);
  assert.equal(created.pendingCommands[0].id, 'legacy');
  const entry = store.outbox().find(value => value.col === 'costs' && value.id === 'legacy');
  store.acknowledge(entry, entry.data);
  assert.equal(range.snapshot(selected).pending, false);
  store.costs.save({ ...store.costs.get('legacy'), note: 'Selected edit' });
  assert.equal(range.snapshot(selected).pending, true);
  const edited = store.outbox().find(value => value.col === 'costs' && value.id === 'legacy');
  store.acknowledge(edited, edited.data);
  store.costs.remove('legacy');
  const deleted = store.outbox().find(value => value.col === 'costs' && value.id === 'legacy');
  assert.ok(deleted.base && !deleted.base.deletedAt);
  const snapshot = range.snapshot(selected);
  assert.equal(snapshot.pending, true);
  assert.equal(snapshot.records.length, 0);
  assert.equal(snapshot.pendingCommands.length, 1);
  assert.equal(snapshot.pendingCommands[0].id, deleted.id);
  assert.equal(snapshot.pendingCommands[0].version, deleted.version);
  assert.equal(snapshot.pendingCommands[0].op, 'upsert');
  assert.equal(snapshot.pendingCommands[0].status, 'local_pending_upload');
  assert.equal(snapshot.pendingCommands[0].commandId, undefined);
});

test('range snapshot zero matches never flags unrelated modern or legacy pending changes', () => {
  snapshotSeed();
  store.replaceAll({ ...store.db(), costs: [snapshotCost('modern', 's1')] });
  store.executeBusiness('cost.remove', { costId: 'modern' });
  store.costs.save({ id: 'legacy', date: '2026-11-05', cat: 'agri', note: 'Selected', allocations: [{ seasonId: 's1', amount: 100 }] });
  const entry = store.outbox().find(value => value.col === 'costs' && value.id === 'legacy');
  store.acknowledge(entry, entry.data);
  store.costs.remove('legacy');
  for (const selected of [{ filter: { seasonId: 's2' } }, { filter: { seasonId: 's1', from: '2026-11-06' } }, { filter: { seasonId: 's1', dir: 'in' } }, { filter: { seasonId: 's1', amtMax: 50 } }, { filter: { seasonId: 's1' }, q: 'No matching record' }]) {
    const snapshot = range.snapshot(selected);
    assert.equal(snapshot.pending, false, JSON.stringify(selected));
    assert.equal(snapshot.pendingCommands.length, 0);
    assert.equal(snapshot.records.length, 0);
  }
});
test('参谋范围标题与实际类别、细分、方向和搜索一致，往季身份不被称当前季', () => {
  seed();const entry=require('../utils/advisor-entry');
  const selected=range.normalize({currentGrowing:true,cats:['agri'],subs:['化肥'],dir:'out'},'供货商');
  assert.match(range.title(selected),/全部在种季.*支出.*农资投入.*化肥.*供货商/);
  assert.equal(entry.contextLabel({ledgerRange:selected}),range.title(selected));
  const snapshot=range.snapshot(selected);
  assert.equal(entry.contextLabel({ledgerRange:selected,rangeSnapshot:snapshot}),snapshot.title);
  store.seasons.save({id:'s1',status:'done',harvestDate:'2026-11-02'});
  assert.match(entry.contextLabel({ledgerRange:{filter:{seasonId:'s1'}}}),/东地.*往季/);
  assert.equal(entry.contextLabel({ledgerRange:{filter:{currentGrowing:true}}}),'全部在种季');
  const restricted=range.normalize({seasonId:'s2',account:'cash',amtMin:0,amtMax:30,onlyDebt:true,onlyAttach:true,onlyLinked:true});
  const label=range.title(restricted);
  assert.match(label,/账户 现金.*金额≥¥0.*金额≤¥30.*未结款.*有附件.*关联农事/);
  assert.notEqual(label,range.title({seasonId:'s2'}));
  assert.equal(entry.contextLabel({ledgerRange:restricted}),label);
});

test('删季恢复合并份额，不覆盖另一季期间修改', () => {
  seed();
  store.logs.save({ id: 'l1', seasonId: 's1', date: '2026-11-01', text: '施肥', stockApplied: [{ name: '化肥', qty: 2 }] });
  store.tasks.save({ id: 't1', seasonId: 's1', title: '施肥' });
  store.seasons.remove('s1');
  assert.equal(store.seasons.get('s1'), undefined);
  assert.equal(store.logs.bySeason('s1').length, 0);
  assert.equal(store.costs.get('c1').amount, 66.67);
  assert.equal(store.costs.get('c1').debt.paidAmount, 26.67);
  store.costs.save(Object.assign({}, store.costs.get('c1'), { allocations: [{ seasonId: 's2', amount: 70 }], note: '另一季更正' }));
  store.trash.restore('seasons', 's1');
  assert.equal(store.costs.get('c1').amount, 103.33);
  assert.equal(store.costs.get('c1').note, '另一季更正');
  assert.equal(store.costs.get('c1').debt.paidAmount, 40);
  assert.equal(store.logs.bySeason('s1')[0].stockApplied[0].qty, 2);
  assert.equal(store.tasks.bySeason('s1').length, 1);
});

test('恢复在种季冲突与到期必须拒绝，往季不挤当前季', () => {
  seed();
  store.seasons.remove('s1');
  store.seasons.save({ id: 's3', plotId: 'p1', sowDate: '2026-11-02', crop: 'wheat' });
  assert.throws(() => store.seasons.restore('s1'), /growing_season_conflict/);
  const deleted = store.db().seasons.find(season => season.id === 's1');
  deleted.status = 'done';
  store.seasons.restore('s1');
  assert.equal(store.seasons.current('p1').id, 's3');
  store.seasons.remove('s1');
  deleted.deletedAt = Date.now() - 31 * 86400000;
  assert.throws(() => store.seasons.restore('s1'), /restore_expired/);
});

test('共用账随两个季连续删除后，可按任意顺序恢复各自金额与结款份额', () => {
  seed();
  store.seasons.remove('s1');
  store.seasons.remove('s2');
  assert.equal(store.costs.all().length, 0);
  store.seasons.restore('s1');
  assert.equal(store.costs.get('c1').amount, 33.33);
  assert.equal(store.costs.get('c1').debt.paidAmount, 13.33);
  store.seasons.restore('s2');
  assert.equal(store.costs.get('c1').amount, 100);
  assert.equal(store.costs.get('c1').debt.paidAmount, 40);
  assert.equal(store.costs.all().length, 1);
});

test('永久删一个季不销毁另一个回收季待恢复的共用账', () => {
  seed();
  store.seasons.remove('s1');
  store.seasons.remove('s2');
  store.seasons.purge('s2');
  store.seasons.restore('s1');
  assert.equal(store.costs.get('c1').amount, 33.33);
  assert.equal(store.costs.get('c1').debt.paidAmount, 13.33);
  assert.equal(store.seasons.get('s2'), undefined);
});

test('收获更正不得覆盖旧共用卖粮账的其他季份额', () => {
  seed();
  const sale = store.costs.save({ id: 'shared-sale', date: '2026-11-01', dir: 'in', cat: 'grain', allocations: [{ seasonId: 's1', amount: 40 }, { seasonId: 's2', amount: 60 }], calc: { mode: 'perJin', qty: 100, unitPrice: 1 } });
  assert.throws(() => store.seasons.saveHarvest('s1', { yieldJin: 45, harvestDate: '2026-11-01' }, { id: sale.id, allocations: [{ seasonId: 's1', amount: 45 }] }), /harvest_income_shared_requires_review/);
  assert.equal(store.costs.get(sale.id).amount, 100);
  assert.equal(store.costs.amountFor(store.costs.get(sale.id), 's2'), 60);
});

test('天气逐字段缺测、负温度和手工保护，不把空雨量变零', () => {
  seed();
  store.seasons.save({ id: 's1', status: 'done', harvestDate: '2026-11-03' });
  store.weather.setManual('p1', '2026-11-01', -3, '');
  store.weather.putApi('p1', { '2026-11-01': { t: 20, p: 2 }, '2026-11-02': { t: null, p: 3 }, '2026-11-03': { t: 4, p: null } });
  const result = stats.weatherSeries(store.seasons.get('s1'));
  assert.equal(result.gdd, 1);
  assert.equal(result.rain, 3);
  assert.equal(result.temperatureKnown, 2);
  assert.equal(result.rainKnown, 1);
  assert.equal(store.weather.get('p1', '2026-11-01').p, null);
  const accumulated = require('../utils/growth').current(store.seasons.get('s1'));
  assert.equal(accumulated.gdd, 0);
  assert.equal(accumulated.missing, 1);
});

test('单位不一致不扣库存，已收款总额不得静默减少', () => {
  const cost = seed();
  store.stock.upsert({ name: '化肥', unit: '袋', onHand: 10 });
  assert.equal(store.stock.applyLog({ areaMu: 10, materials: [{ name: '化肥', rate: 1, unit: '斤/亩' }] }, null), null);
  assert.equal(store.stock.find('化肥').onHand, 10);
  assert.throws(() => store.costs.save(Object.assign({}, cost, { allocations: [{ seasonId: 's1', amount: 30 }] })), /paid_amount_exceeds_total/);
});

test('收获连续更正更新同一卖粮账，产量单改不删除收入', () => {
  seed();
  const draft = { date: '2026-11-03', cat: 'grain', allocations: [{ seasonId: 's1', amount: 100 }], calc: { mode: 'perJin', qty: 100, unitPrice: 1 }, debt: { paidAmount: 20, settled: false } };
  const first = store.seasons.saveHarvest('s1', { harvestDate: '2026-11-03', yieldJin: 100 }, draft);
  const second = store.seasons.saveHarvest('s1', { yieldJin: 120 }, Object.assign({}, draft, { allocations: [{ seasonId: 's1', amount: 120 }] }));
  assert.equal(second.cost.id, first.cost.id);
  assert.equal(store.costs.all(cost => cost.cat === 'grain').length, 1);
  assert.equal(second.cost.debt.paidAmount, 20);
  assert.throws(() => store.seasons.saveHarvest('s1', { yieldJin: 10 }, Object.assign({}, draft, { allocations: [{ seasonId: 's1', amount: 10 }] })), /paid_amount_exceeds_total/);
  store.seasons.saveHarvest('s1', { yieldJin: 200 }, null);
  assert.equal(store.costs.get(first.cost.id).amount, 120);
});

test('周期周日不变周一，同期重复保存与分期fire不重复', () => {
  seed();
  const recurring = store.recurring.save({ id: 'r1', name: '分期', day: 0, freq: 'week', mode: 'fixed', amount: 33.33, installment: { total: 100, periods: 3, index: 1 } });
  assert.equal(store.recurring.dueOn(recurring, '2026-11-08'), true);
  assert.equal(store.recurring.dueOn(recurring, '2026-11-09'), false);
  const bill = { recurringId: 'r1', recurringDate: '2026-11-08', date: '2026-11-08', cat: 'labor', allocations: [{ seasonId: 's1', amount: 33.33 }] };
  const first = store.costs.save(Object.assign({}, bill));
  const second = store.costs.save(Object.assign({}, bill));
  assert.equal(first.id, second.id);
  store.recurring.fire('r1', '2026-11-08');
  store.recurring.fire('r1', '2026-11-08');
  assert.equal(store.recurring.get('r1').installment.index, 2);
  store.recurring.fire('r1', '2026-11-15');
  assert.equal(store.recurring.get('r1').amount, 33.34);
});

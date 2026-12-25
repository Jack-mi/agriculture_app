const test = require('node:test');
const assert = require('node:assert/strict');
const scope = require('../../cloudfunctions/advisorAgent/scope');
const { createDatabase } = require('./ai-records-db');

test('云工具范围金额/筛选/欠款与原账分开，不扩大到其他季', () => {
  const seasons = [{ id: 's1', plotId: 'p1' }, { id: 's2', plotId: 'p2' }];
  const plots = [{ id: 'p1', name: '东地' }, { id: 'p2', name: '西地' }];
  const range = scope.normalize({ ledgerRange: { filter: { seasonId: 's1', amtMax: 34 }, q: '东地' } });
  const cost = { id: 'c1', cat: 'agri', date: '2026-11-01', allocations: [{ seasonId: 's1', amount: 33.33 }, { seasonId: 's2', amount: 66.67 }], debt: { paidAmount: 40, settled: false } };
  assert.equal(scope.matches(cost, range, seasons, plots), true);
  assert.equal(scope.amount(cost, range, seasons), 33.33);
  assert.equal(scope.summary([cost], range, seasons, () => '农资').payable, 19.99);
  assert.equal(scope.matches(Object.assign({}, cost, { allocations: [{ seasonId: 's2', amount: 33 }] }), range, seasons, plots), false);
});
test('T74云范围a/b/c/a+b按完整向量分配剩款，组合合计5332分', () => {
  const seasons = ['a', 'b', 'c'].map(id => ({ id, plotId: 'plot-' + id }));
  const cost = { id: 'thirds', dir: 'out', date: '2026-11-05', totalCents: 10000, allocationLedger: [{ seasonId: 'a', originSeasonId: 'a', amountCents: 3333, attributionState: 'active' }, { seasonId: 'b', originSeasonId: 'b', amountCents: 3333, attributionState: 'active' }, { seasonId: 'c', originSeasonId: 'c', amountCents: 3334, attributionState: 'active' }], settlement: { state: 'partial', party: '供货方' }, settlements: [{ id: 'payment', amountCents: 2000 }] };
  for (const [ids, expense, payable] of [[['a'], 3333, 2666], [['b'], 3333, 2666], [['c'], 3334, 2668], [['a', 'b'], 6666, 5332]]) {
    const selected = scope.normalize({ ledgerRange: { filter: { seasonIds: ids } } });
    assert.equal(Math.round(scope.amount(cost, selected, seasons) * 100), expense);
    assert.equal(Math.round(scope.summary([cost], selected, seasons, () => '机械').payable * 100), payable);
  }
});

test('云范围按地块包含未归季份额，指定季仍只算明确归属', () => {
  const seasons = [{ id: 's1', plotId: 'p1' }, { id: 's2', plotId: 'p2' }];
  const plots = [{ id: 'p1', name: '东地' }, { id: 'p2', name: '西地' }];
  const cost = { id: 'plot-cost', dir: 'out', date: '2026-11-05', totalCents: 10000, allocationKind: 'plot', allocationLedger: [
    { plotId: 'p1', originPlotId: 'p1', seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'active' },
    { plotId: 'p2', originPlotId: 'p2', seasonId: null, originSeasonId: null, amountCents: 4000, attributionState: 'active' }
  ], settlement: { state: 'unpaid', party: '供货方' } };
  const plotRange = scope.normalize({ ledgerRange: { filter: { plotId: 'p2' } } });
  assert.equal(scope.amount(cost, plotRange, seasons), 40);
  assert.equal(scope.summary([cost], plotRange, seasons, () => '农资').payable, 40);
  assert.equal(scope.amount(cost, scope.normalize({ ledgerRange: { filter: { seasonId: 's2' } } }), seasons), 0);
});

test('AI收支工具明确账面差额不是现金或最终经营利润，不把负差额当净亏', () => {
  const result = scope.summary([{ id: 'expense', dir: 'out', totalCents: 9800 }], scope.normalize({}), [], () => '农资');
  assert.equal(result.net, -98);
  assert.equal(result.financialBasis, 'accounting_difference');
  assert.equal(result.cashBalanceIncluded, false);
  assert.equal(result.finalOperatingProfitKnown, false);
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), { createRequire } = require('node:module');
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => createDatabase() } : nativeRequire(name), console, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.prompts = () => [orchPrompt({}), expertPrompt("bookkeeper", {})];', sandbox, { filename });
  for (const prompt of sandbox.exports.prompts()) {
    assert.match(prompt, /query_summary\.net\s*只表示当前记录的账面差额/);
    assert.match(prompt, /不得称“净亏\/亏损\/最终利润”/);
    assert.match(prompt, /未具备时明确尚不能确定/);
  }
});

test('云端汇总完整分页，不遗漏1000条以后记录且账号隔离', async () => {
  const db = createDatabase();
  for (let index = 0; index < 1101; index++) await db.collection('costs').doc('c' + String(index).padStart(5, '0')).set({ data: { _openid: 'owner', amount: 1, seasonId: 's1' } });
  await db.collection('costs').doc('foreign').set({ data: { _openid: 'other', amount: 999, seasonId: 's1' } });
  const rows = await scope.readAll(db, 'costs', 'owner');
  assert.equal(rows.length, 1101);
  assert.equal(scope.summary(rows, scope.normalize({}), [], () => '农资').expense, 1101);
});

test('全部在种季冻结时不包括往季，无在种季是空范围不是全历史', async () => {
  const db = createDatabase();
  await db.collection('seasons').doc('growing').set({ data: { _openid: 'owner', status: 'growing' } });
  await db.collection('seasons').doc('past').set({ data: { _openid: 'owner', status: 'done' } });
  const range = await scope.freeze(db, 'owner', { ledgerRange: { filter: { currentGrowing: true } } });
  assert.deepEqual(range.filter.seasonIds, ['growing']);
  assert.equal(scope.amount({ allocations: [{ seasonId: 'growing', amount: 20 }, { seasonId: 'past', amount: 80 }] }, range, []), 20);
  const empty = await scope.freeze(db, 'empty', { ledgerRange: { filter: { currentGrowing: true } } });
  assert.deepEqual(empty.filter.seasonIds, []);
  assert.equal(scope.matches({ date: '2026-11-05', allocations: [{ seasonId: 'past', amount: 80 }] }, empty, [], []), false);
});

test('气象源保留负温与缺测，不把雨量缺测变成无雨', () => {
  const qweather = require('../../cloudfunctions/weatherForecast/qweather');
  const mapped = qweather.mapDay({
    forecastStartTime: '2026-11-01T00:00+08:00',
    temperatureAvg: { value: -5 },
    temperatureMax: { value: 1 },
    temperatureMin: { value: -8 },
    daytime: { condition: { code: '100' } },
    nighttime: { condition: { code: '100' } }
  });
  assert.equal(mapped.t, -5);
  assert.equal(mapped.p, null);
  assert.equal(mapped.wind, null);
  const dry = qweather.mapDay({
    forecastStartTime: '2026-11-02T00:00+08:00',
    temperatureAvg: null,
    daytime: { precipitation: { amount: { value: 0 } } },
    nighttime: { precipitation: { amount: { value: 0 } } }
  });
  assert.equal(dry.t, null);
  assert.equal(dry.p, 0);
});

test('删季后的新账本云范围与本机原总额、分摊剩款和未知结款一致', () => {
  const domain = require('../utils/business-domain');
  const cost = { id: 'shared', dir: 'out', date: '2026-11-05', totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'deletedSeason' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 4000, attributionState: 'active' }], settlement: { state: 'partial', party: '作业方' }, settlements: [{ id: 'payment', amountCents: 8000 }] };
  const seasons = [{ id: 's1', plotId: 'p1' }, { id: 's2', plotId: 'p2' }];
  const all = scope.normalize({}), selected = scope.normalize({ currentSeasonId: 's2' });
  assert.equal(scope.amount(cost, all, seasons), domain.totalCents(cost) / 100);
  assert.equal(scope.summary([cost], all, seasons, () => '机械').payable, 20);
  assert.equal(scope.amount(cost, selected, seasons), 40);
  assert.equal(scope.summary([cost], selected, seasons, () => '机械').payable, 8);
  const unknown = { ...cost, settlements: [], settlement: { state: 'unknown' } };
  assert.equal(scope.summary([unknown], all, seasons, () => '机械').payable, 0);
  assert.equal(scope.matches(unknown, scope.normalize({ ledgerRange: { filter: { onlyDebt: true } } }), seasons, []), false);
});

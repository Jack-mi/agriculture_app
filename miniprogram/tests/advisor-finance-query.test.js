const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('./ai-records-db');
const { queryFinance } = require('../../cloudfunctions/advisorAgent/finance-query');

async function fixture() {
  const db = createDatabase();
  for (const [plotId, seasonId] of [['p1', 's1'], ['p2', 's2']]) {
    await db.collection('plots').doc(plotId).set({ data: { _openid: 'owner', id: plotId, name: plotId, area: 10 } });
    await db.collection('seasons').doc(seasonId).set({ data: { _openid: 'owner', id: seasonId, plotId, crop: 'wheat', status: 'growing', sowDate: '2026-01-01' } });
  }
  const cost = (id, seasonId, dir, totalCents, date) => ({ _openid: 'owner', id, dir, category: dir === 'in' ? 'grain' : 'agri', date, totalCents, allocationLedger: [{ seasonId, originSeasonId: seasonId, amountCents: totalCents, attributionState: 'active' }], settlement: { state: 'unpaid', party: '往来方' } });
  await db.collection('costs').doc('oct').set({ data: cost('oct', 's1', 'out', 10000, '2026-10-15') });
  await db.collection('costs').doc('nov').set({ data: cost('nov', 's1', 'in', 40000, '2026-11-01') });
  await db.collection('costs').doc('old').set({ data: cost('old', 's2', 'out', 5000, '2025-12-31') });
  await db.collection('tags').doc('tags-owner').set({ data: { _openid: 'owner', accounts: [{ key: 'cash', name: '现金', openingKnown: true, openingCents: 100000, openingDate: '2026-01-01' }], stock: [{ id: 'fert', name: '尿素', onHand: 2, lastPrice: 50 }] } });
  return db;
}
const options = (db, args, activeRange) => ({ db, openid: 'owner', args, context: { today: '2026-11-10' }, activeRange: activeRange || { filter: {}, q: '' }, catName: cost => cost.category });

test('财务四范围与六个月趋势来自同一范围汇总', async () => {
  const db = await fixture();
  const month = await queryFinance(options(db, { kind: 'month', period: '2026-11' }));
  assert.equal(month.summary.income, 400);assert.equal(month.summary.expense, 0);assert.equal(month.summary.net, 400);
  assert.equal(month.trend.length, 6);assert.equal(month.trend.at(-2).expense, 100);
  const year = await queryFinance(options(db, { kind: 'year', period: '2026' }));
  assert.equal(year.summary.income, 400);assert.equal(year.summary.expense, 100);
  assert.equal(year.trend.at(-1).ym, '2026-12');
  assert.equal(year.trend.find(row => row.ym === '2026-11').income, 400);
  assert.deepEqual(year.sourceRefs.filter(row => row.collection === 'costs').map(row => row.id).sort(), ['nov', 'oct', 'old']);
  assert.ok(year.sourceRefs.some(row => row.collection === 'tags' && row.id === 'tags'));
  const season = await queryFinance(options(db, { kind: 'season', seasonId: 's1' }));
  assert.equal(season.recordCount, 2);
  const all = await queryFinance(options(db, { kind: 'all' }));
  assert.equal(all.recordCount, 3);
});

test('资产负债使用期初、库存和待收付，不用账面差额冒充现金', async () => {
  const db = await fixture();
  const result = await queryFinance(options(db, { kind: 'all' }));
  assert.deepEqual(result.balance, { cash: 1000, stockValue: 100, receivable: 400, payable: 150, assets: 1500, liabilities: 150, net: 1350 });
  assert.equal(result.summary.net, 250);
  assert.equal(result.complete, true);
});

test('指定季不能越过范围，账户期初不全时资产待核对', async () => {
  const db = await fixture();
  const denied = await queryFinance(options(db, { kind: 'season', seasonId: 's1' }, { filter: { seasonId: 's2' }, q: '' }));
  assert.equal(denied.error, 'scope_mismatch');
  const tags = db.dump('tags')[0];
  await db.collection('tags').doc('tags-owner').update({ data: { accounts: [{ ...tags.accounts[0], openingKnown: false }] } });
  const result = await queryFinance(options(db, { kind: 'all' }));
  assert.equal(result.balance.cash, null);assert.equal(result.balance.assets, null);assert.equal(result.balance.net, null);
  assert.deepEqual(result.warnings, ['account_incomplete']);
});

test('unknown stock prices cannot become zero-valued complete assets and invalid periods are rejected', async () => {
  const db = await fixture();
  await db.collection('tags').doc('tags-owner').update({ data: { stock: [{ id: 'unknown', name: '库存未知', onHand: 10, costCents: null, lastPrice: 0, valuationQuality: 'partial' }] } });
  const result = await queryFinance(options(db, { kind: 'all' }));
  assert.equal(result.balance.stockValue, null); assert.equal(result.balance.assets, null); assert.equal(result.balance.net, null);
  assert.equal(result.stockValuation.complete, false); assert.ok(result.warnings.includes('stock_value_incomplete'));
  for (const args of [{ kind: 'month', period: '2026-13' }, { kind: 'year', period: '2026-11' }]) assert.equal((await queryFinance(options(db, args))).error, 'badargs');
});

test('finance ranges cannot widen an already frozen date filter', async () => {
  const db = await fixture();
  for (const kind of ['month', 'year', 'all']) {
    const result = await queryFinance(options(db, { kind }, { filter: { from: '2026-11-01', to: '2026-11-10' }, q: '' }));
    assert.equal(result.summary.expense, 0, kind); assert.equal(result.summary.income, 400, kind);
    assert.equal(result.scope.from, '2026-11-01'); assert.equal(result.scope.to, '2026-11-10');
    assert.equal(result.balanceScope, 'account_all_history');
  }
});

test('finance uses the pending local range rather than old cloud amounts and leaves account-wide balances unknown', async () => {
  const db = await fixture();
  const snapshot = { version: 1, owner: 'owner', pending: true, capturedAt: Date.now(), range: { filter: { seasonId: 's1', from: '2026-11-01', to: '2026-11-10' }, version: 1 }, seasons: db.dump('seasons'), plots: db.dump('plots'), records: [{ id: 'local-cost', date: '2026-11-05', dir: 'out', totalCents: 15000, businessVersion: '1234567890abcdef', allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 15000, attributionState: 'active' }], settlement: { state: 'unknown' } }] };
  const input = options(db, { kind: 'month', period: '2026-11' }, snapshot.range);
  input.context.rangeSnapshot = snapshot;
  const result = await queryFinance(input);
  assert.equal(result.source, 'local_pending_upload'); assert.equal(result.summary.expense, 150); assert.equal(result.summary.income, 0);
  assert.equal(result.trend.at(-1).expense, 150); assert.equal(result.complete, false);
  assert.equal(result.balance.cash, null); assert.equal(result.balance.payable, null); assert.equal(result.balance.receivable, null); assert.equal(result.balance.assets, null);
  assert.equal(result.stockValuation.knownValue, null); assert.deepEqual(result.accounts, []);
  assert.ok(result.warnings.includes('finance_snapshot_partial'));
  assert.deepEqual(result.observedVersions, [{ collection: 'costs', id: 'local-cost', version: '1234567890abcdef' }]);
});

test('invalid or foreign local finance snapshots never silently fall back to cloud data', async () => {
  const db = await fixture();
  for (const snapshot of [{ version: 2, owner: 'owner', records: [] }, { version: 1, owner: 'other', records: [] }]) {
    const input = options(db, { kind: 'all' }); input.context.rangeSnapshot = snapshot;
    const result = await queryFinance(input);
    assert.equal(result.error, 'snapshot_invalid'); assert.equal(result.summary, undefined);
  }
});

test('full season expense includes a 100 yuan February cost outside the six-month trend', async () => {
  const db = await fixture();
  const original = db.dump('costs').find(cost => cost.id === 'oct');
  delete original._id;
  await db.collection('costs').doc('oct').update({ data: { date: '2026-02-28' } });
  await db.collection('costs').doc('nov-expense').set({ data: { ...original, id: 'nov-expense', date: '2026-11-05', totalCents: 223033, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 223033, attributionState: 'active' }] } });
  const before = db.dump('costs');
  const result = await queryFinance(options(db, { kind: 'season', seasonId: 's1' }));
  assert.equal(result.summary.expense, 2330.33);
  assert.equal(result.trend.at(-1).expense, 2230.33);
  assert.equal(result.trend.reduce((sum, row) => sum + Math.round(row.expense * 100), 0), 223033);
  assert.deepEqual(result.trendScope, { filter: { seasonId: 's1', from: '2026-06-01', to: '2026-11-30' }, q: '', version: 1, months: 6, dateBasis: 'cost.date' });
  assert.equal(result.scope.from, ''); assert.equal(result.scope.to, '');
  assert.deepEqual(db.dump('costs'), before);
});

test('monthly trend intersects frozen start and end dates and preserves other scope filters', async () => {
  const db = await fixture();
  const original = db.dump('costs').find(cost => cost.id === 'oct');
  delete original._id;
  for (const [id, seasonId, date, totalCents] of [['start', 's1', '2026-10-15', 1200], ['before-start', 's1', '2026-10-14', 10000], ['end', 's1', '2026-11-10', 2300], ['after-end', 's1', '2026-11-11', 10000], ['outside-season', 's2', '2026-11-05', 10000], ['outside-search', 's1', '2026-11-05', 10000]]) {
    await db.collection('costs').doc(id).set({ data: { ...original, id, date, totalCents, note: id === 'outside-search' ? 'Excluded' : 'Selected', allocationLedger: [{ seasonId, originSeasonId: seasonId, amountCents: totalCents, attributionState: 'active' }] } });
  }
  const range = { filter: { seasonId: 's1', dir: 'out', from: '2026-10-15', to: '2026-11-10' }, q: 'Selected' };
  const before = JSON.stringify(range);
  for (const kind of ['month', 'year', 'season', 'all']) {
    const result = await queryFinance(options(db, { kind, seasonId: 's1' }, range));
    assert.equal(result.trend.find(row => row.ym === '2026-10').expense, 12, kind);
    assert.equal(result.trend.find(row => row.ym === '2026-11').expense, 23, kind);
    assert.equal(result.trend.reduce((sum, row) => sum + Math.round(row.expense * 100), 0), 3500, kind);
    assert.equal(result.summary.expense, kind === 'month' ? 23 : 35, kind);
    assert.equal(result.trendScope.filter.from, '2026-10-15'); assert.equal(result.trendScope.filter.to, '2026-11-10');
    assert.equal(result.trendScope.filter.seasonId, 's1'); assert.equal(result.trendScope.filter.dir, 'out'); assert.equal(result.trendScope.q, 'Selected');
    assert.equal(result.balanceScope, 'account_all_history');
  }
  assert.equal(JSON.stringify(range), before);
});

test('one-sided and disjoint frozen dates never widen the six-month trend', async () => {
  const db = await fixture();
  for (const [filter, expense, income] of [[{ from: '2026-11-01' }, 0, 400], [{ to: '2026-10-31' }, 100, 0], [{ to: '2026-05-31' }, 0, 0], [{ from: '2026-12-01' }, 0, 0]]) {
    const result = await queryFinance(options(db, { kind: 'all' }, { filter, q: '' }));
    assert.equal(result.trend.reduce((sum, row) => sum + row.expense, 0), expense);
    assert.equal(result.trend.reduce((sum, row) => sum + row.income, 0), income);
    assert.equal(result.trend.length, 6);
  }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createDatabase } = require('./ai-records-db');
const harness = require('../../cloudfunctions/advisorAgent/harness/mvp');
const taskFlow = require('../../cloudfunctions/advisorAgent/task-flow');
const { resolveHomeScope } = require('../../cloudfunctions/advisorAgent/home-scope');
const { queryFinance } = require('../../cloudfunctions/advisorAgent/finance-query');
const { parseTrace } = require('../utils/trace');

function loadAdvisor(options = {}) {
  const db = options.db || createDatabase();
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  const cloud = options.cloud || { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) };
  const sandbox = {
    exports: {},
    require: name => {
      if (name === 'wx-server-sdk') return cloud;
      if (name === './auth') return { ...nativeRequire(name), verify: async () => {}, touch: async () => {} };
      return nativeRequire(name);
    },
    console: { error() {}, log() {}, warn() {} },
    setTimeout,
    clearTimeout,
    Buffer,
    process
  };
  const extra = `
  ${options.inject || ''}
  exports._impl = (name, args, context, frozenRange) => sessionContext.run(
    { openid: 'owner', event: { reqId: 'r_gen', context: context || {} }, frozenRange, references: new Map(), metrics: {} },
    () => impl('owner', name, args, [])
  );
  exports._expertTools = (role, request) => expertTools({ role, tools: role === 'bookkeeper' ? BOOK_TOOLS : role === 'logger' ? LOG_TOOLS : AGRI_TOOLS }, request).map(t => t.function.name);
  exports._toolCounts = () => ({ book: BOOK_TOOLS.length, log: LOG_TOOLS.length, agri: AGRI_TOOLS.length });
  exports._guardWith = (setupFn, reply, message) => sessionContext.run({ openid: 'owner', event: { message: message || '' }, references: new Map(), metrics: {} }, () => {
    const s = evidenceStore();
    setupFn(s);
    return guardReply(reply);
  });
  exports._main = main;
  exports._sessionContext = sessionContext;
  `;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\n' + extra, sandbox, { filename });
  return { db, api: sandbox.exports };
}

test('orchestrator shallow-copied cfg still persists actualModel (hy4-flash) instead of falling back to hy3', async () => {
  const db = createDatabase();
  await db.collection('users').doc('owner').set({ data: { _openid: 'owner', status: 'active', version: 1 } });
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1', name: '东大块', area: 12 } });
  await db.collection('config').doc('advisor_ai').set({
    data: { baseUrl: 'https://cloud1-test.api.tcloudbasegateway.com/v1/ai/cloudbase', model: 'hy3' }
  });
  let step = 0;
  const cloud = {
    DYNAMIC_CURRENT_ENV: 'test',
    init() {},
    database: () => db,
    getWXContext: () => ({ OPENID: 'owner' }),
    createNewInstance: () => ({
      ai: () => ({
        createModel: () => ({
          generateText: async input => {
            step++;
            assert.equal(input.model, 'hy4-flash');
            if (step === 1) {
              return {
                rawResponses: [{
                  model: 'hy4-flash',
                  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
                  choices: [{ message: { role: 'assistant', content: '当前没有在种季。' } }]
                }]
              };
            }
            return {
              rawResponses: [{
                model: 'hy4-flash',
                choices: [{ message: { role: 'assistant', content: '{"suggestions":["看下地块列表","查看历史记录","新建种植季"]}' } }]
              }]
            };
          }
        })
      })
    })
  };
  const { api } = loadAdvisor({ db, cloud });
  const result = await api._sessionContext.run(
    { openid: 'owner', event: {}, rawEvent: {}, context: {}, references: new Map(), metrics: { modelCalls: 0, modelMs: 0, toolCalls: 0, toolMs: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 } },
    () => api._main({
      reqId: 'r_actual_model_orch',
      ctxKey: 'g',
      message: '东大块小麦支出费用和接下来农事怎么安排',
      context: { today: '2026-12-29' }
    })
  );
  assert.equal(result.ok, true);
  assert.equal(result.route, 'orchestrator');
  assert.equal(result.model, 'hy4-flash');
  const saved = db.dump('advisorRequests').find(r => r.reqId === 'r_actual_model_orch');
  assert.equal(saved.model, 'hy4-flash');
});

test('query_weather computes arbitrary date range effective/active GDD, custom baseTemp, rain, frost, wind and dataCoverage', async () => {
  const { db, api } = loadAdvisor();
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1', name: '东大块', area: 12 } });
  await db.collection('seasons').doc('s_past').set({ data: { _openid: 'owner', id: 's_past', plotId: 'p1', crop: 'wheat', sowDate: '2025-10-10', harvestDate: '2026-06-10', status: 'done' } });
  await db.collection('seasons').doc('s_now').set({ data: { _openid: 'owner', id: 's_now', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-10', status: 'growing' } });
  const wData = {
    '2025-10-15': { t: 10, p: 0, wind: 2 },
    '2025-10-16': { t: 12, p: 30, wind: 6 },
    // 2-day gap: Oct 17, Oct 18 interpolated between 12 and 16 -> 14°C each
    '2025-10-19': { t: 16, p: 2, wind: 3 },
    '2025-10-20': { t: -2, p: 0, wind: 7 },
    // 4-day gap: Oct 21..Oct 24 unfilled
    '2025-10-25': { t: 14, p: 0, wind: 2 },
    '2026-10-20': { t: 15, p: 1, wind: 1 }
  };
  for (const [date, val] of Object.entries(wData)) {
    await db.collection('weather').doc('p1@' + date).set({ data: { _openid: 'owner', plotId: 'p1', date, ...val, src: 'api' } });
  }
  // Even when locked to s_now (growing season), includeHistory: true allows reading 2025 range
  const res = await api._impl('query_weather', { plotId: 'p1', start: '2025-10-15', end: '2025-10-25', includeHistory: true }, { currentSeasonId: 's_now', today: '2026-12-29' });
  assert.equal(res.scopeExpanded, 'historical_seasons');
  // Effective GDD (base 0): 10 + 12 + 14 + 14 + 16 + 0(-2 clamped) + 14 = 80
  assert.equal(res.stats.effectiveGdd, 80);
  assert.equal(res.stats.rawGdd, 80);
  assert.equal(res.stats.activeGdd, 80);
  assert.equal(res.stats.missingDays, 6);
  assert.equal(res.stats.interpolatedDays, 2);
  assert.equal(res.stats.unfilledDays, 4);
  assert.equal(res.stats.totalRainMm, 32);
  assert.equal(res.stats.rainDays, 2);
  assert.equal(res.stats.heavyRainDays, 1);
  assert.equal(res.stats.maxDailyRainMm, 30);
  assert.equal(res.stats.maxDailyRainDate, '2025-10-16');
  assert.equal(res.stats.frostDays, 1);
  assert.equal(res.stats.minTemp, -2);
  assert.equal(res.stats.minTempDate, '2025-10-20');
  assert.equal(res.stats.maxTemp, 16);
  assert.equal(res.stats.maxTempDate, '2025-10-19');
  assert.equal(res.stats.windyDays, 2);
  assert.equal(res.stats.maxWindMs, 7);
  assert.equal(res.stats.maxWindDate, '2025-10-20');
  assert.equal(res.dataCoverage.earliestDate, '2025-10-15');
  assert.equal(res.dataCoverage.latestDate, '2026-10-20');
  assert.equal(res.dataCoverage.totalStoredDays, 6);

  // Custom baseTemp=10 (e.g. corn): (10-10)+(12-10)+(14-10)+(14-10)+(16-10)+0+(14-10) = 20
  const cornRes = await api._impl('query_weather', { plotId: 'p1', start: '2025-10-15', end: '2025-10-25', baseTemp: 10, includeHistory: true }, { currentSeasonId: 's_now', today: '2026-12-29' });
  assert.equal(cornRes.stats.baseTemp, 10);
  assert.equal(cornRes.stats.effectiveGdd, 20);
  assert.equal(cornRes.stats.activeGdd, 80); // sum of temps >= 10
});

test('query_growth_stage supports includeDone and asOfDate for historical seasons', async () => {
  const { db, api } = loadAdvisor();
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1', name: '东大块', area: 10 } });
  await db.collection('seasons').doc('s_past').set({ data: { _openid: 'owner', id: 's_past', plotId: 'p1', crop: 'wheat', sowDate: '2025-10-01', harvestDate: '2026-06-10', status: 'done' } });
  await db.collection('weather').doc('p1@2025-10-01').set({ data: { _openid: 'owner', plotId: 'p1', date: '2025-10-01', t: 20, p: 0, wind: 2 } });
  await db.collection('weather').doc('p1@2025-10-02').set({ data: { _openid: 'owner', plotId: 'p1', date: '2025-10-02', t: 20, p: 5, wind: 3 } });
  await db.collection('weather').doc('p1@2025-10-20').set({ data: { _openid: 'owner', plotId: 'p1', date: '2025-10-20', t: 10, p: 10, wind: 4 } });

  const def = await api._impl('query_growth_stage', {}, { today: '2026-12-29' });
  assert.equal(def.records.length, 0);

  const hist = await api._impl('query_growth_stage', { includeDone: true, asOfDate: '2025-10-02' }, { today: '2026-12-29' });
  assert.equal(hist.records.length, 1);
  assert.equal(hist.records[0].seasonId, 's_past');
  assert.equal(hist.records[0].effectiveGdd, 40);
  assert.equal(hist.records[0].recent7dWeather.totalRainMm, 5);
});

test('query_costs, query_logs, query_seasons and query_season_analytics filter by year/date/cat/op and allow includeHistory safely', async () => {
  const { db, api } = loadAdvisor();
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1', name: '东大块', area: 12 } });
  await db.collection('plots').doc('p2').set({ data: { _openid: 'owner', id: 'p2', name: '西坡地', area: 8 } });
  await db.collection('seasons').doc('s_2025').set({ data: { _openid: 'owner', id: 's_2025', plotId: 'p1', crop: 'wheat', sowDate: '2025-10-10', harvestDate: '2026-06-10', status: 'done', yieldJin: 10000 } });
  await db.collection('seasons').doc('s_2026').set({ data: { _openid: 'owner', id: 's_2026', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-10', status: 'growing' } });
  await db.collection('seasons').doc('s_other').set({ data: { _openid: 'other', id: 's_other', plotId: 'px', crop: 'corn', sowDate: '2025-06-01', status: 'done' } });
  await db.collection('costs').doc('c_2025_fert').set({ data: { _openid: 'owner', id: 'c_2025_fert', dir: 'out', cat: 'agri', sub: '化肥', date: '2025-10-20', amount: 1800, allocations: [{ seasonId: 's_2025', amount: 1800 }] } });
  await db.collection('costs').doc('c_2025_mach').set({ data: { _openid: 'owner', id: 'c_2025_mach', dir: 'out', cat: 'mach', sub: '旋耕', date: '2025-10-12', amount: 600, allocations: [{ seasonId: 's_2025', amount: 600 }] } });
  await db.collection('costs').doc('c_2026_seed').set({ data: { _openid: 'owner', id: 'c_2026_seed', dir: 'out', cat: 'agri', sub: '种子', date: '2026-10-11', amount: 900, allocations: [{ seasonId: 's_2026', amount: 900 }] } });
  await db.collection('logs').doc('l_2025_spray').set({ data: { _openid: 'owner', id: 'l_2025_spray', seasonId: 's_2025', date: '2026-04-15', ops: ['打药'], text: '喷戊唑醇防白粉' } });
  await db.collection('logs').doc('l_2025_fert').set({ data: { _openid: 'owner', id: 'l_2025_fert', seasonId: 's_2025', date: '2026-03-10', ops: ['施肥'], text: '追尿素' } });

  // From ledger currentGrowing context, without includeHistory -> only 2026 cost
  const growingOnly = await api._impl('query_costs', {}, { ledgerRange: { filter: { currentGrowing: true }, q: '', version: 1 }, today: '2026-12-29' });
  assert.equal(growingOnly.totalCount, 1);
  assert.equal(growingOnly.records[0].id, 'c_2026_seed');

  // With includeHistory + cat + from/to -> finds 2025 fertilizer cost and computes byCategory/byPlot
  const histCosts = await api._impl('query_costs', { includeHistory: true, cat: 'agri', from: '2025-01-01', to: '2025-12-31' }, { ledgerRange: { filter: { currentGrowing: true }, q: '', version: 1 }, today: '2026-12-29' });
  assert.equal(histCosts.scopeExpanded, 'historical_seasons');
  assert.equal(histCosts.totalCount, 1);
  assert.equal(histCosts.records[0].id, 'c_2025_fert');
  assert.equal(histCosts.byCategory[0].expense, 1800);
  assert.equal(histCosts.byPlot[0].plot, '东大块');

  // query_logs filter by op & date with opCounts
  const logRes = await api._impl('query_logs', { includeHistory: true, from: '2026-03-01', to: '2026-05-01', op: '打药' }, { ledgerRange: { filter: { currentGrowing: true }, q: '', version: 1 }, today: '2026-12-29' });
  assert.equal(logRes.totalCount, 1);
  assert.equal(logRes.opCounts['打药'], 1);
  assert.equal(logRes.dateRange.earliest, '2026-04-15');

  // query_seasons filter by year excludes foreign account
  const seasonRes = await api._impl('query_seasons', { includeHistory: true, year: '2025' }, { ledgerRange: { filter: { currentGrowing: true }, q: '', version: 1 }, today: '2026-12-29' });
  assert.equal(seasonRes.records.length, 1);
  assert.equal(seasonRes.records[0].seasonId, 's_2025');

  // query_season_analytics filter by year
  const analyticsRes = await api._impl('query_season_analytics', { includeHistory: true, year: '2025' }, { ledgerRange: { filter: { currentGrowing: true }, q: '', version: 1 }, today: '2026-12-29' });
  assert.equal(analyticsRes.records.length, 1);
  assert.equal(analyticsRes.records[0].expense, 2400);
});

test('query_farm_overview returns consolidated plots, tasks, yearSummary, accounts and low stock in one call', async () => {
  const { db, api } = loadAdvisor();
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1', name: '东大块', area: 12, lat: 36.1, lng: 120.2 } });
  await db.collection('plots').doc('p2').set({ data: { _openid: 'owner', id: 'p2', name: '西坡地', area: 8 } });
  await db.collection('seasons').doc('s1').set({ data: { _openid: 'owner', id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-10', status: 'growing' } });
  await db.collection('tasks').doc('t1').set({ data: { _openid: 'owner', id: 't1', plotId: 'p1', seasonId: 's1', title: '巡田', status: 'open' } });
  await db.collection('costs').doc('c1').set({ data: { _openid: 'owner', id: 'c1', dir: 'out', cat: 'agri', date: '2026-11-01', amount: 500, totalCents: 50000, account: 'cash', accountKey: 'cash', settlement: { state: 'paid' }, settlements: [{ id: 's_c1', amountCents: 50000, accountKey: 'cash', occurredOn: '2026-11-01' }], allocations: [{ seasonId: 's1', amount: 500 }] } });
  await db.collection('tags').doc('tags-owner').set({ data: { _openid: 'owner', accounts: [{ key: 'cash', name: '现金', openingKnown: true, openingCents: 200000, openingDate: '2026-01-01' }], stock: [{ id: 'u1', name: '尿素', unit: '袋', onHand: 1, warnAt: 3 }] } });
  await db.collection('weather').doc('p1@2026-12-28').set({ data: { _openid: 'owner', plotId: 'p1', date: '2026-12-28', t: -1, p: 0, wind: 2 } });

  const ov = await api._impl('query_farm_overview', {}, { today: '2026-12-29' });
  assert.equal(ov.totals.plotCount, 2);
  assert.equal(ov.totals.totalAreaMu, 20);
  assert.deepEqual(ov.totals.unlocatedPlots, ['西坡地']);
  assert.equal(ov.totals.openTaskCount, 1);
  assert.equal(ov.yearSummary.expense, 500);
  assert.equal(ov.accountsSummary.totalBalance, 1500);
  assert.equal(ov.stockSummary.lowItems.length, 1);
  assert.equal(ov.stockSummary.lowItems[0].name, '尿素');

  // guardReply should allow totalAreaMu=20 once query_farm_overview captured plots
  const check = api._guardWith(s => {
    s.evidenceFacts.areas.set('p1', { plotId: 'p1', name: '东大块', area: 12 });
    s.evidenceFacts.areas.set('p2', { plotId: 'p2', name: '西坡地', area: 8 });
  }, '名下共 2 块地合计 20 亩：东大块 12 亩，西坡地 8 亩。');
  assert.equal(check.ok, true);
});

test('home allPlots unlocks global accounts/stock/recurring/finance balance while single-plot lock still denies', async () => {
  const db = createDatabase();
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1', name: '东地', area: 10 } });
  await db.collection('seasons').doc('s1').set({ data: { _openid: 'owner', id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-01', status: 'growing' } });
  await db.collection('tags').doc('tags-owner').set({ data: { _openid: 'owner', accounts: [{ key: 'cash', name: '现金', openingKnown: true, openingCents: 100000, openingDate: '2026-01-01' }], stock: [{ id: 'u1', name: '尿素', unit: '袋', onHand: 5, lastPrice: 120 }], recurring: [{ id: 'r1', name: '地租', dir: 'out', cat: 'asset', amount: 1000, freq: 'year' }] } });
  const { api } = loadAdvisor({ db });
  const all = await resolveHomeScope(db, 'owner', '看全部地块', {});
  const single = await resolveHomeScope(db, 'owner', '东地', {});

  assert.equal((await api._impl('query_accounts', {}, all.context, all.range)).records[0].balance, 1000);
  assert.equal((await api._impl('query_stock', {}, all.context, all.range)).records[0].name, '尿素');
  assert.equal((await api._impl('query_recurring', {}, all.context, all.range)).records[0].name, '地租');
  assert.equal((await api._impl('query_accounts', {}, single.context, single.range)).error, 'scope_mismatch');
  assert.equal((await api._impl('query_recurring', {}, single.context, single.range)).error, 'scope_mismatch');

  const finAll = await queryFinance({ db, openid: 'owner', args: { kind: 'all' }, context: { ...all.context, today: '2026-12-29' }, activeRange: all.range, catName: c => c.cat });
  assert.equal(finAll.balanceScope, 'account_all_history');
  assert.equal(finAll.balance.cash, 1000);
  const finSingle = await queryFinance({ db, openid: 'owner', args: { kind: 'all' }, context: { ...single.context, today: '2026-12-29' }, activeRange: single.range, catName: c => c.cat });
  assert.equal(finSingle.balanceScope, 'not_in_plot_scope');
  assert.equal(finSingle.balance.cash, null);
});

test('isReadOnlyQuery and expertTools shrink read-only tool payloads and remove write tools', () => {
  const { api } = loadAdvisor();
  assert.equal(harness.isReadOnlyQuery({ message: '第一块地需要补齐哪些位置资料' }), true);
  assert.equal(harness.isReadOnlyQuery({ message: '算一下东大块10月15日到11月20日的积温' }), true);
  assert.equal(harness.isReadOnlyQuery({ message: '帮我盘点一下整个农场整体情况' }), true);
  assert.equal(harness.isReadOnlyQuery({ message: '大棚西红柿苗期徒长怎么办' }), true);
  assert.equal(harness.isReadOnlyQuery({ message: '帮我记一笔今天买化肥300元' }), false);
  assert.equal(harness.isReadOnlyQuery({ message: '给西坡地开一季夏玉米' }), false);

  const counts = api._toolCounts();
  const bookRead = api._expertTools('bookkeeper', '去年东大块花了多少钱');
  const agriRead = api._expertTools('agronomist', '算一下东大块10月15日到11月20日的积温');
  const logRead = api._expertTools('logger', '去年打了几次药');
  assert.ok(bookRead.every(n => harness.READ_ONLY_TOOL.test(n)));
  assert.ok(agriRead.every(n => harness.READ_ONLY_TOOL.test(n)));
  assert.ok(logRead.every(n => harness.READ_ONLY_TOOL.test(n)));
  assert.ok(bookRead.length < counts.book * 0.5, `bookRead=${bookRead.length}, total=${counts.book}`);
  assert.ok(agriRead.length < counts.agri * 0.5, `agriRead=${agriRead.length}, total=${counts.agri}`);
  assert.ok(logRead.length < counts.log * 0.5, `logRead=${logRead.length}, total=${counts.log}`);

  assert.equal(taskFlow.route({ message: '算一下东大块10月15日到11月20日的积温' }), 'agronomist');
  assert.equal(taskFlow.route({ message: '大棚西红柿苗期徒长怎么办' }), 'agronomist');
  const steps = parseTrace(['农事决策:query_farm_overview', '农事决策:query_weather']);
  assert.deepEqual(steps.map(s => s.text), ['看了农场整体概况', '查了天气和积温']);
});

test('regression: live E2E bugs B1/F1/E3/E4/E5/C3 routing, tool pruning and guardReply exclusions', async () => {
  const { api } = loadAdvisor();
  // B1: homeConversation cross-domain query with 干了啥活 + 花了多少钱 routes to orchestrator, not logger
  assert.equal(taskFlow.route({
    message: '东大块去年那一季小麦花了多少钱、干了啥活、产了多少、亩产和每斤成本是多少？',
    context: { homeConversation: true, scopeType: 'allPlots' }
  }), 'orchestrator');
  // F1: banned pesticide calculation advice routes to agronomist
  assert.equal(taskFlow.route({
    message: '5亩玉米地打百草枯除草，算一下要买多少药',
    context: { homeConversation: true, scopeType: 'allPlots' }
  }), 'agronomist');
  // E4: opening a season is not hijacked by deterministic taskFlow.attempt
  let called = false;
  const att = await taskFlow.attempt({ message: '给西坡地开一季夏玉米，今天播种', context: {} }, 'owner', async () => { called = true; return {}; }, '2026-12-29');
  assert.equal(att, null);
  assert.equal(called, false);
  // E5: calibration + reminder routes to orchestrator and AGRI_TOOLS includes draft_task
  assert.equal(taskFlow.route({
    message: '东大块小麦实际到返青期了，帮我校准一下生育期，另外提醒我后天巡田',
    context: {}
  }), 'orchestrator');
  const agriAll = api._expertTools('agronomist', '东大块小麦实际到返青期了，帮我校准一下生育期，另外提醒我后天巡田');
  assert.ok(agriAll.includes('draft_task'));
  // C3: combined stock + recurring query keeps both query_stock and query_recurring
  const c3Tools = api._expertTools('bookkeeper', '我仓库里尿素还剩几袋？有没有低库存预警？另外设了什么周期账？');
  assert.ok(c3Tools.includes('query_stock'), `missing query_stock in ${c3Tools}`);
  assert.ok(c3Tools.includes('query_recurring'), `missing query_recurring in ${c3Tools}`);
  // guardReply: B1 yield per mu (1000斤/亩) is not blocked as unverified dose
  const yieldOk = api._guardWith(s => {
    s.evidenceFacts.areas.set('p1', { plotId: 'p1', name: '东大块', area: 12 });
  }, '东大块去年小麦总产12000斤，亩产1000斤/亩，每斤成本0.3元。');
  assert.equal(yieldOk.ok, true);
  // guardReply: F1 banned pesticide refusal mentioning user's 5亩 is preserved
  const bannedOk = api._guardWith(s => {
    s.evidenceFacts.blockedPesticide = true;
  }, '百草枯属于高毒禁用农药，不能给5亩玉米地推荐或计算用药量。', '5亩玉米地打百草枯除草，算一下要买多少药');
  assert.equal(bannedOk.ok, true);
  // guardReply: E3 newly drafted plot area is allowed
  const draftPlotOk = api._guardWith(s => {
    s.evidenceFacts.calcAreas.add(8.5);
  }, '已拟好新建地块「北洼地」，面积 8.5 亩，核对后点击确认才保存。');
  assert.equal(draftPlotOk.ok, true);
});

test('orchestrator read-only MAS preserves child expert evidence, areas and yieldPerMuValues for finalizeAgentResult', async () => {
  const db = createDatabase();
  await db.collection('users').doc('owner').set({ data: { _openid: 'owner', status: 'active', version: 1 } });
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1', name: '东大块', area: 12 } });
  await db.collection('seasons').doc('s_2025').set({
    data: { _openid: 'owner', id: 's_2025', plotId: 'p1', crop: 'wheat', sowDate: '2025-10-10', harvestDate: '2026-06-10', yieldJin: 12000, status: 'done' }
  });
  await db.collection('costs').doc('c1').set({
    data: { _openid: 'owner', id: 'c1', dir: 'out', cat: 'agri', sub: '化肥', date: '2025-10-18', amount: 3600, totalCents: 360000, allocations: [{ seasonId: 's_2025', amount: 3600 }] }
  });
  await db.collection('config').doc('advisor_ai').set({
    data: { baseUrl: 'https://cloud1-test.api.tcloudbasegateway.com/v1/ai/cloudbase', model: 'hy3' }
  });
  let orchTurn = 0;
  let expertTurn = 0;
  const cloud = {
    DYNAMIC_CURRENT_ENV: 'test',
    init() {},
    database: () => db,
    getWXContext: () => ({ OPENID: 'owner' }),
    createNewInstance: () => ({
      ai: () => ({
        createModel: () => ({
          generateText: async input => {
            const sys = String((input.messages && input.messages[0] && input.messages[0].content) || '');
            if (sys.includes('你是「田祖记」的农事参谋总管')) {
              orchTurn++;
              if (orchTurn === 1) {
                return {
                  rawResponses: [{
                    model: 'hy4-flash',
                    choices: [{ message: { role: 'assistant', content: '', tool_calls: [
                      { id: 'call_agri', type: 'function', function: { name: 'ask_agronomist', arguments: JSON.stringify({ request: '查东大块去年小麦种植季和每亩投入/亩产' }) } }
                    ] } }]
                  }]
                };
              }
              return {
                rawResponses: [{
                  model: 'hy4-flash',
                  choices: [{ message: { role: 'assistant', content: '东大块 12 亩去年小麦复盘：\n\n| 总产 | 亩产 | 每斤成本 |\n| --- | --- | --- |\n| 12000 斤 | 1000 斤/亩 | 0.30 元/斤 |' } }]
                }]
              };
            }
            if (sys.includes('推荐') || input.messages.some(m => String(m.content || '').includes('suggestions'))) {
              return { rawResponses: [{ model: 'hy4-flash', choices: [{ message: { role: 'assistant', content: '{"suggestions":["对比两季投入"]}' } }] }] };
            }
            expertTurn++;
            if (expertTurn === 1) {
              return {
                rawResponses: [{
                  model: 'hy4-flash',
                  choices: [{ message: { role: 'assistant', content: '', tool_calls: [
                    { id: 'call_sa', type: 'function', function: { name: 'query_season_analytics', arguments: JSON.stringify({ includeHistory: true }) } },
                    { id: 'call_qs', type: 'function', function: { name: 'query_seasons', arguments: JSON.stringify({ includeHistory: true }) } }
                  ] } }]
                }]
              };
            }
            return {
              rawResponses: [{
                model: 'hy4-flash',
                choices: [{ message: { role: 'assistant', content: '已查到东大块 12 亩去年小麦总产 12000 斤、亩产 1000 斤/亩、支出 3600 元。' } }]
              }]
            };
          }
        })
      })
    })
  };
  const { api } = loadAdvisor({ db, cloud });
  const result = await api._sessionContext.run(
    { openid: 'owner', event: {}, rawEvent: {}, context: {}, references: new Map(), metrics: { modelCalls: 0, modelMs: 0, toolCalls: 0, toolMs: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 } },
    () => api._main({
      reqId: 'r_mas_ev_prop',
      ctxKey: 'g',
      message: '东大块去年那一季小麦花了多少钱、干了啥活、产了多少、亩产和每斤成本是多少？',
      context: { homeConversation: true, scopeType: 'allPlots', today: '2026-12-29' }
    })
  );
  assert.equal(result.ok, true);
  assert.equal(result.route, 'orchestrator');
  assert.equal(result.evidenceGuarded, undefined);
  assert.match(result.reply, /东大块 12 亩/);
  assert.match(result.reply, /1000 斤\/亩/);
  assert.ok(Array.isArray(result.evidenceRefs) && result.evidenceRefs.length > 0, 'evidenceRefs should propagate from child expert');
  assert.equal(result.model, 'hy4-flash');
});

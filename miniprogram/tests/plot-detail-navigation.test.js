const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture(boundary = null) {
  const routes = [];
  const plot = { id: 'east', name: '东地', area: 12, address: '村东', lat: 37, lng: 116 };
  const season = { id: 'current', plotId: plot.id, status: 'growing', crop: 'wheat', sowDate: '2026-10-01' };
  const past = { id: 'past', plotId: plot.id, status: 'done', crop: 'corn', sowDate: '2026-06-01', harvestDate: '2026-09-30' };
  const other = { id: 'other', plotId: 'west', status: 'growing' };
  const costs = [{ id: 'cost-1', cat: 'agri', sub: '化肥', note: '小麦底肥', date: '2026-10-02', dir: 'out', amount: 120 }];
  const logs = [{ id: 'log-1', seasonId: season.id, date: '2026-10-02', ops: ['施肥'], text: '施底肥' }];
  const store = {
    plots: { get: id => id === plot.id ? plot : undefined },
    seasons: { current: () => season.status === 'growing' ? season : null, get: id => [season, past, other].find(item => item.id === id), byPlot: () => [season, past] },
    costs: { bySeason: () => costs, amountFor: cost => cost.amount },
    logs: { bySeason: () => logs, materialsOf: () => [{ name: '复合肥', rate: 40, unit: '斤/亩' }], get: id => logs.find(log => log.id === id) },
    isIncome: cost => cost.dir === 'in', dirOf: cost => cost.dir,
    outbox: () => [], business: { pending: () => [] }
  };
  let page;
  const auth = { isAuthenticated: () => true, requireSession: () => ({ openid: 'owner', generation: 1 }), check() {} };
  const brief = item => ({ id: item.id, cropFull: item.crop === 'wheat' ? '小麦' : '玉米', yearLabel: '2026', dayN: 45, costText: '120', logCount: logs.length, gdd: 320, rain: 12.5, sowDate: item.sowDate, perMuText: '10' });
  const range = {
    rows: () => costs,
    summary: (_range, records) => ({ expense: records.filter(row => row.dir !== 'in').reduce((sum, row) => sum + row.amount, 0), income: records.filter(row => row.dir === 'in').reduce((sum, row) => sum + row.amount, 0), count: records.length }),
    amountFor: cost => cost.amount
  };
  const modules = {
    'store.js': store, 'auth.js': auth,
    'stats.js': { seasonBrief: brief, costSummary: () => ({ cats: [{ key: 'agri', name: '农资投入', color: '#2E5B34', total: 120, totalText: '120', pct: 100 }] }), weatherSeries: () => ({ rows: [] }) },
    'ledger-range.js': range,
    'const.js': { catOf: () => ({ name: '农资投入' }) },
    'util.js': { ...require('../utils/util'), toast: title => routes.push(title) },
    'advisor-entry.js': { open: value => routes.push(value) },
    'weather-scene.js': require('../utils/weather-scene'),
    'weather-position.js': require('../utils/weather-position'),
    'growth.js': { current: () => ({ stage: { name: '出苗期' }, next: { name: '三叶期' }, idx: 1, list: [{ key: 'sow' }, { key: 'emerge' }, { key: 'leaf3' }] }) },
    'advisor.js': { forecastOf: () => [] },
    'plot-boundary.js': { read: async () => ({ ok: true, version: boundary ? 1 : 0, boundary }) }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../pages/plot-detail/plot-detail.js'), 'utf8'), {
    require: name => modules[name.split('/').at(-1)], Page: value => { page = value; },
    wx: { setNavigationBarTitle() {}, navigateTo: ({ url }) => routes.push(url), pageScrollTo() {}, navigateBack() {}, switchTab() {} }
  });
  page.setData = function (patch, callback) { Object.assign(this.data, patch); if (callback) callback(); };
  const event = dataset => ({ currentTarget: { dataset } });
  return { page, event, routes, season, plot, store, auth, costs };
}

test('five entries stay in plot scope, plot editing keeps its id and recording opens the farm form', () => {
  const { page, event, routes } = fixture();
  page.onLoad({ plotId: 'east' });
  page.render();
  for (const view of ['farm', 'weather', 'advisor', 'history', 'ledger']) page.link(event({ view }));
  assert.equal(routes.length, 1);
  assert.equal(routes[0].plotId, 'east');
  assert.equal(routes[0].seasonId, 'current');
  assert.equal(routes[0].sourcePage, 'plot-detail');
  assert.equal(page.data.segment, 'ledger');
  page.editPlot();
  assert.equal(routes[1], '/pages/plot-edit/plot-edit?id=east');
  page.record();
  assert.equal(routes[2], '/pages/log-edit/log-edit?seasonId=current');
  page.openPast(event({ id: 'other' }));
  assert.equal(routes.at(-1), '种植季已变化，请返回核对');
  page.recordAt({ detail: { value: '2026-02-31' } });
  assert.equal(routes.at(-1), '未找到有效种植季或日期');
  page.recordAt({ detail: { value: '2026-11-17' } });
  assert.match(routes.at(-1), /log-edit\?seasonId=current&date=2026-11-17$/);
});

test('saved boundary replaces the location marker and fits the plot outline without changing weather coordinates', async () => {
  const { page, plot } = fixture({ ring: [[116, 37], [116.002, 37], [116.002, 37.002], [116, 37.002], [116, 37]] });
  page.onLoad({ plotId: 'east' });
  page.render();
  await page.loadBoundary();
  assert.equal(page.data.hasBoundary, true);
  assert.equal(page.data.mapAvailable, true);
  assert.equal(page.data.polygons[0].points.length, 4);
  assert.equal(page.data.fitBoundary, true);
  assert.equal(page.data.markers.length, 0);
  assert.ok(Math.abs(page.data.latitude - 37.001) < 1e-9);
  assert.equal(page.data.weatherLatitude, plot.lat);
  assert.equal(page.data.weatherLongitude, plot.lng);
  page.zoom({ currentTarget: { dataset: { delta: 1 } } });
  assert.equal(page.data.fitBoundary, false);
  page.centerMap();
  assert.equal(page.data.fitBoundary, true);
});

test('a plot without a saved boundary keeps its own location marker and map after the boundary read returns', async () => {
  const { page, plot } = fixture();
  page.onLoad({ plotId: 'east' });
  page.render();
  assert.equal(page.data.mapAvailable, true);
  assert.equal(page.data.markers.length, 1);
  await page.loadBoundary();
  assert.equal(page.data.hasBoundary, false);
  assert.equal(page.data.mapAvailable, true);
  assert.equal(page.data.polygons.length, 0);
  assert.equal(page.data.fitBoundary, false);
  assert.equal(page.data.boundaryError, false);
  assert.equal(page.data.markers.length, 1);
  assert.equal(page.data.markers[0].latitude, plot.lat);
  assert.equal(page.data.markers[0].longitude, plot.lng);
  assert.equal(page.data.markers[0].title, plot.name);
  assert.equal(page.data.markers[0].iconPath, '/assets/icons/plot-vertex.png');
  assert.equal(page.data.latitude, plot.lat);
  assert.equal(page.data.longitude, plot.lng);
  page.centerMap();
  assert.equal(page.data.fitBoundary, false);
});

test('a plot without a saved boundary or its own location still shows no map after the boundary read returns', async () => {
  const { page, plot } = fixture();
  plot.lat = '';
  plot.lng = '';
  page.onLoad({ plotId: 'east' });
  page.render();
  assert.equal(page.data.mapAvailable, false);
  await page.loadBoundary();
  assert.equal(page.data.hasBoundary, false);
  assert.equal(page.data.mapAvailable, false);
  assert.equal(page.data.markers.length, 0);
  assert.equal(page.data.polygons.length, 0);
});

test('legacy view deep links select the matching in-page segment', () => {
  for (const [view, segment] of Object.entries({ detail: 'overview', activity: 'farm', weather: 'weather', history: 'history', ledger: 'ledger' })) {
    const { page } = fixture();
    page.onLoad({ plotId: 'east', view });
    assert.equal(page.data.segment, segment);
  }
});

test('fallow stays in plot scope and a stale child route does not switch seasons', () => {
  const { page, event, routes, season } = fixture();
  season.status = 'done';
  page.onLoad({ plotId: 'east' });
  page.link(event({ view: 'ledger' }));
  assert.equal(page.data.segment, 'ledger');
  assert.equal(page.data.ledger, null);
  page.newSeason();
  assert.equal(routes[0], '/pages/season-new/season-new?plotId=east');
  page.onLoad({ plotId: 'east', view: 'activity', seasonId: 'current' });
  assert.equal(page.render(), false);
  assert.match(page.data.unavailable, /种植季已变化/);
  assert.equal(routes.length, 1);
});

test('season ledger uses real rows and opens scoped cost routes', () => {
  const { page, event, routes, costs } = fixture();
  costs.push({ id: 'sale-1', cat: 'grain', sub: '卖粮', note: '出售小麦', date: '2026-11-01', dir: 'in', amount: 500 });
  page.onLoad({ plotId: 'east', view: 'ledger' });
  page.render();
  assert.equal(page.data.ledger.summary.expense, 120);
  assert.equal(page.data.ledger.summary.income, 500);
  assert.equal(page.data.ledger.summary.count, 2);
  assert.equal(page.data.ledger.perMuText, '10');
  page.addCost();
  assert.match(routes[0], /cost-edit\?seasonId=current&allocationMode=season$/);
  page.openCost(event({ id: 'cost-1' }));
  assert.match(routes[1], /cost-detail\?id=cost-1&range=/);
  assert.equal(JSON.parse(decodeURIComponent(routes[1].split('&range=')[1])).filter.seasonId, 'current');
});

test('pending or removed position cancels old forecast and never queries unsynced coordinates', async () => {
  const { page, plot, store, auth } = fixture();
  page.onLoad({ plotId: 'east', view: 'weather' });
  const calls = [];
  let complete;
  auth.call = request => { calls.push(request); return new Promise(resolve => { complete = resolve; }); };
  const first = page.onShow();
  assert.equal(calls[0].data.plotId, 'east');
  assert.equal(calls[0].data.lat, undefined);
  plot.lat = 38;
  store.business.pending = () => [{ changes: [{ collection: 'plots', id: 'east', previous: { lat: 37, lng: 116 }, next: plot }] }];
  await page.retryForecast();
  assert.match(page.data.wxError, /位置正在更新/);
  complete({ result: { ok: true, days: [{ date: '2026-11-21' }], hourly: [{ time: '2026-11-21T15:00' }] } });
  await first;
  assert.equal(page.data.hourly.length, 0);
  assert.equal(calls.length, 1);
  plot.lat = '';
  await page.retryForecast();
  assert.match(page.data.wxError, /未定位/);
  assert.equal(calls.length, 1);
});

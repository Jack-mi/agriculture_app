const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture(boundary = null) {
  const routes = [], fittedPoints = [];
  const plot = { id: 'east', name: '东地', area: 12, address: '村东', lat: 37, lng: 116, coordinateSystem: 'gcj02' };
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
    'map-position.js': require('../utils/map-position'),
    'growth.js': { current: () => ({ stage: { name: '出苗期' }, next: { name: '三叶期' }, idx: 1, list: [{ key: 'sow' }, { key: 'emerge' }, { key: 'leaf3' }] }) },
    'advisor.js': { forecastOf: () => [] },
    'plot-boundary.js': { read: async () => ({ ok: true, version: boundary ? 1 : 0, boundary }) }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../pages/plot-detail/plot-detail.js'), 'utf8'), {
    require: name => modules[name.split('/').at(-1)], Page: value => { page = value; },
    wx: { setNavigationBarTitle() {}, navigateTo: ({ url }) => routes.push(url), pageScrollTo() {}, navigateBack() {}, switchTab() {},
      createMapContext: () => ({ getScale: args => args.success({ scale: 15 }), includePoints: ({ points }) => fittedPoints.push(points) }) }
  });
  page.setData = function (patch, callback) { Object.assign(this.data, patch); if (callback) callback(); };
  const event = dataset => ({ currentTarget: { dataset } });
  return { page, event, routes, season, plot, store, auth, costs, fittedPoints, setBoundary: value => { boundary = value; } };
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
  assert.equal(routes[1], '/subpackages/plot/boundary?id=east');
  page.record();
  assert.equal(routes[2], '/pages/log-edit/log-edit?seasonId=current');
  page.openPast(event({ id: 'other' }));
  assert.equal(routes.at(-1), '种植季已变化，请返回核对');
  page.recordAt({ detail: { value: '2026-02-31' } });
  assert.equal(routes.at(-1), '未找到有效种植季或日期');
  page.recordAt({ detail: { value: '2026-11-17' } });
  assert.match(routes.at(-1), /log-edit\?seasonId=current&date=2026-11-17$/);
});

test('saved boundary replaces the location marker and shows the field outline at field scale', async () => {
  const { page, plot } = fixture({ crs: 'gcj02', ring: [[116, 37], [116.002, 37], [116.002, 37.002], [116, 37.002], [116, 37]] });
  page.onLoad({ plotId: 'east' });
  page.render();
  await page.loadBoundary();
  assert.equal(page.data.hasBoundary, true);
  assert.equal(page.data.mapAvailable, true);
  assert.equal(page.data.polygons[0].points.length, 4);
  assert.equal(page.data.fitBoundary, false);
  assert.equal(page.data.scale, 17);
  assert.equal(page.data.markers.length, 0);
  assert.ok(Math.abs(page.data.latitude - 37.001) < 1e-9);
  assert.equal(page.data.weatherLatitude, plot.lat);
  assert.equal(page.data.weatherLongitude, plot.lng);
  page.zoom({ currentTarget: { dataset: { delta: 1 } } });
  assert.equal(page.data.fitBoundary, false);
  assert.equal(page.data.scale, 16);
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
  const { page, plot, routes } = fixture();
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
  page.centerMap();
  assert.equal(routes.at(-1), '/subpackages/plot/edit?id=east&focus=location');
});

test('WGS84 point and boundary align on GCJ02 map while weather keeps the frozen raw representative point', async () => {
  const ring = [[116.39747, 39.908823], [116.39947, 39.908823], [116.39947, 39.910823], [116.39747, 39.910823], [116.39747, 39.908823]].map(Object.freeze);
  const boundary = Object.freeze({ crs: 'wgs84', source: 'geojson_import', ring: Object.freeze(ring) });
  const { page, plot } = fixture(boundary);
  Object.assign(plot, { lat: 39.908823, lng: 116.39747, coordinateSystem: 'wgs84' });
  Object.freeze(plot);
  const before = JSON.stringify({ plot, boundary });
  page.onLoad({ plotId: 'east' });
  page.render();
  assert.ok(Math.abs(page.data.markers[0].latitude - 39.91022649807321) < 1e-9);
  assert.ok(Math.abs(page.data.markers[0].longitude - 116.4037135824225) < 1e-9);
  await page.loadBoundary();
  assert.equal(page.data.hasBoundary, true);
  assert.equal(page.data.boundaryPoints.length, 4);
  assert.ok(Math.abs(page.data.boundaryPoints[0].latitude - 39.91022649807321) < 1e-9);
  assert.ok(Math.abs(page.data.boundaryPoints[0].longitude - 116.4037135824225) < 1e-9);
  assert.equal(page.data.fitBoundary, false);
  assert.equal(page.data.weatherLatitude, plot.lat);
  assert.equal(page.data.weatherLongitude, plot.lng);
  assert.match(page.data.mapPurposeHint, /仅用于边界展示.*独立保存.*不会自动改写地块定位/);
  const boundaryCenter = page.data.latitude;
  page.render();
  assert.equal(page.data.latitude, boundaryCenter);
  assert.equal(page.data.weatherLatitude, plot.lat);
  assert.equal(JSON.stringify({ plot, boundary }), before);
});

test('removing a boundary restores the converted saved single-point viewport instead of the old boundary center', async () => {
  const { page, plot, setBoundary } = fixture({ crs: 'gcj02', ring: [[117, 38], [117.002, 38], [117.002, 38.002], [117, 38]] });
  plot.coordinateSystem = 'wgs84';
  page.onLoad({ plotId: 'east' });
  page.render();
  const point = { latitude: page.data.latitude, longitude: page.data.longitude };
  await page.loadBoundary();
  assert.notEqual(page.data.latitude, point.latitude);
  setBoundary(null);
  await page.loadBoundary();
  assert.equal(page.data.hasBoundary, false);
  assert.equal(page.data.latitude, point.latitude);
  assert.equal(page.data.longitude, point.longitude);
  assert.equal(page.data.markers[0].latitude, point.latitude);
  assert.equal(page.data.weatherLatitude, plot.lat);
  assert.equal(page.data.weatherLongitude, plot.lng);
  assert.equal(page.data.mapPurposeHint, '');
  page.centerMap();
  assert.equal(page.data.latitude, point.latitude);
});

test('unknown point or boundary CRS is not guessed, not drawn, and explicitly needs user reverification', async () => {
  const ring = [[116, 37], [116.002, 37], [116.002, 37.002], [116, 37]];
  const { page, plot, setBoundary, fittedPoints } = fixture({ crs: 'gcj02', ring });
  page.onLoad({ plotId: 'east' });
  page.render();
  await page.loadBoundary();
  assert.equal(page.data.hasBoundary, true);
  for (const crs of [undefined, 'unknown', 'bd09']) {
    setBoundary({ crs, source: 'manual', ring });
    await page.loadBoundary();
    assert.equal(page.data.hasBoundary, false);
    assert.equal(page.data.polygons.length, 0);
    assert.equal(page.data.markers[0].latitude, plot.lat);
    assert.match(page.data.boundaryNotice, /坐标基准未核验.*重新核验.*原记录未改动/);
  }
  assert.equal(fittedPoints.length, 0);
  plot.coordinateSystem = 'unknown';
  page.render();
  setBoundary(null);
  await page.loadBoundary();
  assert.equal(page.data.mapAvailable, false);
  assert.equal(page.data.markers.length, 0);
  assert.equal(page.data.locationUnverified, true);
  assert.match(page.data.locationHint, /重新选择位置.*原记录未改动/);
  assert.equal(plot.lat, 37);
  assert.equal(plot.lng, 116);
});

test('a known boundary without a representative point never invents a weather point or saves its center', async () => {
  const { page, plot, auth } = fixture({ crs: 'gcj02', ring: [[116, 37], [116.002, 37], [116.002, 37.002], [116, 37]] });
  plot.lat = null;
  plot.lng = null;
  const calls = [];
  auth.call = request => { calls.push(request); return Promise.resolve({ result: {} }); };
  page.onLoad({ plotId: 'east' });
  page.render();
  await page.loadBoundary();
  assert.equal(page.data.hasBoundary, true);
  assert.equal(page.data.mapAvailable, true);
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.weatherLatitude, null);
  assert.equal(page.data.weatherLongitude, null);
  assert.match(page.data.mapPurposeHint, /不能以边界中心获取天气.*不会自动改写/);
  await page.loadForecast();
  assert.equal(calls.length, 0);
  assert.equal(plot.lat, null);
  assert.equal(plot.lng, null);
});

test('missing device accuracy is not displayed as zero precision', () => {
  const { page, plot } = fixture();
  plot.locationSource = 'device_location';
  page.onLoad({ plotId: 'east' });
  for (const accuracy of [null, undefined, '', -1]) {
    plot.locationAccuracy = accuracy;
    page.render();
    assert.match(page.data.locationHint, /精度未记录/);
    assert.doesNotMatch(page.data.locationHint, /±0/);
  }
  plot.locationAccuracy = 8;
  page.render();
  assert.match(page.data.locationHint, /约±8米/);
  const wxml = fs.readFileSync(require.resolve('../pages/plot-detail/plot-detail.wxml'), 'utf8');
  assert.match(wxml, /地块坐标基准待核验/);
  assert.match(wxml, /\{\{mapPurposeHint\}\}/);
  assert.match(wxml, /\{\{boundaryNotice\}\}/);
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
  assert.match(routes[1], /cost-edit\?id=cost-1&range=/);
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

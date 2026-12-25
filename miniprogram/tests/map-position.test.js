const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { DEFAULT_VIEWPORT, mapPosition, mapPositionForPlot, mapPointsForBoundary, positionNeedsVerification, rawPosition } = require('../utils/map-position');
const { coordinateSystemForPlot } = require('../utils/weather-position');

function close(actual, expected) {
  assert.ok(Math.abs(actual.latitude - expected.latitude) < 1e-9, 'latitude matches standard forward conversion');
  assert.ok(Math.abs(actual.longitude - expected.longitude) < 1e-9, 'longitude matches standard forward conversion');
}

test('map WGS84 forward transform matches independent Beijing and Shanghai reference coordinates', () => {
  close(mapPosition(39.908823, 116.39747, 'wgs84'), { latitude: 39.91022649807321, longitude: 116.4037135824225 });
  close(mapPosition(31.2304, 121.4737, 'wgs84'), { latitude: 31.22845773757727, longitude: 121.47822305927693 });
  assert.deepEqual(mapPosition('37', '116', 'gcj02'), { latitude: 37, longitude: 116 });
  assert.deepEqual(mapPosition(48.8566, 2.3522, 'wgs84'), { latitude: 48.8566, longitude: 2.3522 });
});

test('WGS84 boundary editing converts the GCJ02 display point back without changing the raw coordinate contract', () => {
  const raw = rawPosition(39.91022649807321, 116.4037135824225, 'wgs84');
  close(mapPosition(raw[1], raw[0], 'wgs84'), { latitude: 39.91022649807321, longitude: 116.4037135824225 });
  assert.ok(Math.abs(raw[1] - 39.908823) < 1e-9);
  assert.ok(Math.abs(raw[0] - 116.39747) < 1e-9);
  assert.deepEqual(rawPosition(48.8566, 2.3522, 'wgs84'), [2.3522, 48.8566]);
});

test('plot display reuses weather source inference and never guesses an unknown coordinate system', () => {
  const selected = Object.freeze({ lat: 37, lng: 116, locationSource: 'user_selected' });
  assert.equal(coordinateSystemForPlot(selected), 'gcj02');
  assert.deepEqual(mapPositionForPlot(selected), { latitude: 37, longitude: 116 });
  for (const locationSource of [undefined, 'device_location', 'legacy', 'geojson_import']) {
    const unknown = Object.freeze({ lat: 37, lng: 116, locationSource });
    assert.equal(mapPositionForPlot(unknown), null);
    assert.equal(positionNeedsVerification(unknown), true);
  }
  const raw = Object.freeze({ lat: 39.908823, lng: 116.39747, coordinateSystem: 'wgs84', locationSource: 'user_selected' });
  close(mapPositionForPlot(raw), { latitude: 39.91022649807321, longitude: 116.4037135824225 });
  assert.equal(raw.lat, 39.908823);
  assert.equal(raw.lng, 116.39747);
  assert.equal(raw.coordinateSystem, 'wgs84');
  assert.equal(mapPosition(37, 116, 'unknown'), null);
  assert.equal(mapPosition(37, 116, 'bd09'), null);
  assert.equal(mapPosition(37, 116), null);
});

test('empty and invalid coordinates never become zero or the default browsing location', () => {
  for (const invalid of ['', ' ', null, undefined, NaN, Infinity, true, false, [], {}, 'bad', 91]) {
    assert.equal(mapPosition(invalid, 116, 'gcj02'), null);
  }
  assert.equal(mapPosition(37, 181, 'wgs84'), null);
  assert.equal(mapPositionForPlot({ lat: '', lng: '', coordinateSystem: 'gcj02' }), null);
  assert.equal(positionNeedsVerification({ lat: null, lng: null }), false);
  assert.deepEqual(mapPosition(0, 0, 'gcj02'), { latitude: 0, longitude: 0 });
});

test('boundary CRS governs all display vertices without mutating the stored ring or dropping bad points', () => {
  const ring = Object.freeze([[116.39747, 39.908823], [116.39847, 39.908823], [116.39847, 39.909823], [116.39747, 39.908823]].map(Object.freeze));
  const wgs = Object.freeze({ crs: 'wgs84', ring, source: 'geojson_import' });
  const before = JSON.stringify(wgs);
  const points = mapPointsForBoundary(wgs);
  assert.equal(points.length, 3);
  close(points[0], { latitude: 39.91022649807321, longitude: 116.4037135824225 });
  assert.equal(JSON.stringify(wgs), before);
  const gcj = mapPointsForBoundary({ crs: 'gcj02', ring });
  assert.deepEqual(gcj[0], { latitude: 39.908823, longitude: 116.39747 });
  gcj[0].latitude = 0;
  assert.equal(ring[0][1], 39.908823);
  assert.equal(mapPointsForBoundary({ ring, source: 'manual' }), null);
  assert.equal(mapPointsForBoundary({ crs: 'unknown', ring, source: 'geojson_import' }), null);
  assert.equal(mapPointsForBoundary({ crs: 'gcj02', ring: [...ring.slice(0, 3), [null, 37]] }), null);
});

async function editorFixture(plot, query = {}) {
  const session = { openid: 'owner' }, module = { exports: {} };
  const modules = {
    'auth.js': { requireSession: () => session, check() {}, subscribe: () => () => {} },
    'store.js': { plots: { get: () => plot } }, 'util.js': { recordQuery: value => value },
    'plot-boundary.js': { NEW: '@new', draft: () => null, read: async () => ({ version: 0, boundary: null }) },
    'plot-geometry.js': require('../subpackages/plot/lib/plot-geometry'), 'plot-import.js': require('../subpackages/plot/lib/plot-import'),
    'plot-geodesic.js': require('../subpackages/plot/lib/plot-geodesic'), 'plot-rtk-file.js': require('../subpackages/plot/lib/plot-rtk-file'),
    'plot-track.js': {}, 'plot-walk.js': null, 'map-position.js': require('../utils/map-position')
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../subpackages/plot/lib/plot-boundary-editor'), 'utf8'), {
    module, wx: {}, require: name => modules[name.split('/').at(-1)]
  });
  const editor = module.exports;
  const page = { ...editor, data: { ...structuredClone(editor.data), lat: plot ? plot.lat : '', lng: plot ? plot.lng : '' } };
  page.setData = (patch, callback) => { Object.assign(page.data, patch); if (callback) callback(); };
  page.onLoad(plot ? { id: plot.id, ...query } : query);
  await new Promise(resolve => setImmediate(resolve));
  return page;
}

test('boundary editor initial viewport converts known plots, keeps unknown/default browsing separate from saved points', async () => {
  const plot = Object.freeze({ id: 'field', lat: 39.908823, lng: 116.39747, coordinateSystem: 'wgs84' });
  const wgs = await editorFixture(plot);
  close(wgs.data, { latitude: 39.91022649807321, longitude: 116.4037135824225 });
  assert.equal(wgs.data.lat, plot.lat);
  assert.equal(wgs.data.lng, plot.lng);
  assert.equal(wgs._selectionReceiptId, undefined);
  wgs.renderBoundary([[117, 38], [117.002, 38], [117.002, 38.002]], -1, true);
  assert.equal(wgs.data.latitude, 38);
  wgs.renderBoundary([], -1, true);
  close(wgs.data, { latitude: 39.91022649807321, longitude: 116.4037135824225 });
  const gcj = await editorFixture({ ...plot, coordinateSystem: 'gcj02' });
  assert.equal(gcj.data.latitude, plot.lat);
  assert.equal(gcj.data.longitude, plot.lng);
  const legacySelected = await editorFixture({ id: 'field', lat: 37, lng: 116, locationSource: 'user_selected' });
  assert.equal(legacySelected.data.latitude, 37);
  const unknown = await editorFixture({ ...plot, coordinateSystem: 'unknown' });
  assert.equal(unknown.data.latitude, DEFAULT_VIEWPORT.latitude);
  assert.equal(unknown.data.longitude, DEFAULT_VIEWPORT.longitude);
  assert.match(unknown.data.notice, /坐标基准未核验.*重新选择位置/);
  assert.equal(unknown.data.lat, plot.lat);
  assert.equal(unknown.data.lng, plot.lng);
  const empty = await editorFixture(null);
  assert.equal(empty.data.latitude, DEFAULT_VIEWPORT.latitude);
  assert.equal(empty.data.longitude, DEFAULT_VIEWPORT.longitude);
  assert.equal(empty.data.lat, '');
  assert.equal(empty.data.lng, '');
  assert.equal(empty._selectionReceiptId, undefined);
  const unknownQuery = await editorFixture(null, { lat: '37', lng: '116' });
  assert.equal(unknownQuery.data.latitude, DEFAULT_VIEWPORT.latitude);
  assert.match(unknownQuery.data.notice, /坐标基准未核验/);
  const knownQuery = await editorFixture(null, { lat: '39.908823', lng: '116.39747', coordinateSystem: 'wgs84' });
  close(knownQuery.data, { latitude: 39.91022649807321, longitude: 116.4037135824225 });
  assert.equal(knownQuery.data.lat, '');
  assert.equal(knownQuery.data.lng, '');
});

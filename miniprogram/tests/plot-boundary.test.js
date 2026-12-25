const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const domain = require('../utils/business-domain');
const geometry = require('../subpackages/plot/lib/plot-geometry');
const importer = require('../subpackages/plot/lib/plot-import');
const { createDatabase, createAuthenticatedService } = require('./ai-records-db');

const field = [[117, 34], [117.001, 34], [117.001, 34.001], [117, 34.001]];
const geojson = JSON.stringify({ type: 'Feature', properties: { fieldVerified: true, areaM2: 1 }, geometry: {
  type: 'Polygon', coordinates: [[...field, field[0]]]
} });

test('GeoJSON importer accepts one closed WGS 84 exterior and rejects ambiguous or invalid geometry', () => {
  assert.deepEqual(importer.parse(geojson), { vertices: field });
  const preview = importer.outline(field);
  assert.equal(preview.length, 4);
  assert.ok(preview.every(edge => edge.width > 0 && edge.x >= 0 && edge.y >= 0));
  const parsed = JSON.parse(geojson);
  const ring = parsed.geometry.coordinates[0];
  for (const [value, error] of [
    [{ ...parsed, crs: { name: 'CGCS2000' } }, 'crs'],
    [{ type: 'FeatureCollection', features: [parsed] }, 'shape'],
    [{ type: 'Polygon', coordinates: [ring, ring] }, 'shape'],
    [{ type: 'Polygon', coordinates: [field] }, 'open'],
    [{ type: 'Polygon', coordinates: [ring.map(point => [...point, 9])] }, 'vertices'],
    [{ type: 'Polygon', coordinates: [[field[0], field[2], field[1], field[3], field[0]]] }, 'invalid']
  ]) assert.equal(importer.parse(JSON.stringify(value)).error, error);
  assert.equal(importer.parse(' '.repeat(importer.MAX_FILE_BYTES + 1)).error, 'size');
});

test('geometry matches across runtimes, including reversed orientation; rejects invalid rings', () => {
  const result = geometry.measure(field);
  assert.ok(result.areaM2 > 10200 && result.areaM2 < 10350);
  assert.ok(result.perimeterM > 400 && result.perimeterM < 410);
  assert.deepEqual(result.ring[0], result.ring.at(-1));
  assert.ok(Math.abs(geometry.measure([...field].reverse()).areaM2 - result.areaM2) < 0.001);
  assert.equal(geometry.measure([field[0], field[2], field[1], field[3]]).error, 'self_intersection');
  for (const invalid of [field.slice(0, 2), [...field, field[0]], [...field, [NaN, 0]], [...field, [0, 91]], [[0, 1], [0.001, 1], [0.002, 1]]]) {
    assert.ok(geometry.measure(invalid).error);
  }
  assert.equal(fs.readFileSync(require.resolve('../subpackages/plot/lib/plot-geometry'), 'utf8'),
    fs.readFileSync(require.resolve('../../cloudfunctions/userRecords/plot-geometry'), 'utf8'));
});

test('draw, refine, undo, retry with the same command, reopen and remove through the page', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1', lat: 34, lng: 117, coordinateSystem: 'gcj02', area: 20 } });
  const session = { openid: 'owner' }, local = new Map(), calls = [];
  let offline = false, missingSatellite = false, mapScale = 17;
  const auth = {
    requireSession: () => session, check: () => session, error: code => Object.assign(new Error(code), { code }),
    subscribe: () => () => {},
    async call({ data }) {
      calls.push(data);
      if (offline) throw auth.error('offline');
      return { result: await service.dispatch('owner', data) };
    }
  };
  function load(file, globals, requires) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, ...globals, require: requires });
    return module.exports;
  }
  const util = { recordQuery: value => value, uid: () => 'boundary_' + calls.length, toast() {} };
  const storage = {
    getStorageSync: key => local.get(key), setStorageSync: (key, value) => local.set(key, structuredClone(value)),
    removeStorageSync: key => local.delete(key)
  };
  const client = load(require.resolve('../utils/plot-boundary'), { wx: storage }, name => name === './auth.js' ? auth : util);
  const records = new Map([['p1', { id: 'p1', name: '东大块', area: 20, lat: 34, lng: 117, coordinateSystem: 'gcj02' }]]);
  const modules = {
    'auth.js': auth,
    'store.js': {
      plots: { get: id => records.get(id) },
      executeBusiness(type, payload) {
        const result = domain.execute({ plots: [...records.values()] }, { commandId: 'local-plot', commandType: type, payload });
        for (const plot of result.snapshot.plots) records.set(plot.id, plot);
        return { ok: true };
      }
    },
    'sync.js': { async flush() {
      for (const [id, plot] of records) await db.collection('plots').doc(id).set({ data: { ...plot, _openid: 'owner' } });
    } },
    'util.js': util, 'plot-boundary.js': client, 'plot-geometry.js': geometry, 'plot-walk.js': null, 'business-domain.js': domain,
    'plot-track.js': require('../subpackages/plot/lib/plot-track'), 'plot-import.js': importer, 'map-position.js': require('../utils/map-position'),
    'plot-geodesic.js': require('../subpackages/plot/lib/plot-geodesic'), 'plot-rtk-file.js': require('../subpackages/plot/lib/plot-rtk-file'),
    'plot-stroke.js': require('../subpackages/plot/lib/plot-stroke'), 'plot-recognition.js': require('../subpackages/plot/lib/plot-recognition'),
    'plot-rtk-ble.js': require('../subpackages/plot/lib/plot-rtk-ble'), 'plot-rtk.js': require('../subpackages/plot/lib/plot-rtk'),
    'plot-vector.js': require('../subpackages/plot/plot-vector')
  };
  const modal = [];
  let fileData = geojson;
  const wx = {
    canIUse: name => !missingSatellite || name !== 'map.enable-satellite',
    setNavigationBarTitle() {},
    createMapContext: () => ({
      getScale: args => args.success({ scale: mapScale }),
      getCenterLocation: args => { args.success({ latitude: 34.0001, longitude: 117 }); args.complete(); }
    }),
    chooseLocation: args => args.success({ latitude: 34.12, longitude: 117.34 }),
    showModal: value => modal.push(value),
    chooseMessageFile: args => args.success({ tempFiles: [{ path: 'fixture', size: fileData.length }] }),
    getFileSystemManager: () => ({ readFile: args => args.success({ data: fileData }) })
  };
  const resolve = name => modules[name.split('/').at(-1)];
  modules['plot-boundary-editor.js'] = load(require.resolve('../subpackages/plot/lib/plot-boundary-editor'), { wx }, resolve);
  let definition;
  load(require.resolve('../subpackages/plot/edit'), { wx, setTimeout: () => {}, Page: value => { definition = value; } }, resolve);
  const makePage = async (query = { id: 'p1' }) => {
    const page = { ...definition, data: structuredClone(definition.data), setData: (patch, callback) => { Object.assign(page.data, patch); if (callback) callback(); } };
    page.onLoad(query);
    page.onReady();
    await new Promise(resolve => setImmediate(resolve));
    return page;
  };
  const page = await makePage();
  assert.equal(page.data.name, '东大块');
  assert.equal(page.data.area, '20');
  assert.equal(page.data.scale, 18);
  assert.equal(page.data.walkAvailable, false);
  page.toggleLayer();
  assert.equal(page.data.satellite, false);
  page.toggleLayer();
  assert.equal(page.data.satellite, true);
  page.searchLocation();
  assert.equal(page.data.latitude, 34.12);
  assert.equal(page.data.longitude, 117.34);
  page.switchMode({ currentTarget: { dataset: { mode: 'walk' } } });
  page.mapTap({ detail: { longitude: 117, latitude: 34 } });
  assert.equal(page.data.count, 0);
  page.switchMode({ currentTarget: { dataset: { mode: 'import' } } });
  assert.equal(page.data.mode, 'import');
  page.switchMode({ currentTarget: { dataset: { mode: 'draw' } } });
  for (const [longitude, latitude] of field) {
    page.mapTap({ detail: { longitude, latitude } });
  }
  assert.equal(page.data.count, 4);
  assert.ok(Number(page.data.boundaryArea) > 15);
  assert.ok(Number(page.data.pathDistance) > 0);
  assert.ok(Number(page.data.pathDistance) < Number(page.data.perimeter));
  assert.equal(page.data.area, '20');
  assert.ok(page.data.markers.every(marker => marker.draggable));
  assert.equal(page.data.markers.length, 8, 'four corners plus four closed-edge midpoints');
  const midpoint = page.data.markers.find(marker => marker.kind === 'midpoint');
  assert.equal(midpoint.edgeIndex, 0);
  page.selectVertex({ detail: { markerId: midpoint.id } });
  assert.equal(page.data.count, 5);
  assert.equal(page.data.selected, 1);
  page.undo();
  assert.equal(page.data.count, 4);
  const draggedMidpoint = page.data.markers.find(marker => marker.kind === 'midpoint');
  page.moveVertex({ detail: { markerId: draggedMidpoint.id, longitude: 117.0006, latitude: 34.0002 } });
  assert.equal(page.data.count, 5);
  assert.ok(Math.abs(page._vertices[1][0] - 117.0006) < 1e-9);
  assert.ok(Math.abs(page._vertices[1][1] - 34.0002) < 1e-9);
  page.undo();
  assert.equal(page.data.count, 4);
  page.selectVertex({ detail: { markerId: 1 } });
  page.moveVertex({ detail: { markerId: 1, longitude: 117.0002, latitude: 34.0002 } });
  assert.notEqual(page._vertices[0][1], field[0][1]);
  assert.equal(page.data.count, 4);
  page.undo();
  assert.equal(page._vertices[0][1], field[0][1]);
  page.nextVertex();
  assert.equal(page.data.selected, 0);
  page.prevVertex();
  assert.equal(page.data.selected, 3);
  page.nextVertex();
  page.addBetween();
  assert.equal(page.data.count, 5);
  assert.equal(page.data.selected, 1);
  page.undo();
  assert.equal(page.data.count, 4);
  assert.equal(page.data.selected, -1);
  offline = true;
  await page.saveBoundary();
  assert.equal(page.data.pending, true);
  assert.equal(page.data.canEdit, false);
  const requestId = calls.at(-1).commandId;
  page.onUnload();
  offline = false;
  const resumed = await makePage();
  assert.equal(resumed.data.pending, true);
  await resumed.saveBoundary();
  assert.equal(calls.at(-1).commandId, requestId);
  assert.equal(resumed.data.hasBoundary, true);
  assert.equal(local.size, 0);
  resumed.onUnload();
  const reopened = await makePage();
  assert.equal(reopened.data.count, 4);
  reopened.selectVertex({ detail: { markerId: 1 } });
  reopened.deleteVertex();
  assert.equal(reopened.data.count, 3);
  assert.equal(reopened.data.dirty, true);
  reopened.discardDraft();
  assert.equal(reopened.data.discardSheet, true);
  reopened.closeDiscard();
  assert.equal(local.size, 1);
  reopened.discardDraft();
  reopened.confirmDiscard();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reopened.data.count, 4);
  assert.equal(reopened.data.dirty, false);
  assert.equal(local.size, 0);
  mapScale = 5;
  reopened.mapTap({ detail: { longitude: 117.002, latitude: 34.002 } });
  assert.equal(reopened.data.count, 5);
  assert.equal(reopened.data.scale, 18);
  assert.equal(reopened.data.latitude, 34.002);
  assert.equal(reopened.data.longitude, 117.002);
  reopened.renderBoundary([[117, 34]], -1, false);
  assert.equal(reopened.data.markers.length, 1);
  assert.equal(reopened.data.polygons.length, 0);
  reopened.removeBoundary();
  modal.pop().success({ confirm: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reopened.data.hasBoundary, false);
  assert.equal(reopened.data.latitude, 34, 'removing editor boundary restores the saved representative-point viewport');
  assert.equal(reopened.data.longitude, 117);
  assert.equal(db.dump('plots')[0].lat, 34);
  assert.equal(db.dump('plots')[0].lng, 117);
  assert.equal(db.dump('plots')[0].area, 20);
  assert.equal(Object.hasOwn(db.dump('plotBoundaries')[0], 'ring'), false);
  missingSatellite = true;
  const older = await makePage();
  assert.equal(older.data.available, false);
  older.mapTap({ detail: { longitude: 117, latitude: 34 } });
  assert.equal(older.data.count, 0);
  fileData = '{"type":"LineString","coordinates":[]}';
  older.importFile();
  assert.equal(older.data.importing, false);
  assert.equal(older.data.filePreview, false);
  fileData = geojson;
  older.importFile();
  const confirmImport = modal.pop();
  confirmImport.success({ confirm: true });
  confirmImport.complete();
  assert.equal(older.data.filePreview, true);
  assert.equal(older.data.outline.length, 4);
  assert.equal(older.data.polygons.length, 0);
  assert.equal(older.data.mode, 'import');
  assert.equal(db.dump('plotBoundaries')[0].ring, undefined);
  await older.saveBoundary();
  const saved = db.dump('plotBoundaries')[0];
  assert.equal(saved.crs, 'wgs84');
  assert.equal(saved.quality.fieldVerified, false);
  assert.equal(saved.areaM2, require('../subpackages/plot/lib/plot-geodesic').measureWgs84(field).areaM2);
  const importedAgain = await makePage();
  assert.equal(importedAgain.data.filePreview, true);
  assert.equal(importedAgain.data.polygons.length, 0);
  assert.equal(db.dump('plots')[0].area, 20);

  missingSatellite = false;
  const fresh = await makePage({});
  fresh.onName({ detail: { value: '河边地' } });
  fresh.onArea({ detail: { value: '13' } });
  fresh.toggleBoundary();
  for (const [longitude, latitude] of field.slice(0, 2)) fresh.mapTap({ detail: { longitude, latitude } });
  await fresh.save();
  assert.equal(records.size, 1, 'incomplete boundary cannot be dropped silently');
  assert.equal(fresh.data.area, '13');
  for (const [longitude, latitude] of field.slice(2)) fresh.mapTap({ detail: { longitude, latitude } });
  await fresh.save();
  assert.equal(fresh._finished, true);
  assert.equal(records.size, 2);
  assert.equal(records.get(fresh.data.id).area, 13);
  assert.equal(records.get(fresh.data.id).lat, undefined, 'a boundary browsing center is not a plot representative point');
  assert.equal(records.get(fresh.data.id).lng, undefined);
  assert.equal(db.dump('plotBoundaries').find(item => item.plotId === fresh.data.id).areaM2, geometry.measure(field).areaM2);
  assert.equal(local.size, 0);

  const withoutBoundary = await makePage({});
  withoutBoundary.onName({ detail: { value: '南坡地' } });
  withoutBoundary.onArea({ detail: { value: '6' } });
  await withoutBoundary.save();
  assert.equal(withoutBoundary._finished, true);
  assert.equal(records.size, 3);
  assert.equal(records.get(withoutBoundary.data.id).lat, undefined, 'default browsing coordinates cannot be saved as an empty plot location');
  assert.equal(records.get(withoutBoundary.data.id).lng, undefined);
  assert.equal(db.dump('plotBoundaries').length, 2);

  local.set('guyuji_plot_boundary_owner:@new', { vertices: field, version: 0, source: 'manual', hadBoundary: false });
  let boundaryDefinition, located = 0;
  load(require.resolve('../subpackages/plot/boundary'), {
    wx: { ...wx, getLocation: args => {
      located += 1;
      args.success({ latitude: 39.98, longitude: 116.47, accuracy: 12 });
    } },
    setTimeout: () => {}, clearTimeout: () => {},
    Page: value => { boundaryDefinition = value; }
  }, resolve);
  const drawing = { ...boundaryDefinition, data: structuredClone(boundaryDefinition.data),
    setData: (patch, callback) => { Object.assign(drawing.data, patch); if (callback) callback(); } };
  drawing.onLoad({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drawing._vertices.length, 0, 'a new drawing entry never restores the previous @new draft');
  assert.equal(drawing.data.count, 0);
  assert.equal(drawing.data.dirty, false);
  assert.equal(located, 1, 'a new drawing entry centers on the current position');
  assert.equal(drawing.data.latitude, 39.98);
  assert.equal(drawing.data.longitude, 116.47);
  assert.equal(local.has('guyuji_plot_boundary_owner:@new'), false);
});

test('walking filter does not bridge long gaps or accept a missing accuracy', () => {
  const track = require('../subpackages/plot/lib/plot-track');
  const location = ([longitude, latitude]) => ({ longitude, latitude, horizontalAccuracy: 4 });
  const start = track.sample(null, location(field[0]), 1000, false);
  assert.deepEqual(start.point, field[0]);
  assert.equal(track.sample(start, { ...location(field[1]), horizontalAccuracy: undefined }, 1400, false).reason, 'weak');
  assert.equal(track.sample(start, { longitude: field[1][0], latitude: field[1][1] }, 1400, false).reason, 'weak');
  const fallback = track.sample(start, { longitude: field[0][0] + 0.00002, latitude: field[0][1], accuracy: 4 }, 3000, false);
  assert.equal(fallback.reason, undefined);
  assert.equal(fallback.accuracy, 4);
  assert.equal(track.sample(start, location(field[1]), 2200, false).reason, 'jump');
  assert.equal(track.sample(start, location(field[1]), 22000, false).reason, 'gap');
  assert.equal(track.sample(start, location(field[0]), 22000, true).reason, 'anchor');
  const points = field.map(point => ({ point }));
  assert.equal(track.finish(points).error, 'not_closed');
  assert.deepEqual(track.finish([...points, points[0]]).vertices, field);
});

test('walk adapter detaches immediately when hidden before native start completes', () => {
  const adapters = [], stopped = [], points = [], active = new Set();
  const wx = {
    startLocationUpdate: options => adapters.push(options),
    onLocationChange: listener => active.add(listener),
    offLocationChange: listener => active.delete(listener),
    stopLocationUpdate: options => { stopped.push(true); options.complete(); }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../subpackages/plot/lib/plot-walk'), 'utf8'), { module, wx });
  const adapter = module.exports;
  const stop = adapter.start(value => points.push(value), () => assert.fail());
  const listener = [...active][0];
  stop();
  assert.equal(active.size, 0);
  listener({ latitude: 34 });
  assert.equal(points.length, 0);
  assert.equal(adapter.start(() => {}, () => {}), null);
  adapters[0].success();
  assert.equal(stopped.length, 1);
  const stopAgain = adapter.start(() => {}, () => {});
  adapters[1].success();
  stopAgain();
  assert.equal(stopped.length, 2);
});

test('boundary writes are owner-scoped, conditional, idempotent and leave the base plot intact', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const plot = { _openid: 'one', id: 'p1', name: '地', lat: 34, lng: 117, area: 20 };
  await db.collection('plots').doc('p1').set({ data: plot });
  const send = event => service.dispatch('one', { plotId: 'p1', ...event });
  const initial = await send({ action: 'getPlotBoundary' });
  assert.equal(initial.version, 0);
  assert.equal(initial.boundary, null);
  const save = { action: 'savePlotBoundary', expectedVersion: 0, commandId: 'm1', vertices: field, source: 'manual' };
  await assert.rejects(service.dispatch('two', { ...save, plotId: 'p1' }), { code: 'PLOT_UNAVAILABLE' });
  await assert.rejects(send({ ...save, source: 'rtk' }), { code: 'badargs' });
  const result = await send({ ...save, _openid: 'two', areaM2: 7 });
  assert.equal(result.boundary.areaM2, geometry.measure(field).areaM2);
  assert.equal(result.boundary.crs, 'gcj02');
  assert.equal(result.version, 1);
  assert.equal(Object.hasOwn(result.boundary, '_openid'), false);
  assert.deepEqual(db.dump('plots')[0], { ...plot, _id: 'p1' });
  await assert.rejects(send({ ...save, commandId: 'm2' }), { code: 'VERSION_CONFLICT' });
  assert.equal((await send(save)).duplicate, true);
  await assert.rejects(send({ ...save, vertices: field.slice(1) }), { code: 'id_conflict' });
  const removed = await send({ action: 'removePlotBoundary', commandId: 'm3', expectedVersion: 1 });
  assert.equal(removed.version, 2);
  assert.equal(removed.boundary, null);
  assert.equal(Object.hasOwn(db.dump('plotBoundaries')[0], 'ring'), false);
  const replay = await send(save);
  assert.equal(replay.appliedVersion, 1);
  assert.equal(replay.boundary, null);
  await assert.rejects(send({ ...save, commandId: 'm4', expectedVersion: 1 }), { code: 'VERSION_CONFLICT' });
  const stored = await send({ ...save, commandId: 'm5', expectedVersion: 2 });
  assert.equal(stored.version, 3);
  const { record } = await service.dispatch('one', { action: 'readBusiness', collection: 'plots', id: 'p1' });
  const snapshot = { plots: [record] };
  const impact = domain.plotRemovalImpact(snapshot, 'p1');
  const payload = { plotId: 'p1', impactReceiptId: 'impact', affectedRecordIds: impact.affectedRecordIds };
  await service.dispatch('one', { action: 'applyBusinessCommand', command: { contractVersion: 2, commandId: 'remove-plot',
    commandType: 'plot.remove', expectedVersions: impact.references, payload, payloadHash: domain.fingerprint(payload) } });
  assert.equal(db.dump('plots').length, 0);
  assert.equal(db.dump('plotBoundaries').length, 0);
  await assert.rejects(send({ ...save, commandId: 'm6', expectedVersion: 3 }), { code: 'PLOT_UNAVAILABLE' });
});

test('one boundary per plot, up to 50 plots for each of 50 isolated accounts', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  for (let account = 0; account < 50; account++) {
    const owner = 'farm_' + account;
    for (let index = 0; index < 50; index++) {
      const plotId = owner + '_' + index;
      await db.collection('plots').doc(plotId).set({ data: { _openid: owner } });
      await service.dispatch(owner, { action: 'savePlotBoundary', plotId, commandId: 'm' + index, expectedVersion: 0, source: 'manual', vertices: field });
      if (index === 49) assert.equal((await service.dispatch(owner, { action: 'getPlotBoundary', plotId })).boundary.plotId, plotId);
    }
  }
  assert.equal(db.dump('plotBoundaries').length, 2500);
  await assert.rejects(service.dispatch('farm_0', { action: 'getPlotBoundary', plotId: 'farm_49_49' }), { code: 'PLOT_UNAVAILABLE' });
});

test('smart and RTK saves preserve provenance without trusting field verification', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', id: 'p1' } });
  const smart = await service.dispatch('owner', { action: 'savePlotBoundary', plotId: 'p1', commandId: 'smart', expectedVersion: 0,
    source: 'smart_stroke', vertices: field, recognition: { candidateId: 'candidate', provider: 'provider', modelVersion: 'm1' } });
  assert.equal(smart.boundary.quality.classification, 'estimate');
  assert.equal(smart.boundary.recognition.provider, 'provider');
  assert.equal(smart.boundary.quality.fieldVerified, false);
  const saved = await service.dispatch('owner', { action: 'savePlotBoundary', plotId: 'p1', commandId: 'rtk', expectedVersion: 1,
    source: 'rtk_ble', vertices: field, quality: { classification: 'rtk_fixed', fieldVerified: true, sampleCount: 10, accuracyP95: 0.2 } });
  assert.equal(saved.boundary.crs, 'wgs84');
  assert.equal(saved.boundary.algorithmVersion, 'wgs84-geodesic-v1');
  assert.equal(saved.boundary.quality.classification, 'device_reported');
  assert.equal(saved.boundary.quality.fieldVerified, false);
  assert.equal(saved.boundary.quality.sampleCount, 10);
});

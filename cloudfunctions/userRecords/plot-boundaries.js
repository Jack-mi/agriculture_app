const auth = require('./auth');
const geometry = require('./plot-geometry');
const geodesic = require('./plot-geodesic');
const collection = 'plotBoundaries';
const idPattern = /^[\w@#.:/-]{1,160}$/;
const MAX_VERSION = Number.MAX_SAFE_INTEGER - 1;

function text(value, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max) auth.fail('badargs');
  return value;
}

function recognition(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) auth.fail('badargs');
  return {
    candidateId: text(value.candidateId, 160), provider: text(value.provider, 80),
    modelVersion: text(value.modelVersion, 80), imageryAt: text(value.imageryAt, 40),
    algorithmVersion: text(value.algorithmVersion, 80),
    warnings: value.warnings === undefined ? [] : Array.isArray(value.warnings) ? value.warnings.slice(0, 10).map(item => text(item, 120)) : auth.fail('badargs')
  };
}

function quality(value) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) auth.fail('badargs');
  const result = { classification: 'device_reported', fieldVerified: false };
  for (const field of ['sampleCount', 'rejectedCount', 'accuracyP50', 'accuracyP95']) {
    if (value[field] === undefined || value[field] === null) continue;
    if (!Number.isFinite(value[field]) || value[field] < 0) auth.fail('badargs');
    result[field] = value[field];
  }
  return result;
}

function boundaryId(owner, plotId) { return auth.digest(owner + '\0' + plotId); }

async function removeForPlot(txn, owner, plotId) {
  const id = boundaryId(owner, plotId);
  let record;
  try { record = await auth.read(txn, collection, id); }
  catch (error) {
    if (error.errCode === -501009 || error.code === 'COLLECTION_NOT_FOUND' ||
      /(?:collection|table).*not (?:exist|found)/i.test(error.errMsg || error.message || '')) return;
    throw error;
  }
  if (record) await txn.collection(collection).doc(id).remove();
}

function response(record) {
  if (!record) return { ok: true, version: 0, boundary: null };
  const { version, plotId, source, crs, ring, areaM2, perimeterM, algorithmVersion, updatedAt, quality } = record;
  return { ok: true, version, boundary: ring ? { version, plotId, source, crs, ring, areaM2, perimeterM, algorithmVersion, updatedAt,
    ...(quality ? { quality } : {}), ...(record.recognition ? { recognition: record.recognition } : {}) } : null };
}

function createBoundaries(db, runTransaction) {
  return async function dispatch(owner, event) {
    const { action, plotId, commandId, expectedVersion } = event;
    if (typeof plotId !== 'string' || !idPattern.test(plotId)) auth.fail('badargs');
    const id = boundaryId(owner, plotId);
    async function readOwned(database) {
      const plot = await auth.read(database, 'plots', plotId);
      if (!plot || plot.deletedAt || plot._openid !== owner) auth.fail('PLOT_UNAVAILABLE');
      return auth.read(database, collection, id);
    }
    if (action === 'getPlotBoundary') {
      const record = await readOwned(db);
      await auth.verify(db, owner, event);
      return response(record);
    }
    if (typeof commandId !== 'string' || !idPattern.test(commandId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > MAX_VERSION) auth.fail('badargs');
    const isSave = action === 'savePlotBoundary';
    const source = isSave ? event.source : null;
    if (isSave && !['manual', 'phone_walk', 'geojson_import', 'smart_stroke', 'auto_select', 'rtk_file', 'rtk_ble'].includes(source)) auth.fail('badargs');
    const crs = ['geojson_import', 'rtk_file', 'rtk_ble'].includes(source) ? 'wgs84' : 'gcj02';
    const metrics = isSave ? geodesic.measure(event.vertices, crs) : null;
    if (metrics && metrics.error) auth.fail('INVALID_BOUNDARY');
    const provenance = isSave ? recognition(event.recognition) : null;
    const deviceQuality = isSave ? quality(event.quality) : null;
    const hash = auth.digest(JSON.stringify([action, plotId, expectedVersion, source, metrics && metrics.ring, provenance, deviceQuality]));
    const receiptId = 'plot_boundary_' + auth.digest(owner + '\0' + commandId);
    return runTransaction(db, async txn => {
      await auth.touch(txn, owner, event);
      const current = await readOwned(txn);
      const receipt = await auth.read(txn, 'config', receiptId);
      if (receipt) {
        if (receipt.hash !== hash) auth.fail('id_conflict');
        return Object.assign(response(current), { duplicate: true, appliedVersion: receipt.version });
      }
      if ((current ? current.version : 0) !== expectedVersion) auth.fail('VERSION_CONFLICT');
      const version = expectedVersion + 1, updatedAt = Date.now();
      const next = Object.assign({ _openid: owner, plotId, version, updatedAt }, metrics ?
        { ...metrics, source, crs } : {});
      if (source === 'phone_walk') next.quality = { classification: 'estimate', fieldVerified: false };
      if (source === 'geojson_import') next.quality = { classification: 'imported_unverified', fieldVerified: false };
      if (['smart_stroke', 'auto_select'].includes(source)) next.quality = { classification: 'estimate', fieldVerified: false };
      if (['rtk_file', 'rtk_ble'].includes(source)) next.quality = { classification: 'device_reported', fieldVerified: false };
      if (provenance) next.recognition = provenance;
      if (deviceQuality) next.quality = deviceQuality;
      await txn.collection(collection).doc(id).set({ data: next });
      await txn.collection('config').doc(receiptId).set({ data: { _openid: owner, hash, version, at: updatedAt } });
      return response(next);
    });
  };
}

module.exports = { createBoundaries, removeForPlot };

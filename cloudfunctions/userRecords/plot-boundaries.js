const auth = require('./auth');
const geometry = require('./plot-geometry');
const collection = 'plotBoundaries';
const idPattern = /^[\w@#.:/-]{1,160}$/;
const MAX_VERSION = Number.MAX_SAFE_INTEGER - 1;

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
  return { ok: true, version, boundary: ring ? { version, plotId, source, crs, ring, areaM2, perimeterM, algorithmVersion, updatedAt, ...(quality ? { quality } : {}) } : null };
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
    if (isSave && !['manual', 'phone_walk', 'geojson_import'].includes(source)) auth.fail('badargs');
    const metrics = isSave ? geometry.measure(event.vertices) : null;
    if (metrics && metrics.error) auth.fail('INVALID_BOUNDARY');
    const hash = auth.digest(JSON.stringify([action, plotId, expectedVersion, source, metrics && metrics.ring]));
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
        { ...metrics, source, crs: source === 'geojson_import' ? 'wgs84' : 'gcj02' } : {});
      if (source === 'phone_walk') next.quality = { classification: 'estimate', fieldVerified: false };
      if (source === 'geojson_import') next.quality = { classification: 'imported_unverified', fieldVerified: false };
      await txn.collection(collection).doc(id).set({ data: next });
      await txn.collection('config').doc(receiptId).set({ data: { _openid: owner, hash, version, at: updatedAt } });
      return response(next);
    });
  };
}

module.exports = { createBoundaries, removeForPlot };

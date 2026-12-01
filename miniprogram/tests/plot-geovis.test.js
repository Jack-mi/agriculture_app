const test = require('node:test');
const assert = require('node:assert/strict');
const { createProvider } = require('../../cloudfunctions/plotRecognition/provider');
const geovis = require('../../cloudfunctions/plotRecognition/geovis');
const mapPosition = require('../utils/map-position');

const input = {
  requestId: 'request_1', zoom: 18, layerType: 'satellite', coordinateSystem: 'gcj02',
  viewportCorners: [[117, 34], [117.01, 34], [117.01, 34.01], [117, 34.01]],
  shapePoints: [[117.0004, 34.0004], [117.0006, 34.0006]]
};

function polygon(id, center) {
  return { type: 'Feature', id, properties: { imageryAt: '2026-11-30' }, geometry: { type: 'Polygon', coordinates: [[
    [center[0] - 0.001, center[1] - 0.001], [center[0] + 0.001, center[1] - 0.001],
    [center[0] + 0.001, center[1] + 0.001], [center[0] - 0.001, center[1] + 0.001],
    [center[0] - 0.001, center[1] - 0.001]
  ]] } };
}

test('Geovis provider uses bbox, downloads only trusted results and selects by stroke votes', async () => {
  const calls = [];
  const center = geovis.toWgs([117.0005, 34.0005]);
  const recognize = createProvider({ provider: 'geovisearth', token: 'test-token', request: async url => {
    calls.push(String(url));
    if (calls.length === 1) return { code: 200, data: { status: 'success', detail: { resultPath: 'https://api3.geovisearth.com/result.geojson' } } };
    return { type: 'FeatureCollection', features: [polygon('target', center), polygon('other', [119, 36])] };
  } });
  const result = await recognize(input);
  assert.equal(result.candidateId, 'target');
  assert.equal(result.provider, 'geovisearth');
  assert.equal(result.crs, 'gcj02');
  assert.equal(result.imageryAt, '2026-11-30');
  assert.equal(result.vertices.length, 4);
  const request = new URL(calls[0]);
  assert.equal(request.hostname, 'api.open.geovisearth.com');
  assert.equal(request.searchParams.get('map'), 'default');
  assert.equal(request.searchParams.get('token'), 'test-token');
  assert.equal(JSON.parse(request.searchParams.get('bbox')).length, 4);
  assert.equal(request.searchParams.has('shapePoints'), false);
  assert.equal(new URL(calls[1]).searchParams.has('token'), false);
});

test('Geovis result selection rejects overlapping candidates and untrusted download URLs', async () => {
  const center = geovis.toWgs([117.0005, 34.0005]);
  const ambiguous = createProvider({ provider: 'geovisearth', token: 'test-token', request: async url => {
    return new URL(url).hostname === 'api.open.geovisearth.com' ?
      { code: 200, data: { status: 'success', detail: { resultPath: 'https://api3.geovisearth.com/result.geojson' } } } :
      { type: 'FeatureCollection', features: [polygon('a', center), polygon('b', center)] };
  } });
  await assert.rejects(ambiguous(input), { message: 'ambiguous_candidate' });
  const untrusted = createProvider({ provider: 'geovisearth', token: 'test-token', request: async () => ({
    code: 200, data: { status: 'success', detail: { resultPath: 'https://example.com/result.geojson' } }
  }) });
  await assert.rejects(untrusted(input), { message: 'bad_response' });
  await assert.rejects(createProvider({ provider: 'geovisearth' })(input), { message: 'not_configured' });
  const denied = createProvider({ provider: 'geovisearth', token: 'bad-token', request: async () => ({ code: 102, msg: 'token非法或不存在' }) });
  await assert.rejects(denied(input), { message: 'provider_auth' });
});

test('Geovis coordinate conversion stays identical to the mini program map adapter', () => {
  assert.deepEqual(geovis.toWgs([117, 34]), mapPosition.rawPosition(34, 117, 'wgs84'));
  assert.deepEqual(geovis.toGcj([117, 34]), Object.values(mapPosition.mapPosition(34, 117, 'wgs84')).reverse());
});

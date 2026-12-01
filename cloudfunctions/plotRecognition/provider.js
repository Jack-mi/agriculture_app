const https = require('node:https');

function fail(code) { throw Object.assign(new Error(code), { code }); }

function validPoint(point) {
  return Array.isArray(point) && point.length === 2 && Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
    Math.abs(point[0]) <= 180 && Math.abs(point[1]) < 90;
}

function validateRequest(input) {
  if (!input || typeof input.requestId !== 'string' || !/^[\w@#.:/-]{1,160}$/.test(input.requestId)) fail('badargs');
  if (!Number.isFinite(input.zoom) || input.zoom < 3 || input.zoom > 20) fail('badargs');
  if (input.coordinateSystem !== 'gcj02' || typeof input.layerType !== 'string' || input.layerType.length > 40) fail('badargs');
  if (!Array.isArray(input.viewportCorners) || input.viewportCorners.length !== 4 || !input.viewportCorners.every(validPoint)) fail('badargs');
  if (!Array.isArray(input.shapePoints) || input.shapePoints.length < 2 || input.shapePoints.length > 1200 || !input.shapePoints.every(validPoint)) fail('badargs');
  return {
    requestId: input.requestId, zoom: input.zoom, layerType: input.layerType,
    coordinateSystem: input.coordinateSystem,
    viewportCorners: input.viewportCorners.map(point => [...point]),
    shapePoints: input.shapePoints.map(point => [...point])
  };
}

function postJSON(url, body, token, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:') return reject(new Error('configuration'));
    const request = https.request(target, { method: 'POST', headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {})
    } }, response => {
      let text = '';
      response.on('data', chunk => {
        text += chunk;
        if (text.length > 1024 * 1024) request.destroy(new Error('bad_response'));
      });
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) return reject(new Error('upstream'));
        try { resolve(JSON.parse(text)); } catch (error) { reject(new Error('bad_response')); }
      });
    });
    request.setTimeout(timeout, () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

function validateCandidate(value) {
  const candidate = value && value.data && !Array.isArray(value.data) ? value.data : value;
  if (!candidate || !Array.isArray(candidate.vertices) || candidate.vertices.length < 3 || candidate.vertices.length > 200 || !candidate.vertices.every(validPoint)) fail('bad_response');
  if (candidate.crs !== 'gcj02') fail('bad_response');
  return {
    candidateId: String(candidate.candidateId || '').slice(0, 160),
    vertices: candidate.vertices,
    crs: 'gcj02',
    algorithmVersion: String(candidate.algorithmVersion || '').slice(0, 80),
    provider: String(candidate.provider || '').slice(0, 80),
    modelVersion: String(candidate.modelVersion || '').slice(0, 80),
    imageryAt: candidate.imageryAt ? String(candidate.imageryAt).slice(0, 40) : '',
    warnings: Array.isArray(candidate.warnings) ? candidate.warnings.slice(0, 10).map(item => String(item).slice(0, 120)) : []
  };
}

function createProvider(options = {}) {
  if (options.provider === 'geovisearth') {
    const recognize = require('./geovis').createProvider(options);
    return async input => validateCandidate(await recognize(validateRequest(input)));
  }
  const request = options.request || postJSON;
  return async function recognize(input) {
    const body = validateRequest(input);
    if (!options.url) fail('not_configured');
    return validateCandidate(await request(options.url, body, options.token));
  };
}

module.exports = { createProvider, validateRequest, validateCandidate };

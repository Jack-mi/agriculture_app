const https = require('node:https');

const DEFAULT_URL = 'https://api.open.geovisearth.com/v2/ai/plot/extraction';

function fail(code) { throw Object.assign(new Error(code), { code }); }

function forward(latitude, longitude) {
  if (longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271) return { latitude, longitude };
  const axis = 6378245, eccentricity = 0.006693421622965943, radians = latitude / 180 * Math.PI;
  const x = longitude - 105, y = latitude - 35;
  let deltaLat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  let deltaLng = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  const shared = (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
  deltaLat += shared + (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3 + (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
  deltaLng += shared + (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3 + (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
  const magic = 1 - eccentricity * Math.sin(radians) ** 2, root = Math.sqrt(magic);
  deltaLat = deltaLat * 180 / ((axis * (1 - eccentricity)) / (magic * root) * Math.PI);
  deltaLng = deltaLng * 180 / (axis / root * Math.cos(radians) * Math.PI);
  return { latitude: latitude + deltaLat, longitude: longitude + deltaLng };
}

function toWgs(point) {
  let [longitude, latitude] = point;
  if (longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271) return [longitude, latitude];
  for (let index = 0; index < 5; index++) {
    const projected = forward(latitude, longitude);
    latitude += point[1] - projected.latitude;
    longitude += point[0] - projected.longitude;
  }
  return [longitude, latitude];
}

function toGcj(point) {
  const result = forward(point[1], point[0]);
  return [result.longitude, result.latitude];
}

function contains(point, ring) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const first = ring[index], second = ring[previous];
    if ((first[1] > point[1]) !== (second[1] > point[1]) &&
      point[0] < (second[0] - first[0]) * (point[1] - first[1]) / (second[1] - first[1]) + first[0]) inside = !inside;
  }
  return inside;
}

function candidates(value) {
  const rows = value && value.type === 'FeatureCollection' ? value.features : value && value.type === 'Feature' ? [value] : [{ geometry: value }];
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) fail('bad_response');
  const result = [];
  for (const row of rows) {
    const geometry = row && row.geometry || row;
    const polygons = geometry && geometry.type === 'Polygon' ? [geometry.coordinates] :
      geometry && geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
    for (const polygon of polygons) {
      if (!Array.isArray(polygon) || polygon.length !== 1 || !Array.isArray(polygon[0])) continue;
      const ring = polygon[0];
      if (ring.length < 4 || ring.length > 201 || !ring.every(point => Array.isArray(point) && point.length === 2 &&
        Number.isFinite(point[0]) && Number.isFinite(point[1]) && Math.abs(point[0]) <= 180 && Math.abs(point[1]) < 90)) continue;
      if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) continue;
      result.push({ id: String(row.id || row.properties?.id || `parcel_${result.length + 1}`).slice(0, 160), ring: ring.slice(0, -1),
        imageryAt: String(row.properties?.imageryAt || row.properties?.date || '').slice(0, 40) });
    }
  }
  if (!result.length) fail('no_candidate');
  return result;
}

function getJSON(address, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const target = new URL(address);
    if (target.protocol !== 'https:') return reject(new Error('configuration'));
    const request = https.get(target, response => {
      let text = '';
      response.on('data', chunk => {
        text += chunk;
        if (text.length > 2 * 1024 * 1024) request.destroy(new Error('bad_response'));
      });
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) return reject(new Error('upstream'));
        try { resolve(JSON.parse(text)); } catch (error) { reject(new Error('bad_response')); }
      });
    });
    request.setTimeout(timeout, () => request.destroy(new Error('timeout')));
    request.on('error', reject);
  });
}

function createProvider(options = {}) {
  const request = options.request || getJSON;
  return async function recognize(input) {
    if (!options.token) fail('not_configured');
    const target = new URL(options.url || DEFAULT_URL);
    if (target.protocol !== 'https:' || target.hostname !== 'api.open.geovisearth.com') fail('configuration');
    const corners = input.viewportCorners.map(toWgs);
    const longitudes = corners.map(point => point[0]), latitudes = corners.map(point => point[1]);
    target.searchParams.set('bbox', JSON.stringify([Math.min(...longitudes), Math.min(...latitudes), Math.max(...longitudes), Math.max(...latitudes)]));
    target.searchParams.set('map', 'default');
    target.searchParams.set('token', options.token);
    const response = await request(target);
    if (response && response.code === 102) fail('provider_auth');
    const detail = response && response.data && response.data.detail;
    if (!response || response.code !== 200 || !response.data || response.data.status !== 'success' || !detail || typeof detail.resultPath !== 'string') fail('upstream');
    const resultUrl = new URL(detail.resultPath);
    if (resultUrl.protocol !== 'https:' || !(resultUrl.hostname === 'geovisearth.com' || resultUrl.hostname.endsWith('.geovisearth.com'))) fail('bad_response');
    const result = await request(resultUrl);
    const points = input.shapePoints.map(toWgs);
    const ranked = candidates(result).map(item => ({ ...item, score: points.filter(point => contains(point, item.ring)).length }))
      .sort((first, second) => second.score - first.score);
    if (!ranked[0].score) fail('no_candidate');
    if (ranked[1] && ranked[1].score === ranked[0].score) fail('ambiguous_candidate');
    return {
      candidateId: ranked[0].id, vertices: ranked[0].ring.map(toGcj), crs: 'gcj02', provider: 'geovisearth',
      modelVersion: 'plot-extraction-v2', algorithmVersion: 'geovisearth-bbox-v1+point-vote-v1',
      imageryAt: ranked[0].imageryAt, warnings: []
    };
  };
}

module.exports = { createProvider, candidates, toWgs, toGcj, DEFAULT_URL };

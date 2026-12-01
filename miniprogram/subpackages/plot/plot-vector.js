const importer = require('../../utils/plot-import.js');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FEATURES = 100;
const MAX_VERTICES = 5000;

function parse(text) {
  if (typeof text !== 'string' || text.length > MAX_FILE_BYTES) return { error: 'size' };
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch (error) { return { error: 'format' }; }
  if (!value || typeof value !== 'object' || Object.hasOwn(value, 'crs')) return { error: 'crs' };
  const features = value.type === 'FeatureCollection' ? value.features :
    value.type === 'Feature' ? [value] : value.type === 'Polygon' ? [{ type: 'Feature', geometry: value }] : null;
  if (!Array.isArray(features) || !features.length || features.length > MAX_FEATURES) return { error: 'shape' };
  const result = [];
  let total = 0;
  for (let index = 0; index < features.length; index++) {
    const parsed = importer.parse(JSON.stringify(features[index]));
    if (parsed.error) return { error: 'feature', index };
    total += parsed.vertices.length;
    if (total > MAX_VERTICES) return { error: 'vertices' };
    const properties = features[index].properties || {};
    result.push({
      id: String(features[index].id || properties.id || `parcel_${index + 1}`).slice(0, 160),
      name: typeof properties.name === 'string' ? properties.name.slice(0, 80) : '',
      vertices: parsed.vertices
    });
  }
  return { features: result };
}

function contains(point, vertices) {
  let inside = false;
  for (let index = 0, previous = vertices.length - 1; index < vertices.length; previous = index++) {
    const first = vertices[index], second = vertices[previous];
    if ((first[1] > point[1]) !== (second[1] > point[1]) &&
      point[0] < (second[0] - first[0]) * (point[1] - first[1]) / (second[1] - first[1]) + first[0]) inside = !inside;
  }
  return inside;
}

function select(features, point) {
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) return { error: 'point' };
  const matches = features.filter(feature => contains(point, feature.vertices));
  if (matches.length > 1) return { error: 'overlap', matches };
  return matches.length ? { feature: matches[0] } : { error: 'not_found' };
}

module.exports = { parse, select, contains, MAX_FILE_BYTES, MAX_FEATURES, MAX_VERTICES };

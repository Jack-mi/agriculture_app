const geometry = require('./plot-geometry.js');
const rtk = require('./plot-rtk.js');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_RAW_POINTS = 10000;

function read(text) {
  if (typeof text !== 'string' || text.length > MAX_FILE_BYTES) return { error: 'size' };
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch (error) { return { error: 'format' }; }
  if (!value || Object.hasOwn(value, 'crs')) return { error: 'crs' };
  const feature = value.type === 'Feature' ? value : null;
  const shape = feature ? value.geometry : value;
  if (!shape || shape.type !== 'LineString' || !Array.isArray(shape.coordinates) || shape.coordinates.length > MAX_RAW_POINTS) return { error: 'shape' };
  if (shape.coordinates.length < 4 || !shape.coordinates.every(geometry.validPoint)) return { error: 'vertices' };
  const samples = feature && feature.properties && feature.properties.samples;
  if (!Array.isArray(samples) || samples.length !== shape.coordinates.length) return { error: 'quality' };
  const points = samples.map((sample, index) => ({ ...sample, point: shape.coordinates[index] }));
  const result = rtk.finish(points);
  return result.error ? result : { vertices: result.vertices, quality: result.quality, source: 'rtk_file' };
}

module.exports = { read, MAX_FILE_BYTES, MAX_RAW_POINTS };

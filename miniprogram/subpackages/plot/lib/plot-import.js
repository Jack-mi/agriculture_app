const geometry = require('./plot-geometry');

const MAX_FILE_BYTES = 64 * 1024;

function parse(text) {
  if (typeof text !== 'string' || text.length > MAX_FILE_BYTES) return { error: 'size' };
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch (error) { return { error: 'format' }; }
  if (!value || typeof value !== 'object' || Object.prototype.hasOwnProperty.call(value, 'crs')) return { error: 'crs' };
  const polygon = value.type === 'Feature' ? value.geometry : value;
  if (!polygon || polygon.type !== 'Polygon' || Object.prototype.hasOwnProperty.call(polygon, 'crs') ||
    !Array.isArray(polygon.coordinates) || polygon.coordinates.length !== 1) return { error: 'shape' };
  const ring = polygon.coordinates[0];
  if (!Array.isArray(ring) || ring.length < 4 || ring.length > geometry.MAX_VERTICES + 1 || !ring.every(geometry.validPoint)) {
    return { error: 'vertices' };
  }
  const first = ring[0], last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) return { error: 'open' };
  const vertices = ring.slice(0, -1);
  if (geometry.measure(vertices).error) return { error: 'invalid' };
  return { vertices };
}

function outline(vertices) {
  if (vertices.length < 3) return [];
  const origin = vertices[0];
  const cos = Math.cos(origin[1] * Math.PI / 180);
  const points = vertices.map(([lon, lat]) => [(lon - origin[0]) * cos, origin[1] - lat]);
  const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const scale = 80 / Math.max(right - left, bottom - top);
  const projected = points.map(([x, y]) => [50 + (x - (left + right) / 2) * scale, 50 + (y - (top + bottom) / 2) * scale]);
  return projected.map(([x, y], index) => {
    const next = projected[(index + 1) % projected.length];
    const dx = next[0] - x, dy = next[1] - y;
    return { x, y, width: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) * 180 / Math.PI };
  });
}

module.exports = { MAX_FILE_BYTES, parse, outline };

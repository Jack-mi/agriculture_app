const { distance, validPoint, MAX_VERTICES, measure } = require('./plot-geometry.js');

const MAX_SAMPLES = 1800;
const REJOIN_M = 8;
const GAP_MS = 15000;

function sample(previous, location, now, rejoin) {
  if (!location) return { reason: 'weak' };
  const point = [location.longitude, location.latitude];
  // Some devices only return the overall accuracy; a missing field is not a zero-accuracy fix.
  const accuracy = location.horizontalAccuracy === undefined ? location.accuracy : location.horizontalAccuracy;
  if (!validPoint(point) || !Number.isFinite(accuracy) || accuracy <= 0 || accuracy > 12) return { reason: 'weak' };
  if (previous) {
    const elapsed = now - previous.at;
    const delta = distance(previous.point, point);
    if (rejoin || elapsed > GAP_MS) {
      if (delta > REJOIN_M) return { reason: 'gap' };
      if (delta < 1) return { reason: 'anchor', at: now };
    } else if (elapsed < 1000 || delta < 1) return { reason: 'wait' };
    else if (delta > Math.max(6, elapsed * 0.004)) return { reason: 'jump' };
  }
  return { point, at: now, accuracy };
}

function finish(samples) {
  let vertices = samples.map(value => value.point);
  if (vertices.length < 4 || distance(vertices[0], vertices[vertices.length - 1]) > REJOIN_M) return { error: 'not_closed' };
  const needsTrim = distance(vertices[0], vertices[vertices.length - 1]) < 1;
  if (needsTrim) vertices.pop();
  if (vertices.length > MAX_VERTICES) {
    const retained = new Set([0, vertices.length - 1]);
    const pending = [[0, vertices.length - 1]];
    const xScale = Math.cos(vertices[0][1] * Math.PI / 180) * 111195;
    while (pending.length) {
      const [start, end] = pending.pop();
      const first = vertices[start], last = vertices[end];
      const dx = (last[0] - first[0]) * xScale, dy = (last[1] - first[1]) * 111195;
      let furthest = -1, maxError = 0.75;
      for (let index = start + 1; index < end; index++) {
        const x = (vertices[index][0] - first[0]) * xScale, y = (vertices[index][1] - first[1]) * 111195;
        const along = dx || dy ? Math.min(1, Math.max(0, (x * dx + y * dy) / (dx * dx + dy * dy))) : 0;
        const error = Math.hypot(x - along * dx, y - along * dy);
        if (error > maxError) { furthest = index; maxError = error; }
      }
      if (furthest >= 0) { retained.add(furthest); pending.push([start, furthest], [furthest, end]); }
    }
    vertices = vertices.filter((value, index) => retained.has(index));
  }
  if (vertices.length > MAX_VERTICES) return { error: 'too_many' };
  const metrics = measure(vertices);
  return metrics.error ? { error: metrics.error, vertices } : { vertices };
}

module.exports = { MAX_SAMPLES, GAP_MS, sample, finish };

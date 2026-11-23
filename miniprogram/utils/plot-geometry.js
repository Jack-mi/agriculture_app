const MAX_VERTICES = 200;
const EARTH_RADIUS = 6371008.8;
const RAD = Math.PI / 180;

function validPoint(point) {
  return Array.isArray(point) && point.length === 2 && Number.isFinite(point[0]) &&
    Number.isFinite(point[1]) && Math.abs(point[0]) <= 180 && Math.abs(point[1]) < 90;
}

function distance(first, second) {
  const lat = Math.sin((second[1] - first[1]) * RAD / 2);
  const lon = Math.sin((second[0] - first[0]) * RAD / 2);
  const haversine = lat * lat + lon * lon * Math.cos(first[1] * RAD) * Math.cos(second[1] * RAD);
  return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(Math.min(1, Math.max(0, haversine))));
}

function same(first, second) { return first[0] === second[0] && first[1] === second[1]; }

function orientation(first, second, third) {
  const cross = (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0]);
  return Math.abs(cross) < 1e-15 ? 0 : Math.sign(cross);
}

function contains(first, second, point) {
  return point.every((value, axis) => value >= Math.min(first[axis], second[axis]) && value <= Math.max(first[axis], second[axis]));
}

function intersects(first, second, third, fourth) {
  const left = orientation(first, second, third), right = orientation(first, second, fourth);
  const start = orientation(third, fourth, first), end = orientation(third, fourth, second);
  return left * right < 0 && start * end < 0 || !left && contains(first, second, third) ||
    !right && contains(first, second, fourth) || !start && contains(third, fourth, first) || !end && contains(third, fourth, second);
}

function measure(vertices) {
  if (!Array.isArray(vertices) || vertices.length < 3 || vertices.length > MAX_VERTICES || !vertices.every(validPoint)) {
    return { error: 'point_count_or_coordinate' };
  }
  const count = vertices.length;
  const origin = vertices[0];
  let perimeterM = 0, integral = 0;
  for (let index = 0; index < count; index++) {
    const first = vertices[index], second = vertices[(index + 1) % count], prior = vertices[(index + count - 1) % count];
    if (same(first, second) || distance(origin, first) > 20000 || Math.abs(first[0] - second[0]) >= 180 ||
      !orientation(prior, first, second) && (contains(prior, first, second) || contains(first, second, prior))) return { error: 'invalid_edge' };
    for (let other = index + 2; other < count; other++) {
      if (!index && other === count - 1) continue;
      if (intersects(first, second, vertices[other], vertices[(other + 1) % count])) return { error: 'self_intersection' };
    }
    perimeterM += distance(first, second);
    integral += (second[0] - first[0]) * RAD *
      (Math.sin(first[1] * RAD) + Math.sin(second[1] * RAD) - 2 * Math.sin(origin[1] * RAD));
  }
  const areaM2 = Math.abs(integral) * EARTH_RADIUS * EARTH_RADIUS / 2;
  if (!Number.isFinite(areaM2) || areaM2 < 1) return { error: 'area_too_small' };
  return { areaM2, perimeterM, ring: vertices.concat([origin]), algorithmVersion: 'sphere-v1' };
}

module.exports = { MAX_VERTICES, validPoint, distance, measure };

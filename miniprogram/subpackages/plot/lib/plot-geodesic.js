const { Geodesic, PolygonArea } = require('geographiclib-geodesic');
const geometry = require('./plot-geometry.js');

function measureWgs84(vertices) {
  const basic = geometry.measure(vertices);
  if (basic.error) return basic;
  const polygon = new PolygonArea.PolygonArea(Geodesic.WGS84);
  vertices.forEach(([longitude, latitude]) => polygon.AddPoint(latitude, longitude));
  const result = polygon.Compute(false, true);
  let perimeterM = 0;
  for (let index = 0; index < vertices.length; index++) {
    const first = vertices[index], second = vertices[(index + 1) % vertices.length];
    perimeterM += Geodesic.WGS84.Inverse(first[1], first[0], second[1], second[0]).s12;
  }
  return { ...basic, areaM2: Math.abs(result.area), perimeterM, algorithmVersion: 'wgs84-geodesic-v1' };
}

function measure(vertices, crs) {
  return crs === 'wgs84' ? measureWgs84(vertices) : geometry.measure(vertices);
}

module.exports = { measure, measureWgs84 };

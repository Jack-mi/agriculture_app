const { coordinateSystemForPlot } = require('./weather-position.js');

// A browsing viewport only: never use these coordinates as a saved plot location.
const DEFAULT_VIEWPORT = Object.freeze({ latitude: 34.75, longitude: 113.62, scale: 5 });

function validCoordinate(value, limit) {
  return value !== '' && value !== null && value !== undefined && !(typeof value === 'string' && !value.trim()) &&
    (typeof value === 'number' || typeof value === 'string') &&
    Number.isFinite(Number(value)) && Math.abs(Number(value)) <= limit;
}

function hasPlotPosition(plot) {
  return !!plot && validCoordinate(plot.lat, 90) && validCoordinate(plot.lng, 180);
}

function positionNeedsVerification(plot) {
  return hasPlotPosition(plot) && coordinateSystemForPlot(plot) === 'unknown';
}

// WeChat's map displays GCJ-02. Convert WGS84 into a display-only copy;
// this forward transform is not the weather upstream's inverse approximation.
function mapPosition(lat, lng, coordinateSystem) {
  if (!validCoordinate(lat, 90) || !validCoordinate(lng, 180)) return null;
  lat = Number(lat);
  lng = Number(lng);
  if (coordinateSystem === 'gcj02') return { latitude: lat, longitude: lng };
  if (coordinateSystem !== 'wgs84') return null;
  if (lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271) return { latitude: lat, longitude: lng };

  const axis = 6378245, eccentricity = 0.006693421622965943, radians = lat / 180 * Math.PI;
  const x = lng - 105, y = lat - 35;
  let deltaLat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  let deltaLng = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  const shared = (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
  deltaLat += shared + (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3 + (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
  deltaLng += shared + (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3 + (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
  const magic = 1 - eccentricity * Math.sin(radians) ** 2, root = Math.sqrt(magic);
  deltaLat = deltaLat * 180 / ((axis * (1 - eccentricity)) / (magic * root) * Math.PI);
  deltaLng = deltaLng * 180 / (axis / root * Math.cos(radians) * Math.PI);
  return { latitude: lat + deltaLat, longitude: lng + deltaLng };
}

function mapPositionForPlot(plot) {
  return plot ? mapPosition(plot.lat, plot.lng, coordinateSystemForPlot(plot)) : null;
}

function mapPointsForBoundary(boundary) {
  if (!boundary || !Array.isArray(boundary.ring)) return null;
  const ring = boundary.ring;
  const last = ring[ring.length - 1];
  const closed = ring.length > 1 && Array.isArray(ring[0]) && Array.isArray(last) &&
    ring[0][0] === last[0] && ring[0][1] === last[1];
  const vertices = closed ? ring.slice(0, -1) : ring;
  if (vertices.length < 3) return null;
  const points = vertices.map(point => Array.isArray(point) && point.length === 2 ?
    mapPosition(point[1], point[0], boundary.crs) : null);
  // Do not silently drop invalid vertices and draw a different boundary.
  return points.every(Boolean) ? points : null;
}

function rawPosition(latitude, longitude, coordinateSystem) {
  if (coordinateSystem === 'gcj02') return [longitude, latitude];
  if (coordinateSystem !== 'wgs84') return null;
  if (longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271) return [longitude, latitude];
  let lat = latitude, lng = longitude;
  for (let index = 0; index < 5; index++) {
    const projected = mapPosition(lat, lng, 'wgs84');
    lat += latitude - projected.latitude;
    lng += longitude - projected.longitude;
  }
  return [lng, lat];
}

module.exports = { DEFAULT_VIEWPORT, hasPlotPosition, positionNeedsVerification, mapPosition, mapPositionForPlot, mapPointsForBoundary, rawPosition };

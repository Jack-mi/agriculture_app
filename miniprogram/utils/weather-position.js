function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function coordinateSystemForPlot(plot) {
  if (plot && ['gcj02', 'wgs84'].includes(plot.coordinateSystem)) return plot.coordinateSystem;
  return plot && plot.locationSource === 'user_selected' ? 'gcj02' : 'unknown';
}

function upstreamPosition(lat, lng, coordinateSystem) {
  if (lat === '' || lng === '' || lat === null || lng === null || lat === undefined || lng === undefined ||
    !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng)) || Math.abs(Number(lat)) > 90 || Math.abs(Number(lng)) > 180) fail('invalid_position');
  lat = Number(lat);
  lng = Number(lng);
  const system = coordinateSystem || 'unknown';
  if (system === 'unknown') fail('coordinate_unverified');
  if (system === 'wgs84') return { lat, lng };
  if (system !== 'gcj02') fail('invalid_coordinate_system');
  if (lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271) return { lat, lng };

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
  return { lat: lat - deltaLat, lng: lng - deltaLng };
}

module.exports = { coordinateSystemForPlot, upstreamPosition };

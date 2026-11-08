// 未来 16 天天气预报（农事参谋：生育期预测 + 天气预警用）
// 入参 { lat, lng }；返回 { ok, days: [{ date, t, tmax, tmin, p, wind }] }
// 只读 Open-Meteo，不写数据库；客户端每天缓存一次
const https = require('https');
const cloud = require('wx-server-sdk');
const auth = require('./auth');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

function getJSON(url) {
  return new Promise((resolve, reject) => {
    let timer;
    const req = https.get(url, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { clearTimeout(timer); if (res.statusCode !== 200) return reject(new Error('http_' + res.statusCode)); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    }).on('error', reject);
    timer = setTimeout(() => req.destroy(new Error('upstream_timeout')), 8000);
    req.on('error', () => clearTimeout(timer));
  });
}
const r1 = n => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 10) / 10);
const publicRequests = new Map();
function gpsPosition(lat, lng, coordinateSystem) {
  if (coordinateSystem !== 'gcj02' || lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271) return { lat, lng };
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

exports.main = async (event = {}) => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  const publicLocation = event.mode === 'current_location';
  if (publicLocation) {
    const unsupportedFields = Object.keys(event).filter(key => !['mode', 'lat', 'lng', 'coordinateSystem', 'userInfo', 'tcbContext'].includes(key));
    if (!openid || unsupportedFields.length) return { ok: false, reason: 'badargs', parameterIssue: !openid ? 'missing_platform_identity' : 'unsupported_fields', unsupportedFields, days: [] };
    const now = Date.now();
    for (const [key, value] of publicRequests) if (now - value.at > 60000) publicRequests.delete(key);
    const usage = publicRequests.get(openid) || { at: now, count: 0 };
    if (++usage.count > 20) return { ok: false, reason: 'rate_limited', days: [] };
    publicRequests.set(openid, usage);
  } else {
    try { await auth.verify(db, openid, event); }
    catch (error) { return { ok: false, reason: error.code || 'storage', days: [] }; }
  }
  if (typeof event.lat !== 'number' || typeof event.lng !== 'number' || !Number.isFinite(event.lat) || !Number.isFinite(event.lng) || Math.abs(event.lat) > 90 || Math.abs(event.lng) > 180 || event.coordinateSystem && !['gcj02', 'wgs84'].includes(event.coordinateSystem)) return { ok: false, reason: 'badargs', parameterIssue: 'invalid_position', days: [] };
  const { lat, lng } = gpsPosition(event.lat, event.lng, event.coordinateSystem);
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lng +
    '&daily=temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max' +
    '&timezone=Asia%2FShanghai&wind_speed_unit=ms&forecast_days=16';
  try {
    const r = await getJSON(url);
    if (!publicLocation) await auth.verify(db, openid, event);
    const d = r.daily || {};
    const days = (d.time || []).map((date, i) => ({
      date, t: r1((d.temperature_2m_mean || [])[i]), tmax: r1((d.temperature_2m_max || [])[i]), tmin: r1((d.temperature_2m_min || [])[i]),
      p: r1((d.precipitation_sum || [])[i]), wind: r1((d.wind_speed_10m_max || [])[i])
    }));
    return { ok: days.length > 0, days };
  } catch (e) {
    return { ok: false, reason: e.code || 'upstream', days: [] };
  }
};

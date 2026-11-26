// 未来 16 天天气预报（农事参谋：生育期预测 + 天气预警用）
// 入参 { lat, lng }；返回 { ok, days: [{ date, t, tmax, tmin, p, wind }] }
// 只读 Open-Meteo，不写数据库；客户端每天缓存一次
const https = require('https');
const cloud = require('wx-server-sdk');
const auth = require('./auth');
const { coordinateSystemForPlot, upstreamPosition } = require('./weather-position');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

function getJSON(url, timeout = 8000, headers) {
  return new Promise((resolve, reject) => {
    let timer;
    const onResponse = res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { clearTimeout(timer); if (res.statusCode !== 200) return reject(new Error('http_' + res.statusCode)); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    };
    const req = headers ? https.get(url, headers, onResponse) : https.get(url, onResponse);
    req.on('error', reject);
    timer = setTimeout(() => req.destroy(new Error('upstream_timeout')), timeout);
    req.on('error', () => clearTimeout(timer));
  });
}
const r1 = n => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 10) / 10);
const publicRequests = new Map();
const placeCache = new Map();
let placeQueue = Promise.resolve();
let lastPlaceIssue = '';
let lastTencentIssue = '';
const currentFields = 'temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m';
const hourlyFields = 'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,precipitation_probability,precipitation,weather_code';
async function bigDataCloudPlace(position) {
  const lat = position.lat.toFixed(2), lng = position.lng.toFixed(2), cacheKey = lat + ',' + lng;
  const cached = placeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const run = async () => {
    const params = new URLSearchParams({ latitude: lat, longitude: lng, localityLanguage: 'zh-Hans' });
    try {
      const reply = await getJSON('https://api.bigdatacloud.net/data/reverse-geocode-client?' + params, 4000);
      const label = [...new Set([reply.city || reply.principalSubdivision, reply.locality].filter(value => typeof value === 'string' && value.trim()))].filter(Boolean).join(' · ').slice(0, 60);
      if (!label) lastPlaceIssue = String(reply.error || 'no_administrative_label').slice(0, 80);
      const value = label ? { label, source: 'BigDataCloud' } : null;
      placeCache.set(cacheKey, { value, expiresAt: Date.now() + (value ? 86400000 : 300000) });
      return value;
    } catch (error) { lastPlaceIssue = String(error && (error.code || error.message) || 'unknown').slice(0, 80); return null; }
  };
  const task = placeQueue.then(run);
  placeQueue = task.catch(() => null).then(() => new Promise(resolve => setTimeout(resolve, 1100)));
  return task;
}
async function nominatimPlace(position) {
  const params = new URLSearchParams({ format: 'jsonv2', lat: position.lat.toFixed(2), lon: position.lng.toFixed(2), zoom: '12', 'accept-language': 'zh-CN' });
  try {
    const reply = await getJSON('https://nominatim.openstreetmap.org/reverse?' + params, 3000, { 'User-Agent': 'TianzujiMiniProgram/1.0', 'Accept-Language': 'zh-CN' });
    const address = reply.address || {};
    const label = [...new Set([address.city || address.state, address.county || address.city_district || address.district, address.town || address.village || address.suburb]
      .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))].join(' · ').slice(0, 60);
    if (label) return { label, source: 'Nominatim' };
    lastPlaceIssue = 'no_administrative_label';
  } catch (error) { lastPlaceIssue = String(error && (error.code || error.message) || 'unknown').slice(0, 80); }
  return null;
}
async function currentPlace(position) {
  const key = process.env.TENCENT_LBS_WEB_SERVICE_KEY;
  lastPlaceIssue = '';
  lastTencentIssue = '';
  // 首选腾讯位置服务（国内机房直连）；没有配 key 才落到境外兜底
  if (key && position.coordinateSystem === 'gcj02') {
    const params = new URLSearchParams({ key, location: position.lat.toFixed(2) + ',' + position.lng.toFixed(2), get_poi: '0' });
    try {
      const reply = await getJSON('https://apis.map.qq.com/ws/geocoder/v1/?' + params, 2200);
      const area = reply.status === 0 && reply.result;
      if (area) {
        const { city, district, province } = area.address_component || {};
        const town = area.address_reference?.town?.title || area.address_component?.town || area.address_component?.street;
        const label = [...new Set([city || province, district, town])].filter(value => typeof value === 'string' && value.trim()).join(' · ').slice(0, 60);
        if (label) return { label, source: 'TencentLBS' };
        lastPlaceIssue = lastTencentIssue = 'tencent_no_label';
      } else lastPlaceIssue = lastTencentIssue = 'tencent_status_' + (reply.status === undefined ? 'empty' : reply.status);
    } catch (error) { lastPlaceIssue = lastTencentIssue = 'tencent_' + String(error && (error.code || error.message) || 'unknown').slice(0, 60); }
    // 腾讯没给出结果时仍然落到境外兜底；腾讯自己的原因单独留在 lastTencentIssue 里，不被后面的结果覆盖
  }
  return await bigDataCloudPlace(position) || nominatimPlace(position);
}
exports.main = async (event = {}) => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  const publicLocation = event.mode === 'current_location';
  const includeCurrent = event.includeCurrent === true;
  const includeHourly = event.includeHourly === true;
  if (['includeCurrent', 'includeHourly', 'resolvePlace'].some(field => event[field] !== undefined && typeof event[field] !== 'boolean')) return { ok: false, reason: 'badargs', days: [] };
  if (publicLocation) {
    const unsupportedFields = Object.keys(event).filter(key => !['mode', 'lat', 'lng', 'coordinateSystem', 'includeCurrent', 'resolvePlace', 'userInfo', 'tcbContext'].includes(key));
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
  let position = event;
  if (includeHourly) {
    if (typeof event.plotId !== 'string' || !/^[\w-]{1,128}$/.test(event.plotId)) return { ok: false, reason: 'badargs', days: [] };
    try {
      const plot = await auth.read(db, 'plots', event.plotId);
      if (!plot || plot._openid !== openid || plot.deletedAt) return { ok: false, reason: 'plot_unavailable', days: [] };
      const lat = r1(plot.lat) === null ? null : Number(plot.lat), lng = r1(plot.lng) === null ? null : Number(plot.lng);
      if (lat === null || lng === null) return { ok: false, reason: 'nolocation', days: [] };
      position = { lat, lng, coordinateSystem: coordinateSystemForPlot(plot) };
    } catch (error) { return { ok: false, reason: error.code || 'storage', days: [] }; }
  }
  let lat, lng;
  try { ({ lat, lng } = upstreamPosition(position.lat, position.lng, position.coordinateSystem)); }
  catch (error) { return { ok: false, reason: error.code || 'badargs', parameterIssue: error.code === 'invalid_position' ? 'invalid_position' : 'invalid_coordinate_system', days: [] }; }
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lng +
    '&daily=temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,weather_code,precipitation_probability' +
    '&timezone=Asia%2FShanghai&wind_speed_unit=ms&forecast_days=16' +
    (includeCurrent ? '&current=' + currentFields : '') + (includeHourly ? '&hourly=' + hourlyFields + '&forecast_hours=24' : '');
  const placeTask = publicLocation && includeCurrent && event.resolvePlace === true ? currentPlace(position) : null;
  const startedAt = Date.now();
  // 每次请求输出一行结构化日志：天气与地名各自的结果、来源、原因和耗时。不含 key、openid 和完整坐标。
  const trace = async (outcome, weatherError) => {
    try {
      console.log(JSON.stringify({ evt: 'weatherForecast', mode: publicLocation ? 'current_location' : includeHourly ? 'plot_hourly' : 'plot_daily', tencentKey: !!process.env.TENCENT_LBS_WEB_SERVICE_KEY,
        weather: weatherError ? { ok: false, reason: String(weatherError.code || weatherError.message || 'unknown').slice(0, 40) } : { ok: !!outcome.ok, days: (outcome.days || []).length },
        place: placeTask ? (outcome.place ? { ok: true, source: outcome.place.source } : { ok: false, reason: outcome.placeIssue || 'none' }) : null,
        tencent: placeTask && process.env.TENCENT_LBS_WEB_SERVICE_KEY ? lastTencentIssue || 'ok' : 'not_configured',
        ms: Date.now() - startedAt }));
    } catch (error) {}
    return outcome;
  };
  try {
    const r = await getJSON(url);
    if (!publicLocation) await auth.verify(db, openid, event);
    const d = r.daily || {};
    const days = (d.time || []).map((date, i) => ({
      date, t: r1((d.temperature_2m_mean || [])[i]), tmax: r1((d.temperature_2m_max || [])[i]), tmin: r1((d.temperature_2m_min || [])[i]),
      p: r1((d.precipitation_sum || [])[i]), wind: r1((d.wind_speed_10m_max || [])[i]),
      weatherCode: r1((d.weather_code || [])[i]), precipProbabilityPct: r1((d.precipitation_probability || [])[i])
    }));
    const result = { ok: days.length > 0, days };
    const toKmh = value => r1(value) === null ? null : r1(Number(value) * 3.6);
    if (includeCurrent || includeHourly) Object.assign(result, { timezone: r.timezone || 'Asia/Shanghai', source: 'Open-Meteo', fetchedAt: Date.now() });
    if (includeCurrent) {
      const current = r.current;
      result.current = current && typeof current.time === 'string' ? { time: current.time, temperatureC: r1(current.temperature_2m), apparentTemperatureC: r1(current.apparent_temperature), weatherCode: r1(current.weather_code), isDay: current.is_day === 0 ? false : current.is_day === 1 ? true : null, windKmh: toKmh(current.wind_speed_10m) } : null;
    }
    if (placeTask) { result.place = await placeTask; if (!result.place && lastPlaceIssue) result.placeIssue = lastPlaceIssue; }
    if (includeHourly) {
      const hourly = r.hourly || {};
      result.hourly = (hourly.time || []).slice(0, 24).map((time, index) => {
        const field = name => (hourly[name] || [])[index];
        return { time, temperatureC: r1(field('temperature_2m')), humidityPct: r1(field('relative_humidity_2m')), windKmh: toKmh(field('wind_speed_10m')), windDirectionDeg: r1(field('wind_direction_10m')), precipProbabilityPct: r1(field('precipitation_probability')), precipMm: r1(field('precipitation')), weatherCode: r1(field('weather_code')) };
      });
    }
    return await trace(result, null);
  } catch (e) {
    // 天气失败不影响已查到的地名：地名结果照常带回，原因分开记
    const place = placeTask ? await placeTask.catch(() => null) : null;
    return await trace({ ok: false, reason: e.code || 'upstream', days: [], ...(placeTask ? { place, ...(lastPlaceIssue ? { placeIssue: lastPlaceIssue } : {}) } : {}) }, e);
  }
};

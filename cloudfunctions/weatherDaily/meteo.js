// Open-Meteo 抓取（零依赖，Node 内置 https）
const https = require('https');
const { upstreamPosition } = require('./weather-position');

const DAILY = 'temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max';

// WMO weathercode → 中文天气短语（订阅消息 phrase 字段限 5 字）
const WX_CODES = [
  [0, '晴'], [1, '多云'], [2, '多云'], [3, '阴'],
  [45, '雾'], [48, '雾'],
  [51, '毛毛雨'], [53, '毛毛雨'], [55, '毛毛雨'], [56, '冻雨'], [57, '冻雨'],
  [61, '小雨'], [63, '中雨'], [65, '大雨'], [66, '冻雨'], [67, '冻雨'],
  [71, '小雪'], [73, '中雪'], [75, '大雪'], [77, '雪'],
  [80, '阵雨'], [81, '阵雨'], [82, '暴雨'],
  [85, '阵雪'], [86, '阵雪'],
  [95, '雷雨'], [96, '雷雨'], [99, '雷雨']
];
function wxText(code) {
  const hit = WX_CODES.find(x => x[0] === code);
  return hit ? hit[1] : '多云';
}

function getJSON(url) {
  return new Promise((resolve, reject) => {
    let timer;
    const done = (error, value) => { clearTimeout(timer); if (error) reject(error); else resolve(value); };
    const req = https.get(url, res => {
      const chunks = [];
      res.on('error', done);
      res.on('aborted', () => done(new Error('upstream response aborted')));
      res.on('data', c => { chunks.push(c); });
      res.on('end', () => {
        if (res.statusCode !== 200) return done(new Error('upstream status ' + res.statusCode));
        try { done(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { done(e); }
      });
    }).on('error', done);
    timer = setTimeout(() => req.destroy(new Error('timeout')), 8000);
  });
}

function round1(n) { return n !== null && n !== undefined && n !== '' && Number.isFinite(+n) ? Math.round(+n * 10) / 10 : null; }

function pad(n) { return n < 10 ? '0' + n : '' + n; }
function fmtDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function today() { return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); }
function addDays(s, n) {
  const p = s.split('-');
  const d = new Date(+p[0], +p[1] - 1, +p[2]);
  d.setDate(d.getDate() + n);
  return fmtDate(d);
}

// 拉取 [start, end] 的逐日均温/降雨，返回 { 'YYYY-MM-DD': {t, p} }
async function fetchRange(lat, lng, start, end, coordinateSystem) {
  ({ lat, lng } = upstreamPosition(lat, lng, coordinateSystem));
  const t = today();
  if (end > t) end = t;
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat +
    '&longitude=' + lng + '&daily=' + DAILY + '&timezone=Asia%2FShanghai&wind_speed_unit=ms' +
    '&past_days=31&forecast_days=1';
  const r = await getJSON(url);
  const daily = r.daily || {};
  const out = {};
  (daily.time || []).forEach((d, i) => {
    if (d < start || d > end) return;
    const temp = (daily.temperature_2m_mean || [])[i];
    out[d] = { t: round1(temp), p: round1((daily.precipitation_sum || [])[i]) };
    const tmax = (daily.temperature_2m_max || [])[i], tmin = (daily.temperature_2m_min || [])[i];
    if (tmax !== null && tmax !== undefined) out[d].tmax = round1(tmax);
    if (tmin !== null && tmin !== undefined) out[d].tmin = round1(tmin);
    const w = (daily.wind_speed_10m_max || [])[i];
    if (w !== null && w !== undefined) out[d].wind = round1(w);
  });
  return out;
}

module.exports = { fetchRange, today, addDays };

// 未来 N 天逐日预报（订阅消息推送 + 灾害预警用）：最高/最低温、降雨、风、天气现象
async function fetchForecast(lat, lng, days, coordinateSystem) {
  ({ lat, lng } = upstreamPosition(lat, lng, coordinateSystem));
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat +
    '&longitude=' + lng + '&daily=temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,weathercode' +
    '&timezone=Asia%2FShanghai&wind_speed_unit=ms&forecast_days=' + (days || 10);
  const r = await getJSON(url);
  const d = r.daily || {};
  return (d.time || []).map((date, i) => ({
    date,
    t: round1(d.temperature_2m_mean[i]),
    tmin: round1(d.temperature_2m_min[i]),
    tmax: round1(d.temperature_2m_max[i]),
    p: round1((d.precipitation_sum || [])[i]),
    wind: round1((d.wind_speed_10m_max || [])[i]),
    wx: wxText((d.weathercode || [])[i])
  }));
}

module.exports.fetchForecast = fetchForecast;
module.exports.wxText = wxText;

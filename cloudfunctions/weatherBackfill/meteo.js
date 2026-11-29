// Open-Meteo archive 抓取（零依赖，Node 内置 https）
//  · 单次请求覆盖任意日期区间，不再按 D−30 拆成 archive + forecast past_days 两次
//  · archive 实测可取到昨日；未来预报不在这里，走 qweather.js
const { upstreamPosition } = require('./weather-position');
const qweather = require('./qweather');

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

function toMap(daily) {
  const map = {};
  (daily.time || []).forEach((d, i) => {
    const t = (daily.temperature_2m_mean || [])[i];
    const p = (daily.precipitation_sum || [])[i];
    const w = (daily.wind_speed_10m_max || [])[i];
    if (round1(t) === null && round1(p) === null && round1(w) === null) return;
    map[d] = { t: round1(t), p: round1(p) };
    const tmax = (daily.temperature_2m_max || [])[i], tmin = (daily.temperature_2m_min || [])[i];
    if (tmax !== null && tmax !== undefined) map[d].tmax = round1(tmax);
    if (tmin !== null && tmin !== undefined) map[d].tmin = round1(tmin);
    if (w !== null && w !== undefined) map[d].wind = round1(w);
  });
  return map;
}

// 拉取 [start, end] 的逐日均温/降雨，返回 { 'YYYY-MM-DD': {t, p} }
// 和风时光机只保留最近 10 天（不含今天），历史窗口被硬性截断在这里。
const HISTORY_DAYS = 10;

// 拉取 [start, end] 的逐日天气，返回 { 'YYYY-MM-DD': {t, p, tmax, tmin, wind} }
async function fetchRange(lat, lng, start, end, coordinateSystem) {
  ({ lat, lng } = upstreamPosition(lat, lng, coordinateSystem));
  const t = today();
  const yesterday = addDays(t, -1);
  if (end > yesterday) end = yesterday;
  const earliest = addDays(t, -HISTORY_DAYS);
  if (start < earliest) start = earliest;
  if (start > end) return {};
  const dates = [];
  for (let d = new Date(start + 'T00:00Z'); d <= new Date(end + 'T00:00Z'); d = new Date(d.getTime() + 86400000)) dates.push(d.toISOString().slice(0, 10));
  return qweather.history(lat, lng, dates);
}

module.exports = { fetchRange, today, addDays, toMap };

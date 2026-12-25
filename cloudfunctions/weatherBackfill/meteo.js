// 历史天气抓取（零依赖）：走和风天气时光机 v7，保留最近 10 天（不含今天）。
const { upstreamPosition } = require('./weather-position');
const qweather = require('./qweather');

function pad(n) { return n < 10 ? '0' + n : '' + n; }
function fmtDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function today() { return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); }
function addDays(s, n) {
  const p = s.split('-');
  const d = new Date(+p[0], +p[1] - 1, +p[2]);
  d.setDate(d.getDate() + n);
  return fmtDate(d);
}

// 和风时光机只保留最近 10 天（不含今天），历史窗口被硬性截断在这里。
const HISTORY_DAYS = 10;

// 拉取 [start, end] 的逐日天气，返回 { 'YYYY-MM-DD': {t, p, tmax, tmin, wind, provider} }
async function fetchRange(lat, lng, start, end, coordinateSystem, options) {
  ({ lat, lng } = upstreamPosition(lat, lng, coordinateSystem));
  const t = (options && options.today) || today();
  const yesterday = addDays(t, -1);
  if (end > yesterday) end = yesterday;
  const earliest = addDays(t, -HISTORY_DAYS);
  if (start < earliest) start = earliest;
  if (start > end) return {};
  const dates = [];
  for (let d = new Date(start + 'T00:00Z'); d <= new Date(end + 'T00:00Z'); d = new Date(d.getTime() + 86400000)) dates.push(d.toISOString().slice(0, 10));
  return qweather.history(lat, lng, dates);
}

module.exports = { fetchRange, today, addDays };

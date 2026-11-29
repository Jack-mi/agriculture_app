// 天气抓取（零依赖）：历史与昨日走 Open-Meteo archive，未来预报走和风天气 v1。
// archive 单次请求即可覆盖任意区间，不再用 past_days 拉整月。
const { upstreamPosition } = require('./weather-position');
const qweather = require('./qweather');

// WMO 天气代码 → 中文短语（订阅消息 phrase 限 5 字）；和风码已在 qweather.js 归一化成 WMO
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
  const hit = WX_CODES.find(item => item[0] === code);
  return hit ? hit[1] : '多云';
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

module.exports = { fetchRange, today, addDays };

// 未来 N 天逐日预报（订阅消息推送 + 灾害预警用）：最高/最低温、降雨、风、天气现象
async function fetchForecast(lat, lng, days, coordinateSystem) {
  ({ lat, lng } = upstreamPosition(lat, lng, coordinateSystem));
  const list = await qweather.daily(lat, lng, days || 10);
  return list.map(day => Object.assign({}, day, { wx: wxText(day.weatherCode) }));
}

module.exports.fetchForecast = fetchForecast;
module.exports.wxText = wxText;

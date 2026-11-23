// Open-Meteo 抓取（零依赖，Node 内置 https）
//  · 近 31 天：forecast 接口 past_days（实况，当天即有）
//  · 更早日期：archive 历史接口（ERA5 再分析，约有 5 天延迟）
const https = require('https');
const { upstreamPosition } = require('./weather-position');

const DAILY = 'temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max';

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
async function fetchRange(lat, lng, start, end, coordinateSystem) {
  ({ lat, lng } = upstreamPosition(lat, lng, coordinateSystem));
  const t = today();
  if (end > t) end = t;
  const merged = {};
  const recentStart = addDays(t, -30);
  const tasks = [];
  const failures = [];

  if (start < recentStart) {
    const oldEnd = end < recentStart ? end : addDays(recentStart, -1);
    const url = 'https://archive-api.open-meteo.com/v1/archive?latitude=' + lat +
      '&longitude=' + lng + '&daily=' + DAILY + '&timezone=Asia%2FShanghai&wind_speed_unit=ms' +
      '&start_date=' + start + '&end_date=' + oldEnd;
    tasks.push(getJSON(url).then(r => Object.assign(merged, toMap(r.daily || {}))).catch(error => failures.push(error)));
  }
  if (end >= recentStart) {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat +
      '&longitude=' + lng + '&daily=' + DAILY + '&timezone=Asia%2FShanghai&wind_speed_unit=ms' +
      '&past_days=31&forecast_days=1';
    tasks.push(getJSON(url).then(r => {
      const m = toMap(r.daily || {});
      Object.keys(m).forEach(k => { if (k <= t && k >= start) merged[k] = m[k]; });
    }).catch(error => failures.push(error)));
  }
  await Promise.all(tasks);
  const out = {};
  Object.keys(merged).forEach(k => { if (k >= start && k <= end) out[k] = merged[k]; });
  if (failures.length) throw failures[0];
  return out;
}

module.exports = { fetchRange, today, addDays, toMap };

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function load(file, replacements = {}, globals = {}, expose = '') {
  const filename = path.join(root, file);
  const fallback = createRequire(filename);
  const module = { exports: {} };
  vm.runInNewContext(readFileSync(filename, 'utf8') + '\n' + expose, {
    module, exports: module.exports, require: name => replacements[name] ?? fallback(name),
    Date, URLSearchParams, Buffer, console, process, setTimeout, clearTimeout, ...globals
  }, { filename });
  return module.exports;
}

const plain = value => JSON.parse(JSON.stringify(value));

function fixedDate(instant) {
  return class extends Date {
    constructor(...args) { super(...(args.length ? args : [instant])); }
    static now() { return Date.parse(instant); }
  };
}

async function routing() {
  const position = { lat: 35.5666666, lng: 116.85, coordinateSystem: 'gcj02' };
  const clock = { Date: fixedDate('2026-11-22T05:00:00+08:00') };
  const requests = [];
  const days = ['2026-10-21', '2026-10-22', '2026-10-23', '2026-11-22', '2026-11-23'];
  const https = { get(url, callback) {
    const query = new URL(url);
    requests.push({ host: query.hostname, ...Object.fromEntries(query.searchParams) });
    const request = new EventEmitter();
    queueMicrotask(() => {
      const response = new EventEmitter();
      response.statusCode = 200;
      callback(response);
      const time = query.hostname.startsWith('archive') ? days.slice(0, 2) : days.slice(2);
      response.emit('data', Buffer.from(JSON.stringify({ daily: { time, temperature_2m_mean: time.map(() => -1), temperature_2m_min: time.map(() => -3), temperature_2m_max: time.map(() => 1), precipitation_sum: time.map((_, index) => index ? 0 : null), wind_speed_10m_max: time.map(() => 4), weathercode: time.map(() => 0) } })));
      response.emit('end');
    });
    return request;
  } };
  const cloud = { init() {}, getWXContext: () => ({ OPENID: 'fixture' }), database: () => ({ collection: () => ({ where: () => ({ limit: () => ({ get: async () => ({ data: [{ ...position, _openid: 'fixture' }] }) }) }) }) }) };
  const auth = { verify: async () => {}, read: async () => ({ ...position, _openid: 'fixture' }) };
  const forecast = load('cloudfunctions/weatherForecast/index.js', { https, 'wx-server-sdk': cloud, './auth': auth }, clock);
  const backfill = load('cloudfunctions/weatherBackfill/meteo.js', { https }, clock);
  const daily = load('cloudfunctions/weatherDaily/meteo.js', { https }, clock);
  const routes = {};
  async function capture(label, run) {
    const start = requests.length;
    const result = await run();
    routes[label] = requests.slice(start);
    assert.ok(routes[label].length);
    return result;
  }
  const history = await capture('backfill', () => backfill.fetchRange(position.lat, position.lng, '2026-10-21', '2026-11-23', 'gcj02'));
  const recent = await capture('dailyHistory', () => daily.fetchRange(position.lat, position.lng, '2026-11-22', '2026-11-23', 'gcj02'));
  await capture('dailyAlerts', () => daily.fetchForecast(position.lat, position.lng, 10, 'gcj02'));
  const publicForecast = data => forecast.main({ mode: 'current_location', ...data });
  const wx = { getStorageSync: () => undefined, setStorageSync() {}, cloud: { callFunction: async ({ data }) => ({ result: await forecast.main(data) }) } };
  const advisor = load('miniprogram/utils/advisor.js', { './auth.js': { requireSession: () => ({}), check() {} } }, { wx });
  await capture('clientAdvisor', () => advisor.fetchForecast({ id: 'fixture', ...position }, true));
  await capture('homepageGcj', () => publicForecast({ ...position, coordinateSystem: 'gcj02' }));
  await capture('homepageWgs', () => publicForecast({ ...position, coordinateSystem: 'wgs84' }));
  await capture('plotHourly', () => forecast.main({ plotId: 'fixture', includeHourly: true }));
  const agent = load('cloudfunctions/advisorAgent/index.js', {
    https, 'wx-server-sdk': cloud, './records': { createRecords: () => ({}) },
    './scope': { rangeSnapshot: () => ({}), freeze: async () => ({ filter: {} }), restricted: () => false }
  }, clock, "exports.probe = () => sessionContext.run({ event: {} }, () => implRaw('fixture', 'weather_forecast', { plotId: 'fixture' }, []));");
  await capture('advisorAgent', agent.probe);
  assert.deepEqual(Object.keys(history).sort(), days.slice(0, 4));
  assert.deepEqual(plain(history['2026-10-23']), { t: -1, p: null, wind: 4 });
  assert.equal(history['2026-11-22'].p, 0);
  assert.deepEqual(Object.keys(recent), ['2026-11-22']);
  assert.equal(routes.backfill[0].end_date, '2026-10-22');
  assert.equal(routes.backfill[1].past_days, '31');
  for (const route of requests) {
    assert.equal(route.timezone, 'Asia/Shanghai');
    assert.equal(route.wind_speed_unit, 'ms');
  }
  const positionTools = load('cloudfunctions/weatherForecast/weather-position.js');
  const corrected = positionTools.upstreamPosition(position.lat, position.lng, 'gcj02');
  for (const name of ['backfill','dailyHistory','dailyAlerts','clientAdvisor','homepageGcj','plotHourly','advisorAgent']) assert.equal(+routes[name][0].longitude, corrected.lng);
  assert.equal(+routes.homepageWgs[0].longitude, position.lng);
  const timezoneCases = ['2026-11-21T23:59:59+08:00', '2026-11-22T00:00:00+08:00'].map(instant => load('cloudfunctions/weatherBackfill/meteo.js', { https }, { Date: fixedDate(instant) }).today());
  assert.deepEqual(timezoneCases, ['2026-11-21','2026-11-22']);
  const dailyEntry = load('cloudfunctions/weatherDaily/index.js', { 'wx-server-sdk': cloud }, clock, 'exports.weatherCard = buildWeather; exports.checkAlerts = evalAlerts;');
  const pushMissing = dailyEntry.weatherCard('2026-11-22', {}, { tmin: 0, tmax: 8, p: null, wx: '' }).thing6.value;
  const brokenRain = ['2026-11-23', '2026-11-25', '2026-11-26'].map(date => ({ date, p: 11 }));
  const pushGap = dailyEntry.checkAlerts(brokenRain, '2026-11-22').find(item => item.type === 'rain');
  assert.equal(pushMissing, '雨量缺测');
  assert.equal(pushGap, undefined);
  const store = { seasons: { endDate: () => '2026-10-23' }, weather: { ofPlot: () => ({ '2026-10-21': { t: 99, p: 99 }, '2026-10-22': { t: -2, p: null }, '2026-10-23': { t: null, p: 0 }, '2026-10-24': { t: 99, p: 99 } }) } };
  const stats = load('miniprogram/utils/stats.js', { './store.js': store });
  const season = stats.weatherSeries({ sowDate: '2026-10-22', plotId: 'fixture' });
  assert.deepEqual(plain(season.rows.map(row => [row.date, row.t, row.p])), [['2026-10-22', -2, null], ['2026-10-23', null, 0]]);
  assert.equal(season.gdd, -2);
  assert.equal(season.temperatureMissing, 1);
  assert.equal(season.rainMissing, 1);
  const points = [{ id: 'yanzhou', ...position }, { id: 'fuyang', lat: 32.8666666, lng: 115.7333333 }, { id: 'xuzhou', lat: 34.2833333, lng: 117.15 }, ...Array.from({ length: 14 }, (_, index) => ({ id: 'edge-' + index, lat: 35.52 + index * 0.008, lng: 116.82 + index * 0.006 }))];
  return { position, corrected, timezoneCases, history, recent, routes, season, pushMissing, pushGap, points: points.map(point => {
    const first = positionTools.upstreamPosition(point.lat, point.lng, 'gcj02');
    const offset = { lat: 2 * point.lat - first.lat, lng: 2 * point.lng - first.lng };
    const inverse = positionTools.upstreamPosition(offset.lat, offset.lng, 'gcj02');
    assert.ok(Math.hypot(inverse.lat - point.lat, inverse.lng - point.lng) < 0.0001);
    return { ...point, wxLike: offset, inverse };
  }) };
}

function replay(cases) {
  let day;
  let current;
  const U = { ...require('../miniprogram/utils/util'), today: () => day };
  const store = {
    plots: { get: () => ({}) }, logs: { bySeason: () => [] }, memory: { suppressed: () => Boolean(current.suppressed) },
    tasks: { get: () => current.taskState || null, bySeason: () => [], putMany: tasks => tasks }
  };
  const stage = () => ({ stage: { key: current.stage || 'mature' }, gdd: 1800 });
  const advisor = load('miniprogram/utils/advisor.js', { './util.js': U, './store.js': store, './growth.js': { current: stage } });
  const { RULES } = require('../miniprogram/utils/rules');
  const { dayGdd } = require('../miniprogram/utils/growth');
  const casesOut = cases.map(entry => {
    if (entry.gdd) return entry.gdd.map(value => dayGdd(entry.crop, value));
    current = entry;
    day = current.day;
    const alerts = advisor.alertsOf(entry.days);
    const rain = alerts.find(alert => alert.type === 'rain');
    const task = RULES.find(rule => rule.key === 'wheat.harvest').test({ U, st: stage(), alerts });
    const tasks = advisor.refreshSeason({ id: 'fixture', plotId: 'fixture', crop: 'wheat', status: current.seasonState || 'growing', sowDate: '2025-10-01' }, entry.days);
    const saved = tasks && tasks.find(task => task.key === 'wheat.harvest');
    return { rain: rain || null, task: task && { title: task.title, due: task.due, level: task.level }, wouldSave: saved || null };
  });
  return casesOut;
}

if (process.argv[2] === 'rules') process.stdout.write(JSON.stringify(replay(JSON.parse(readFileSync(0, 'utf8')))));
else routing().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(error); process.exitCode = 1; });

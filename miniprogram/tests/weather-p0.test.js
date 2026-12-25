const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

const positionFiles = [
  'miniprogram/utils/weather-position.js',
  'cloudfunctions/weatherForecast/weather-position.js',
  'cloudfunctions/weatherDaily/weather-position.js',
  'cloudfunctions/weatherBackfill/weather-position.js',
  'cloudfunctions/advisorAgent/weather-position.js',
];

test('all weather entry points share one coordinate conversion and explicitly degrade unknown sources', () => {
  const source = fs.readFileSync(path.join(__dirname, '../..', positionFiles[0]), 'utf8');
  for (const relative of positionFiles) {
    assert.equal(fs.readFileSync(path.join(__dirname, '../..', relative), 'utf8'), source, relative);
    const position = require(path.join(__dirname, '../..', relative));
    assert.deepEqual(position.upstreamPosition(31, 121, 'wgs84'), { lat: 31, lng: 121 });
    const converted = position.upstreamPosition(39.908823, 116.39747, 'gcj02');
    assert.ok(Math.abs(converted.lat - 39.90742) < 0.0002);
    assert.ok(Math.abs(converted.lng - 116.39123) < 0.0002);
    assert.throws(() => position.upstreamPosition(31, 121, 'unknown'), error => error.code === 'coordinate_unverified');
    assert.throws(() => position.upstreamPosition(31, 121), error => error.code === 'coordinate_unverified');
    assert.equal(position.coordinateSystemForPlot({ locationSource: 'user_selected' }), 'gcj02');
    assert.equal(position.coordinateSystemForPlot({}), 'unknown');
  }
});

function meteoFixture(relative, body = {}) {
  const urls = [];
  const calls = [];
  const filename = path.join(__dirname, '../../cloudfunctions', relative);
  const nativeRequire = createRequire(filename);
  const fixedNow = new Date('2026-12-02T04:00:00Z').getTime();
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fixedNow])); }
    static now() { return fixedNow; }
  }
  const https = { get(url, callback) {
    urls.push(url);
    const req = new EventEmitter();
    process.nextTick(() => {
      const res = new EventEmitter();
      res.statusCode = 200;
      callback(res);
      res.emit('data', Buffer.from(JSON.stringify(body)));
      res.emit('end');
    });
    return req;
  } };
  const qweather = {
    daily: async (lat, lng, days) => { calls.push({ lat, lng, days }); return body.qweather || []; },
    history: async (lat, lng, dates) => { calls.push({ lat, lng, dates }); if (body.historyError) throw body.historyError; return body.history || {}; }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, exports: module.exports,
    require: name => name === './weather-position' ? nativeRequire(name) : name === './qweather' ? qweather : https,
    Buffer, setTimeout, clearTimeout, Date: FixedDate, Promise,
  });
  return { meteo: module.exports, urls, calls };
}

test('backfill and scheduled weather convert GCJ-02 once, preserve WGS84 and block unknown coordinates before HTTP', async () => {
  const history = { '2026-11-22': { t: 12, p: 0, tmax: 15, tmin: 8, wind: 2 } };
  for (const relative of ['weatherBackfill/meteo.js', 'weatherDaily/meteo.js']) {
    const wgs = meteoFixture(relative, { history });
    assert.equal(JSON.stringify(await wgs.meteo.fetchRange(31, 121, '2026-11-22', '2026-11-22', 'wgs84')), JSON.stringify(history));
    assert.equal(JSON.stringify(wgs.calls[0]), JSON.stringify({ lat: 31, lng: 121, dates: ['2026-11-22'] }));
    const gcj = meteoFixture(relative, { history });
    await gcj.meteo.fetchRange(39.908823, 116.39747, '2026-11-22', '2026-11-22', 'gcj02');
    assert.ok(Math.abs(gcj.calls[0].lat - 39.90742) < 0.0002);
    assert.ok(Math.abs(gcj.calls[0].lng - 116.39123) < 0.0002);
    await assert.rejects(gcj.meteo.fetchRange(31, 121, '2026-11-22', '2026-11-22', 'unknown'), error => error.code === 'coordinate_unverified');
    assert.equal(gcj.calls.length, 1);
    // 超过 10 天的日期不再回补，请求里只会带窗口内的日期
    const clamped = meteoFixture(relative, { history });
    await clamped.meteo.fetchRange(31, 121, '2026-10-01', '2026-11-28', 'wgs84');
    assert.ok(clamped.calls[0].dates.length <= 10);
    assert.ok(clamped.calls[0].dates.every(date => date >= '2026-11-19'));
  }
  const forecast = meteoFixture('weatherDaily/meteo.js', { qweather: [{ date: '2026-11-29', t: 3, tmax: 9.5, tmin: -0.6, p: 0, wind: 1, weatherCode: 61 }] });
  await forecast.meteo.fetchForecast(31, 121, 10, 'wgs84');
  assert.deepEqual(forecast.calls, [{ lat: 31, lng: 121, days: 10 }]);
  assert.equal(forecast.urls.length, 0);
  assert.equal(forecast.meteo.wxText(1), '多云');
  assert.equal(forecast.meteo.wxText(9999), '多云');
  await assert.rejects(forecast.meteo.fetchForecast(31, 121, 10, 'unknown'), error => error.code === 'coordinate_unverified');
  assert.equal(forecast.calls.length, 1);
});

function dailyRules() {
  const filename = path.join(__dirname, '../../cloudfunctions/weatherDaily/index.js');
  const nativeRequire = createRequire(filename);
  const module = { exports: {} };
  const cloud = { init() {}, database: () => ({ command: {} }), getWXContext: () => ({}) };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.rules = { evalAlerts, buildWeather };', {
    module, exports: module.exports,
    require: name => name === 'wx-server-sdk' ? cloud : name === './auth' ? {} : nativeRequire(name),
    Buffer, console, setTimeout, clearTimeout, Date, Promise,
  });
  return module.exports.rules;
}

test('client and cloud rain alerts require adjacent calendar dates and preserve the independent storm rule', () => {
  const mem = {};
  global.wx = { getStorageSync: key => mem[key], setStorageSync: (key, value) => { mem[key] = value; } };
  global.getApp = () => null;
  require('./account-test-db').authenticate();
  const advisor = require('../utils/advisor');
  const U = require('../utils/util');
  const today = U.today();
  const date = offset => U.addDays(today, offset);
  const cloud = dailyRules();
  const rows = offsets => offsets.map(([offset, p]) => ({ date: date(offset), p, t: 15, tmin: 10, tmax: 20, wind: 2 }));
  for (const alerts of [advisor.alertsOf, days => cloud.evalAlerts(days, today)]) {
    assert.equal(alerts(rows([[2, 11], [4, 11], [5, 11]])).some(item => item.type === 'rain'), false);
    assert.equal(alerts(rows([[2, 11], [3, null], [4, 11], [5, 11]])).some(item => item.type === 'rain'), false);
    const consecutive = alerts(rows([[2, 11], [3, 11], [4, 11]])).find(item => item.type === 'rain');
    assert.ok(consecutive);
    if (consecutive.sum !== undefined) assert.equal(consecutive.sum, 33);
    else assert.match(consecutive.text, /33mm/);
    const storm = alerts(rows([[2, 50], [4, 11], [5, 11]])).find(item => item.type === 'rain');
    assert.ok(storm);
    if (storm.sum !== undefined) assert.equal(storm.sum, 50);
    else assert.match(storm.text, /50mm/);
  }
});

test('subscription weather distinguishes missing, invalid, zero and known light rain', () => {
  const { buildWeather } = dailyRules();
  const plot = { name: '东地' };
  const base = { tmin: 1, tmax: 5, wx: '晴' };
  for (const p of [null, undefined, '', NaN, Infinity, -1]) {
    assert.equal(buildWeather('2026-11-23', plot, { ...base, p }).thing6.value, '雨量缺测');
  }
  assert.equal(buildWeather('2026-11-23', plot, { ...base, p: 0 }).thing6.value, '无降雨');
  assert.equal(buildWeather('2026-11-23', plot, { ...base, p: 0.2 }).thing6.value, '约0.2毫米');
  assert.equal(buildWeather('2026-11-23', plot, { ...base, p: 5 }).thing6.value, '约5毫米');
});

test('history weather keeps nullable high and low temperatures without inventing values', () => {
  const qweather = require('../../cloudfunctions/weatherForecast/qweather');
  const full = qweather.mapDay({
    forecastStartTime: '2026-11-22T00:00+08:00',
    temperatureAvg: { value: 10 },
    temperatureMax: { value: 15 },
    temperatureMin: { value: 5 },
    daytime: { precipitation: { amount: { value: 0 } } },
    nighttime: { precipitation: { amount: { value: 0 } } }
  });
  assert.equal(full.tmax, 15);
  assert.equal(full.tmin, 5);
  assert.equal(full.p, 0);
  const sparse = qweather.mapDay({
    forecastStartTime: '2026-11-23T00:00+08:00',
    temperatureAvg: { value: 11 }
  });
  assert.equal(sparse.tmax, null);
  assert.equal(sparse.tmin, null);
  assert.equal(sparse.p, null);
});

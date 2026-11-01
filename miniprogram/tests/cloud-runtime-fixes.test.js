const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createDatabase } = require('./ai-records-db');

function load(filename, requireMock, extra = {}, suffix = '') {
  const module = { exports: {} };
  const context = Object.assign({ module, exports: module.exports, require: requireMock, Buffer, console, setTimeout, clearTimeout }, extra);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../cloudfunctions', filename), 'utf8') + suffix, context);
  return module.exports;
}
function weatherFixture(map) {
  const db = createDatabase();
  const transaction = db.runTransaction.bind(db);
  db.runTransaction = callback => transaction(txn => callback({ collection: name => ({ doc: id => txn.collection(name).doc(id) }) }));
  const cloud = { init() {}, getWXContext: () => ({ OPENID: 'one' }), database: () => db };
  const weather = load('weatherBackfill/index.js', name => name === 'wx-server-sdk' ? cloud : { fetchRange: async () => map });
  return { db, main: weather.main, event: { plotId: 'p1', start: '2026-10-29', end: '2026-10-30', expectedOpenid: 'one' } };
}

test('weather transactions use doc only, preserve manual values and report actual writes', async () => {
  const fixture = weatherFixture({ '2026-10-29': { t: 20, p: 1 }, '2026-10-30': { t: 21, p: 2 } });
  await fixture.db.collection('plots').doc('p1').set({ data: { _openid: 'one', lat: 30, lng: 120 } });
  await fixture.db.collection('weather').doc('p1@2026-10-29').set({ data: { _openid: 'one', src: 'manual', t: 99, p: 5 } });
  const result = await fixture.main(fixture.event);
  assert.equal(result.ok, true);
  assert.equal(result.added, 1);
  assert.equal(result.map['2026-10-29'].t, 99);
  assert.equal(result.map['2026-10-29'].src, 'manual');
  assert.equal(fixture.db.dump('weather').length, 2);
  assert.equal((await fixture.main(fixture.event)).added, 0);
});

test('weather rejects invalid dates and foreign accounts; partial writes are never false success', async () => {
  const fixture = weatherFixture({ '2026-10-29': { t: 20, p: 1 }, '2026-10-30': { t: 21, p: 2 } });
  await fixture.db.collection('plots').doc('p1').set({ data: { _openid: 'two', lat: 30, lng: 120 } });
  assert.equal((await fixture.main(fixture.event)).reason, 'forbidden');
  assert.equal((await fixture.main(Object.assign({}, fixture.event, { expectedOpenid: 'two' }))).reason, 'account_changed');
  assert.equal((await fixture.main(Object.assign({}, fixture.event, { start: '2026-02-30' }))).reason, 'badargs');
  await fixture.db.collection('plots').doc('p1').set({ data: { _openid: 'one', lat: 30, lng: 120 } });
  const transaction = fixture.db.runTransaction;
  let calls = 0;
  fixture.db.runTransaction = callback => ++calls === 2 ? Promise.reject(new Error('write failed')) : transaction(callback);
  const result = await fixture.main(fixture.event);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'storage');
  assert.equal(result.added, 1);
  assert.deepEqual(Object.keys(result.map), ['2026-10-29']);
});

test('scheduled weather preserves manual records and never counts failed writes', async () => {
  const db = createDatabase();
  await db.collection('seasons').doc('s1').set({ data: { status: 'growing', plotId: 'p1' } });
  await db.collection('plots').doc('p1').set({ data: { _openid: 'one', lat: 30, lng: 120 } });
  await db.collection('weather').doc('p1@2026-10-30').set({ data: { _openid: 'one', src: 'manual', t: 99, p: 5 } });
  const cloud = { init() {}, database: () => db };
  const meteo = { today: () => '2026-10-31', addDays: (day, n) => n === -1 ? '2026-10-30' : '2026-11-01', fetchRange: async () => ({ '2026-10-30': { t: 20, p: 1 } }) };
  const daily = load('weatherDaily/index.js', name => name === 'wx-server-sdk' ? cloud : name === './meteo.js' ? meteo : require(name));
  const manual = await daily.main();
  assert.equal(manual.ok, true);
  assert.equal(manual.updated, 0);
  assert.equal(db.dump('weather')[0].t, 99);
  db.runTransaction = async () => { throw new Error('write failed'); };
  const failed = await daily.main();
  assert.equal(failed.ok, false);
  assert.equal(failed.updated, 0);
  assert.equal(failed.failed, 1);
});

test('AI HTTP requests share a wall-clock deadline even with streaming response activity', async () => {
  let clock = 1000;
  let timer;
  let destroyed = false;
  let requests = 0;
  const https = {
    request(url, options, callback) {
      requests++;
      const req = new EventEmitter();
      req.write = () => {};
      req.end = () => callback(new EventEmitter());
      req.destroy = error => { destroyed = true; req.emit('error', error); };
      return req;
    }
  };
  const cloud = { init() {}, database: () => ({ command: {} }) };
  const agent = load('advisorAgent/index.js', name => {
    if (name === 'wx-server-sdk') return cloud;
    if (name === 'https') return https;
    if (name === './records') return { createRecords: () => ({}) };
    return require(path.join(__dirname, '../../cloudfunctions/advisorAgent', name));
  }, {
    Date: { now: () => clock },
    setTimeout(callback, delay) { timer = { callback, delay }; return timer; },
    clearTimeout() {}
  }, '\nexports.callDS = callDS;');
  const pending = agent.callDS({ apiKey: 'fixture', deadlineAt: 5500 }, [], []);
  assert.equal(timer.delay, 4500);
  timer.callback();
  await assert.rejects(pending, /timeout/);
  assert.equal(destroyed, true);
  clock = 5501;
  await assert.rejects(agent.callDS({ apiKey: 'fixture', deadlineAt: 5500 }, [], []), /timeout/);
  assert.equal(requests, 1);
});

test('Open-Meteo timeout cancels request and HTTP failures are surfaced', async () => {
  let timer;
  let req;
  let respond;
  const meteo = load('weatherBackfill/meteo.js', () => ({ get(url, callback) {
    respond = callback;
    req = new EventEmitter();
    req.destroy = error => req.emit('error', error);
    return req;
  } }), {
    setTimeout(callback, delay) { timer = { callback, delay }; return timer; },
    clearTimeout() {}
  }, '\nmodule.exports.getJSON = getJSON;');
  const pending = meteo.getJSON('https://fixture.invalid');
  assert.equal(timer.delay, 8000);
  timer.callback();
  await assert.rejects(pending, /timeout/);
  const failed = meteo.getJSON('https://fixture.invalid');
  const response = new EventEmitter();
  response.statusCode = 503;
  respond(response);
  response.emit('end');
  await assert.rejects(failed, /503/);
});

test('partial upstream failure cannot mark a whole weather range successful', async () => {
  const meteo = load('weatherBackfill/meteo.js', () => ({ get(url, callback) {
    const req = new EventEmitter();
    process.nextTick(() => {
      if (url.includes('archive-api')) return req.emit('error', new Error('archive unavailable'));
      const res = new EventEmitter();
      res.statusCode = 200;
      callback(res);
      res.emit('data', Buffer.from(JSON.stringify({ daily: { time: ['2026-11-01'], temperature_2m_mean: [20], precipitation_sum: [1] } })));
      res.emit('end');
    });
    return req;
  } }), { Date: class extends Date { static now() { return Date.parse('2026-11-01T12:00:00Z'); } } });
  await assert.rejects(meteo.fetchRange(30, 120, '2026-09-01', '2026-11-01'), /archive unavailable/);
});

test('boot weather failures retry, incomplete maps stay retryable and success is account-scoped', async () => {
  const storage = { guyuji_openid: 'one' };
  const cache = {};
  let calls = 0;
  let response = { ok: true, map: { '2026-10-29': { t: 20, p: 1 } } };
  const store = {
    plots: { get: () => ({ id: 'p1', lat: 30, lng: 120 }) },
    seasons: { endDate: () => '2026-10-30', growing: () => [{ plotId: 'p1', sowDate: '2026-10-29' }] },
    weather: { ofPlot: () => cache, putApi: (id, map) => Object.assign(cache, map) },
    db: () => ({ _owner: storage.guyuji_openid, _sync: { dead: [] } }),
    outbox: () => [], ownershipPending: () => false
  };
  const deps = {
    './util.js': { today: () => '2026-10-30', range: () => ['2026-10-29', '2026-10-30'], addDays: () => '2026-10-29' },
    './store.js': store,
    './sync.js': { status: () => ({ enabled: true }), manuallyLoggedOut: () => false, flush: async () => {} },
    './diagnostics.js': { report() {} }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../utils/weather.js'), 'utf8'), {
    module, require: name => deps[name], wx: {
      getStorageSync: key => storage[key], setStorageSync: (key, value) => { storage[key] = value; },
      cloud: { callFunction: async () => { if (++calls === 1) throw new Error('timeout'); return { result: response }; } }
    }
  });
  const weather = module.exports;
  assert.equal(weather.bootFill(), weather.bootFill());
  await weather.bootFill();
  assert.equal(storage.guyuji_wx_bootdate, undefined);
  assert.equal((await weather.bootFill())[0].ok, false);
  assert.equal(storage.guyuji_wx_bootdate, undefined);
  response = { ok: true, map: { '2026-10-29': { t: 20, p: 1, src: 'api' }, '2026-10-30': { t: 21, p: 2, src: 'api' } } };
  assert.equal((await weather.bootFill())[0].ok, true);
  assert.equal(storage.guyuji_wx_bootdate, 'one:2026-10-30');
  assert.equal(await weather.bootFill(), null);
  storage.guyuji_openid = 'two';
  await weather.bootFill();
  assert.equal(storage.guyuji_wx_bootdate, 'two:2026-10-30');
  assert.equal(calls, 4);
});

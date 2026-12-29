const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { createDatabase } = require('./ai-records-db');

function load(filename, requireMock, extra = {}, suffix = '') {
  const module = { exports: {} };
  const nativeRequire = createRequire(path.join(__dirname, '../../cloudfunctions', filename));
  const context = Object.assign({ module, exports: module.exports, require: name => name === './weather-position' ? nativeRequire(name) : requireMock(name), Buffer, console, setTimeout, clearTimeout }, extra);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../cloudfunctions', filename), 'utf8') + suffix, context);
  return module.exports;
}

test('generated cloud probes compile before any deployment for both modes', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../scripts/cloud-records-probe.js'), 'utf8');
  const template = source.match(/fs\.writeFileSync\(path\.join\(directory, 'index.js'\), (`[\s\S]*?`)\);/);
  assert.ok(template);
  for (const logsOnly of [false, true]) {
    const generated = vm.runInNewContext(template[1], { secret: 'fixture', owners: ['one', 'two'], options: { logsOnly } });
    assert.doesNotThrow(() => new vm.Script(generated));
  }
  assert.ok(source.indexOf("['--check', path.join(directory, 'index.js')]") < source.indexOf("'CreateFunction'"));
  assert.match(source, /typeof response\.ok !== 'boolean'/);
});

function weatherFixture(map) {
  const db = createDatabase();
  const auth = require('../../cloudfunctions/weatherBackfill/auth');
  const sessionToken = 'a'.repeat(64);
  const ready = (async () => {
    await db.collection('users').doc('u1').set({ data: { _openid: 'one', status: 'active' } });
    await db.collection('config').doc('session_' + auth.digest(sessionToken)).set({ data: { _openid: 'one', userId: 'u1', expiresAt: Date.now() + 86400000 } });
  })();
  const transaction = db.runTransaction.bind(db);
  db.runTransaction = callback => transaction(txn => callback({ collection: name => ({ doc: id => txn.collection(name).doc(id) }) }));
  const cloud = { init() {}, getWXContext: () => ({ OPENID: 'one' }), database: () => db };
  const weather = load('weatherBackfill/index.js', name => name === 'wx-server-sdk' ? cloud : name === './auth' ? auth : { fetchRange: async () => map });
  return { db, main: async event => { await ready; return weather.main(event); }, event: { plotId: 'p1', start: '2026-10-29', end: '2026-10-30', expectedOpenid: 'one', sessionToken } };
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

test('multiple weather dates serialize transactions that share account and session fences', async () => {
  const fixture = weatherFixture({ '2026-10-30': { t: 21, p: 2 }, '2026-10-29': { t: 20, p: 1 } });
  await fixture.db.collection('plots').doc('p1').set({ data: { _openid: 'one', lat: 30, lng: 120 } });
  const transaction = fixture.db.runTransaction;
  let active = 0, maximum = 0;
  fixture.db.runTransaction = async callback => {
    active++;
    maximum = Math.max(maximum, active);
    if (active > 1) { active--;throw Object.assign(new Error('shared user fence conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' }); }
    try {
      await new Promise(resolve => setTimeout(resolve, 5));
      return await transaction(callback);
    } finally { active--; }
  };
  const result = await fixture.main(fixture.event);
  assert.equal(result.ok, true);
  assert.equal(result.added, 2);
  assert.equal(maximum, 1);
  assert.deepEqual(Object.keys(result.map), ['2026-10-29', '2026-10-30']);
  assert.equal((await fixture.main(fixture.event)).added, 0);
  assert.equal(fixture.db.dump('weather').length, 2);
});

test('weather retries only transaction conflicts without duplicating writes', async () => {
  const fixture = weatherFixture({ '2026-10-29': { t: 20, p: 1 } });
  fixture.event.end = '2026-10-29';
  await fixture.db.collection('plots').doc('p1').set({ data: { _openid: 'one', lat: 30, lng: 120 } });
  const transaction = fixture.db.runTransaction;
  let calls = 0;
  fixture.db.runTransaction = callback => ++calls === 1
    ? Promise.reject(Object.assign(new Error('conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' }))
    : transaction(callback);
  const result = await fixture.main(fixture.event);
  assert.equal(result.ok, true);
  assert.equal(result.added, 1);
  assert.equal(calls, 2);
  assert.equal(fixture.db.dump('weather').length, 1);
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
  assert.equal(calls, 2);
  assert.equal(result.added, 1);
  assert.deepEqual(Object.keys(result.map), ['2026-10-29']);
});

test('scheduled weather preserves manual records and never counts failed writes', async () => {
  const db = createDatabase();
  await db.collection('users').doc('u1').set({ data: { _openid: 'one', status: 'active' } });
  await db.collection('seasons').doc('s1').set({ data: { status: 'growing', plotId: 'p1' } });
  await db.collection('plots').doc('p1').set({ data: { _openid: 'one', lat: 30, lng: 120 } });
  await db.collection('weather').doc('p1@2026-10-30').set({ data: { _openid: 'one', src: 'manual', t: 99, p: 5 } });
  const cloud = { init() {}, database: () => db, getWXContext: () => ({}) };
  const meteo = { today: () => '2026-10-31', addDays: (day, n) => n === -1 ? '2026-10-30' : '2026-11-01', fetchRange: async () => ({ '2026-10-30': { t: 20, p: 1 } }) };
  const dailyRequire = createRequire(path.join(__dirname, '../../cloudfunctions/weatherDaily/index.js'));
  const daily = load('weatherDaily/index.js', name => name === 'wx-server-sdk' ? cloud : name === './meteo.js' ? meteo : dailyRequire(name));
  const timer = { Type: 'Timer', TriggerName: 'daily0830', Time: new Date().toISOString() };
  assert.equal((await daily.main()).reason, 'noauth');
  const manual = await daily.main(timer);
  assert.equal(manual.ok, true);
  assert.equal(manual.updated, 0);
  assert.equal(db.dump('weather')[0].t, 99);
  db.runTransaction = async () => { throw new Error('write failed'); };
  const failed = await daily.main(timer);
  assert.equal(failed.ok, false);
  assert.equal(failed.updated, 0);
  assert.equal(failed.failed, 1);
  assert.equal(JSON.stringify(failed.diagnostics), JSON.stringify([{ plotId: 'p1', date: '2026-10-30', stage: 'transaction', code: 'unknown' }]));
});

test('scheduled weather diagnostics separate plot upstream and forecast failures without private details', async () => {
  const db = createDatabase();
  await db.collection('users').doc('u1').set({ data: { _openid: 'one', status: 'active', subs: { weather: 1 } } });
  for (const id of ['read', 'upstream', 'forecast']) await db.collection('seasons').doc(id).set({ data: { status: 'growing', plotId: id } });
  await db.collection('plots').doc('upstream').set({ data: { _openid: 'one', lat: 30, lng: 120 } });
  await db.collection('plots').doc('forecast').set({ data: { _openid: 'one', lat: 31, lng: 120 } });
  const cloud = { init() {}, database: () => db, getWXContext: () => ({}) };
  const meteo = {
    today: () => '2026-10-31', addDays: (day, n) => n === -1 ? '2026-10-30' : '2026-11-01',
    fetchRange: async lat => {
      if (lat === 31) return { '2026-10-30': { t: 20, p: 1 } };
      throw Object.assign(new Error('private upstream body'), { code: 'HTTP_503' });
    },
    fetchForecast: async () => { throw Object.assign(new Error('private forecast body'), { code: 'HTTP_504' }); }
  };
  const dailyRequire = createRequire(path.join(__dirname, '../../cloudfunctions/weatherDaily/index.js'));
  const logs = [];
  const daily = load('weatherDaily/index.js', name => name === 'wx-server-sdk' ? cloud : name === './meteo.js' ? meteo : dailyRequire(name), { console: { error: value => logs.push(value) } });
  await db.collection('config').doc('wx_msgs').set({ data: { enabled: true, appid: 'fixture', secret: 'fixture' } });
  const result = await daily.main({ Type: 'Timer', TriggerName: 'daily0830', Time: new Date().toISOString() });
  assert.equal(result.failed, 2);
  assert.equal(JSON.stringify(result.diagnostics), JSON.stringify([
    { plotId: 'read', date: '2026-10-30', stage: 'plot.read', code: 'DOCUMENT_NOT_FOUND' },
    { plotId: 'upstream', date: '2026-10-30', stage: 'upstream', code: 'HTTP_503' },
    { plotId: 'forecast', date: '2026-10-31', stage: 'forecast', code: 'HTTP_504' }
  ]));
  assert.equal(logs.length, 3);
  assert.equal(JSON.stringify(result.diagnostics).includes('private'), false);
  assert.equal(JSON.stringify(result.diagnostics).includes('120'), false);
});

test('subscription delivery defaults off and pages all active users and tasks', async () => {
  const db = createDatabase();
  const sent = [];
  const cloud = { init() {}, database: () => db, getWXContext: () => ({}) };
  const dailyRequire = createRequire(path.join(__dirname, '../../cloudfunctions/weatherDaily/index.js'));
  const daily = load('weatherDaily/index.js', name => name === 'wx-server-sdk' ? cloud : dailyRequire(name), { sent },
    '\nsendPush = async (cfg, owner, kind, data) => { sent.push({ owner, kind, data, state: MINIPROGRAM_STATE }); return { ok: true }; }; exports.pushAll = pushAll;');
  await db.collection('config').doc('wx_msgs').set({ data: { appid: 'fixture', secret: 'fixture' } });
  for (let i = 0; i < 205; i++) {
    const owner = 'user_' + String(i).padStart(3, '0');
    await db.collection('users').doc(owner).set({ data: { _openid: owner, status: 'active', subs: { task: 1 } } });
    await db.collection('tasks').doc(owner).set({ data: { _openid: owner, id: owner, status: 'open', title: 'ordinary', dueStart: '2026-11-02' } });
  }
  for (let i = 0; i < 101; i++) {
    await db.collection('tasks').doc('extra_' + String(i).padStart(3, '0')).set({ data: { _openid: 'user_204', id: 'extra_' + i, status: 'open', title: i === 100 ? 'earliest' : 'later', dueStart: i === 100 ? '2026-11-01' : '2026-11-03' } });
  }
  assert.equal((await daily.pushAll([], {}, '2026-11-02', '2026-11-03')).enabled, false);
  assert.equal(sent.length, 0);
  await db.collection('config').doc('wx_msgs').update({ data: { enabled: true } });
  const result = await daily.pushAll([], {}, '2026-11-02', '2026-11-03');
  assert.equal(result.task, 205);
  assert.equal(sent.length, 205);
  assert.equal(sent.every(item => item.state === 'formal'), true);
  assert.equal(sent.find(item => item.owner === 'user_204').data.thing31.value, 'earliest');
  assert.equal((await daily.pushAll([], {}, '2026-11-02', '2026-11-03')).task, 0);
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
    return createRequire(path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'))(name);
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

test('QWeather adapter cancels hung requests and surfaces HTTP failures', async () => {
  const crypto = require('node:crypto');
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  let timer, respond;
  const https = { get(options, callback) { respond = callback; const req = new EventEmitter(); req.destroy = error => req.emit('error', error); return req; } };
  const filename = path.join(__dirname, '../../cloudfunctions/weatherForecast/qweather.js');
  const nativeRequire = createRequire(filename);
  const module_ = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.request = request;', {
    module: module_, exports: module_.exports,
    require: name => name === 'https' ? https : nativeRequire(name),
    process: { env: {} }, Buffer, setTimeout: (callback, delay) => { timer = { callback, delay }; return timer; }, clearTimeout() {}
  });
  const cfg = { host: 'fixture.invalid', projectId: 'p', keyId: 'k', developerId: 'd', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const pending = module_.exports.request(cfg, '/x');
  assert.equal(timer.delay, 8000);
  timer.callback();
  await assert.rejects(pending, /timeout/);
  const failed = module_.exports.request(cfg, '/x');
  const response = new EventEmitter();
  response.statusCode = 503;
  respond(response);
  response.emit('end');
  await assert.rejects(failed, /503/);
});

test('partial upstream failure cannot mark a whole weather range successful', async () => {
  const qweather = { history: async () => { throw new Error('time machine unavailable'); } };
  const meteo = load('weatherBackfill/meteo.js', name => name === './qweather' ? qweather : {}, {});
  await assert.rejects(meteo.fetchRange(30, 120, '2026-11-20', '2026-11-28', 'wgs84', { today: '2026-11-29' }), /time machine unavailable/);
});

test('weatherDaily postJSON attaches a timeout so hung WeChat API calls fail fast', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../cloudfunctions/weatherDaily/index.js'), 'utf8');
  assert.match(source, /req\.setTimeout\(\s*10000/);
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
    './auth.js': { requireSession: () => ({}), check() {} },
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
  response = { ok: true, map: { '2026-10-29': { t: 20, p: 1, src: 'api' }, '2026-10-30': { t: 21, p: null, src: 'api' } } };
  assert.equal((await weather.bootFill())[0].ok, false);
  assert.equal(storage.guyuji_wx_bootdate, undefined);
  response = { ok: true, map: { '2026-10-29': { t: 20, p: 1, src: 'api' }, '2026-10-30': { t: 21, p: 2, src: 'api' } } };
  assert.equal((await weather.bootFill())[0].ok, true);
  assert.equal(storage.guyuji_wx_bootdate, 'one:2026-10-30');
  assert.equal(await weather.bootFill(), null);
  storage.guyuji_openid = 'two';
  await weather.bootFill();
  assert.equal(storage.guyuji_wx_bootdate, 'two:2026-10-30');
  assert.equal(calls, 5);
});

test('fillSeason returns noauth cleanly when cold-start auth session is not ready yet', async () => {
  let reported = 0, called = 0;
  const storage = { guyuji_openid: 'one' };
  const deps = {
    './util.js': { today: () => '2026-10-30', range: () => ['2026-10-29'], addDays: () => '2026-10-29' },
    './store.js': {
      plots: { get: () => ({ id: 'p1', lat: 30, lng: 120 }) },
      seasons: { endDate: () => '2026-10-30', growing: () => [{ plotId: 'p1', sowDate: '2026-10-29' }] },
      weather: { ofPlot: () => ({}) },
      db: () => ({ _owner: 'one', _sync: { dead: [] } }),
      outbox: () => []
    },
    './sync.js': { status: () => ({ enabled: true }), manuallyLoggedOut: () => false, flush: async () => { called++; } },
    './auth.js': { isAuthenticated: () => false, requireSession: () => { throw new Error('noauth'); }, check() {} },
    './diagnostics.js': { report: () => { reported++; } }
  };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../utils/weather.js'), 'utf8'), {
    module: mod, require: name => deps[name],
    wx: { getStorageSync: k => storage[k], setStorageSync: (k, v) => { storage[k] = v; }, cloud: { callFunction: async () => { called++; } } }
  });
  const res = await mod.exports.fillSeason({ plotId: 'p1', sowDate: '2026-10-29' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'noauth');
  assert.equal(reported, 0);
  assert.equal(called, 0);
});

test('weatherBackfill logs structured outcome without leaking sensitive fields', async () => {
  const db = createDatabase();
  const auth = require('../../cloudfunctions/weatherBackfill/auth');
  const sessionToken = 'b'.repeat(64);
  await db.collection('users').doc('u1').set({ data: { _openid: 'secret-openid', status: 'active' } });
  await db.collection('config').doc('session_' + auth.digest(sessionToken)).set({ data: { _openid: 'secret-openid', userId: 'u1', expiresAt: Date.now() + 86400000 } });
  await db.collection('plots').doc('secret-plot-id').set({ data: { _openid: 'secret-openid', lat: 31.23456, lng: 121.45678 } });
  const cloud = { init() {}, getWXContext: () => ({ OPENID: 'secret-openid' }), database: () => db };
  const weather = load('weatherBackfill/index.js', name => name === 'wx-server-sdk' ? cloud : name === './auth' ? auth : {
    fetchRange: async () => { throw Object.assign(new Error('upstream timeout'), { code: 'upstream' }); }
  });
  const logs = [];
  const origLog = console.log;
  console.log = msg => logs.push(String(msg));
  try {
    const res = await weather.main({ plotId: 'secret-plot-id', start: '2026-10-29', end: '2026-10-30', expectedOpenid: 'secret-openid', sessionToken });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'upstream');
    assert.deepEqual(Object.keys(res.map), []);
  } finally {
    console.log = origLog;
  }
  assert.equal(logs.length, 1);
  const entry = JSON.parse(logs[0]);
  assert.equal(entry.evt, 'weatherBackfill');
  assert.equal(entry.ok, false);
  assert.equal(entry.reason, 'upstream');
  assert.equal(typeof entry.ms, 'number');
  for (const secret of ['secret-openid', 'secret-plot-id', '31.23456', '121.45678', sessionToken]) {
    assert.equal(logs[0].includes(secret), false, `log must not leak ${secret}`);
  }
});

test('scripts/wxrun.sh treats CLI token as optional', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../scripts/wxrun.sh'), 'utf8');
  assert.doesNotMatch(source, /缺少令牌/);
  assert.match(source, /TOKEN_ARGS=\(\)/);
  assert.match(source, /"\$\{TOKEN_ARGS\[@\]\}"/);
});

test('userRecords/index.js preserves POST upload signing under @cloudbase/node-sdk 3.x', async () => {
  let capturedApiCall = null;
  let capturedServiceStorage = null;
  let putCalled = false;
  const symbolEnv = Symbol('SYMBOL_CURRENT_ENV');
  const tcbStub = {
    SYMBOL_CURRENT_ENV: symbolEnv,
    init: opts => {
      assert.equal(opts.env, symbolEnv);
      return {
        config: { env: 'cloud1-test' },
        getTempFileURL: async () => ({ ok: true }),
        downloadFile: async () => ({ ok: true }),
        getUploadMetadata: async () => { putCalled = true; return { data: {} }; }
      };
    }
  };
  const callerStub = {
    request: async args => { capturedApiCall = args; return { data: { fileId: 'cloud://x' } }; }
  };
  const entry = load('userRecords/index.js', name => {
    if (name === 'wx-server-sdk') return { init() {}, DYNAMIC_CURRENT_ENV: 'dyn', database: () => ({}), getWXContext: () => ({ OPENID: '' }) };
    if (name === '@cloudbase/node-sdk') return tcbStub;
    if (name === '@cloudbase/node-sdk/dist/utils/tcbapirequester') return callerStub;
    if (name === './service') return { createService: (_db, _rec, storage) => { capturedServiceStorage = storage; return { dispatch: async () => ({ ok: true }) }; } };
    if (name === './error-info') return { build: err => ({ message: String(err) }) };
    throw new Error('unexpected require ' + name);
  });
  assert.equal(typeof entry.main, 'function');
  assert.ok(capturedServiceStorage);
  await capturedServiceStorage.getUploadMetadata({ cloudPath: 'private/u/attachments/a.jpg' });
  assert.equal(putCalled, false, 'must NOT call node-sdk 3.x PUT-default getUploadMetadata');
  assert.ok(capturedApiCall);
  assert.equal(capturedApiCall.method, 'post');
  assert.deepEqual(JSON.parse(JSON.stringify(capturedApiCall.params)), { action: 'storage.getUploadMetadata', path: 'private/u/attachments/a.jpg' });
  assert.equal(capturedApiCall.params.method, undefined, 'must omit method:put so COS returns POST form signature');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture(check, callFunction) {
  const puts = [], saved = {};
  const store = {
    plots: { get: () => ({ id: 'p', lat: 31, lng: 121 }) },
    weather: { ofPlot: () => saved, putApi: (plotId, map) => { Object.assign(saved, map); puts.push([plotId, map]); } },
    seasons: { endDate: () => '2026-11-02', growing: () => [{ plotId: 'p', sowDate: '2026-11-01' }] },
    db: () => ({ _owner: 'owner', _sync: { dead: [] } }), outbox: () => []
  };
  const auth = { requireSession: () => ({ generation: 1 }), check: check || (() => {}) };
  const wx = { getStorageSync: () => 'owner', cloud: { callFunction: callFunction || (async () => ({ result: { ok: true, map: { '2026-11-01': { t: 12, p: 0 } } } })) } };
  const addDays = (date, days) => {
    const value = new Date(date + 'T00:00:00Z');
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
  };
  const range = (start, end) => {
    const out = [];
    for (let day = start; day && end && day <= end; day = addDays(day, 1)) out.push(day);
    return out;
  };
  const requireMock = name => ({
    './util.js': { today: () => '2026-11-02', range, addDays },
    './store.js': store, './sync.js': { status: () => ({ enabled: true }), manuallyLoggedOut: () => false, flush: async () => {} },
    './auth.js': auth, './diagnostics.js': { report() {} }
  })[name];
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../utils/weather.js'), 'utf8'), { module, require: requireMock, wx, Promise });
  return { weather: module.exports, puts };
}

test('weather writes are fenced by the request session, not only the openid', async () => {
  let calls = 0;
  const { weather, puts } = fixture(() => { if (++calls === 2) throw Object.assign(new Error('account_changed'), { code: 'account_changed' }); });
  const result = await weather.fillSeason({ plotId: 'p', sowDate: '2026-11-01' }, { force: true });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'account_changed');
  assert.equal(puts.length, 0);
});

test('weather accepts a complete real-source map in the same session', async () => {
  const { weather, puts } = fixture();
  const result = await weather.fillSeason({ plotId: 'p', sowDate: '2026-11-01' }, { force: true });
  assert.equal(result.ok, true);
  assert.equal(result.pendingToday, true);
  assert.equal(puts.length, 1);
  assert.equal(puts[0][1]['2026-11-01'].t, 12);
});

test('today is not requested from history and only reports as pending', async () => {
  let calls = 0;
  const { weather } = fixture(null, () => { calls++; return Promise.resolve({ result: { ok: true, map: {} } }); });
  const result = await weather.fillSeason({ plotId: 'p', sowDate: '2026-11-02' }, { force: true });
  assert.equal(result.ok, true);
  assert.equal(result.added, 0);
  assert.equal(result.pendingToday, true);
  assert.equal(calls, 0);
});

test('concurrent fills for the same account plot and range share one cloud request', async () => {
  let calls = 0, release;
  const { weather, puts } = fixture(null, () => { calls++; return new Promise(resolve => { release = resolve; }); });
  const all = weather.fillAllGrowing();
  const single = weather.fillSeason({ plotId: 'p', sowDate: '2026-11-01' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  release({ result: { ok: true, map: { '2026-11-01': { t: 12, p: 0 } } } });
  const results = (await all).concat(await single);
  assert.equal(results.length, 2);
  assert.equal(results.every(result => result.ok), true);
  assert.equal(puts.length, 2);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture(check, callFunction) {
  const puts = [], saved = {};
  const store = {
    plots: { get: () => ({ id: 'p', lat: 31, lng: 121 }) },
    weather: { ofPlot: () => saved, putApi: (plotId, map) => { Object.assign(saved, map); puts.push([plotId, map]); } },
    seasons: { endDate: () => '2026-11-01', growing: () => [{ plotId: 'p', sowDate: '2026-11-01' }] },
    db: () => ({ _owner: 'owner', _sync: { dead: [] } }), outbox: () => []
  };
  const auth = { requireSession: () => ({ generation: 1 }), check: check || (() => {}) };
  const wx = { getStorageSync: () => 'owner', cloud: { callFunction: callFunction || (async () => ({ result: { ok: true, map: { '2026-11-01': { t: 12, p: 0 } } } })) } };
  const requireMock = name => ({
    './util.js': { today: () => '2026-11-01', range: () => ['2026-11-01'], addDays: () => '2026-10-31' },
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
  assert.equal(puts.length, 1);
  assert.equal(puts[0][1]['2026-11-01'].t, 12);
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

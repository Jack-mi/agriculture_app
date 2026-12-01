const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { createProvider } = require('../../cloudfunctions/plotRecognition/provider');
const { createAccountDatabase } = require('./account-test-db');
const auth = require('../../cloudfunctions/plotRecognition/auth');
const quota = require('../../cloudfunctions/plotRecognition/quota');

const input = {
  requestId: 'request_1', zoom: 18, layerType: 'satellite', coordinateSystem: 'gcj02',
  viewportCorners: [[117, 34], [117.01, 34], [117.01, 34.01], [117, 34.01]],
  shapePoints: [[117, 34], [117.001, 34]]
};
const candidate = {
  candidateId: 'candidate_1', crs: 'gcj02', algorithmVersion: 'v1', provider: 'test', modelVersion: 'm1',
  vertices: [[117, 34], [117.001, 34], [117.001, 34.001]]
};

test('recognition provider is unavailable without real configuration', async () => {
  await assert.rejects(createProvider()(input), { code: 'not_configured' });
});

test('recognition provider validates trust boundaries and preserves provenance', async () => {
  const requests = [];
  const recognize = createProvider({ url: 'https://provider.example/recognize', request: async (url, body) => { requests.push({ url, body }); return candidate; } });
  const result = await recognize({ ...input, sessionToken: 'secret', expectedOpenid: 'owner', privateField: 'must-not-send' });
  assert.equal(result.candidateId, 'candidate_1');
  assert.equal(result.crs, 'gcj02');
  assert.equal(requests[0].body.requestId, 'request_1');
  assert.deepEqual(Object.keys(requests[0].body).sort(),
    ['coordinateSystem', 'layerType', 'requestId', 'shapePoints', 'viewportCorners', 'zoom']);
  await assert.rejects(recognize({ ...input, coordinateSystem: 'wgs84' }), { code: 'badargs' });
  await assert.rejects(recognize({ ...input, shapePoints: [[117, 34]] }), { code: 'badargs' });
  const invalid = createProvider({ url: 'https://provider.example/recognize', request: async () => ({ ...candidate, crs: 'wgs84' }) });
  await assert.rejects(invalid(input), { code: 'bad_response' });
});

test('recognition function validates, authenticates and rate-limits before calling the provider', async () => {
  const db = createAccountDatabase(), calls = [];
  const owner = 'owner', token = 'a'.repeat(64);
  await db.collection('users').doc('user').set({ data: { _openid: owner, status: 'active', accountEpoch: 1 } });
  await db.collection('config').doc('session_' + auth.digest(token)).set({ data: {
    _openid: owner, userId: 'user', accountEpoch: 1, expiresAt: Date.now() + 60000, revokedAt: 0
  } });
  const filename = require.resolve('../../cloudfunctions/plotRecognition/index');
  const providerPath = require.resolve('../../cloudfunctions/plotRecognition/provider');
  function loadMain(identity = owner) {
    const original = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === 'wx-server-sdk') return { init() {}, DYNAMIC_CURRENT_ENV: 'test', database: () => db, getWXContext: () => ({ OPENID: identity }) };
      if (parent && parent.filename === filename && request === './provider') return {
        validateRequest: require(providerPath).validateRequest,
        createProvider: () => async body => { calls.push(body); return candidate; }
      };
      return original.call(this, request, parent, isMain);
    };
    try { delete require.cache[filename]; return require(filename).main; }
    finally { Module._load = original; }
  }
  const previousUrl = process.env.PLOT_RECOGNITION_URL;
  process.env.PLOT_RECOGNITION_URL = 'https://provider.example/recognize';
  try {
    const main = loadMain(), event = { ...input, sessionToken: token, expectedOpenid: owner };
    assert.equal((await loadMain('')(event)).reason, 'noauth');
    assert.equal((await main(event)).ok, true);
    assert.equal(calls.length, 1);
    assert.equal(db.dump('config').find(row => row._id === quota.quotaId(owner, Date.now)).n, 1);
    assert.equal((await main({ ...event, shapePoints: [] })).reason, 'badargs');
    assert.equal(calls.length, 1);
    await db.collection('config').doc(quota.quotaId(owner, Date.now)).set({ data: { _openid: owner, n: 20 } });
    assert.equal((await main(event)).reason, 'ratelimit');
    assert.equal(calls.length, 1);
    delete process.env.PLOT_RECOGNITION_URL;
    assert.equal((await main(event)).reason, 'not_configured');
    assert.equal(calls.length, 1);
    process.env.PLOT_RECOGNITION_URL = 'https://provider.example/recognize';
    await db.collection('config').doc('session_' + auth.digest(token)).update({ data: { revokedAt: Date.now() } });
    assert.equal((await main(event)).reason, 'session_revoked');
    assert.equal(calls.length, 1);
  } finally {
    if (previousUrl === undefined) delete process.env.PLOT_RECOGNITION_URL;
    else process.env.PLOT_RECOGNITION_URL = previousUrl;
    delete require.cache[filename];
  }
});

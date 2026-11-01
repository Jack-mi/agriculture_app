const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const path = require('path');
const { createAccountDatabase } = require('./account-test-db');

function loadCloudFunction(name, openid, db, extras = {}) {
  const filename = path.join(__dirname, '../../cloudfunctions', name, 'index.js');
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return Object.assign({
      init() {}, DYNAMIC_CURRENT_ENV: 'test', database: () => db,
      getWXContext: () => ({ OPENID: openid })
    }, extras);
    return original.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(filename)];
    return require(filename).main;
  } finally { Module._load = original; }
}

test('login rejects missing identity and retains unexpected duplicate profiles', async () => {
  const db = createAccountDatabase();
  assert.equal((await loadCloudFunction('login', '', db)({})).reason, 'noauth');
  await db.collection('users').add({ data: { _openid: 'one', nickName: 'first' } });
  await db.collection('users').add({ data: { _openid: 'one', nickName: 'second' } });
  assert.equal((await loadCloudFunction('login', 'one', db)({})).reason, 'storage');
  assert.equal(db.dump('users').length, 2);
});

test('unique owner constraint admits concurrent logins once and returns fresh subscription quota', async () => {
  const db = createAccountDatabase();
  const collection = db.collection.bind(db);
  db.collection = name => {
    const col = collection(name);
    const add = col.add.bind(col);
    col.add = async options => {
      if (db.dump(name).some(row => row._openid === options.data._openid)) throw new Error('duplicate owner');
      return add(options);
    };
    return col;
  };
  const login = loadCloudFunction('login', 'one', db);
  const results = await Promise.all(Array.from({ length: 8 }, () => login({ subInc: { weather: 1 } })));
  assert.equal(results.filter(result => result.isNew).length, 1);
  assert.equal(db.dump('users').length, 1);
  assert.equal(db.dump('users')[0].subs.weather, 8);
  assert.equal(results.filter(result => !result.isNew).every(result => result.user.subs.weather === 8), true);
});

test('login supports closing, cancellation, tombstone and explicit reactivation', async () => {
  const db = createAccountDatabase();
  const login = loadCloudFunction('login', 'accountA', db);
  const created = await login({});
  assert.equal(created.isNew, true);
  assert.equal(created.status, 'active');
  const requested = await login({ action: 'requestDeletion' });
  assert.equal(requested.status, 'closing');
  assert.ok(requested.deletionScheduledAt - requested.deletionRequestedAt >= 15 * 86400000 - 1000);
  assert.equal((await login({ action: 'cancelDeletion' })).status, 'active');
  await login({ action: 'requestDeletion' });
  assert.equal((await login({})).status, 'closing');
  await db.collection('users').doc(created.user._id).update({ data: { status: 'deleted', nickName: 'old' } });
  const deleted = await login({});
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.user.nickName, 'old');
  const reactivated = await login({ action: 'reactivate' });
  assert.equal(reactivated.status, 'active');
  const fresh = await login({});
  assert.equal(fresh.user.nickName, '');
  assert.equal(fresh.user.subs.weather, 0);
});

test('cleanup removes only the deleted account, attachments and rate limits', async () => {
  const db = createAccountDatabase();
  const deletedFiles = [];
  const cleanup = loadCloudFunction('accountCleanup', '', db, { deleteFile: async ({ fileList }) => { deletedFiles.push(...fileList); return {}; } });
  await db.collection('users').add({ data: { _openid: 'target', status: 'closing', deletionScheduledAt: 1, avatarUrl: 'cloud://avatar' } });
  await db.collection('users').add({ data: { _openid: 'other', status: 'active' } });
  const owned = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags', 'advisorThreads', 'advisorMessages', 'advisorRequests', 'advisorActions', 'userEvents'];
  for (const name of owned) {
    await db.collection(name).add({ data: { _openid: 'target', attachments: [{ fileID: 'cloud://attachment' }] } });
    await db.collection(name).add({ data: { _openid: 'other' } });
  }
  await db.collection('config').doc('advisor_ai_target').set({ data: { apiKey: 'secret' } });
  await db.collection('config').doc('advisor_ai').set({ data: { apiKey: 'global' } });
  await db.collection('config').doc('rl_agent_target_2026-10-30').set({ data: { n: 3 } });
  await db.collection('advisorProgress').doc('target').set({ data: { reqId: 'old' } });
  const result = await cleanup();
  assert.equal(result.ok, true);
  for (const name of owned) assert.deepEqual(db.dump(name).map(item => item._openid), ['other']);
  assert.equal(db.dump('config').some(item => item._id === 'advisor_ai_target'), false);
  assert.equal(db.dump('config').some(item => item._id === 'rl_agent_target_2026-10-30'), false);
  assert.equal(db.dump('config').find(item => item._id === 'advisor_ai').apiKey, 'global');
  assert.deepEqual(deletedFiles.sort(), ['cloud://attachment', 'cloud://avatar']);
  assert.equal(db.dump('advisorProgress').length, 0);
  const users = db.dump('users');
  assert.equal(users.find(item => item._openid === 'target').status, 'deleted');
  assert.equal(users.find(item => item._openid === 'other').status, 'active');
});

test('cleanup failure leaves closing for retry instead of claiming deletion', async () => {
  const db = createAccountDatabase();
  let fail = true;
  const cleanup = loadCloudFunction('accountCleanup', '', db, { deleteFile: async () => { if (fail) throw new Error('storage failed'); return {}; } });
  await db.collection('users').add({ data: { _openid: 'target', status: 'closing', deletionScheduledAt: 1, avatarUrl: 'cloud://avatar' } });
  const first = await cleanup();
  assert.equal(first.ok, false);
  assert.equal(db.dump('users')[0].status, 'closing');
  fail = false;
  const second = await cleanup();
  assert.equal(second.ok, true);
  assert.equal(db.dump('users')[0].status, 'deleted');
});

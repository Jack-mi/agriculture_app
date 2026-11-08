const { authenticate, clientFixture } = require('./account-test-db');
const test = require('node:test');
const assert = require('node:assert/strict');

const storage = {};
let failedKey = '';
let cloudCalls = 0;
global.wx = {
  getStorageSync: key => storage[key] === undefined ? undefined : JSON.parse(JSON.stringify(storage[key])),
  setStorageSync(key, value) {
    if (key === failedKey) throw new Error('Storage full');
    storage[key] = JSON.parse(JSON.stringify(value));
  },
  removeStorageSync(key) { delete storage[key]; },
  cloud: {
    init() {},
    async uploadFile() { cloudCalls++; return { fileID: 'cloud://receipt' }; },
    database() { cloudCalls++; throw new Error('Unexpected cloud access'); },
    async callFunction() { return { result: { openid: storage.nextOwner || 'accountA' } }; }
  }
};
global.getApp = () => null;
let store;
let sync;
let attach;
function reset(owner = 'accountA', legacy) {
  Object.keys(storage).forEach(key => delete storage[key]); clientFixture();
  failedKey = '';
  cloudCalls = 0;
  wx.cloud.callFunction = async ({ data = {} }) => ({ result: data.action === 'revoke' ? { ok: true } : { ok: true, openid: storage.nextOwner || 'accountA', accountStatus: 'active', sessionToken: 'a'.repeat(64), serverTime: Date.now(), expiresAt: Date.now() + 86400000, version: 100, profileVersion: 100, localStatus: 'not_written', cloudStatus: data.action === 'profile.update' ? 'saved' : 'unchanged', user: { nickName: data.nickname === undefined ? data.nickName || '' : data.nickname, avatarUrl: data.verifiedAvatarRef || '', subs: {} } } });
  if (owner) authenticate(owner); else require('../utils/auth').logout();
  if (legacy) storage.guyuji_db_v1 = JSON.parse(JSON.stringify(legacy));
  for (const name of ['store', 'sync', 'attach']) delete require.cache[require.resolve('../utils/' + name + '.js')];
  store = require('../utils/store.js');
  sync = require('../utils/sync.js');
  attach = require('../utils/attach.js');
  sync.init('test-env');
}

test('new local records and outbox have one atomic trusted owner stamp', () => {
  reset();
  store.plots.save({ id: 'p1', name: 'A plot' });
  assert.equal(store.db()._owner, 'accountA');
  assert.equal(storage[store.KEY]._ledgerVersion, 2);
  assert.equal(storage[store.KEY].accounts.accountA.plots[0].id, 'p1');
  assert.equal(storage[store.KEY].accounts.accountA._outbox[0].id, 'p1');
});

test('manual logout survives reload and blocks login, pull and flush until reconnect', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'private' });
  sync.logout();
  for (const name of ['store', 'sync', 'attach']) delete require.cache[require.resolve('../utils/' + name + '.js')];
  store = require('../utils/store.js');
  sync = require('../utils/sync.js');
  sync.init('test-env');
  assert.equal(sync.manuallyLoggedOut(), true);
  assert.equal(await sync.login(), null);
  await sync.pull();
  await sync.flush();
  assert.equal(cloudCalls, 0);
  assert.equal(storage.guyuji_openid, undefined);
  assert.equal(await sync.login({ reconnect: true }), 'accountA');
  assert.equal(sync.manuallyLoggedOut(), false);
});

test('deleted account freezes local reads and writes; new account epoch archives the old ledger', () => {
  reset(); store.plots.save({ id: 'old' });
  const auth = require('../utils/auth');
  authenticate('accountA', 'deleted');
  assert.throws(() => store.db(), /account_deleted/);
  assert.throws(() => store.plots.save({ id: 'forbidden' }), /account_deleted/);
  auth.lifecycle({ ok: true, openid: 'accountA', accountStatus: 'active', accountEpoch: 2, version: 2, sessionToken: 'a'.repeat(64), expiresAt: Date.now() + 86400000, serverTime: Date.now(), user: {} });
  assert.equal(store.db().plots.length, 0);
  assert.equal(storage[store.KEY].archives[0].data.plots[0].id, 'old');
});

test('deletion request requires clean sync state first', async () => {
  reset();
  store.plots.save({ id: 'pending', name: 'not uploaded' });
  await assert.rejects(sync.requestDeletion(), /sync_required/);
});

test('logout and another login never expose or upload previous account ledger', async () => {
  reset();
  store.costs.save({ id: 'c1', allocations: [{ seasonId: 's1', amount: 123 }], attachments: [{ name: 'receipt', localPath: 'local-a' }] });
  store.updateSync((data, state) => { state.pullAt.costs = 1000; state.conflicts.push({ key: 'old', col: 'costs' }); });
  sync.logout();
  assert.equal(store.db().costs.length, 0);
  storage.nextOwner = 'accountB';
  assert.equal(await sync.login({ reconnect: true }), 'accountB');
  assert.equal(store.db().costs.length, 0);
  assert.equal(store.outbox().length, 0);
  assert.deepEqual(store.db()._sync.pullAt, {});
  assert.deepEqual(sync.conflicts(), []);
  assert.equal(await attach.flushAll(), 0);
  assert.equal(cloudCalls, 0);
  storage.guyuji_openid = 'accountA'; authenticate('accountA');
  assert.equal(store.costs.get('c1').amount, 123);
  assert.equal(store.outbox().length, 1);
  assert.equal(store.db()._sync.pullAt.costs, 1000);
  assert.equal(sync.conflicts().length, 1);
});

test('owner switching reloads persisted snapshots instead of sharing cached objects', () => {
  reset();
  store.plots.save({ id: 'p1', name: 'saved' });
  const oldCache = store.db();
  storage.guyuji_openid = 'accountB'; authenticate('accountB');
  assert.notEqual(store.db(), oldCache);
  oldCache.plots[0].name = 'stale object';
  store.plots.save({ id: 'p2', name: 'B plot' });
  storage.guyuji_openid = 'accountA'; authenticate('accountA');
  assert.equal(store.plots.get('p1').name, 'saved');
  assert.equal(store.plots.get('p2'), undefined);
});

test('legacy accountless ledger is preserved without silent binding or cloud calls', async () => {
  const legacy = { plots: [{ id: 'legacy', name: 'old plot' }], _outbox: [{ col: 'plots', op: 'upsert', id: 'legacy', version: 'old' }] };
  reset('accountA', legacy);
  assert.equal(await sync.login({ reconnect: true }), 'accountA');
  assert.equal(store.db().plots.length, 0);
  assert.equal(sync.status().ownershipPending, true);
  await sync.flush();
  await sync.pull();
  assert.equal(await attach.flushAll(), 0);
  assert.equal(cloudCalls, 0);
  assert.deepEqual((storage[store.KEY].legacy || storage[store.KEY]).plots, legacy.plots);
});

test('legacy external outbox and deadletter are retained as unassigned data', () => {
  reset('accountA');
  storage.guyuji_outbox = [{ col: 'plots', op: 'remove', id: 'old', version: 'delete' }];
  storage.guyuji_deadletter = [{ col: 'costs', id: 'c1', data: { amount: 10 } }];
  assert.equal(store.localSources().length, 1);
  store.keepLocal('accountA');
  assert.deepEqual(storage[store.KEY].legacy._outbox, storage.guyuji_outbox);
  assert.deepEqual(storage[store.KEY].legacy._sync.dead, storage.guyuji_deadletter);
});

test('explicit legacy ownership confirmation atomically preserves source and queues records', () => {
  const legacy = { plots: [{ id: 'p1', name: 'legacy' }], costs: [{ id: 'c1', amount: 45 }], _sync: { pullAt: { costs: 800 }, syncedAt: 900, conflicts: [{ key: 'unresolved', col: 'costs' }] } };
  reset('accountA', legacy);
  store.claimLocal('legacy', 'accountA');
  assert.equal(store.db()._owner, 'accountA');
  assert.equal(store.costs.get('c1').amount, 45);
  assert.deepEqual(store.db()._sync.pullAt, {});
  assert.equal(store.db()._sync.syncedAt, 0);
  assert.equal(sync.conflicts().length, 1);
  assert.ok(store.outbox().some(item => item.id === 'p1'));
  assert.ok(store.outbox().some(item => item.id === 'c1'));
  assert.deepEqual(storage[store.KEY].legacy.plots, legacy.plots);
  assert.equal(storage[store.KEY].legacyClaim.owner, 'accountA');
  assert.equal(sync.status().ownershipPending, false);
  storage.guyuji_openid = 'accountB'; authenticate('accountB');
  assert.equal(store.db().plots.length, 0);
  assert.equal(store.localSources().length, 0);
});

test('failed ownership confirmation changes neither source nor ownership or upload eligibility', () => {
  const legacy = { plots: [{ id: 'p1' }] };
  reset('accountA', legacy);
  failedKey = store.KEY;
  assert.throws(() => store.claimLocal('legacy', 'accountA'), /Storage full/);
  assert.deepEqual((storage[store.KEY].legacy || storage[store.KEY]).plots, legacy.plots);
  assert.equal(store.db().plots.length, 0);
  assert.equal(sync.status().ownershipPending, true);
  failedKey = '';
  store.claimLocal('legacy', 'accountA');
  assert.equal(store.plots.get('p1').id, 'p1');
});

test('ownership confirmation rejects stale account and never overwrites populated target', () => {
  reset('accountA', { plots: [{ id: 'legacy' }] });
  storage.guyuji_openid = 'accountB'; authenticate('accountB');
  assert.throws(() => store.claimLocal('legacy', 'accountA'), /account_changed/);
  store.plots.save({ id: 'new', name: 'B plot' });
  assert.throws(() => store.claimLocal('legacy', 'accountB'), /local_import_conflict/);
  assert.equal(store.plots.get('new').name, 'B plot');
  assert.equal(storage[store.KEY].legacyClaim, undefined);
});

test('keep separate preserves legacy and permits only fresh current-account data', () => {
  reset('accountA', { plots: [{ id: 'legacy' }] });
  store.keepLocal('accountA');
  assert.equal(sync.status().ownershipPending, false);
  assert.equal(store.db().plots.length, 0);
  assert.equal(store.localSources().length, 1);
  storage.guyuji_openid = 'accountB'; authenticate('accountB');
  assert.equal(sync.status().ownershipPending, true);
  assert.equal(store.db().plots.length, 0);
});

test('logged-out business cannot create guest records', () => {
  reset('');
  assert.throws(() => store.plots.save({ id: 'offline' }), /noauth/);
  assert.equal(store.db().plots.length, 0);
  assert.equal(storage[store.KEY], undefined);
});

test('owner stamp and business write failure roll back atomically without damaging other owners', () => {
  reset();
  store.plots.save({ id: 'A' });
  storage.guyuji_openid = 'accountB'; authenticate('accountB');
  failedKey = store.KEY;
  assert.throws(() => store.plots.save({ id: 'B' }), /Storage full/);
  assert.equal(store.plots.get('B'), undefined);
  assert.equal(storage[store.KEY].accounts.accountB, undefined);
  storage.guyuji_openid = 'accountA'; authenticate('accountA');
  assert.equal(store.plots.get('A').id, 'A');
});

test('untrusted populated replacements and explicit mismatched owners are rejected', () => {
  reset();
  assert.throws(() => store.replaceAll({ plots: [{ id: 'unknown' }] }), /local_owner_required/);
  assert.throws(() => store.replaceAll({ _owner: 'accountB', plots: [{ id: 'B' }] }), /account_changed/);
  assert.equal(store.db().plots.length, 0);
});

test('legacy global sync timestamp cannot certify fresh account as synced', () => {
  reset();
  storage.guyuji_synced_at = 123456;
  assert.equal(sync.status().syncedAt, 0);
});

test('source changes after preview abort merge without mutating current account', () => {
  reset('accountA', { plots: [{ id: 'first' }] });
  store.keepLocal('accountA');
  const preview = store.previewLocalSource('legacy', 'accountA');
  storage[store.KEY].legacy.plots.push({ id: 'second' });
  assert.throws(() => store.mergeLocalSource(preview, {}), /local_source_changed/);
  assert.equal(store.db().plots.length, 0);
  assert.equal(storage[store.KEY].legacy.plots.length, 2);
});

test('nonempty-account merge skips identical records and tombstones and confirms duplicate content', () => {
  reset('accountA', { plots: [{ id: 'p1', name: 'shared', updatedAt: 1 }, { id: 'p2', name: 'shared' }, { id: 'deleted', deletedAt: 42 }], costs: [{ id: 'c1', amount: 10, note: 'seed' }, { id: 'c2', amount: 10, note: 'rent' }], _outbox: [{ col: 'plots', op: 'remove', id: 'p1' }] });
  store.plots.save({ id: 'p1', name: 'shared' });
  const preview = store.previewLocalSource('legacy', 'accountA');
  assert.equal(preview.rows.some(row => row.id === 'p1'), false);
  assert.equal(preview.rows.some(row => row.id === 'deleted'), false);
  assert.equal(preview.conflicts.find(row => row.id === 'p2').reason, 'duplicate');
  store.mergeLocalSource(preview, { 'plots:p2': 'current' });
  assert.equal(store.db().plots.length, 1);
  assert.equal(store.db().costs.length, 2);
  assert.equal(store.outbox().some(row => row.op === 'remove'), false);
  assert.equal(storage[store.KEY].legacy.plots.length, 3);
  assert.equal(storage[store.KEY].archives.at(-1).targetBefore.plots.length, 1);
  assert.throws(() => store.mergeLocalSource(preview, {}), /local_source_changed/);
});

test('merge validates associations atomically and preserves source and target on storage failure', () => {
  reset('accountA', { seasons: [{ id: 's1', plotId: 'missing' }] });
  let preview = store.previewLocalSource('legacy', 'accountA');
  assert.throws(() => store.mergeLocalSource(preview, {}), /local_import_reference/);
  assert.equal(store.db().seasons.length, 0);
  assert.equal(storage[store.KEY].accounts, undefined);
  reset('accountA', { plots: [{ id: 'p1' }], seasons: [{ id: 's1', plotId: 'p1' }], costs: [{ id: 'c1', amount: 17, allocations: [{ seasonId: 's1', amount: 17 }] }] });
  preview = store.previewLocalSource('legacy', 'accountA');
  failedKey = store.KEY;
  assert.throws(() => store.mergeLocalSource(preview, {}), /Storage full/);
  assert.equal(store.db().plots.length, 0);
  assert.equal(storage[store.KEY].costs[0].amount, 17);
  failedKey = '';
  store.mergeLocalSource(preview, {});
  assert.equal(store.db().costs[0].allocations[0].seasonId, 's1');
});

test('imported attachments require local originals and queues use reuploaded owned file identities', () => {
  reset('accountA', { costs: [{ id: 'c1', amount: 17, attachments: [{ fileID: 'cloud://foreign/private/old', localPath: '/saved/original', name: 'image' }] }] });
  store.mergeLocalSource(store.previewLocalSource('legacy', 'accountA'), {});
  assert.equal(store.costs.get('c1').attachments[0].fileID, undefined);
  assert.equal(store.outbox().find(row => row.id === 'c1').data.attachments[0].fileID, undefined);
  assert.equal(storage[store.KEY].legacy.costs[0].attachments[0].fileID, 'cloud://foreign/private/old');
  reset('accountA', { costs: [{ id: 'c1', amount: 17, attachments: [{ fileID: 'cloud://foreign/old', name: 'image' }] }] });
  assert.throws(() => store.mergeLocalSource(store.previewLocalSource('legacy', 'accountA'), {}), /local_attachment_unavailable/);
  assert.equal(store.db().costs.length, 0);
});

test('inventory and account-setting differences require individual choices even for a fresh target', () => {
  reset('accountA', { tags: { stock: [{ id: 'st1', name: 'seed', onHand: 23 }] } });
  const preview = store.previewLocalSource('legacy', 'accountA');
  assert.equal(preview.conflicts.some(row => row.key === 'tags:stock'), true);
  assert.throws(() => store.mergeLocalSource(preview, {}), /local_import_conflict/);
  const choices = Object.fromEntries(preview.conflicts.map(row => [row.key, 'source']));
  store.mergeLocalSource(preview, choices);
  assert.equal(store.db().tags.stock[0].onHand, 23);
});

test('profile editing remains available while unrelated ledger ownership is unconfirmed', async () => {
  reset('accountA', { plots: [{ id: 'legacy' }] });
  storage.guyuji_user_cache_accountA = { version: 99, profile: { nickName: '', avatarUrl: '' }, subs: {} };
  const result = await sync.updateProfile({ nickName: 'farmer' });
  assert.equal(sync.profile().nickName, 'farmer');
  assert.equal(result.profileVersion, 100);
  assert.equal(result.localStatus, 'saved');
  assert.equal(result.cloudStatus, 'saved');
  assert.equal(sync.status().ownershipPending, true);
});

test('guest and reviewed legacy survive app restart and account changes', () => {
  reset('accountA', { plots: [{ id: 'legacy' }], legacyExtension: { original: true } });
  store.keepLocal('accountA');
  delete require.cache[require.resolve('../utils/store.js')];
  store = require('../utils/store.js');
  assert.equal(store.ownershipPending(), false);
  assert.equal(store.localSources()[0].plots, 1);
  storage.guyuji_openid = 'accountB'; authenticate('accountB');
  assert.equal(store.ownershipPending(), true);
  assert.deepEqual(storage[store.KEY].legacy.legacyExtension, { original: true });
});

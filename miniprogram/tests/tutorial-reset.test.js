const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readPages } = require('../../scripts/cloud-admin');
const { preview, execute, main } = require('../../scripts/reset-tutorial');
const clone = value => JSON.parse(JSON.stringify(value));
const target = { appid: 'wx0000000000000000', env: 'offline-fixture' };

function fixture(count = 231) {
  const users = Array.from({ length: count }, (_, index) => ({ _id: 'fixture-' + String(index).padStart(4, '0'), tutorialVersionSeen: 2, tutorialShownAt: 10, nickName: 'private-fixture', status: index % 2 ? 'closing' : 'active', version: 8, subs: { weather: 1 }, accountEpoch: 2 }));
  const writes = [], fail = new Set(), pages = [];
  const admin = { ...target,
    all(collection, env, fields) {
      assert.equal(collection, 'users'); assert.equal(env, target.env);
      assert.deepEqual(fields, { _id: true, tutorialRequiredVersion: true, tutorialResetAt: true });
      return readPages((offset, limit) => {
        pages.push(offset);
        return { total: users.length, rows: users.slice(offset, offset + limit).map(user => Object.fromEntries(Object.keys(fields).filter(field => user[field] !== undefined).map(field => [field, user[field]]))) };
      }, row => row._id);
    },
    wx(endpoint, options) {
      assert.equal(endpoint, '/tcb/databaseupdate'); assert.equal(options.env, target.env);
      let filter, patch;
      const database = { command: { exists: value => ({ exists: value }) }, collection(name) {
        assert.equal(name, 'users');
        return { where(value) { filter = value; return { update(value) { patch = value.data; return {}; } }; } };
      } };
      vm.runInNewContext(options.query, { db: database });
      filter = clone(filter); patch = clone(patch);
      writes.push({ filter, patch });
      if (fail.has(filter._id)) throw new Error('credential and private user must not leak');
      const user = users.find(item => item._id === filter._id);
      const matches = user && Object.entries(filter).every(([field, expected]) => expected && expected.exists === false ? user[field] === undefined : user[field] === expected);
      if (!matches) return { modified: 0 };
      Object.assign(user, patch);
      return { modified: 1 };
    }
  };
  return { admin, users, writes, fail, pages };
}

test('reset previews full paginated inventory and touches only tutorial state, with privacy-safe receipts', () => {
  const run = fixture(), before = clone(run.users), receipt = preview(run.admin, target);
  assert.deepEqual(run.pages, [0, 100, 200]);
  assert.equal(receipt.count, 231);
  assert.equal(run.writes.length, 0);
  assert.doesNotMatch(JSON.stringify(receipt), /private-fixture|fixture-0000|nickName|secret|token/);
  const result = execute(run.admin, target, receipt);
  assert.equal(result.updated, 231); assert.equal(result.failed, 0);
  for (let index = 0; index < run.users.length; index++) {
    assert.deepEqual(run.users[index], { ...before[index], tutorialVersionSeen: 0, tutorialShownAt: 0, tutorialRequiredVersion: 3, tutorialResetAt: receipt.resetAt });
    assert.deepEqual(Object.keys(run.writes[index].patch).sort(), ['tutorialRequiredVersion', 'tutorialResetAt', 'tutorialShownAt', 'tutorialVersionSeen']);
  }
});

test('partial failure and same-preview rerun are safe even after completed users view the new tour', () => {
  const run = fixture(3), receipt = preview(run.admin, target);
  run.fail.add(run.users[1]._id);
  const result = execute(run.admin, target, receipt);
  assert.equal(result.updated, 2); assert.equal(result.failed, 1);
  assert.equal(result.rerunSafe, true);
  assert.doesNotMatch(JSON.stringify(result), /credential|private user|fixture-/);
  run.users[0].tutorialVersionSeen = 3; run.users[0].tutorialShownAt = receipt.resetAt + 1;
  run.fail.clear();
  const retry = execute(run.admin, target, receipt);
  assert.equal(retry.updated, 1); assert.equal(retry.skipped, 2); assert.equal(retry.failed, 0);
  assert.equal(run.users[0].tutorialVersionSeen, 3);
});

test('reset requires explicit target and valid prior preview, refuses changed inventory or incomplete pages', () => {
  const run = fixture(2), receipt = preview(run.admin, target);
  assert.throws(() => preview(run.admin, {}), /explicit_appid_env_required/);
  assert.throws(() => preview(run.admin, { ...target, appid: 'wx1111111111111111' }), /target_mismatch/);
  assert.throws(() => execute(run.admin, target, null), /preview_required/);
  assert.throws(() => execute(run.admin, target, { ...receipt, env: 'wrong-env' }), /preview_required/);
  run.users.push({ _id: 'new-user' });
  assert.throws(() => execute(run.admin, target, receipt), /preview_user_list_changed/);
  assert.equal(run.writes.length, 0);
  assert.throws(() => readPages(offset => ({ total: 2, rows: offset ? [] : [{ _id: 'a' }] }), row => row._id), /分页未完整/);
  assert.throws(() => readPages(() => ({ total: 2, rows: [{ _id: 'a' }] }), row => row._id), /重复/);
  let factories = 0;
  assert.throws(() => main(['--execute'], () => { factories++; return run.admin; }), /explicit_appid_env_required/);
  assert.equal(factories, 0);
});

test('newer reset gates are preserved and compare-and-update refuses stale fields', () => {
  const run = fixture(2);
  run.users[0].tutorialRequiredVersion = 4;
  const receipt = preview(run.admin, target);
  run.users[1].tutorialResetAt = receipt.resetAt + 10;
  assert.equal(execute(run.admin, target, receipt).skipped, 1);
  assert.equal(run.users[0].tutorialRequiredVersion, 4);
  assert.equal(run.users[1].tutorialVersionSeen, 2);
  const race = fixture(1), raceReceipt = preview(race.admin, target), original = race.admin.wx;
  race.admin.wx = (endpoint, options) => { race.users[0].tutorialRequiredVersion = 5; return original(endpoint, options); };
  assert.equal(execute(race.admin, target, raceReceipt).failed, 1);
  assert.equal(race.users[0].tutorialVersionSeen, 2);
});

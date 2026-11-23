const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const clone = value => JSON.parse(JSON.stringify(value));

function fixture() {
  const memory = {}, calls = [], listeners = [];
  let owner = 'guest', generation = 0, remote = 0, resetAt = 0, offline = false, wait;
  let tutorial;
  const auth = {
    state: () => ({ openid: owner === 'guest' ? '' : owner, generation, status: owner === 'guest' ? 'guest' : 'authenticated' }),
    isAuthenticated: () => owner !== 'guest',
    requireSession: () => ({ openid: owner, generation }),
    check(snapshot) { if (snapshot.openid !== owner || snapshot.generation !== generation) throw this.error('account_changed'); },
    userCache: () => ({ tutorial: { tutorialVersionSeen: remote, tutorialResetAt: resetAt } }),
    error: code => Object.assign(new Error(code), { code }),
    async call(options) {
      calls.push(clone(options));
      if (wait) await wait;
      if (offline) throw auth.error('offline');
      return { result: { ok: true, openid: owner, user: { tutorialVersionSeen: 3, tutorialShownAt: 100, tutorialRequiredVersion: 3, tutorialResetAt: options.data.tutorialResetAt } } };
    },
    cacheUser(result) { tutorial.syncFromAccount(result); remote = result.user.tutorialVersionSeen; resetAt = result.user.tutorialResetAt || 0; },
    subscribe: listener => listeners.push(listener)
  };
  const wx = { getStorageSync: key => memory[key], setStorageSync: (key, value) => { memory[key] = clone(value); } };
  const tutorialModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../utils/tutorial.js'), 'utf8'), { module: tutorialModule, require: () => auth, wx, Date, setTimeout, clearTimeout });
  tutorial = tutorialModule.exports;
  const syncModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../utils/sync.js'), 'utf8'), {
    module: syncModule, wx, require: name => name === './auth.js' ? auth : name === './tutorial.js' ? tutorial : {}, setTimeout, clearTimeout
  });
  return { tutorial, sync: syncModule.exports, calls, memory,
    account(value) { owner = value; generation++; remote = 0; resetAt = 0; listeners.forEach(listener => listener()); },
    reset(value) { resetAt = value; },
    offline(value) { offline = value; }, defer(promise) { wait = promise; }
  };
}

test('optional tutorial sync never uploads old device state, guest state or another account completion', async () => {
  const run = fixture();
  run.memory.guyuji_tutorial_state_v1 = { tutorialVersionSeen: 2, tutorialShownAt: 99 };
  run.tutorial.markSeen(); await run.sync.syncTutorial();
  run.account('a');
  run.tutorial.syncFromAccount({ openid: 'a', user: { tutorialVersionSeen: 2 } });
  await run.sync.syncTutorial();
  assert.equal(run.calls.length, 0);
  run.tutorial.markSeen(); run.account('b'); await run.sync.syncTutorial();
  assert.equal(run.calls.length, 0);
  assert.equal(run.tutorial.shouldShow(), true);
});

test('offline completion retries only its current version and reset; successful response clears pending', async () => {
  const run = fixture(); run.account('a');
  const user = { tutorialVersionSeen: 0, tutorialRequiredVersion: 3, tutorialResetAt: 77 };
  run.reset(77);
  run.tutorial.syncFromAccount({ openid: 'a', user }); run.tutorial.markSeen();
  run.offline(true); await run.sync.syncTutorial();
  assert.equal(run.tutorial.completion().tutorialResetAt, 77);
  run.tutorial.syncFromAccount({ openid: 'a', user });
  run.offline(false); await run.sync.syncTutorial();
  assert.equal(run.calls.length, 2);
  assert.deepEqual(run.calls[1].data, { action: 'tutorial.complete', tutorialVersion: 3, tutorialResetAt: 77 });
  assert.equal(run.tutorial.completion(), null);
  assert.equal(run.tutorial.shouldShow(), false);
});

test('account change in flight cannot cache completion into the replacement account', async () => {
  const run = fixture(); run.account('a'); run.tutorial.markSeen();
  let release;
  run.defer(new Promise(resolve => { release = resolve; }));
  const result = run.sync.syncTutorial(); run.account('b'); release();
  await assert.rejects(result, { code: 'account_changed' });
  assert.equal(run.tutorial.shouldShow(), true);
  assert.equal(run.tutorial.completion(), null);
});

test('reset reflected in auth cache blocks old pending intent before making any call', async () => {
  const run = fixture(); run.account('a'); run.tutorial.markSeen(); run.reset(88);
  await run.sync.syncTutorial();
  assert.equal(run.calls.length, 0);
});

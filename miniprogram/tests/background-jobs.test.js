'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRunner } = require('../utils/background-jobs');

function fixture(options = {}) {
  const scheduled = [], cleared = [], modals = [], sheets = [], merges = [], kept = [], calls = [], resolutions = [];
  let owner = options.owner || 'owner-a';
  let authenticated = true;
  let listener = null;
  const deps = {
    auth: {
      isAuthenticated: () => authenticated,
      requireSession: () => ({ openid: owner }),
      check(snapshot) { if (!authenticated || snapshot.openid !== owner) throw Object.assign(new Error('account_changed'), { code: 'account_changed' }); },
      subscribe(callback) { listener = callback; return () => { listener = null; }; }
    },
    sync: {
      status: () => ({ dead: options.dead || 0 }),
      retryDead: () => calls.push('retryDead'),
      async syncAll() { calls.push('syncAll'); return options.results ? options.results.shift() : { ok: true }; },
      conflicts: () => options.syncConflicts || [],
      resolveConflict: (key, choice) => resolutions.push({ key, choice })
    },
    store: {
      localSources: () => options.sources || [],
      previewLocalSource: (key, currentOwner) => ({ key, owner: currentOwner, conflicts: options.conflicts || [] }),
      mergeLocalSource: (preview, choices) => merges.push({ preview, choices }),
      keepLocal: (currentOwner, key) => kept.push({ currentOwner, key })
    },
    wx: {
      showModal: modal => { modals.push(modal); if (options.modalResult) modal.success(options.modalResult); },
      showActionSheet: sheet => { sheets.push(sheet); if (options.sheetFail) sheet.fail({ errMsg: 'cancel' }); else if (options.sheetIndex !== undefined) sheet.success({ tapIndex: options.sheetIndex }); }
    },
    setTimeout: (fn, ms) => { const id = scheduled.reduce((maximum, item) => Math.max(maximum, item.id), 0) + 1; scheduled.push({ id, fn, ms }); return id; },
    clearTimeout: id => { cleared.push(id); const index = scheduled.findIndex(item => item.id === id); if (index >= 0) scheduled.splice(index, 1); }
  };
  return { deps, scheduled, cleared, modals, sheets, merges, kept, calls, resolutions,
    switchOwner(next) { owner = next; if (listener) listener({ status: 'authenticated' }); },
    logout() { authenticated = false; if (listener) listener({ status: 'logged_out' }); }
  };
}

test('background kicks share one in-flight sync run', async () => {
  const f = fixture();
  const runner = createRunner(f.deps);
  runner.init();
  runner.kick(0); runner.kick(0); runner.kick(0);
  assert.equal(f.scheduled.length, 1);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.filter(call => call === 'syncAll').length, 1);
});

test('transient incomplete sync retries with backoff and stops after a clean receipt', async () => {
  const f = fixture({ results: [{ ok: false, conflicts: 0 }, { ok: true }], dead: 1 });
  const runner = createRunner(f.deps);
  runner.init(); runner.kick(0);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.calls.includes('retryDead'));
  assert.equal(f.scheduled[0].ms, 60000);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.scheduled.length, 0);
});

test('network recovery and foreground kicks expedite an older backoff timer', async () => {
  const f = fixture({ results: [{ ok: false }, { ok: true }] });
  const runner = createRunner(f.deps);
  runner.kick(0);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.scheduled[0].ms, 60000);
  runner.kick(0);
  assert.deepEqual(f.cleared, [1]);
  assert.equal(f.scheduled[0].ms, 0);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.filter(call => call === 'syncAll').length, 2);
  assert.equal(f.scheduled.length, 0);
});

test('unowned local records need one plain-language confirmation before merge', async () => {
  const source = { key: 'guest', kept: false, data: {} };
  const f = fixture({ sources: [source], modalResult: { confirm: true } });
  const runner = createRunner(f.deps);
  const result = await runner.recoverOwnership();
  assert.equal(f.modals.length, 1);
  assert.doesNotMatch(f.modals[0].content, /同步|回执|冲突/);
  assert.equal(f.merges.length, 1);
  assert.equal(result[0].status, 'merged');
});

test('cancelling import preserves the local source without uploading it', async () => {
  const f = fixture({ sources: [{ key: 'guest', kept: false, data: {} }], modalResult: { confirm: false } });
  const runner = createRunner(f.deps);
  const result = await runner.recoverOwnership();
  assert.equal(f.merges.length, 0);
  assert.deepEqual(f.kept, [{ currentOwner: 'owner-a', key: 'guest' }]);
  assert.equal(result[0].status, 'kept');
});

test('trusted source merges silently while exact duplicates keep current records', async () => {
  const source = { key: 'guest', kept: false, data: { _owner: 'owner-a' } };
  const f = fixture({ sources: [source], conflicts: [{ key: 'cost:1', reason: 'duplicate' }] });
  const runner = createRunner(f.deps);
  const result = await runner.recoverOwnership();
  assert.equal(f.modals.length, 0);
  assert.equal(f.sheets.length, 0);
  assert.deepEqual(f.merges[0].choices, { 'cost:1': 'current' });
  assert.equal(result[0].status, 'merged');
});

test('a genuine content conflict always asks instead of silently overwriting', async () => {
  const source = { key: 'guest', kept: false, data: { _owner: 'owner-a' } };
  const f = fixture({ sources: [source], conflicts: [{ key: 'cost:1', reason: 'same_id' }], sheetIndex: 0 });
  const runner = createRunner(f.deps);
  await runner.recoverOwnership();
  assert.equal(f.sheets.length, 1);
  assert.doesNotMatch(f.sheets[0].alertText, /同步|回执/);
  assert.deepEqual(f.merges[0].choices, { 'cost:1': 'current' });
});

test('multiple unowned sources share one confirmation and cancellation preserves every source', async () => {
  const sources = [{ key: 'guest', kept: false }, { key: 'legacy', kept: false }];
  const f = fixture({ sources, modalResult: { cancel: true } });
  const runner = createRunner(f.deps);
  const result = await runner.recoverOwnership();
  assert.equal(f.modals.length, 1);
  assert.equal(f.merges.length, 0);
  assert.deepEqual(f.kept.map(item => item.key), ['guest', 'legacy']);
  assert.deepEqual(result.map(item => item.status), ['kept', 'kept']);
});

test('account switch while ownership confirmation is open cannot merge or hide records', async () => {
  const f = fixture({ sources: [{ key: 'guest', kept: false }] });
  const runner = createRunner(f.deps);
  const pending = runner.recoverOwnership();
  f.switchOwner('owner-b');
  f.modals[0].success({ confirm: true });
  assert.equal(await pending, null);
  assert.equal(f.merges.length, 0);
  assert.equal(f.kept.length, 0);
});

test('a real sync conflict gets a plain-language choice and resumes the same sync pipeline', async () => {
  const conflict = { key: 'command:one', col: 'costs', local: { amount: 100, note: '当前修改' }, remote: { amount: 200, note: '另一修改' } };
  const f = fixture({ results: [{ ok: false, conflicts: 1 }, { ok: true }], syncConflicts: [conflict], sheetIndex: 1 });
  const runner = createRunner(f.deps);
  runner.kick(0);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.resolutions, [{ key: 'command:one', choice: 'remote' }]);
  assert.match(f.sheets[0].alertText, /另一设备/);
  assert.doesNotMatch(f.sheets[0].alertText, /同步|回执|待上传/);
  assert.equal(f.calls.filter(call => call === 'syncAll').length, 2);
  assert.equal(f.scheduled.length, 0);
});

test('dismissing a real conflict leaves originals untouched without a retry loop', async () => {
  const conflict = { key: 'costs:one', col: 'costs', local: { amount: 100 }, remote: { amount: 200 } };
  const f = fixture({ results: [{ ok: false, conflicts: 1 }], syncConflicts: [conflict], sheetFail: true });
  const runner = createRunner(f.deps);
  runner.kick(0);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.resolutions.length, 0);
  assert.equal(f.scheduled.length, 0);
});

test('storage failure prompts once and keeps retrying without technical counters', async () => {
  const f = fixture({ results: [{ ok: false, storageError: true }, { ok: true }] });
  const runner = createRunner(f.deps);
  runner.kick(0);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.modals.length, 1);
  assert.match(f.modals[0].content, /不要清除应用数据/);
  f.scheduled.shift().fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.modals.length, 1);
  assert.equal(f.scheduled.length, 0);
});

test('logout clears a pending automatic run and native timers are unreferenced', () => {
  const f = fixture();
  const runner = createRunner(f.deps);
  runner.init(); runner.kick(1000);
  assert.equal(f.scheduled.length, 1);
  f.logout();
  assert.deepEqual(f.cleared, [1]);
  let unreferenced = false;
  const nativeFixture = fixture();
  const native = createRunner(Object.assign({}, nativeFixture.deps, { setTimeout: () => ({ unref() { unreferenced = true; } }) }));
  native.kick(60000);
  assert.equal(unreferenced, true);
});

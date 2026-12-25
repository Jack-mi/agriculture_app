const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticate } = require('./account-test-db');
const { createDatabase } = require('./ai-records-db');
const memory = {};
let service;
let failed = false;
let afterCall;
const calls = [];
global.wx = {
  getStorageSync: key => memory[key],
  setStorageSync: (key, value) => { memory[key] = structuredClone(value); },
  removeStorageSync: key => { delete memory[key]; },
  cloud: { init() {}, async callFunction({ name, data }) {
    calls.push(data.action);
    if (failed) throw new Error('offline');
    const response = await service.dispatch(memory.guyuji_openid, data);
    if (afterCall) await afterCall(data, response);
    return { result: response };
  } }
};
global.getApp = () => null;
authenticate('owner');
const store = require('../utils/store');
const sync = require('../utils/sync');
async function setup() {
  Object.keys(memory).forEach(key => delete memory[key]);
  authenticate('owner');
  failed = false; afterCall = null; calls.length = 0;
  const db = createDatabase();
  service = require('../../cloudfunctions/userRecords/service').createService(db);
  await db.collection('users').doc('fixture-owner').set({ data: { _openid: 'owner', status: 'active', version: 1 } });
  const sessionId = 'session_' + require('../../cloudfunctions/userRecords/auth').digest('a'.repeat(64));
  await db.collection('config').doc(sessionId).set({ data: { _openid: 'owner', userId: 'fixture-owner', expiresAt: Date.now() + 86400000 } });
  store.replaceAll({ _owner: 'owner' });
  sync.init('isolated');
  return db;
}
function createPlot() { return store.executeBusiness('plot.create', { id: 'plot', name: '验证地', areaDecimal: '10' }, { commandId: 'create' }); }
test('boundary save flushes only its base plot and leaves unrelated pending business untouched', async () => {
  const db = await setup();
  createPlot();
  store.executeBusiness('plot.create', { id: 'other', name: '暂不处理的地块', areaDecimal: '20' }, { commandId: 'other-create' });
  const result = await sync.flush({ plotId: 'plot' });
  assert.equal(result.errors, 0);
  assert.deepEqual(db.dump('plots').map(record => record._id), ['plot']);
  assert.equal(store.business.entry('create').status, 'cloudApplied');
  assert.notEqual(store.business.entry('other-create').status, 'cloudApplied');
  assert.ok(store.business.pending().some(entry => entry.command.commandId === 'other-create'));
  assert.equal(calls.filter(action => action === 'applyBusinessCommand').length, 1);
  await sync.flush();
  assert.deepEqual(db.dump('plots').map(record => record._id).sort(), ['other', 'plot']);
  assert.equal(store.business.pending().length, 0);
});
async function legacyLocateNoOp(selectedPosition) {
  const db = await setup(); createPlot(); await sync.flush();
  store.updateSync(data => { data.plots[0].cloudVersion = 'local-version'; });
  const payload = { plotId: 'plot', selectionReceiptId: 'selected-original', selectedPosition: selectedPosition || { lat: 31.2, lng: 121.4, address: '测试地址', source: 'user_selected', accuracy: 8, capturedAt: 1000 } };
  store.executeBusiness('plot.locate', payload, { commandId: 'original-locate' });
  const entry = store.business.entry('original-locate');
  assert.equal(entry.changes.length, 1);
  const cloudPlot = { ...entry.changes[0].next, cloudVersion: 'cloud-version', _openid: 'owner' };
  await db.collection('plots').doc('plot').set({ data: cloudPlot });
  const cloudCommand = { ...entry.command, expectedVersions: [{ collection: 'plots', id: 'plot', version: store.businessDomain.version(cloudPlot) }] };
  const submitted = await service.dispatch('owner', { action: 'applyBusinessCommand', command: cloudCommand, expectedOpenid: 'owner', sessionToken: 'a'.repeat(64) });
  assert.deepEqual(submitted.receipt.targetVersions, []);
  assert.deepEqual(submitted.receipt.affectedRecordIds, []);
  store.business.fail(entry.command.commandId, { code: 'RESULT_UNKNOWN' });
  calls.length = 0;
  const mutationId = 'mutation_' + require('../../cloudfunctions/userRecords/auth').digest('owner\0' + entry.command.commandId);
  return { db, entry, mutationId, receipt: submitted.receipt };
}
test('legacy plot.locate no-op closes through original flush using only bound query and real readback', async () => {
  const { db, entry, receipt } = await legacyLocateNoOp();
  const localBefore = structuredClone(store.plots.get('plot')), cloudBefore = db.dump('plots'), mutationsBefore = db.dump('config');
  assert.notEqual(store.businessDomain.version(localBefore), store.businessDomain.version(cloudBefore[0]));
  const result = await sync.flush();
  assert.equal(result.pending, 0, JSON.stringify({ entry: store.business.entry(entry.command.commandId), calls }));
  assert.equal(result.errors, 0);
  assert.deepEqual(calls, ['getBusinessCommand', 'readBusiness']);
  assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
  assert.deepEqual(store.business.entry(entry.command.commandId).receipt.targetVersions, receipt.targetVersions);
  assert.deepEqual(store.business.entry(entry.command.commandId).receipt.affectedRecordIds, []);
  assert.deepEqual(store.plots.get('plot'), { ...localBefore, cloudVersion: cloudBefore[0].cloudVersion });
  assert.deepEqual(db.dump('plots'), cloudBefore);
  assert.deepEqual(db.dump('config'), mutationsBefore);
});
test('legacy locate no-op accepts only the old missing GCJ02 default without replaying a write', async () => {
  const { db, entry, receipt } = await legacyLocateNoOp();
  const legacyPlot = db.dump('plots')[0];
  delete legacyPlot.coordinateSystem;
  delete legacyPlot._id;
  await db.collection('plots').doc('plot').set({ data: legacyPlot });
  const cloudBefore = db.dump('plots'), mutationsBefore = db.dump('config');
  const replay = store.businessDomain.execute({ plots: [{ ...cloudBefore[0], coordinateSystem: 'gcj02' }] }, { commandId: entry.command.commandId, commandType: entry.command.commandType, payload: entry.command.payload }, { now: entry.command.occurredAtMs });
  assert.equal(replay.changes.length, 0, JSON.stringify(replay.changes));
  const result = await sync.flush();
  assert.equal(result.pending, 0, JSON.stringify({ entry: store.business.entry(entry.command.commandId), calls }));
  assert.equal(result.conflicts, 0);
  assert.equal(store.business.entry(entry.command.commandId).status, 'cloudApplied');
  assert.deepEqual(store.business.entry(entry.command.commandId).receipt.targetVersions, receipt.targetVersions);
  assert.deepEqual(db.dump('plots'), cloudBefore);
  assert.deepEqual(db.dump('config'), mutationsBefore);
  assert.deepEqual(calls, ['getBusinessCommand', 'readBusiness']);
});
test('legacy no-op read failure remains pending and original flush recovers without business replay', async () => {
  const { entry } = await legacyLocateNoOp();
  const dispatch = service.dispatch;
  service.dispatch = async (owner, event) => {
    if (event.action === 'readBusiness') throw new Error('readback-offline');
    return dispatch(owner, event);
  };
  await sync.flush();
  assert.equal(store.business.pending().length, 1);
  assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
  service.dispatch = dispatch;
  await sync.flush();
  assert.equal(store.business.pending().length, 0);
  assert.ok(!calls.includes('applyBusinessCommand'));
});
test('legacy locate no-op survives pull-before-flush and automatic syncAll without replay', async t => {
  for (const automatic of [false, true]) await t.test('syncAll:' + automatic, async () => {
    const { db, entry } = await legacyLocateNoOp();
    const cloudBefore = db.dump('plots'), mutationsBefore = db.dump('config');
    if (!automatic) {
      await sync.pull();
      assert.equal(store.business.entry(entry.command.commandId).status, 'conflict');
    }
    const result = await (automatic ? sync.syncAll() : sync.flush());
    assert.equal(result.pending, 0);
    assert.equal(result.conflicts, 0);
    if (automatic) assert.equal(result.ok, true);
    assert.equal(store.business.entry(entry.command.commandId).status, 'cloudApplied');
    assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
    assert.ok(calls.includes('getBusinessCommand'));
    assert.ok(calls.includes('readBusiness'));
    assert.ok(!calls.includes('applyBusinessCommand'));
    assert.deepEqual(db.dump('plots'), cloudBefore);
    assert.deepEqual(db.dump('config'), mutationsBefore);
  });
});
test('stale locate no-op readback cannot clear a real conflict observed by concurrent pull', async t => {
  for (const initialStatus of ['failed', 'conflict']) await t.test(initialStatus, async () => {
    const { db, entry } = await legacyLocateNoOp();
    if (initialStatus === 'conflict') await sync.pull();
    assert.equal(store.business.entry(entry.command.commandId).status, initialStatus);
    store.executeBusiness('plot.update', { id: 'plot', patch: { name: '保留后继' } }, { commandId: 'concurrent-successor' });
    const localBefore = structuredClone(store.plots.get('plot')), mutationsBefore = db.dump('config');
    let journalAfterPull, cloudAfterPull;
    afterCall = async (data, response) => {
      if (data.action !== 'readBusiness') return;
      assert.equal(response.record.lat, 31.2);
      await db.collection('plots').doc('plot').update({ data: { lat: 31.3 } });
      await sync.pull();
      const current = store.business.entry(entry.command.commandId);
      assert.equal(current.status, 'conflict');
      assert.equal(current.error, 'VERSION_CONFLICT');
      assert.equal(current.remoteChanges[0].record.lat, 31.3);
      assert.equal(response.record.lat, 31.2);
      journalAfterPull = structuredClone(store.db()._commandJournal);
      cloudAfterPull = db.dump('plots');
    };
    const result = await sync.flush();
    afterCall = null;
    assert.ok(journalAfterPull);
    assert.equal(result.pending, 2);
    assert.equal(result.conflicts, 1);
    assert.equal(result.errors, 1);
    const current = store.business.entry(entry.command.commandId);
    assert.equal(current.status, 'conflict');
    assert.equal(current.error, 'VERSION_CONFLICT');
    assert.equal(current.noOpVerification, undefined);
    assert.deepEqual(current.command, entry.command);
    assert.deepEqual(store.db()._commandJournal, journalAfterPull);
    assert.deepEqual(store.plots.get('plot'), localBefore);
    assert.deepEqual(db.dump('plots'), cloudAfterPull);
    assert.deepEqual(db.dump('config'), mutationsBefore);
    assert.ok(calls.includes('getBusinessCommand'));
    assert.ok(calls.includes('readBusiness'));
    assert.ok(!calls.includes('applyBusinessCommand'));
  });
});
test('concurrent pull of the same proven cloudVersion-only difference permits locate no-op confirmation', async t => {
  for (const initialStatus of ['failed', 'conflict']) await t.test(initialStatus, async () => {
    const { db, entry } = await legacyLocateNoOp();
    if (initialStatus === 'conflict') await sync.pull();
    assert.equal(store.business.entry(entry.command.commandId).status, initialStatus);
    const localBefore = structuredClone(store.plots.get('plot')), cloudBefore = db.dump('plots'), mutationsBefore = db.dump('config');
    let observedPull = false;
    afterCall = async (data, response) => {
      if (data.action !== 'readBusiness') return;
      await sync.pull();
      const current = store.business.entry(entry.command.commandId);
      assert.equal(current.status, 'conflict');
      assert.equal(current.remoteChanges[0].record.cloudVersion, response.record.cloudVersion);
      assert.equal(current.remoteChanges[0].record.lat, response.record.lat);
      observedPull = true;
    };
    const result = await sync.flush();
    afterCall = null;
    assert.equal(observedPull, true);
    assert.equal(result.pending, 0);
    assert.equal(result.conflicts, 0);
    assert.equal(result.errors, 0);
    const current = store.business.entry(entry.command.commandId);
    assert.equal(current.status, 'cloudApplied');
    assert.deepEqual(current.command, entry.command);
    assert.equal(current.noOpVerification.target.version, store.businessDomain.version(cloudBefore[0]));
    assert.equal(current.remoteChanges, undefined);
    assert.deepEqual(store.plots.get('plot'), { ...localBefore, cloudVersion: cloudBefore[0].cloudVersion });
    assert.deepEqual(db.dump('plots'), cloudBefore);
    assert.deepEqual(db.dump('config'), mutationsBefore);
    assert.ok(!calls.includes('applyBusinessCommand'));
  });
});
test('verified no-op translates version metadata for queued and newly created successors', async t => {
  for (const queued of [false, true]) await t.test('queued:' + queued, async () => {
    const { db, entry } = await legacyLocateNoOp();
    const original = structuredClone(entry.command);
    const edit = () => store.executeBusiness('plot.update', { id: 'plot', patch: { name: '合法更正' } }, { commandId: 'after-locate' });
    if (queued) edit();
    const localBefore = structuredClone(store.plots.get('plot'));
    await sync.flush();
    if (!queued) {
      assert.deepEqual(store.plots.get('plot'), { ...localBefore, cloudVersion: 'cloud-version' });
      edit();
      await sync.flush();
    }
    assert.equal(store.business.pending().length, 0);
    assert.equal(sync.status().conflicts, 0);
    assert.equal(db.dump('plots')[0].name, '合法更正');
    assert.equal(store.plots.get('plot').cloudVersion, 'cloud-version');
    assert.deepEqual(store.business.entry(original.commandId).command, original);
    assert.deepEqual(store.business.entry('after-locate').command.payload, { id: 'plot', patch: { name: '合法更正' } });
    assert.equal(db.dump('config').filter(row => row.commandId === original.commandId).length, 1);
    assert.equal(calls.filter(action => action === 'applyBusinessCommand').length, 1);
  });
});
test('pull-before-flush preserves the queued successor chain and translates only proven plot versions', async () => {
  const { db, entry } = await legacyLocateNoOp();
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '第一步' } }, { commandId: 'first-successor' });
  store.executeBusiness('plot.update', { id: 'plot', patch: { areaDecimal: '12' } }, { commandId: 'second-successor' });
  const localBefore = structuredClone(store.plots.get('plot'));
  const originals = ['first-successor', 'second-successor'].map(id => store.business.entry(id));
  const result = await sync.syncAll();
  assert.equal(result.ok, true);
  assert.equal(result.pending, 0);
  assert.equal(result.conflicts, 0);
  assert.deepEqual(store.plots.get('plot'), { ...localBefore, cloudVersion: 'cloud-version' });
  assert.equal(db.dump('plots')[0].name, '第一步');
  assert.equal(db.dump('plots')[0].area, 12);
  assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
  for (const original of originals) {
    const applied = store.business.entry(original.command.commandId);
    assert.equal(applied.status, 'cloudApplied');
    assert.deepEqual(applied.command.payload, original.command.payload);
    assert.equal(applied.command.payloadHash, original.command.payloadHash);
    assert.deepEqual(applied.dependencies, original.dependencies);
    assert.equal(applied.command.expectedVersions[0].version, store.businessDomain.version(applied.changes[0].previous));
    assert.equal(applied.receipt.targetVersions[0].version, store.businessDomain.version(applied.changes[0].next));
  }
  assert.equal(calls.filter(action => action === 'applyBusinessCommand').length, 2);
});
test('a real successor conflict remains pending after the original no-op is proven', async () => {
  const { db, entry } = await legacyLocateNoOp();
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '需要核对' } }, { commandId: 'conflicting-successor' });
  const next = store.business.entry('conflicting-successor'), dispatch = service.dispatch;
  service.dispatch = async (owner, event) => {
    if (event.action === 'applyBusinessCommand') await db.collection('plots').doc('plot').update({ data: { area: 11 } });
    return dispatch(owner, event);
  };
  await sync.flush();
  assert.equal(store.business.entry(entry.command.commandId).status, 'cloudApplied');
  assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
  assert.equal(store.business.entry(next.command.commandId).status, 'conflict');
  assert.equal(store.business.entry(next.command.commandId).error, 'VERSION_CONFLICT');
  assert.equal(store.business.pending().length, 1);
  assert.deepEqual(store.business.entry(next.command.commandId).command.payload, next.command.payload);
  assert.equal(db.dump('plots')[0].area, 11);
  assert.equal(db.dump('plots')[0].name, '验证地');
  assert.equal(store.plots.get('plot').name, '需要核对');
  assert.ok(!db.dump('config').some(row => row.commandId === next.command.commandId));
});
test('conflicted locate commands only query persisted no-ops and never replay or translate invalid proof', async t => {
  for (const variant of ['missing command', 'nonempty receipt', 'wrong hash', 'location conflict', 'GCJ02 conflict', 'metadata conflict']) await t.test(variant, async () => {
    const { db, entry, mutationId } = await legacyLocateNoOp();
    store.executeBusiness('plot.update', { id: 'plot', patch: { name: '保留后继' } }, { commandId: 'untouched-successor' });
    await sync.pull();
    if (variant === 'missing command') await db.collection('config').doc(mutationId).remove();
    else if (variant === 'nonempty receipt' || variant === 'wrong hash') {
      const mutation = db.dump('config').find(row => row._id === mutationId);
      await db.collection('config').doc(mutationId).update({ data: variant === 'wrong hash' ? { payloadHash: '0'.repeat(16) } : { receipt: { ...mutation.receipt, targetVersions: entry.receipt.targetVersions, affectedRecordIds: ['plot'] } } });
    } else await db.collection('plots').doc('plot').update({ data: variant === 'location conflict' ? { lat: 31.3 } : variant === 'GCJ02 conflict' ? { coordinateSystem: 'wgs84' } : { locationAccuracy: 9 } });
    const successorBefore = store.business.entry('untouched-successor'), localBefore = structuredClone(store.plots.get('plot'));
    const plotsBefore = db.dump('plots'), mutationsBefore = db.dump('config');
    calls.length = 0;
    const result = await sync.flush();
    assert.equal(result.pending, 2);
    assert.equal(store.business.entry(entry.command.commandId).status, 'conflict');
    assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
    assert.deepEqual(store.business.entry('untouched-successor'), successorBefore);
    assert.deepEqual(store.plots.get('plot'), localBefore);
    assert.deepEqual(db.dump('plots'), plotsBefore);
    assert.deepEqual(db.dump('config'), mutationsBefore);
    assert.ok(calls.includes('getBusinessCommand'));
    assert.ok(!calls.includes('applyBusinessCommand'));
  });
});
test('late no-op conflict proof cannot translate queued successors after account generation changes', async t => {
  for (const action of ['getBusinessCommand', 'readBusiness']) await t.test(action, async () => {
    const { entry } = await legacyLocateNoOp();
    store.executeBusiness('plot.update', { id: 'plot', patch: { name: '迟到保护' } }, { commandId: 'late-successor' });
    await sync.pull();
    const successorBefore = store.business.entry('late-successor'), localBefore = structuredClone(store.plots.get('plot'));
    afterCall = data => { if (data.action === action) { require('../utils/auth').invalidateFixture('checking'); authenticate('owner'); } };
    await assert.rejects(sync.flush(), /account_changed/);
    afterCall = null;
    assert.equal(store.business.entry(entry.command.commandId).status, 'conflict');
    assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
    assert.deepEqual(store.business.entry('late-successor'), successorBefore);
    assert.deepEqual(store.plots.get('plot'), localBefore);
    await sync.flush();
    assert.equal(store.business.pending().length, 0);
  });
});
test('legacy locate no-op honors domain defaults and optional metadata without inventing a receipt', async () => {
  const { entry } = await legacyLocateNoOp({ lat: 31.2, lng: 121.4 });
  assert.equal(entry.changes[0].next.address, '');
  assert.equal(entry.changes[0].next.locationSource, 'user_selected');
  assert.equal(entry.changes[0].next.coordinateSystem, 'gcj02');
  assert.equal(entry.changes[0].next.locationAccuracy, null);
  assert.equal(entry.changes[0].next.locationCapturedAt, null);
  await sync.flush();
  assert.equal(store.business.pending().length, 0);
  assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
  assert.deepEqual(store.business.entry(entry.command.commandId).receipt.targetVersions, []);
});
test('store rejects bare empty receipt and stale account proof before changing the original journal', async () => {
  const { db, entry, receipt, mutationId } = await legacyLocateNoOp();
  const before = store.business.entry(entry.command.commandId);
  assert.throws(() => store.business.acknowledge(entry.command.commandId, receipt, []), { code: 'RESULT_UNKNOWN' });
  assert.deepEqual(store.business.entry(entry.command.commandId), before);
  const account = require('../utils/auth').requireSession(), mutation = db.dump('config').find(row => row._id === mutationId);
  const proof = { account, commandIdentity: { owner: 'owner', commandId: entry.command.commandId, commandType: entry.command.commandType, payloadHash: entry.command.payloadHash }, changedRefs: mutation.changedRefs };
  const record = { ...entry.changes[0].next, cloudVersion: 'cloud-version' };
  const records = [{ collection: 'plots', id: 'plot', version: store.businessDomain.version(record), record }];
  require('../utils/auth').invalidateFixture('checking'); authenticate('owner');
  assert.throws(() => store.business.acknowledge(entry.command.commandId, receipt, records, proof), /account_changed/);
  assert.deepEqual(store.business.entry(entry.command.commandId), before);
});
test('unsaved malicious empty apply receipt cannot substitute for an authenticated persisted command', async () => {
  const { db, entry, receipt, mutationId } = await legacyLocateNoOp();
  await db.collection('config').doc(mutationId).remove();
  const before = db.dump('plots'), dispatch = service.dispatch;
  service.dispatch = async (owner, event) => event.action === 'applyBusinessCommand' ? { ok: true, status: 'cloudApplied', receipt } : dispatch(owner, event);
  await sync.flush();
  assert.equal(store.business.pending().length, 1);
  assert.equal(store.business.entry(entry.command.commandId).error, 'RESULT_UNKNOWN');
  assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
  assert.deepEqual(db.dump('plots'), before);
  assert.ok(!db.dump('config').some(row => row._id === mutationId));
});
test('legacy no-op refuses conflicts, wrong targets, metadata drift and malformed or unbound receipts', async t => {
  const variants = [
    ['latitude conflict', { lat: 31.3 }], ['longitude conflict', { lng: 121.5 }],
    ['GCJ02 required', { coordinateSystem: 'wgs84' }], ['address conflict', { address: '其他地址' }],
    ['source conflict', { locationSource: 'gps' }], ['accuracy conflict', { locationAccuracy: 9 }],
    ['capture time conflict', { locationCapturedAt: 1001 }], ['unrelated field conflict', { area: 11 }],
    ['deleted target', { deletedAt: 1000 }], ['wrong record id', { id: 'wrong' }], ['missing record', null]
  ];
  for (const [name, patch] of variants) await t.test(name, async () => {
    const { entry } = await legacyLocateNoOp(), dispatch = service.dispatch;
    service.dispatch = async (owner, event) => {
      const response = await dispatch(owner, event);
      if (event.action === 'readBusiness') response.record = patch === null ? null : { ...response.record, ...patch, ...(patch.id ? { _id: patch.id } : {}) };
      return response;
    };
    await sync.flush();
    assert.equal(store.business.pending().length, 1);
    assert.equal(store.business.entry(entry.command.commandId).error, 'RESULT_UNKNOWN');
    assert.ok(!calls.includes('applyBusinessCommand'));
  });
  for (const variant of ['wrong hash', 'wrong type', 'wrong owner', 'wrong commandId', 'wrong selection', 'missing identity', 'missing receipt', 'missing targets', 'nonempty affected', 'not applied', 'wrong receipt command', 'wrong receipt type', 'changed refs', 'wrong local target', 'grouped command']) await t.test(variant, async () => {
    const { db, entry, mutationId } = await legacyLocateNoOp();
    if (variant === 'wrong selection' || variant === 'wrong local target' || variant === 'grouped command') store.updateSync(data => {
      const pending = data._commandJournal.find(item => item.command.commandId === entry.command.commandId);
      if (variant === 'wrong selection') pending.command.payload.selectionReceiptId = 'another-selection';
      if (variant === 'wrong local target') pending.receipt.targetVersions[0].id = 'wrong';
      if (variant === 'grouped command') pending.command.operations = [{ commandType: 'plot.locate', payload: pending.command.payload }];
    });
    if (variant === 'missing identity') {
      const dispatch = service.dispatch;
      service.dispatch = async (owner, event) => { const response = await dispatch(owner, event); if (event.action === 'getBusinessCommand') delete response.commandIdentity; return response; };
    } else {
      const mutation = db.dump('config').find(row => row._id === mutationId), receipt = structuredClone(mutation.receipt);
      if (variant === 'missing targets') delete receipt.targetVersions;
      if (variant === 'nonempty affected') receipt.affectedRecordIds = ['plot'];
      if (variant === 'not applied') receipt.actionStatus = 'localSavedAwaitingSync';
      if (variant === 'wrong receipt command') receipt.commandId = 'other-command';
      if (variant === 'wrong receipt type') receipt.commandType = 'cost.update';
      await db.collection('config').doc(mutationId).update({ data: { receipt: variant === 'missing receipt' ? null : receipt,
        ...(variant === 'wrong hash' ? { payloadHash: '0'.repeat(16) } : {}),
        ...(variant === 'wrong type' ? { commandType: 'cost.update' } : {}),
        ...(variant === 'wrong owner' ? { _openid: 'other' } : {}),
        ...(variant === 'wrong commandId' ? { commandId: 'other-command' } : {}),
        ...(variant === 'changed refs' ? { changedRefs: [{ collection: 'plots', id: 'plot', version: '0'.repeat(16) }] } : {})
      } });
    }
    await sync.flush();
    assert.equal(store.business.pending().length, 1);
    assert.ok(!calls.includes('applyBusinessCommand'));
  });
});
test('late legacy no-op query and readback cannot acknowledge after account or same-owner generation change', async t => {
  for (const action of ['getBusinessCommand', 'readBusiness']) for (const sameOwner of [false, true]) await t.test(action + ':' + sameOwner, async () => {
    const { entry } = await legacyLocateNoOp();
    afterCall = data => {
      if (data.action !== action) return;
      if (sameOwner) { require('../utils/auth').invalidateFixture('checking'); authenticate('owner'); }
      else { authenticate('other'); store.replaceAll({ _owner: 'other' }); }
    };
    await assert.rejects(sync.flush(), /account_changed/);
    afterCall = null;
    if (!sameOwner) { assert.equal(store.business.pending().length, 0); authenticate('owner'); }
    assert.equal(store.business.pending().length, 1);
    assert.deepEqual(store.business.entry(entry.command.commandId).command, entry.command);
    await sync.flush();
    assert.equal(store.business.pending().length, 0);
    assert.ok(!calls.includes('applyBusinessCommand'));
  });
});
test('an empty receipt cannot confirm a real money change even with a persisted matching command identity', async () => {
  const db = await setup(); createPlot();
  store.executeBusiness('season.start', { id: 'season', plotId: 'plot', crop: 'wheat', sowDate: '2026-01-01' });
  store.executeBusiness('cost.create', { id: 'money', dir: 'out', date: '2026-11-05', category: 'mach', totalCents: 10000, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unpaid', party: '测试作业方' } });
  await sync.flush();
  store.executeBusiness('debt.settle', { costId: 'money', payment: { id: 'payment', amountCents: 3000, occurredOn: '2026-11-05', timePrecision: 'date' } }, { commandId: 'real-money' });
  const command = store.business.entry('real-money').command;
  await service.dispatch('owner', { action: 'applyBusinessCommand', command, expectedOpenid: 'owner', sessionToken: 'a'.repeat(64) });
  const mutation = db.dump('config').find(row => row.commandId === command.commandId);
  await db.collection('config').doc(mutation._id).update({ data: { changedRefs: [], receipt: { ...mutation.receipt, targetVersions: [], affectedRecordIds: [] } } });
  calls.length = 0;
  await sync.flush();
  assert.equal(store.business.entry('real-money').error, 'RESULT_UNKNOWN');
  assert.equal(store.business.pending().length, 1);
  assert.equal(store.businessDomain.paidCents(db.dump('costs')[0]), 3000);
  assert.deepEqual(store.business.entry('real-money').command, command);
  assert.ok(!calls.includes('applyBusinessCommand'));
});
test('dedicated AI review uses the original cloud action binding and restores its receipt', async () => {
  const db = await setup(); createPlot(); await sync.flush();
  const domain = store.businessDomain, requestId = 'delete-request', actionId = requestId + ':0';
  const draft = { type: 'plot.remove', actionId, reqId: requestId, plotId: 'plot' };
  const key = require('../../cloudfunctions/userRecords/auth').digest('owner\0' + requestId);
  await db.collection('advisorRequests').doc(key).set({ data: { _openid: 'owner', reqId: requestId, threadKey: 'fixture', status: 'succeeded', scopeRange: { filter: {}, q: '', version: 1 }, result: { actions: [draft] } } });
  const card = domain.actionCard(draft, store.db(), '2026-11-05');
  const entry = require('../utils/advisor-entry');
  const token = await entry.prepareReview(card);
  const review = entry.readReview(token, 'plot.remove');
  const command = review.command;
  assert.ok(command.impactReviewId && command.impactHash);
  assert.equal(command.actionId, actionId);
  assert.equal(review.changes.length, 1);
  const result = await require('../utils/chat').executeReviewed(card, command);
  assert.equal(result.status, 'cloudApplied'); assert.equal(db.dump('plots').length, 0);
  assert.equal(db.dump('advisorActions')[0].status, 'cloudApplied');
  assert.equal(db.dump('advisorActions')[0].confirmedCommand.commandId, command.commandId);
  const duplicate = await require('../utils/chat').executeReviewed(card, command);
  assert.equal(duplicate.duplicate, true); assert.equal(db.dump('config').filter(row => row.commandId === command.commandId).length, 1);
});
test('archived cloud-applied commands retain record status only while the readback version matches', async () => {
  await setup(); createPlot(); await sync.flush();
  store.executeBusiness('plot.create', { id: 'other', name: '另一块测试地', areaDecimal: '2' }); await sync.flush();
  assert.equal(store.business.entry('create').command.archived, true);
  assert.equal(store.business.recordState('plots', 'plot'), '已保存');
  store.updateSync(data => { data.plots.find(row => row.id === 'plot').name = '未经同步的新值'; return true; });
  assert.equal(store.business.recordState('plots', 'plot'), '已保存');
});
test('cloudApplied acknowledgement requires actual record readback and restores the original command after a read failure', async () => {
  const db = await setup(); createPlot();
  const original = service.dispatch;
  let denyRead = true;
  service.dispatch = async (owner, event) => {
    if (denyRead && event.action === 'readBusiness' && event.collection === 'plots') return { ok: true, record: null };
    return original(owner, event);
  };
  try {
    await sync.flush();
    assert.equal(db.dump('plots').length, 1);
    assert.notEqual(store.business.entry('create').status, 'cloudApplied');
    denyRead = false; await sync.flush();
    assert.equal(db.dump('plots').length, 1);
    assert.equal(store.business.entry('create').status, 'cloudApplied');
  } finally { service.dispatch = original; }
});
const FINANCE_PAGES = new Set(['report', 'stock', 'recurring', 'tags', 'trash', 'funds', 'budget', 'keypanel', 'balance', 'ledger-settings']);
function businessPage(name, query, effects, options = {}) {
  const fs = require('node:fs'), vm = require('node:vm'), Module = require('node:module'), path = require('node:path');
  const filename = name === 'plot-edit'
    ? path.join(__dirname, '../subpackages/plot/edit.js')
    : FINANCE_PAGES.has(name)
      ? path.join(__dirname, '../subpackages/finance', name, name + '.js')
      : path.join(__dirname, '../pages', name, name + '.js');
  const nativeRequire = Module.createRequire(filename);
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Page: value => { definition = value; }, require: requested => requested.endsWith('/weather.js') ? { fillSeason: async () => {} } : nativeRequire(requested), wx: global.wx, getApp: global.getApp, setTimeout: options.immediate ? fn => (fn(), 0) : () => 0, clearTimeout, Date, Promise }, { filename });
  const page = Object.assign({}, definition, { data: structuredClone(definition.data || {}), setData(patch) {
    Object.entries(patch).forEach(([key, value]) => {
      const segments = key.replace(/\[(\d+)\]/g, '.$1').split('.');
      let target = this.data;
      for (const segment of segments.slice(0, -1)) target = target[segment] || (target[segment] = {});
      target[segments.at(-1)] = value;
    });
  }, getOpenerEventChannel() { return { emit: (event, payload) => effects.events.push({ event, payload }) }; } });
  if (page.onLoad) page.onLoad(query || {});
  return page;
}
test('最终页面链经新命令与同步闭环：建地开季、库存农事费用、收获结款、下一季与往季删恢复', async () => {
  const db = await setup(), U = require('../utils/util'), domain = require('../utils/business-domain');
  const originalToday = U.today;
  const effects = { routes: [], messages: [], modals: [], events: [] };
  const originals = Object.fromEntries(['showToast', 'showModal', 'setNavigationBarTitle', 'navigateBack', 'navigateTo', 'redirectTo', 'switchTab'].map(key => [key, wx[key]]));
  Object.assign(wx, { showToast: options => effects.messages.push(options.title), showModal: options => effects.modals.push(options), setNavigationBarTitle() {}, navigateBack() {}, navigateTo: options => effects.routes.push(options.url), redirectTo: options => effects.routes.push(options.url), switchTab: options => effects.routes.push(options.url) });
  U.today = () => '2026-11-05';
  try {
    const plotEditor = businessPage('plot-edit', {}, effects);
    plotEditor.setData({ name: '闭环验证地', area: '10' });
    plotEditor.save();
    const plot = store.plots.all()[0];
    assert.ok(plot, effects.messages.join(';'));
    assert.equal(plot.lat, undefined);
    const seasonEditor = businessPage('season-new', { plotId: plot.id }, effects);
    seasonEditor.setData({ crop: 'corn', sowDate: '2026-06-01', variety: '测试品种', seedRate: '3' });
    seasonEditor.save();
    const season = store.seasons.current(plot.id);
    assert.ok(season, effects.messages.join(';'));
    const stock = businessPage('stock', {}, effects);
    stock.initStock();
    stock.setData({ 'move.name': '验证肥', 'move.qty': '10', 'move.price': '10', 'move.date': '2026-06-01', 'move.unit': '袋' });
    stock.save();
    assert.equal(store.stock.find('验证肥').onHand, 10);
    store.executeBusiness('task.create', { id: 'flow-task', seasonId: season.id, title: '施肥', dueStart: '2026-06-02', dueEnd: '2026-06-02', source: 'user' });
    const log = businessPage('log-edit', { seasonId: season.id, date: '2026-06-02', taskId: 'flow-task' }, effects);
    log.onShow();
    log.setData({ ops: { '施肥': true }, areaMu: '10', stockChoice: 'deduct', materials: [{ type: '化肥', name: '验证肥', rate: '2', unit: '袋', quantityBasis: 'total' }], text: '真实页面方法夹具' });
    await log.saveWithCost();
    const savedLog = store.logs.bySeason(season.id)[0];
    assert.ok(savedLog, effects.messages.join(';'));
    assert.equal(store.stock.find('验证肥').onHand, 8);
    assert.equal(store.tasks.get('flow-task').status, 'done');
    assert.equal(store.costs.all().length, 0);
    const route = new URL(effects.routes.at(-1), 'https://fixture.invalid');
    assert.equal(route.pathname, '/pages/cost-edit/cost-edit');
    const costEditor = businessPage('cost-edit', Object.fromEntries(route.searchParams), effects);
    costEditor.setData({ amountExpr: '100', pendingPayments: [{ id: 'pay1', amountCents: 10000, occurredOn: '2026-06-02', method: '现金' }] });
    costEditor.recalc();
    await costEditor.save(false);
    assert.equal(store.costs.all().length, 1, effects.messages.join(';'));
    assert.equal(store.costs.all()[0].logId, savedLog.id);
    assert.equal(domain.paidCents(store.costs.all()[0]), 10000);
    const harvest = businessPage('harvest', { id: season.id }, effects);
    harvest.setData({ date: '2026-09-01', yieldJin: '10000', withIncome: true, saleSelection: 'new', soldQty: '4000', price: '1.2', saleAmount: '4800', settle: 'partial', paidAmount: '2000', party: '验证粮站', saleDate: '2026-11-04', paymentDate: '2026-11-04' });
    harvest.save();
    const sale = store.costs.all().find(record => record.cat === 'grain');
    assert.ok(sale, effects.messages.join(';'));
    assert.equal(domain.paidCents(sale), 200000);
    const debt = businessPage('report', { view: 'debt', seasonId: season.id }, effects);
    debt.openDetail({ currentTarget: { dataset: { id: sale.id } } });
    debt.setData({ 'settle.amount': '800', 'settle.date': '2026-11-05' });
    debt.doSettle();
    assert.equal(domain.paidCents(store.costs.get(sale.id)), 280000);
    assert.equal(store.costs.all().length, 2);
    const next = businessPage('season-new', { plotId: plot.id }, effects);
    next.setData({ crop: 'wheat', sowDate: '2026-11-05' }); next.save();
    const current = store.seasons.current(plot.id);
    assert.notEqual(current.id, season.id);
    const correction = businessPage('harvest', { id: season.id }, effects);
    correction.setData({ yieldJin: '11000', withIncome: false }); correction.save();
    assert.equal(store.seasons.get(season.id).yieldJin, 11000);
    assert.equal(store.costs.all().length, 2);
    assert.equal(domain.paidCents(store.costs.get(sale.id)), 280000);
    const seasonPage = businessPage('season', { id: season.id }, effects);
    seasonPage.delSeason(); effects.modals.at(-1).success({ confirm: true });
    assert.equal(store.seasons.get(season.id), undefined);
    assert.equal(store.stock.find('验证肥').onHand, 8);
    const trash = businessPage('trash', {}, effects);
    trash.restore({ currentTarget: { dataset: { col: 'seasons', id: season.id } } });
    effects.modals.at(-1).success({ confirm: true });
    assert.ok(store.seasons.get(season.id), effects.messages.join(';'));
    assert.equal(store.seasons.current(plot.id).id, current.id);
    failed = true; await sync.flush();
    assert.ok(store.business.pending().length > 0);
    assert.equal(db.dump('costs').length, 0);
    failed = false;
    const synced = await sync.flush();
    assert.equal(synced.pending, 0, JSON.stringify({ pending: store.business.pending().map(entry => ({ type: entry.command.commandType, status: entry.status, error: entry.error })), status: sync.status() }));
    await sync.pull();
    assert.equal(db.dump('plots').length, 1);
    assert.equal(db.dump('seasons').length, 2);
    assert.equal(db.dump('costs').length, 2);
    assert.equal(db.dump('seasons').find(record => record.id === season.id).yieldJin, 11000);
    assert.equal(domain.paidCents(db.dump('costs').find(record => record.id === sale.id)), 280000);
    assert.equal(db.dump('tags')[0].stock[0].onHand, 8);
    assert.equal(db.dump('logs')[0].id, savedLog.id);
    assert.equal(db.dump('tasks')[0].status, 'done');
  } finally { U.today = originalToday; Object.assign(wx, originals); }
});

test('分期待补列表按固化期数停止，并给每期独立金额和身份', async () => {
  await setup();
  store.executeBusiness('recurring.create', { id: 'install', name: '分期', dir: 'out', category: 'asset', frequency: 'month', startAt: '2026-08-31', day: 31, calc: { mode: 'fixed' }, installTotalCents: 10000, installPeriods: 3 });
  const due = store.recurring.dueOccurrences('2026-11-05');
  assert.deepEqual(due.map(item => [item.occurrenceKey, item.dueDate, item.amount]), [['install:I:1', '2026-08-31', 33.33], ['install:I:2', '2026-09-30', 33.33], ['install:I:3', '2026-10-31', 33.34]]);
});

test('离线连续改同记录保留完整命令链，恢复后顺序提交且不合并', async () => {
  const db = await setup();
  createPlot();
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '更正名称' } }, { commandId: 'edit' });
  assert.deepEqual(store.business.entry('edit').dependencies, ['create']);
  failed = true;
  await sync.flush();
  assert.equal(store.business.pending().length, 2);
  assert.equal(store.plots.get('plot').name, '更正名称');
  failed = false;
  const result = await sync.flush();
  assert.equal(result.pending, 0);
  assert.equal(db.dump('plots')[0].name, '更正名称');
  assert.equal(db.dump('config').filter(row => row.commandId).length, 2);
});
test('拉取旧云快照及硬删对账不能覆盖或清掉未上传本机命令', async () => {
  const db = await setup();
  createPlot();
  await sync.pull();
  assert.equal(store.plots.get('plot').name, '验证地');
  await sync.flush();
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '本机未上传' } }, { commandId: 'edit' });
  await sync.pull();
  assert.equal(store.plots.get('plot').name, '本机未上传');
  await db.collection('plots').doc('plot').update({ data: { name: '另一设备' } });
  await sync.pull();
  assert.equal(store.plots.get('plot').name, '本机未上传');
  assert.equal(store.business.entry('edit').status, 'conflict');
  assert.equal(sync.status().commandConflicts, 1);
});
test('legacy父记录先同步，新命令不被最新legacy镜像提前覆盖', async () => {
  const db = await setup();
  store.plots.save({ id: 'plot', name: '旧接口建地', area: 10 });
  const command = store.executeBusiness('plot.update', { id: 'plot', patch: { name: '新命令更名' } }, { commandId: 'update' });
  assert.ok(store.business.entry('update').legacyDependencies.length);
  await sync.flush();
  assert.equal(store.business.entry('update').status, 'cloudApplied');
  assert.equal(db.dump('plots')[0].name, '新命令更名');
  assert.ok(calls.indexOf('writeBusiness') < calls.indexOf('applyBusinessCommand'));
  assert.equal(command.receipt.localStatus, 'saved');
});
test('无关legacy冲突不阻断AI新账入账，冲突原件仍保留待核对', async () => {
  const db = await setup();
  const card = await costCard(db, draftCost());
  store.plots.save({ id: 'unrelated', name: '本机旧地块', area: 10 });
  await db.collection('plots').doc('unrelated').set({ data: { _openid: 'owner', id: 'unrelated', name: '云端另一版本', area: 20 } });
  afterCall = data => {
    if (data.action === 'markBusinessLocalSaved') store.updateSync(current => {
      current._commandJournal.at(-1).legacyDependencies = structuredClone(current._outbox);
    });
  };
  const result = await require('../utils/chat').executeConfirmed(card);
  assert.equal(result.status, 'cloudApplied');
  assert.equal(db.dump('costs').length, 1);
  assert.equal(sync.status().conflicts, 1);
  assert.equal(store.plots.get('unrelated').name, '本机旧地块');
});
test('云端已提交后换账号的迟到回执不进入新账号，原命令重试查询幂等', async () => {
  const db = await setup();
  createPlot();
  afterCall = data => { if (data.action === 'applyBusinessCommand') { authenticate('other'); store.replaceAll({ _owner: 'other' }); } };
  await assert.rejects(sync.flush(), /account_changed/);
  assert.equal(store.plots.all().length, 0);
  assert.equal(store.business.pending().length, 0);
  afterCall = null; authenticate('owner');
  assert.equal(store.business.pending().length, 1);
  await sync.flush();
  assert.equal(store.business.pending().length, 0);
  assert.equal(db.dump('plots').length, 1);
});

test('写入已提交但回执丢失，原命令恢复不重复结款，往季更正不变更归属', async () => {
  const db = await setup(), domain = require('../utils/business-domain');
  createPlot();
  store.executeBusiness('season.start', { id: 'past', plotId: 'plot', crop: 'wheat', sowDate: '2026-01-01' }, { commandId: 'open-past' });
  store.executeBusiness('harvest.upsert', { mode: 'single', seasonId: 'past', date: '2026-06-01', yieldJinDecimal: '1000' }, { commandId: 'harvest-past' });
  store.executeBusiness('season.start', { id: 'current', plotId: 'plot', crop: 'corn', sowDate: '2026-06-02' }, { commandId: 'open-current' });
  store.executeBusiness('cost.create', { id: 'original', dir: 'in', date: '2026-06-01', category: 'grain', totalCents: 10000, allocationLedger: [{ seasonId: 'past', originSeasonId: 'past', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unpaid', party: '粮站' } }, { commandId: 'original-cost' });
  await sync.flush();
  store.executeBusiness('debt.settle', { costId: 'original', payment: { id: 'payment', amountCents: 3000, occurredOn: '2026-11-05', timePrecision: 'date' } }, { commandId: 'payment-command' });
  afterCall = data => { if (data.action === 'applyBusinessCommand' && data.command?.commandId === 'payment-command') throw new Error('response-lost-after-commit'); };
  await sync.flush();
  assert.equal(domain.paidCents(db.dump('costs')[0]), 3000);
  assert.equal(store.business.pending().length, 1);
  afterCall = null;
  await sync.flush();
  store.executeBusiness('harvest.upsert', { mode: 'single', seasonId: 'past', date: '2026-06-01', yieldJinDecimal: '1100' }, { commandId: 'correct-past' });
  await sync.flush(); await sync.pull();
  assert.equal(store.business.pending().length, 0);
  assert.equal(db.dump('costs').length, 1);
  assert.equal(domain.totalCents(db.dump('costs')[0]), 10000);
  assert.equal(domain.paidCents(db.dump('costs')[0]), 3000);
  assert.equal(db.dump('config').filter(row => row.commandId === 'payment-command').length, 1);
  assert.equal(db.dump('costs')[0].allocationLedger[0].seasonId, 'past');
  assert.equal(store.seasons.current('plot').id, 'current');
  assert.equal(store.seasons.get('past').yieldJin, 1100);
});

async function costCard(db, action) {
  const snapshot = { _owner: 'owner', plots: [{ id: 'plot', name: '验证地', area: 10 }], seasons: [{ id: 'season', plotId: 'plot', crop: 'wheat', sowDate: '2026-01-01', status: 'growing' }] };
  if (!store.seasons.get('season')) {
    store.replaceAll(snapshot);
    for (const collection of ['plots', 'seasons']) for (const row of snapshot[collection]) await db.collection(collection).doc(row.id).set({ data: { ...row, _openid: 'owner' } });
  }
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  const reqId = 'req-' + action.type;
  await records.begin('owner', { reqId, ctxKey: 'g', message: '测试原账' });
  const result = await records.finish('owner', reqId, { ok: true, reply: '请核对', actions: [action] }, 'isolated-model');
  const chat = require('../utils/chat'), chatlog = require('../utils/chatlog');
  const response = chat.responseResult(result, {});
  chatlog.save({}, { msgs: [{ id: 'ai:' + reqId, role: 'ai', text: response.reply, cards: response.cards }], cards: Object.fromEntries(response.cards.map(card => [card.id, card])) });
  assert.equal(response.cards.length, 1);
  return response.cards[0];
}
function draftCost() { return { type: 'cost.create', cost: { seasonIds: ['season'], date: '2026-11-05', cat: 'mach', sub: '飞防', money: { mode: 'fixed', amount: 120 }, note: '金额已说，结款没说' } }; }

test('revised draft survives cloud history roundtrip with empty attachments and explicit cleared expression', async () => {
  const db = await setup();
  const domain = require('../utils/business-domain');
  const chat = require('../utils/chat');
  const chatlog = require('../utils/chatlog');
  const entry = require('../utils/advisor-entry');
  const original = await costCard(db, draftCost());
  const payload = { ...original.payload, totalCents: 12100, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 12100, attributionState: 'active' }], attachments: [], expr: null };
  const edited = await entry.updateDraft({ card: original, context: {}, owner: 'owner' }, payload);
  await chatlog.flush();
  const recovered = (await chatlog.pull({})).cards[edited.id];
  assert.deepEqual(recovered.payload.attachments, []);
  assert.equal(recovered.payload.expr, null);
  assert.equal(recovered.scopeDigest, edited.scopeDigest);
  assert.equal((await chat.executeConfirmed(recovered)).ok, true);
  assert.equal(db.dump('costs').length, 1);
  assert.equal(domain.totalCents(db.dump('costs')[0]), 12100);
});

test('history preserves payment opening inclusion and attachment refs without local paths', async () => {
  await setup();
  const chatlog = require('../utils/chatlog');
  const card = { id: 'payment-roundtrip', actionId: 'payment-roundtrip', reqId: 'request-roundtrip', type: 'cost.create', payload: { totalCents: 100, settlement: { state: 'paid', initialPayments: [{ id: 'payment', amountCents: 100, occurredOn: '2026-11-05', timePrecision: 'date', accountKey: 'cash', openingInclusion: { openingRevision: 3, included: true, source: 'userConfirmed' } }] }, attachments: [{ name: '测试图片', fileID: 'cloud://fixture/attachment', size: 10, localPath: '/private/local' }] }, scopeDigest: 'scope-roundtrip' };
  chatlog.save({}, { msgs: [{ id: 'message-roundtrip', role: 'ai', text: '待核对', cards: [card] }], cards: { [card.id]: card } });
  await chatlog.flush();
  const recovered = (await chatlog.pull({})).cards[card.id];
  assert.deepEqual(recovered.payload.settlement.initialPayments[0].openingInclusion, { openingRevision: 3, included: true, source: 'userConfirmed' });
  assert.deepEqual(recovered.payload.attachments, [{ name: '测试图片', fileID: 'cloud://fixture/attachment', size: 10 }]);
  assert.equal(recovered.scopeDigest, card.scopeDigest);
});
test('被读取的未同步父记录也建立依赖，失败时不提前提交引用它的账', async () => {
  const db = await setup();
  createPlot();
  store.executeBusiness('season.start', { id: 'read-season', plotId: 'plot', crop: 'wheat', sowDate: '2026-01-01' }, { commandId: 'parent-season' });
  store.executeBusiness('log.create', { id: 'read-log', seasonId: 'read-season', date: '2026-11-05', ops: ['巡田'], text: '待传父记录', stockChoice: 'recordOnly', materials: [] }, { commandId: 'parent-log' });
  store.executeBusiness('cost.create', { id: 'read-cost', dir: 'out', date: '2026-11-05', category: 'mach', totalCents: 10000, allocationLedger: [{ seasonId: 'read-season', originSeasonId: 'read-season', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unknown' }, logId: 'read-log' }, { commandId: 'child-cost' });
  assert.ok(store.business.entry('child-cost').dependencies.includes('parent-log'));
  const dispatch = service.dispatch.bind(service);
  service.dispatch = (owner, event) => event.action === 'applyBusinessCommand' && event.command.commandId === 'parent-log' ? Promise.reject(new Error('temporary')) : dispatch(owner, event);
  await sync.flush();
  assert.equal(db.dump('costs').length, 0);
  assert.equal(store.business.entry('child-cost').status, 'localSavedAwaitingSync');
  service.dispatch = dispatch;
  await sync.flush();
  assert.equal(db.dump('logs').length, 1);
  assert.equal(db.dump('costs').length, 1);
  assert.equal(store.business.pending().length, 0);
});
test('品种和耕作默认清单只读不改业务版本，明确增删才保存同步', async () => {
  const db = await setup(); createPlot(); await sync.flush();
  const before = structuredClone(store.db());
  assert.ok(store.varieties.list('wheat').length);
  assert.ok(store.tillage.list().length);
  assert.deepEqual(store.db(), before);
  store.varieties.add('wheat', '新测试品种');
  store.tillage.add('新测试耕作');
  await sync.flush();
  assert.ok(db.dump('tags')[0].variety.wheat.includes('新测试品种'));
  assert.ok(db.dump('tags')[0].tillage.includes('新测试耕作'));
  store.varieties.remove('wheat', '新测试品种');
  store.tillage.remove('新测试耕作');
  await sync.flush();
  assert.equal(db.dump('tags')[0].variety.wheat.includes('新测试品种'), false);
  assert.equal(db.dump('tags')[0].tillage.includes('新测试耕作'), false);
});
test('AI原账确认默认结款未知，本机与云回执分开，重复点击和跨设备重放不重复', async () => {
  const db = await setup();
  const chat = require('../utils/chat'), chatlog = require('../utils/chatlog');
  const card = await costCard(db, draftCost());
  assert.equal(card.payload.settlement.state, 'unknown');
  const results = await Promise.all([chat.executeConfirmed(card), chat.executeConfirmed(card)]);
  assert.ok(results.every(result => result.ok));
  assert.equal(store.costs.all().length, 1);
  assert.equal(db.dump('costs').length, 1);
  assert.equal(store.costs.all()[0].settlement.state, 'unknown');
  assert.equal(chatlog.actionReceipt(card).status, 'cloudApplied');
  assert.equal(store.business.pending().length, 0);
  delete memory[chatlog.PREFIX + 'owner'];
  assert.equal((await chat.executeConfirmed(card)).duplicate, true);
  assert.equal(db.dump('costs').length, 1);
});

test('old season removal receipt is verified by record identity and permits only exact order migration of pending restore', async () => {
  const db = await setup();
  await costCard(db, draftCost());
  const domain = require('../utils/business-domain');
  const makeCost = id => ({ id, dir: 'out', date: '2026-11-05', category: 'agri', subtypeName: '种子', totalCents: 100, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 100, attributionState: 'active' }], settlement: { state: 'unknown' } });
  store.executeBusiness('cost.create', makeCost('z-record'));
  store.executeBusiness('cost.create', makeCost('a-record'));
  await sync.flush();
  store.executeBusiness('season.remove', { seasonId: 'season' }, { commandId: 'legacy-remove' });
  await sync.flush();
  const original = store.business.entry('legacy-remove');
  const oldSeason = structuredClone(original.changes.find(change => change.collection === 'seasons').next);
  oldSeason.deletionInfo.shares.reverse();
  store.updateSync(data => {
    data.seasons.find(season => season.id === 'season').deletionInfo.shares = structuredClone(oldSeason.deletionInfo.shares);
    const entry = data._commandJournal.find(item => item.command.commandId === 'legacy-remove');
    entry.changes.find(change => change.collection === 'seasons').next = structuredClone(oldSeason);
    entry.receipt.targetVersions.reverse();
    entry.receipt.targetVersions.find(target => target.collection === 'seasons').version = domain.fingerprint(oldSeason);
    entry.status = 'failed';
  });
  store.executeBusiness('season.restore', { seasonId: 'season' }, { commandId: 'legacy-restore' });
  store.updateSync(data => { data._commandJournal.find(item => item.command.commandId === 'legacy-restore').command.expectedVersions.find(target => target.collection === 'seasons').version = domain.fingerprint(oldSeason); });
  await sync.flush();
  assert.equal(store.business.entry('legacy-remove').status, 'cloudApplied');
  assert.equal(store.business.entry('legacy-restore').status, 'cloudApplied');
  assert.equal(db.dump('seasons')[0].deletedAt, undefined);
  assert.equal(db.dump('costs').length, 2);
  assert.equal(store.business.pending().length, 0);
  const wrong = { ...original.receipt, targetVersions: original.receipt.targetVersions.map(target => ({ ...target, version: target.collection === 'costs' ? '0000000000000000' : target.version })) };
  assert.throws(() => store.business.acknowledge('legacy-remove', wrong), error => error.code === 'RESULT_UNKNOWN');
});
test('AI本机保存后断网不报云完成，重连原命令继续提交', async () => {
  const db = await setup();
  const chat = require('../utils/chat'), chatlog = require('../utils/chatlog');
  const card = await costCard(db, draftCost());
  afterCall = data => { if (data.action === 'beginBusinessAction') failed = true; };
  const result = await chat.executeConfirmed(card);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'localSavedAwaitingSync');
  assert.equal(store.costs.all().length, 1);
  assert.equal(db.dump('costs').length, 0);
  failed = false; afterCall = null;
  await sync.flush();
  assert.equal(db.dump('costs').length, 1);
  assert.equal((await chat.executeConfirmed(card)).duplicate, true);
  assert.equal(chatlog.actionReceipt(card).status, 'cloudApplied');
});
test('AI修改原账只更新一个编号，未提金额保留，草稿工具历史能还原patch', async () => {
  const db = await setup();
  const chat = require('../utils/chat');
  const created = await costCard(db, draftCost());
  await chat.executeConfirmed(created);
  const original = store.costs.all()[0];
  const card = await costCard(db, { type: 'cost.update', costId: original.id, patch: { note: '更正原备注' } });
  await chat.executeConfirmed(card);
  assert.equal(db.dump('costs').length, 1);
  assert.equal(db.dump('costs')[0].note, '更正原备注');
  assert.equal(db.dump('costs')[0].totalCents, 12000);
});

test('现代命令待上传范围快照包含原账、金额与准确待上传来源', async () => {
  const db = await setup();
  await costCard(db, draftCost());
  store.executeBusiness('cost.create', { id: 'manual', dir: 'out', date: '2026-11-05', category: 'mach', totalCents: 10000, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unknown' } });
  const snapshot = require('../utils/ledger-range').snapshot({});
  assert.equal(snapshot.pending, true);
  assert.equal(snapshot.records[0].totalCents, 10000);
  assert.equal(snapshot.records[0].settlement.state, 'unknown');
  assert.equal(snapshot.pendingCommands.length, 1);
});

test('账户页汇总与明细统一起点，跨年到账用到账日而不是原账日', async () => {
  await setup();
  const snapshot = { _owner: 'owner', tags: { accounts: [{ key: 'wallet', name: '验证钱包', openingKnown: true, openingCents: 100000, openingDate: '2026-11-05', openingAsOfAt: '2026-11-05T12:00:00', openingRevision: 1 }], accountsVer: 2 }, costs: [{ id: 'sale', dir: 'in', date: '2025-06-01', totalCents: 30000, settlement: { state: 'paid' }, settlements: [{ id: 'payment', amountCents: 30000, accountKey: 'wallet', occurredOn: '2026-11-05', occurredAt: '2026-11-05T10:00:00' }] }] };
  store.replaceAll(snapshot);
  const stats = require('../utils/stats');
  const row = stats.accountRows().rows.find(item => item.key === 'wallet');
  assert.equal(row.balance, 1000);
  assert.equal(row.income, 300);
  assert.equal(row.balance, store.accounts.summary('2026-11-05').find(item => item.key === 'wallet').balance);
  assert.equal(stats.accountRows(cost => cost.date.startsWith('2026-11')).rows.find(item => item.key === 'wallet').income, 300);
  assert.equal(stats.accountRows(cost => cost.date.startsWith('2025')).rows.find(item => item.key === 'wallet').income, 0);
});

test('附件上传回填不改变已确认业务版本，待传原命令恢复后仍只落一笔', async () => {
  const db = await setup();
  await costCard(db, draftCost());
  const payload = { id: 'attached', dir: 'out', date: '2026-11-05', category: 'mach', totalCents: 10000, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unknown' }, attachments: [{ name: '收据', size: 3, localPath: 'wxfile://receipt' }] };
  store.executeBusiness('cost.create', payload, { commandId: 'attached-command' });
  const version = store.businessDomain.version(store.costs.get('attached'));
  const payloadHash = store.business.entry('attached-command').command.payloadHash;
  const fileID = 'cloud://isolated/receipt.jpg';
  const ticket = 'file_' + require('../../cloudfunctions/userRecords/auth').digest(fileID);
  await db.collection('config').doc(ticket).set({ data: { _openid: 'owner', costId: 'attached', fileID, kind: 'attachments', verified: true } });
  store.costs.setAttachmentFile('attached', 0, fileID, payload.attachments[0]);
  assert.equal(store.businessDomain.version(store.costs.get('attached')), version);
  assert.equal(store.business.entry('attached-command').command.payloadHash, payloadHash);
  assert.equal(store.outbox().filter(entry => entry.col === 'costs').length, 0);
  await sync.flush();
  assert.equal(store.business.pending().length, 0);
  assert.equal(db.dump('costs').length, 1);
  assert.equal(db.dump('costs')[0].attachments[0].fileID, fileID);
});

test('多季农事AI确认同一事务保存每季原记录和按亩材料，取消或重试不重复扣', async () => {
  const db = await setup();
  await costCard(db, draftCost());
  const season = { id: 'season2', plotId: 'plot2', crop: 'corn', sowDate: '2026-01-01', status: 'growing' };
  store.replaceAll({ ...store.db(), plots: store.plots.all().concat({ id: 'plot2', name: '第二地', area: 20 }), seasons: store.seasons.all().concat(season), tags: { ...store.db().tags, stockInit: true, stock: [{ id: 'stock', name: '肥料', unit: '袋', onHand: 20 }] } });
  for (const collection of ['plots', 'seasons']) for (const record of store.db()[collection]) await db.collection(collection).doc(record.id).set({ data: { ...record, _openid: 'owner' } });
  await db.collection('tags').doc('tags-owner').set({ data: { ...store.db().tags, _openid: 'owner' } });
  const card = await costCard(db, { type: 'log.create', log: { seasonIds: ['season', 'season2'], date: '2026-11-05', ops: ['施肥'], text: '各亩用0.1袋', materials: [{ type: '化肥', name: '肥料', rate: 0.1, unit: '袋/亩' }], areaMu: 10 } });
  const updated = await require('../utils/advisor-entry').updateDraft({ owner: 'owner', card, context: {} }, { ...card.payload, stockChoice: 'deduct' });
  Object.assign(card, updated);
  const chat = require('../utils/chat');
  const result = await chat.executeConfirmed(card);
  assert.equal(result.ok, true);
  assert.equal(db.dump('logs').length, 2);
  assert.equal(db.dump('tags')[0].stock[0].onHand, 17);
  assert.equal(store.logs.bySeason('season').length, 1);
  assert.equal(store.logs.bySeason('season2').length, 1);
  await chat.executeConfirmed(card);
  assert.equal(db.dump('tags')[0].stock[0].onHand, 17);
  assert.equal(db.dump('logs').length, 2);
});

test('新增预算账户和库存规范工具共用真实草稿确认事务与回执', async () => {
  const db = await setup(); await costCard(db, draftCost());
  store.replaceAll({ ...store.db(), tags: { ...store.db().tags, stock: [{ id: 'testfert', name: '验证肥', unit: '袋', onHand: 0 }] } });
  await db.collection('tags').doc('tags-owner').set({ data: { ...store.db().tags, _openid: 'owner' } });
  const chat = require('../utils/chat');
  const proposals = [
    { type: 'budget.set', payload: { seasonId: 'season', mode: 'total', totalCents: 200000 } },
    { type: 'accounts.update', payload: { listPatch: [{ operation: 'create', accountKey: 'testbank', values: { name: '验证银行卡', openingCents: 10000, openingDate: '2026-11-01', openingKnown: true } }] } },
    { type: 'stock.initialize', payload: { itemId: 'testfert', name: '验证肥', baseUnit: '袋', openingQtyDecimal: '10', openingOn: '2026-11-01', quantityOnly: true } },
    { type: 'stock.move', payload: { itemId: 'testfert', direction: 'out', quantityDecimal: '2', baseUnit: '袋', occurredOn: '2026-11-05', timePrecision: 'date', recordOnly: false } }
  ];
  for (const proposal of proposals) {
    const card = await costCard(db, proposal);
    const result = await chat.executeConfirmed(card);
    assert.equal(result.ok, true);
    assert.equal((await chat.executeConfirmed(card)).duplicate, true);
  }
  assert.equal(store.seasons.budget('season').total, 2000);
  assert.equal(store.accounts.items().find(item => item.key === 'testbank').openingCents, 10000);
  assert.equal(store.stock.find('验证肥').onHand, 8);
  assert.equal(db.dump('tags')[0].stock.find(item => item.id === 'testfert').onHand, 8);
  assert.equal(db.dump('tags')[0].stockMoves.length, 1);
});

test('明确农事与费用一次确认原子保存，重复确认和失败均不留半张记录', async () => {
  const db = await setup(); await costCard(db, draftCost());
  const proposal = { type: 'log.create', log: { seasonIds: ['season'], date: '2026-11-05', ops: ['浇水'], text: '实际浇水', stockChoice: 'recordOnly', materials: [] }, cost: { date: '2026-11-05', dir: 'out', cat: 'mach', sub: '水泵', money: { mode: 'fixed', amount: 120 }, settlement: { state: 'paid' } } };
  const card = await costCard(db, proposal);
  const chat = require('../utils/chat');
  const outcome = await chat.executeConfirmed(card);
  assert.equal(outcome.ok, true);
  assert.equal(db.dump('logs').length, 1);
  assert.equal(db.dump('costs').length, 1);
  assert.equal(db.dump('costs')[0].logId, db.dump('logs')[0]._id);
  assert.equal(db.dump('costs')[0].totalCents, 12000);
  assert.equal(require('../utils/business-domain').paidCents(db.dump('costs')[0]), 12000);
  await chat.executeConfirmed(card);
  assert.equal(db.dump('costs').length, 1);
  const broken = { ...card, actionId: 'broken-group', id: 'broken-group', payload: { ...card.payload, cost: { ...card.payload.cost, settlement: { state: 'partial', paidCents: 999999 } } } };
  const domain = require('../utils/business-domain');
  const operations = domain.actionOperations(broken, store.db(), '2026-11-05');
  assert.throws(() => domain.execute(store.db(), { commandId: 'broken', commandType: 'log.create', payload: operations[0].payload, operations }, { today: '2026-11-05' }));
  assert.equal(store.db().logs.length, 1);
});

test('已同步命令精简为幂等证据，未同步链和原记录仍保留', async () => {
  const db = await setup();
  createPlot();
  await sync.flush();
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '修改1' } }, { commandId: 'edit1' });
  const archived = store.business.entry('create');
  assert.equal(archived.command.archived, true);
  assert.deepEqual(archived.changes, []);
  assert.equal(store.executeBusiness('plot.create', { id: 'plot', name: '验证地', areaDecimal: '10' }, { commandId: 'create' }).duplicate, true);
  assert.throws(() => store.executeBusiness('plot.create', { id: 'plot', name: '错误覆盖', areaDecimal: '10' }, { commandId: 'create' }), error => error.code === 'id_conflict');
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '修改2' } }, { commandId: 'edit2' });
  assert.equal(store.business.entry('edit1').changes[0].next.name, '修改1');
  assert.deepEqual(store.business.entry('edit2').dependencies, ['edit1']);
  await sync.flush();
  assert.equal(db.dump('plots')[0].name, '修改2');
});
test('A本机已保存但尚未上云，B只提交原已确认命令再拉取，不执行第二个本机命令', async () => {
  const db = await setup();
  const chat = require('../utils/chat'), chatlog = require('../utils/chatlog');
  const card = await costCard(db, draftCost());
  afterCall = data => { if (data.action === 'beginBusinessAction') failed = true; };
  await chat.executeConfirmed(card);
  const deviceA = structuredClone(memory);
  afterCall = null; failed = false;
  delete memory[chatlog.PREFIX + 'owner'];
  store.replaceAll({ ...store.db(), costs: [], _commandJournal: [] });
  const result = await chat.executeConfirmed(card);
  assert.equal(result.recovered, true);
  assert.equal(store.business.pending().length, 0);
  assert.equal(db.dump('costs').length, 1);
  assert.equal(store.costs.all().length, 1);
  Object.assign(memory, deviceA); authenticate('owner');
  store.replaceAll(deviceA[store.KEY].accounts.owner);
  await sync.flush();
  assert.equal(db.dump('costs').length, 1);
});

test('命令冲突只能经用户核对产生新链，不刷新旧expectedVersion重放', async () => {
  const db = await setup();
  createPlot(); await sync.flush();
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '本机想保留' } }, { commandId: 'conflicted' });
  const old = structuredClone(store.business.entry('conflicted').command);
  await db.collection('plots').doc('plot').update({ data: { name: '另一设备更改' } });
  await sync.pull();
  const conflict = sync.conflicts().find(item => item.commandId === 'conflicted');
  assert.ok(conflict);
  sync.resolveConflict(conflict.key, 'local');
  assert.equal(store.business.entry('conflicted').status, 'rejected');
  assert.deepEqual(store.business.entry('conflicted').command.expectedVersions, old.expectedVersions);
  assert.equal(store.business.pending().length, 1);
  assert.notEqual(store.business.pending()[0].command.commandId, 'conflicted');
  await sync.flush();
  assert.equal(db.dump('plots')[0].name, '本机想保留');
  assert.equal(store.business.pending().length, 0);
});
test('选择云端版本归档整个本机待传链，不留后继僵死或覆盖无关记录', async () => {
  const db = await setup(); createPlot(); await sync.flush();
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '本机一' } }, { commandId: 'first' });
  store.executeBusiness('plot.update', { id: 'plot', patch: { name: '本机二' } }, { commandId: 'second' });
  await db.collection('plots').doc('plot').update({ data: { name: '云端保留' } });
  await sync.pull();
  sync.resolveConflict('command:first', 'remote');
  assert.equal(store.plots.get('plot').name, '云端保留');
  assert.equal(store.business.entry('first').status, 'rejected');
  assert.equal(store.business.entry('second').status, 'rejected');
  assert.equal(store.business.pending().length, 0);
  assert.equal(sync.status().conflicts, 0);
});
test('新建地块保存后必进开季，开季页锁定地块并可跳过或回地块详情', async () => {
  await setup();
  const effects = { routes: [], messages: [], modals: [], events: [] };
  const originals = Object.fromEntries(['showToast', 'showModal', 'setNavigationBarTitle', 'navigateBack', 'navigateTo', 'redirectTo', 'switchTab'].map(key => [key, wx[key]]));
  Object.assign(wx, {
    showToast: options => effects.messages.push(options.title), showModal: options => effects.modals.push(options),
    setNavigationBarTitle() {}, navigateBack() { effects.routes.push('BACK'); },
    navigateTo: options => effects.routes.push(options.url), redirectTo: options => effects.routes.push(options.url), switchTab: options => effects.routes.push(options.url)
  });
  try {
    const editor = businessPage('plot-edit', {}, effects, { immediate: true });
    editor.setData({ name: '新建流程地', area: '12' });
    editor.save();
    const plot = store.plots.all().find(record => record.name === '新建流程地');
    assert.ok(plot, effects.messages.join(';'));
    assert.match(effects.routes.at(-1), /^\/pages\/season-new\/season-new\?plotId=[^&]+&from=create$/);

    const season = businessPage('season-new', { plotId: plot.id, from: 'create' }, effects);
    assert.equal(season.data.fromCreate, true);
    assert.equal(season.data.lockedPlot.id, plot.id);
    season.pickPlot({ currentTarget: { dataset: { id: 'other' } } });
    assert.equal(season.data.plotId, plot.id);
    season.skipSeason();
    assert.equal(effects.routes.at(-1), '/pages/plot-detail/plot-detail?plotId=' + encodeURIComponent(plot.id));

    const opener = businessPage('season-new', { plotId: plot.id, from: 'create' }, effects, { immediate: true });
    opener.setData({ crop: 'wheat', sowDate: '2026-11-10' });
    opener.save();
    assert.ok(store.seasons.current(plot.id), effects.messages.join(';'));
    assert.equal(effects.routes.at(-1), '/pages/plot-detail/plot-detail?plotId=' + encodeURIComponent(plot.id));

    const edit = businessPage('plot-edit', { id: plot.id }, effects, { immediate: true });
    edit.setData({ name: '新建流程地改名', loading: false });
    edit.save();
    assert.equal(effects.routes.at(-1), 'BACK');
  } finally { Object.assign(wx, originals); }
});

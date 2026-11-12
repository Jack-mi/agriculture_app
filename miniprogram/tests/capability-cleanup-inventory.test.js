'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../utils/business-domain');
const { createInventory } = require('../../scripts/capability-cleanup-inventory');

function fixture() {
  const originalTags = { stock: [{ id: 'original-stock' }], stockMoves: [], accounts: [{ key: 'cash' }], recurring: [], templates: [], log: [] };
  return {
    'workflow.json': {
      runId: 'e2e_mw9u02wi', owner: 'owner', environment: 'env', threadKey: 'e2e_mw9u02wi', reqIds: ['original-req'], created: ['plots:plot-created'],
      before: { plots: [{ id: 'original-plot' }], seasons: [], costs: [{ id: 'original-cost' }], logs: [], tasks: [], memory: [], weather: {}, tags: originalTags },
      beforeCloudTags: originalTags,
      evidence: { 'cost.create': { reqId: 'req-1', actionId: 'req-1:0', commandId: 'ai_req-1:0:command', targetRefs: [{ collection: 'costs', id: 'original-cost' }] } },
      nativePending: { id: 'plot.locate', reqId: 'req-pending', actionId: 'req-pending:0', status: 'awaiting_action_time_confirmation' }
    },
    'ai-full-workflow.json': {
      runId: 'e2e_mw9u02wi_fullAI', threadKey: 'e2e_mw9u02wi_fullAI', created: [], reqIds: [], evidence: {},
      before: { tags: { ...originalTags, stock: [{ id: 'original-stock' }, { id: 'fixedAI-stock' }] } }, beforeCloudTags: null,
      aiFixtures: { stock: 'fixedAI-stock', rule: 'fixedAI-rule', commandIds: ['fixedAI:prepare:0'] }
    },
    'parallel-fixtures.json': { commands: ['fixedAI:prepare:1'], plotIds: ['fixedAI-plot'], seasonIds: ['fixedAI-season'], costId: 'fixedAI-cost', stockItemId: 'fixedAI-stock', ruleId: 'fixedAI-rule', accountKeys: ['fixedAI-account'] },
    'ai-parallel-collection.json': { cases: { custom: {
      status: 'draft_verified_awaiting_real_confirmation', reqId: 'fixed-req', input: { ctxKey: 'fixed-thread' }, draft: { actionId: 'fixed-req:0' },
      confirmation: { status: 'cloudApplied', commandId: 'fixed-command', journal: { command: { commandId: 'fixed-command', commandType: 'memory.create', actionId: 'fixed-req:0', requestId: 'fixed-req', payload: { id: 'fixedAI-memory' } } } }
    } } },
    'runtime-evidence.json': { originalVersions: { 'costs:fixedAI-runtime-cost': 'v1', 'costs:original-cost': 'v0' }, cases: { installment: { status: 'collecting', commands: { period: { commandId: 'fixedAI:runtime:command', status: 'cloud_dispatching' } } } } },
    'test-account-quota-receipt.json': { accessId: 'advisor_test_access_owner', before: null }
  };
}

test('inventory keeps fixedAI handles and rejects original before IDs', () => {
  const inventory = createInventory(fixture());
  const keys = inventory.business.map(row => row.collection + ':' + row.id);
  for (const key of ['plots:fixedAI-plot', 'seasons:fixedAI-season', 'costs:fixedAI-cost', 'costs:fixedAI-runtime-cost', 'memory:fixedAI-memory']) assert.ok(keys.includes(key), key);
  assert.ok(!keys.includes('plots:original-plot'));
  assert.ok(!keys.includes('costs:original-cost'));
  assert.ok(inventory.commandIds.includes('fixedAI:runtime:command'));
  assert.ok(inventory.commandIds.includes('fixedAI:prepare:1'));
  assert.ok(inventory.actionIds.includes('fixed-req:0'));
  assert.ok(inventory.reqIds.includes('fixed-req'));
  assert.ok(inventory.threadKeys.includes('fixed-thread'));
});

test('tags diff keeps new object handles and original fingerprints', () => {
  const inventory = createInventory(fixture());
  assert.ok(inventory.tags.additions.some(row => row.field === 'stock' && row.id === 'fixedAI-stock'));
  assert.ok(inventory.tags.additions.some(row => row.field === 'recurring' && row.id === 'fixedAI-rule'));
  assert.ok(inventory.tags.additions.some(row => row.field === 'accounts' && row.id === 'fixedAI-account'));
  assert.ok(inventory.tags.originalObjects.some(row => row.id === 'original-stock'));
  assert.equal(inventory.tags.originalFingerprints[0].fingerprint, domain.version(fixture()['workflow.json'].before.tags));
  assert.deepEqual(inventory.tags.restoreOrder, ['ai-full-workflow.json', 'workflow.json']);
});

test('unresolved work stays blocked on original handles and inventory is read-only', () => {
  const inventory = createInventory(fixture());
  assert.equal(inventory.execute, false);
  assert.ok(inventory.blocked.some(row => row.commandId === 'fixedAI:runtime:command' && row.originalHandleRequired));
  assert.ok(inventory.blocked.some(row => row.actionId === 'req-pending:0'));
  assert.deepEqual(inventory.protectedOriginalIds.sort(), ['costs:original-cost', 'plots:original-plot']);
});

test('testAccess is always protected and never listed for config cleanup', () => {
  for (const before of [null, { _id: 'advisor_test_access_owner' }]) {
    const files = fixture();
    files['test-account-quota-receipt.json'].before = before;
    const inventory = createInventory(files);
    assert.ok(!inventory.config.some(row => row.id === 'advisor_test_access_owner'));
    assert.deepEqual(inventory.protectedConfig, [{ collection: 'config', id: 'advisor_test_access_owner', kind: 'testAccess', reason: 'permanent_daily_limit_cancellation' }]);
  }
});

test('trusted attempt history retains old and current custom canonical creations', () => {
  const files = fixture();
  files['ai-parallel-collection.json'].cases.custom.attempts = [{
    reqId: 'old-fixed-req', input: { ctxKey: 'old-fixed-thread' }, draft: { actionId: 'old-fixed-req:0' },
    readbacks: [{ collection: 'costs', id: 'fixedAI-old-canonical', version: 'old-version' }],
    confirmation: { status: 'cloudApplied', journal: { command: { commandId: 'old-fixed-command', commandType: 'cost.create', actionId: 'old-fixed-req:0', requestId: 'old-fixed-req', payload: { id: 'fixedAI-old-canonical' } } } }
  }];
  files['ai-parallel-collection.json'].cases.custom.observations = [{
    confirmation: { attempts: [{ reqId: 'observed-req', input: { ctxKey: 'observed-thread' }, originalCommand: { commandId: 'observed-command', commandType: 'log.create', actionId: 'observed-req:0', requestId: 'observed-req', payload: { id: 'fixedAI-observed-log' } }, originalReceipt: { targetVersions: [{ collection: 'logs', id: 'fixedAI-observed-log' }] } }] }
  }];
  files['runtime-evidence.json'].cases.installment.attempts = [{ originalCommand: { commandId: 'old-runtime-command', commandType: 'cost.create', requestId: 'old-runtime-req', payload: { id: 'fixedAI-old-runtime' } }, originalReceipt: { targetVersions: [{ collection: 'costs', id: 'fixedAI-old-runtime' }] } }];
  const inventory = createInventory(files), keys = inventory.business.map(row => row.collection + ':' + row.id);
  for (const key of ['costs:fixedAI-old-canonical', 'logs:fixedAI-observed-log', 'costs:fixedAI-old-runtime', 'memory:fixedAI-memory']) assert.ok(keys.includes(key), key);
  for (const id of ['old-fixed-req', 'observed-req', 'old-runtime-req']) assert.ok(inventory.reqIds.includes(id), id);
  for (const id of ['old-fixed-req:0', 'observed-req:0']) assert.ok(inventory.actionIds.includes(id), id);
  for (const id of ['old-fixed-command', 'observed-command', 'old-runtime-command']) assert.ok(inventory.commandIds.includes(id), id);
  assert.ok(inventory.threadKeys.includes('old-fixed-thread'));
  assert.ok(inventory.threadKeys.includes('observed-thread'));
  assert.ok(!keys.includes('costs:original-cost'));
});

test('native receipts retain original commands and targets without reading record text', () => {
  const files = fixture();
  const receipt = (commandId, commandType, collection, id) => ({ commandId, commandType, targetVersions: [{ collection, id, version: 'verified' }] });
  files['season-native-complete.json'] = { local: { entry: [{ status: 'cloudApplied', receipt: receipt('native-season', 'season.update', 'seasons', 'fixedAI-season') }] } };
  files['task-complete-native-complete.json'] = { commandId: 'native-task', receipt: receipt('native-task', 'task.complete', 'tasks', 'fixedAI-task') };
  files['task-complete-native-receipt-recovered.json'] = { result: [{ id: 'native-task', status: 'cloudApplied', receipt: receipt('native-task', 'task.complete', 'tasks', 'fixedAI-task') }] };
  files['task-dismiss-native-complete.json'] = { result: { entries: [{ status: 'cloudApplied', receipt: receipt('native-dismiss', 'task.dismiss', 'tasks', 'fixedAI-task') }] } };
  files['memory-native-complete.json'] = { entries: [{ commandId: 'native-memory-update', receipt: receipt('native-memory-update', 'memory.update', 'memory', 'fixedAI-memory') }] };
  files['grain-sale-native-complete.json'] = { entry: { commandId: 'native-sale', receipt: receipt('native-sale', 'cost.update', 'costs', 'fixedAI-sale') } };
  const command = { commandId: 'native-create', commandType: 'memory.create', payload: { id: 'native-created-memory', userText: 'private text' } };
  files['memory-create-native-command.json'] = { entry: { command, status: 'cloudApplied' } };
  files['memory-create-native-complete.json'] = {
    commandId: 'native-create', entry: { command, status: 'cloudApplied', receipt: receipt('native-create', 'memory.create', 'memory', 'native-created-memory') },
    cloudRecord: { _openid: 'owner', id: 'native-created-memory', userText: 'private text', commandId: 'not-a-handle' },
    input: { prompt: 'private prompt', commandId: 'prompt-command' }
  };
  files['untrusted-native-complete.json'] = { commandId: 'untrusted-command', receipt: receipt('untrusted-command', 'cost.create', 'costs', 'untrusted-cost') };
  const before = structuredClone(files), inventory = createInventory(files);
  for (const id of ['native-season', 'native-task', 'native-dismiss', 'native-memory-update', 'native-sale', 'native-create']) assert.ok(inventory.commandIds.includes(id), id);
  for (const key of ['seasons:fixedAI-season', 'tasks:fixedAI-task', 'costs:fixedAI-sale', 'memory:native-created-memory']) assert.ok(inventory.business.some(row => row.collection + ':' + row.id === key), key);
  assert.equal(inventory.commandIds.filter(id => id === 'native-task').length, 1);
  for (const id of ['not-a-handle', 'prompt-command', 'untrusted-command']) assert.ok(!inventory.commandIds.includes(id), id);
  assert.ok(!JSON.stringify(inventory).includes('private text'));
  assert.ok(!JSON.stringify(inventory).includes('private prompt'));
  assert.deepEqual(files, before);
});

test('remaining history and workflow page evidence retain original and restore handles', () => {
  const files = fixture();
  files['workflow.json'].pageEvidence = { 'cost.update': { commandId: 'page-command', targetRefs: [{ collection: 'costs', id: 'page-cost' }] } };
  files['remaining-evidence.json'] = {
    runId: 'e2e_mw9u02wi_remaining', owner: 'owner',
    cases: { 'configuration.apply': { status: 'passed', commandId: 'config-command', restored: true, restoreCommandId: 'config-restore' }, 'season.restore': { status: 'failed', reason: 'observation failed' } },
    attempts: [{ id: 'recycle.restore', status: 'issued', commandId: 'original-restore', entry: { command: { commandId: 'original-restore', commandType: 'recycle.restore', payload: { collection: 'costs', id: 'restore-cost' } }, receipt: { targetVersions: [{ collection: 'costs', id: 'restore-cost' }] } } }]
  };
  const inventory = createInventory(files);
  for (const id of ['page-command', 'config-command', 'config-restore', 'original-restore']) assert.ok(inventory.commandIds.includes(id), id);
  for (const id of ['page-cost', 'restore-cost']) assert.ok(inventory.business.some(row => row.collection === 'costs' && row.id === id), id);
  assert.ok(inventory.blocked.some(row => row.id === 'season.restore' && row.originalHandleRequired));
});

test('b12/b13 actual confirmations add stock handles but never whole tags or protected originals', () => {
  const files = fixture(), base = files['workflow.json'];
  base.before.costs = Array.from({ length: 64 }, (_, index) => ({ id: 'original-' + index }));
  const originalIds = base.before.costs.map(row => ({ collection: 'costs', id: row.id }));
  for (const [batch, commandId] of [['b12', 'b12-stock'], ['b13', 'b13-memory']]) {
    files['ai-parallel-collection.json'].cases[batch] = {
      input: { message: 'private prompt', commandId: 'untrusted-input' },
      confirmation: { status: 'cloudApplied', journal: { command: { commandId, commandType: 'stock.item.create', payload: { id: 'stock_mw9u02wi_item_a' } } }, targetRefs: originalIds,
        actualChanges: [{ collection: 'tags', id: 'tags', previous: { stock: [] }, next: { stock: [{ id: 'original-stock' }, { id: 'stock_mw9u02wi_item_a' }] } }]
      }
    };
  }
  const inventory = createInventory(files);
  assert.equal(inventory.protectedOriginalIds.length, 65);
  assert.ok(inventory.business.every(row => !inventory.protectedOriginalIds.includes(row.collection + ':' + row.id)));
  assert.ok(inventory.tags.additions.some(row => row.field === 'stock' && row.id === 'stock_mw9u02wi_item_a'));
  assert.ok(!inventory.tags.additions.some(row => row.id === 'original-stock'));
  assert.ok(inventory.commandIds.includes('b12-stock'));
  assert.ok(inventory.commandIds.includes('b13-memory'));
  assert.ok(!JSON.stringify(inventory).includes('private prompt'));
  assert.equal(inventory.execute, false);
});

test('native foreign-owner evidence is rejected and test access cannot become a cleanup command', () => {
  const files = fixture();
  files['memory-create-native-complete.json'] = { commandId: 'foreign-command', cloudRecord: { _openid: 'other' } };
  assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/);
  delete files['memory-create-native-complete.json'];
  delete files['test-account-quota-receipt.json'];
  files['workflow.json'].pageCommandIds = ['advisor_test_access_owner'];
  const inventory = createInventory(files);
  assert.ok(inventory.protectedConfig.some(row => row.id === 'advisor_test_access_owner'));
  assert.ok(!inventory.config.some(row => row.id === 'advisor_test_access_owner'));
});

test('recovered current-run archived restore keeps all eight targets and excludes the old restore source', () => {
  const files = fixture();
  const commandId = 'command_mwaea5io6197s';
  const targets = [
    { collection: 'seasons', id: 'fixture_e2e_mw9u02wi_fullAI_season' },
    ...Array.from({ length: 3 }, (_, index) => ({ collection: 'costs', id: 'restore-cost-' + index })),
    ...Array.from({ length: 2 }, (_, index) => ({ collection: 'logs', id: 'restore-log-' + index })),
    ...Array.from({ length: 2 }, (_, index) => ({ collection: 'tasks', id: 'restore-task-' + index }))
  ];
  const receipt = { commandId, commandType: 'season.restore', targetVersions: targets };
  files['season-restore-original-handle.json'] = { result: { entry: { command: { commandId, commandType: 'season.restore', archived: true }, status: 'cloudApplied', receipt }, response: { ok: true, receipt } } };
  files['original-restore-command.json'] = { commandId: 'command_mw3mpbi4h8cov', commandType: 'season.restore', payload: { seasonId: 'season_mw3kjk77kfexh' } };
  const inventory = createInventory(files);
  assert.ok(inventory.commandIds.includes(commandId));
  for (const target of targets) assert.ok(inventory.business.some(row => row.collection === target.collection && row.id === target.id), target.id);
  assert.ok(!inventory.commandIds.includes('command_mw3mpbi4h8cov'));
  assert.ok(!inventory.business.some(row => row.id === 'season_mw3kjk77kfexh'));
  assert.equal(inventory.execute, false);
});

test('page stock initialization retains its separate command without a movement or whole-tags cleanup', () => {
  const files = fixture();
  files['stock-initialize-page-complete.json'] = {
    commandId: 'movement_mwak9udqsvfp6',
    receipt: { commandId: 'movement_mwak9udqsvfp6', commandType: 'stock.initialize', targetVersions: [{ collection: 'tags', id: 'tags', version: 'page-version' }] },
    item: { id: 'fixedAI-stock', openingQtyDecimal: '12', openingOn: '2026-11-10', openingUnitCostDecimal: null },
    cancelVerified: true, passed: true
  };
  const inventory = createInventory(files);
  assert.ok(inventory.commandIds.includes('movement_mwak9udqsvfp6'));
  assert.ok(inventory.business.every(row => row.collection !== 'tags'));
  assert.ok(!inventory.tags.additions.some(row => row.field === 'stockMoves' && row.id === 'movement_mwak9udqsvfp6'));
  assert.equal(inventory.execute, false);
});

test('native task date, stage and tillage receipts retain exact original command and target handles', () => {
  const files = fixture();
  for (const [name, collection, id, commandType] of [['task-date', 'tasks', 'fixedAI-task', 'task.update'], ['stage', 'seasons', 'fixedAI-season', 'stage.calibrate'], ['tillage', 'seasons', 'fixedAI-season', 'season.update']]) {
    const commandId = name + '-native-command';
    files[name + '-native-complete.json'] = { commandId, receipt: { commandId, commandType, targetVersions: [{ collection, id, version: 'verified' }] }, passed: true };
  }
  const inventory = createInventory(files);
  for (const name of ['task-date', 'stage', 'tillage']) assert.ok(inventory.commandIds.includes(name + '-native-command'));
  assert.ok(inventory.business.some(row => row.collection === 'tasks' && row.id === 'fixedAI-task'));
  assert.ok(inventory.business.some(row => row.collection === 'seasons' && row.id === 'fixedAI-season'));
  assert.equal(inventory.execute, false);
});

test('standalone pending create and edit retain trusted commands and targets without before data', () => {
  const files = fixture(), costId = 'pending_e2e_mw9u02wi_b20_cost';
  files['workflow.json'].before.costs = Array.from({ length: 64 }, (_, index) => ({ id: 'protected-' + index }));
  const entry = (commandId, commandType) => ({
    owner: 'owner', status: 'cloudApplied', command: { commandId, commandType, payload: commandType === 'cost.create' ? { id: costId } : { costId, patch: { note: 'private note' } } },
    receipt: { commandId, commandType, targetVersions: [{ collection: 'costs', id: costId, version: 'verified' }, { collection: 'costs', id: 'protected-0', version: 'original' }] }
  });
  const create = entry('pending_e2e_mw9u02wi_b20_create', 'cost.create'), update = entry('pending_e2e_mw9u02wi_b23_update', 'cost.update');
  files['local-pending-query-workflow.json'] = { owner: 'owner', id: costId, commandId: create.command.commandId, local: { entry: create }, cloudAtCapture: null, before: { costs: [{ id: 'not-a-cleanup-target', commandId: 'not-a-command', note: 'private before' }] } };
  files['local-pending-query-upload-recovery.json'] = { result: { entry: create, record: { _openid: 'owner', id: costId, note: 'private note' } } };
  files['local-pending-edit-b23.json'] = { owner: 'owner', id: costId, commandId: update.command.commandId, local: { entry: update, range: { owner: 'owner', records: [{ id: 'unrelated-range-cost' }] } }, cloudAtCapture: { _openid: 'owner', id: costId } };
  files['local-pending-edit-b23-recovered.json'] = { result: { entry: update, response: { ok: true, receipt: update.receipt } } };
  const before = structuredClone(files), inventory = createInventory(files);
  assert.ok(inventory.commandIds.includes(create.command.commandId));
  assert.ok(inventory.commandIds.includes(update.command.commandId));
  assert.equal(inventory.business.filter(row => row.collection === 'costs' && row.id === costId).length, 1);
  assert.equal(inventory.protectedOriginalIds.length, 65);
  assert.ok(inventory.business.every(row => !inventory.protectedOriginalIds.includes(row.collection + ':' + row.id)));
  for (const id of ['not-a-cleanup-target', 'unrelated-range-cost']) assert.ok(!inventory.business.some(row => row.id === id));
  assert.ok(!inventory.commandIds.includes('not-a-command'));
  assert.ok(!JSON.stringify(inventory).includes('private'));
  assert.ok(inventory.protectedConfig.some(row => row.id === 'advisor_test_access_owner'));
  assert.equal(inventory.execute, false);
  assert.deepEqual(files, before);
});

test('standalone pending sources reject missing or conflicting root, entry and record owners', () => {
  for (const name of ['local-pending-query-workflow.json', 'local-pending-query-upload-recovery.json', 'local-pending-edit-b23.json', 'local-pending-edit-b23-recovered.json']) {
    for (const row of [{ commandId: 'unbound' }, { owner: 'other' }, { owner: 'owner', local: { entry: { owner: 'other' } } }, { result: { entry: { owner: 'other' } } }, { result: { entry: { owner: 'owner' }, record: { _openid: 'other' } } }, { owner: 'owner', cloudAtCapture: { _openid: 'other' } }, { owner: 'owner', local: { range: { owner: 'other' } } }]) {
      const files = fixture(); files[name] = row;
      assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/, name);
    }
  }
});

test('receipt-loss b25 and b26 preserve distinct original mutations for one existing cost', () => {
  const files = fixture(), costId = 'pending_e2e_mw9u02wi_b20_cost';
  files['workflow.json'].before.costs = Array.from({ length: 64 }, (_, index) => ({ id: 'protected-' + index }));
  const command = commandId => ({ commandId, commandType: 'cost.update', payload: { costId, patch: { note: 'private note' } } });
  const receipt = commandId => ({ commandId, commandType: 'cost.update', targetVersions: [{ collection: 'costs', id: costId, version: commandId }, { collection: 'costs', id: 'protected-0', version: 'original' }] });
  const b25 = 'pending_e2e_mw9u02wi_b25_recovery', b26 = 'pending_e2e_mw9u02wi_b26_recovery';
  files['receipt-loss-real-runtime.json'] = {
    owner: 'owner', id: costId, commandId: b25, command: command(b25),
    before: { costs: [{ id: 'unrelated-before', commandId: 'not-a-handle', note: 'private before' }] },
    cloudApply: { status: 'cloudApplied', receipt: receipt(b25) },
    recovery: { entry: { owner: 'owner', command: command(b25), status: 'cloudApplied', receipt: receipt(b25) } },
    scope: 'Already cloudApplied, not delay proof'
  };
  files['receipt-loss-client-recovery-b26.json'] = {
    owner: 'owner', id: costId, commandId: b26,
    observed: { command: command(b26), cloud: { status: 'cloudApplied', receipt: receipt(b26) }, initial: { status: 'localSavedAwaitingSync' } },
    recovered: { owner: 'owner', command: command(b26), status: 'cloudApplied', receipt: receipt(b26) },
    record: { _openid: 'owner', id: costId, note: 'private note' }
  };
  const before = structuredClone(files), inventory = createInventory(files);
  for (const id of [b25, b26]) {
    assert.equal(inventory.commandIds.filter(value => value === id).length, 1);
    assert.ok(inventory.config.some(row => row.id === id && row.kind === 'commandReceipt'));
  }
  assert.equal(inventory.business.filter(row => row.collection === 'costs' && row.id === costId).length, 1);
  assert.ok(!inventory.business.some(row => row.id === 'unrelated-before' || row.id === 'protected-0'));
  assert.ok(!inventory.commandIds.includes('not-a-handle'));
  assert.ok(!JSON.stringify(inventory).includes('private'));
  assert.equal(inventory.protectedOriginalIds.length, 65);
  assert.ok(inventory.protectedConfig.some(row => row.id === 'advisor_test_access_owner'));
  assert.equal(inventory.execute, false);
  assert.deepEqual(files, before);
});

test('receipt-loss trusted sources reject unbound and mismatched recovery owners', () => {
  for (const name of ['receipt-loss-real-runtime.json', 'receipt-loss-client-recovery-b26.json']) {
    for (const row of [{ commandId: 'unbound' }, { owner: 'other' }, { owner: 'owner', observed: { owner: 'other' } }, { owner: 'owner', recovered: { owner: 'other' } }, { owner: 'owner', recovery: { entry: { owner: 'other' } } }, { owner: 'owner', record: { _openid: 'other' } }]) {
      const files = fixture(); files[name] = row;
      assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/, name);
    }
  }
});

test('b27 service confirmations keep original handles and new preview IDs without claiming UI proof', () => {
  const files = fixture();
  files['workflow.json'].before.costs = Array.from({ length: 64 }, (_, index) => ({ id: 'protected-' + index }));
  files['ai-command-service-confirm-b27.json'] = {
    owner: 'owner', scope: 'service execution, not GUI', rows: [{
      id: 'settlement.unknown', reqId: 'b27-req', actionId: 'b27-req:0', commandId: 'b27-command', status: 'issuing', actualUIInteraction: false,
      before: { costs: [{ id: 'unrelated-before', commandId: 'not-a-command' }] },
      observation: { status: 'cloudApplied', cloud: { receipt: { commandId: 'b27-command', commandType: 'cost.create', actionStatus: 'cloudApplied', targetVersions: [{ collection: 'costs', id: 'b27-cost', version: 'verified' }] } } },
      readbacks: [{ collection: 'costs', id: 'b27-cost', version: 'verified', record: { _openid: 'owner', id: 'b27-cost', note: 'private note', commandId: 'not-a-handle' } }, { collection: 'costs', id: 'protected-0', record: { _openid: 'owner' } }],
      preview: { changes: [{ collection: 'logs', id: 'b27-new-log', previous: null, next: { id: 'b27-new-log' } }, { collection: 'costs', id: 'preview-existing', previous: { id: 'preview-existing' }, next: { id: 'preview-existing' } }] }
    }, { id: 'unknown-original', reqId: 'b27-pending-req', actionId: 'b27-pending-req:0', commandId: 'b27-pending-command', status: 'issuing' }]
  };
  const before = structuredClone(files), inventory = createInventory(files);
  for (const id of ['b27-command', 'b27-pending-command']) assert.ok(inventory.commandIds.includes(id));
  assert.ok(inventory.config.some(row => row.id === 'b27-command'));
  assert.ok(inventory.reqIds.includes('b27-req'));
  assert.ok(inventory.actionIds.includes('b27-req:0'));
  assert.equal(inventory.business.filter(row => row.collection === 'costs' && row.id === 'b27-cost').length, 1);
  assert.ok(inventory.business.some(row => row.collection === 'logs' && row.id === 'b27-new-log'));
  for (const id of ['unrelated-before', 'protected-0', 'preview-existing']) assert.ok(!inventory.business.some(row => row.id === id));
  for (const id of ['not-a-command', 'not-a-handle']) assert.ok(!inventory.commandIds.includes(id));
  assert.ok(!inventory.blocked.some(row => row.commandId === 'b27-command'));
  assert.ok(inventory.blocked.some(row => row.commandId === 'b27-pending-command' && row.originalHandleRequired));
  assert.ok(!JSON.stringify(inventory).includes('private note'));
  assert.ok(!JSON.stringify(inventory).includes('actualUIInteraction'));
  assert.equal(inventory.protectedOriginalIds.length, 65);
  assert.ok(inventory.protectedConfig.some(row => row.id === 'advisor_test_access_owner'));
  assert.equal(inventory.execute, false);
  assert.deepEqual(files, before);
});

test('b27 service evidence rejects missing top owner and foreign readback or recovery owners', () => {
  for (const service of [{ rows: [] }, { owner: 'other', rows: [] }, { owner: 'owner', rows: [{ owner: 'other' }] }, { owner: 'owner', rows: [{ readbacks: [{ record: { _openid: 'other' } }] }] }, { owner: 'owner', rows: [{ observation: { owner: 'other' } }] }, { owner: 'owner', rows: [{ recovered: { owner: 'other' } }] }]) {
    const files = fixture(); files['ai-command-service-confirm-b27.json'] = service;
    assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/);
  }
});

test('restart and conflict recovery retain original, remote and replacing commands for one cost', () => {
  const files = fixture(), costId = 'pending_e2e_mw9u02wi_b20_cost';
  files['workflow.json'].before.costs = Array.from({ length: 64 }, (_, index) => ({ id: 'protected-' + index }));
  const command = commandId => ({ commandId, commandType: 'cost.update', payload: { costId } });
  const receipt = commandId => ({ commandId, targetVersions: [{ collection: 'costs', id: costId }, { collection: 'costs', id: 'protected-0' }] });
  files['simulator-restart-original-command.json'] = { owner: 'owner', commandId: 'restart', prepared: { command: command('restart'), cloud: { receipt: receipt('restart') } }, afterRestart: { cloud: { receipt: receipt('restart') } }, before: { costs: [{ id: 'not-a-target' }] } };
  files['version-conflict-real-runtime.json'] = {
    owner: 'owner', original: { localCommandId: 'local', remoteCommandId: 'remote' },
    originalConflictObservation: { entry: { owner: 'owner', command: command('local'), status: 'conflict', receipt: receipt('local') }, remote: { receipt: receipt('remote') } },
    reviewed: { old: { owner: 'owner', command: command('local'), status: 'rejected', receipt: receipt('local') }, reviewed: { owner: 'owner', command: { ...command('reviewed'), replaces: ['local'] }, status: 'cloudApplied', receipt: receipt('reviewed') } }
  };
  const before = structuredClone(files), inventory = createInventory(files);
  for (const id of ['restart', 'local', 'remote', 'reviewed']) assert.ok(inventory.commandIds.includes(id), id);
  assert.equal(inventory.business.filter(row => row.id === costId).length, 1);
  assert.equal(inventory.config.find(row => row.id === 'local').status, 'rejected');
  assert.equal(inventory.config.find(row => row.id === 'reviewed').status, 'cloudApplied');
  assert.deepEqual(inventory.config.find(row => row.id === 'reviewed').replaces, ['local']);
  assert.ok(!inventory.business.some(row => row.id === 'not-a-target' || row.id === 'protected-0'));
  assert.equal(inventory.protectedOriginalIds.length, 65);
  assert.ok(inventory.protectedConfig.some(row => row.id === 'advisor_test_access_owner'));
  assert.equal(inventory.execute, false);
  assert.deepEqual(files, before);
});

test('March original command is inventoried before complete while absent owner blocks cleanup', () => {
  const files = fixture();
  const commandId = 'command_mwamlu1okboe8', costId = 'cost_mwamlu1ly5zj7';
  files['recurring-march-page-command.json'] = { entry: { command: { commandId, commandType: 'recurring.recordOccurrence', payload: { costPayload: { id: costId } } }, receipt: { commandId, targetVersions: [{ collection: 'costs', id: costId }] } } };
  const inventory = createInventory(files);
  assert.ok(inventory.commandIds.includes(commandId));
  assert.equal(inventory.business.filter(row => row.id === costId).length, 1);
  assert.ok(inventory.blocked.some(row => row.commandId === commandId && row.status === 'owner_unverified'));
  files['recurring-march-page-complete.json'] = { owner: 'owner', commandId, receipt: { commandId, targetVersions: [{ collection: 'costs', id: costId }] } };
  assert.equal(createInventory(files).business.filter(row => row.id === costId).length, 1);
});

test('restart and conflict sources reject unbound or foreign owners without consuming before', () => {
  for (const name of ['simulator-restart-original-command.json', 'version-conflict-real-runtime.json']) {
    for (const row of [{ commandId: 'unbound' }, { owner: 'other' }, { owner: 'owner', prepared: { owner: 'other' } }, { owner: 'owner', reviewed: { old: { owner: 'other' } } }]) {
      const files = fixture(); files[name] = row;
      assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/, name);
    }
  }
  const files = fixture(); files['recurring-march-page-command.json'] = { owner: 'other' };
  assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/);
});

test('late standalone evidence preserves requests, explicit cloud threads and exact local keys only', () => {
  const files = fixture();
  const names = ['late-callback-current-session.json', 'late-callback-session-rotation-b32.json', 'late-callback-admitted-session-b33.json'];
  for (const [index, name] of names.entries()) {
    const reqId = 'late_e2e_mw9u02wi_b' + (31 + index);
    files[name] = { owner: 'owner', reqId, key: 'agri_late_callback_e2e_mw9u02wi_b' + (31 + index), status: 'not_tested', before: { costs: [{ id: 'not-a-target' }], token: 'private-token' } };
  }
  files['late-b33-original-request-cloud.json'] = { rows: [{ _openid: 'owner', reqId: 'late_e2e_mw9u02wi_b33', threadKey: 'late_e2e_mw9u02wi_b33', status: 'succeeded', input: { message: 'private prompt', ctxKey: 'not-a-thread' }, result: { actions: [{ actionId: 'not-a-handle' }] } }] };
  const before = structuredClone(files), inventory = createInventory(files);
  for (const index of [31, 32, 33]) {
    assert.ok(inventory.reqIds.includes('late_e2e_mw9u02wi_b' + index));
    assert.ok(inventory.localStorageKeys.includes('agri_late_callback_e2e_mw9u02wi_b' + index));
  }
  assert.ok(inventory.threadKeys.includes('late_e2e_mw9u02wi_b33'));
  assert.ok(!inventory.threadKeys.includes('not-a-thread'));
  assert.ok(!inventory.actionIds.includes('not-a-handle'));
  assert.ok(!inventory.business.some(row => row.id === 'not-a-target'));
  assert.ok(!JSON.stringify(inventory).includes('private'));
  assert.equal(inventory.execute, false);
  assert.ok(inventory.protectedConfig.some(row => row.id === 'advisor_test_access_owner'));
  assert.deepEqual(files, before);
});

test('late standalone evidence refuses foreign or missing owners and non-test local keys', () => {
  for (const name of ['late-callback-current-session.json', 'late-callback-session-rotation-b32.json', 'late-callback-admitted-session-b33.json']) {
    for (const row of [{ reqId: 'late' }, { owner: 'other' }, { owner: 'owner', state: { owner: 'other' } }, { owner: 'owner', transition: { afterLogin: { owner: 'other' } } }]) {
      const files = fixture(); files[name] = row;
      assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/);
    }
  }
  const files = fixture(); files['late-b33-original-request-cloud.json'] = { rows: [{ _openid: 'other', reqId: 'foreign' }] };
  assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/);
  delete files['late-b33-original-request-cloud.json'];
  files['late-callback-current-session.json'] = { owner: 'owner', reqId: 'late_e2e_mw9u02wi_b31', key: 'guyuji_openid' };
  assert.deepEqual(createInventory(files).localStorageKeys, []);
});

test('native b36-b42 retain exact commands, fixture creations and manual weather references only', () => {
  const files = fixture();
  files['workflow.json'].before.costs = Array.from({ length: 64 }, (_, index) => ({ id: 'protected-' + index }));
  const receipt = (id, collection, target) => ({ commandId: id, targetVersions: [{ collection, id: target, version: 'verified' }] });
  files['map-native-b36-commands.json'] = { owner: 'owner', entries: [{ command: { commandId: 'map-update', commandType: 'plot.update' }, receipt: receipt('map-update', 'plots', 'fixedAI-plot') }, { command: { commandId: 'map-locate', commandType: 'plot.locate' }, receipt: receipt('map-locate', 'plots', 'fixedAI-plot') }] };
  files['ai-map-native-b37-complete.json'] = { owner: 'owner', reqId: 'map-req', commandId: 'map-ai', receipt: receipt('map-ai', 'plots', 'fixedAI-plot'), actualUIInteraction: true };
  files['season-restore-b39-fixture.json'] = { owner: 'owner', commands: [{ entry: { command: { commandId: 'fixture-prepare', commandType: 'season.start', payload: { id: 'new-season' } } } }], before: { costs: [{ id: 'unrelated-before' }] } };
  files['season-restore-b39-complete.json'] = { owner: 'owner', commandId: 'restore', receipt: receipt('restore', 'seasons', 'new-season') };
  files['task-reopen-page-b40-complete.json'] = { owner: 'owner', commandId: 'reopen', receipt: receipt('reopen', 'tasks', 'new-task') };
  for (const [name, commandId] of [['weather-page-b41-complete.json', 'correct'], ['weather-reset-page-b42-complete.json', 'reset']]) files[name] = { owner: 'owner', commandId, receipt: receipt(commandId, 'weather', 'fixedAI-plot@2026-11-05'), record: { src: 'api', t: 10 } };
  const inventory = createInventory(files);
  for (const id of ['map-update', 'map-locate', 'map-ai', 'fixture-prepare', 'restore', 'reopen', 'correct', 'reset']) assert.ok(inventory.commandIds.includes(id), id);
  assert.equal(inventory.business.filter(row => row.id === 'new-season').length, 1);
  assert.ok(!inventory.business.some(row => row.id === 'unrelated-before' || row.collection === 'weather'));
  assert.equal(inventory.weatherReferences.length, 1);
  assert.equal(inventory.weatherReferences[0].cleanupMode, 'manual_overlay_review_only_no_api_deletion');
  assert.equal(inventory.protectedOriginalIds.length, 65);
  assert.ok(inventory.protectedConfig.some(row => row.id === 'advisor_test_access_owner'));
});

test('MAS bound original requests and service receipts are inventoried without before data or UI claims', () => {
  const files = fixture(), prefix = 'mas-harness-mvp/';
  files[prefix + 'masmvp_draft_20261111_c.json'] = {
    owner: 'owner', environment: 'env', request: { _openid: 'owner', reqId: 'mas-req', threadKey: 'mas-thread', result: { actions: [{ actionId: 'mas-req:0' }] } },
    beforeSnapshot: { costs: [{ id: 'not-a-target', commandId: 'not-a-command' }] }
  };
  files[prefix + 'masmvp_draft_20261111_c-confirmation.json'] = { reqId: 'mas-req', commandId: 'mas-command', local: { command: { commandId: 'mas-command', actionId: 'mas-req:0', requestId: 'mas-req' }, status: 'cloudApplied' }, cloud: { receipt: { commandId: 'mas-command', targetVersions: [{ collection: 'costs', id: 'mas-cost' }, { collection: 'costs', id: 'original-cost' }] } } };
  files['ai-parallel-collection.json'].owner = 'owner';
  files['ai-parallel-collection.json'].cases.highrisk = { reqId: 'highrisk-req', status: 'draft_verified_awaiting_real_confirmation' };
  files[prefix + 'plot-remove-service-execution.json'] = { actionId: 'highrisk-req:0', result: { prepare: { status: 'prepared' }, applied: { status: 'cloudApplied', receipt: { commandId: 'review:highrisk-req:0', targetVersions: [{ collection: 'plots', id: 'test-plot' }] } } }, evidenceLevel: 'service_not_UI' };
  files[prefix + 'recurring-release-ai-draft-fixed.json'] = { reqId: 'highrisk-req', action: [{ type: 'recurring.releaseOccurrence', payload: { ruleId: 'mas-release-rule' } }] };
  files[prefix + 'isolated-cloud-probe.json'] = { observation: { reqId: 'isolated-fake-owner' } };
  files[prefix + 'log-remove-cloud-applied.json'] = { id: 'unbound-log', passed: true };
  const before = structuredClone(files), inventory = createInventory(files);
  for (const id of ['mas-command', 'review:highrisk-req:0']) assert.ok(inventory.commandIds.includes(id));
  assert.ok(inventory.reqIds.includes('mas-req'));
  assert.ok(inventory.threadKeys.includes('mas-thread'));
  assert.ok(inventory.actionIds.includes('mas-req:0'));
  assert.ok(inventory.business.some(row => row.id === 'mas-cost'));
  assert.ok(inventory.tags.additions.some(row => row.field === 'recurring' && row.id === 'mas-release-rule'));
  for (const id of ['original-cost', 'not-a-target', 'unbound-log']) assert.ok(!inventory.business.some(row => row.id === id));
  assert.ok(!inventory.reqIds.includes('isolated-fake-owner'));
  assert.ok(!inventory.commandIds.includes('not-a-command'));
  assert.ok(inventory.excludedSources.some(row => row.source.endsWith('log-remove-cloud-applied.json')));
  assert.ok(!JSON.stringify(inventory).includes('actualUIInteraction'));
  assert.equal(inventory.execute, false);
  assert.deepEqual(files, before);
});

test('MAS and native owner/environment mismatches fail closed', () => {
  for (const row of [{ owner: 'other', environment: 'env' }, { owner: 'owner', environment: 'other' }, { owner: 'owner', environment: 'env', request: { _openid: 'other', reqId: 'foreign' } }]) {
    const files = fixture(); files['mas-harness-mvp/masmvp_cloud_20261111_c.json'] = row;
    assert.throws(() => createInventory(files), /MISMATCH/);
  }
  const files = fixture(); files['weather-page-b41-complete.json'] = { owner: 'other' };
  assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/);
});

test('MAS deletion summaries attach only to existing bound targets', () => {
  const files = fixture(), prefix = 'mas-harness-mvp/';
  files['parallel-fixtures.json'].logId = 'fixedAI-log';
  files[prefix + 'cost-remove-cloud-applied.json'] = { type: 'cost.remove', id: 'fixedAI-cost', passed: true };
  files[prefix + 'log-remove-cloud-applied.json'] = { type: 'log.remove', id: 'fixedAI-log', passed: true };
  const inventory = createInventory(files);
  for (const [collection, id, file] of [
    ['costs', 'fixedAI-cost', 'cost-remove-cloud-applied.json'],
    ['logs', 'fixedAI-log', 'log-remove-cloud-applied.json']
  ]) {
    const target = inventory.business.find(row => row.collection === collection && row.id === id);
    assert.ok(target.sources.includes(prefix + file));
  }

  for (const [type, id] of [['cost.remove', 'original-cost'], ['log.remove', 'unbound-log']]) {
    const untrusted = fixture(), file = type === 'cost.remove' ? 'cost-remove-cloud-applied.json' : 'log-remove-cloud-applied.json';
    untrusted[prefix + file] = { type, id, passed: true };
    const rejected = createInventory(untrusted);
    assert.ok(!rejected.business.some(row => row.id === id));
    assert.ok(rejected.excludedSources.some(row => row.source === prefix + file));
  }
});

test('weather API references from existing runtime evidence are never deletion targets', () => {
  const files = fixture();
  files['runtime-evidence.json'].originalVersions['weather:fixedAI-plot@2026-11-05'] = 'api-version';
  const inventory = createInventory(files);
  assert.ok(inventory.business.every(row => row.collection !== 'weather'));
  assert.ok(inventory.weatherReferences.some(row => row.id === 'fixedAI-plot@2026-11-05'));
});

test('final run fixtures retain exact business, command and individual tag handles', () => {
  const files = fixture();
  files['stock-correction-fixture-20261111.json'] = { run: 'stock_correction_20261111_main', itemId: 'stock_correction_20261111_main_item', logId: 'stock_correction_20261111_main_log', commands: ['stock.item.create', 'stock.move', 'log.create'].map(type => ({ commandId: 'stock_correction_20261111_main:' + type, status: 'cloudApplied' })) };
  files['plot-remove-nonempty-fixture-20261111.json'] = { run: 'plot_remove_nonempty_20261111', plotId: 'plot_remove_nonempty_20261111_plot', seasonId: 'plot_remove_nonempty_20261111_season', costId: 'plot_remove_nonempty_20261111_cost', logId: 'plot_remove_nonempty_20261111_log', taskId: 'plot_remove_nonempty_20261111_task', commands: ['plot.create', 'season.start', 'cost.create', 'log.create', 'task.create'].map(type => ({ commandId: 'plot_remove_nonempty_20261111:' + type, status: 'cloudApplied' })) };
  files['weather-real-source-session-20261111.json'] = { run: 'weather_real_source_20261111', plotId: 'weather_real_source_20261111_plot', seasonId: 'weather_real_source_20261111_season' };
  files['recycle-purge-fixture-20261111.json'] = { run: 'recycle_purge_20261111', costId: 'recycle_purge_20261111_cost', logId: 'recycle_purge_20261111_log' };
  files['season-purge-final-fixture.json'] = { run: 'season_purge_final_20261111', plotId: 'season_purge_final_20261111_plot', seasonId: 'season_purge_final_20261111_season' };
  files['recurring-release-final-fixture.json'] = { run: 'recurring_release_final_20261111', ruleId: 'recurring_release_final_20261111_rule', costId: 'recurring_release_final_20261111_cost' };
  files['ai-parallel-collection.json'].owner = 'owner';
  files['ai-parallel-collection.json'].cases['stock.correct-original-usage'] = { expectedChanges: [{ previous: { stockMoves: [
    { id: 'stock_correction_20261111_main_opening', itemId: 'stock_correction_20261111_main_item', commandId: 'stock_correction_20261111_main:stock.move' },
    { id: 'stock_correction_20261111_main:log.create:stock:stock_correction_20261111_main_item', itemId: 'stock_correction_20261111_main_item', commandId: 'stock_correction_20261111_main:log.create' },
    { id: 'unbound-move', itemId: 'other-item', commandId: 'other-command' }
  ] } }] };
  const before = structuredClone(files), inventory = createInventory(files);
  for (const [collection, id] of [
    ['logs', 'stock_correction_20261111_main_log'], ['plots', 'plot_remove_nonempty_20261111_plot'], ['seasons', 'plot_remove_nonempty_20261111_season'], ['costs', 'plot_remove_nonempty_20261111_cost'], ['logs', 'plot_remove_nonempty_20261111_log'], ['tasks', 'plot_remove_nonempty_20261111_task'],
    ['plots', 'weather_real_source_20261111_plot'], ['seasons', 'weather_real_source_20261111_season'], ['costs', 'recycle_purge_20261111_cost'], ['logs', 'recycle_purge_20261111_log'], ['plots', 'season_purge_final_20261111_plot'], ['seasons', 'season_purge_final_20261111_season'], ['costs', 'recurring_release_final_20261111_cost']
  ]) assert.ok(inventory.business.some(row => row.collection === collection && row.id === id), collection + ':' + id);
  for (const id of ['stock_correction_20261111_main:stock.item.create', 'stock_correction_20261111_main:stock.move', 'stock_correction_20261111_main:log.create', 'plot_remove_nonempty_20261111:plot.create', 'plot_remove_nonempty_20261111:task.create']) assert.ok(inventory.commandIds.includes(id), id);
  for (const [field, id] of [['stock', 'stock_correction_20261111_main_item'], ['recurring', 'recurring_release_final_20261111_rule'], ['stockMoves', 'stock_correction_20261111_main_opening'], ['stockMoves', 'stock_correction_20261111_main:log.create:stock:stock_correction_20261111_main_item']]) assert.ok(inventory.tags.additions.some(row => row.field === field && row.id === id), field + ':' + id);
  assert.ok(!inventory.tags.additions.some(row => row.id === 'unbound-move'));
  assert.ok(inventory.business.every(row => row.collection !== 'weather' && row.collection !== 'users'));
  assert.ok(!inventory.business.some(row => ['original-plot', 'original-cost'].includes(row.id)));
  assert.equal(inventory.execute, false);
  assert.deepEqual(files, before);
});

test('final fixtures reject run, original record and command handle substitution', () => {
  for (const row of [
    { run: 'other', plotId: 'weather_real_source_20261111_plot', seasonId: 'weather_real_source_20261111_season' },
    { run: 'weather_real_source_20261111', plotId: 'original-plot', seasonId: 'weather_real_source_20261111_season' }
  ]) {
    const files = fixture(); files['weather-real-source-session-20261111.json'] = row;
    assert.throws(() => createInventory(files), /EVIDENCE_(RUN|HANDLE)_MISMATCH/);
  }
  const files = fixture();
  files['stock-correction-fixture-20261111.json'] = { run: 'stock_correction_20261111_main', itemId: 'stock_correction_20261111_main_item', logId: 'stock_correction_20261111_main_log', commands: [{ commandId: 'unbound-command' }] };
  assert.throws(() => createInventory(files), /EVIDENCE_COMMAND_MISMATCH/);
});

test('final native confirmations resolve only their original actions and retain rerecord cost', () => {
  const files = fixture(), prefix = 'mas-harness-mvp/';
  files['ai-parallel-collection.json'].owner = 'owner';
  const definitions = [
    ['plot-remove-nonempty-review.json', 'plot', 'plot-req', true],
    ['double-click-original-card-final.json', 'double', 'double-req', true],
    ['recycle-purge-cost-final.json', 'cost', 'cost-req', true],
    ['recycle-purge-log-final.json', 'log', 'log-req', true],
    ['season-purge-final.json', 'season', 'season-req', true],
    ['recycle-empty-final.json', 'empty', 'empty-req', true],
    ['recurring-release-final.json', 'recurring', 'recurring-req', true],
    ['plot-remove-service-execution.json', 'service', 'service-req', false],
    ['cancel-before-confirm-final.json', 'cancel', 'cancel-req', false]
  ];
  for (const [file, id, reqId, native] of definitions) {
    const actionId = reqId + ':0';
    const draft = { actionId, payload: {} };
    if (id === 'recurring') draft.payload = { explicitReRecord: true, occurrenceKey: 'recurring_release_final_20261111_rule:M:2026-10', deletedCostRef: { commandId: 'recurring_release_final_20261111:recurring.recordOccurrence', costId: 'recurring_release_final_20261111_cost' } };
    files['ai-parallel-collection.json'].cases[id] = { id, reqId, input: { ctxKey: reqId }, status: 'draft_verified_awaiting_real_confirmation', draft };
    files[prefix + file] = { status: 'passed', reqId, actionId, ...(native && id !== 'double' ? { actualNativeConfirmation: true } : {}) };
  }
  Object.assign(files[prefix + 'double-click-original-card-final.json'], { commandId: 'double-command', doubleTapObserved: true, cloudApplied: true });
  Object.assign(files[prefix + 'plot-remove-nonempty-review.json'], { review: { changes: [{ collection: 'plots', id: 'plot_remove_nonempty_20261111_plot' }] } });
  Object.assign(files[prefix + 'recurring-release-final.json'], { occurrenceKey: 'recurring_release_final_20261111_rule:M:2026-10', newCostId: 'recurring_release_final_20261111_rerecord' });
  files[prefix + 'plot-remove-service-execution.json'].result = { applied: { status: 'cloudApplied', receipt: { commandId: 'service-command' } } };
  const inventory = createInventory(files);
  for (const reqId of ['plot-req', 'double-req', 'cost-req', 'log-req', 'season-req', 'empty-req', 'recurring-req']) {
    const handle = inventory.pendingHandles.find(row => row.reqId === reqId);
    assert.equal(handle.blocked, false, reqId);
    assert.ok(handle.resolvedBy.endsWith('.json'));
  }
  for (const reqId of ['service-req', 'cancel-req']) assert.ok(inventory.blocked.some(row => row.reqId === reqId), reqId);
  assert.ok(inventory.commandIds.includes('double-command'));
  assert.ok(inventory.commandIds.includes('recurring_release_final_20261111:recurring.recordOccurrence'));
  assert.ok(inventory.business.some(row => row.id === 'plot_remove_nonempty_20261111_plot'));
  assert.ok(inventory.business.some(row => row.id === 'recurring_release_final_20261111_cost'));
  assert.ok(inventory.business.some(row => row.id === 'recurring_release_final_20261111_rerecord'));
});

test('profile and deployment evidence are inventoried as metadata without users deletion targets', () => {
  const files = fixture(), prefix = 'mas-harness-mvp/';
  files[prefix + 'profile-native-final.json'] = { kind: 'native-profile-nickname', owner: 'owner', status: 'passed', users: [{ id: 'original-user' }] };
  files[prefix + 'integrated-cloud-deployment.json'] = { kind: 'integrated-cloud-deployment', status: 'passed', submitted: [{ env: 'env' }], verified: [{ env: 'env' }] };
  const inventory = createInventory(files);
  assert.ok(!inventory.business.some(row => row.collection === 'users' || row.id === 'original-user'));
  assert.ok(inventory.excludedSources.some(row => row.source.endsWith('profile-native-final.json') && row.reason === 'profile_users_protected_no_cleanup_target'));
  assert.ok(inventory.excludedSources.some(row => row.source.endsWith('integrated-cloud-deployment.json') && row.reason === 'deployment_metadata_only_no_cleanup_target'));
  files[prefix + 'profile-native-final.json'].owner = 'other';
  assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/);
  files[prefix + 'profile-native-final.json'].owner = 'owner';
  files[prefix + 'integrated-cloud-deployment.json'].verified[0].env = 'other';
  assert.throws(() => createInventory(files), /EVIDENCE_OWNER_OR_ENV_MISMATCH/);
});

test('real inflight late callback retains only its owner-bound request and exact local key', () => {
  const files = fixture();
  files['late-callback-real-inflight-20261111.json'] = { owner: 'owner', reqId: 'late_20261111_main', key: 'agri_late_callback_20261111_main', afterLogin: { openid: 'owner' }, before: { users: [{ id: 'original-user' }] } };
  const inventory = createInventory(files);
  assert.ok(inventory.reqIds.includes('late_20261111_main'));
  assert.ok(inventory.localStorageKeys.includes('agri_late_callback_20261111_main'));
  assert.ok(!inventory.business.some(row => row.collection === 'users' || row.id === 'original-user'));
  files['late-callback-real-inflight-20261111.json'].afterLogin.openid = 'other';
  assert.throws(() => createInventory(files), /EVIDENCE_OWNER_MISMATCH/);
});

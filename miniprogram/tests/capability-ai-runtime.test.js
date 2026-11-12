'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SCENARIOS, installmentValid, offlineValid, replayValid, acceptRecovery, beginAttempt } = require('../../scripts/capability-ai-runtime');
const oldFingerprint = 'a'.repeat(64), newFingerprint = 'b'.repeat(64);

test('collector exposes five scenarios and resumes compact acknowledgement without replaying a committed command', () => {
  assert.deepEqual(SCENARIOS, ['installment', 'offline', 'replay', 'stock', 'sales']);
  const source = require('node:fs').readFileSync(require.resolve('../../scripts/capability-ai-runtime'), 'utf8');
  assert.match(source, /if \(handle.status === 'cloudApplied'\) return handle/);
  assert.match(source, /if \(!handle.response \|\| handle.response.status !== 'cloudApplied'\)/);
  assert.match(source, /ORIGINAL_JOURNAL_VERSION_MISMATCH/);
  assert.match(source, /s\.business\.acknowledge\(id,receipt\)/);
  assert.doesNotMatch(source, /JSON\.stringify\(handle\.readbacks\)/);
  assert.match(source, /action:'getBusinessCommand',commandId:/);
  assert.match(source, /pendingQuery \? pendingQuery\[0\]/);
  const run = { productFingerprint: oldFingerprint, cases: { replay: { status: 'failed' } } };
  const original = JSON.stringify(run);
  assert.throws(() => acceptRecovery(run, newFingerprint), /EXPLICIT_RECOVERY/);
  assert.throws(() => acceptRecovery(run, newFingerprint, oldFingerprint, 'fix-1'), /MISMATCH/);
  assert.throws(() => acceptRecovery(run, newFingerprint, newFingerprint), /REPAIR_BATCH/);
  assert.equal(JSON.stringify(run), original);
  acceptRecovery(run, newFingerprint, newFingerprint, 'fix-1', 'first');
  assert.equal(run.productFingerprint, oldFingerprint);
  assert.equal(run.candidateFingerprint, newFingerprint);
  assert.equal(run.cases.replay.status, 'failed');
  assert.deepEqual(run.recoveryBatches, [{ id: 'fix-1', previousFingerprint: oldFingerprint, fingerprint: newFingerprint, at: 'first' }]);
  acceptRecovery(run, newFingerprint, newFingerprint, 'fix-1', 'again');
  assert.equal(run.recoveryBatches.length, 1);
  assert.throws(() => acceptRecovery(run, oldFingerprint, oldFingerprint, 'fix-1'), /REBOUND/);
});

test('installment predicate requires three distinct actual records with exact final cents', () => {
  const ruleId = 'fixture_rule', ids = ['period1', 'period2', 'period3'];
  const state = {
    tags: { recurring: [{ id: ruleId, occurrences: ids.map((costId, index) => ({ costId, key: `${ruleId}:I:${index + 1}` })) }] },
    costs: ids.map((id, index) => ({ id, recurringId: ruleId, occurrenceKey: `${ruleId}:I:${index + 1}`, totalCents: [3333, 3333, 3334][index] }))
  };
  assert.equal(installmentValid(state, ruleId, ids), true);
  state.costs[2].totalCents = 3333;
  assert.equal(installmentValid(state, ruleId, ids), false);
  state.costs[2].totalCents = 3334;
  assert.equal(installmentValid(state, ruleId, ['period1', 'period1', 'period3']), false);
  state.tags.recurring[0].occurrences.push({ key: `${ruleId}:I:4`, costId: 'unexpected' });
  assert.equal(installmentValid(state, ruleId, ids), false);
});

test('offline predicate rejects local-only, missing predecessor and stale cloud acknowledgements', () => {
  const id = 'fixture_cost', ids = ['create', 'update'];
  const local = { cost: { id, totalCents: 12000 }, journal: [{ command: { commandId: 'create' }, status: 'cloudApplied', dependencies: [] }, { command: { commandId: 'update' }, status: 'cloudApplied', dependencies: ['create'] }] };
  const cloud = { id, totalCents: 12000 };
  assert.equal(offlineValid(local, cloud, id, ids), true);
  local.journal[1].status = 'localSavedAwaitingSync';
  assert.equal(offlineValid(local, cloud, id, ids), false);
  local.journal[1].status = 'cloudApplied';
  assert.equal(offlineValid(local, { id, totalCents: 10000 }, id, ids), false);
  local.journal[1].dependencies = [];
  assert.equal(offlineValid(local, cloud, id, ids), false);
  assert.equal(offlineValid(local, cloud, id, ['create', 'missing']), false);
  local.journal[1].dependencies = ['create'];
  assert.equal(offlineValid(local, { ...cloud, note: 'other' }, id, ids), false);
  delete local.journal[1].dependencies;
  assert.equal(offlineValid(local, cloud, id, ids), false);
});

test('replay predicate requires two preserved cloud duplicate receipts and no domain changes', () => {
  const before = { costs: [{ id: 'fixture_cost', totalCents: 10000 }], tags: { stock: [{ id: 'fixture_stock', onHand: 7 }] } };
  const after = JSON.parse(JSON.stringify(before));
  const responses = [0, 1].map(() => ({ ok: true, duplicate: true, status: 'cloudApplied', receipt: { commandId: 'original' } }));
  assert.equal(replayValid(before, after, responses, 'original'), true);
  assert.equal(replayValid(before, after, [responses[0], { ok: false, transportError: { code: 'TIMEOUT' } }], 'original'), false);
  assert.equal(replayValid(before, after, responses, 'different'), false);
  const row = { id: 'replay', status: 'failed', error: { code: 'conflict' }, finishedAt: 'old', attempts: [{ status: 'older' }], beforeVersions: { tags: 'old' }, replays: responses, commands: { period1: { commandId: 'original-period1', status: 'cloud_dispatching', response: { status: 'cloudApplied' } } }, requests: { query: { reqId: 'original-request', status: 'dispatching' } } };
  const previous = JSON.parse(JSON.stringify(row));
  beginAttempt(row, newFingerprint, 'fix-1', oldFingerprint, 'next');
  const { attempts, ...evidence } = previous;
  assert.deepEqual(row.attempts[1], { ...evidence, productFingerprint: oldFingerprint });
  assert.deepEqual(row.attempts[0], attempts[0]);
  assert.equal(row.commands.period1.commandId, 'original-period1');
  assert.equal(row.requests.query.reqId, 'original-request');
  row.commands.period1.status = 'cloudApplied';
  assert.equal(row.attempts[1].commands.period1.status, 'cloud_dispatching');
  beginAttempt(row, newFingerprint, 'fix-1', oldFingerprint, 'later');
  assert.equal(row.attempts[2].productFingerprint, newFingerprint);
  assert.equal(row.attempts[1].error.code, 'conflict');
  after.tags.stock[0].onHand = 6;
  assert.equal(replayValid(before, after, responses, 'original'), false);
});

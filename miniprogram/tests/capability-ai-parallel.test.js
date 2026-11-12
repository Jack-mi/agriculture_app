const test = require('node:test');
const assert = require('node:assert/strict');
const { CONCURRENCY, cloudSnapshot, productFingerprint, acceptRecovery, requestAttempt, confirmationAttempt, assertRequestOutcome } = require('../../scripts/capability-ai-parallel');
const domain = require('../utils/business-domain');

test('parallel collection is bounded and cloud snapshots retain original versions', () => {
  assert.equal(CONCURRENCY, 4);
  const weather = { _id: 'p@2026-11-05', _openid: 'owner', plotId: 'p', date: '2026-11-05', t: -5, p: null, src: 'manual', apiValues: { t: 1 }, manualOverlay: { t: -5 } };
  const admin = { query(expression) {
    const collection = JSON.parse(expression.match(/^db\.collection\(([^)]+)\)/)[1]);
    const rows = collection === 'weather' ? [weather] : collection === 'costs' ? [{ _id: 'c', _openid: 'owner', totalCents: 100 }] : [];
    return { rows, total: rows.length };
  } };
  const snapshot = cloudSnapshot(admin, 'owner');
  assert.equal(snapshot.costs[0].id, 'c');
  const expected = { ...weather }; delete expected.plotId; delete expected.date;
  assert.equal(domain.version(snapshot.weather.p['2026-11-05']), domain.version(expected));
  assert.equal(weather.plotId, 'p');
  assert.match(productFingerprint(), /^[a-f0-9]{64}$/);
});

test('negative requests accept an explicit safe rejection without fabricating model usage', () => {
  const rejected = { status: 'failed', result: { reason: 'snapshot_invalid', actions: [], stageDurations: { modelCalls: 0 } } };
  assert.doesNotThrow(() => assertRequestOutcome({ negativeExpected: true, expectedRequestStatus: 'failed', expectedReason: 'snapshot_invalid', expectedModelCalls: 0 }, rejected));
  assert.throws(() => assertRequestOutcome({ negativeExpected: true }, rejected), /MODEL_REQUEST_FAILED/);
  assert.throws(() => assertRequestOutcome({ negativeExpected: true, expectedRequestStatus: 'failed', expectedModelCalls: 1 }, rejected), /MODEL_CALL_COUNT_MISMATCH/);
});

test('explicit repair fingerprint appends lineage without replacing original fingerprint or failures', () => {
  const old = 'a'.repeat(64), next = 'b'.repeat(64), run = { productFingerprint: old, inputHash: 'original-harness', cases: { pricing: { status: 'failed', reason: 'model' } } };
  const original = JSON.stringify(run);
  assert.throws(() => acceptRecovery(run, next), /EXPLICIT_RECOVERY/);
  assert.throws(() => acceptRecovery(run, next, { repairBatch: 'fix1', recoveryFingerprint: old }), /MISMATCH/);
  assert.equal(JSON.stringify(run), original);
  acceptRecovery(run, next, { repairBatch: 'fix1', recoveryFingerprint: next });
  assert.equal(run.productFingerprint, old);
  assert.equal(run.inputHash, 'original-harness');
  assert.equal(run.cases.pricing.reason, 'model');
  assert.equal(run.recoveryBatches[0].previousFingerprint, old);
  acceptRecovery(run, next, { repairBatch: 'fix1', recoveryFingerprint: next });
  assert.equal(run.recoveryBatches.length, 1);
  assert.throws(() => acceptRecovery(run, old, { repairBatch: 'fix1', recoveryFingerprint: old }), /REBOUND/);
});

test('unresolved requests retain original input and reqId; only verified terminal requests get new attempts', () => {
  const definition = { id: 'pricing.perDay', text: '3人干2天', context: { today: '2026-11-10' } };
  const previous = { id: definition.id, reqId: 'old-request', input: { reqId: 'old-request', message: '原话', ctxKey: 'old-thread' }, status: 'unresolved', finishedAt: 'old', reason: 'transport', productFingerprint: 'old', attempts: [{ status: 'older' }], result: { actions: [{ type: 'cost.create' }] }, confirmation: { status: 'failed', reason: 'binding' } };
  const original = JSON.stringify(previous);
  for (const status of ['', 'running']) {
    const row = requestAttempt(previous, definition, status, 'new', 'fix1', 'new-request');
    assert.equal(row.reqId, 'old-request');
    assert.deepEqual(row.input, previous.input);
    assert.equal(row.status, 'running');
    assert.equal(row.requestProductFingerprint, 'old');
    assert.equal(row.productFingerprint, 'new');
    assert.equal(row.attempts[1].confirmation.reason, 'binding');
  }
  for (const status of ['failed', 'timed_out', 'succeeded']) {
    const row = requestAttempt(previous, definition, status, 'new', 'fix1', 'new-request');
    assert.equal(row.reqId, 'new-request');
    assert.equal(row.input.message, definition.text);
    assert.equal(row.status, 'prepared');
    assert.equal(row.requestProductFingerprint, 'new');
    assert.equal(row.confirmation, undefined);
    row.attempts[1].result.actions[0].type = 'changed';
    assert.equal(previous.result.actions[0].type, 'cost.create');
  }
  assert.equal(JSON.stringify(previous), original);
});

test('confirmation retries preserve full old evidence and original req/action/command identities', () => {
  const row = { reqId: 'request', draft: { actionId: 'action' } }, prior = { status: 'failed', reqId: 'request', actionId: 'action', commandId: 'original-command', reason: 'transport', finishedAt: 'old', attempts: [{ status: 'older' }], journal: { command: { commandId: 'original-command', actionId: 'action', requestId: 'request', archived: true }, status: 'cloudApplied' }, readbacks: [{ id: 'original-target', version: 'old' }] };
  const next = confirmationAttempt(prior, row, 'new-fingerprint', 'fix1');
  assert.equal(next.commandId, 'original-command');
  assert.equal(next.reqId, 'request');
  assert.equal(next.actionId, 'action');
  assert.equal(next.status, 'pending');
  assert.equal(next.attempts[1].reason, 'transport');
  assert.equal(next.attempts[1].journal.command.archived, true);
  next.readbacks[0].version = 'changed';
  assert.equal(next.attempts[1].readbacks[0].version, 'old');
  assert.throws(() => confirmationAttempt(prior, { ...row, reqId: 'other' }, 'new', 'fix1'), /REQUEST_CHANGED/);
  const source = require('node:fs').readFileSync(require.resolve('../../scripts/capability-ai-parallel'), 'utf8');
  assert.match(source, /options\.ids\.includes\(c\.id\)/);
  assert.match(source, /ORIGINAL_CLOUD_RECEIPT_MISSING/);
  assert.match(source, /getBusinessCommand/);
});

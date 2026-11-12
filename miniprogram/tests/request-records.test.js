const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('./ai-records-db');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');
const { createAuthenticatedService: createService } = require('./ai-records-db');

test('wrapped commit conflicts retry admission without duplicate messages; other errors never retry', async () => {
  const db = createDatabase();
  const transaction = db.runTransaction.bind(db);
  let attempts = 0;
  db.runTransaction = async callback => {
    attempts++;
    if (attempts <= 7) throw new Error('database.runTransaction:fail TransactionConflict');
    return transaction(callback);
  };
  const records = createRecords(db);
  assert.equal((await records.begin('one', { reqId: 'conflict', message: 'fixture', source: 'test' })).started, true);
  assert.equal(attempts, 8);
  assert.equal(db.dump('advisorRequests').length, 1);
  assert.equal(db.dump('advisorMessages').length, 1);
  attempts = 0;
  db.runTransaction = async () => { attempts++; throw new Error('permission denied'); };
  await assert.rejects(records.begin('one', { reqId: 'permission', message: 'fixture' }), /permission/);
  assert.equal(attempts, 1);
  attempts = 0;
  db.runTransaction = async () => { attempts++; throw new Error('TransactionConflict'); };
  await assert.rejects(records.begin('one', { reqId: 'persistent', message: 'fixture' }), /TransactionConflict/);
  assert.equal(attempts, 10);
});

test('CloudBase _id readback: progress and finish strip immutable _id', async () => {
  const db = createDatabase();
  const records = createRecords(db);
  const admitted = await records.begin('test_owner', { reqId: 'r1', ctxKey: 's_wheat', message: '记一笔', source: 'manual' });
  assert.equal(admitted.started, true);
  assert.equal(db.dump('advisorMessages')[0].text, '记一笔');
  await records.progress('test_owner', 'r1', 'actual-model', ['农事决策:query_seasons']);
  const final = await records.finish('test_owner', 'r1', { ok: true, reply: '拟好了', reasoning: 'private', actions: [{ type: 'cost.create', cost: { note: '种子', reasoning: 'private', apiKey: 'credential' } }], toolTrace: ['query_costs'] }, 'actual-model', ['credential']);
  assert.equal(final.status, 'succeeded');
  assert.equal(final.model, 'actual-model');
  assert.equal(final.actions[0].actionId, 'r1:0');
  const serialized = JSON.stringify(db.dump('advisorRequests'));
  assert.ok(!serialized.includes('private'));
  assert.ok(!serialized.includes('credential'));
  const service = createService(db);
  assert.equal((await service.dispatch('test_owner', { action: 'getRequest', reqId: 'r1' })).request.result.reply, '拟好了');
});

test('recurring drafts preserve their schedule and installment fields through request persistence', async () => {
  const db = createDatabase(), records = createRecords(db);
  await records.begin('one', { reqId: 'recurring-month-end', message: '新建地租周期' });
  const recurring = { name: '地租', dir: 'out', cat: 'asset', amount: 100, freq: 'month', day: 31, startAt: '2026-01-31', endAt: '2026-12-31', enabled: true, installTotalCents: 10000, installPeriods: 3 };
  const result = await records.finish('one', 'recurring-month-end', { ok: true, reply: '已起草', actions: [{ type: 'recurring.create', recurring }] }, 'model');
  assert.equal(result.actions[0].recurring.startAt, '2026-01-31');
  assert.equal(result.actions[0].recurring.endAt, '2026-12-31');
  assert.equal(result.actions[0].recurring.enabled, true);
  assert.equal(result.actions[0].recurring.installTotalCents, 10000);
  assert.equal(result.actions[0].recurring.installPeriods, 3);
});

test('user message transactions retry wrapped conflicts but not unrelated failures', async () => {
  const db = createDatabase();
  const original = db.runTransaction.bind(db);
  let attempts = 0;
  db.runTransaction = callback => ++attempts <= 2 ? Promise.reject(new Error('DATABASE_TRANSACTION_CONFLICT')) : original(callback);
  const service = createService(db);
  const event = { action: 'putMessages', threadKey: 'retry', messages: [{ id: 'm1', role: 'me', text: 'fixture', at: Date.now(), source: 'test' }] };
  assert.equal((await service.dispatch('one', event)).acceptedIds.length, 1);
  assert.equal(attempts, 3);
  assert.equal(db.dump('advisorMessages').length, 1);
  attempts = 0;
  db.runTransaction = async () => { attempts++; throw new Error('permission denied'); };
  await assert.rejects(service.dispatch('one', Object.assign({}, event, { messages: [Object.assign({}, event.messages[0], { id: 'm2' })] })), /permission/);
  assert.equal(attempts, 1);
});

test('reqId atomically admits once, changed intent conflicts, owners are isolated', async () => {
  const db = createDatabase();
  const records = createRecords(db);
  const event = { reqId: 'same', message: '问题' };
  const outcomes = await Promise.all(Array.from({ length: 12 }, () => records.begin('one', event)));
  assert.equal(outcomes.filter(result => result.started).length, 1);
  assert.equal((await records.begin('one', { reqId: 'same', message: '另一个问题' })).reason, 'id_conflict');
  assert.equal((await records.begin('two', event)).started, true);
  assert.equal(db.dump('advisorMessages').length, 2);
  assert.equal((await createService(db).dispatch('other', { action: 'getRequest', reqId: 'same', openid: 'one' })).request, null);
});

test('hard-killed running is query timed_out, duplicate never starts again', async () => {
  let clock = Date.now();
  const db = createDatabase();
  const records = createRecords(db, () => clock);
  await records.begin('one', { reqId: 'timeout', message: '查当前季支出' });
  clock += 100000;
  assert.equal((await createService(db, () => clock).request('one', 'timeout')).status, 'timed_out');
  const retry = await records.begin('one', { reqId: 'timeout', message: '查当前季支出' });
  assert.equal(retry.started, false);
  assert.equal(retry.status, 'timed_out');
});

test('query receipts preserve provenance and aggregates without leaking record text or secrets', async () => {
  const db = createDatabase(), records = createRecords(db);
  await records.begin('one', { reqId: 'query-provenance', message: '查询原账' });
  const query = { tool: 'query_summary', scope: { filter: { seasonId: 's1' } }, source: 'cloud', complete: true, truncated: false, warnings: [], sourceRefs: [{ collection: 'costs', id: 'c1' }], observedVersions: [{ collection: 'costs', id: 'c1', version: '1234567890abcdef' }], summary: { expense: 100, net: -100 }, records: [{ note: 'private' }], apiKey: 'private-secret' };
  const result = await records.finish('one', 'query-provenance', { ok: true, reply: '支出100元', queryEvidence: [query], evidenceRefs: [{ kind: 'memory', id: 'm1', version: '1234567890abcdef' }] }, 'model');
  assert.deepEqual(result.queryEvidence[0].summary, { expense: 100, net: -100 });
  assert.equal(result.queryEvidence[0].scope.filter.seasonId, 's1');
  assert.equal(result.queryEvidence[0].observedVersions[0].version, '1234567890abcdef');
  assert.equal(result.queryEvidence[0].records, undefined); assert.equal(result.queryEvidence[0].apiKey, undefined);
  assert.equal(result.evidenceRefs[0].kind, 'memory'); assert.equal(result.evidenceRefs[0].version, '1234567890abcdef');
});

test('persisted financial receipts retain trend and balance scope through authenticated request readback', async () => {
  const db = createDatabase(), records = createRecords(db);
  await records.begin('one', { reqId: 'finance-scopes', message: '查询财务范围' });
  const query = { tool: 'query_finance', scope: { kind: 'season', seasonId: 's1' }, source: 'cloud', complete: true, truncated: false, warnings: ['account_incomplete'], sourceRefs: [], observedVersions: [], summary: { expense: 100 }, trendScope: { filter: { from: '2026-06-01', to: '2026-11-30', seasonId: 's1' }, months: 6, dateBasis: 'cost.date' }, balanceScope: 'account_all_history', accounts: [{ key: 'cash', balance: null }], stockValuation: { complete: false, knownValue: 0 } };
  const result = await records.finish('one', 'finance-scopes', { ok: true, queryEvidence: [query] }, 'model');
  assert.deepEqual(result.queryEvidence[0], query);
  const readback = await createService(db).request('one', 'finance-scopes');
  assert.deepEqual(readback.result.queryEvidence[0], query);
});

test('invalid snapshot failure retains its actual reason and never becomes a model failure or successful answer', async () => {
  const db = createDatabase(), records = createRecords(db);
  await records.begin('one', { reqId: 'invalid-snapshot', message: '查询范围' });
  const result = await records.finish('one', 'invalid-snapshot', { ok: false, reason: 'snapshot_invalid', reply: '本机范围快照无效，未回退云端旧账', actions: [], stageDurations: { modelCalls: 0 } }, 'model');
  assert.equal(result.reason, 'snapshot_invalid'); assert.equal(result.status, 'failed');
  assert.equal(result.stageDurations.modelCalls, 0); assert.deepEqual(result.actions, []);
});

test('deleted thread cannot be resurrected by in-flight final; >100 requests scrubbed', async () => {
  const db = createDatabase();
  const records = createRecords(db);
  for (let index = 0; index < 105; index++) await records.begin('one', { reqId: 'r' + index, ctxKey: 'delete_me', message: 'private input' });
  const service = createService(db);
  await service.dispatch('one', { action: 'deleteThread', threadKey: 'delete_me' });
  assert.equal(db.dump('advisorMessages').length, 0);
  assert.ok(db.dump('advisorRequests').every(record => !record.input && record.deletedAt));
  assert.equal((await records.finish('one', 'r0', { ok: true, reply: 'private output' }, 'model')).reason, 'deleted');
  assert.equal((await records.begin('one', { reqId: 'new', ctxKey: 'delete_me', message: 'again' })).reason, 'thread_deleted');
});
test('configured non-sk secret redacted before any durable input write; original intent hash remains stable', async () => {
  const db = createDatabase();
  const secret = 'arbitrary-configured-secret-456';
  await db.collection('config').doc('advisor_ai_one').set({ data: { apiKey: secret } });
  const records = createRecords(db);
  const event = { reqId: 'secret-input', message: 'my key ' + secret };
  await records.begin('one', event);
  const serialized = JSON.stringify(db.dump('advisorMessages').concat(db.dump('advisorRequests')));
  assert.ok(!serialized.includes(secret));
  assert.ok(serialized.includes('[redacted]'));
  await createService(db).dispatch('one', { action: 'putMessages', messages: [{ id: 'user:secret-input', role: 'me', text: event.message, at: Date.now() }] });
  assert.ok(!JSON.stringify(db.dump('advisorMessages')).includes(secret));
  await db.collection('config').doc('advisor_ai_one').set({ data: { apiKey: 'rotated-secret' } });
  assert.equal((await records.begin('one', event)).started, false);
});

test('expired read-only resume is single-claim and stale execution cannot overwrite it', async () => {
  let clock = Date.now();
  const db = createDatabase(), records = createRecords(db, () => clock);
  const event = { reqId: 'resume-readonly', ctxKey: 'resume-thread', message: '请只读核对账本和种植季，不修改任何记录', context: {} };
  const first = await records.begin('one', event);
  assert.equal(first.record.executionGeneration, 1);
  await records.checkpoint('one', event.reqId, { version: 'mas-harness-mvp/1', readOnly: true, status: 'running' }, 1);
  clock += 111000;
  assert.equal((await records.begin('one', event)).status, 'timed_out');
  const claims = await Promise.all([
    records.begin('one', { ...event, resume: true }),
    records.begin('one', { ...event, resume: true })
  ]);
  assert.equal(claims.filter(result => result.started).length, 1);
  assert.equal(claims.filter(result => !result.started).length, 1);
  assert.equal(claims.find(result => result.started).record.executionGeneration, 2);
  assert.equal((await records.checkpoint('one', event.reqId, { version: 'mas-harness-mvp/1', readOnly: true, packet: { packetId: 'old', status: 'succeeded' } }, 1)).reason, 'stale_execution');
  const stale = await records.finish('one', event.reqId, { ok: true, reply: 'old result', actions: [] }, 'old-model', undefined, 1);
  assert.equal(stale.reason, 'stale_execution');
  assert.equal(db.dump('advisorMessages').length, 1);
  const final = await records.finish('one', event.reqId, { ok: true, reply: 'new result', actions: [] }, 'new-model', undefined, 2);
  assert.equal(final.ok, true);
  assert.equal(final.reply, 'new result');
  assert.equal(db.dump('advisorMessages').length, 2);
});

test('draft or non-expired requests cannot be resumed as read-only work', async () => {
  let clock = Date.now();
  const db = createDatabase(), records = createRecords(db, () => clock);
  const event = { reqId: 'resume-draft', message: '核对账本和种植季并拟100元化肥草稿' };
  await records.begin('one', event);
  await records.checkpoint('one', event.reqId, { version: 'mas-harness-draft/1', readOnly: false, status: 'running' }, 1);
  clock += 111000;
  assert.equal((await records.begin('one', { ...event, resume: true })).reason, 'resume_not_allowed');
  const active = { reqId: 'resume-active', message: '请只读核对账本和种植季，不修改任何记录' };
  await records.begin('one', active);
  assert.equal((await records.begin('one', { ...active, resume: true })).reason, 'resume_not_allowed');
});

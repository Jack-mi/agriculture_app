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
    if (attempts <= 2) throw new Error('database.runTransaction:fail TransactionConflict');
    return transaction(callback);
  };
  const records = createRecords(db);
  assert.equal((await records.begin('one', { reqId: 'conflict', message: 'fixture', source: 'test' })).started, true);
  assert.equal(attempts, 3);
  assert.equal(db.dump('advisorRequests').length, 1);
  assert.equal(db.dump('advisorMessages').length, 1);
  attempts = 0;
  db.runTransaction = async () => { attempts++; throw new Error('permission denied'); };
  await assert.rejects(records.begin('one', { reqId: 'permission', message: 'fixture' }), /permission/);
  assert.equal(attempts, 1);
  attempts = 0;
  db.runTransaction = async () => { attempts++; throw new Error('TransactionConflict'); };
  await assert.rejects(records.begin('one', { reqId: 'persistent', message: 'fixture' }), /TransactionConflict/);
  assert.equal(attempts, 3);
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
  await records.begin('one', { reqId: 'timeout', message: '问题' });
  clock += 100000;
  assert.equal((await createService(db, () => clock).request('one', 'timeout')).status, 'timed_out');
  const retry = await records.begin('one', { reqId: 'timeout', message: '问题' });
  assert.equal(retry.started, false);
  assert.equal(retry.status, 'timed_out');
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

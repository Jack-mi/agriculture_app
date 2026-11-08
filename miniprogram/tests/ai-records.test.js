const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('./ai-records-db');
const { createAuthenticatedService: createService } = require('./ai-records-db');
const { messageRecord } = require('../../cloudfunctions/userRecords/service');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');

function event(index) { return { id: 'e' + index, name: 'cost_saved', at: Date.now() - index, entityType: 'costs', entityId: 'c' + index, reqId: '', status: 'saved_local', source: 'test', version: '1' }; }
async function completed(db) {
  const records = createRecords(db);
  await records.begin('one', { reqId: 'r1', ctxKey: 'g', message: '建地块' });
  await records.finish('one', 'r1', { ok: true, reply: '拟好了', actions: [{ type: 'plot.create', name: '南地', area: 12 }] }, 'actual');
  return createService(db);
}
test('AI删地建议仍可拒绝，不能由普通确认命令直接执行删除', async () => {
  const db = createDatabase(), records = createRecords(db), service = createService(db);
  await db.collection('plots').doc('remove-plot').set({ data: { _openid: 'one', id: 'remove-plot', name: '测试地', area: 2 } });
  await records.begin('one', { reqId: 'remove-request', ctxKey: 'g', message: '删除这块地' });
  await records.finish('one', 'remove-request', { ok: true, reply: '请到专用页核对', actions: [{ type: 'plot.remove', plotId: 'remove-plot' }] }, 'actual');
  const rejected = await service.dispatch('one', { action: 'rejectAction', actionId: 'remove-request:0', reqId: 'remove-request', cardId: 'remove-request:0', threadKey: 'g' });
  assert.equal(rejected.action.status, 'rejected');
  assert.equal(db.dump('plots').length, 1);
});
test('event contract accepts events/list and acceptedIds, allowlist rejects sensitive metadata atomically', async () => {
  const db = createDatabase();
  const service = createService(db);
  const same = event(1);
  assert.deepEqual(await service.dispatch('one', { action: 'putEvents', events: [same] }), { ok: true, acceptedIds: ['e1'] });
  assert.deepEqual(await service.dispatch('one', { action: 'putEvents', list: [same] }), { ok: true, acceptedIds: ['e1'] });
  assert.equal(db.dump('userEvents').length, 1);
  await assert.rejects(service.dispatch('one', { action: 'putEvents', events: [event(2), Object.assign(event(3), { metadata: { input: 'private' } })] }), { code: 'badargs' });
  assert.equal(db.dump('userEvents').length, 1);
  assert.equal((await service.dispatch('other', { action: 'listEvents', _openid: 'one' })).items.length, 0);
  const listed = await service.dispatch('one', { action: 'listEvents' });
  assert.equal(listed.items[0]._openid, undefined);
  assert.equal(listed.items[0]._id, undefined);
  await service.dispatch('one', { action: 'deleteUserEvents' });
  assert.equal(db.dump('userEvents').filter(record => record.name).length, 0);
  await service.dispatch('one', { action: 'putEvents', events: [same] });
  assert.equal(db.dump('userEvents').filter(record => record.name).length, 0);
  assert.equal((await service.dispatch('one', { action: 'listEvents' })).items.length, 0);
  await assert.rejects(service.dispatch('one', { action: 'putEvents', events: [], expectedOpenid: 'other' }), { code: 'account_changed' });
});
test('65 message and event pagination has no overlap, preserves same-time IDs', async () => {
  const db = createDatabase();
  const service = createService(db);
  for (let index = 0; index < 65; index++) {
    await service.dispatch('one', { action: 'putMessages', threadKey: 's1', messages: [{ id: 'm' + index, role: index % 2 ? 'ai' : 'me', text: String(index), at: 1000, source: 'test' }] });
  }
  await service.dispatch('one', { action: 'putEvents', events: Array.from({ length: 65 }, (_, index) => event(index)) });
  for (const action of ['getMessages', 'listEvents']) {
    let cursor;
    const ids = [];
    do {
      const page = await service.dispatch('one', { action, threadKey: 's1', cursor, limit: 30 });
      ids.push(...page.items.map(item => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(ids.length, 65);
    assert.equal(new Set(ids).size, 65);
  }
  assert.equal((await service.dispatch('one', { action: 'getThreads' })).items[0].count, 65);
});
test('message cards accept bool/string ok and Chinese tool names, omit reasoning/raw media/credentials', async () => {
  const record = messageRecord({ id: 'm1', role: 'me', text: '问答', at: 1000, reasoning: 'secret thought', img: 'wxfile://private', image: 'base64', toolNames: ['农事决策:query_seasons'], cards: [{ id: 'card1', type: 'cost.create', ok: true, payload: { calc: { mode: 'perMu', mu: 2, unitPrice: 5 }, apiKey: 'private', reasoning: 'private' } }] });
  assert.equal(record.cards[0].ok, true);
  assert.equal(record.cards[0].payload.calc.unitPrice, 5);
  assert.ok(!JSON.stringify(record).includes('private'));
  assert.ok(!JSON.stringify(record).includes('secret thought'));
  assert.throws(() => messageRecord({ id: 'm2', role: 'me', at: 1000, text: 'data:image/jpeg;base64,aabb' }), { code: 'badargs' });
  const db = createDatabase();
  const service = createService(db);
  await service.dispatch('one', { action: 'putMessages', messages: [record] });
  record.cards[0].state = 'done';
  await service.dispatch('one', { action: 'putMessages', messages: [record] });
  assert.equal(db.dump('advisorMessages')[0].cards[0].state, 'done');
  await assert.rejects(service.dispatch('one', { action: 'putMessages', messages: [Object.assign({}, record, { text: 'changed' })] }), { code: 'id_conflict' });
});
test('action claim validates authoritative request tuple, isolates owner, denies arbitrary targets and token', async () => {
  const db = createDatabase();
  const service = await completed(db);
  const params = { action: 'claimAction', actionId: 'r1:0', reqId: 'r1', cardId: 'r1:0' };
  await assert.rejects(service.dispatch('other', params), { code: 'unknown_action' });
  await assert.rejects(service.dispatch('one', Object.assign({}, params, { cardId: 'fake' })), { code: 'unknown_action' });
  const claims = await Promise.all(Array.from({ length: 5 }, () => service.dispatch('one', params)));
  assert.equal(claims.filter(result => result.claimed).length, 1);
  const claim = claims.find(result => result.claimed);
  const target = { entityType: 'plot', entityId: 'ai_r1:0:0' };
  await assert.rejects(service.dispatch('one', { action: 'prepareAction', actionId: 'r1:0', claimToken: claim.claimToken, targets: [{ entityType: 'cost', entityId: 'wrong' }] }), { code: 'target_mismatch' });
  await service.dispatch('one', { action: 'prepareAction', actionId: 'r1:0', claimToken: claim.claimToken, targets: [target] });
  await assert.rejects(service.dispatch('one', { action: 'finishAction', actionId: 'r1:0', claimToken: 'fake', status: 'completed', targets: [target] }), { code: 'claim_mismatch' });
  const finished = await service.dispatch('one', { action: 'finishAction', actionId: 'r1:0', claimToken: claim.claimToken, status: 'completed', targets: [target] });
  assert.equal(finished.action.status, 'completed');
  assert.equal(finished.action.claimToken, undefined);
  assert.equal((await service.dispatch('one', params)).claimed, false);
});
test('reconciliation requires owner target marker, never treats missing target as permission to retry', async () => {
  const db = createDatabase();
  const service = await completed(db);
  const claim = await service.dispatch('one', { action: 'claimAction', actionId: 'r1:0', reqId: 'r1', cardId: 'r1:0' });
  await service.dispatch('one', { action: 'prepareAction', actionId: 'r1:0', claimToken: claim.claimToken, targets: [{ entityType: 'plot', entityId: 'ai_r1:0:0' }] });
  assert.equal((await service.dispatch('one', { action: 'reconcileAction', actionId: 'r1:0' })).needsReconciliation, true);
  await db.collection('plots').doc('target').set({ data: { _openid: 'other', id: 'ai_r1:0:0', aiActionId: 'r1:0' } });
  assert.equal((await service.dispatch('one', { action: 'reconcileAction', actionId: 'r1:0' })).needsReconciliation, true);
  await db.collection('plots').doc('target').set({ data: { _openid: 'one', id: 'ai_r1:0:0', aiActionId: 'r1:0' } });
  assert.equal((await service.dispatch('one', { action: 'reconcileAction', actionId: 'r1:0' })).action.status, 'completed');
});
test('unverified legacy cards remain readable but cannot create executable cloud authorization', async () => {
  const db = createDatabase();
  const service = createService(db);
  const params = { action: 'claimAction', actionId: 'legacy:old', reqId: '', cardId: 'old', threadKey: 's1' };
  await assert.rejects(service.dispatch('one', params), { code: 'unknown_action' });
  await service.dispatch('one', { action: 'putMessages', threadKey: 's1', messages: [{ id: 'm1', role: 'ai', text: 'old', at: 1000, cards: [{ id: 'old', type: 'plot.create', state: 'done', payload: { name: '南地', area: 2 } }] }] });
  await assert.rejects(service.dispatch('one', params), { code: 'LEGACY_REVIEW_REQUIRED' });
  const messages = await service.dispatch('one', { action: 'getMessages', threadKey: 's1' });
  assert.equal(messages.items[0].cards[0].state, 'done');
});

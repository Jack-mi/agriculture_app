const { authenticate, clientFixture } = require('./account-test-db');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('./ai-records-db');
const { createAuthenticatedService: createService } = require('./ai-records-db');
clientFixture();
const chatlog = require('../utils/chatlog');
let memory;
let db;
let service;
let failStorage;
let failCloud;
function reset() {
  memory = { guyuji_openid: 'one' };
  db = createDatabase();
  service = createService(db);
  failStorage = false;
  failCloud = false;
  global.wx = {
    getStorageSync: key => memory[key] && JSON.parse(JSON.stringify(memory[key])),
    setStorageSync: (key, value) => { if (failStorage) throw new Error('storage full'); memory[key] = JSON.parse(JSON.stringify(value)); },
    cloud: { callFunction: async ({ name, data }) => { if (failCloud) throw new Error('offline'); assert.equal(name, 'userRecords'); return { result: await service.dispatch(memory.guyuji_openid, data) }; } }
  };
  authenticate(memory && memory.guyuji_openid || 'one');
}
function messages(count) { return Array.from({ length: count }, (_, index) => ({ id: 'm' + index, role: index % 2 ? 'ai' : 'me', text: '消息' + index, at: 1000 + index })); }
test('upgrade preserves 85 messages, auto outbox survives offline/restart and retries only userRecords', async () => {
  reset();
  memory[chatlog.LEGACY_KEY] = { g: { msgs: messages(85), cards: {}, updatedAt: 2000 } };
  memory.guyuji_chat_legacy_owner = 'one';
  assert.equal(chatlog.load({}).msgs.length, 85);
  assert.equal(chatlog.status().pending, 85);
  failCloud = true;
  assert.equal((await chatlog.flush()).pending, 85);
  failCloud = false;
  await chatlog.retry();
  assert.equal(chatlog.status().pending, 0);
  assert.equal(db.dump('advisorMessages').length, 85);
  chatlog.save({}, { msgs: messages(85) });
  await chatlog.flush();
  assert.equal(db.dump('advisorMessages').length, 85);
});
test('account switching never uploads legacy/current outbox under another owner', async () => {
  reset();
  memory[chatlog.LEGACY_KEY] = { g: { msgs: messages(2), updatedAt: 2000 } };
  memory.guyuji_chat_legacy_owner = 'one';
  chatlog.load({});
  memory.guyuji_openid = 'two'; authenticate('two');
  assert.equal(chatlog.load({}), null);
  await chatlog.flush();
  assert.equal(db.dump('advisorMessages').length, 0);
  memory.guyuji_openid = 'one'; authenticate('one');
  await chatlog.flush();
  assert.ok(db.dump('advisorMessages').every(record => record._openid === 'one'));
});
test('local storage failure is thrown, leaves existing durable history untouched', () => {
  reset();
  chatlog.save({}, { msgs: messages(1) });
  failStorage = true;
  assert.throws(() => chatlog.save({}, { msgs: messages(2) }), { code: 'local_storage' });
  failStorage = false;
  assert.equal(chatlog.load({}).msgs.length, 1);
  assert.equal(chatlog.status().error, 'local_storage');
});
test('UI view cards use full pack.cards payload; states sync without replacing text', async () => {
  reset();
  const full = { id: 'c1', type: 'cost.create', title: '记种子', ok: '记上', payload: { calc: { mode: 'perMu', unitPrice: 10, mu: 3 }, note: '种子' } };
  const message = { id: 'm1', role: 'ai', text: '拟好了', at: 1000, cards: [{ id: 'c1', title: '记种子', state: 'open' }] };
  chatlog.save({}, { msgs: [message], cards: { c1: full } });
  await chatlog.flush();
  assert.equal(db.dump('advisorMessages')[0].cards[0].payload.calc.mu, 3);
  message.cards[0].state = 'done';
  chatlog.save({}, { msgs: [message], cards: { c1: full } });
  await chatlog.flush();
  assert.equal(db.dump('advisorMessages')[0].cards[0].state, 'done');
  assert.equal(db.dump('advisorMessages').length, 1);
});
test('new device pages all 65 messages, merging never drops offline messages', async () => {
  reset();
  for (const message of messages(65)) await service.dispatch('one', { action: 'putMessages', messages: [message] });
  chatlog.save({}, { msgs: [{ id: 'offline', role: 'me', text: '本机新消息', at: 2000 }] });
  let pack = await chatlog.pull({});
  while (pack.hasMore) pack = await chatlog.pull({}, true);
  assert.equal(pack.msgs.length, 66);
  assert.ok(pack.msgs.some(message => message.id === 'offline'));
});
test('delete clears pending history, persists deletion until offline retry, never reimports legacy', async () => {
  reset();
  memory[chatlog.LEGACY_KEY] = { g: { msgs: messages(3), updatedAt: 2000 } };
  memory.guyuji_chat_legacy_owner = 'one';
  chatlog.load({});
  await chatlog.flush();
  failCloud = true;
  await chatlog.deleteThread({});
  assert.equal(chatlog.load({}), null);
  assert.equal(chatlog.status().pending, 1);
  failCloud = false;
  await chatlog.flush();
  assert.equal(db.dump('advisorMessages').length, 0);
  assert.throws(() => chatlog.save({}, { msgs: messages(1) }), { code: 'thread_deleted' });
});
test('unknown legacy owner remains quarantined until explicit ownership recovery, then old plaintext clears', async () => {
  reset();
  memory[chatlog.LEGACY_KEY] = { g: { msgs: messages(2), updatedAt: 2000 } };
  assert.equal(chatlog.load({}), null);
  assert.equal(chatlog.legacyStatus().quarantined, true);
  await chatlog.flush();
  assert.equal(db.dump('advisorMessages').length, 0);
  assert.equal(Object.keys(memory[chatlog.LEGACY_KEY]).length, 1);
  await chatlog.confirmLegacyOwnership();
  assert.equal(chatlog.load({}).msgs.length, 2);
  assert.equal(db.dump('advisorMessages').length, 2);
  assert.deepEqual(memory[chatlog.LEGACY_KEY], {});
  await chatlog.deleteThread({});
  assert.deepEqual(memory[chatlog.LEGACY_KEY], {});
  assert.equal(chatlog.load({}), null);
});

test('declining old conversations asks only once per account and never uploads them', async () => {
  reset();
  memory[chatlog.LEGACY_KEY] = { g: { msgs: messages(2), updatedAt: 2000 } };
  assert.equal(chatlog.legacyStatus().quarantined, true);
  chatlog.keepLegacySeparate();
  assert.equal(chatlog.legacyStatus().quarantined, false);
  await chatlog.flush();
  assert.equal(db.dump('advisorMessages').length, 0);
  memory.guyuji_openid = 'two'; authenticate('two');
  assert.equal(chatlog.legacyStatus().quarantined, true);
  chatlog.keepLegacySeparate();
  assert.equal(chatlog.legacyStatus().quarantined, false);
  memory[chatlog.LEGACY_KEY].g.updatedAt = 3000;
  assert.equal(chatlog.legacyStatus().quarantined, true);
});
test('draft field provenance survives local conversation save and reload without becoming authority', () => {
  reset();
  const metadata = { schemaVersion: 2, draftVersion: 2, fieldSources: { '0.note': 'user_input', '0.settlement.state': 'model_suggestion' }, status: 'draft' };
  const card = { id: 'provenance', type: 'cost.create', payload: {}, draftVersion: 2, metadata };
  chatlog.save({}, { msgs: [{ id: 'ai:provenance', role: 'ai', text: '请核对', cards: [card] }], cards: { provenance: card } });
  assert.deepEqual(chatlog.load({}).cards.provenance.metadata, metadata);
  assert.deepEqual(chatlog.load({}).msgs[0].cards[0].metadata, metadata);
});

test('same-id pending to success queues its final message and cannot downgrade durable success', async () => {
  reset();
  chatlog.save({}, { msgs: [{ id: 'ai:r1', role: 'ai', reqId: 'r1', text: '处理中', status: 'running' }] });
  assert.equal(chatlog.status().pending, 0);
  chatlog.save({}, { msgs: [{ id: 'ai:r1', role: 'ai', reqId: 'r1', text: '已完成', status: 'succeeded' }] });
  assert.equal(chatlog.status().pending, 1);
  await chatlog.flush();
  assert.equal(db.dump('advisorMessages')[0].text, '已完成');
  chatlog.save({}, { msgs: [{ id: 'ai:r1', role: 'ai', reqId: 'r1', text: '迟到处理中', status: 'running' }] });
  assert.equal(chatlog.load({}).msgs[0].text, '已完成');
});

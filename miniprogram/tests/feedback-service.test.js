const test = require('node:test');
const assert = require('node:assert');
const { createService, beijingDayStart } = require('../../cloudfunctions/feedback/service');
const { createAccountDatabase } = require('./account-test-db');

function base(extra) {
  return Object.assign({
    submissionId: 'abcdef0123456789',
    category: 'idea',
    content: '保存账目后金额变了',
    images: [],
    page: 'pages/index/index',
    appVersion: '0.16.16',
    envVersion: 'develop',
    system: 'iOS 18',
    model: 'iPhone'
  }, extra);
}

test('stores feedback under the runtime openid with server time and status', async () => {
  const db = createAccountDatabase();
  const service = createService(db);
  const result = await service.submit('owner-1', base({ _openid: 'attacker', createdAt: 1 }));
  assert.equal(result.ok, true);
  const stored = await db.collection('feedback').where({ _openid: 'owner-1' }).get();
  assert.equal(stored.data.length, 1);
  assert.equal(stored.data[0]._openid, 'owner-1');
  assert.equal(stored.data[0].status, 'new');
  assert.equal(stored.data[0].content, '保存账目后金额变了');
  assert.notEqual(stored.data[0].createdAt, 1);
});

test('rejects short content, bad page, too many images and foreign fileIDs', async () => {
  const service = createService(createAccountDatabase());
  await assert.rejects(() => service.submit('owner-1', base({ content: '  太短  ' })), /badargs/);
  await assert.rejects(() => service.submit('owner-1', base({ page: 'https://evil.example/x' })), /badargs/);
  await assert.rejects(() => service.submit('owner-1', base({ images: ['https://evil.example/a.jpg'] })), /badargs/);
  await assert.rejects(() => service.submit('owner-1', base({ images: ['cloud://env/feedback/202611/a.jpg', 'cloud://env/feedback/202611/b.jpg', 'cloud://env/feedback/202611/c.jpg', 'cloud://env/feedback/202611/d.jpg'] })), /badargs/);
  await assert.rejects(() => service.submit('owner-1', base({ submissionId: 'bad' })), /badargs/);
});

test('accepts a feedback image stored under the feedback prefix', async () => {
  const db = createAccountDatabase();
  const service = createService(db);
  await service.submit('owner-1', base({ images: ['cloud://cloud1-demo.abc/feedback/202611/abcdef0123456789-0.jpg'] }));
  const stored = await db.collection('feedback').where({ _openid: 'owner-1' }).get();
  assert.equal(stored.data[0].images.length, 1);
});

test('same submission id never creates a second record', async () => {
  const db = createAccountDatabase();
  const service = createService(db);
  const first = await service.submit('owner-1', base());
  const second = await service.submit('owner-1', base());
  assert.equal(second.id, first.id);
  assert.equal(second.duplicate, true);
  const stored = await db.collection('feedback').where({ _openid: 'owner-1' }).get();
  assert.equal(stored.data.length, 1);
});

test('rate limits one submission per 30 seconds and 20 per day', async () => {
  const db = createAccountDatabase();
  const service = createService(db);
  await service.submit('owner-1', base());
  await assert.rejects(() => service.submit('owner-1', base({ submissionId: 'abcdef012345678a' })), /too_fast/);

  const busy = createAccountDatabase();
  const dayStart = beijingDayStart(Date.now());
  for (let i = 0; i < 20; i++) {
    await busy.collection('feedback').add({ data: { _openid: 'owner-2', submissionId: 'feed' + i, createdAt: Math.max(dayStart + 1000, Date.now() - 3600000), status: 'new' } });
  }
  await assert.rejects(() => createService(busy).submit('owner-2', base()), /too_many/);
});

test('accepts subpackage source pages and uses Asia/Shanghai day boundaries', async () => {
  const db = createAccountDatabase();
  const service = createService(db);
  const res = await service.submit('owner-3', base({ page: 'subpackages/plot/boundary' }));
  assert.equal(res.ok, true);
  assert.equal(beijingDayStart(Date.parse('2026-12-24T15:59:59Z')), Date.parse('2026-12-23T16:00:00Z'));
  assert.equal(beijingDayStart(Date.parse('2026-12-24T16:00:00Z')), Date.parse('2026-12-24T16:00:00Z'));
});

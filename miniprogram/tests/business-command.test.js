const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const domain = require('../utils/business-domain');
const { createDatabase, createAuthenticatedService } = require('./ai-records-db');

function fixture() {
  return { plots: [{ id: 'plot', name: '验证地', area: 10 }], seasons: [{ id: 'season', plotId: 'plot', crop: 'wheat', sowDate: '2026-01-01', status: 'growing' }], costs: [], logs: [], tasks: [], memory: [], weather: {}, tags: domain.normalizeTags({}) };
}
function build(snapshot, commandType, payload, commandId) {
  const command = { contractVersion: 2, commandType, payload, commandId, payloadHash: domain.fingerprint(payload) };
  const result = domain.execute(snapshot, command, { today: '2026-11-05', now: 1000 });
  command.expectedVersions = result.requiredReferences;
  return { command, result };
}
async function seed(db, owner, snapshot) {
  for (const collection of domain.COLLECTIONS) {
    if (collection === 'weather') continue;
    const rows = collection === 'tags' ? [snapshot.tags] : snapshot[collection];
    for (const row of rows) await db.collection(collection).doc(collection === 'tags' ? 'tags_' + owner : row.id).set({ data: Object.assign({}, row, { _openid: owner }) });
  }
}
function cost() { return { id: 'cost', dir: 'out', date: '2026-11-05', category: 'mach', subtypeName: '飞防', splitMode: 'manual', totalCents: 10000, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', attributionState: 'active', amountCents: 10000 }], settlement: { state: 'unpaid', party: '验证作业方' } }; }

function normalizeConfirmed(command, snapshot, actionId) {
  const card = { id: actionId, actionId, type: 'cost.create', payload: command.payload };
  command.payload = domain.actionOperations(card, snapshot, '2026-11-05')[0].payload;
  command.payloadHash = domain.fingerprint(command.payload);
  command.expectedVersions = domain.execute(snapshot, command, { today: '2026-11-05' }).requiredReferences;
}

async function claimDraft(db, service, snapshot, draft, reqId, context = {}) {
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  await records.begin('owner', { reqId, ctxKey: reqId, message: 'Confirm the original draft', context });
  const response = await records.finish('owner', reqId, { ok: true, reply: 'Review before saving', actions: [draft] }, 'fixture');
  const action = response.actions[0];
  const claim = await service.dispatch('owner', { action: 'claimAction', actionId: action.actionId, reqId, cardId: action.actionId });
  const operation = domain.actionOperations(claim.action.canonicalDraft, snapshot, '2026-11-05')[0];
  const command = build(snapshot, operation.commandType, operation.payload, reqId + '-command').command;
  Object.assign(command, { actionId: action.actionId, draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest });
  return { claim, command, base: { actionId: action.actionId, claimToken: claim.claimToken } };
}

test('客户端与云端业务计算和默认值逐字一致', () => {
  for (const file of ['business-domain.js', 'business-defaults.js']) for (const root of ['userRecords', 'advisorAgent']) assert.equal(fs.readFileSync(require.resolve('../utils/' + file), 'utf8'), fs.readFileSync(require.resolve('../../cloudfunctions/' + root + '/' + file), 'utf8'));
});
test('read-only command lookup binds persisted identity and preserves legacy empty receipt without writes', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  const payload = { plotId: 'plot', selectedPosition: { lat: 31.2, lng: 121.4, accuracy: 8, capturedAt: 1000 }, selectionReceiptId: 'selected-original' };
  const { result } = build(snapshot, 'plot.locate', payload, 'locate-noop');
  const located = result.snapshot;
  const command = build(located, 'plot.locate', payload, 'locate-noop').command;
  await seed(db, 'owner', located);
  const submitted = await service.dispatch('owner', { action: 'applyBusinessCommand', command });
  assert.deepEqual(submitted.receipt.targetVersions, []);
  const plotsBefore = db.dump('plots');
  const queries = [
    { commandId: command.commandId, command },
    { commandId: command.commandId, command: { ...command, payloadHash: '0'.repeat(16) } },
    { commandId: command.commandId, command: { ...command, payload: { ...payload, selectionReceiptId: 'other' }, payloadHash: domain.fingerprint({ ...payload, selectionReceiptId: 'other' }) } },
    { commandId: command.commandId, command: { ...command, commandType: 'plot.update' } },
    { commandId: 'wrong', command }
  ];
  const before = db.dump('config').filter(row => !row._id.startsWith('session_'));
  const queried = await service.dispatch('owner', { action: 'getBusinessCommand', ...queries[0] });
  assert.deepEqual(queried.commandIdentity, { owner: 'owner', commandId: command.commandId, commandType: command.commandType, payloadHash: command.payloadHash });
  assert.equal(queried.status, 'cloudApplied');
  assert.deepEqual(queried.receipt, submitted.receipt);
  assert.deepEqual(queried.changedRefs, []);
  for (const query of queries.slice(1)) await assert.rejects(service.dispatch('owner', { action: 'getBusinessCommand', ...query }));
  assert.equal((await service.dispatch('other', { action: 'getBusinessCommand', ...queries[0] })).receipt, null);
  await assert.rejects(service.dispatch('owner', { action: 'getBusinessCommand', ...queries[0], expectedOpenid: 'other' }), { code: 'account_changed' });
  assert.deepEqual(db.dump('plots'), plotsBefore);
  assert.deepEqual(db.dump('config').filter(row => !row._id.startsWith('session_')), before);
  await db.collection('users').doc('fixture_owner').update({ data: { status: 'closing' } });
  await assert.rejects(service.dispatch('owner', { action: 'getBusinessCommand', ...queries[0] }), { code: 'account_closing' });
});
test('home todo confirmation uses the frozen plot scope and applies its command only once', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture();
  snapshot.plots.push({ id: 'other', name: '另一块地', area: 5 });
  snapshot.seasons.push({ ...snapshot.seasons[0], id: 'other-season', plotId: 'other' });
  await seed(db, 'owner', snapshot);
  const context = { ledgerRange: { filter: { plotId: 'plot', plotIds: ['plot'], seasonIds: ['season'] } } };
  const draft = { type: 'task.create', seasonId: 'season', title: '巡田', date: '2026-11-22' };
  const invalid = await claimDraft(db, service, snapshot, { ...draft, seasonId: 'other-season' }, 'home-task-outside', context);
  await assert.rejects(service.dispatch('owner', { ...invalid.base, action: 'prepareBusinessAction', command: invalid.command }), { code: 'SCOPE_VIOLATION' });
  const { base, command } = await claimDraft(db, service, snapshot, draft, 'home-task-in-scope', context);
  assert.equal(db.dump('tasks').length, 0);
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command });
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command })).status, 'cloudApplied');
  assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command })).duplicate, true);
  const saved = await service.dispatch('owner', { action: 'readBusiness', collection: 'tasks', id: command.payload.id });
  assert.equal(saved.record.seasonId, 'season');
  assert.equal(db.dump('tasks').length, 1);
});
test('旧写入不能覆盖新归属和分笔结款，但完整兼容的备注更正仍可同步', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture();
  snapshot.costs = [{ ...cost(), amount: 100, cat: 'mach', sub: '飞防', dir: 'out', allocationLedger: [{ seasonId: 'deleted-season', originSeasonId: 'deleted-season', attributionState: 'deletedSeason', amountCents: 6000 }, { seasonId: 'season', originSeasonId: 'season', attributionState: 'active', amountCents: 4000 }], allocations: [{ seasonId: 'season', amount: 40 }], settlement: { state: 'partial', party: '作业方' }, debt: { party: '作业方', settled: false, paidAmount: 80 }, settlements: [{ id: 'paid', amountCents: 8000, occurredOn: '2026-11-01' }] }];
  await seed(db, 'owner', snapshot);
  const previous = (await service.dispatch('owner', { action: 'readBusiness', collection: 'costs', id: 'cost' })).record;
  const oldClient = { id: 'cost', amount: 40, dir: 'out', cat: 'mach', date: '2026-11-05', allocations: [{ seasonId: 'season', amount: 40 }], debt: { party: '作业方', paidAmount: 0, settled: false }, note: '只改备注' };
  await assert.rejects(service.dispatch('owner', { action: 'writeBusiness', collection: 'costs', id: 'cost', previous, next: oldClient }), error => error.code === 'SYNC_RACE');
  await assert.rejects(service.dispatch('owner', { action: 'writeBusiness', collection: 'costs', id: 'cost', previous, next: null }), error => error.code === 'SYNC_RACE');
  assert.deepEqual(db.dump('costs')[0], previous);
  const changed = { ...previous, note: '保留全部事实的备注更正' };
  delete changed._id;
  delete changed._openid;
  assert.equal((await service.dispatch('owner', { action: 'writeBusiness', collection: 'costs', id: 'cost', previous, next: changed })).ok, true);
  const saved = db.dump('costs')[0];
  assert.equal(saved.note, changed.note);
  assert.equal(domain.totalCents(saved), 10000);
  assert.equal(domain.paidCents(saved), 8000);
  assert.deepEqual(saved.allocationLedger, previous.allocationLedger);
  assert.deepEqual(saved.settlements, previous.settlements);
  const renamed = { ...changed, sub: '无人机飞防', subtypeName: '无人机飞防' };
  assert.equal((await service.dispatch('owner', { action: 'writeBusiness', collection: 'costs', id: 'cost', previous: saved, next: renamed })).ok, true);
  assert.equal(db.dump('costs')[0].subtypeName, '无人机飞防');
  const inconsistent = { ...renamed, sub: '不一致' };
  await assert.rejects(service.dispatch('owner', { action: 'writeBusiness', collection: 'costs', id: 'cost', previous: db.dump('costs')[0], next: inconsistent }), error => error.code === 'SYNC_RACE');
});
test('云端永久删地复核确认范围，新记录导致原事务无业务写入', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture();
  snapshot.weather = { plot: { '2026-11-01': { t: 5, p: null } } };
  await seed(db, 'owner', snapshot);
  await db.collection('weather').doc('plot@2026-11-01').set({ data: { _openid: 'owner', plotId: 'plot', date: '2026-11-01', t: 5, p: null } });
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  await records.begin('owner', { reqId: 'remove-plot', ctxKey: 'remove-plot', message: 'Review only this plot' });
  const response = await records.finish('owner', 'remove-plot', { ok: true, actions: [{ type: 'plot.remove', plotId: 'plot' }] }, 'fixture');
  const action = response.actions[0];
  const claim = await service.dispatch('owner', { action: 'claimAction', actionId: action.actionId, reqId: action.reqId, cardId: action.actionId });
  const base = { actionId: action.actionId, claimToken: claim.claimToken };
  const review = await service.dispatch('owner', { ...base, action: 'getBusinessReview', draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest });
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: review.command });
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  await db.collection('logs').doc('late-log').set({ data: { _openid: 'owner', id: 'late-log', seasonId: 'season', text: '确认后新记录' } });
  const previous = db.dump('logs');
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: review.command }), error => error.code === 'IMPACT_CHANGED');
  assert.deepEqual(db.dump('logs'), previous);
  assert.equal(db.dump('plots').length, 1);
  assert.equal(db.dump('weather').length, 1);
  assert.equal(db.dump('config').some(record => record.commandId === review.command.commandId), false);
});

test('删除会话正文不裁掉待上传确认命令，原命令仍可提交且不复活会话', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture(); await seed(db, 'owner', snapshot);
  const actionId = 'pending:0', claimToken = 'pending-token';
  const actionDoc = require('../../cloudfunctions/userRecords/auth').digest('owner\0' + actionId);
  const command = build(snapshot, 'cost.create', { ...cost(), id: 'ai_' + actionId + ':0' }, 'pending-command').command;
  command.actionId = actionId;
  await db.collection('advisorActions').doc(actionDoc).set({ data: { _openid: 'owner', actionId, actionType: 'cost.create', reqId: 'pending', threadKey: 'pending-thread', claimToken, status: 'localSavedAwaitingSync', confirmedCommand: command, executionGeneration: 1, draft: { privateText: '会话正文' }, expectedTargets: [{ entityType: 'cost', entityId: command.payload.id }] } });
  await db.collection('advisorRequests').doc('pending-request').set({ data: { _openid: 'owner', reqId: 'pending', threadKey: 'pending-thread', status: 'succeeded' } });
  await service.dispatch('owner', { action: 'deleteThread', threadKey: 'pending-thread' });
  const retained = db.dump('advisorActions')[0];
  assert.deepEqual(retained.confirmedCommand, command);
  assert.equal(retained.executionGeneration, 1);
  assert.equal(retained.draft, null);
  const applied = await service.dispatch('owner', { action: 'applyBusinessCommand', command });
  assert.equal(applied.status, 'cloudApplied');
  assert.equal(db.dump('costs').length, 1);
  assert.ok(db.dump('advisorThreads')[0].deletedAt);
});
test('原账与部分付款云端原子保存、同命令重复重放不重复落账', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture();
  await seed(db, 'owner', snapshot);
  const created = build(snapshot, 'cost.create', cost(), 'create');
  const first = await service.dispatch('owner', { action: 'applyBusinessCommand', command: created.command });
  const replay = await service.dispatch('owner', { action: 'applyBusinessCommand', command: created.command });
  assert.equal(first.status, 'cloudApplied');
  assert.equal(first.receipt.localStatus, 'notObserved');
  assert.equal(replay.duplicate, true);
  assert.equal(db.dump('costs').length, 1);
  const payment = build(created.result.snapshot, 'debt.settle', { costId: 'cost', payment: { id: 'payment', amountCents: 2000, occurredOn: '2026-11-05', timePrecision: 'date' } }, 'payment-command');
  await Promise.all([service.dispatch('owner', { action: 'applyBusinessCommand', command: payment.command }), service.dispatch('owner', { action: 'applyBusinessCommand', command: payment.command })]);
  assert.equal(domain.paidCents(db.dump('costs')[0]), 2000);
  assert.equal(db.dump('costs')[0].settlements.length, 1);
  assert.equal((await service.dispatch('owner', { action: 'getBusinessCommand', commandId: 'payment-command' })).receipt.syncStatus, 'synced');
});
test('原记录版本冲突与缺少目标版本拒绝整个命令，不能部分提交', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture();
  await seed(db, 'owner', snapshot);
  const command = build(snapshot, 'season.remove', { seasonId: 'season' }, 'remove').command;
  await db.collection('seasons').doc('season').update({ data: { variety: '云端已更正' } });
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command }), error => error.code === 'VERSION_CONFLICT');
  assert.equal(db.dump('seasons')[0].deletedAt, undefined);
  assert.equal(db.dump('config').some(row => row.commandId === 'remove'), false);
  const fresh = build(snapshot, 'cost.create', cost(), 'missing-version').command;
  fresh.expectedVersions = [];
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: fresh }), error => error.code === 'VERSION_CONFLICT');
  assert.equal(db.dump('costs').length, 0);
});
test('同编号改变内容、跨账号覆盖及外国附件不能写入', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture();
  await seed(db, 'owner', snapshot);
  const created = build(snapshot, 'cost.create', cost(), 'same-id');
  await service.dispatch('owner', { action: 'applyBusinessCommand', command: created.command });
  const changed = structuredClone(created.command);
  changed.payload.note = '改变内容'; changed.payloadHash = domain.fingerprint(changed.payload);
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: changed }), error => error.code === 'id_conflict');
  const foreign = build({ ...fixture(), plots: [] }, 'plot.create', { id: 'plot', name: '不应覆盖', areaDecimal: '2' }, 'foreign').command;
  await assert.rejects(service.dispatch('other', { action: 'applyBusinessCommand', command: foreign }), error => error.code === 'forbidden');
  assert.equal(db.dump('plots')[0].name, '验证地');
  const attached = build(snapshot, 'cost.create', { ...cost(), id: 'attached', attachments: [{ name: '照片', fileID: 'cloud://foreign/photo.jpg', size: 10 }] }, 'attached').command;
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: attached }), error => error.code === 'forbidden');
  assert.equal(db.dump('costs').length, 1);
});
test('新账号首个设置命令采用账号专属标签编号，旧库存编号确定且不重置数量', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const empty = { ...fixture(), tags: undefined, plots: [], seasons: [] };
  const command = build(empty, 'stock.item.create', { id: 'item', name: '验证肥', baseUnit: '袋', warnAt: 2 }, 'first-settings').command;
  await service.dispatch('owner', { action: 'applyBusinessCommand', command });
  assert.match(db.dump('tags')[0]._id, /^tags_[a-f0-9]{64}$/);
  assert.equal(db.dump('tags')[0].stock[0].name, '验证肥');
  const legacy = domain.normalizeTags({ stock: [{ name: '旧肥料', unit: '袋', onHand: 10 }] });
  assert.equal(legacy.stock[0].id, domain.normalizeTags({ stock: [{ name: '旧肥料', unit: '袋', onHand: 10 }] }).stock[0].id);
  assert.equal(legacy.stock[0].onHand, 10);
});
test('事务对象不暴露command时仍使用数据库的分页运算符', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const transact = db.runTransaction.bind(db);
  db.runTransaction = callback => transact(txn => callback({ collection: txn.collection }));
  for (let index = 0; index < 101; index++) await db.collection('plots').doc('p' + String(index).padStart(3, '0')).set({ data: { _openid: 'owner', id: 'p' + String(index).padStart(3, '0'), name: '地' + index, area: 1 } });
  const snapshot = { ...fixture(), plots: db.dump('plots').map(row => ({ id: row.id, name: row.name, area: row.area })) };
  const command = build(snapshot, 'plot.update', { id: 'p100', patch: { name: '末页更正' } }, 'last-page').command;
  await service.dispatch('owner', { action: 'applyBusinessCommand', command });
  assert.equal(db.dump('plots').find(row => row.id === 'p100').name, '末页更正');
});
test('AI确认不能换动作或记录，取消与开始执行的状态互斥', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture();
  await seed(db, 'owner', snapshot);
  const actionId = 'request:0', claimToken = 'claim-token';
  const actionDoc = require('../../cloudfunctions/userRecords/auth').digest('owner\0' + actionId);
  await db.collection('advisorActions').doc(actionDoc).set({ data: { _openid: 'owner', actionId, actionType: 'cost.create', claimToken, status: 'claimed', expectedTargets: [{ entityType: 'cost', entityId: 'ai_' + actionId + ':0' }] } });
  const base = { actionId, claimToken };
  const wrong = build(snapshot, 'plot.update', { id: 'plot', patch: { name: '错动作' } }, 'wrong').command;
  wrong.actionId = actionId;
  await assert.rejects(service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: wrong }), error => error.code === 'target_mismatch');
  const created = build(snapshot, 'cost.create', { ...cost(), id: 'ai_' + actionId + ':0' }, 'ai-create');
  created.command.actionId = actionId;
  normalizeConfirmed(created.command, snapshot, actionId);
  const scopeDigest = domain.fingerprint({ filter: {}, q: '', version: 1 });
  created.command.draftVersion = 1;
  created.command.scopeDigest = scopeDigest;
  await db.collection('advisorActions').doc(actionDoc).update({ data: { canonicalDraft: { id: actionId, actionId, type: 'cost.create', payload: created.command.payload }, draftVersion: 1, draftHash: domain.actionBinding([{ commandType: 'cost.create', payload: created.command.payload }]), scopeDigest } });
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: created.command });
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  const checkpoint = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: created.command });
  assert.equal(checkpoint.status, 'localSaving');
  const changedId = structuredClone(created.command); changedId.commandId = 'changed-id';
  await assert.rejects(service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: changedId }), error => error.code === 'PAYLOAD_CHANGED');
  await assert.rejects(service.dispatch('owner', { ...base, action: 'cancelBusinessAction' }), error => error.code === 'CANCEL_NOT_ALLOWED');
  await service.dispatch('owner', { ...base, action: 'markBusinessLocalSaved', executionGeneration: prepared.generation });
  await service.dispatch('owner', { action: 'applyBusinessCommand', command: created.command });
  assert.equal(db.dump('advisorActions')[0].status, 'cloudApplied');
  assert.equal(db.dump('costs').length, 1);
});

test('configuration AI confirmation repairs legacy missing target binding without changing its draft', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture(); await seed(db, 'owner', snapshot);
  const actionId = 'configuration:0', claimToken = 'claim-token', scopeDigest = domain.fingerprint({ filter: {}, q: '', version: 1 });
  const payload = { kind: 'preference', operation: 'update', values: { logStock: true } };
  const created = build(snapshot, 'configuration.apply', payload, 'configuration-command');
  Object.assign(created.command, { actionId, draftVersion: 1, scopeDigest });
  const canonicalDraft = { id: actionId, actionId, type: 'configuration.apply', canonicalCommand: true, payload };
  await db.collection('advisorActions').doc(require('../../cloudfunctions/userRecords/auth').digest('owner\0' + actionId)).set({ data: { _openid: 'owner', actionId, actionType: 'configuration.apply', claimToken, status: 'claimed', expectedTargets: [], canonicalDraft, draftVersion: 1, draftHash: domain.actionBinding([{ commandType: 'configuration.apply', payload }]), scopeDigest } });
  const prepared = await service.dispatch('owner', { action: 'prepareBusinessAction', actionId, claimToken, command: created.command });
  assert.equal(prepared.status, 'cloudClaimed');
});

test('取消先赢时晚到开始保存和接管均拒绝，没有原账或云成功回执', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db);
  const snapshot = fixture(); await seed(db, 'owner', snapshot);
  const actionId = 'cancel:0', claimToken = 'cancel-token';
  const id = require('../../cloudfunctions/userRecords/auth').digest('owner\0' + actionId);
  await db.collection('advisorActions').doc(id).set({ data: { _openid: 'owner', actionId, actionType: 'cost.create', claimToken, status: 'claimed', expectedTargets: [{ entityType: 'cost', entityId: 'ai_' + actionId + ':0' }] } });
  const created = build(snapshot, 'cost.create', { ...cost(), id: 'ai_' + actionId + ':0' }, 'cancel-command').command;
  created.actionId = actionId;
  normalizeConfirmed(created, snapshot, actionId);
  const scopeDigest = domain.fingerprint({ filter: {}, q: '', version: 1 });
  created.draftVersion = 1;
  created.scopeDigest = scopeDigest;
  await db.collection('advisorActions').doc(id).update({ data: { canonicalDraft: { id: actionId, actionId, type: 'cost.create', payload: created.payload }, draftVersion: 1, draftHash: domain.actionBinding([{ commandType: 'cost.create', payload: created.payload }]), scopeDigest } });
  const base = { actionId, claimToken };
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: created });
  await service.dispatch('owner', { ...base, action: 'cancelBusinessAction' });
  await assert.rejects(service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation }), error => error.code === 'ACTION_CANCELLED');
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: created }), error => error.code === 'ACTION_CANCELLED');
  assert.equal(db.dump('costs').length, 0);
  assert.equal(db.dump('config').filter(record => record.commandId).length, 0);
});

test('首次确认绑定服务端草稿，错误版本范围和同账号换季金额全部拒绝', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.plots.push({ id: 'otherPlot', name: '另地', area: 10 });
  snapshot.seasons.push({ id: 'otherSeason', plotId: 'otherPlot', crop: 'wheat', sowDate: '2026-01-01', status: 'growing' });
  await seed(db, 'owner', snapshot);
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  await records.begin('owner', { reqId: 'bound', ctxKey: 'bound', message: '本季100元', context: { currentSeasonId: 'season' } });
  const response = await records.finish('owner', 'bound', { ok: true, reply: '请核对', actions: [{ type: 'cost.create', cost: { seasonIds: ['season'], date: '2026-11-05', dir: 'out', cat: 'mach', sub: '飞防', money: { mode: 'fixed', amount: 100 }, settlement: { state: 'unknown' } } }] }, 'fixture-model');
  const action = response.actions[0];
  const claim = await service.dispatch('owner', { action: 'claimAction', actionId: action.actionId, reqId: action.reqId, cardId: action.actionId, threadKey: 'bound' });
  const operation = domain.actionOperations(claim.action.canonicalDraft, snapshot, '2026-11-05')[0];
  const command = build(snapshot, operation.commandType, operation.payload, 'bound-command').command;
  Object.assign(command, { actionId: action.actionId, draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest });
  const prepare = actual => service.dispatch('owner', { action: 'prepareBusinessAction', actionId: action.actionId, claimToken: claim.claimToken, command: actual });
  await assert.rejects(prepare({ ...command, draftVersion: 999 }), error => error.code === 'DRAFT_VERSION_CONFLICT');
  await assert.rejects(prepare({ ...command, scopeDigest: 'wrong' }), error => error.code === 'DRAFT_VERSION_CONFLICT');
  const wrong = structuredClone(command);
  wrong.payload.totalCents = 99900; wrong.payload.allocationLedger = [{ seasonId: 'otherSeason', originSeasonId: 'otherSeason', amountCents: 99900, attributionState: 'active' }]; wrong.payloadHash = domain.fingerprint(wrong.payload);
  await assert.rejects(prepare(wrong), error => error.code === 'SCOPE_VIOLATION');
  const amount = structuredClone(command); amount.payload.totalCents = 99900; amount.payload.allocationLedger[0].amountCents = 99900; amount.payloadHash = domain.fingerprint(amount.payload);
  await assert.rejects(prepare(amount), error => error.code === 'PAYLOAD_CHANGED');
  assert.equal(db.dump('costs').length, 0);
  await prepare(command);
});

test('H03规范修改先升草稿版本不写业务，旧卡不能确认新版且范围不扩大', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture(); await seed(db, 'owner', snapshot);
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  await records.begin('owner', { reqId: 'edit', ctxKey: 'edit', message: '100元', context: { currentSeasonId: 'season' } });
  const response = await records.finish('owner', 'edit', { ok: true, reply: '草稿', actions: [{ type: 'cost.create', cost: { seasonIds: ['season'], date: '2026-11-05', dir: 'out', cat: 'mach', sub: '飞防', money: { mode: 'fixed', amount: 100 }, settlement: { state: 'unknown' } } }] }, 'fixture');
  const action = response.actions[0];
  const card = domain.actionCard(action, snapshot, '2026-11-05');
  card.payload.totalCents = 20000; card.payload.allocationLedger[0].amountCents = 20000; card.payload.note = '用户更正说明';
  const revision = await service.dispatch('owner', { action: 'reviseBusinessDraft', actionId: action.actionId, reqId: action.reqId, expectedDraftVersion: 1, card });
  assert.equal(revision.draftVersion, 2);
  assert.equal(revision.draftMetadata.fieldSources['0.date'], 'model_suggestion');
  assert.equal(revision.draftMetadata.fieldSources['0.totalCents'], 'deterministic_calculation');
  assert.equal(revision.draftMetadata.fieldSources['0.allocationLedger.0.seasonId'], 'selected_context');
  assert.equal(revision.draftMetadata.fieldSources['0.note'], 'user_input');
  assert.equal(revision.draftMetadata.fieldSources['0.settlement.state'], 'model_suggestion');
  assert.equal(db.dump('costs').length, 0);
  await assert.rejects(service.dispatch('owner', { action: 'reviseBusinessDraft', actionId: action.actionId, reqId: action.reqId, expectedDraftVersion: 1, card }), error => error.code === 'DRAFT_VERSION_CONFLICT');
  const claim = await service.dispatch('owner', { action: 'claimAction', actionId: action.actionId, reqId: action.reqId, cardId: action.actionId });
  const operation = domain.actionOperations(card, snapshot, '2026-11-05')[0];
  const command = build(snapshot, operation.commandType, operation.payload, 'edited').command;
  Object.assign(command, { actionId: action.actionId, draftVersion: revision.draftVersion, scopeDigest: revision.scopeDigest });
  const base = { actionId: action.actionId, claimToken: claim.claimToken };
  await assert.rejects(service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: { ...command, draftVersion: 1 } }), error => error.code === 'DRAFT_VERSION_CONFLICT');
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command });
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  await service.dispatch('owner', { action: 'applyBusinessCommand', command });
  assert.equal(db.dump('costs')[0].totalCents, 20000);
});

test('指定季范围推导地块，原模型提出的另地天气恢复也不能执行', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.plots.push({ id: 'otherPlot', name: '另地', area: 1 });
  snapshot.seasons.push({ id: 'otherSeason', plotId: 'otherPlot', crop: 'corn', sowDate: '2026-01-01', status: 'growing' });
  snapshot.weather.otherPlot = { '2026-11-01': { t: 10, p: 0, api: { t: 3, p: 0 }, manual: { t: 10 }, src: 'manual' } };
  await seed(db, 'owner', snapshot);
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  await records.begin('owner', { reqId: 'wrong-weather', ctxKey: 'weather', message: '恢复本季天气', context: { currentSeasonId: 'season' } });
  const response = await records.finish('owner', 'wrong-weather', { ok: true, reply: '错误地块草稿', actions: [{ type: 'weather.reset', payload: { plotId: 'otherPlot', date: '2026-11-01', resetFields: ['t'] } }] }, 'fixture');
  const action = response.actions[0];
  const claim = await service.dispatch('owner', { action: 'claimAction', actionId: action.actionId, reqId: action.reqId, cardId: action.actionId });
  const operation = domain.actionOperations(claim.action.canonicalDraft, snapshot, '2026-11-05')[0];
  const command = build(snapshot, operation.commandType, operation.payload, 'wrong-weather-command').command;
  Object.assign(command, { actionId: action.actionId, draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest });
  await assert.rejects(service.dispatch('owner', { action: 'prepareBusinessAction', actionId: action.actionId, claimToken: claim.claimToken, command }), error => error.code === 'SCOPE_VIOLATION');
  assert.equal(db.dump('config').filter(record => record.commandId).length, 0);
});

test('canonical custom IDs bind cost tail, log, memory and new season rather than their parent records', async () => {
  const cases = [
    { type: 'cost.create', collection: 'costs', entityType: 'cost', payload: { ...cost(), id: 'custom-tail', calc: { mode: 'fixed' }, splitMode: 'even', allocationLedger: ['season', 'second', 'third'].map((seasonId, index) => ({ seasonId, originSeasonId: seasonId, attributionState: 'active', amountCents: index === 2 ? 3334 : 3333 })) } },
    { type: 'log.create', collection: 'logs', entityType: 'log', payload: { id: 'custom-log', seasonId: 'season', date: '2026-11-05', ops: ['巡田'], stockChoice: 'recordOnly', text: 'Keep the explicit log ID' } },
    { type: 'memory.create', collection: 'memory', entityType: 'memory', payload: { id: 'custom-memory', userText: 'Keep the original assertion', scope: { plotId: 'plot', seasonId: 'season' }, sourceMessageId: 'original-memory' } },
    { type: 'season.start', collection: 'seasons', entityType: 'season', payload: { id: 'custom-season', plotId: 'empty-plot', crop: 'wheat', sowDate: '2026-11-01' } }
  ];
  for (const scenario of cases) {
    const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
    for (const seasonId of ['second', 'third']) snapshot.seasons.push({ ...snapshot.seasons[0], id: seasonId });
    snapshot.plots.push({ id: 'empty-plot', name: 'New season parent', area: 5 });
    await seed(db, 'owner', snapshot);
    const { claim, command, base } = await claimDraft(db, service, snapshot, { type: scenario.type, payload: scenario.payload }, scenario.collection);
    assert.equal(claim.action.canonicalDraft.canonicalCommand, true);
    assert.deepEqual(claim.action.expectedTargets, [{ entityType: scenario.entityType, entityId: scenario.payload.id }]);
    const actionDoc = require('../../cloudfunctions/userRecords/auth').digest('owner\0' + base.actionId);
    await db.collection('advisorActions').doc(actionDoc).update({ data: { expectedTargets: [{ entityType: scenario.entityType, entityId: 'plot' }] } });
    const original = db.dump('advisorActions')[0];
    const prepare = actual => service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: actual });
    const tampered = structuredClone(command);
    tampered.payload.id = 'retargeted'; tampered.payloadHash = domain.fingerprint(tampered.payload);
    await assert.rejects(prepare(tampered), error => error.code === 'target_mismatch');
    await assert.rejects(prepare({ ...command, draftVersion: 999 }), error => error.code === 'DRAFT_VERSION_CONFLICT');
    await assert.rejects(prepare({ ...command, scopeDigest: 'wrong' }), error => error.code === 'DRAFT_VERSION_CONFLICT');
    await assert.rejects(service.dispatch('owner', { ...base, claimToken: 'wrong', action: 'prepareBusinessAction', command }), error => error.code === 'forbidden');
    const contentChanged = structuredClone(command);
    contentChanged.payload[scenario.type === 'memory.create' ? 'userText' : scenario.type === 'season.start' ? 'variety' : scenario.type === 'log.create' ? 'text' : 'note'] = 'Unconfirmed content';
    contentChanged.payloadHash = domain.fingerprint(contentChanged.payload);
    await assert.rejects(prepare(contentChanged), error => error.code === 'PAYLOAD_CHANGED');
    const stale = structuredClone(command);
    stale.expectedVersions.find(ref => ref.id === scenario.payload.id).version = '0123456789abcdef';
    await assert.rejects(prepare(stale), error => error.code === 'VERSION_CONFLICT');
    assert.deepEqual(db.dump('advisorActions')[0], original);
    const prepared = await prepare(command);
    const recovered = db.dump('advisorActions')[0];
    assert.deepEqual(recovered.expectedTargets, claim.action.expectedTargets);
    for (const field of ['canonicalDraft', 'draftHash', 'draftVersion', 'scopeDigest', 'claimToken']) assert.deepEqual(recovered[field], original[field]);
    await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
    await service.dispatch('owner', { action: 'applyBusinessCommand', command });
    const saved = db.dump(scenario.collection).find(row => row.id === scenario.payload.id);
    assert.ok(saved);
    if (scenario.type === 'cost.create') assert.deepEqual(saved.allocationLedger.map(row => row.amountCents), [3333, 3333, 3334]);
    if (scenario.type === 'memory.create') assert.equal(saved.plotId, 'plot');
  }
});

test('canonical log rejects invalid IDs and altered parent while legacy log retains generated identity', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.seasons.push({ ...snapshot.seasons[0], id: 'other-season' });
  await seed(db, 'owner', snapshot);
  const canonical = await claimDraft(db, service, snapshot, { type: 'log.create', payload: { id: 'explicit-log', seasonId: 'season', date: '2026-11-05', ops: ['巡田'], stockChoice: 'recordOnly' } }, 'canonical-log', { currentSeasonId: 'season' });
  const altered = structuredClone(canonical.command);
  altered.payload.seasonId = 'other-season'; altered.payloadHash = domain.fingerprint(altered.payload);
  await assert.rejects(service.dispatch('owner', { ...canonical.base, action: 'prepareBusinessAction', command: altered }), error => error.code === 'SCOPE_VIOLATION');
  const invalid = { ...canonical.command, payload: { ...canonical.command.payload, id: 'invalid id' } };
  invalid.payloadHash = domain.fingerprint(invalid.payload);
  await assert.rejects(service.dispatch('owner', { ...canonical.base, action: 'prepareBusinessAction', command: invalid }), error => error.code === 'target_mismatch' || error.code === 'VALIDATION');
  const legacy = await claimDraft(db, service, snapshot, { type: 'log.create', log: { seasonIds: ['season'], date: '2026-11-05', ops: ['巡田'], stockChoice: 'recordOnly' } }, 'legacy-log');
  assert.equal(legacy.claim.action.canonicalDraft.canonicalCommand, false);
  assert.equal(legacy.claim.action.expectedTargets, null);
  assert.equal(legacy.command.payload.id, 'ai_' + legacy.base.actionId + ':0');
  await assert.rejects(service.dispatch('owner', { ...legacy.base, action: 'prepareBusinessAction', command: { ...legacy.command, payload: { ...legacy.command.payload, id: 'legacy-retargeted' }, payloadHash: domain.fingerprint({ ...legacy.command.payload, id: 'legacy-retargeted' }) } }), error => error.code === 'target_mismatch');
  assert.equal((await service.dispatch('owner', { ...legacy.base, action: 'prepareBusinessAction', command: legacy.command })).status, 'cloudClaimed');
  assert.equal(db.dump('logs').length, 0);
});

test('旧weather.set草稿按plot目标确认并保存天气', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  await seed(db, 'owner', snapshot);
  const legacy = await claimDraft(db, service, snapshot, { type: 'weather.set', plotId: 'plot', date: '2026-11-05', t: -5, p: null, wind: 2 }, 'legacy-weather');
  assert.equal(legacy.claim.action.canonicalDraft.canonicalCommand, false);
  assert.deepEqual(legacy.claim.action.expectedTargets, [{ entityType: 'plot', entityId: 'plot' }, { entityType: 'tags', entityId: 'tags' }]);
  const prepared = await service.dispatch('owner', { ...legacy.base, action: 'prepareBusinessAction', command: legacy.command });
  await service.dispatch('owner', { ...legacy.base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  await service.dispatch('owner', { ...legacy.base, action: 'applyBusinessCommand', command: legacy.command });
  const day = db.dump('weather').find(row => row.plotId === 'plot' && row.date === '2026-11-05');
  assert.equal(day.t, -5);
  assert.equal(day.p, null);
  assert.equal(day.wind, 2);
});

test('canonical create revision cannot retarget the original draft identity', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture(); await seed(db, 'owner', snapshot);
  const { claim, base } = await claimDraft(db, service, snapshot, { type: 'cost.create', payload: { ...cost(), id: 'custom-revision', calc: { mode: 'fixed' } } }, 'canonical-revision');
  const card = structuredClone(claim.action.canonicalDraft);
  card.payload.id = 'retargeted';
  await assert.rejects(service.dispatch('owner', { ...base, action: 'reviseBusinessDraft', expectedDraftVersion: 1, card }), error => error.code === 'target_mismatch');
  card.payload.id = 'custom-revision'; card.payload.note = 'An allowed edit';
  const revised = await service.dispatch('owner', { ...base, action: 'reviseBusinessDraft', expectedDraftVersion: 1, card });
  assert.equal(revised.draftVersion, 2);
  assert.deepEqual(db.dump('advisorActions')[0].expectedTargets, [{ entityType: 'cost', entityId: 'custom-revision' }]);
  assert.equal(db.dump('costs').length, 0);
});

test('canonical batch and recycling claims bind actual targets without executing dedicated actions', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.seasons.push({ ...snapshot.seasons[0], id: 'second' });
  await seed(db, 'owner', snapshot);
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  const drafts = [
    { type: 'recycle.empty', payload: { targets: [{ collection: 'costs', id: 'deleted-cost' }, { collection: 'logs', id: 'deleted-log' }] } },
    { type: 'harvest.upsert', payload: { mode: 'batch', rows: ['season', 'second'].map(seasonId => ({ seasonId, date: '2026-11-05', yieldJinDecimal: '100' })) } }
  ];
  for (const draft of drafts) {
    await records.begin('owner', { reqId: draft.type, ctxKey: draft.type, message: 'Review the target group' });
    const response = await records.finish('owner', draft.type, { ok: true, actions: [draft] }, 'fixture');
    const action = response.actions[0];
    const claim = await service.dispatch('owner', { action: 'claimAction', actionId: action.actionId, reqId: draft.type, cardId: action.actionId });
    assert.deepEqual(claim.action.expectedTargets, draft.type === 'recycle.empty' ? [{ entityType: 'cost', entityId: 'deleted-cost' }, { entityType: 'log', entityId: 'deleted-log' }] : [{ entityType: 'season', entityId: 'season' }, { entityType: 'season', entityId: 'second' }]);
  }
  assert.equal(db.dump('costs').length, 0);
  assert.equal(db.dump('seasons').every(row => row.status === 'growing'), true);
});

test('command transactions retry native commit conflicts and duplicate replays never create another record', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture(); await seed(db, 'owner', snapshot);
  const { claim, command, base } = await claimDraft(db, service, snapshot, { type: 'cost.create', payload: { ...cost(), id: 'retry-cost', calc: { mode: 'fixed' } } }, 'retry');
  const transact = db.runTransaction.bind(db);
  let failures = 0, attempts = 0;
  db.runTransaction = callback => transact(async txn => {
    attempts++;
    const result = await callback(txn);
    if (failures-- > 0) throw Object.assign(new Error('Native commit conflict'), { errCode: -501001 });
    return result;
  });
  failures = 5; attempts = 0;
  const card = { ...claim.action.canonicalDraft, payload: { ...command.payload, note: 'Retry revision' } };
  const revision = await service.dispatch('owner', { ...base, action: 'reviseBusinessDraft', expectedDraftVersion: 1, card });
  assert.equal(attempts, 6);
  Object.assign(command, build(snapshot, 'cost.create', card.payload, command.commandId).command, { draftVersion: revision.draftVersion, scopeDigest: revision.scopeDigest });
  failures = 5; attempts = 0;
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command });
  assert.equal(attempts, 6);
  failures = 0;
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  failures = 5; attempts = 0;
  await service.dispatch('owner', { action: 'applyBusinessCommand', command });
  assert.equal(attempts, 6);
  failures = 2;
  const replays = await Promise.all([service.dispatch('owner', { action: 'applyBusinessCommand', command }), service.dispatch('owner', { action: 'applyBusinessCommand', command })]);
  assert.ok(replays.every(result => result.duplicate && result.status === 'cloudApplied'));
  assert.equal(db.dump('costs').length, 1);
});

test('service writes retry native conflicts but semantic errors and exhausted retries stay terminal', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture(); await seed(db, 'owner', snapshot);
  await service.dispatch('owner', { action: 'getThreads' });
  const transact = db.runTransaction.bind(db);
  let failures = 5, attempts = 0;
  db.runTransaction = callback => transact(async txn => {
    attempts++;
    const result = await callback(txn);
    if (failures-- > 0) throw Object.assign(new Error('Conflict after callback'), { code: '-501001' });
    return result;
  });
  const message = { id: 'retry-message', role: 'user', text: 'Preserve one message', at: Date.now() };
  await service.dispatch('owner', { action: 'putMessages', threadKey: 'retry-service', messages: [message] });
  assert.equal(attempts, 6);
  assert.equal(db.dump('advisorMessages').length, 1);
  failures = 5; attempts = 0;
  await service.dispatch('owner', { action: 'deleteUserEvents' });
  assert.equal(attempts, 6);
  const command = build(snapshot, 'cost.create', cost(), 'never-applied').command;
  for (const code of ['noauth', 'VALIDATION']) {
    attempts = 0;
    db.runTransaction = async () => { attempts++; throw Object.assign(new Error('Not transient despite -501001 text'), { code }); };
    await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command }), error => error.code === code);
    assert.equal(attempts, 1);
  }
  attempts = 0;
  db.runTransaction = async () => { attempts++; throw Object.assign(new Error('Commit conflict'), { errCode: -501001 }); };
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command }), error => error.errCode === -501001);
  assert.equal(attempts, 6);
  assert.equal(db.dump('costs').length, 0);
});

test('server review permits scoped deleted season, binds all impact and refuses tampered receipts', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.seasons[0].deletedAt = Date.now();
  snapshot.logs.push({ id: 'season-log', seasonId: 'season', deletedWithSeason: 'season', deletedAt: Date.now(), text: 'Deleted with the season' });
  await seed(db, 'owner', snapshot);
  const { claim, command, base } = await claimDraft(db, service, snapshot, { type: 'season.purge', payload: { seasonId: 'season' } }, 'scoped-purge', { currentSeasonId: 'season' });
  await assert.rejects(service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command }), error => error.code === 'REVIEW_REQUIRED');
  const args = { ...base, action: 'getBusinessReview', draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest };
  assert.equal((await service.dispatch('owner', { ...args, commandId: 'arbitrary' })).reason, 'REVIEW_REQUEST_FIELDS_INVALID');
  const review = await service.dispatch('owner', args);
  assert.deepEqual(review.changes.map(change => change.id).sort(), ['season', 'season-log']);
  assert.match(review.impactReviewId, /^[a-f0-9]{48}$/);
  assert.match(review.impactHash, /^[a-f0-9]{64}$/);
  assert.deepEqual((await service.dispatch('owner', args)).command, review.command);
  const forged = { ...review.command, impactReviewId: 'not-issued' };
  await assert.rejects(service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: forged }), error => error.code === 'REVIEW_REQUIRED');
  const added = structuredClone(review.command);
  added.operations = [{ commandType: added.commandType, payload: added.payload }, { commandType: 'log.remove', payload: { logId: 'season-log' } }];
  added.payloadHash = domain.fingerprint(added.operations);
  await assert.rejects(service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: added }), error => error.code === 'target_mismatch');
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: review.command });
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  await db.collection('logs').doc('late-deleted-log').set({ data: { _openid: 'owner', id: 'late-deleted-log', seasonId: 'season', deletedWithSeason: 'season', deletedAt: Date.now() } });
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: review.command }), error => error.code === 'REVIEW_CHANGED');
  assert.equal(db.dump('seasons').length, 1);
  assert.equal(db.dump('logs').length, 2);
});

test('server review rejects outside deleted season, expired receipt and foreign action ownership', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.seasons[0].deletedAt = Date.now();
  snapshot.plots.push({ id: 'outside-plot', name: 'Outside', area: 4 });
  snapshot.seasons.push({ ...snapshot.seasons[0], id: 'outside-season', plotId: 'outside-plot' });
  await seed(db, 'owner', snapshot);
  const outside = await claimDraft(db, service, snapshot, { type: 'season.purge', payload: { seasonId: 'outside-season' } }, 'outside-season-purge', { currentSeasonId: 'season' });
  await assert.rejects(service.dispatch('owner', { ...outside.base, action: 'getBusinessReview', draftVersion: outside.claim.action.draftVersion, scopeDigest: outside.claim.action.scopeDigest }), error => error.code === 'SCOPE_VIOLATION');
  const inside = await claimDraft(db, service, snapshot, { type: 'season.purge', payload: { seasonId: 'season' } }, 'inside-season-purge', { currentSeasonId: 'season' });
  const args = { ...inside.base, action: 'getBusinessReview', draftVersion: inside.claim.action.draftVersion, scopeDigest: inside.claim.action.scopeDigest };
  const review = await service.dispatch('owner', args);
  await assert.rejects(service.dispatch('other', args), error => error.code === 'forbidden');
  const actionDoc = require('../../cloudfunctions/userRecords/auth').digest('owner\0' + inside.base.actionId);
  await db.collection('advisorActions').doc(actionDoc).update({ data: { 'review.expiresAt': Date.now() - 1 } });
  await assert.rejects(service.dispatch('owner', { ...inside.base, action: 'prepareBusinessAction', command: review.command }), error => error.code === 'REVIEW_REQUIRED');
  const withoutReview = { ...review.command }; delete withoutReview.impactReviewId;
  await assert.rejects(service.dispatch('owner', { ...inside.base, action: 'prepareBusinessAction', command: withoutReview }), error => error.code === 'REVIEW_REQUIRED');
  assert.equal(db.dump('seasons').length, 2);
});

test('server review ignores injected userInfo without trusting identity or allowing other extra fields', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.costs.push({ ...cost(), id: 'platform-review-cost', deletedAt: Date.now() });
  await seed(db, 'owner', snapshot);
  const { claim, base } = await claimDraft(db, service, snapshot, { type: 'recycle.purge', payload: { collection: 'costs', id: 'platform-review-cost' } }, 'platform-review', { currentSeasonId: 'season' });
  const args = { ...base, action: 'getBusinessReview', draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest, userInfo: { openId: 'untrusted-other-owner', appId: 'untrusted-app' }, tcbContext: { openid: 'untrusted-other-owner', envId: 'untrusted-env' } };
  const review = await service.dispatch('owner', args);
  assert.equal(review.ok, true);
  assert.deepEqual(review.changes.map(change => change.id), ['platform-review-cost']);
  const saved = db.dump('advisorActions')[0];
  assert.equal(saved._openid, 'owner');
  assert.equal(saved.review.command.userInfo, undefined);
  assert.equal(saved.review.command.tcbContext, undefined);
  await assert.rejects(service.dispatch('owner', { ...args, sessionToken: undefined }), error => error.code === 'noauth');
  await assert.rejects(service.dispatch('owner', { ...args, expectedOpenid: 'untrusted-other-owner' }), error => error.code === 'account_changed');
  await assert.rejects(service.dispatch('other', args), error => error.code === 'forbidden');
  for (const extra of [{ commandId: 'arbitrary' }, { payload: { id: 'other-target' } }, { config: { stage: 'review' } }, { accountEpoch: 1 }, { sessionGeneration: 1 }]) {
    const denied = await service.dispatch('owner', { ...args, ...extra });
    assert.equal(denied.reason, 'REVIEW_REQUEST_FIELDS_INVALID');
    assert.deepEqual(denied.unexpectedFields, Object.keys(extra));
  }
  assert.equal(db.dump('costs').length, 1);
});

test('recycle review scopes original deleted allocations and refuses extra or shared outside targets', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.seasons[0].deletedAt = Date.now();
  snapshot.plots.push({ id: 'other-plot', name: 'Outside plot', area: 3 });
  snapshot.seasons.push({ ...snapshot.seasons[0], id: 'other-season', plotId: 'other-plot' });
  snapshot.costs.push({ ...cost(), id: 'deleted-cost', deletedAt: Date.now(), allocationLedger: [{ seasonId: null, originSeasonId: 'season', attributionState: 'deletedSeason', amountCents: 10000 }] });
  snapshot.costs.push({ ...cost(), id: 'shared-cost', deletedAt: Date.now(), allocationLedger: [{ seasonId: null, originSeasonId: 'season', attributionState: 'deletedSeason', amountCents: 5000 }, { seasonId: null, originSeasonId: 'other-season', attributionState: 'deletedSeason', amountCents: 5000 }] });
  snapshot.logs.push({ id: 'outside-log', seasonId: 'other-season', deletedAt: Date.now() });
  await seed(db, 'owner', snapshot);
  const good = await claimDraft(db, service, snapshot, { type: 'recycle.purge', payload: { collection: 'costs', id: 'deleted-cost' } }, 'recycle-good', { currentSeasonId: 'season' });
  const review = await service.dispatch('owner', { ...good.base, action: 'getBusinessReview', draftVersion: good.claim.action.draftVersion, scopeDigest: good.claim.action.scopeDigest });
  const prepared = await service.dispatch('owner', { ...good.base, action: 'prepareBusinessAction', command: review.command });
  await service.dispatch('owner', { ...good.base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command: review.command })).status, 'cloudApplied');
  assert.equal(db.dump('costs').some(row => row.id === 'deleted-cost'), false);
  for (const draft of [
    { type: 'recycle.purge', payload: { collection: 'costs', id: 'shared-cost' } },
    { type: 'recycle.empty', payload: { targets: [{ collection: 'costs', id: 'shared-cost' }, { collection: 'logs', id: 'outside-log' }] } },
    { type: 'recycle.purge', payload: { collection: 'logs', id: 'outside-log' } }
  ]) {
    const request = await claimDraft(db, service, snapshot, draft, draft.type + '-' + (draft.payload.id || 'empty'), { currentSeasonId: 'season' });
    await assert.rejects(service.dispatch('owner', { ...request.base, action: 'getBusinessReview', draftVersion: request.claim.action.draftVersion, scopeDigest: request.claim.action.scopeDigest }), error => error.code === 'SCOPE_VIOLATION');
  }
  assert.equal(db.dump('costs').some(row => row.id === 'shared-cost'), true);
  assert.equal(db.dump('logs').length, 1);
});

test('recycle empty review binds exact list, versions and survives no unreviewed command changes', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.costs.push({ ...cost(), id: 'deleted-one', deletedAt: Date.now() }, { ...cost(), id: 'deleted-two', deletedAt: Date.now() });
  await seed(db, 'owner', snapshot);
  const { claim, base } = await claimDraft(db, service, snapshot, { type: 'recycle.empty', payload: { targets: [{ collection: 'costs', id: 'deleted-one' }] } }, 'empty-one', { currentSeasonId: 'season' });
  const args = { ...base, action: 'getBusinessReview', draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest };
  const review = await service.dispatch('owner', args);
  const changed = structuredClone(review.command);
  changed.payload.targets.push({ collection: 'costs', id: 'deleted-two' }); changed.payloadHash = domain.fingerprint(changed.payload);
  await assert.rejects(service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: changed }), error => error.code === 'PAYLOAD_CHANGED');
  await db.collection('costs').doc('deleted-one').update({ data: { note: 'Changed after review' } });
  await assert.rejects(service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: review.command }), error => error.code === 'VERSION_CONFLICT');
  const refreshed = await service.dispatch('owner', args);
  assert.notEqual(refreshed.impactReviewId, review.impactReviewId);
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: refreshed.command });
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  const applied = await service.dispatch('owner', { action: 'applyBusinessCommand', command: refreshed.command });
  assert.equal(applied.status, 'cloudApplied');
  assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command: refreshed.command })).duplicate, true);
  assert.deepEqual(db.dump('costs').map(row => row.id), ['deleted-two']);
});

test('release review derives original season and pins semantic timestamps across different execution times', async context => {
  let now = Date.now();
  context.mock.method(Date, 'now', () => now);
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.tags.recurring.push({ id: 'rent', name: 'Rent', frequency: 'month', day: 1, amount: 100, enabled: false, occurrences: [{ key: 'rent:M:2026-11', costId: 'original-period', commandId: 'original-period-command', date: '2026-11-01', amountCents: 10000 }] });
  await seed(db, 'owner', snapshot);
  const auth = require('../../cloudfunctions/userRecords/auth');
  const originalPayload = { ...cost(), id: 'original-period', calc: { mode: 'fixed' } };
  const sourceCommand = build(snapshot, 'cost.create', originalPayload, 'original-period-command').command;
  sourceCommand.actionId = 'original-period-action';
  await db.collection('advisorActions').doc(auth.digest('owner\0original-period-action')).set({ data: { _openid: 'owner', status: 'cloudApplied', confirmedCommand: sourceCommand } });
  await db.collection('config').doc('mutation_' + auth.digest('owner\0original-period-command')).set({ data: { _openid: 'owner', commandId: sourceCommand.commandId, payloadHash: sourceCommand.payloadHash, receipt: { actionId: sourceCommand.actionId } } });
  const payload = { ruleId: 'rent', occurrenceKey: 'rent:M:2026-11', deletedCostRef: { costId: 'original-period', commandId: sourceCommand.commandId }, reason: 'Reviewed original period', explicitReRecord: true };
  const { claim, base } = await claimDraft(db, service, snapshot, { type: 'recurring.releaseOccurrence', payload }, 'release-in-scope', { currentSeasonId: 'season' });
  const review = await service.dispatch('owner', { ...base, action: 'getBusinessReview', draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest });
  const reviewedAt = review.command.occurredAtMs;
  const earlier = domain.execute(snapshot, review.command, { today: '2026-11-05', now: reviewedAt + 1000 });
  const later = domain.execute(snapshot, review.command, { today: '2026-11-05', now: reviewedAt + 60000 });
  assert.deepEqual(domain.stable(later.changes), domain.stable(earlier.changes));
  assert.equal(later.snapshot.tags.recurring[0].occurrences[0].releasedAt, reviewedAt);
  now += 10000;
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: review.command });
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  now += 50000;
  assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command: review.command })).status, 'cloudApplied');
  assert.equal(db.dump('tags')[0].recurring[0].occurrences[0].releasedAt, reviewedAt);
  assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command: review.command })).duplicate, true);
  const fresh = createDatabase(), freshService = createAuthenticatedService(fresh); await seed(fresh, 'owner', snapshot);
  const missing = await claimDraft(fresh, freshService, snapshot, { type: 'recurring.releaseOccurrence', payload }, 'release-missing', { currentSeasonId: 'season' });
  await assert.rejects(freshService.dispatch('owner', { ...missing.base, action: 'getBusinessReview', draftVersion: missing.claim.action.draftVersion, scopeDigest: missing.claim.action.scopeDigest }), error => error.code === 'SCOPE_SOURCE_MISSING');
  snapshot.plots.push({ id: 'other-plot', name: 'Other', area: 4 });
  snapshot.seasons.push({ ...snapshot.seasons[0], id: 'other-season', plotId: 'other-plot' });
  await fresh.collection('plots').doc('other-plot').set({ data: { ...snapshot.plots[1], _openid: 'owner' } });
  await fresh.collection('seasons').doc('other-season').set({ data: { ...snapshot.seasons[1], _openid: 'owner' } });
  const outsideCommand = { ...sourceCommand, payload: { ...originalPayload, allocationLedger: [{ seasonId: 'other-season', originSeasonId: 'other-season', amountCents: 10000, attributionState: 'active' }] } };
  outsideCommand.payloadHash = domain.fingerprint(outsideCommand.payload);
  await fresh.collection('advisorActions').doc(auth.digest('owner\0original-period-action')).set({ data: { _openid: 'owner', status: 'cloudApplied', confirmedCommand: outsideCommand } });
  await fresh.collection('config').doc('mutation_' + auth.digest('owner\0original-period-command')).set({ data: { _openid: 'owner', commandId: outsideCommand.commandId, payloadHash: outsideCommand.payloadHash, receipt: { actionId: outsideCommand.actionId } } });
  await assert.rejects(freshService.dispatch('owner', { ...missing.base, action: 'getBusinessReview', draftVersion: missing.claim.action.draftVersion, scopeDigest: missing.claim.action.scopeDigest }), error => error.code === 'SCOPE_VIOLATION');
});

test('memory scope checks both old target and requested scope while direct writes validate scope consistency', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.plots.push({ id: 'other-plot', name: 'Other plot', area: 3 });
  snapshot.seasons.push({ ...snapshot.seasons[0], id: 'other-season', plotId: 'other-plot' });
  snapshot.memory.push({ id: 'outside-memory', text: 'Outside', userText: 'Outside', plotId: 'other-plot', seasonId: 'other-season', sourceMessageId: 'original' });
  await seed(db, 'owner', snapshot);
  for (const draft of [
    { type: 'memory.create', payload: { id: 'outside-new', userText: 'Outside', scope: { seasonId: 'other-season' }, sourceMessageId: 'new' } },
    { type: 'memory.update', payload: { memoryId: 'outside-memory', userText: 'Changed', sourceMessageId: 'edit' } },
    { type: 'memory.forget', payload: { memoryId: 'outside-memory' } }
  ]) {
    const request = await claimDraft(db, service, snapshot, draft, draft.type, { currentSeasonId: 'season' });
    await assert.rejects(service.dispatch('owner', { ...request.base, action: 'prepareBusinessAction', command: request.command }), error => error.code === 'SCOPE_VIOLATION');
  }
  const invalid = { contractVersion: 2, commandId: 'direct-memory', commandType: 'memory.create', payload: { id: 'invalid-memory', userText: 'Wrong pair', scope: { plotId: 'plot', seasonId: 'other-season' }, sourceMessageId: 'direct' }, expectedVersions: [] };
  invalid.payloadHash = domain.fingerprint(invalid.payload);
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: invalid }), error => error.code === 'SCOPE_VIOLATION');
  assert.deepEqual(db.dump('memory').map(row => row.id), ['outside-memory']);
});

test('old successful dedicated commands replay their original receipt before new review requirements', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture(); await seed(db, 'owner', snapshot);
  const auth = require('../../cloudfunctions/userRecords/auth');
  for (const commandType of ['season.purge', 'recycle.purge', 'recycle.empty', 'recurring.releaseOccurrence', 'plot.remove']) {
    const payload = commandType === 'recycle.empty' ? { targets: [{ collection: 'costs', id: 'already-gone' }] } : commandType === 'recycle.purge' ? { collection: 'costs', id: 'already-gone' } : commandType === 'season.purge' ? { seasonId: 'already-gone' } : commandType === 'plot.remove' ? { plotId: 'already-gone', impactReceiptId: 'legacy', affectedRecordIds: [] } : { ruleId: 'already-gone', occurrenceKey: 'old-period', deletedCostRef: { costId: 'old-cost' }, explicitReRecord: true, reason: 'Old confirmation' };
    const command = { contractVersion: 2, commandId: 'old-' + commandType, commandType, payload, payloadHash: domain.fingerprint(payload), expectedVersions: [] };
    const receipt = { commandId: command.commandId, actionStatus: 'cloudApplied', syncStatus: 'synced' };
    await db.collection('config').doc('mutation_' + auth.digest('owner\0' + command.commandId)).set({ data: { _openid: 'owner', commandId: command.commandId, commandType, payloadHash: command.payloadHash, receipt, changedRefs: [] } });
    const result = await service.dispatch('owner', { action: 'applyBusinessCommand', command });
    assert.equal(result.duplicate, true);
    assert.deepEqual(result.receipt, receipt);
    const changed = { ...command, payload: { ...payload, reason: 'Changed payload' } };
    changed.payloadHash = domain.fingerprint(changed.payload);
    await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: changed }), error => error.code === 'id_conflict');
  }
  assert.equal(db.dump('seasons').length, 1);
  assert.equal(db.dump('plots').length, 1);
});

test('dedicated review cannot hide in ordinary operations and confirmed review survives deleted conversation', async () => {
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  snapshot.costs.push({ ...cost(), id: 'deleted-cost', deletedAt: Date.now() });
  await seed(db, 'owner', snapshot);
  const operations = [{ commandType: 'configuration.apply', payload: { kind: 'preference', operation: 'update', values: { logStock: true } } }, { commandType: 'recycle.purge', payload: { collection: 'costs', id: 'deleted-cost' } }];
  const command = { contractVersion: 2, commandId: 'hidden-purge', actionId: 'hidden-ai-action', commandType: operations[0].commandType, payload: operations[0].payload, operations, payloadHash: domain.fingerprint(operations), expectedVersions: [] };
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command }), error => error.code === 'REVIEW_REQUIRED');
  const { claim, base } = await claimDraft(db, service, snapshot, { type: 'recycle.purge', payload: { collection: 'costs', id: 'deleted-cost' } }, 'deleted-conversation', { currentSeasonId: 'season' });
  const review = await service.dispatch('owner', { ...base, action: 'getBusinessReview', draftVersion: claim.action.draftVersion, scopeDigest: claim.action.scopeDigest });
  const prepared = await service.dispatch('owner', { ...base, action: 'prepareBusinessAction', command: review.command });
  await service.dispatch('owner', { ...base, action: 'beginBusinessAction', executionGeneration: prepared.generation });
  await service.dispatch('owner', { action: 'deleteThread', threadKey: 'deleted-conversation' });
  const retained = db.dump('advisorActions')[0];
  assert.ok(retained.review);
  assert.equal(retained.canonicalDraft, null);
  assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command: review.command })).status, 'cloudApplied');
  assert.equal(db.dump('costs').length, 0);
  assert.ok(db.dump('advisorThreads')[0].deletedAt);
});

test('page commands without actionId keep destructive and stock batch compatibility with version checks', async () => {
  const scenarios = [
    { type: 'season.purge', payload: { seasonId: 'season' } },
    { type: 'recycle.purge', payload: { collection: 'costs', id: 'deleted-cost' } },
    { type: 'recycle.empty', payload: { targets: [{ collection: 'costs', id: 'deleted-cost' }] } },
    { type: 'recurring.releaseOccurrence', payload: { ruleId: 'rent', occurrenceKey: 'rent:M:2026-11', deletedCostRef: { costId: 'already-gone' }, explicitReRecord: true, reason: 'Confirmed on dedicated page' } },
    { type: 'plot.remove', payload: { plotId: 'plot', impactReceiptId: 'page-confirmed', affectedRecordIds: null } }
  ];
  for (const scenario of scenarios) {
    const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
    snapshot.seasons[0].deletedAt = Date.now();
    snapshot.costs.push({ ...cost(), id: 'deleted-cost', deletedAt: Date.now() });
    snapshot.tags.recurring.push({ id: 'rent', name: 'Rent', frequency: 'month', day: 1, enabled: false, amount: 100, occurrences: [{ key: 'rent:M:2026-11', costId: 'already-gone', date: '2026-11-01', amountCents: 10000 }] });
    await seed(db, 'owner', snapshot);
    const payload = scenario.type === 'plot.remove' ? { ...scenario.payload, affectedRecordIds: domain.plotRemovalImpact(snapshot, 'plot').affectedRecordIds } : scenario.payload;
    const command = build(snapshot, scenario.type, payload, 'page-' + scenario.type).command;
    assert.equal(command.actionId, undefined);
    const stale = structuredClone(command);
    stale.expectedVersions[0].version = '0123456789abcdef';
    await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command: stale }), error => error.code === 'VERSION_CONFLICT');
    assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command })).status, 'cloudApplied');
    assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command })).duplicate, true);
  }
  const db = createDatabase(), service = createAuthenticatedService(db), snapshot = fixture();
  await seed(db, 'owner', snapshot);
  const operations = [{ commandType: 'stock.item.create', payload: { id: 'page-stock', name: 'Page stock', baseUnit: '袋' } }, { commandType: 'stock.move', payload: { id: 'page-stock-movement', itemId: 'page-stock', direction: 'in', quantityDecimal: '2', baseUnit: '袋', occurredOn: '2026-11-05', timePrecision: 'date', recordOnly: false } }];
  const command = { contractVersion: 2, commandId: 'page-stock-batch', commandType: operations[0].commandType, payload: operations[0].payload, operations, payloadHash: domain.fingerprint(operations) };
  command.expectedVersions = domain.execute(snapshot, command, { today: '2026-11-05' }).requiredReferences;
  assert.equal((await service.dispatch('owner', { action: 'applyBusinessCommand', command })).status, 'cloudApplied');
  assert.equal(db.dump('tags')[0].stock.find(row => row.id === 'page-stock').onHand, 2);
});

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

test('客户端与云端业务计算和默认值逐字一致', () => {
  for (const file of ['business-domain.js', 'business-defaults.js']) for (const root of ['userRecords', 'advisorAgent']) assert.equal(fs.readFileSync(require.resolve('../utils/' + file), 'utf8'), fs.readFileSync(require.resolve('../../cloudfunctions/' + root + '/' + file), 'utf8'));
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
  const impact = domain.plotRemovalImpact(snapshot, 'plot');
  const command = build(snapshot, 'plot.remove', { plotId: 'plot', impactReceiptId: 'reviewed', affectedRecordIds: impact.affectedRecordIds }, 'remove-plot').command;
  await db.collection('logs').doc('late-log').set({ data: { _openid: 'owner', id: 'late-log', seasonId: 'season', text: '确认后新记录' } });
  const previous = db.dump('logs');
  await assert.rejects(service.dispatch('owner', { action: 'applyBusinessCommand', command }), error => error.code === 'IMPACT_CHANGED');
  assert.deepEqual(db.dump('logs'), previous);
  assert.equal(db.dump('plots').length, 1);
  assert.equal(db.dump('weather').length, 1);
  assert.equal(db.dump('config').some(record => record.commandId === 'remove-plot'), false);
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

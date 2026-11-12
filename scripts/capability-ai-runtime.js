#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const domain = require('../miniprogram/utils/business-domain');
const DIRECTORY = path.join(os.homedir(), '.local/share/agriculture/capability-page-e2e');
const SCENARIOS = ['installment', 'offline', 'replay', 'stock', 'sales'];
const paid = cost => (cost.settlements || []).reduce((sum, payment) => sum + payment.amountCents, cost.legacyPaidCents || 0);
const versions = snapshot => Object.fromEntries(domain.COLLECTIONS.flatMap(collection => collection === 'tags' ? [['tags:tags', domain.version(snapshot.tags)]] : collection === 'weather' ? Object.entries(snapshot.weather || {}).flatMap(([plot, days]) => Object.entries(days).map(([date, row]) => [`weather:${plot}@${date}`, domain.version(row)])) : (snapshot[collection] || []).map(row => [`${collection}:${row.id}`, domain.version(row)])));
function installmentValid(snapshot, ruleId, ids) {
  const rule = (snapshot.tags.recurring || []).find(row => row.id === ruleId), costs = ids.map(id => snapshot.costs.find(row => row.id === id));
  return !!rule && ids.length === 3 && new Set(ids).size === 3 && costs.every((cost, index) => cost && cost.recurringId === ruleId && cost.occurrenceKey === `${ruleId}:I:${index + 1}` && cost.totalCents === [3333, 3333, 3334][index]) && (rule.occurrences || []).length === 3 && rule.occurrences.every((row, index) => row.key === `${ruleId}:I:${index + 1}` && row.costId === ids[index]);
}
function offlineValid(local, cloud, costId, ids) {
  const entries = ids.map(id => (local.journal || []).find(entry => entry.command.commandId === id));
  return ids.length === 2 && new Set(ids).size === 2 && entries.every(entry => entry && entry.status === 'cloudApplied') && Array.isArray(entries[1].dependencies) && entries[1].dependencies.includes(ids[0]) && local.cost && local.cost.id === costId && local.cost.totalCents === 12000 && cloud && cloud.id === costId && cloud.totalCents === 12000 && domain.fingerprint(local.cost) === domain.fingerprint(cloud);
}
function replayValid(before, after, responses, commandId) {
  return domain.fingerprint(before) === domain.fingerprint(after) && responses.length === 2 && responses.every(result => result && result.ok && result.duplicate === true && result.status === 'cloudApplied' && result.receipt && result.receipt.commandId === commandId);
}
function safe(value) {
  if (Array.isArray(value)) return value.map(safe);
  if (!value || typeof value !== 'object') return typeof value === 'string' ? value.replace(/\bsk-[\w-]{16,}/g, '[redacted]') : value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/token|secret|password|authorization|api.?key/i.test(key)).map(([key, item]) => [key, safe(item)]));
}
function acceptRecovery(run, fingerprint, recoveryFingerprint, repairBatch, at = new Date().toISOString()) {
  const active = run.candidateFingerprint || run.productFingerprint;
  if (recoveryFingerprint !== undefined || repairBatch !== undefined) {
    assert.match(recoveryFingerprint || '', /^[a-f0-9]{64}$/, 'RECOVERY_FINGERPRINT_REQUIRED');
    assert.equal(recoveryFingerprint, fingerprint, 'RECOVERY_FINGERPRINT_MISMATCH');
    assert.ok(typeof repairBatch === 'string' && repairBatch.trim() && repairBatch.length <= 80, 'REPAIR_BATCH_REQUIRED');
    const previous = (run.recoveryBatches || []).find(batch => batch.id === repairBatch);
    if (previous) assert.equal(previous.fingerprint, fingerprint, 'REPAIR_BATCH_REBOUND');
    if (active !== fingerprint || !previous) {
      (run.recoveryBatches ||= []).push({ id: repairBatch, previousFingerprint: active, fingerprint, at });
      run.candidateFingerprint = fingerprint;
      run.repairBatch = repairBatch;
    }
  } else assert.equal(active, fingerprint, 'PRODUCT_CHANGED_EXPLICIT_RECOVERY_REQUIRED');
}
function beginAttempt(row, fingerprint, repairBatch, originalFingerprint, at = new Date().toISOString()) {
  if (row.status !== 'prepared') {
    const { attempts, ...evidence } = row;
    (row.attempts ||= []).push(JSON.parse(JSON.stringify({ ...evidence, productFingerprint: row.productFingerprint || originalFingerprint })));
  }
  row.productFingerprint = fingerprint;
  row.repairBatch = repairBatch || null;
  row.status = 'collecting'; row.attemptStartedAt = at;
  delete row.error; delete row.finishedAt;
}

async function main({ scenario, client, directory = DIRECTORY, recoveryFingerprint, repairBatch } = {}) {
  if (scenario && !SCENARIOS.includes(scenario)) throw new Error('UNKNOWN_SCENARIO');
  const { createClient, evaluate } = require('./regression-ide');
  const { createAdmin, ROOT } = require('./cloud-admin');
  const { cloudSnapshot, productFingerprint } = require('./capability-ai-parallel');
  const read = file => JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
  const parent = read('ai-full-workflow.json'), fixtures = read('parallel-fixtures.json'), parallel = read('ai-parallel-collection.json');
  assert.equal(parent.owner, fixtures.owner, 'OWNER_MISMATCH');
  assert.equal(parent.owner, parallel.owner, 'OWNER_MISMATCH');
  assert.ok(fixtures.runId.startsWith(parent.parentRunId || parent.runId), 'FIXTURE_RUN_MISMATCH');
  const admin = createAdmin();
  assert.equal(admin.env, parent.environment, 'ENVIRONMENT_MISMATCH');
  client ||= createClient(ROOT);
  const runtime = body => evaluate(client, `async function(){const s=require('utils/store.js'),a=require('utils/auth.js'),d=s.businessDomain;if(a.state().openid!==${JSON.stringify(parent.owner)}||a.state().status!=='authenticated')throw new Error('ACCOUNT_CHANGED');${body}}`);
  const identity = await runtime('return {owner:a.state().openid,online:a.state().online};');
  assert.equal(identity.online, true, 'AUTH_ALREADY_OFFLINE');
  const filename = path.join(directory, 'runtime-evidence.json');
  if (recoveryFingerprint !== undefined || repairBatch !== undefined) assert.ok(fs.existsSync(filename), 'EXISTING_RECOVERY_EVIDENCE_REQUIRED');
  const initial = cloudSnapshot(admin, parent.owner), prefix = 'fixture_' + parent.runId + '_runtime';
  const run = fs.existsSync(filename) ? read('runtime-evidence.json') : { schema: 1, runId: parent.runId + '_runtime', parentRunId: parent.runId, owner: parent.owner, environment: admin.env, startedAt: new Date().toISOString(), productFingerprint: productFingerprint(), originalVersions: versions(initial), cases: {}, acceptanceComplete: false, evidenceLevel: 'real_cloud_commands_and_local_journal_not_UI_confirmation', limits: ['Fixture preparation is not AI proof.', 'No UI double-click/high-risk confirmation proof.', 'No synthetic late callback or process-restart proof.'] };
  assert.equal(run.parentRunId, parent.runId, 'PARENT_RUN_MISMATCH');
  assert.equal(run.owner, parent.owner, 'OWNER_MISMATCH');
  const fingerprint = productFingerprint();
  acceptRecovery(run, fingerprint, recoveryFingerprint, repairBatch);
  const save = () => { fs.writeFileSync(filename + '.tmp', JSON.stringify(safe(run), null, 2), { mode: 0o600 }); fs.renameSync(filename + '.tmp', filename); fs.chmodSync(filename, 0o600); };
  save();
  const original = read('workflow.json').before;
  const protectedIds = new Set(Object.keys(versions(original)).filter(key => !key.startsWith('tags:')));
  const seasonId = fixtures.finishedSeasonId || fixtures.seasonIds[0];
  assert.ok(initial.seasons.some(row => row.id === seasonId && !row.deletedAt) && !protectedIds.has('seasons:' + seasonId), 'TEST_SEASON_MISSING');
  const bill = (id, cents, date = '2026-11-10') => ({ id, date, dir: 'out', category: 'asset', totalCents: cents, calc: { mode: 'fixed' }, allocationLedger: [{ seasonId, originSeasonId: seasonId, amountCents: cents, attributionState: 'active' }], settlement: { state: 'unpaid', party: '验收' + parent.runId + '运行夹具' }, note: prefix });
  const local = () => runtime('return {journal:s.business.pending(),outbox:s.outbox(),sync:require("utils/sync.js").status()};');
  const noForeignPending = async () => { const state = await local(); assert.equal(state.outbox.length, 0, 'UNRELATED_OUTBOX_NOT_FLUSHED'); assert.ok(state.journal.every(entry => [prefix + ':offline:create', prefix + ':offline:update'].includes(entry.command.commandId)), 'UNRELATED_JOURNAL_NOT_RETRIED'); assert.equal(state.sync.enabled, true, 'SYNC_NOT_ENABLED'); assert.equal(state.sync.busy, false, 'SYNC_BUSY'); assert.equal(state.sync.pulling, false, 'PULL_BUSY'); assert.equal(state.sync.dead, 0, 'UNRELATED_DEAD_OUTBOX'); assert.equal(state.sync.conflicts, 0, 'UNRELATED_SYNC_CONFLICT'); assert.equal(state.sync.storageError, false, 'DURABLE_STORAGE_FAILED'); assert.equal(state.sync.attachments, 0, 'UNRELATED_ATTACHMENTS_NOT_UPLOADED'); };
  const apply = async (row, key, commandType, payload, { offline = false, allowedIds = [] } = {}) => {
    row.commands ||= {};
    const handle = row.commands[key] ||= { commandId: `${prefix}:${row.id}:${key}`, commandType, payload, status: 'prepared', preparationIsAIProof: false };
    assert.equal(handle.commandType, commandType, 'COMMAND_HANDLE_CHANGED');
    assert.equal(domain.fingerprint(handle.payload), domain.fingerprint(payload), 'PAYLOAD_HANDLE_CHANGED');
    save();
    if (handle.status === 'cloudApplied') return handle;
    if (handle.command) {
      handle.recoveryJournal = await runtime(`const entry=s.business.entry(${JSON.stringify(handle.commandId)});return entry?{status:entry.status,receipt:entry.receipt}:null;`);
      if (handle.recoveryJournal && handle.recoveryJournal.status === 'cloudApplied') {
        handle.recoveryCloud = await runtime(`return (await a.call({name:'userRecords',data:{action:'getBusinessCommand',commandId:${JSON.stringify(handle.commandId)}}})).result;`);
        save();
        assert.ok(handle.recoveryCloud.ok && handle.recoveryCloud.receipt && handle.recoveryCloud.receipt.commandId === handle.commandId, 'ORIGINAL_CLOUD_RECEIPT_MISSING');
        assert.equal(domain.fingerprint(handle.recoveryCloud.receipt.targetVersions), domain.fingerprint(handle.recoveryJournal.receipt.targetVersions), 'ORIGINAL_RECEIPT_VERSION_MISMATCH');
        handle.status = 'cloudApplied'; save(); return handle;
      }
    }
    if (!handle.command) {
      handle.status = 'local_dispatching'; save();
      handle.entry = await runtime(`const id=${JSON.stringify(handle.commandId)};let entry=s.business.entry(id);if(!entry){const payload=${JSON.stringify(payload)},result=d.execute(s.db(),{commandId:id,commandType:${JSON.stringify(commandType)},payload},{today:'2026-11-10'});for(const change of result.changes){if(change.collection==='tags'){if(!['stock.item.create','stock.initialize','recurring.create','recurring.recordOccurrence'].includes(${JSON.stringify(commandType)}))throw new Error('UNSAFE_TAGS_OPERATION');const before=JSON.parse(JSON.stringify(s.db().tags)),after=JSON.parse(JSON.stringify(result.snapshot.tags));for(const value of [before,after]){value.stock=value.stock.filter(item=>!item.id.startsWith(${JSON.stringify(prefix)}));value.stockMoves=value.stockMoves.filter(item=>!item.itemId.startsWith(${JSON.stringify(prefix)}));value.recurring=value.recurring.filter(item=>!item.id.startsWith(${JSON.stringify(prefix)}));}if(d.version(before)!==d.version(after))throw new Error('ORIGINAL_TAGS_CHANGED');}else if(!change.id.startsWith(${JSON.stringify(prefix)})&&!${JSON.stringify(allowedIds)}.includes(change.collection+':'+change.id))throw new Error('ORIGINAL_USER_TARGET');}s.executeBusiness(${JSON.stringify(commandType)},payload,{commandId:id});entry=s.business.entry(id);}return entry;`);
      assert.ok(handle.entry && !handle.entry.command.archived, 'FULL_ORIGINAL_COMMAND_REQUIRED');
      handle.command = handle.entry.command; handle.status = handle.entry.status; save();
    }
    if (offline) return handle;
    handle.status = 'cloud_dispatching'; save();
    if (!handle.response || handle.response.status !== 'cloudApplied') handle.response = await runtime(`return (await a.call({name:'userRecords',data:{action:'applyBusinessCommand',command:${JSON.stringify(handle.command)}}})).result;`);
    save();
    assert.equal(handle.response && handle.response.status, 'cloudApplied', 'CLOUD_COMMAND_NOT_APPLIED');
    const actual = cloudSnapshot(admin, parent.owner);
    handle.readbacks = (handle.response.receipt.targetVersions || []).map(ref => ({ ...ref, record: domain.collectionRecord(actual, ref.collection, ref.id) }));
    assert.ok(handle.readbacks.every(ref => domain.version(ref.record) === ref.version), 'CLOUD_VERSION_MISMATCH');
    handle.acknowledgement = await runtime(`const id=${JSON.stringify(handle.commandId)},receipt=${JSON.stringify(handle.response.receipt)},entry=s.business.entry(id);if(!entry||!entry.receipt)throw new Error('ORIGINAL_JOURNAL_MISSING');const expected=entry.receipt.targetVersions||[],actual=receipt.targetVersions||[];if(expected.length!==actual.length||!expected.every(ref=>actual.some(target=>target.collection===ref.collection&&target.id===ref.id&&target.version===ref.version)))throw new Error('ORIGINAL_JOURNAL_VERSION_MISMATCH');s.business.acknowledge(id,receipt);return {status:s.business.entry(id).status};`);
    assert.equal(handle.acknowledgement.status, 'cloudApplied', 'LOCAL_ACKNOWLEDGEMENT_NOT_APPLIED');
    handle.status = 'cloudApplied'; save(); return handle;
  };
  const collectAI = async (row, key, message) => {
    row.requests ||= {};
    const request = row.requests[key] ||= { reqId: `${prefix}:${row.id}:${key}`, input: { message, source: 'test', context: { today: '2026-11-10', currentSeasonId: seasonId }, ctxKey: `${prefix}:${row.id}:${key}` }, status: 'prepared' };
    request.input.reqId = request.reqId; save();
    if (request.status === 'prepared') { request.status = 'dispatching'; save(); request.transport = await runtime(`const key=${JSON.stringify(prefix + ':' + request.reqId)};if(!wx.getStorageSync(key)){wx.setStorageSync(key,{status:'running'});a.call({name:'advisorAgent',data:${JSON.stringify(request.input)},config:{timeout:60000}}).then(response=>wx.setStorageSync(key,{status:'settled',result:response.result}),error=>wx.setStorageSync(key,{status:'unknown',code:error.code||'TRANSPORT_UNKNOWN'}));}return {launched:true};`); save(); }
    for (let attempt = 0; attempt < 24; attempt++) {
      const response = await runtime(`return (await a.call({name:'userRecords',data:{action:'getRequest',reqId:${JSON.stringify(request.reqId)}}})).result;`);
      request.lastPoll = response; save();
      if (response && response.request && response.request.status !== 'running') { request.status = response.request.status; request.result = response.request.result; save(); break; }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    request.transport = await runtime(`return wx.getStorageSync(${JSON.stringify(prefix + ':' + request.reqId)})||null;`); save();
    assert.equal(request.status, 'succeeded', 'ORIGINAL_AI_REQUEST_UNRESOLVED_NO_RESUBMIT');
    assert.ok(request.result && request.result.stageDurations && request.result.stageDurations.modelCalls > 0, 'NOT_REAL_MODEL');
    assert.equal((request.result.actions || []).length, 0, 'READ_QUERY_PROPOSED_WRITES');
    assert.ok((request.result.queryEvidence || []).some(item => item.tool === 'query_stock' && item.source === 'cloud' && item.complete && !item.truncated), 'GRAIN_QUERY_PROVENANCE_MISSING');
    return request;
  };
  const originalCommand = async (row, caseId, parentId) => {
    if (row.originalCommand) return row.originalCommand;
    const source = parallel.cases[caseId], evidence = parent.evidence[parentId];
    const actionId = source && source.confirmation && source.confirmation.status === 'cloudApplied' ? source.draft.actionId : evidence && evidence.confirmed && evidence.cloudReadback ? evidence.actionId : null;
    assert.ok(actionId, 'EXISTING_CONFIRMED_AI_COMMAND_REQUIRED');
    const actions = admin.query('db.collection("advisorActions").where(' + JSON.stringify({ _openid: parent.owner, actionId }) + ').limit(2).get()').rows;
    assert.equal(actions.length, 1, 'ORIGINAL_ACTION_MISSING');
    assert.ok(actions[0].confirmedCommand && actions[0].status === 'cloudApplied', 'ORIGINAL_COMMAND_NOT_COMMITTED');
    row.originalCommand = actions[0].confirmedCommand; row.originalReceipt = actions[0].businessReceipt; row.originalReqId = row.originalCommand.requestId; save(); return row.originalCommand;
  };
  for (const id of scenario ? [scenario] : SCENARIOS) {
    if (recoveryFingerprint !== undefined && !run.cases[id]) { run.recoveryBlocked ||= []; run.recoveryBlocked.push({ scenario: id, fingerprint, reason: 'EXISTING_SCENARIO_REQUIRED', at: new Date().toISOString() }); save(); continue; }
    const row = run.cases[id] ||= { id, status: 'prepared', startedAt: new Date().toISOString(), attempts: [] };
    if (row.status === 'passed') continue;
    beginAttempt(row, fingerprint, run.repairBatch, run.productFingerprint);
    row.beforeVersions = versions(cloudSnapshot(admin, parent.owner)); save();
    try {
      assert.equal(fingerprint, productFingerprint(), 'PRODUCT_CHANGED');
      if (id === 'installment') {
        row.ruleId ||= prefix + '_installment'; row.costIds ||= [1, 2, 3].map(index => prefix + '_installment_' + index); save();
        await apply(row, 'rule', 'recurring.create', { id: row.ruleId, name: '验收分期100元', dir: 'out', category: 'asset', frequency: 'month', day: 1, startAt: '2026-08-01', calc: { mode: 'fixed', amount: 100 }, installTotalCents: 10000, installPeriods: 3, enabled: true });
        for (let index = 0; index < 3; index++) { const date = ['2026-08-01', '2026-09-01', '2026-10-01'][index]; await apply(row, 'period' + (index + 1), 'recurring.recordOccurrence', { ruleId: row.ruleId, occurrenceKey: `${row.ruleId}:I:${index + 1}`, date, costPayload: bill(row.costIds[index], [3333, 3333, 3334][index], date) }); }
        row.after = cloudSnapshot(admin, parent.owner); assert.ok(installmentValid(row.after, row.ruleId, row.costIds), 'INSTALLMENT_TAIL_OR_OCCURRENCE_MISMATCH');
        row.aiProof = false;
      } else if (id === 'offline') {
        await noForeignPending(); row.costId ||= prefix + '_offline'; save();
        const before = cloudSnapshot(admin, parent.owner); row.cloudBefore = before.costs.find(cost => cost.id === row.costId) || null; save();
        if (!row.offlineObserved) {
          await runtime('a.setOnline(false);return {online:a.state().online};');
          try {
            await apply(row, 'create', 'cost.create', bill(row.costId, 10000), { offline: true });
            await apply(row, 'update', 'cost.update', { id: row.costId, patch: { totalCents: 12000, allocationLedger: bill(row.costId, 12000).allocationLedger } }, { offline: true });
            row.offlineLocal = await runtime(`const saved=wx.getStorageSync(s.KEY),durable=saved&&saved.accounts&&saved.accounts[a.state().openid];if(!durable)throw new Error('DURABLE_OWNER_LEDGER_MISSING');return {online:a.state().online,cost:s.db().costs.find(cost=>cost.id===${JSON.stringify(row.costId)}),journal:(s.db()._commandJournal||[]).filter(entry=>entry.command.commandId.startsWith(${JSON.stringify(prefix + ':offline:')})),durableJournal:(durable._commandJournal||[]).filter(entry=>entry.command.commandId.startsWith(${JSON.stringify(prefix + ':offline:')}))};`);
            row.offlineCloud = cloudSnapshot(admin, parent.owner).costs.find(cost => cost.id === row.costId) || null; save();
            assert.equal(row.offlineLocal.online, false); assert.equal(row.offlineCloud, null, 'OFFLINE_WRITE_REACHED_CLOUD');
            assert.equal(row.offlineLocal.cost.totalCents, 12000); assert.equal(row.offlineLocal.journal.length, 2); assert.equal(row.offlineLocal.durableJournal.length, 2);
            assert.equal(domain.fingerprint(row.offlineLocal.durableJournal), domain.fingerprint(row.offlineLocal.journal), 'DURABLE_JOURNAL_MISMATCH');
            assert.ok(row.offlineLocal.journal[1].dependencies.includes(row.offlineLocal.journal[0].command.commandId), 'MISSING_OUTBOX_PREDECESSOR');
            row.offlineObserved = true; save();
          } finally { await runtime('a.setOnline(true);return {online:a.state().online};'); }
        }
        await noForeignPending(); row.reconnect = await runtime('await require("utils/sync.js").flush();return {online:a.state().online,status:require("utils/sync.js").status()};'); save();
        row.onlineLocal = await runtime(`return {cost:s.db().costs.find(cost=>cost.id===${JSON.stringify(row.costId)}),journal:(s.db()._commandJournal||[]).filter(entry=>entry.command.commandId.startsWith(${JSON.stringify(prefix + ':offline:')}))};`);
        row.onlineCloud = cloudSnapshot(admin, parent.owner).costs.find(cost => cost.id === row.costId) || null; save();
        assert.ok(offlineValid(row.onlineLocal, row.onlineCloud, row.costId, [row.commands.create.commandId, row.commands.update.commandId]), 'OFFLINE_RECONNECT_NOT_VERIFIED'); row.aiProof = false;
      } else if (id === 'replay' || id === 'stock') {
        const command = await originalCommand(row, id === 'stock' ? 'stock.correct-original-usage' : 'pricing.fixed', id === 'stock' ? 'log.correctAppliedUsage' : 'cost.create');
        row.before = cloudSnapshot(admin, parent.owner); save();
        assert.ok((row.originalReceipt.targetVersions || []).every(ref => ref.collection === 'tags' && id === 'stock' || !protectedIds.has(ref.collection + ':' + ref.id)), 'ORIGINAL_USER_TARGET');
        row.replays = await runtime(`return Promise.all([0,1].map(()=>a.call({name:'userRecords',data:{action:'applyBusinessCommand',command:${JSON.stringify(command)}}}).then(response=>response.result,error=>({ok:false,transportError:{code:error.code||'TRANSPORT_UNKNOWN'}}))));`);
        row.after = cloudSnapshot(admin, parent.owner); save(); assert.ok(replayValid(row.before, row.after, row.replays, command.commandId), 'ORIGINAL_REPLAY_CHANGED_RECORDS');
        if (id === 'stock') { assert.equal(command.commandType, 'log.correctAppliedUsage'); row.originalApplied = row.after.logs.find(log => log.id === command.payload.logId).stockApplied; row.originalDeltaProof = 'Replay preserves actual current stock; initial delta only proven by original receipt/readbacks.'; }
      } else if (id === 'sales') {
        row.saleIds ||= ['sale.first-independent', 'sale.second-independent'].map(key => { const receipt = parallel.cases[key]; assert.equal(receipt && receipt.confirmation && receipt.confirmation.status, 'cloudApplied', 'EXISTING_AI_SALE_NOT_CONFIRMED'); return receipt.confirmation.journal.command.payload.id; }); save();
        assert.equal(new Set(row.saleIds).size, 2, 'SALES_NOT_SEPARATE');
        for (let index = 0; index < 2; index++) { const sale = cloudSnapshot(admin, parent.owner).costs.find(cost => cost.id === row.saleIds[index]); assert.ok(sale && !protectedIds.has('costs:' + sale.id), 'TEST_SALE_MISSING'); const existing = row.commands && row.commands['settle' + index]; const cents = existing ? existing.payload.payment.amountCents : domain.totalCents(sale) - paid(sale); assert.ok(cents > 0, 'SALE_ALREADY_PAID_NO_NEW_PAYMENT'); await apply(row, 'settle' + index, 'debt.settle', { costId: sale.id, payment: { id: prefix + '_sale_payment_' + index, amountCents: cents, occurredOn: '2026-11-10', timePrecision: 'date', ...(fixtures.accountKeys && fixtures.accountKeys[0] ? { accountKey: fixtures.accountKeys[0] } : {}) } }, { allowedIds: ['costs:' + sale.id] }); }
        row.after = cloudSnapshot(admin, parent.owner); assert.ok(row.saleIds.every(id => { const sale = row.after.costs.find(cost => cost.id === id); return paid(sale) === domain.totalCents(sale); }), 'SEPARATE_SALES_NOT_SETTLED');
        const pendingQuery = Object.entries(row.requests || {}).find(([key, request]) => key.startsWith('grain-query') && !['succeeded', 'failed', 'timed_out', 'cancelled'].includes(request.status));
        await collectAI(row, pendingQuery ? pendingQuery[0] : run.repairBatch ? 'grain-query:' + fingerprint : 'grain-query', `只查询种植季${seasonId}的收获、每笔原售粮、各笔已收和余粮，引用原账，不记新账；售粮编号${row.saleIds.join('、')}。`);
        row.aiProof = 'Existing confirmed sales plus fresh authenticated read-only query; settlement commands are runtime-only.';
      }
      row.status = 'passed';
    } catch (error) { row.status = /MISSING|REQUIRED|UNRELATED|BUSY/.test(error.message) ? 'blocked' : 'failed'; row.error = { code: error.code || 'RUNTIME_SCENARIO_FAILED', message: error.message }; }
    row.finishedAt = new Date().toISOString(); row.afterVersions = versions(cloudSnapshot(admin, parent.owner)); save();
    console.log(JSON.stringify({ scenario: id, status: row.status }));
    if (fingerprint !== productFingerprint() || !['authenticated'].includes((await runtime('return {status:a.state().status};')).status)) throw new Error('PRODUCT_OR_ACCOUNT_CHANGED');
  }
  run.collectionFinishedAt = new Date().toISOString(); save(); return run;
}

if (require.main === module) {
  const index = process.argv.indexOf('--scenario');
  const recoveryIndex = process.argv.indexOf('--recovery-fingerprint'), batchIndex = process.argv.indexOf('--repair-batch');
  if (index >= 0 && !SCENARIOS.includes(process.argv[index + 1])) { console.error('Expected --scenario installment|offline|replay|stock|sales'); process.exitCode = 1; }
  else main({ scenario: index >= 0 ? process.argv[index + 1] : undefined, recoveryFingerprint: recoveryIndex >= 0 ? process.argv[recoveryIndex + 1] || '' : undefined, repairBatch: batchIndex >= 0 ? process.argv[batchIndex + 1] || '' : undefined }).then(run => { if (Object.values(run.cases).some(row => row.status !== 'passed')) process.exitCode = 1; }).catch(() => { console.error('Runtime collection stopped; inspect private runtime-evidence.json.'); process.exitCode = 1; });
}
module.exports = { main, SCENARIOS, installmentValid, offlineValid, replayValid, acceptRecovery, beginAttempt };

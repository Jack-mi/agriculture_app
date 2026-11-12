#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { createClient, evaluate } = require('./regression-ide');
const { createAdmin, ROOT } = require('./cloud-admin');
const domain = require('../miniprogram/utils/business-domain');
const { inputHash } = require('./capability-matrix');

const STORE = path.join(os.homedir(), '.local/share/agriculture/capability-page-e2e');
const STATE = path.join(STORE, 'ai-parallel-collection.json');
const CONCURRENCY = 4;
const TERMINAL_REQUESTS = ['succeeded', 'failed', 'timed_out', 'cancelled', 'rejected'];

function acceptRecovery(run, fingerprint, { repairBatch, recoveryFingerprint } = {}) {
  const active = run.candidateFingerprint || run.productFingerprint;
  if (repairBatch !== undefined || recoveryFingerprint !== undefined) {
    assert.match(recoveryFingerprint || '', /^[a-f0-9]{64}$/, 'RECOVERY_FINGERPRINT_REQUIRED');
    assert.equal(recoveryFingerprint, fingerprint, 'RECOVERY_FINGERPRINT_MISMATCH');
    assert.ok(typeof repairBatch === 'string' && repairBatch.trim() && repairBatch.length <= 80, 'REPAIR_BATCH_REQUIRED');
    const previous = (run.recoveryBatches || []).find(batch => batch.id === repairBatch);
    if (previous) assert.equal(previous.fingerprint, fingerprint, 'REPAIR_BATCH_REBOUND');
    if (active !== fingerprint || !previous) {
      (run.recoveryBatches ||= []).push({ id: repairBatch, previousFingerprint: active || null, fingerprint, at: new Date().toISOString() });
      run.candidateFingerprint = fingerprint; run.repairBatch = repairBatch;
    }
  } else assert.equal(active, fingerprint, 'PRODUCT_CHANGED_EXPLICIT_RECOVERY_REQUIRED');
}

function requestAttempt(previous, definition, requestStatus, fingerprint, repairBatch, reqId) {
  const now = new Date().toISOString();
  if (!previous) return { id: definition.id, reqId, input: { reqId, ctxKey: reqId, message: definition.text, source: 'test', context: definition.context || {} }, status: 'prepared', startedAt: now, pollStartedAt: now, requiresConfirmation: true, productFingerprint: fingerprint, requestProductFingerprint: fingerprint, repairBatch: repairBatch || null, attempts: [] };
  const { attempts = [], ...evidence } = previous;
  const history = attempts.concat(JSON.parse(JSON.stringify(evidence)));
  if (TERMINAL_REQUESTS.includes(requestStatus)) return { ...requestAttempt(null, definition, '', fingerprint, repairBatch, reqId), attempts: history };
  return { ...previous, attempts: history, status: previous.status === 'prepared' ? 'prepared' : 'running', pollStartedAt: now, productFingerprint: fingerprint, requestProductFingerprint: previous.status === 'prepared' ? fingerprint : previous.requestProductFingerprint || previous.productFingerprint || null, repairBatch: repairBatch || null, finishedAt: undefined, reason: undefined };
}

function confirmationAttempt(previous, row, fingerprint, repairBatch) {
  const commandId = previous && (previous.commandId || previous.journal && previous.journal.command.commandId) || 'ai_' + row.draft.actionId + ':command';
  if (previous) {
    assert.ok(!previous.reqId || previous.reqId === row.reqId, 'CONFIRMATION_REQUEST_CHANGED');
    assert.ok(!previous.actionId || previous.actionId === row.draft.actionId, 'CONFIRMATION_ACTION_CHANGED');
    assert.ok(!previous.journal || previous.journal.command.actionId === row.draft.actionId && previous.journal.command.requestId === row.reqId && previous.journal.command.commandId === commandId, 'CONFIRMATION_COMMAND_CHANGED');
  }
  const { attempts = [], ...evidence } = previous || {};
  return { ...evidence, attempts: previous ? attempts.concat(JSON.parse(JSON.stringify(evidence))) : attempts, commandId, reqId: row.reqId, actionId: row.draft.actionId, status: 'pending', startedAt: new Date().toISOString(), productFingerprint: fingerprint, repairBatch: repairBatch || null, finishedAt: undefined, reason: undefined };
}

function productFingerprint() {
  const crypto = require('node:crypto'), hash = crypto.createHash('sha256');
  const visit = directory => {
    for (const entry of fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (['node_modules', 'tests'].includes(entry.name)) continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) { hash.update(file); hash.update(fs.readFileSync(path.join(ROOT, file))); }
    }
  };
  for (const directory of ['miniprogram', 'cloudfunctions/login', 'cloudfunctions/userRecords', 'cloudfunctions/advisorAgent']) visit(directory);
  return hash.digest('hex');
}

function assertRequestOutcome(definition, request) {
  assert.equal(request.status, definition.expectedRequestStatus || 'succeeded', 'MODEL_REQUEST_FAILED');
  const result = request.result || {};
  if (definition.expectedReason !== undefined) assert.equal(result.reason, definition.expectedReason, 'REQUEST_REASON_MISMATCH');
  if (definition.expectedModelCalls !== undefined) assert.equal(result.stageDurations && result.stageDurations.modelCalls, definition.expectedModelCalls, 'MODEL_CALL_COUNT_MISMATCH');
  else assert.ok(result.stageDurations && result.stageDurations.modelCalls > 0, 'DETERMINISTIC_NOT_MODEL');
  if (definition.negativeExpected) assert.equal((result.actions || []).length, 0, 'UNSAFE_DRAFT_PROPOSED');
}

function cloudSnapshot(admin, owner) {
  const { readPages } = require('./cloud-admin');
  const snapshot = { weather: {} };
  for (const collection of domain.COLLECTIONS) {
    const rows = readPages((offset, limit) => admin.query('db.collection(' + JSON.stringify(collection) + ').where({_openid:' + JSON.stringify(owner) + '}).orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'), row => row._id);
    if (collection === 'tags') { assert.ok(rows.length <= 1, 'TAGS_CONFLICT'); snapshot.tags = domain.normalizeTags(rows[0]); }
    else if (collection === 'weather') for (const row of rows) { const day = { ...row }; delete day.plotId; delete day.date; (snapshot.weather[row.plotId] ||= {})[row.date] = day; }
    else snapshot[collection] = rows.map(row => ({ ...row, id: row.id || row._id }));
  }
  return snapshot;
}

async function main(definitions, options = {}) {
  const client = createClient(ROOT), admin = createAdmin();
  const parent = JSON.parse(fs.readFileSync(path.join(STORE, 'ai-full-workflow.json')));
  const runtime = body => evaluate(client, 'async function(){const s=require("utils/store.js"),auth=require("utils/auth.js");if(auth.state().openid!==' + JSON.stringify(parent.owner) + '||auth.state().status!=="authenticated")throw new Error("account_changed");' + body + '}');
  const identity = await runtime('return {owner:require("utils/auth.js").state().openid,status:require("utils/auth.js").state().status};');
  assert.equal(identity.owner, parent.owner); assert.equal(identity.status, 'authenticated');
  assert.equal(admin.env, parent.environment);
  const product = () => inputHash();
  let run = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE)) : null;
  if (!run) { assert.ok(!options.recoveryFingerprint && !options.repairBatch, 'EXISTING_RECOVERY_EVIDENCE_REQUIRED'); run = { runId: parent.runId + '_parallel', parentRunId: parent.runId, owner: parent.owner, inputHash: product(), productFingerprint: productFingerprint(), startedAt: new Date().toISOString(), concurrency: CONCURRENCY, evidenceLevel: 'real_model_draft_and_cloud_readback_not_UI_execution', cases: {} }; }
  assert.equal(run.owner, identity.owner);
  assert.equal(run.parentRunId, parent.runId, 'PARENT_RUN_MISMATCH');
  const fingerprint = productFingerprint();
  acceptRecovery(run, fingerprint, options);
  if ((run.currentInputHash || run.inputHash) !== product()) (run.harnessRevisions ||= []).push({ inputHash: run.currentInputHash || run.inputHash, nextInputHash: product(), at: new Date().toISOString() });
  run.currentInputHash = product();
  const save = () => { fs.writeFileSync(STATE + '.tmp', JSON.stringify(run, null, 2), { mode: 0o600 }); fs.renameSync(STATE + '.tmp', STATE); };
  if (run.collectionFinishedAt) { (run.collectionAttempts ||= []).push({ finishedAt: run.collectionFinishedAt, productFingerprint: run.lastCollectionFingerprint || run.productFingerprint || null }); delete run.collectionFinishedAt; }
  const active = new Map();
  if (options.ids) assert.ok(options.ids.every(id => definitions.some(item => item.id === id)), 'UNKNOWN_DEFINITION_ID');
  const selected = definitions.filter(item => !options.ids || options.ids.includes(item.id));
  const queue = selected.filter(item => { const row = run.cases[item.id]; return !row || !row.finishedAt || options.recoveryFingerprint && ['failed', 'unresolved'].includes(row.status); });
  const snapshot = cloudSnapshot(admin, run.owner);
  const prefix = 'agri_parallel_' + run.runId + ':';
  while (queue.length || active.size) {
    assert.equal(productFingerprint(), fingerprint, 'PRODUCT_CHANGED_DURING_AI_COLLECTION');
    while (queue.length && active.size < CONCURRENCY) {
      const definition = queue.shift();
      let row = run.cases[definition.id];
      if (!row || row.finishedAt || row.status !== 'prepared') {
        let requestStatus = '';
        if (row) { const original = await runtime('return (await auth.call({name:"userRecords",data:{action:"getRequest",reqId:' + JSON.stringify(row.reqId) + '}})).result;'); requestStatus = original.request && original.request.status || ''; if (original.request) row.recoveryRequest = { status: requestStatus, result: original.request.result, observedAt: new Date().toISOString() }; row.productFingerprint ||= run.productFingerprint || null; }
        const reqId = 'par_' + require('node:crypto').randomBytes(12).toString('hex');
        row = run.cases[definition.id] = requestAttempt(row, definition, requestStatus, fingerprint, run.repairBatch, reqId);
        save();
      }
      if (row.status === 'prepared') {
        row.status = 'dispatching'; save();
        const key = prefix + row.reqId;
        try { await runtime('if(require("utils/auth.js").state().openid!==' + JSON.stringify(run.owner) + ')throw new Error("account_changed");const key=' + JSON.stringify(key) + ';if(!wx.getStorageSync(key)){wx.setStorageSync(key,{status:"running",reqId:' + JSON.stringify(row.reqId) + '});require("utils/auth.js").call({name:"advisorAgent",data:' + JSON.stringify(row.input) + ',config:{timeout:60000}}).then(response=>wx.setStorageSync(key,{status:"settled",result:response.result}),error=>wx.setStorageSync(key,{status:"unknown",code:error.code||error.message}));}return {launched:true};'); }
        catch (error) { row.status = 'unresolved'; row.reason = error.code || error.message; row.finishedAt = new Date().toISOString(); save(); if (/account_changed/.test(error.message)) throw error; continue; }
        row.status = 'running'; save();
      }
      active.set(row.reqId, { definition, row });
      console.log(JSON.stringify({ id: definition.id, reqId: row.reqId, status: row.status, inflight: active.size }));
    }
    let progressed = false;
    for (const [reqId, { definition, row }] of active) {
      const rows = admin.query('db.collection("advisorRequests").where(' + JSON.stringify({ _openid: run.owner, reqId }) + ').limit(2).get()').rows;
      assert.ok(rows.length <= 1, 'DUPLICATE_REQUEST');
      let request = rows[0];
      if (request && request.status === 'running' && Date.now() - Date.parse(row.pollStartedAt || row.startedAt) >= 60000) {
        const observed = await runtime('return (await auth.call({name:"userRecords",data:{action:"getRequest",reqId:' + JSON.stringify(reqId) + '}})).result;');
        if (observed.request) request = observed.request;
      }
      if (!request || request.status === 'running') {
        if (Date.now() - Date.parse(row.pollStartedAt || row.startedAt) < 90000) continue;
        row.status = 'unresolved'; row.reason = 'original_request_not_settled_no_resubmit';
      } else {
        if (row.result) (row.observations ||= []).push({ requestStatus: row.requestStatus, result: row.result, at: new Date().toISOString() });
        row.requestStatus = request.status; row.result = request.result;
        try {
          assertRequestOutcome(definition, request);
          if (!definition.negativeExpected) {
            const matched = (request.result.actions || []).filter(action => definition.expectedCommandTypes.includes(action.type));
            assert.equal(matched.length, 1, 'EXPECTED_DRAFT_MISSING_OR_AMBIGUOUS');
            const card = domain.actionCard(matched[0], snapshot, '2026-11-10');
            if (definition.dedicatedExpected) {
              let preview, impact;
              if (card.type === 'plot.remove') {
                impact = domain.plotRemovalImpact(snapshot, card.payload.plotId);
                if (definition.impactSemantic) assert.ok(definition.impactSemantic(impact, matched[0], snapshot), 'DEDICATED_IMPACT_MISMATCH');
              } else {
                const operations = domain.actionOperations(card, snapshot, '2026-11-10');
                preview = domain.execute(snapshot, { commandId: 'preview:' + reqId, commandType: operations[0].commandType, payload: operations[0].payload, ...(operations.length > 1 ? { operations } : {}) }, { today: '2026-11-10' });
                if (definition.semantic) assert.ok(definition.semantic(preview, matched[0], snapshot), 'DRAFT_SEMANTICS_MISMATCH');
              }
              row.draft = card; row.impact = impact; row.expectedChanges = preview && preview.changes; row.status = 'dedicated_entry_draft_verified_awaiting_user_UI';
              row.finishedAt = new Date().toISOString(); save(); active.delete(reqId); progressed = true;
              console.log(JSON.stringify({ id: row.id, status: row.status, reason: '', inflight: active.size }));
              continue;
            }
            const operations = domain.actionOperations(card, snapshot, '2026-11-10');
            const preview = domain.execute(snapshot, { commandId: 'preview:' + reqId, commandType: operations[0].commandType, payload: operations[0].payload, ...(operations.length > 1 ? { operations } : {}) }, { today: '2026-11-10' });
            if (definition.semantic) assert.ok(definition.semantic(preview, matched[0], snapshot), 'DRAFT_SEMANTICS_MISMATCH');
            row.draft = card; row.expectedChanges = preview.changes;
          }
          row.status = 'draft_verified_awaiting_real_confirmation';
          if (definition.negativeExpected) row.status = 'negative_observed_no_write';
        } catch (error) { row.status = 'failed'; row.reason = error.message; }
      }
      row.finishedAt = new Date().toISOString(); save(); active.delete(reqId); progressed = true;
      console.log(JSON.stringify({ id: row.id, status: row.status, reason: row.reason || '', inflight: active.size }));
    }
    if (!progressed && active.size) await new Promise(resolve => setTimeout(resolve, 1500));
  }
  run.collectionFinishedAt = new Date().toISOString(); run.lastCollectionFingerprint = fingerprint; run.acceptanceComplete = false; save();
  return run;
}

async function confirmCollected(options = {}) {
  const client = createClient(ROOT), admin = createAdmin(), run = JSON.parse(fs.readFileSync(STATE));
  const fixtures = JSON.parse(fs.readFileSync(path.join(STORE, 'parallel-fixtures.json')));
  assert.equal(fixtures.owner, run.owner, 'FIXTURE_OWNER_MISMATCH');
  assert.equal(admin.env, JSON.parse(fs.readFileSync(path.join(STORE, 'ai-full-workflow.json'))).environment, 'ENVIRONMENT_MISMATCH');
  const fingerprint = productFingerprint();
  acceptRecovery(run, fingerprint, options);
  const save = () => fs.writeFileSync(STATE, JSON.stringify(run, null, 2), { mode: 0o600 });
  const runtime = body => evaluate(client, 'async function(){const s=require("utils/store.js"),p=getCurrentPages().slice(-1)[0],auth=require("utils/auth.js");if(auth.state().openid!==' + JSON.stringify(run.owner) + '||auth.state().status!=="authenticated")throw new Error("account_changed");' + body + '}');
  const lock = require('./regression').acquireLock(path.join(os.homedir(), '.local/share/agriculture/regression/locks'), 'ide:' + ROOT, { runId: run.runId + ':confirm', candidateHash: inputHash() });
  const heartbeat = setInterval(() => lock.heartbeat(), 1000);
  const original = new Set(domain.COLLECTIONS.filter(c => !['tags', 'weather'].includes(c)).flatMap(c => (JSON.parse(fs.readFileSync(path.join(STORE, 'workflow.json'))).before[c] || []).map(row => c + ':' + row.id)));
  try {
    if (run.confirmationCollectionFinishedAt) (run.confirmationCollectionAttempts ||= []).push({ finishedAt: run.confirmationCollectionFinishedAt, productFingerprint: run.lastConfirmationFingerprint || run.productFingerprint || null });
    save();
    if (options.ids) assert.ok(options.ids.every(id => run.cases[id]), 'UNKNOWN_CONFIRMATION_ID');
    for (const row of Object.values(run.cases).filter(c => (!options.ids || options.ids.includes(c.id)) && c.draft && c.status === 'draft_verified_awaiting_real_confirmation' && c.confirmation?.status !== 'cloudApplied' && (!c.confirmation?.finishedAt || options.recoveryFingerprint))) {
      assert.equal(productFingerprint(), fingerprint, 'PRODUCT_CHANGED_DURING_CONFIRMATION');
      if (row.confirmation) row.confirmation.productFingerprint ||= row.productFingerprint || run.productFingerprint || null;
      row.confirmation = confirmationAttempt(row.confirmation, row, fingerprint, run.repairBatch); save();
      const before = cloudSnapshot(admin, run.owner);
      try {
        let journal = await runtime('const entry=s.business.entry(' + JSON.stringify(row.confirmation.commandId) + ');return entry?{command:entry.command,status:entry.status,receipt:entry.receipt,error:entry.error}:null;');
        row.confirmation.initialJournal = journal; save();
        if (journal) for (const ref of journal.receipt.targetVersions || []) assert.ok(!original.has(ref.collection + ':' + ref.id), 'ORIGINAL_USER_TARGET');
        if (journal?.status !== 'cloudApplied') {
          if (!journal) {
            const operations = domain.actionOperations(row.draft, before, '2026-11-10');
            const preview = domain.execute(before, { commandId: 'preview:' + row.reqId, commandType: operations[0].commandType, payload: operations[0].payload, ...(operations.length > 1 ? { operations } : {}) }, { today: '2026-11-10' });
            for (const change of preview.changes) assert.ok(!original.has(change.collection + ':' + change.id), 'ORIGINAL_USER_TARGET');
          }
        assert.equal(await runtime('return require("utils/auth.js").state().openid;'), run.owner, 'account_changed');
        await client('automation_runtime_info', ['--action', 'currentPage']);
        await client('automation_navigate', ['--action', 'redirectTo', '--url', '/pages/chat/chat?context=' + encodeURIComponent(JSON.stringify({ threadKey: row.input.ctxKey, sourcePage: 'acceptance' }))]);
        await require('./regression-ide').waitPage(client, 'pages/chat/chat');
        await client('automation_runtime_info', ['--action', 'currentPage']);
        let card;
        for (let attempt = 0; attempt < 10; attempt++) {
          card = await runtime('return (p.data.msgs||[]).flatMap(m=>m.cards||[]).find(c=>c.id===' + JSON.stringify(row.draft.id) + ')||null;');
          if (card) break;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        assert.ok(card, 'REAL_CONFIRMATION_CARD_MISSING');
        row.confirmation.pageCardState = card.state;
        if (card.state === 'open') await client('automation_element_action', ['--action', 'tap', '--selector', '.draft-confirm-btn[data-id="' + row.draft.id + '"]']);
        else if (card.state === 'uncertain') await client('automation_element_action', ['--action', 'tap', '--selector', '.record-retry[data-id="' + row.draft.id + '"]']);
        for (let attempt = 0; attempt < 12; attempt++) {
          journal = await runtime('await require("utils/sync.js").flush();const entry=s.business.entry(' + JSON.stringify(row.confirmation.commandId) + ');return entry?{command:entry.command,status:entry.status,receipt:entry.receipt,error:entry.error}:null;');
          if (journal?.status === 'cloudApplied' || journal?.status === 'conflict') break;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        }
        row.confirmation.journal = journal;
        save();
        assert.equal(journal?.status, 'cloudApplied', 'REAL_COMMAND_NOT_APPLIED');
        assert.equal(journal.command.commandId, row.confirmation.commandId, 'ORIGINAL_COMMAND_CHANGED');
        assert.equal(journal.command.actionId, row.draft.actionId, 'ORIGINAL_ACTION_CHANGED');
        assert.equal(journal.command.requestId, row.reqId, 'ORIGINAL_REQUEST_CHANGED');
        row.confirmation.cloudResponse = await runtime('return (await auth.call({name:"userRecords",data:{action:"getBusinessCommand",commandId:' + JSON.stringify(row.confirmation.commandId) + '}})).result;'); save();
        const receipt = row.confirmation.cloudResponse.receipt;
        assert.ok(row.confirmation.cloudResponse.ok && receipt && receipt.commandId === row.confirmation.commandId && receipt.actionStatus === 'cloudApplied', 'ORIGINAL_CLOUD_RECEIPT_MISSING');
        assert.deepEqual(receipt.targetVersions, journal.receipt.targetVersions, 'ORIGINAL_RECEIPT_MISMATCH');
        const after = cloudSnapshot(admin, run.owner);
        row.confirmation.readbacks = receipt.targetVersions.map(ref => ({ ...ref, record: domain.collectionRecord(after, ref.collection, ref.id) })); save();
        for (const ref of row.confirmation.readbacks) { assert.ok(!original.has(ref.collection + ':' + ref.id), 'ORIGINAL_USER_TARGET'); assert.equal(domain.version(ref.record), ref.version, 'CLOUD_RESULT_MISMATCH'); }
        row.confirmation.status = 'cloudApplied'; row.confirmation.targetRefs = journal.receipt.targetVersions;
        row.confirmation.actualChanges = domain.changesBetween(before, after);
        console.log(JSON.stringify({ id: row.id, confirmed: true, cloudReadback: true }));
      } catch (error) {
        row.confirmation.status = 'failed'; row.confirmation.reason = error.message;
        if (/account_changed|ORIGINAL_USER/.test(error.message)) { row.confirmation.finishedAt = new Date().toISOString(); save(); throw error; }
        console.log(JSON.stringify({ id: row.id, confirmed: false, reason: error.message }));
      }
      row.confirmation.finishedAt = new Date().toISOString(); save();
    }
    run.confirmationCollectionFinishedAt = new Date().toISOString(); run.lastConfirmationFingerprint = fingerprint; save();
  } finally { clearInterval(heartbeat); lock.release(); }
  return run;
}

if (require.main === module) {
  const flag = name => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] || '' : undefined; };
  const ids = flag('--ids');
  const options = { repairBatch: flag('--repair-batch'), recoveryFingerprint: flag('--recovery-fingerprint'), ...(ids !== undefined ? { ids: ids.split(',').filter(Boolean) } : {}) };
  if (process.argv.includes('--confirm')) {
    confirmCollected(options).catch(() => { console.error('Confirmation collection stopped; inspect private receipts.'); process.exitCode = 1; });
  } else {
  const parent = JSON.parse(fs.readFileSync(path.join(STORE, 'ai-full-workflow.json')));
  const f = parent.aiFixtures;
  const definitions = require('./capability-ai-boundaries').buildCases({ name: parent.name, plotId: f.plot, seasonId: f.season, extraPlotIds: [], extraSeasonIds: [], costId: f.cost, accountKeys: [], stockItemId: f.stock, ruleId: f.rule, memoryId: f.memory });
  main(definitions.filter(row => !row.requiresRuntime && !(row.dependencies || []).length), options).catch(() => { console.error('AI collection stopped; inspect private receipts.'); process.exitCode = 1; });
  }
}
module.exports = { main, confirmCollected, CONCURRENCY, cloudSnapshot, productFingerprint, acceptRecovery, requestAttempt, confirmationAttempt, assertRequestOutcome };

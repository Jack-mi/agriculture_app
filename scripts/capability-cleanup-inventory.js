#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const domain = require('../miniprogram/utils/business-domain');
const { readPages } = require('./cloud-admin');

const DIRECTORY = path.join(os.homedir(), '.local/share/agriculture/capability-page-e2e');
const MAS_FILES = [
  'masmvp_draft_20261111_c-confirmation.json', 'high-risk-ai-drafts.json',
  'plot-remove-draft-review.json', 'plot-remove-service-execution.json', 'plot-remove-cloud-applied.json',
  'recurring-release-ai-draft.json', 'recurring-release-ai-draft-fixed.json', 'recurring-release-review-required.json',
  'recurring-release-service-execution.json', 'recurring-release-cloud-applied.json',
  'recycle-empty-service-execution.json', 'recycle-empty-cloud-applied.json',
  'season-purge-service-execution.json', 'season-purge-cloud-applied.json', 'season-remove-approval.json',
  'cost-remove-cloud-applied.json', 'log-remove-cloud-applied.json',
  'plot-remove-review-cancel.json', 'recurring-releaseOccurrence-review-cancel.json',
  'recycle-empty-review-cancel.json', 'season-purge-review-cancel.json',
  'plot-remove-nonempty-review.json', 'double-click-original-card-final.json',
  'cancel-before-confirm-final.json', 'late-callback-real-inflight-20261111.json',
  'recycle-purge-cost-final.json', 'recycle-purge-log-final.json', 'season-purge-final.json',
  'recycle-empty-final.json', 'recurring-release-final.json', 'weather-real-source-session-20261111.json',
  'profile-native-final.json', 'integrated-cloud-deployment.json', 'native-owner-command_mwamlu1okboe8.json'
];
const FINAL_FIXTURES = [
  { file: 'stock-correction-fixture-20261111.json', run: 'stock_correction_20261111_main', refs: [['logs', 'logId', 'log']], tags: [['stock', 'itemId', 'item']], commands: true },
  { file: 'plot-remove-nonempty-fixture-20261111.json', run: 'plot_remove_nonempty_20261111', refs: [['plots', 'plotId', 'plot'], ['seasons', 'seasonId', 'season'], ['costs', 'costId', 'cost'], ['logs', 'logId', 'log'], ['tasks', 'taskId', 'task']], commands: true },
  { file: 'weather-real-source-session-20261111.json', run: 'weather_real_source_20261111', refs: [['plots', 'plotId', 'plot'], ['seasons', 'seasonId', 'season']] },
  { file: 'recycle-purge-fixture-20261111.json', run: 'recycle_purge_20261111', refs: [['costs', 'costId', 'cost'], ['logs', 'logId', 'log']] },
  { file: 'season-purge-final-fixture.json', run: 'season_purge_final_20261111', refs: [['plots', 'plotId', 'plot'], ['seasons', 'seasonId', 'season']] },
  { file: 'recurring-release-final-fixture.json', run: 'recurring_release_final_20261111', refs: [['costs', 'costId', 'cost']], tags: [['recurring', 'ruleId', 'rule']] }
];
const BUSINESS = domain.COLLECTIONS.filter(name => name !== 'tags');
const CREATE_COLLECTION = {
  'plot.create': 'plots', 'season.start': 'seasons', 'cost.create': 'costs',
  'grainSale.create': 'costs', 'log.create': 'logs', 'task.create': 'tasks',
  'memory.create': 'memory', 'recurring.recordOccurrence': 'costs'
};

function createInventory(files) {
  const base = files['workflow.json'];
  if (!base || base.runId !== 'e2e_mw9u02wi') throw new Error('EXPECTED_RUN:e2e_mw9u02wi');
  const business = new Map(), commands = new Map(), actions = new Map(), requests = new Map(), threads = new Map();
  const tagAdditions = new Map(), tagOriginals = new Map(), protectedIds = new Set(), pending = [];
  const tagFingerprints = [];
  const localStorageKeys = new Set();
  const weatherReferences = new Map(), excludedSources = [];
  const tagFields = ['stock', 'stockMoves', 'accounts', 'recurring', 'templates', 'log'];
  const tagId = row => String(row.id || row.key || row.name || domain.fingerprint(row));
  const originalTagIds = new Set();
  for (const tags of [base.before.tags, base.beforeCloudTags]) {
    for (const field of tagFields) for (const row of tags && tags[field] || []) originalTagIds.add(field + ':' + tagId(row));
  }
  const put = (map, key, value, source) => {
    if (!key) return;
    const old = map.get(key) || { ...value, sources: [] };
    for (const [field, item] of Object.entries(value)) if (item !== undefined && item !== null) old[field] = item;
    old.sources = [...new Set([...(old.sources || []), source])];
    map.set(key, old);
  };
  const ref = (key) => {
    const split = key.indexOf(':');
    return { collection: key.slice(0, split), id: key.slice(split + 1) };
  };
  const addBusiness = (collection, id, source, version) => {
    if (!BUSINESS.includes(collection) || !id) return;
    const key = collection + ':' + id;
    if (protectedIds.has(key)) return;
    if (collection === 'weather') {
      put(weatherReferences, key, { collection, id, evidenceVersion: version, cleanupMode: 'manual_overlay_review_only_no_api_deletion' }, source);
      return;
    }
    put(business, key, { collection, id, evidenceVersion: version }, source);
  };
  const addRef = (value, source) => value && addBusiness(value.collection, value.id, source, value.version);
  const addRequest = (reqId, threadKey, source) => {
    if (reqId) put(requests, reqId, { reqId }, source);
    if (threadKey) put(threads, threadKey, { threadKey }, source);
  };
  const addCommand = (value, source, status) => {
    if (!value) return;
    const command = typeof value === 'string' ? { commandId: value } : value;
    if (!command.commandId) return;
    if (String(command.commandId).startsWith('advisor_test_access_')) return;
    put(commands, command.commandId, { commandId: command.commandId, actionId: command.actionId, reqId: command.reqId || command.requestId, commandType: command.commandType, status: status || command.status, replaces: command.replaces }, source);
    for (const commandId of command.replaces || []) addCommand(commandId, source);
    if (command.actionId) put(actions, command.actionId, { actionId: command.actionId, reqId: command.reqId || command.requestId }, source);
    addRequest(command.reqId || command.requestId, command.threadKey, source);
    const payload = command.payload || {};
    const collection = CREATE_COLLECTION[command.commandType];
    if (collection) addBusiness(collection, command.commandType === 'recurring.recordOccurrence' ? payload.costPayload && payload.costPayload.id : payload.id, source);
    for (const operation of command.operations || []) addCommand({ ...operation, commandId: command.commandId, actionId: command.actionId, requestId: command.requestId }, source, status);
  };
  const addPending = (kind, value, source, blocked = true) => {
    if (!value) return;
    const handle = { kind, status: value.status || value.phase || kind, id: value.id, reqId: value.reqId, actionId: value.actionId, commandId: value.commandId, threadKey: value.threadKey || value.input && value.input.ctxKey, blocked, originalHandleRequired: true, sources: [source] };
    if (!pending.some(row => JSON.stringify(row) === JSON.stringify(handle))) pending.push(handle);
  };
  const addTargetRefs = (rows, source) => (rows || []).forEach(row => addRef(row, source));
  const collectChanges = (changes, source) => {
    for (const change of changes || []) {
      if (change.collection !== 'tags') { addRef(change, source); continue; }
      for (const field of tagFields) for (const row of change.next && change.next[field] || []) {
        const id = tagId(row), key = field + ':' + id;
        if (originalTagIds.has(key) || (change.previous && change.previous[field] || []).some(previous => tagId(previous) === id)) continue;
        put(tagAdditions, key, { field, id, evidenceFingerprint: domain.version(row) }, source);
      }
    }
  };
  const collectPage = (row, source) => {
    if (!row || typeof row !== 'object') return;
    if (Array.isArray(row)) { row.forEach((item, index) => collectPage(item, `${source}[${index}]`)); return; }
    for (const owner of [row.owner, row.cloudRecord && row.cloudRecord._openid, row.cloud && row.cloud._openid]) {
      if (owner && owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + source);
    }
    addCommand(row.command || row.commandId || row.receipt, source, row.status);
    addCommand(row.restoreCommandId, source);
    addCommand(row.cloudReceipt, source);
    addTargetRefs(row.targetRefs, source);
    addTargetRefs(row.receipt && row.receipt.targetVersions, source);
    addTargetRefs(row.cloudReceipt && row.cloudReceipt.targetVersions, source);
    collectChanges(row.changes, source);
    for (const [field, entry] of Object.entries({ entry: row.entry, entries: row.entries, journal: row.journal, restoreEntry: row.restoreEntry, localEntry: row.local && row.local.entry, result: row.result })) {
      if (entry && typeof entry === 'object') collectPage(entry, source + ':' + field);
    }
  };

  // Only the original workflow baseline is owner data. Later baselines contain test fixtures too.
  for (const collection of BUSINESS) {
    if (collection === 'weather') {
      for (const [plotId, days] of Object.entries(base.before.weather || {})) for (const date of Object.keys(days)) protectedIds.add(`weather:${plotId}@${date}`);
    } else for (const row of base.before[collection] || []) protectedIds.add(`${collection}:${row.id}`);
  }

  for (const name of ['workflow.json', 'ai-full-workflow.json']) {
    const run = files[name];
    if (!run) continue;
    for (const key of run.created || []) { const value = ref(key); addBusiness(value.collection, value.id, name); }
    for (const reqId of run.reqIds || []) addRequest(reqId, '', name);
    for (const threadKey of [run.threadKey, run.threadKey + '_queries']) addRequest('', threadKey, name);
    for (const [id, row] of Object.entries(run.evidence || {})) {
      addRequest(row.reqId, run.threadKey, name);
      if (row.actionId) put(actions, row.actionId, { actionId: row.actionId, reqId: row.reqId, capability: id }, name);
      addCommand(row.commandId, name);
      addTargetRefs(row.targetRefs, name);
    }
    for (const commandId of run.pageCommandIds || []) addCommand(commandId, name);
    for (const [id, row] of Object.entries(run.pageEvidence || {})) collectPage(row, name + ':pageEvidence:' + id);
    const fixtures = run.aiFixtures || {};
    for (const [field, collection] of Object.entries({ plot: 'plots', season: 'seasons', cost: 'costs', log: 'logs', task: 'tasks', memory: 'memory' })) addBusiness(collection, fixtures[field], name);
    for (const commandId of fixtures.commandIds || []) addCommand(commandId, name);
    for (const active of [run.active, run.pageActive, run.queryActive, run.nativePending]) addPending('workflow-active', active, name);
    for (const row of run.aiBatch && run.aiBatch.pending || []) {
      addRequest(row.reqId, run.threadKey, name);
      addCommand(row.journal && row.journal.command, name);
      addPending('collection-error', row, name, false);
    }
  }

  const remaining = files['remaining-evidence.json'];
  if (remaining) {
    if (remaining.owner && remaining.owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:remaining-evidence.json');
    if (remaining.runId !== base.runId + '_remaining') throw new Error('EVIDENCE_RUN_MISMATCH:remaining-evidence.json');
    const latest = {};
    for (const [index, row] of (remaining.attempts || []).entries()) {
      collectPage(row, `remaining-evidence.json:attempts[${index}]`);
      if (row.id) latest[row.id] = { ...latest[row.id], ...row };
    }
    for (const [id, row] of Object.entries(remaining.cases || {})) {
      collectPage(row, 'remaining-evidence.json:cases:' + id);
      latest[id] = { ...latest[id], ...row, id };
    }
    for (const row of Object.values(latest)) if (!['passed', 'cancelled'].includes(row.status)) addPending('remaining-original', row, 'remaining-evidence.json');
  }
  for (const name of [
    'grain-sale-native-save-local.json', 'grain-sale-native-complete.json', 'season-native-complete.json',
    'task-complete-native-local-recovered.json', 'task-complete-native-receipt-recovered.json', 'task-complete-native-complete.json',
    'task-dismiss-native-complete.json', 'memory-native-complete.json',
    'memory-create-native-command.json', 'memory-create-native-complete.json', 'season-restore-original-handle.json',
    'stock-initialize-page-complete.json', 'task-date-native-command.json', 'task-date-native-complete.json',
    'stage-native-command.json', 'stage-native-complete.json', 'tillage-native-command.json', 'tillage-native-complete.json'
  ]) collectPage(files[name], name);

  for (const name of [
    'map-native-b36-commands.json', 'map-native-b36-complete.json', 'ai-map-native-b37-complete.json',
    'season-restore-b39-fixture.json', 'season-restore-b39-complete.json',
    'task-reopen-page-b40-command.json', 'task-reopen-page-b40-complete.json',
    'weather-page-b41-command.json', 'weather-page-b41-complete.json',
    'weather-reset-page-b42-command.json', 'weather-reset-page-b42-complete.json'
  ]) {
    const row = files[name];
    if (!row) continue;
    if (row.owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    addRequest(row.reqId, row.threadKey, name);
    collectPage(row, name);
    for (const [index, entry] of (row.commands || []).entries()) {
      collectPage(entry, `${name}:commands[${index}]`);
      collectPage(entry.cloud, `${name}:commands[${index}]:cloud`);
    }
    addTargetRefs(row.readbacks, name);
  }

  for (const name of [
    'local-pending-query-workflow.json', 'local-pending-query-upload-recovery.json',
    'local-pending-edit-b23.json', 'local-pending-edit-b23-recovered.json'
  ]) {
    const row = files[name];
    if (!row) continue;
    const entry = row.local && row.local.entry || row.result && row.result.entry;
    if (!row.owner && !(entry && entry.owner)) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    for (const owner of [row.owner, entry?.owner, row.cloudAtCapture?._openid, row.result?.record?._openid, row.local?.range?.owner]) {
      if (owner !== undefined && owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    }
    collectPage(row, name);
  }

  for (const name of ['receipt-loss-real-runtime.json', 'receipt-loss-client-recovery-b26.json']) {
    const row = files[name];
    if (!row) continue;
    if (row.owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    for (const record of [row.record, row.cloudAfterRecovery]) {
      if (record?._openid !== undefined && record._openid !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    }
    collectPage(row, name);
    for (const [field, entry] of Object.entries({ cloudApply: row.cloudApply, recovery: row.recovery, observed: row.observed, observedCloud: row.observed?.cloud, recovered: row.recovered })) {
      collectPage(entry, name + ':' + field);
    }
  }

  for (const name of ['simulator-restart-original-command.json', 'version-conflict-real-runtime.json']) {
    const row = files[name];
    if (!row) continue;
    if (row.owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    collectPage(row, name);
    for (const [field, entry] of Object.entries({
      prepared: row.prepared, preparedCloud: row.prepared?.cloud,
      afterRestart: row.afterRestart, afterRestartCloud: row.afterRestart?.cloud,
      observed: row.observed, observedRemote: row.observed?.remote,
      originalConflictObservation: row.originalConflictObservation, originalRemote: row.originalConflictObservation?.remote,
      reviewedOld: row.reviewed?.old, reviewed: row.reviewed?.reviewed
    })) collectPage(entry, name + ':' + field);
    addCommand(row.original?.localCommandId || row.localCommandId, name, row.reviewed?.old?.status);
    addCommand(row.original?.remoteCommandId || row.remoteCommandId, name);
  }
  for (const name of ['recurring-march-page-command.json', 'recurring-march-page-complete.json']) {
    const row = files[name];
    if (!row) continue;
    const owner = row.owner ?? row.entry?.owner;
    if (owner !== undefined && owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    collectPage(row, name);
    if (owner === undefined) addPending('native-owner-unverified', { commandId: row.commandId || row.entry?.command?.commandId, status: 'owner_unverified' }, name);
  }

  for (const name of ['late-callback-current-session.json', 'late-callback-session-rotation-b32.json', 'late-callback-admitted-session-b33.json', 'late-callback-real-inflight-20261111.json']) {
    const row = files[name];
    if (!row) continue;
    if (row.owner !== base.owner || row.state?.owner !== undefined && row.state.owner !== base.owner || row.transition?.afterLogin?.owner !== undefined && row.transition.afterLogin.owner !== base.owner || row.afterLogin?.openid !== undefined && row.afterLogin.openid !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    addRequest(row.reqId, row.threadKey, name);
    if (row.key && row.key === 'agri_late_callback_' + row.reqId.replace(/^late_/, '')) localStorageKeys.add(row.key);
  }
  const lateSource = 'late-b33-original-request-cloud.json';
  for (const row of files[lateSource]?.rows || []) {
    if (row._openid !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + lateSource);
    addRequest(row.reqId, row.threadKey, lateSource);
  }

  const serviceSource = 'ai-command-service-confirm-b27.json';
  const service = files[serviceSource];
  if (service) {
    if (service.owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + serviceSource);
    for (const [index, row] of (service.rows || []).entries()) {
      const source = `${serviceSource}:rows[${index}]`;
      const receipt = row.observation?.cloud?.receipt;
      for (const owner of [row.owner, row.observation?.owner, row.recovered?.owner, ...(row.readbacks || []).map(ref => ref.record?._openid)]) {
        if (owner !== undefined && owner !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + source);
      }
      addRequest(row.reqId, row.threadKey, source);
      addCommand({ commandId: row.commandId, actionId: row.actionId, requestId: row.reqId }, source, row.status);
      collectPage(row, source);
      collectPage(row.observation, source + ':observation');
      collectPage(row.observation?.cloud, source + ':cloud');
      collectPage(row.recovered, source + ':recovered');
      addTargetRefs(row.readbacks, source);
      collectChanges((row.preview?.changes || []).filter(change => !change.previous && change.next), source + ':preview');
      const status = row.recovered?.status || receipt?.actionStatus || row.observation?.status || row.status;
      if (status !== 'cloudApplied') addPending('service-original', { ...row, status }, source);
    }
  }

  const fixtures = files['parallel-fixtures.json'];
  if (fixtures) {
    const source = 'parallel-fixtures.json';
    for (const id of fixtures.plotIds || []) addBusiness('plots', id, source);
    for (const id of fixtures.seasonIds || []) addBusiness('seasons', id, source);
    addBusiness('plots', fixtures.finishedPlotId, source);
    addBusiness('seasons', fixtures.finishedSeasonId, source);
    addBusiness('costs', fixtures.costId, source);
    addBusiness('logs', fixtures.logId, source);
    addBusiness('memory', fixtures.memoryId, source);
    addBusiness('tasks', fixtures.taskOpenId, source);
    addBusiness('tasks', fixtures.taskDoneId, source);
    for (const commandId of fixtures.commands || []) addCommand(commandId, source);
    for (const [field, id] of [['stock', fixtures.stockItemId], ['recurring', fixtures.ruleId]]) if (id) put(tagAdditions, field + ':' + id, { field, id }, source);
    for (const id of fixtures.accountKeys || []) put(tagAdditions, 'accounts:' + id, { field: 'accounts', id }, source);
  }

  const collectParallel = (row, source) => {
    addRequest(row.reqId || row.input && row.input.reqId, row.threadKey || row.input && row.input.ctxKey, source);
    if (row.actionId) put(actions, row.actionId, { actionId: row.actionId, reqId: row.reqId, capability: row.id }, source);
    if (row.draft && row.draft.actionId) put(actions, row.draft.actionId, { actionId: row.draft.actionId, reqId: row.reqId, capability: row.id }, source);
    for (const action of row.result && row.result.actions || []) {
      if (action.actionId) put(actions, action.actionId, { actionId: action.actionId, reqId: action.reqId || row.reqId, capability: row.id }, source);
      addRequest(action.reqId, row.threadKey || row.input && row.input.ctxKey, source);
    }
    addCommand(row.command || row.commandId, source, row.status);
    addTargetRefs(row.targetRefs, source);
    addTargetRefs(row.readbacks, source);
    addTargetRefs(row.receipt && row.receipt.targetVersions, source);
    addTargetRefs(row.originalReceipt && row.originalReceipt.targetVersions, source);
    const confirmation = row.confirmation || {};
    addCommand(confirmation.journal && confirmation.journal.command || row.originalCommand || confirmation.commandId, source, confirmation.status);
    addTargetRefs(confirmation.targetRefs, source);
    addTargetRefs(confirmation.cloudResponse && confirmation.cloudResponse.receipt && confirmation.cloudResponse.receipt.targetVersions, source);
    addTargetRefs(confirmation.readbacks, source);
    for (const journal of [row.journal, confirmation.journal, confirmation.initialJournal]) {
      addCommand(journal && journal.command, source, journal && journal.status);
      addTargetRefs(journal && journal.receipt && journal.receipt.targetVersions, source);
    }
    for (const change of row.expectedChanges || []) if (!change.previous && change.next) addRef(change, source);
    collectChanges(confirmation.actualChanges, source);
    collectChanges(row.actualChanges, source);
    if (row.status === 'unresolved' || row.draft && confirmation.status !== 'cloudApplied') addPending('parallel-original', { id: row.id, reqId: row.reqId, actionId: row.draft && row.draft.actionId, commandId: confirmation.commandId, status: confirmation.status || row.status, input: row.input }, source);
  };
  const collectParallelHistory = (row, source) => {
    if (!row) return;
    collectParallel(row, source);
    for (const field of ['attempts', 'observations']) (row[field] || []).forEach((item, index) => collectParallelHistory(item, `${source}:${field}[${index}]`));
    for (const [index, item] of (row.confirmation && row.confirmation.attempts || []).entries()) collectParallelHistory(item, `${source}:confirmation.attempts[${index}]`);
  };
  const parallel = files['ai-parallel-collection.json'];
  for (const [id, row] of Object.entries(parallel && parallel.cases || {})) {
    collectParallelHistory(row, 'ai-parallel-collection.json:' + id);
  }

  for (const spec of FINAL_FIXTURES) {
    const row = files[spec.file];
    if (!row) continue;
    if (row.run !== spec.run) throw new Error('EVIDENCE_RUN_MISMATCH:' + spec.file);
    for (const [collection, field, suffix] of spec.refs || []) {
      if (row[field] !== `${spec.run}_${suffix}`) throw new Error('EVIDENCE_HANDLE_MISMATCH:' + spec.file + ':' + field);
      addBusiness(collection, row[field], spec.file);
    }
    for (const [field, key, suffix] of spec.tags || []) {
      if (row[key] !== `${spec.run}_${suffix}`) throw new Error('EVIDENCE_HANDLE_MISMATCH:' + spec.file + ':' + key);
      if (!originalTagIds.has(field + ':' + row[key])) put(tagAdditions, field + ':' + row[key], { field, id: row[key] }, spec.file);
    }
    for (const command of row.commands || []) {
      if (!spec.commands || !command.commandId?.startsWith(spec.run + ':')) throw new Error('EVIDENCE_COMMAND_MISMATCH:' + spec.file);
      addCommand(command, spec.file);
    }
  }
  const stockFixture = files['stock-correction-fixture-20261111.json'];
  if (stockFixture && parallel?.owner === base.owner) {
    const commandIds = new Set((stockFixture.commands || []).map(row => row.commandId));
    for (const change of parallel.cases?.['stock.correct-original-usage']?.expectedChanges || []) {
      for (const row of change.previous?.stockMoves || []) {
        if (row.itemId !== stockFixture.itemId || !commandIds.has(row.commandId) || !row.id) continue;
        if (!originalTagIds.has('stockMoves:' + row.id)) put(tagAdditions, 'stockMoves:' + row.id, { field: 'stockMoves', id: row.id, evidenceFingerprint: domain.version(row) }, 'stock-correction-fixture-20261111.json');
      }
    }
  }

  const masPrefix = 'mas-harness-mvp/';
  const masRequests = new Set();
  const resolvedActions = new Map();
  if (parallel && parallel.owner === base.owner) {
    for (const row of Object.values(parallel.cases || {})) if (row.reqId) masRequests.add(row.reqId);
  }
  for (const name of Object.keys(files).filter(name => /^mas-harness-mvp\/masmvp_(cloud|draft)_\d{8}_[a-z]+\.json$/.test(name))) {
    const run = files[name];
    if (run.owner !== base.owner || run.environment !== base.environment) throw new Error('EVIDENCE_OWNER_OR_ENV_MISMATCH:' + name);
    if (run.request?._openid !== undefined && run.request._openid !== base.owner) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    for (const request of [run.request, ...run.attempts || []]) {
      const reqId = request?.reqId;
      if (!reqId) continue;
      masRequests.add(reqId);
      addRequest(reqId, request.threadKey, name);
      for (const action of request.result?.actions || []) if (action.actionId) put(actions, action.actionId, { actionId: action.actionId, reqId }, name);
    }
    if (!run.request && !(run.attempts || []).length) excludedSources.push({ source: name, reason: 'no_dispatched_original_handle' });
  }
  for (const file of MAS_FILES) {
    const name = masPrefix + file, row = files[name];
    if (!row) continue;
    if (file === 'profile-native-final.json') {
      if (row.owner !== base.owner || row.kind !== 'native-profile-nickname') throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
      excludedSources.push({ source: name, reason: 'profile_users_protected_no_cleanup_target' });
      continue;
    }
    if (file === 'integrated-cloud-deployment.json') {
      if (row.kind !== 'integrated-cloud-deployment' || [...row.submitted || [], ...row.verified || []].some(item => item.env !== base.environment)) throw new Error('EVIDENCE_OWNER_OR_ENV_MISMATCH:' + name);
      excludedSources.push({ source: name, reason: 'deployment_metadata_only_no_cleanup_target' });
      continue;
    }
    const owners = [row.owner, row.local?.owner, ...((row.readbacks || []).map(ref => ref.record?._openid))].filter(owner => owner !== undefined);
    if (owners.some(owner => owner !== base.owner)) throw new Error('EVIDENCE_OWNER_MISMATCH:' + name);
    const reqId = row.reqId || row.actionId?.split(':')[0];
    const original = parallel?.owner === base.owner && Object.values(parallel.cases || {}).find(item => item.reqId === reqId && item.draft?.actionId === row.actionId);
    const rowsBound = row.rows?.length && row.rows.every(item => masRequests.has(item.reqId));
    const deletionCollection = { 'cost.remove': 'costs', 'log.remove': 'logs' }[row.type];
    const deletionTargetBound = deletionCollection && row.id && business.has(deletionCollection + ':' + row.id);
    if (!owners.length && !masRequests.has(reqId) && !rowsBound && !deletionTargetBound) {
      excludedSources.push({ source: name, reason: 'no_owner_bound_original_request_or_readback' });
      continue;
    }
    // A deletion summary may only annotate an exact target already bound by trusted evidence.
    if (deletionTargetBound) addBusiness(deletionCollection, row.id, name);
    addRequest(reqId, row.threadKey, name);
    if (row.actionId) put(actions, row.actionId, { actionId: row.actionId, reqId }, name);
    collectPage(row, name);
    collectPage(row.local, name + ':local');
    collectPage(row.cloud, name + ':cloud');
    collectPage(row.result?.applied, name + ':applied');
    addTargetRefs(row.readbacks, name);
    addTargetRefs(row.review?.changes, name);
    addTargetRefs(row.targets, name);
    addTargetRefs(row.requiredReferences, name);
    addTargetRefs(row.impact?.references, name);
    if (file === 'recurring-release-final.json' && original?.draft?.payload?.explicitReRecord && original.draft.payload.occurrenceKey === row.occurrenceKey) {
      const deleted = original.draft.payload.deletedCostRef || {};
      addCommand(deleted.commandId, name);
      addBusiness('costs', deleted.costId, name);
      if (row.newCostId === 'recurring_release_final_20261111_rerecord') addBusiness('costs', row.newCostId, name);
    }
    if (row.status === 'passed' && original && (row.actualNativeConfirmation === true || file === 'double-click-original-card-final.json' && row.doubleTapObserved === true && row.cloudApplied === true)) resolvedActions.set(row.actionId, name);
    for (const draft of row.action || []) {
      const ruleId = draft.type === 'recurring.releaseOccurrence' && draft.payload?.ruleId;
      if (ruleId && !originalTagIds.has('recurring:' + ruleId)) put(tagAdditions, 'recurring:' + ruleId, { field: 'recurring', id: ruleId }, name);
    }
    if (row.status === 'awaiting_action_time_confirmation') addPending('mas-confirmation', row, name);
    for (const [index, draft] of (row.rows || []).entries()) {
      addRequest(draft.reqId, draft.threadKey, name);
      for (const action of draft.action || []) if (action.actionId) put(actions, action.actionId, { actionId: action.actionId, reqId: draft.reqId }, name);
    }
  }

  const runtime = files['runtime-evidence.json'];
  for (const key of Object.keys(runtime && runtime.originalVersions || {})) {
    if (!key.includes('e2e_mw9u02wi') && !key.includes('fixedAI')) continue;
    const value = ref(key); addBusiness(value.collection, value.id, 'runtime-evidence.json:originalVersions');
  }
  const collectRuntime = (row, source) => {
    addBusiness('costs', row.costId, source);
    for (const costId of row.costIds || []) addBusiness('costs', costId, source);
    addCommand(row.originalCommand, source);
    addTargetRefs(row.originalReceipt && row.originalReceipt.targetVersions, source);
    for (const replay of row.replays || []) addTargetRefs(replay.receipt && replay.receipt.targetVersions, source);
    for (const handle of Object.values(row.commands || {})) {
      addCommand(handle.command || handle.commandId, source, handle.status);
      addTargetRefs(handle.response && handle.response.receipt && handle.response.receipt.targetVersions, source);
      addTargetRefs(handle.recoveryCloud && handle.recoveryCloud.receipt && handle.recoveryCloud.receipt.targetVersions, source);
      addTargetRefs(handle.readbacks, source);
      if (handle.status !== 'cloudApplied') addPending('runtime-command', { id: row.id, commandId: handle.commandId, status: handle.status }, source);
    }
    for (const request of Object.values(row.requests || {})) {
      addRequest(request.reqId, request.input && request.input.ctxKey, source);
      if (!['succeeded', 'failed', 'timed_out', 'cancelled'].includes(request.status)) addPending('runtime-request', request, source);
    }
    if (['collecting', 'running', 'prepared'].includes(row.status)) addPending('runtime-case', row, source);
  };
  const collectRuntimeHistory = (row, source) => {
    if (!row) return;
    collectRuntime(row, source);
    for (const field of ['attempts', 'observations']) (row[field] || []).forEach((item, index) => collectRuntimeHistory(item, `${source}:${field}[${index}]`));
    for (const [index, item] of (row.confirmation && row.confirmation.attempts || []).entries()) collectRuntimeHistory(item, `${source}:confirmation.attempts[${index}]`);
  };
  for (const [id, row] of Object.entries(runtime && runtime.cases || {})) {
    collectRuntimeHistory(row, 'runtime-evidence.json:' + id);
  }
  for (const [id, row] of Object.entries(files['replay-recovery-first-batch.json'] && files['replay-recovery-first-batch.json'].cases || {})) addCommand(row.commandId, 'replay-recovery-first-batch.json:' + id);

  for (const [name, isOriginal] of [['workflow.json', true], ['ai-full-workflow.json', false]]) {
    const run = files[name];
    for (const [kind, tags] of [['local', run && run.before && run.before.tags], ['cloud', run && run.beforeCloudTags]]) {
      if (!tags) continue;
      tagFingerprints.push({ source: name, kind, fingerprint: domain.version(tags), restoreOrder: isOriginal ? 2 : 1 });
      for (const field of tagFields) for (const row of tags[field] || []) {
        const id = tagId(row);
        const key = field + ':' + id;
        if (isOriginal) { originalTagIds.add(key); put(tagOriginals, key, { field, id, fingerprint: domain.version(row) }, name + ':' + kind); }
        else if (!originalTagIds.has(key)) put(tagAdditions, key, { field, id, evidenceFingerprint: domain.version(row) }, name + ':' + kind);
      }
    }
  }
  const quota = files['test-account-quota-receipt.json'];
  const accessId = 'advisor_test_access_' + base.owner;
  if (quota && quota.accessId && quota.accessId !== accessId) throw new Error('EVIDENCE_OWNER_MISMATCH:test-account-quota-receipt.json');
  const config = [...commands.values()].map(command => ({ collection: 'config', id: command.commandId, kind: 'commandReceipt', ...(command.status ? { status: command.status } : {}), ...(command.replaces ? { replaces: command.replaces } : {}) }));
  const protectedConfig = [{ collection: 'config', id: accessId, kind: 'testAccess', reason: 'permanent_daily_limit_cancellation' }];
  for (const handle of pending) if (resolvedActions.has(handle.actionId)) {
    handle.blocked = false;
    handle.resolvedBy = resolvedActions.get(handle.actionId);
  }
  const resolvedCapabilities = {
    'plot.locate': ['ai-map-native-b37-complete.json'], 'season.restore': ['season-restore-b39-complete.json'], 'restore_e2e_mw9u02wi_b39_season': ['season-restore-b39-complete.json'],
    'boundary.perDay': ['pricing.perDay'], 'boundary.perMuPrice': ['pricing.perMuPrice'], 'pricing.perDay': ['pricing.perDay'], 'pricing.perJin': ['pricing.perJin'],
    'recurring.month-end': ['recurring.month-end'], 'sale.oversold-negative-remaining': ['completion.sale.oversold.warning'], 'recurring.missed-occurrence': ['complete.recurring.record'], 'repair.task.dismiss': ['complete.task.dismiss'], 'completion.query.stock.current.page': ['completion.query.stock.current.page'],
    'settings.rename-preserve-money': ['settings.rename-preserve-money.rebind4'], 'settings.rename-preserve-money.rebind': ['settings.rename-preserve-money.rebind4'], 'settings.rename-preserve-money.rebind2': ['settings.rename-preserve-money.rebind4'],
    'runtime.cancel-before-confirm': ['mas-harness-mvp/cancel-before-confirm-final.json'], 'repair.recycle.purge': ['mas-harness-mvp/recycle-purge-cost-final.json', 'mas-harness-mvp/recycle-purge-log-final.json'], 'highrisk.season-purge': ['mas-harness-mvp/season-purge-final.json'], 'highrisk.recycle-empty': ['mas-harness-mvp/recycle-empty-final.json'], 'highrisk.recurring-release-fixed': ['mas-harness-mvp/recurring-release-final.json'],
    'completion.plot.remove.empty': ['mas-harness-mvp/plot-remove-nonempty-review.json'], 'completion.plot.locate': ['ai-map-native-b37-complete.json'], 'command_mwamlu1okboe8': ['mas-harness-mvp/native-owner-command_mwamlu1okboe8.json'],
    installment: ['runtime-evidence.json:installment'], offline: ['runtime-evidence.json:offline'], sales: ['runtime-evidence.json:sales']
  };
  for (const handle of pending) {
    const evidenceIds = resolvedCapabilities[handle.id || handle.commandId];
    if (!evidenceIds) continue;
    const resolved = evidenceIds.every(id => {
      if (id.startsWith('runtime-evidence.json:')) return runtime?.cases?.[id.slice('runtime-evidence.json:'.length)]?.status === 'passed';
      if (!id.includes('/')) {
        const row = parallel?.cases?.[id];
        return row?.confirmation?.status === 'cloudApplied' || row?.status === 'negative_observed_no_write' || files[id]?.status === 'passed' || files[id]?.passed === true;
      }
      return files[id]?.status === 'passed' || files[id]?.passed === true;
    });
    if (resolved) { handle.resolvedBy = evidenceIds; handle.blocked = false; }
  }
  return {
    schema: 1, mode: 'read-only-inventory', execute: false, runId: base.runId,
    owner: base.owner, environment: base.environment,
    business: [...business.values()].sort((a, b) => (a.collection + ':' + a.id).localeCompare(b.collection + ':' + b.id)),
    config,
    protectedConfig,
    commandIds: [...commands.keys()].sort(), actionIds: [...actions.keys()].sort(), reqIds: [...requests.keys()].sort(), threadKeys: [...threads.keys()].sort(),
    localStorageKeys: [...localStorageKeys].sort(),
    weatherReferences: [...weatherReferences.values()], excludedSources,
    tags: { additions: [...tagAdditions.values()], originalObjects: [...tagOriginals.values()], originalFingerprints: tagFingerprints, restoreOrder: ['ai-full-workflow.json', 'workflow.json'] },
    pendingHandles: pending, blocked: pending.filter(row => row.blocked),
    protectedOriginalIds: [...protectedIds].sort(),
    note: 'Inventory only. Resolve blocked original handles first; read current rows and preserve every protected original ID and protectedConfig entry. Tag handles are individual objects, never a whole-tags rollback. No delete or restore is executed.'
  };
}

function readInventory(directory = DIRECTORY, masDirectory = path.join(path.dirname(directory), 'mas-harness-mvp')) {
  const files = {}, sources = [];
  for (const name of fs.readdirSync(directory).sort()) {
    const filename = path.join(directory, name);
    if (!fs.statSync(filename).isFile()) continue;
    const content = fs.readFileSync(filename);
    sources.push({ file: name, bytes: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') });
    if (name.endsWith('.json')) files[name] = JSON.parse(content.toString('utf8'));
  }
  if (fs.existsSync(masDirectory)) for (const name of fs.readdirSync(masDirectory).sort()) {
    const filename = path.join(masDirectory, name);
    if (!fs.statSync(filename).isFile()) continue;
    const source = 'mas-harness-mvp/' + name;
    if (!MAS_FILES.includes(name) && !/^masmvp_(cloud|draft)_\d{8}_[a-z]+\.json$/.test(name)) {
      if (name.endsWith('.json')) sources.push({ file: source, excluded: true, reason: 'not_allowlisted' });
      continue;
    }
    const content = fs.readFileSync(filename);
    sources.push({ file: source, bytes: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') });
    files[source] = JSON.parse(content.toString('utf8'));
  }
  return { ...createInventory(files), sources };
}

// Optional readback for the main thread; this module never calls it from its CLI.
function readCurrent(inventory, admin) {
  return inventory.business.map(handle => {
    const filter = handle.collection === 'weather' ? { _openid: inventory.owner, plotId: handle.id.split('@')[0], date: handle.id.split('@').slice(1).join('@') } : { _openid: inventory.owner, id: handle.id };
    const target = `db.collection(${JSON.stringify(handle.collection)}).where(${JSON.stringify(filter)})`;
    return { ...handle, rows: readPages((offset, limit) => admin.query(`${target}.orderBy("_id","asc").skip(${offset}).limit(${limit}).get()`), row => row._id) };
  });
}

module.exports = { createInventory, readInventory, readCurrent, DIRECTORY };

if (require.main === module) {
  const inventory = readInventory();
  if (process.argv.includes('--summary')) console.log(JSON.stringify({ mode: inventory.mode, runId: inventory.runId, evidenceFiles: inventory.sources.length, business: inventory.business.length, config: inventory.config.length, commandIds: inventory.commandIds.length, actionIds: inventory.actionIds.length, reqIds: inventory.reqIds.length, threadKeys: inventory.threadKeys.length, tagAdditions: inventory.tags.additions.length, protectedOriginalIds: inventory.protectedOriginalIds.length, pendingHandles: inventory.pendingHandles.length, blocked: inventory.blocked.length }, null, 2));
  else console.log(JSON.stringify(inventory, null, 2));
}

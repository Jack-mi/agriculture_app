#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createClient, evaluate, runtimeIdentity, waitPage } = require('./regression-ide');
const { createAdmin, ROOT, readPages } = require('./cloud-admin');
const domain = require('../miniprogram/utils/business-domain');
const keypad = require('../miniprogram/utils/keypad');
const { inputHash } = require('./capability-matrix');

const STORE = path.join(os.homedir(), '.local/share/agriculture/capability-page-e2e');
const STATE = path.join(STORE, process.argv.includes('--ai-full') ? 'ai-full-workflow.json' : 'workflow.json');
const COLLECTIONS = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags'];
function acceptanceToday(now = Date.now()) { return new Date(now + 8 * 3600000).toISOString().slice(0, 10); }
const FINANCE_SUBPACKAGE = new Set(['report', 'stock', 'recurring', 'tags', 'trash', 'funds', 'budget', 'keypanel', 'balance', 'ledger-settings']);
function routeFor(page) {
  if (page === 'plot-edit') return 'subpackages/plot/edit';
  if (page === 'guide') return 'subpackages/guide/guide';
  if (FINANCE_SUBPACKAGE.has(page)) return 'subpackages/finance/' + page + '/' + page;
  return 'pages/' + page + '/' + page;
}
function naturalFixtureName(before) {
  const serialized = JSON.stringify(before);
  const name = ['南洼', '东岗', '西坡', '北甸', '河湾', '柳林'].find(candidate => !serialized.includes(candidate));
  assert.ok(name, 'NATURAL_FIXTURE_NAME_UNAVAILABLE');
  return name;
}
function bounded(promise, label) {
  let timer;
  return Promise.race([promise, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('NATIVE_KEYPAD_TIMEOUT:' + label)), 30000); })]).finally(() => clearTimeout(timer));
}
async function withKeypad(action) {
  const automator = require(require.resolve('miniprogram-automator', { paths: [path.join(ROOT, 'node_modules'), '/tmp/agriculture-automator-sdk/node_modules'] }));
  let program;
  try {
    program = await bounded(automator.connect({ wsEndpoint: 'ws://127.0.0.1:9420' }), 'connect');
    const page = await bounded(program.currentPage(), 'currentPage');
    assert.equal(page.path, 'pages/cost-edit/cost-edit', 'NATIVE_KEYPAD_WRONG_PAGE');
    await bounded(page.waitFor('.entry-keypad'), 'waitComponent');
    const component = await bounded(page.$('.entry-keypad'), 'component');
    assert.ok(component, 'NATIVE_KEYPAD_COMPONENT_MISSING');
    return await action(page, component);
  } finally { if (program) await program.disconnect(); }
}
async function enterKeypadAmount(amount) {
  return withKeypad(async (page, component) => {
    if (await bounded(component.data('expr'), 'readExpression')) {
      const del = await bounded(component.$('.k[data-k="del"]'), 'deleteKey');
      assert.ok(del, 'NATIVE_KEYPAD_DELETE_MISSING');
      await bounded(del.longpress(), 'clear');
      await bounded(page.waitFor(async () => await component.data('expr') === ''), 'cleared');
    }
    for (const key of String(amount)) {
      const previous = await bounded(component.data('expr'), 'beforeKey');
      const expected = keypad.press(previous, key);
      const element = await bounded(component.$('.k[data-k="' + key + '"]'), 'key:' + key);
      assert.ok(element, 'NATIVE_KEYPAD_KEY_MISSING:' + key);
      await bounded(element.tap(), 'tap:' + key);
      await bounded(page.waitFor(async () => await component.data('expr') === expected), 'expression:' + key);
    }
  });
}
async function tapKeypadDone() {
  return withKeypad(async (page, component) => {
    const done = await bounded(component.$('.k.ok'), 'doneKey');
    assert.ok(done, 'NATIVE_KEYPAD_DONE_MISSING');
    await bounded(done.tap(), 'done');
  });
}
function compactJournalScript(actionId) {
  return 'const entry=(s.db()._commandJournal||[]).find(item=>item.command.actionId===' + JSON.stringify(actionId) + ');return entry?Object.assign({},entry,{changes:(entry.changes||[]).map(change=>({collection:change.collection,id:change.id,previous:change.previous?{id:change.previous.id}:null,next:change.next}))}):null;';
}

function cloudBusinessRecord(collection, row) {
  if (!row) return null;
  if (collection !== 'weather') return row;
  const day = { ...row };
  // Weather identity lives in the map key locally, not in the day payload.
  delete day.plotId; delete day.date;
  return day;
}

async function prepareAiFixtures(run, runtime, save) {
  if (run.aiFixtures?.ready) return;
  const prefix = 'fixture_' + run.runId;
  run.aiFixtures ||= { plot: prefix + '_plot', season: prefix + '_season', cost: prefix + '_cost', log: prefix + '_log', task: prefix + '_task', memory: prefix + '_memory', stock: prefix + '_stock', rule: prefix + '_rule', commandIds: [] };
  const f = run.aiFixtures;
  const operations = [
    ['plot.create', { id: f.plot, name: run.name + '东地', areaDecimal: '14' }],
    ['season.start', { id: f.season, plotId: f.plot, crop: 'wheat', sowDate: '2026-11-01', variety: '云测麦' }],
    ['cost.create', { id: f.cost, date: '2026-11-10', dir: 'out', category: 'agri', subtypeName: '化肥', totalCents: 10000, allocationLedger: [{ seasonId: f.season, originSeasonId: f.season, amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unpaid', party: run.name + '农资' }, note: run.name + '化肥' }],
    ['stock.item.create', { id: f.stock, name: run.name + '尿素', baseUnit: '袋' }],
    ['stock.initialize', { itemId: f.stock, name: run.name + '尿素', baseUnit: '袋', openingQtyDecimal: '10', openingOn: '2026-11-01', quantityOnly: true }],
    ['configuration.apply', { kind: 'preference', operation: 'update', values: { stockInit: true } }],
    ['log.create', { id: f.log, seasonId: f.season, date: '2026-11-04', ops: ['施肥'], text: run.name + '农事', stockChoice: 'deduct', materials: [{ name: run.name + '尿素', type: '化肥', quantityBasis: 'total', quantityDecimal: '2', baseUnit: '袋' }] }],
    ['task.create', { id: f.task, seasonId: f.season, title: run.name + '浇地', dueStart: '2026-11-13', source: 'user' }],
    ['recurring.create', { id: f.rule, name: run.name + '地租', dir: 'out', category: 'asset', sub: '土地流转', frequency: 'month', day: 1, startAt: '2026-11-01', calc: { mode: 'fixed', amount: 100 }, enabled: true }],
    ['memory.create', { id: f.memory, userText: run.name + '东地雨后及时排水', scope: { plotId: f.plot }, sourceMessageId: 'fixture:' + run.runId }]
  ];
  for (let index = 0; index < operations.length; index++) {
    const [commandType, payload] = operations[index], commandId = prefix + ':prepare:' + index;
    if (f.commandIds.includes(commandId)) continue;
    const entry = await runtime('const owner=require("utils/auth.js").state().openid;if(owner!==' + JSON.stringify(run.owner) + ')throw new Error("account_changed");if(!s.business.entry(' + JSON.stringify(commandId) + '))s.executeBusiness(' + JSON.stringify(commandType) + ',' + JSON.stringify(payload) + ',{commandId:' + JSON.stringify(commandId) + '});await require("utils/sync.js").flush();return s.business.entry(' + JSON.stringify(commandId) + ');');
    assert.equal(entry.status, 'cloudApplied', 'AI_FIXTURE_PREPARATION_NOT_APPLIED:' + commandType);
    for (const change of entry.changes) if (!change.previous && change.next && change.collection !== 'tags') run.created = [...new Set(run.created.concat(change.collection + ':' + change.id))];
    f.commandIds.push(commandId); save();
  }
  f.ready = true; save();
}

function modelQuotaReached(admin, owner, day) {
  const access = admin.query('db.collection("config").doc(' + JSON.stringify('advisor_test_access_' + owner) + ').get()').rows[0];
  if (access && access._openid === owner && access.unlimitedDailyRequests === true) return false;
  const quota = admin.query('db.collection("config").doc(' + JSON.stringify('rl_agent_' + owner + '_' + day) + ').get()').rows[0];
  return !!quota && quota.n >= 30;
}

function workflowStatus(run) {
  const pending = require('./capability-matrix').capabilities.map(capability => {
    const ai = run.evidence && run.evidence[capability.id] || {}, page = run.pageEvidence && run.pageEvidence[capability.id] || {};
    return { id: capability.id, prd: capability.prd, kind: capability.kind, aiChain: ai.confirmed && ai.cloudReadback ? 'observed_partial' : 'pending', page: page.pageInteraction && page.cloudReadback ? 'observed_partial' : 'pending', cancelOrNegative: page.cancelVerified ? 'page_cancel_observed' : 'pending', cleanup: ai.cleanupVerified ? 'passed' : 'pending' };
  });
  return { acceptanceComplete: false, runId: run.runId, active: run.active && { id: run.active.id, reqId: run.active.reqId, phase: run.active.phase }, aiChainsObserved: pending.filter(row => row.aiChain === 'observed_partial').length, pageWritesObserved: pending.filter(row => row.kind === 'command' && row.page === 'observed_partial').length, pageQueriesObserved: pending.filter(row => row.kind === 'query' && row.page === 'observed_partial').length, capabilities: pending };
}

function queryScenarios(run) {
  return [
    { id: 'queryWorkspace', text: `请查询「${run.name}」测试地块、种植季和待办，只查询不新增`, page: 'index', tools: ['query_tasks', 'query_plots'] },
    { id: 'readRecord', text: `请读取「${run.name}化肥更正」原账金额、已付剩款、版本和保存来源，不修改`, page: 'cost-edit', tools: ['read_record', 'query_costs'] },
    { id: 'queryLedger', text: `请用 query_summary 给出「${run.name}东地」本季账本收支总览，引用原账，不自行逐笔猜合计`, page: 'ledger', tools: ['query_summary', 'query_costs'] },
    { id: 'querySeason', text: `请查询「${run.name}东地」原季播种、品种、收获与实际农事`, page: 'season', tools: ['query_seasons', 'query_logs'] },
    { id: 'queryFinance', text: '请查询本月、今年和全部财务的账面收支、近六个月趋势及资产负债；缺期初或库存价不能当零', page: 'report', tools: ['query_finance'] },
    { id: 'queryStock', text: `请查询「${run.name}尿素」在库量及原流水，以及测试季粮食收获已卖剩余`, page: 'stock', tools: ['query_stock', 'query_stock_movements'] },
    { id: 'queryWeatherKnowledge', text: `请查询「${run.name}东地」11月5日原天气、手工缺测和自动来源，再给小麦参考依据，不改天气`, page: 'season', tools: ['query_weather', 'kb_search'] },
    { id: 'queryAdvisorState', text: `请查询「${run.name}东地」明确保存的记忆，引用来源，不新增记忆`, page: 'advisor-settings', tools: ['memory_search'] },
    { id: 'queryDataAccount', text: '', page: 'mine', dedicated: true }
  ];
}

function orderedQueryScenarios(run) {
  return queryScenarios(run).sort((a, b) => Number(b.id === run.queryActive?.id) - Number(a.id === run.queryActive?.id) || Number(!!b.dedicated) - Number(!!a.dedicated));
}

function missingTerminalDraft(request) {
  return !!request && ['failed', 'timed_out'].includes(request.status)
    || request?.status === 'succeeded' && !(request.result?.actions || []).length && request.result?.interaction?.kind !== 'clarify';
}

function assertQueryReceipt(definition, result, snapshot) {
  assert.equal(result.ok, true, 'query_failed:' + definition.id);
  assert.equal((result.actions || []).length, 0, 'read_only_query_proposed_writes');
  assert.ok(result.stageDurations?.modelCalls > 0, 'query_is_not_real_model');
  const tools = (result.toolTrace || []).map(name => name.split(':').at(-1));
  assert.ok(definition.tools.some(name => tools.includes(name)), 'query_required_tools_missing:' + definition.id);
  const observations = (result.queryEvidence || []).filter(observation => definition.tools.includes(observation.tool));
  assert.ok(observations.length, 'query_provenance_missing:' + definition.id);
  for (const observation of observations) {
    for (const field of ['scope', 'source', 'sourceRefs', 'observedVersions', 'complete', 'truncated', 'warnings']) assert.notEqual(observation[field], undefined, 'query_contract_missing:' + field);
    assert.equal(observation.source, 'cloud', 'query_unexpected_source');
    assert.equal(observation.complete, true, 'query_incomplete');
    for (const ref of observation.observedVersions) assert.equal(ref.version, domain.version(domain.collectionRecord(snapshot, ref.collection, ref.id)), 'query_original_version_mismatch:' + ref.collection + ':' + ref.id);
    if (['query_summary', 'query_finance'].includes(observation.tool)) {
      const scope = require('../cloudfunctions/advisorAgent/scope');
      const filter = observation.tool === 'query_finance' ? { ...(observation.scope.seasonId ? { seasonId: observation.scope.seasonId } : {}), from: observation.scope.from, to: observation.scope.to } : observation.scope.filter;
      const range = { filter, q: observation.scope.q || '' };
      const rows = snapshot.costs.filter(cost => scope.matches(cost, range, snapshot.seasons, snapshot.plots));
      const expected = scope.summary(rows, range, snapshot.seasons, cost => cost.category || cost.cat);
      const actual = observation.summary || observation;
      for (const field of ['income', 'expense', 'net', 'receivable', 'payable']) assert.equal(actual[field], expected[field], 'query_money_mismatch:' + field);
    }
  }
  return observations;
}

async function queryChecks(run, client, admin, save, signal, { only, batch = false } = {}) {
  const runtime = body => evaluate(client, `async function(){const p=getCurrentPages().slice(-1)[0],s=require("utils/store.js");${body}}`);
  const snapshot = async () => {
    const value = {};
    for (const name of COLLECTIONS) value[name] = await runtime('return s.db()[' + JSON.stringify(name) + '];');
    return value;
  };
  const cloudSnapshot = () => {
    const value = { weather: {} };
    for (const collection of COLLECTIONS) {
      const rows = readPages((offset, limit) => admin.query('db.collection(' + JSON.stringify(collection) + ').where({_openid:' + JSON.stringify(run.owner) + '}).orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'), row => row._id);
      if (collection === 'tags') { assert.ok(rows.length <= 1, 'query_tags_conflict'); value.tags = domain.normalizeTags(rows[0]); }
      else if (collection === 'weather') for (const row of rows) (value.weather[row.plotId] ||= {})[row.date] = cloudBusinessRecord(collection, row);
      else value[collection] = rows;
    }
    return value;
  };
  const navigate = async url => {
    await client('automation_runtime_info', ['--action', 'currentPage']);
    await client('automation_navigate', ['--action', 'reLaunch', '--url', url]);
    await waitPage(client, url.split('?')[0].slice(1), signal);
    await client('automation_runtime_info', ['--action', 'currentPage']);
  };
  const tap = selector => client('automation_element_action', ['--action', 'tap', '--selector', selector, '--wait-for-selector', selector]);
  const originalQuery = reqId => admin.query('db.collection("advisorRequests").where({_openid:' + JSON.stringify(run.owner) + ',reqId:' + JSON.stringify(reqId) + '}).limit(1).get()').rows[0];
  const rows = orderedQueryScenarios(run);
  for (const definition of rows) {
    if (only && definition.id !== only) continue;
    if (!batch && run.queryActive?.failedInputHash && run.queryActive.failedInputHash !== inputHash()) {
      (run.queryAttempts ||= []).push({ ...run.queryActive, status: 'failed_on_prior_candidate' });
      run.queryActive = null; save();
    }
    if (run.evidence[definition.id]?.status === 'passed') {
      if (run.queryActive?.id === definition.id) { (run.queryAttempts ||= []).push({ ...run.queryActive, status: 'superseded_by_passed_evidence' }); run.queryActive = null; save(); }
      continue;
    }
    assert.equal((await runtimeIdentity(client)).owner, run.owner, 'query_account_changed');
    if (definition.dedicated) {
      const before = await snapshot();
      await navigate('/pages/mine/mine');
      const local = await runtime('return {owner:require("utils/auth.js").state().openid,pending:s.outbox().length,commands:s.business.pending().length,lifecycle:p.data.accountLifecycle,sync:p.data.sync};');
      const users = admin.query('db.collection("users").where({_openid:' + JSON.stringify(run.owner) + '}).limit(2).get()').rows;
      assert.equal(users.length, 1, 'account_query_cloud_identity_missing');
      assert.equal(users[0].status, local.lifecycle.status); assert.equal(local.owner, run.owner);
      assert.equal(local.pending + local.commands, 0, 'account_query_pending_not_clear');
      assertNoBusinessWrite(before, await snapshot(), (run.created || []).filter(key => key.startsWith('seasons:')).map(key => key.slice(8)));
      run.pageEvidence ||= {}; run.pageEvidence[definition.id] = { pageInteraction: true, pageReadback: true, cloudReadback: true, cancelVerified: true, inputHash: inputHash(), observedAt: new Date().toISOString() };
      run.evidence[definition.id] = { status: 'passed', aiSubmitted: false, dedicated: true, cloudReadback: true, cancelVerified: true };
      save(); console.log(JSON.stringify({ capability: definition.id, pageAndCloud: 'passed', ai: 'not_applicable' })); continue;
    }
    if (run.queryActive && run.queryActive.id !== definition.id) throw new Error('unfinished_original_query:' + run.queryActive.id);
    const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (modelQuotaReached(admin, run.owner, day) && !run.queryActive?.reqId) throw new Error('AI_DAILY_LIMIT_REACHED:original_account_preserved');
    const context = { threadKey: run.threadKey + '_queries', sourcePage: 'acceptance', scopeType: 'ledger' };
    await navigate('/pages/chat/chat?context=' + encodeURIComponent(JSON.stringify(context)));
    if (!run.queryActive) { run.queryActive = { id: definition.id, before: await snapshot(), cloudBefore: cloudSnapshot(), phase: 'input', inputHash: inputHash() }; save(); }
    if (!run.queryActive.reqId) {
      if (!(await runtime('return p.data.typing || !p.data.hasVoice;'))) await tap('.type-toggle');
      await client('automation_element_action', ['--action', 'input', '--selector', '.tin', '--value', definition.text]); await tap('.send');
      const request = await runtime('return p.data.msgs.filter(message=>message.role==="me").slice(-1)[0];');
      assert.ok(request?.reqId, 'query_original_request_missing');
      run.queryActive.reqId = request.reqId; run.reqIds.push(request.reqId); save();
    }
    let request;
    for (let attempt = 0; attempt < 65; attempt++) {
      request = originalQuery(run.queryActive.reqId);
      if (request && request.status !== 'running') break;
      if (signal?.aborted) throw new Error('CANCELLED');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (request && ['failed', 'timed_out'].includes(request.status)) {
      (run.queryAttempts ||= []).push({ ...run.queryActive, status: 'retry_after_terminal_request' });
      run.queryActive = { id: definition.id, before: await snapshot(), cloudBefore: cloudSnapshot(), phase: 'input', inputHash: inputHash() };
      save();
      if (!(await runtime('return p.data.typing || !p.data.hasVoice;'))) await tap('.type-toggle');
      await client('automation_element_action', ['--action', 'input', '--selector', '.tin', '--value', definition.text]); await tap('.send');
      const next = await runtime('return p.data.msgs.filter(message=>message.role==="me").slice(-1)[0];');
      assert.ok(next?.reqId, 'query_original_request_missing');
      run.queryActive.reqId = next.reqId; run.reqIds.push(next.reqId); save();
      for (let attempt = 0; attempt < 65; attempt++) {
        request = originalQuery(run.queryActive.reqId);
        if (request && request.status !== 'running') break;
        if (signal?.aborted) throw new Error('CANCELLED');
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    assert.equal(request?.status, 'succeeded', 'original_query_not_succeeded:' + run.queryActive.reqId);
    let observations;
    try { observations = assertQueryReceipt(definition, request.result, run.queryActive.cloudBefore || run.queryActive.before); }
    catch (error) {
      run.queryActive.failedInputHash = run.queryActive.inputHash || run.inputHash;
      run.queryActive.failure = error.message; save();
      throw error;
    }
    for (const observation of observations) for (const ref of observation.observedVersions) {
      const filter = ref.collection === 'tags' ? {} : ref.collection === 'weather' ? { plotId: ref.id.split('@')[0], date: ref.id.split('@')[1] } : { id: ref.id };
      const records = admin.query('db.collection(' + JSON.stringify(ref.collection) + ').where(' + JSON.stringify({ _openid: run.owner, ...filter }) + ').limit(2).get()').rows;
      assert.equal(records.length, 1); assert.equal(domain.version(cloudBusinessRecord(ref.collection, records[0])), ref.version, 'query_cloud_original_readback_mismatch');
    }
    assertNoBusinessWrite(run.queryActive.before, await snapshot(), run.created.filter(key => key.startsWith('seasons:')).map(key => key.slice(8)));
    const query = ['season', 'cost-edit'].includes(definition.page) ? '?id=' + encodeURIComponent(run.evidence[definition.page === 'season' ? 'season.start' : 'cost.create'].targetRefs[0].id) : '';
    await navigate('/' + routeFor(definition.page) + query);
    const view = await runtime('return {route:p.route,id:p.data.id||p.data.seasonId||""};');
    assert.equal(view.route, routeFor(definition.page));
    run.evidence[definition.id] = { status: 'passed', aiSubmitted: true, modelCalls: request.result.stageDurations.modelCalls, reqId: run.queryActive.reqId, cloudReadback: true, cancelVerified: true, queryEvidenceHash: domain.fingerprint(observations) };
    run.pageEvidence ||= {}; run.pageEvidence[definition.id] = { pageInteraction: true, pageReadback: true, cloudReadback: true, cancelVerified: true, inputHash: inputHash(), observedAt: new Date().toISOString() };
    run.queryActive = null; save(); console.log(JSON.stringify({ capability: definition.id, queryCloudChain: 'passed' }));
  }
}

function scenarios(run) {
  const name = run.name;
  run.taskDate ||= new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  run.taskNextDate ||= new Date(Date.parse(run.taskDate + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const taskMonth = +run.taskDate.slice(5, 7), taskDay = +run.taskDate.slice(8, 10), taskNextMonth = +run.taskNextDate.slice(5, 7), taskNextDay = +run.taskNextDate.slice(8, 10);
  const logStockTarget = run.before?.tags?.logStock === false;
  const scenario = (id, text, page, collection, expect, aliases = []) => ({ id, text, page, collection, expect, aliases });
  return [
    scenario('plot.create', `请拟新建地块「${name}东地」12亩，先让我核对`, 'plot-edit', 'plots', row => row.name === name + '东地' && row.area === 12),
    scenario('plot.update', `请拟把「${name}东地」面积改成14亩，名称不变`, 'plot-edit', 'plots', row => row.area === 14),
    scenario('season.start', `请拟给「${name}东地」开一季小麦，2026年11月1日播种，品种云测麦`, 'season', 'seasons', row => row.crop === 'wheat' && row.sowDate === '2026-11-01', ['season.create']),
    scenario('season.update', `请拟把「${name}东地」这季品种改为云测麦2，其他不变`, 'season', 'seasons', row => row.variety === '云测麦2', ['season.variety']),
    scenario('stage.calibrate', `「${name}东地」这季小麦11月10日实际已出苗，请拟校准到出苗期`, 'season', 'seasons', row => !!row.stageCalib),
    scenario('cost.create', `请拟11月10日「${name}东地」本季化肥支出100元，备注「${name}化肥」，往来方「${name}农资」，还未付款`, 'cost-edit', 'costs', row => domain.totalCents(row) === 10000 && domain.remainingCents(row) === 10000),
    scenario('cost.update', `请拟把「${name}化肥」100元支出的备注改为「${name}化肥更正」，金额不变`, 'cost-edit', 'costs', row => row.note === name + '化肥更正' && domain.totalCents(row) === 10000),
    scenario('debt.settle', `请拟给「${name}化肥更正」这笔100元未付账11月10日先付40元，剩余60元未付`, 'cost-edit', 'costs', row => domain.paidCents(row) === 4000 && domain.remainingCents(row) === 6000),
    scenario('configuration.apply', `请拟把农事联动库存${logStockTarget ? '打开' : '关闭'}，库存已初始化；只修改这两个偏好，不改其他设置`, 'stock', 'tags', row => row.logStock === logStockTarget && row.stockInit === true),
    scenario('stock.item.create', `请拟新增库存品项「${name}尿素」，单位袋，暂不入库`, 'stock', 'tags', row => row.stock.some(item => item.name === name + '尿素')),
    scenario('stock.initialize', `请拟「${name}尿素」2026年11月1日期初10袋，只记录数量，单价未知`, 'stock', 'tags', row => row.stock.some(item => item.name === name + '尿素' && Number(item.onHand) === 10)),
    scenario('stock.item.update', `「${name}尿素」低于2袋时提醒我补货，请拟修改库存预警，其他不变`, 'stock', 'tags', row => row.stock.some(item => item.name === name + '尿素' && Number(item.warnAt) === 2)),
    scenario('stock.move', `请拟「${name}尿素」11月2日出库1袋，实际扣库存，不记费用`, 'stock', 'tags', row => row.stock.some(item => item.name === name + '尿素' && Number(item.onHand) === 9), ['stock.adjust']),
    scenario('stock.movement.update', `请拟把「${name}尿素」11月2日出库1袋那条流水日期改为11月3日、单价20元，原因录错价，数量不能再次扣`, 'stock', 'tags', row => row.stock.some(item => item.name === name + '尿素' && Number(item.onHand) === 9) && row.stockMoves.some(item => item.occurredOn === '2026-11-03' && String(item.unitCostDecimal) === '20')),
    scenario('log.create', `请拟11月4日「${name}东地」本季施肥，总共用「${name}尿素」2袋，明确实际扣库存，不新增费用`, 'log-edit', 'logs', row => (row.stockApplied || []).some(item => Number(item.consumedDecimal) === 2)),
    scenario('log.update', `请拟把「${name}东地」11月4日施肥农事备注改为「${name}农事更正」，其他不动`, 'log-edit', 'logs', row => row.text === name + '农事更正'),
    scenario('log.correctAppliedUsage', `「${name}东地」11月4日施肥原扣「${name}尿素」2袋，实际只用1袋，请拟更正原扣量，不新建农事`, 'log-edit', 'logs', row => (row.stockApplied || []).some(item => Number(item.consumedDecimal) === 1)),
    scenario('task.create', `请拟${taskMonth}月${taskDay}日给「${name}东地」浇地待办，标题「${name}浇地」`, 'task', 'tasks', row => row.title === name + '浇地' && row.status === 'open'),
    scenario('task.update', `请拟把「${name}浇地」待办改到${taskNextMonth}月${taskNextDay}日`, 'task', 'tasks', row => row.dueStart === run.taskNextDate),
    scenario('task.complete', `「${name}浇地」待办已经做完，请拟标记完成，不新增农事`, 'task', 'tasks', row => row.status === 'done'),
    scenario('task.reopen', `「${name}浇地」待办误标完成，请拟重新放回待办`, 'task', 'tasks', row => row.status === 'open'),
    scenario('task.dismiss', `「${name}浇地」待办本轮不做，原因天气不合适，请拟忽略这条待办，不记成农事`, 'task', 'tasks', row => row.status === 'dismissed'),
    scenario('harvest.upsert', `请拟登记「${name}东地」本季11月10日收获1000斤，只登记收获，不记收入`, 'season', 'seasons', row => Number(row.yieldJin) === 1000 && row.status === 'done', ['season.harvest']),
    scenario('grainSale.create', `请用售粮专用草稿拟「${name}东地」本季11月10日卖粮100斤共400元，备注「${name}售粮」，买方「${name}粮站」，款未收，不再登记收获`, 'cost-edit', 'costs', row => domain.totalCents(row) === 40000 && domain.grainQuantity(row, domain.activeAllocations(row)[0]?.seasonId).quantity === 100, ['cost.create']),
    scenario('grainSale.update', `请用售粮专用草稿拟把「${name}售粮」100斤400元收入备注改为「${name}售粮更正」，金额数量不动`, 'cost-edit', 'costs', row => row.note === name + '售粮更正' && domain.grainQuantity(row, domain.activeAllocations(row)[0]?.seasonId).quantity === 100, ['cost.update']),
    scenario('budget.set', `请拟给「${name}东地」刚收获的原季设总预算1000元，不修改任何账目`, 'budget', 'seasons', row => row.budget && row.budget.total === 1000),
    scenario('accounts.update', `请拟新增资金账户「${name}现金」，期初2026年1月1日100元，其他账户全部保留`, 'funds', 'tags', row => row.accounts.some(item => item.name === name + '现金' && item.openingCents === 10000)),
    scenario('recurring.create', `请拟新建周期规则「${name}地租」，每月1日土地租金支出100元，从2026年11月1日起，只建规则不入账`, 'recurring', 'tags', row => row.recurring.some(item => item.name === name + '地租')),
    scenario('recurring.update', `请拟把「${name}地租」规则改为每月2日，金额100元不变`, 'recurring', 'tags', row => row.recurring.some(item => item.name === name + '地租' && Number(item.day) === 2)),
    scenario('recurring.toggle', `请拟暂停「${name}地租」周期规则，不删除原账`, 'recurring', 'tags', row => row.recurring.some(item => item.name === name + '地租' && item.enabled === false)),
    scenario('recurring.recordOccurrence', `请拟补记「${name}地租」2026年11月2日这期100元支出，归属「${name}东地」原季。当前尚未记过期次，规则已改每月2日；暂停提醒不影响明确补这期`, 'cost-edit', 'costs', row => domain.totalCents(row) === 10000 && row.recurringDate === '2026-11-02' && !!row.occurrenceKey),
    scenario('memory.create', `请给「${name}东地」保存地块范围的明确记忆，文字逐字为「${name}东地雨后及时排水」，不追加建议，先拟草稿让我确认`, 'advisor-settings', 'memory', row => (row.text || '') === name + '东地雨后及时排水' && !!row.plotId, ['memory.add']),
    scenario('memory.update', `请拟把「${name}东地雨后及时排水」这条记忆改成「${name}东地雨后第二天检查排水」`, 'advisor-settings', 'memory', row => (row.text || '') === name + '东地雨后第二天检查排水'),
    scenario('weather.correct', `请拟改正「${name}东地」11月5日天气，气温零下5度、雨量未知、风速2米每秒，其他日期不动`, 'season', 'weather', row => row.t === -5 && row.p === null && row.wind === 2, ['weather.set']),
    scenario('weather.reset', `请拟把「${name}东地」11月5日气温恢复自动来源，只恢复气温，雨量和风不变`, 'season', 'weather', row => !Object.hasOwn(row.manualOverlay || {}, 't') && row.p === null && row.wind === 2),
    scenario('cost.remove', `请拟把「${name}化肥更正」100元原账移入回收站，不永久删除`, 'trash', 'costs', row => !!row.deletedAt),
    scenario('recycle.restore', `请拟恢复回收站里的「${name}化肥更正」100元账，仍保留已付40元`, 'cost-edit', 'costs', row => !row.deletedAt && domain.paidCents(row) === 4000),
    scenario('log.remove', `请拟把「${name}东地」11月4日「${name}农事更正」农事移入回收站，不恢复库存`, 'trash', 'logs', row => !!row.deletedAt),
    scenario('memory.forget', `请拟忘掉「${name}东地雨后第二天检查排水」这条记忆，不动账目和农事`, 'advisor-settings', 'memory', row => !row || !!row.deletedAt, ['memory.remove']),
    scenario('stock.item.remove', `请拟把「${name}尿素」移出库存品项，保留历史农事及流水`, 'stock', 'tags', row => !row.stock.some(item => item.name === name + '尿素')),
    scenario('recurring.remove', `请拟删除「${name}地租」周期规则，已记账保留`, 'recurring', 'tags', row => row.recurring.some(item => item.name === name + '地租' && item.deletedAt)),
    scenario('plot.locate', `请给「${name}东地」补地图位置，带我到地图选点，不能猜坐标`, 'plot-edit', 'plots', row => row.locationSource === 'user_selected'),
    scenario('season.remove', `请拟把「${name}东地」已收获原季移入回收站，真实交易保留`, 'trash', 'seasons', row => !!row.deletedAt),
    scenario('season.restore', `请拟恢复回收站里「${name}东地」原季及该季份额，不改其他季`, 'season', 'seasons', row => !row.deletedAt),
    { ...scenario('season.purge', `带我核对后彻底删除回收站里「${name}东地」原季，真实交易保留`, 'trash', 'seasons', row => !row), dedicated: true, prepare: 'deleteTestSeasonAgain' },
    { ...scenario('recycle.purge', `带我核对后彻底删除本轮「${name}农事更正」原农事，库存历史保留`, 'trash', 'logs', row => !row), dedicated: true },
    { ...scenario('recycle.empty', '带我核对后清空本轮唯一runId标记的测试回收站对象，其他用户记录不动', 'trash', 'costs', row => !row), dedicated: true, prepare: 'isolatedDeletedTargets' },
    { ...scenario('recurring.releaseOccurrence', `带我核对后释放「${name}地租」已经永久删除原账的2026年11月期次，只释放这期`, 'recurring', 'tags', row => row.recurring.some(rule => (rule.occurrences || []).some(item => item.releasedAt))), dedicated: true, prepare: 'deleteTestOccurrence' },
    { ...scenario('profile.update', '', 'profile-setup', 'users', row => !!row), dedicated: true, nonAi: true },
    { ...scenario('plot.remove', `带我核对后永久删除「${name}东地」，只影响本轮测试对象`, 'plot-edit', 'plots', row => !row), dedicated: true }
  ];
}

function safeChanges(changes, existing, created, originalTags = null) {
  for (const change of changes) {
    if (change.collection === 'tags') {
      if (originalTags) for (const field of ['stock', 'stockMoves', 'accounts', 'recurring', 'templates']) {
        for (const original of originalTags[field] || []) {
          const id = original.id || original.key;
          const next = (change.next[field] || []).find(row => (row.id || row.key) === id);
          if (!next || domain.version(original) !== domain.version(next)) throw new Error('REFUSE_EXISTING_TAG_RECORD:' + field + ':' + id);
        }
      }
      continue;
    }
    const key = change.collection + ':' + change.id;
    if (existing.has(key) && !created.has(key)) throw new Error('REFUSE_EXISTING_USER_RECORD:' + key);
  }
}

function assertNoBusinessWrite(before, after, createdSeasons = [], verifiedApiRefreshes = []) {
  const normalizedBefore = { ...before, ...(before.weather ? { weather: JSON.parse(JSON.stringify(before.weather)) } : {}) };
  for (const ref of verifiedApiRefreshes) {
    const previous = domain.collectionRecord(before, 'weather', ref.id), next = domain.collectionRecord(after, 'weather', ref.id);
    assert.ok(next && next.src === 'api' && (!previous || previous.src === 'api'), 'unverified_manual_weather_change');
    assert.equal(domain.version(next), ref.version, 'unverified_api_weather_change');
    const split = ref.id.indexOf('@');
    (normalizedBefore.weather[ref.id.slice(0, split)] ||= {})[ref.id.slice(split + 1)] = next;
  }
  const stable = snapshot => COLLECTIONS.map(name => name === 'tasks' ? (snapshot.tasks || []).filter(row => !(createdSeasons.includes(row.seasonId) && ['stage', 'record', 'weather'].includes(row.source))) : name === 'weather' && snapshot.weather ? Object.fromEntries(Object.entries(snapshot.weather).filter(([, days]) => Object.keys(days || {}).length)) : snapshot[name]);
  assert.equal(domain.fingerprint(stable(normalizedBefore)), domain.fingerprint(stable(after)), 'pre_confirm_business_write');
}

async function cleanup(run, client, admin) {
  const runtime = body => evaluate(client, `async function(){const s=require("utils/store.js");${body}}`);
  assert.equal((await runtimeIdentity(client)).owner, run.owner, 'cleanup_account_changed');
  assert.ok(!run.active && !run.pageActive && !run.queryActive, 'cleanup_unfinished_original_task');
  assert.equal((await runtimeIdentity(client)).pending + (await runtimeIdentity(client)).commands, 0, 'cleanup_pending_operations');
  const created = new Set(run.created || []);
  for (const change of run.active?.changes || []) if (!change.previous && change.collection !== 'tags') created.add(change.collection + ':' + change.id);
  const commandIds = new Set(Object.values(run.evidence || {}).map(row => row.commandId).filter(Boolean).concat(run.pageCommandIds || []));
  const journal = await runtime('return (s.db()._commandJournal||[]).filter(entry=>' + JSON.stringify(run.reqIds) + '.includes(entry.command.requestId)||' + JSON.stringify([...commandIds]) + '.includes(entry.command.commandId));');
  for (const entry of journal) if (run.reqIds.includes(entry.command.requestId) || run.active?.card?.actionId === entry.command.actionId) commandIds.add(entry.command.commandId);
  const queryRows = (collection, filter) => readPages((offset, limit) => admin.query('db.collection(' + JSON.stringify(collection) + ').where(' + JSON.stringify({ _openid: run.owner, ...filter }) + ').orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'), row => row._id);
  const remove = (collection, row) => {
    assert.equal(row._openid, run.owner);
    const fresh = queryRows(collection, { _id: row._id })[0];
    if (!fresh) return;
    assert.equal(domain.version(fresh), domain.version(row), 'cleanup_record_changed');
    const filter = { _id: row._id, _openid: run.owner, ...(row.updatedAt !== undefined ? { updatedAt: row.updatedAt } : {}) };
    admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection(' + JSON.stringify(collection) + ').where(' + JSON.stringify(filter) + ').remove()' });
    assert.equal(queryRows(collection, { _id: row._id }).length, 0, 'cleanup_conditional_delete_not_applied');
  };
  for (const collection of COLLECTIONS.filter(name => !['tags', 'weather'].includes(name))) {
    const local = await runtime('return s.db()[' + JSON.stringify(collection) + '];');
    for (const original of run.before[collection] || []) {
      assert.equal(domain.version(local.find(row => row.id === original.id)), domain.version(original), 'cleanup_original_local_changed:' + collection + ':' + original.id);
      assert.equal(domain.version(queryRows(collection, { id: original.id })[0]), domain.version(original), 'cleanup_original_cloud_changed:' + collection + ':' + original.id);
    }
  }
  for (const key of created) {
    const separator = key.indexOf(':'), collection = key.slice(0, separator), id = key.slice(separator + 1);
    const filter = collection === 'weather' ? { plotId: id.split('@')[0], date: id.split('@')[1] } : { id };
    for (const row of queryRows(collection, filter)) remove(collection, row);
    assert.equal(queryRows(collection, filter).length, 0, 'cleanup_record_remains:' + key);
  }
  const createdSeasons = [...created].filter(key => key.startsWith('seasons:')).map(key => key.slice(8));
  for (const seasonId of createdSeasons) for (const collection of ['tasks', 'logs']) {
    for (const row of queryRows(collection, { seasonId })) {
      assert.ok(!(run.before[collection] || []).some(original => original.id === row.id), 'cleanup_original_record');
      created.add(collection + ':' + row.id); remove(collection, row);
    }
  }
  for (const plotId of [...created].filter(key => key.startsWith('plots:')).map(key => key.slice(6))) {
    for (const row of queryRows('weather', { plotId })) remove('weather', row);
  }
  if (Object.values(run.evidence).some(row => row.targetRefs?.some(target => target.collection === 'tags')) || run.active?.changes?.some(change => change.collection === 'tags')) {
    const currentTags = queryRows('tags', {})[0];
    const knownVersions = journal.filter(entry => commandIds.has(entry.command.commandId)).flatMap(entry => entry.changes || []).filter(change => change.collection === 'tags').map(change => domain.version(change.next));
    if (currentTags) {
      const localTags = await runtime('return s.db().tags;');
      assert.equal(domain.version(currentTags), domain.version(localTags), 'cleanup_tags_cloud_local_disagree');
      safeChanges([{ collection: 'tags', next: localTags }], new Set(), new Set(), run.before.tags);
      if (knownVersions.length) assert.ok(knownVersions.includes(domain.version(currentTags)), 'cleanup_tags_changed_by_other_writer');
    }
    if (run.beforeCloudTags) {
      const original = { ...run.beforeCloudTags }; delete original._id;
      assert.ok(currentTags, 'cleanup_original_tags_missing');
      admin.wx('/tcb/databaseupdate', { env: admin.env, query: 'db.collection("tags").where(' + JSON.stringify({ _id: currentTags._id, _openid: run.owner, updatedAt: currentTags.updatedAt }) + ').update({data:' + JSON.stringify(original) + '})' });
      assert.equal(domain.version(queryRows('tags', {})[0]), domain.version(run.beforeCloudTags), 'cleanup_tags_not_restored');
    } else if (currentTags) remove('tags', currentTags);
  }
  for (const reqId of run.reqIds) for (const collection of ['advisorRequests', 'advisorActions', 'advisorProgress', 'userEvents']) {
    for (const row of queryRows(collection, { reqId })) remove(collection, row);
  }
  const threadKeys = [run.threadKey, run.threadKey + '_queries'];
  for (const collection of ['advisorMessages', 'advisorThreads']) for (const threadKey of threadKeys) for (const row of queryRows(collection, { threadKey })) remove(collection, row);
  for (const commandId of commandIds) for (const row of queryRows('config', { commandId })) remove('config', row);
  await runtime(`const created=new Set(${JSON.stringify([...created])}),commandIds=new Set(${JSON.stringify([...commandIds])}),reqIds=new Set(${JSON.stringify(run.reqIds)}),threadKeys=new Set(${JSON.stringify(threadKeys)});s.updateSync(data=>{for(const name of ${JSON.stringify(COLLECTIONS.filter(name => !['tags', 'weather'].includes(name)))})data[name]=(data[name]||[]).filter(row=>!created.has(name+":"+row.id));for(const plotId of ${JSON.stringify([...created].filter(key => key.startsWith('plots:')).map(key => key.slice(6)))})delete data.weather[plotId];data.tags=${JSON.stringify(run.before.tags)};data._outbox=(data._outbox||[]).filter(entry=>!created.has(entry.col+":"+entry.id));data._commandJournal=(data._commandJournal||[]).filter(entry=>!commandIds.has(entry.command.commandId));return true;});const key=require("utils/chatlog.js").PREFIX+${JSON.stringify(run.owner)},pack=wx.getStorageSync(key);if(pack){for(const threadKey of threadKeys){delete pack.threads[threadKey];if(pack.drafts)delete pack.drafts[threadKey];}for(const [actionId,receipt]of Object.entries(pack.actions||{}))if(reqIds.has(actionId.split(":")[0])||commandIds.has(receipt.commandId))delete pack.actions[actionId];pack.outbox=(pack.outbox||[]).filter(entry=>!threadKeys.has(entry.threadKey)&&!reqIds.has(entry.reqId)&&!reqIds.has(String(entry.actionId||"").split(":")[0]));wx.setStorageSync(key,pack);}const eventKey="guyuji_activity_pending_v2_"+${JSON.stringify(run.owner)};wx.setStorageSync(eventKey,(wx.getStorageSync(eventKey)||[]).filter(event=>!reqIds.has(event.reqId)));return true;`);
  const after = await runtimeIdentity(client);
  assert.equal(after.original, run.original, 'cleanup_original_business_not_restored');
  assert.equal(after.pending + after.commands, 0, 'cleanup_outbox_not_clean');
  run.cleaned = true;
  for (const row of Object.values(run.evidence)) row.cleanupVerified = true;
  run.cleanup = { originalRestored: true, createdRemoved: created.size, commandIdsRemoved: commandIds.size, observedAt: new Date().toISOString() };
  return run.cleanup;
}

async function pageChecks(run, client, admin, save, { only } = {}) {
  const runtime = body => evaluate(client, `async function(){const p=getCurrentPages().slice(-1)[0],s=require("utils/store.js");${body}}`);
  const navigate = async url => {
    await client('automation_runtime_info', ['--action', 'currentPage']);
    await client('automation_navigate', ['--action', 'reLaunch', '--url', url]);
    await waitPage(client, url.split('?')[0].slice(1));
    await client('automation_runtime_info', ['--action', 'currentPage']);
  };
  const tap = selector => client('automation_element_action', ['--action', 'tap', '--selector', selector, '--wait-for-selector', selector]);
  const input = (selector, value) => client('automation_element_action', ['--action', 'input', '--selector', selector, '--value', value]);
  const query = id => '?id=' + encodeURIComponent(id);
  const target = (id, collection) => run.evidence[id]?.targetRefs.find(ref => ref.collection === collection)?.id;
  const begin = async (id, url) => {
    await navigate(url);
    if (run.pageActive) {
      const issued = await runtime('return (s.db()._commandJournal||[]).filter(entry=>!' + JSON.stringify(run.pageActive.priorCommands) + '.includes(entry.command.commandId)).map(entry=>entry.command.commandId);');
      assert.equal(issued.length, 0, 'recover_original_page_command_before_resubmit');
      (run.pageAttempts ||= []).push({ ...run.pageActive, status: 'interrupted_before_write' });
    }
    const before = {};
    for (const collection of COLLECTIONS) before[collection] = await runtime('return s.db()[' + JSON.stringify(collection) + '];');
    run.pageActive = { id, priorCommands: await runtime('return (s.db()._commandJournal||[]).map(entry=>entry.command.commandId);'), before }; save();
  };
  const unchanged = async () => {
    const after = {};
    for (const collection of COLLECTIONS) after[collection] = await runtime('return s.db()[' + JSON.stringify(collection) + '];');
    const issued = await runtime('return (s.db()._commandJournal||[]).filter(entry=>!' + JSON.stringify(run.pageActive.priorCommands) + '.includes(entry.command.commandId)).length;');
    assert.equal(issued, 0, 'cancel_issued_business_command');
    const apiRefreshes = domain.changesBetween(run.pageActive.before, after).filter(change => change.collection === 'weather' && change.next?.src === 'api' && (!change.previous || change.previous.src === 'api')).map(change => {
      const split = change.id.indexOf('@');
      const rows = admin.query('db.collection("weather").where(' + JSON.stringify({ _openid: run.owner, plotId: change.id.slice(0, split), date: change.id.slice(split + 1) }) + ').limit(2).get()').rows;
      assert.equal(rows.length, 1, 'cancel_api_refresh_not_cloud_verified');
      return { id: change.id, version: domain.version(cloudBusinessRecord('weather', rows[0])) };
    });
    assertNoBusinessWrite(run.pageActive.before, after, (run.created || []).filter(key => key.startsWith('seasons:')).map(key => key.slice(8)), apiRefreshes);
  };
  const finish = async (id, collection, expect, commandType = id) => {
    await runtime('await require("utils/sync.js").flush();return true;');
    const recent = await runtime('return (s.db()._commandJournal||[]).slice(-1).map(entry=>Object.assign({},entry,{changes:(entry.changes||[]).map(change=>({collection:change.collection,id:change.id,previous:change.previous?{id:change.previous.id}:null,next:change.next}))}));');
    const entries = recent.filter(entry => !run.pageActive.priorCommands.includes(entry.command.commandId));
    const entry = entries.find(entry => entry.command.commandType === commandType || (entry.command.operations || []).some(operation => operation.commandType === commandType));
    assert.ok(entry, 'page_did_not_issue_command:' + id);
    assert.equal(entry.status, 'cloudApplied', 'page_command_not_cloud_applied:' + id);
    const change = entry.changes.find(change => change.collection === collection);
    assert.ok(change, 'page_target_missing:' + id);
    const rows = admin.query('db.collection(' + JSON.stringify(collection) + ').where({_openid:' + JSON.stringify(run.owner) + (collection === 'tags' ? '' : ',id:' + JSON.stringify(change.id)) + '}).limit(2).get()').rows;
    assert.equal(rows.length, change.next ? 1 : 0, 'page_cloud_record_count');
    if (change.next) { assert.equal(domain.version(rows[0]), domain.version(change.next), 'page_cloud_readback_mismatch'); assert.ok(expect(rows[0]), 'page_semantic_assertion'); }
    run.pageActive.applied = { entry, change, id, collection, commandType }; save();
    safeChanges(entry.changes, new Set(COLLECTIONS.filter(name => !['tags', 'weather'].includes(name)).flatMap(name => (run.before[name] || []).map(row => name + ':' + row.id))), new Set(run.created), run.before.tags);
    for (const changed of entry.changes) {
      if (!changed.previous && changed.next && changed.collection !== 'tags') run.created = [...new Set(run.created.concat(changed.collection + ':' + changed.id))];
    }
    run.pageCommandIds = [...new Set([...(run.pageCommandIds || []), entry.command.commandId])];
    run.pageEvidence = run.pageEvidence || {};
    const routes = { plots: 'plot-edit', seasons: id === 'budget.set' ? 'budget' : 'season', costs: 'cost-edit', logs: 'log-edit', tasks: 'task', tags: id.startsWith('recurring.') ? 'recurring' : id === 'accounts.update' ? 'funds' : 'stock' };
    const route = routes[collection];
    const routeQuery = collection === 'tags' ? '' : id === 'budget.set' ? '?seasonId=' + encodeURIComponent(change.id) : '?id=' + encodeURIComponent(change.id);
    await navigate('/' + routeFor(route) + routeQuery);
    const readback = await runtime('return s.db()[' + JSON.stringify(collection) + '];');
    const local = collection === 'tags' ? readback : readback.find(row => row.id === change.id);
    assert.equal(domain.version(local), domain.version(change.next), 'page_reload_record_mismatch');
    run.pageEvidence[id] = { pageInteraction: true, pageReadback: true, cloudReadback: true, cancelVerified: true, commandId: entry.command.commandId, targetRefs: entry.receipt.targetVersions, inputHash: inputHash(), observedAt: new Date().toISOString() };
    run.pageActive = null; save(); console.log(JSON.stringify({ capability: id, pageWrite: 'cloudApplied', cancel: 'passed' }));
    return change.id;
  };
  const plot = target('plot.create', 'plots'), season = target('season.start', 'seasons'), cost = target('cost.create', 'costs'), log = target('log.create', 'logs');
  run.pageEvidence = run.pageEvidence || {};
  if (run.pageActive) {
    const recent = await runtime('return (s.db()._commandJournal||[]).slice(-1).map(entry=>Object.assign({},entry,{changes:(entry.changes||[]).map(change=>({collection:change.collection,id:change.id,previous:change.previous?{id:change.previous.id}:null,next:change.next}))}));');
    const entries = recent.filter(entry => !run.pageActive.priorCommands.includes(entry.command.commandId));
    if (entries.length) {
      const id = run.pageActive.id;
      assert.equal(entries.length, 1, 'page_recovery_multiple_commands');
      if (['cost.create', 'grainSale.create', 'grainSale.update'].includes(id)) {
        const sale = id.startsWith('grainSale.'), amount = sale ? 2000 : 5000;
        const note = run.name + (id === 'grainSale.update' ? '售粮更正' : sale ? '售粮' : '费用');
        const recordId = await finish(id, 'costs', row => row.note === note && domain.totalCents(row) === amount && (!sale || domain.grainQuantity(row, run.pageSeasonId).quantity === 10), id === 'grainSale.update' ? 'cost.update' : 'cost.create');
        if (sale) run.pageSaleId = recordId; else run.pageCostId = recordId;
        save();
      } else if (id === 'stock.movement.update') {
        assert.equal(entries[0].command.commandType, id, 'page_recovery_command_mismatch');
        const payload = entries[0].command.payload;
        await finish(id, 'tags', row => row.stockMoves.some(item => item.id === payload.eventId && String(item.unitCostDecimal) === '21'));
      } else if (id === 'recurring.toggle') {
        const payload = entries[0].command.payload;
        await finish(id, 'tags', row => row.recurring.some(item => item.id === payload.ruleId && item.enabled === false), 'recurring.update');
      } else if (id === 'log.update') {
        await finish(id, 'logs', row => row.text === run.name + '巡田更正');
      } else if (run.pageActive.applied) {
        const { collection, commandType, change } = run.pageActive.applied;
        await finish(id, collection, row => domain.version(row) === domain.version(change.next), commandType);
      } else throw new Error('page_recovery_requires_original_semantic_assertion:' + id);
    }
  }
  if (only === 'stock' || only === 'all') {
    if (run.pageActive && run.pageActive.id !== 'stock.item.create' && run.pageActive.id !== 'stock.initialize') {
      (run.pageAttempts ||= []).push({ ...run.pageActive, status: 'paused_before_write', reason: 'native_keypad_unavailable' }); run.pageActive = null; save();
    }
    if (!run.pageEvidence['stock.item.create']) {
      // 「新增品项」并入入库弹层：先打开入库，再打开「只建品项」开关（保留 new-stock-item 作为验收选择器）
      await begin('stock.item.create', '/subpackages/finance/stock/stock');
      await tap('.stock-fixed-bar .primary'); await tap('.new-stock-item'); await input('input[data-k="name"]', run.name + '农资');
      await tap('.sh-close'); await unchanged();
      await tap('.stock-fixed-bar .primary'); await tap('.new-stock-item'); await input('input[data-k="name"]', run.name + '农资'); await tap('.save-stock-move');
      await finish('stock.item.create', 'tags', row => row.stock.some(item => item.name === run.name + '农资') && !row.stockMoves.some(item => item.name === run.name + '农资'));
    }
    if (!run.pageEvidence['stock.initialize']) {
      await begin('stock.initialize', '/subpackages/finance/stock/stock');
      const open = '.flow[data-n="' + run.name + '农资"]';
      await tap(open); await tap('.initialize-stock-item'); await input('input[data-k="qty"]', '5'); await tap('.sh-close'); await unchanged();
      await tap(open); await tap('.initialize-stock-item'); await input('input[data-k="qty"]', '5'); await tap('.save-stock-move');
      await finish('stock.initialize', 'tags', row => row.stock.some(item => item.name === run.name + '农资' && Number(item.onHand) === 5 && item.openingOn));
    }
    if (only === 'stock') return run;
  }
  if (!run.pageEvidence['plot.create']) {
    await begin('plot.create', '/subpackages/plot/edit');
    await input('#plot-name', run.name + '西地'); await input('#plot-area', '3');
    await navigate('/pages/index/index'); await unchanged();
    await navigate('/subpackages/plot/edit'); await input('#plot-name', run.name + '西地'); await input('#plot-area', '3'); await tap('#plot-save');
    run.pagePlotId = await finish('plot.create', 'plots', row => row.name === run.name + '西地' && row.area === 3); save();
  }
  if (!run.pageEvidence['season.start']) {
    const url = '/pages/season-new/season-new?plotId=' + encodeURIComponent(run.pagePlotId);
    await begin('season.start', url); await input('.field .input', run.name + '麦');
    await navigate('/pages/index/index'); await unchanged();
    await navigate(url); await input('.field .input', run.name + '麦'); await tap('.fixed-bar .btn');
    run.pageSeasonId = await finish('season.start', 'seasons', row => row.plotId === run.pagePlotId && row.variety === run.name + '麦' && row.status === 'growing'); save();
  }
  if (!run.pageEvidence['log.create']) {
    const url = '/pages/log-edit/log-edit?seasonId=' + encodeURIComponent(run.pageSeasonId);
    await begin('log.create', url); await tap('.tile[data-o="巡田"]'); await input('textarea', run.name + '巡田');
    await navigate('/pages/index/index'); await unchanged();
    await navigate(url); await tap('.tile[data-o="巡田"]'); await input('textarea', run.name + '巡田'); await tap('.save-log');
    run.pageLogId = await finish('log.create', 'logs', row => row.seasonId === run.pageSeasonId && row.text === run.name + '巡田'); save();
  }
  if (!run.pageEvidence['harvest.upsert']) {
    const url = '/pages/harvest/harvest?id=' + encodeURIComponent(run.pageSeasonId);
    await begin('harvest.upsert', url); await input('.input-unit .input', '300');
    await navigate('/pages/index/index'); await unchanged();
    await navigate(url); await input('.input-unit .input', '300'); await tap('.fixed-bar .btn');
    await finish('harvest.upsert', 'seasons', row => row.id === run.pageSeasonId && row.status === 'done' && Number(row.yieldJin) === 300);
  }
  for (const id of ['cost.create', 'grainSale.create', 'grainSale.update']) {
    if (run.pageEvidence[id]) continue;
    const sale = id.startsWith('grainSale.'), update = id.endsWith('update'), amount = sale ? 20 : 50;
    const note = run.name + (update ? '售粮更正' : sale ? '售粮' : '费用');
    const url = '/pages/cost-edit/cost-edit' + (update ? query(run.pageSaleId) : '?seasonId=' + encodeURIComponent(run.pageSeasonId) + (sale ? '&dir=in&cat=grain' : '&cat=agri'));
    if (run.pageActive?.id !== id || !run.pageActive.nativePhase) {
      await begin(id, url); run.pageActive.nativePhase = 'cancelInput'; save();
    }
    await waitPage(client, 'pages/cost-edit/cost-edit');
    if (['cancelInput', 'saveInput', 'saving'].includes(run.pageActive.nativePhase)) {
      await tap('.mode[data-m="fixed"]');
      if (run.pageActive.nativePhase !== 'saving') await enterKeypadAmount(amount);
      const observed = await runtime('return {total:p.data.total,kpExpr:p.data.kpExpr};');
      assert.equal(observed.total, amount, 'native_keypad_amount_mismatch:' + id);
      await input('.inline-in', run.pageActive.nativePhase === 'cancelInput' ? run.name + '取消费用' : note);
      if (sale) await input('.sold input.input', '10');
      if (run.pageActive.nativePhase === 'cancelInput') {
        await navigate('/pages/index/index'); await unchanged();
        run.pageActive.nativePhase = 'saveInput'; save();
        await navigate(url);
        await waitPage(client, 'pages/cost-edit/cost-edit');
        await tap('.mode[data-m="fixed"]'); await enterKeypadAmount(amount);
        assert.equal(await runtime('return p.data.total;'), amount, 'native_keypad_save_amount_mismatch:' + id);
        await input('.inline-in', note); if (sale) await input('.sold input.input', '10');
      }
      run.pageActive.nativePhase = 'saving';
      run.pageActive.nativePending = { action: 'press_done', expectedAmount: amount }; save();
      await tapKeypadDone();
      const recordId = await finish(id, 'costs', row => row.note === note && domain.totalCents(row) === amount * 100 && (!sale || domain.grainQuantity(row, run.pageSeasonId).quantity === 10), id === 'grainSale.update' ? 'cost.update' : 'cost.create');
      if (sale) run.pageSaleId = recordId; else run.pageCostId = recordId;
      save(); continue;
    }
    throw new Error('NATIVE_KEYPAD_RECOVERY_REQUIRED:' + id);
  }
  if (!run.pageEvidence['plot.update']) {
    await begin('plot.update', '/subpackages/plot/edit' + query(plot));
    await input('#plot-name', run.name + '东地更名');
    await navigate('/pages/index/index'); await unchanged();
    await navigate('/subpackages/plot/edit' + query(plot));
    await input('#plot-name', run.name + '东地更名'); await tap('#plot-save');
    await finish('plot.update', 'plots', row => row.name === run.name + '东地更名');
  }
  if (!run.pageEvidence['cost.update']) {
    await begin('cost.update', '/pages/cost-edit/cost-edit' + query(cost));
    await input('.inline-in', run.name + '取消更正'); await navigate('/pages/index/index'); await unchanged();
    await navigate('/pages/cost-edit/cost-edit' + query(cost)); await input('.inline-in', run.name + '账目更正'); await tapKeypadDone();
    await finish('cost.update', 'costs', row => row.note === run.name + '账目更正');
  }
  if (!run.pageEvidence['budget.set']) {
    await begin('budget.set', '/subpackages/finance/budget/budget?seasonId=' + encodeURIComponent(season));
    await tap('.chip[data-k="total"]'); await input('input[data-k="total"]', '1200'); await navigate('/pages/index/index'); await unchanged();
    await navigate('/subpackages/finance/budget/budget?seasonId=' + encodeURIComponent(season)); await tap('.chip[data-k="total"]'); await input('input[data-k="total"]', '1200'); await tap('.save-budget');
    await finish('budget.set', 'seasons', row => row.budget.total === 1200);
  }
  if (!run.pageEvidence['log.update']) {
    await begin('log.update', '/pages/log-edit/log-edit' + query(log));
    await input('textarea', run.name + '取消农事修改'); await navigate('/pages/index/index'); await unchanged();
    await navigate('/pages/log-edit/log-edit' + query(log)); await input('textarea', run.name + '巡田更正'); await tap('.save-log');
    await finish('log.update', 'logs', row => row.text === run.name + '巡田更正');
  }
  if (!run.pageEvidence['stock.item.update']) {
    await begin('stock.item.update', '/subpackages/finance/stock/stock');
    const name = run.name + '尿素';
    await tap('.flow[data-n="' + name + '"]'); await input('input', '4'); await tap('.close-stock-item'); await unchanged();
    await tap('.flow[data-n="' + name + '"]'); await input('input', '4');
    const buttons = await client('automation_page_action', ['--action', 'querySelectorAll', '--selector', '.sheet .btn']);
    assert.ok(buttons.elements?.length, 'stock_detail_buttons_missing');
    await tap('.save-stock-threshold');
    await finish('stock.item.update', 'tags', row => row.stock.some(item => item.name === name && item.warnAt === 4));
  }
  if (!run.pageEvidence['stock.move']) {
    await begin('stock.move', '/subpackages/finance/stock/stock');
    await tap('.fixed-bar .btn[data-dir="out"]'); await tap('.chip[data-n="' + run.name + '尿素"]'); await input('input[data-k="qty"]', '1');
    await tap('.sh-close'); await unchanged();
    await tap('.fixed-bar .btn[data-dir="out"]'); await tap('.chip[data-n="' + run.name + '尿素"]'); await input('input[data-k="qty"]', '1'); await tap('.save-stock-move');
    const prior = run.pageActive.before.tags.stock.find(item => item.name === run.name + '尿素').onHand;
    await finish('stock.move', 'tags', row => row.stock.find(item => item.name === run.name + '尿素').onHand === prior - 1);
  }
  if (!run.pageEvidence['stock.movement.update']) {
    await begin('stock.movement.update', '/subpackages/finance/stock/stock');
    const movement = await runtime('const item=s.stock.find(' + JSON.stringify(run.name + '尿素') + ');return s.stock.movements(item.id).find(row=>!row.deletedAt);');
    assert.ok(movement, 'test_stock_movement_missing');
    const selector = '.kv[data-id="' + movement.id + '"]';
    await tap(selector); await input('input[data-k="unitCostDecimal"]', '21'); await input('input[data-k="reason"]', run.name + '流水核对');
    await tap('.cancel-movement'); await unchanged();
    await tap(selector); await input('input[data-k="unitCostDecimal"]', '21'); await input('input[data-k="reason"]', run.name + '流水核对'); await tap('.save-movement');
    const prior = run.pageActive.before.tags.stock.find(item => item.name === run.name + '尿素').onHand;
    await finish('stock.movement.update', 'tags', row => row.stock.find(item => item.name === run.name + '尿素').onHand === prior && row.stockMoves.some(item => item.id === movement.id && String(item.unitCostDecimal) === '21'));
  }
  if (!run.pageEvidence['task.create']) {
    await begin('task.create', '/pages/task/task?create=1&seasonId=' + encodeURIComponent(season));
    await input('input', run.name + '待办'); await navigate('/pages/index/index'); await unchanged();
    await navigate('/pages/task/task?create=1&seasonId=' + encodeURIComponent(season)); await input('input', run.name + '待办'); await tap('.card .btn');
    await finish('task.create', 'tasks', row => row.title === run.name + '待办');
  }
  if (!run.pageEvidence['accounts.update']) {
    await begin('accounts.update', '/subpackages/finance/funds/funds');
    await tap('.add-account');
    let index = await runtime('return p.data.edit.length-1;');
    await input('input[data-i="' + index + '"][data-k="name"]', run.name + '钱包'); await navigate('/pages/index/index'); await unchanged();
    await navigate('/subpackages/finance/funds/funds'); await tap('.add-account'); index = await runtime('return p.data.edit.length-1;');
    await input('input[data-i="' + index + '"][data-k="name"]', run.name + '钱包'); await tap('.save-accounts');
    await finish('accounts.update', 'tags', row => row.accounts.some(item => item.name === run.name + '钱包' && item.openingKnown === false));
  }
  if (!run.pageEvidence['recurring.create']) {
    await begin('recurring.create', '/subpackages/finance/recurring/recurring');
    const open = await client('automation_page_action', ['--action', 'querySelectorAll', '--selector', '.btn']);
    assert.ok(open.elements?.length, 'recurring_create_entry_missing');
    await tap('.btn.wheat'); await input('input[data-k="name"]', run.name + '周期'); await input('input[data-k="amount"]', '50'); await navigate('/pages/index/index'); await unchanged();
    await navigate('/subpackages/finance/recurring/recurring'); await tap('.btn.wheat'); await input('input[data-k="name"]', run.name + '周期'); await input('input[data-k="amount"]', '50'); await tap('.save-recurring');
    await finish('recurring.create', 'tags', row => row.recurring.some(item => item.name === run.name + '周期' && item.amount === 50));
  }
  if (!run.pageEvidence['configuration.apply']) {
    await begin('configuration.apply', '/subpackages/finance/tags/tags?tab=log');
    const prior = await runtime('return p.data.logStock;');
    await tap('.toggle-log-stock');
    await finish('configuration.apply', 'tags', row => row.logStock === !prior);
    run.pageEvidence['configuration.apply'].cancelVerified = false;
    if (run.evidence['configuration.apply']) run.evidence['configuration.apply'].cancelVerified = false;
    save();
  }
  if (!run.pageEvidence['recurring.update']) {
    await begin('recurring.update', '/subpackages/finance/recurring/recurring');
    const rule = await runtime('return s.recurring.items().find(row=>row.name===' + JSON.stringify(run.name + '周期') + ');');
    await tap('.recurring-card[data-id="' + rule.id + '"]'); await input('input[data-k="name"]', run.name + '取消周期修改'); await navigate('/pages/index/index'); await unchanged();
    await navigate('/subpackages/finance/recurring/recurring'); await tap('.recurring-card[data-id="' + rule.id + '"]'); await input('input[data-k="name"]', run.name + '周期更正'); await tap('.save-recurring');
    await finish('recurring.update', 'tags', row => row.recurring.some(item => item.id === rule.id && item.name === run.name + '周期更正'));
  }
  if (!run.pageEvidence['debt.settle']) {
    await begin('debt.settle', '/subpackages/finance/report/report?view=debt&dir=out');
    await tap('.flow[data-id="' + cost + '"]'); await input('input', '10'); await tap('.sh-close'); await unchanged();
    await tap('.flow[data-id="' + cost + '"]'); await input('input', '10'); await tap('.save-settlement');
    await finish('debt.settle', 'costs', row => domain.paidCents(row) === 5000 && domain.remainingCents(row) === 5000);
  }
  if (!run.pageEvidence['recurring.toggle']) {
    await begin('recurring.toggle', '/subpackages/finance/recurring/recurring');
    const rule = await runtime('return s.recurring.items().find(row=>row.name===' + JSON.stringify(run.name + '周期更正') + ');');
    assert.ok(rule, 'test_recurring_rule_missing');
    const open = '.recurring-card[data-id="' + rule.id + '"]';
    await tap(open); await tap('.toggle-recurring'); await tap('.sh-close'); await unchanged();
    await tap(open); await tap('.toggle-recurring'); await tap('.save-recurring');
    await finish('recurring.toggle', 'tags', row => row.recurring.some(item => item.id === rule.id && item.enabled === false), 'recurring.update');
  }
  return run;
}

async function main({ directory = STORE, signal, pagesOnly = false, queriesOnly = false, pageGroup, aiBatch = false } = {}) {
  fs.mkdirSync(STORE, { recursive: true, mode: 0o700 });
  const client = createClient(ROOT, signal), admin = createAdmin();
  assert.equal(admin.env, 'cloud1-d5gzevmwkdff99eb5');
  assert.equal(admin.appid, 'wxd63b1265355b0538');
  let run = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : null;
  const save = () => {
    fs.writeFileSync(STATE + '.tmp', JSON.stringify(run, null, 2), { mode: 0o600 });
    fs.renameSync(STATE + '.tmp', STATE);
  };
  const runtime = body => evaluate(client, `async function(){const p=getCurrentPages().slice(-1)[0],s=require("utils/store.js"),d=require("utils/business-domain.js");${body}}`);
  const snapshot = async () => {
    const result = {};
    for (const collection of COLLECTIONS) result[collection] = await runtime('return s.db()[' + JSON.stringify(collection) + '];');
    return result;
  };
  const navigate = async url => {
    const route = url.split('?')[0].replace(/^\//, '');
    await client('automation_runtime_info', ['--action', 'currentPage']);
    const pages = await runtime('return getCurrentPages().map(page=>({route:page.route,id:page.data.id||page.data.seasonId||""}));');
    const queryId = new URL('https://local.invalid' + url).searchParams.get('id') || new URL('https://local.invalid' + url).searchParams.get('seasonId');
    const index = pages.findLastIndex(page => page.route === route && (!queryId || page.id === queryId));
    if (index >= 0 && index < pages.length - 1) await client('automation_navigate', ['--action', 'navigateBack', '--delta', String(pages.length - 1 - index)]);
    else if (index < 0) await client('automation_navigate', ['--action', url.startsWith('/pages/index') ? 'switchTab' : 'navigateTo', '--url', url]);
    try { await waitPage(client, route, signal); }
    catch (error) {
      if (error.code !== 'PAGE_TIMEOUT') throw error;
      await client('automation_runtime_info', ['--action', 'currentPage']);
      const observed = await runtime('return p.route;');
      if (observed !== route) {
        await client('automation_navigate', ['--action', url.startsWith('/pages/index') ? 'switchTab' : 'navigateTo', '--url', url]);
        await waitPage(client, route, signal);
      }
    }
    await client('automation_runtime_info', ['--action', 'currentPage']);
  };
  const tap = selector => client('automation_element_action', ['--action', 'tap', '--selector', selector, '--wait-for-selector', selector]);
  const input = (selector, value) => client('automation_element_action', ['--action', 'input', '--selector', selector, '--value', value, '--wait-for-selector', selector]);
  const cloudRecord = (collection, id) => {
    const filter = collection === 'tags' ? { _openid: run.owner } : collection === 'weather' ? { _openid: run.owner, plotId: id.slice(0, id.indexOf('@')), date: id.slice(id.indexOf('@') + 1) } : { _openid: run.owner, id };
    const rows = admin.query('db.collection(' + JSON.stringify(collection) + ').where(' + JSON.stringify(filter) + ').limit(2).get()').rows;
    assert.ok(rows.length <= 1, 'duplicate_cloud_record:' + collection + ':' + id);
    return cloudBusinessRecord(collection, rows[0]);
  };
  if (!run || run.cleaned) {
    const identity = await runtimeIdentity(client);
    assert.equal(identity.pending + identity.commands, 0, 'existing_pending_operations');
    const before = await snapshot(), parent = process.argv.includes('--ai-full') ? JSON.parse(fs.readFileSync(path.join(STORE, 'workflow.json'), 'utf8')) : null;
    const runId = parent ? parent.runId + '_fullAI' : 'e2e_' + Date.now().toString(36);
    run = { schema: 2, root: fs.realpathSync(ROOT), runId, ...(parent ? { parentRunId: parent.runId, purpose: 'complete_AI_collection_not_replacement_of_prior_failures' } : {}), name: naturalFixtureName(before), owner: identity.owner, environment: admin.env, inputHash: inputHash(), startedAt: new Date().toISOString(), before, beforeCloudTags: admin.query('db.collection("tags").where({_openid:' + JSON.stringify(identity.owner) + '}).limit(1).get()').rows[0] || null, original: identity.original, evidence: {}, created: [], active: null, reqIds: [], threadKey: runId, cleaned: false };
    save();
  }
  assert.equal((await runtimeIdentity(client)).owner, run.owner, 'account_changed');
  if (aiBatch) {
    run.aiBatch ||= { inputHash: inputHash(), startedAt: new Date().toISOString(), results: {}, pending: [], productChangesDuringRun: false };
    assert.equal(run.aiBatch.inputHash, inputHash(), 'AI_BATCH_INPUT_CHANGED:finish_issue_collection_before_product_fixes');
    save();
  }
  if (aiBatch && process.argv.includes('--ai-full')) await prepareAiFixtures(run, runtime, save);
  if (pagesOnly) {
    await pageChecks(run, client, admin, save, { only: pageGroup });
    return workflowStatus(run);
  }
  if (queriesOnly) { await queryChecks(run, client, admin, save, signal); return workflowStatus(run); }
  const requestRow = reqId => admin.query('db.collection("advisorRequests").where({_openid:' + JSON.stringify(run.owner) + ',reqId:' + JSON.stringify(reqId) + '}).limit(1).get()').rows[0];
  if (run.inputHash !== inputHash()) {
    run.invalidatedInputs = [...(run.invalidatedInputs || []), { inputHash: run.inputHash, observedAt: new Date().toISOString() }];
    for (const row of Object.values(run.evidence)) { row.chainCompleted = row.status === 'passed' || row.chainCompleted; row.status = 'invalidated'; }
    if (run.active?.phase === 'submitted' && run.active.reqId) {
      const original = requestRow(run.active.reqId);
      let invalidDraft = false;
      if (original?.status === 'succeeded') {
        try {
          for (const action of original.result.actions || []) {
            const card = domain.actionCard(action, run.active.before, acceptanceToday());
            const operations = domain.actionOperations(card, run.active.before, acceptanceToday());
            const preview = domain.execute(run.active.before, { commandId: 'verify:' + original.reqId, commandType: operations[0].commandType, payload: operations[0].payload, ...(operations.length > 1 ? { operations } : {}) }, { today: acceptanceToday() });
            const definition = scenarios(run).find(item => item.id === run.active.id);
            const primary = definition && preview.changes.find(change => change.collection === definition.collection);
            if (primary && !definition.expect(primary.next)) invalidDraft = true;
          }
        } catch (error) { invalidDraft = true; }
      }
      if (original && ['succeeded', 'failed', 'timed_out'].includes(original.status) && (!(original.result?.actions || []).length || invalidDraft)) {
        run.attempts = [...(run.attempts || []), { id: run.active.id, reqId: run.active.reqId, result: original.result, status: 'failed' }];
        run.active = null;
      }
    }
    run.inputHash = inputHash(); save();
  }
  const existing = new Set(COLLECTIONS.filter(name => !['tags', 'weather'].includes(name)).flatMap(name => (run.before[name] || []).map(row => name + ':' + row.id)));
  const created = new Set(run.created);
  const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  if (modelQuotaReached(admin, run.owner, day)) {
    run.blocker = { code: 'AI_DAILY_LIMIT_REACHED', day, observedAt: new Date().toISOString(), originalAccountPreserved: true }; save();
    throw new Error('AI_DAILY_LIMIT_REACHED:original_account_preserved');
  }
  const submitText = async text => {
    const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (modelQuotaReached(admin, run.owner, day)) throw new Error('AI_DAILY_LIMIT_REACHED:original_account_preserved');
    if (!(await runtime('return p.data.typing || !p.data.hasVoice;'))) await tap('.type-toggle');
    await input('.tin', text); await tap('.send');
    const request = await runtime('return p.data.msgs.filter(m=>m.role==="me").slice(-1)[0];');
    assert.ok(request?.reqId, 'original_request_missing');
    run.active.reqId = request.reqId; run.reqIds.push(request.reqId); run.active.phase = 'submitted'; save();
  };
  for (const definition of scenarios(run)) {
    if (signal?.aborted) throw new Error('CANCELLED');
    if (aiBatch && run.aiBatch.results[definition.id]) continue;
    if (aiBatch && definition.nonAi) {
      run.aiBatch.results[definition.id] = { status: 'not_applicable', reason: 'dedicated_account_service_not_AI' }; save(); continue;
    }
    if (aiBatch && (run.evidence[definition.id]?.confirmed && run.evidence[definition.id]?.cloudReadback)) {
      run.aiBatch.results[definition.id] = { status: 'previously_observed', evidence: run.evidence[definition.id], currentCandidateRetested: false }; save(); continue;
    }
    try {
    if (run.evidence[definition.id]?.status === 'passed' || run.evidence[definition.id]?.chainCompleted) continue;
    if (!aiBatch && definition.id === 'cost.remove') {
      await queryChecks(run, client, admin, save, signal);
      await pageChecks(run, client, admin, save, { only: 'all' });
    }
    if (definition.nonAi) throw new Error('PROFILE_WRITE_EXCLUDED_BY_ORIGINAL_RECORD_PRESERVATION');
    if (run.active && run.active.id !== definition.id) throw new Error('unfinished_original_scenario:' + run.active.id);
    if (run.active?.phase === 'submitted' && run.active.reqId) {
      const original = requestRow(run.active.reqId);
      if (missingTerminalDraft(original)) {
        run.attempts = [...(run.attempts || []), { id: run.active.id, reqId: run.active.reqId, result: original.result, status: 'missing_terminal_draft' }];
        run.active = null; save();
      }
    }
    await navigate('/pages/chat/chat?context=' + encodeURIComponent(JSON.stringify({ threadKey: run.threadKey, sourcePage: 'acceptance' })));
    if (!run.active) {
      const before = await snapshot();
      run.active = { id: definition.id, before, submittedAt: new Date().toISOString(), phase: 'input' }; save();
    }
    if (run.active.phase === 'input') {
      await submitText(definition.text);
    }
    let request;
    for (let round = 0; round < 3; round++) {
      for (let attempt = 0; attempt < 65; attempt++) {
        request = requestRow(run.active.reqId);
        if (request && request.status !== 'running') break;
        if (signal?.aborted) throw new Error('CANCELLED');
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (request?.status !== 'succeeded' || request.result.interaction?.kind !== 'clarify') break;
      const original = run.active.before;
      const options = request.result.interaction.options || [];
      const option = options.find(option => original.seasons.some(row => row.id === option.value && created.has('seasons:' + row.id)) || original.plots.some(row => row.id === option.value && created.has('plots:' + row.id)));
      assert.ok(option, 'clarification_requires_explicit_fixture_answer:' + definition.id);
      run.active.rounds = [...(run.active.rounds || []), { reqId: run.active.reqId, option: option.value, result: request.result }]; save();
      await tap('.prompt[data-value="' + option.value + '"]');
      const followup = await runtime('return p.data.msgs.filter(m=>m.role==="me").slice(-1)[0];');
      assert.notEqual(followup.reqId, run.active.reqId, 'clarification_not_submitted');
      run.active.reqId = followup.reqId; run.reqIds.push(followup.reqId); save();
    }
    assert.equal(request?.status, 'succeeded', 'real_model_request_not_succeeded:' + run.active.reqId);
    assert.ok(request.result?.stageDurations?.modelCalls > 0, 'deterministic_is_not_model_acceptance');
    let cards;
    for (let attempt = 0; attempt < 15; attempt++) {
      cards = await runtime('return Object.values(p.cards||{}).filter(card=>card.reqId===' + JSON.stringify(run.active.reqId) + ');');
      if (cards.length) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const matched = cards.filter(card => card.reqId === run.active.reqId && [definition.id, ...definition.aliases].includes(card.type));
    assert.equal(matched.length, 1, 'model_draft_missing_or_ambiguous:' + definition.id);
    const card = matched[0];
    assert.equal((request.result.actions || []).length, 1, 'unexpected_additional_model_actions');
    if (definition.dedicated || definition.id === 'plot.locate') {
      assertNoBusinessWrite(run.active.before, await snapshot(), [...created].filter(key => key.startsWith('seasons:')).map(key => key.slice(8)));
      if (run.active.phase === 'submitted') {
        run.active.card = card; run.active.phase = 'nativeReview';
        run.nativePending = { id: definition.id, actionId: card.actionId, reqId: run.active.reqId, owner: run.owner, inputHash: inputHash(), expectedRecordRefs: definition.dedicated ? [] : [{ collection: 'plots', id: card.payload.plotId }], observedAt: new Date().toISOString(), status: 'awaiting_action_time_confirmation' }; save();
        await tap('.draft-confirm-btn[data-id="' + card.id + '"]');
      }
      const entry = await runtime(compactJournalScript(card.actionId));
      if (!entry) throw new Error('NATIVE_REVIEW_PENDING:' + definition.id + ':' + card.actionId);
      assert.equal(entry.status, 'cloudApplied', 'native_original_command_not_cloud_applied');
      safeChanges(entry.changes, existing, created, run.before.tags);
      for (const change of entry.changes) assert.equal(domain.version(cloudRecord(change.collection, change.id)), domain.version(change.next), 'native_cloud_readback_mismatch');
      const primary = entry.changes.find(change => change.collection === definition.collection);
      assert.ok(primary && definition.expect(primary.next), 'native_semantic_assertion_failed');
      run.evidence[definition.id] = { status: 'passed', aiSubmitted: true, modelCalls: request.result.stageDurations.modelCalls, reqId: run.active.reqId, actionId: card.actionId, commandId: entry.command.commandId, confirmed: true, cloudReadback: true, pageReadback: true, cancelVerified: false, cleanupVerified: false, targetRefs: entry.receipt.targetVersions };
      run.nativePending.status = 'cloudApplied'; run.active = null;
      if (aiBatch) run.aiBatch.results[definition.id] = { status: 'passed', evidence: run.evidence[definition.id] };
      save(); continue;
    }
    const operations = await runtime('return require("utils/chat.js").cardOperations(' + JSON.stringify(card) + ');');
    const preview = domain.execute(run.active.before, { commandId: 'ai_' + card.actionId + ':command', commandType: operations[0].commandType, payload: operations[0].payload, ...(operations.length > 1 ? { operations } : {}) }, { today: acceptanceToday() });
    safeChanges(preview.changes, existing, created, run.before.tags);
    const primary = preview.changes.find(change => change.collection === definition.collection) || (definition.id === 'configuration.apply' ? { collection: 'tags', id: 'tags', previous: run.active.before.tags, next: preview.snapshot.tags } : null);
    assert.ok(primary, 'no_business_effect:' + definition.id);
    assert.ok(definition.expect(primary.next), 'model_draft_semantics_incorrect:' + definition.id);
    if (run.active.phase === 'submitted') {
      const afterDraft = await snapshot();
      assertNoBusinessWrite(run.active.before, afterDraft, [...created].filter(key => key.startsWith('seasons:')).map(key => key.slice(8)));
      run.active.card = card; run.active.changes = preview.changes; run.active.phase = 'confirming'; save();
      await tap('.draft-confirm-btn[data-id="' + card.id + '"]');
    } else {
      const recovered = await runtime('return (p.data.msgs||[]).flatMap(m=>m.cards||[]).find(c=>c.id===' + JSON.stringify(card.id) + ');');
      if (recovered?.state === 'uncertain') await tap('.record-retry[data-id="' + card.id + '"]');
      else if (recovered?.state === 'open') await tap('.draft-confirm-btn[data-id="' + card.id + '"]');
    }
    let journal;
    for (let attempt = 0; attempt < 35; attempt++) {
      await runtime('await require("utils/sync.js").flush();return true;');
      journal = await runtime(compactJournalScript(card.actionId));
      if (journal?.status === 'cloudApplied') break;
      if (journal?.status === 'conflict') throw new Error('original_command_conflict:' + journal.command.commandId);
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    assert.equal(journal?.status, 'cloudApplied', 'original_command_not_applied:' + definition.id);
    const appliedPreview = domain.execute(run.active.before, journal.command, { today: acceptanceToday(), now: journal.command.occurredAtMs });
    run.active.changes = appliedPreview.changes; save();
    for (const change of run.active.changes) {
      const remote = cloudRecord(change.collection, change.id);
      if (!change.next) assert.equal(remote, null, 'cloud_delete_not_applied');
      else assert.equal(domain.version(remote), domain.version(change.next), 'cloud_readback_mismatch:' + change.collection + ':' + change.id);
      if (!change.previous && change.next && change.collection !== 'tags') created.add(change.collection + ':' + change.id);
    }
    const target = run.active.changes.find(change => change.collection === primary.collection && change.id === primary.id) || primary;
    if (!run.active.changes.length) assert.equal(domain.version(cloudRecord(target.collection, target.id)), domain.version(target.next), 'noop_command_readback_mismatch');
    let query = '';
    if (['plot-edit', 'season', 'cost-edit', 'log-edit', 'task'].includes(definition.page) && !['tags', 'weather'].includes(target.collection)) query = '?id=' + encodeURIComponent(target.id);
    if (definition.page === 'budget') query = '?seasonId=' + encodeURIComponent(target.id);
    if (target.collection === 'weather') query = '?id=' + encodeURIComponent((await snapshot()).seasons.find(row => row.plotId === target.id.split('@')[0]).id);
    await navigate('/' + routeFor(definition.page) + query);
    const readback = await snapshot();
    assert.equal(domain.version(domain.collectionRecord(readback, target.collection, target.id)), domain.version(target.next), 'refreshed_page_local_record_mismatch');
    const pageData = await runtime('return {route:p.route,id:p.data.id||p.data.seasonId||"",title:p.data.title||p.data.plotName||p.data.seasonName||""};');
    run.evidence[definition.id] = { status: 'passed', aiSubmitted: true, modelCalls: request.result.stageDurations.modelCalls, route: request.result.route, reqId: run.active.reqId, actionId: card.actionId, confirmed: true, commandId: journal.command.commandId, cloudReadback: true, pageReadback: true, pageInteraction: false, cancelVerified: false, cleanupVerified: false, page: definition.page, pageDataHash: domain.fingerprint(pageData), targetRefs: run.active.changes.map(change => ({ collection: change.collection, id: change.id, version: domain.version(change.next) })), completedAt: new Date().toISOString() };
    run.created = [...created]; run.active = null; save();
    if (aiBatch) { run.aiBatch.results[definition.id] = { status: 'passed', evidence: run.evidence[definition.id] }; save(); }
    console.log(JSON.stringify({ capability: definition.id, aiCloudChain: 'passed', pageWrite: 'pending', cancel: 'pending' }));
    } catch (error) {
      if (!aiBatch || signal?.aborted || /account_changed|pre_confirm_business_write/.test(error.message) || /REFUSE_EXISTING/.test(error.message) && run.active?.phase !== 'submitted') throw error;
      const active = run.active;
      const journal = active?.card && await runtime(compactJournalScript(active.card.actionId));
      if (journal?.changes) {
        safeChanges(journal.changes, existing, created, run.before.tags);
        for (const change of journal.changes) if (!change.previous && change.next && change.collection !== 'tags') created.add(change.collection + ':' + change.id);
      }
      run.created = [...created];
      run.aiBatch.pending.push({ ...active, error: error.message, journal, recordedAt: new Date().toISOString() });
      run.aiBatch.results[definition.id] = { status: /^NATIVE_/.test(error.message) ? 'blocked_confirmation' : 'failed', reqId: active?.reqId || '', phase: active?.phase || '', commandId: journal?.command.commandId || '', reason: error.message, businessStatus: journal?.status || 'not_applied' };
      run.active = null; save();
      console.log(JSON.stringify({ capability: definition.id, aiBatch: run.aiBatch.results[definition.id].status, reason: error.message }));
    }
  }
  if (aiBatch) {
    for (const definition of queryScenarios(run)) {
      if (run.aiBatch.results[definition.id]) continue;
      if (run.evidence[definition.id]?.status === 'passed') {
        run.aiBatch.results[definition.id] = { status: definition.dedicated ? 'not_applicable' : 'previously_observed', evidence: run.evidence[definition.id], currentCandidateRetested: false }; save(); continue;
      }
      try {
        await queryChecks(run, client, admin, save, signal, { only: definition.id, batch: true });
        run.aiBatch.results[definition.id] = { status: 'passed', evidence: run.evidence[definition.id] };
      } catch (error) {
        if (signal?.aborted || /account_changed|pre_confirm_business_write/.test(error.message)) throw error;
        run.aiBatch.pending.push({ ...run.queryActive, error: error.message, recordedAt: new Date().toISOString() });
        run.aiBatch.results[definition.id] = { status: 'failed', reqId: run.queryActive?.reqId || '', reason: error.message };
        run.queryActive = null;
      }
      save();
    }
    run.aiBatch.collectionCompletedAt = new Date().toISOString(); save();
    return { acceptanceComplete: false, aiBatch: run.aiBatch };
  }
  await pageChecks(run, client, admin, save, { only: 'all' });
  const covered = require('./capability-matrix').capabilities.every(item => run.evidence[item.id]?.status === 'passed' && run.pageEvidence?.[item.id]?.pageReadback && run.pageEvidence[item.id].cancelVerified && run.evidence[item.id].cancelVerified);
  if (!covered || (run.invalidatedInputs || []).length || run.inputHash !== inputHash()) throw new Error('COMPLETE_ACCEPTANCE_REQUIRED_BEFORE_CLEANUP');
  await cleanup(run, client, admin); save();
  run.cloudCodeVerified = require('./deploy-records').verify('userRecords').verified && require('./deploy-records').verify('advisorAgent').verified;
  run.completedAt = new Date().toISOString(); save();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(directory, 'capabilities.json'), JSON.stringify(run, null, 2), { mode: 0o600 });
  return run;
}

function canRecoverTerminalModel(error, request) {
  return /^(?:real_model_request_not_succeeded|model_draft_missing_or_ambiguous)/.test(error.message) && missingTerminalDraft(request);
}

async function runWithModelRecovery(options) {
  const recoveries = {};
  for (;;) {
    try { return await main(options); }
    catch (error) {
      const run = JSON.parse(fs.readFileSync(STATE, 'utf8'));
      const id = run.active?.id, reqId = run.active?.reqId;
      if (!id || !reqId || (recoveries[id] || 0) >= 2) throw error;
      const admin = createAdmin();
      const request = admin.query('db.collection("advisorRequests").where({_openid:' + JSON.stringify(run.owner) + ',reqId:' + JSON.stringify(reqId) + '}).limit(1).get()').rows[0];
      if (!canRecoverTerminalModel(error, request)) throw error;
      const identity = await runtimeIdentity(createClient(ROOT, options.signal));
      assert.equal(identity.owner, run.owner, 'account_changed');
      assert.equal(identity.pending + identity.commands, 0, 'model_recovery_pending_operations');
      assert.equal(identity.original, domain.fingerprint(run.active.before), 'model_recovery_business_changed');
      recoveries[id] = (recoveries[id] || 0) + 1;
      console.log(JSON.stringify({ capability: id, terminalModelRecovery: recoveries[id], reqId, status: request.status }));
    }
  }
}

if (require.main === module) {
  if (process.argv.includes('--status')) console.log(JSON.stringify(workflowStatus(JSON.parse(fs.readFileSync(STATE, 'utf8'))), null, 2));
  else {
    let lock, heartbeat;
    try {
      lock = require('./regression').acquireLock(path.join(os.homedir(), '.local/share/agriculture/regression/locks'), 'ide:' + ROOT, { runId: 'capability:' + process.pid, candidateHash: inputHash() });
      heartbeat = setInterval(() => lock.heartbeat(), 1000);
      runWithModelRecovery({ pagesOnly: process.argv.includes('--pages') || process.argv.includes('--stock-pages'), queriesOnly: process.argv.includes('--queries'), pageGroup: process.argv.includes('--stock-pages') ? 'stock' : undefined, aiBatch: process.argv.includes('--ai-batch') || process.argv.includes('--ai-full') })
        .catch(error => { console.error(error.stack || error.message); process.exitCode = 1; })
        .finally(() => { clearInterval(heartbeat); lock.release(); });
    } catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
module.exports = { main, runWithModelRecovery, canRecoverTerminalModel, scenarios, queryScenarios, orderedQueryScenarios, missingTerminalDraft, acceptanceToday, assertQueryReceipt, queryChecks, modelQuotaReached, workflowStatus, cloudBusinessRecord, safeChanges, assertNoBusinessWrite, pageChecks, cleanup };

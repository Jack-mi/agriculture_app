#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createClient, evaluate } = require('./regression-ide');
const { createAdmin, ROOT } = require('./cloud-admin');
const { cloudSnapshot, productFingerprint } = require('./capability-ai-parallel');
const domain = require('../miniprogram/utils/business-domain');

const STORE = path.join(os.homedir(), '.local/share/agriculture/mas-harness-mvp');
const TERMINAL = new Set(['succeeded', 'failed', 'timed_out', 'cancelled', 'rejected']);
const flag = name => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] || '' : ''; };
const mode = flag('--mode') || 'readonly';
if (!['readonly', 'draft'].includes(mode)) throw new Error('mode must be readonly or draft');
const reqId = flag('--req-id') || 'masmvp_' + crypto.randomBytes(8).toString('hex');
if (!/^masmvp_[a-zA-Z0-9_-]{1,80}$/.test(reqId)) throw new Error('reqId must start with masmvp_');
const message = flag('--message') || (mode === 'draft' ? '请核对当前季账本和种植季，并为当前季拟一笔今天100元化肥费，未付老王，只生成草稿，不执行任何操作。' : '请只读核对当前季账本和种植季情况，并结合农业知识给出管理建议，不修改任何记录。');
const parent = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.local/share/agriculture/capability-page-e2e/ai-full-workflow.json'), 'utf8'));
const admin = createAdmin();
const client = createClient(ROOT);
const evidencePath = path.join(STORE, reqId + '.json');
const existing = fs.existsSync(evidencePath) ? JSON.parse(fs.readFileSync(evidencePath, 'utf8')) : null;
if (existing && existing.productFingerprint !== productFingerprint()) throw new Error('original run candidate changed; use a new reqId');
const output = existing || { schema: 1, runId: reqId, owner: parent.owner, environment: parent.environment, productFingerprint: productFingerprint(), source: 'test', mode, readOnlyRequested: mode === 'readonly', startedAt: new Date().toISOString(), attempts: [] };
assert.equal(output.owner, parent.owner);
assert.equal(admin.env, parent.environment);
fs.mkdirSync(STORE, { recursive: true, mode: 0o700 });
const save = () => fs.writeFileSync(evidencePath, JSON.stringify(output, null, 2), { mode: 0o600 });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const identity = await evaluate(client, 'function(){const a=require("utils/auth.js").state();return {owner:a.openid,status:a.status};}');
  assert.equal(identity.owner, parent.owner, 'TEST_OWNER_MISMATCH');
  assert.equal(identity.status, 'authenticated');
  if (!output.beforeSnapshot) output.beforeSnapshot = cloudSnapshot(admin, parent.owner);
  output.before = domain.fingerprint(output.beforeSnapshot);
  const input = { reqId, ctxKey: 'mas_mvp_' + reqId, message, source: 'test', context: { currentSeasonId: 'fixture_e2e_mw9u02wi_fullAI_season', plotId: 'fixture_e2e_mw9u02wi_fullAI_plot', today: '2026-11-11' } };
  output.inputHash = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
  if (!output.dispatchedAt) {
    await evaluate(client, 'async function(){const auth=require("utils/auth.js"),key=' + JSON.stringify('mas_mvp_dispatch_' + reqId) + ';if(!wx.getStorageSync(key)){wx.setStorageSync(key,{status:"running"});auth.call({name:"advisorAgent",data:' + JSON.stringify(input) + ',config:{timeout:120000}}).then(response=>wx.setStorageSync(key,{status:"settled",result:response.result}),error=>wx.setStorageSync(key,{status:"unknown",code:error.code||error.message}));}return {launched:true};}');
    output.dispatchedAt = new Date().toISOString(); save();
  }
  let request;
  const deadline = Date.now() + 125000;
  while (Date.now() < deadline) {
    const rows = admin.query('db.collection("advisorRequests").where(' + JSON.stringify({ _openid: parent.owner, reqId }) + ').limit(2).get()').rows;
    assert.ok(rows.length <= 1, 'DUPLICATE_REQUEST');
    request = rows[0];
    if (request && TERMINAL.has(request.status)) break;
    await sleep(1500);
  }
  if (!request || !TERMINAL.has(request.status)) {
    const recovered = await evaluate(client, 'async function(){return (await require("utils/auth.js").call({name:"userRecords",data:{action:"getRequest",reqId:' + JSON.stringify(reqId) + '}})).result;}');
    request = recovered.request || request;
    output.recoveryObservedAt = new Date().toISOString();
  }
  if (!request || !TERMINAL.has(request.status)) {
    output.status = 'unresolved_original_not_resubmitted'; save();
    throw new Error('original request did not settle; evidence retained, not resubmitted');
  }
  output.request = request;
  output.afterSnapshot = cloudSnapshot(admin, parent.owner);
  output.after = domain.fingerprint(output.afterSnapshot);
  output.businessFingerprintUnchanged = output.before === output.after;
  output.businessChanges = domain.changesBetween(output.beforeSnapshot, output.afterSnapshot).map(change => ({ collection: change.collection, id: change.id, previousVersion: domain.version(change.previous), nextVersion: domain.version(change.next) }));
  let result = request.result || {};
  const originalRetry = await evaluate(client, 'async function(){return (await require("utils/auth.js").call({name:"advisorAgent",data:' + JSON.stringify(input) + ',config:{timeout:120000}})).result;}');
  const actionIds = value => (value.actions || []).map(action => action.actionId);
  output.originalRetry = { reqId: originalRetry.reqId, modelCallsUnchanged: originalRetry.stageDurations && result.stageDurations && originalRetry.stageDurations.modelCalls === result.stageDurations.modelCalls, sameActions: JSON.stringify(actionIds(originalRetry)) === JSON.stringify(actionIds(result)) };
  result = originalRetry;
  const checks = {
    realModel: Number(result.stageDurations && result.stageDurations.modelCalls) > 0,
    realMas: result.mas && result.mas.version === (mode === 'draft' ? 'mas-harness-draft/1' : 'mas-harness-mvp/1'),
    twoPackets: result.mas && result.mas.packetCount >= 2,
    packetsSucceeded: result.mas && result.mas.failed === 0 && result.mas.succeeded === result.mas.packetCount,
    skillVersions: result.mas && result.mas.skills.length >= 2 && result.mas.skills.every(skill => /^[a-f0-9]{64}$/.test(skill.sha256)),
    checkpointsPersisted: request.mas && Array.isArray(request.mas.packets) && request.mas.packets.length >= 2 && request.mas.packets.every(packet => packet.status === 'succeeded' && (mode === 'draft' || packet.allowedTools.every(name => !name.startsWith('draft_')))),
    noBusinessDraft: mode === 'draft' ? Array.isArray(result.actions) && result.actions.length === 1 && result.actions[0].type === 'cost.create' && result.actions[0].cost.money.amount === 100 && result.actions[0].cost.settlement.state === 'unpaid' : Array.isArray(result.actions) && result.actions.length === 0,
    noBusinessWrite: output.businessFingerprintUnchanged,
    resultRecovered: request.reqId === reqId && request.status === 'succeeded' && output.originalRetry.reqId === reqId && output.originalRetry.modelCallsUnchanged && output.originalRetry.sameActions
  };
  output.checks = checks;
  output.status = Object.values(checks).every(Boolean) ? 'passed' : 'failed';
  output.finishedAt = new Date().toISOString(); save();
  console.log(JSON.stringify({ reqId, status: output.status, checks, businessChanges: output.businessChanges, modelCalls: result.stageDurations && result.stageDurations.modelCalls, packets: result.mas && { count: result.mas.packetCount, succeeded: result.mas.succeeded, failed: result.mas.failed }, evidencePath }));
  if (output.status !== 'passed') process.exitCode = 1;
})().catch(error => { output.error = String(error.message || error).slice(0, 300); output.status ||= 'failed'; save(); console.error(error.message); process.exitCode = 1; });

#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createClient, evaluate, runtimeIdentity, waitPage } = require('./regression-ide');
const { createAdmin, ROOT } = require('./cloud-admin');
const { cloudSnapshot, productFingerprint } = require('./capability-ai-parallel');
const domain = require('../miniprogram/utils/business-domain');

const STORE = path.join(os.homedir(), '.local/share/agriculture/capability-page-e2e');
const CASES = [
  { path: 'season.update', ids: ['season.update'] },
  { path: 'weather', ids: ['weather.correct', 'weather.reset'] },
  { path: 'task.reopen', ids: ['task.reopen'] },
  { path: 'recycle.restore', ids: ['recycle.restore'] },
  { path: 'season.restore', ids: ['season.restore'] },
  { path: 'configuration.apply', ids: ['configuration.apply'] }
];
const read = name => JSON.parse(fs.readFileSync(path.join(STORE, name), 'utf8'));
const save = (name, value) => {
  const filename = path.join(STORE, name);
  fs.writeFileSync(filename + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(filename + '.tmp', filename);
};
const blocked = (id, reason) => ({ id, status: 'blocked', reason });
function initialEvidence(previous, owner, runId, at, fingerprint = null) {
  if (previous?.owner) assert.equal(previous.owner, owner, 'EVIDENCE_OWNER_MISMATCH');
  if (previous?.runId) assert.equal(previous.runId, runId, 'EVIDENCE_RUN_MISMATCH');
  const cases = {};
  for (const { id, observedAt, ...row } of previous?.attempts || []) if (id) cases[id] = { ...cases[id], ...JSON.parse(JSON.stringify(row)), productFingerprint: row.productFingerprint || null };
  for (const [id, row] of Object.entries(previous?.cases || {})) cases[id] = { ...cases[id], ...JSON.parse(JSON.stringify(row)), productFingerprint: Object.hasOwn(row, 'productFingerprint') ? row.productFingerprint : previous?.productFingerprint || null };
  for (const row of Object.values(cases)) {
    row.currentCandidate = !!fingerprint && row.productFingerprint === fingerprint;
  }
  return { runId, owner, productFingerprint: fingerprint, candidateOnly: true, acceptanceComplete: false, cases, startedAt: at, attempts: (previous?.attempts || []).slice() };
}
const apiWeather = row => !!row && row.src === 'api' && !row.manualOverlay;
function assertCancelStable(before, after, cloud) {
  const normalized = JSON.parse(JSON.stringify(before));
  for (const change of domain.changesBetween(before, after)) {
    if (change.collection !== 'weather' || !apiWeather(change.next) || change.previous && !apiWeather(change.previous)) throw new Error('CANCEL_CHANGED_LOCAL_BUSINESS:' + change.collection + ':' + change.id);
    const actual = domain.collectionRecord(cloud, 'weather', change.id);
    assert.ok(apiWeather(actual), 'CANCEL_API_REFRESH_NOT_CLOUD_VERIFIED:' + change.id);
    assert.equal(domain.version(actual), domain.version(change.next), 'CANCEL_API_VERSION_MISMATCH:' + change.id);
    const split = change.id.indexOf('@');
    (normalized.weather[change.id.slice(0, split)] ||= {})[change.id.slice(split + 1)] = change.next;
  }
  assert.equal(domain.fingerprint(normalized), domain.fingerprint(after), 'CANCEL_CHANGED_LOCAL_BUSINESS');
}
function protectRecords(before, snapshot, protectedRefs) {
  for (const [key, version] of protectedRefs) {
    const split = key.indexOf(':'), collection = key.slice(0, split), id = key.slice(split + 1), record = domain.collectionRecord(snapshot, collection, id);
    if (collection === 'weather' && apiWeather(domain.collectionRecord(before, collection, id)) && apiWeather(record)) continue;
    assert.equal(domain.version(record), version, 'ORIGINAL_USER_RECORD_CHANGED:' + key);
  }
}

async function main({ only = '' } = {}) {
  const full = read('ai-full-workflow.json'), base = read('workflow.json');
  const owner = full.owner, prefix = base.runId, fixtures = full.aiFixtures;
  assert.ok(fixtures?.ready, 'EXISTING_FULLAI_FIXTURES_REQUIRED');
  const client = createClient(ROOT), admin = createAdmin();
  const identity = await runtimeIdentity(client);
  assert.equal(identity.owner, owner, 'OWNER_MISMATCH');
  assert.equal(identity.status, 'authenticated', 'AUTH_REQUIRED');
  assert.equal(identity.pending + identity.commands, 0, 'PENDING_OPERATIONS');
  const protectedRefs = new Map(domain.COLLECTIONS.flatMap(collection => {
    if (collection === 'tags') return [];
    if (collection === 'weather') return Object.entries(base.before.weather || {}).flatMap(([plot, days]) => Object.entries(days).map(([date, row]) => ['weather:' + plot + '@' + date, domain.version(row)]));
    return (base.before[collection] || []).map(row => [collection + ':' + row.id, domain.version(row)]);
  }));
  const protect = snapshot => protectRecords(base.before, snapshot, protectedRefs);
  protect(cloudSnapshot(admin, owner));
  const runtime = body => evaluate(client, `async function(){const p=getCurrentPages().slice(-1)[0],s=require('utils/store.js');${body}}`);
  const tap = selector => client('automation_element_action', ['--action', 'tap', '--selector', selector, '--wait-for-selector', selector]);
  const input = (selector, value) => client('automation_element_action', ['--action', 'input', '--selector', selector, '--value', String(value), '--wait-for-selector', selector]);
  const navigate = async url => {
    const route = url.split('?')[0], action = route === '/pages/index/index' ? 'switchTab' : 'redirectTo';
    await client('automation_navigate', ['--action', action, '--url', url]);
    const observed = await waitPage(client, route.slice(1));
    assert.equal(observed.path.replace(/^\//, ''), route.slice(1), 'NAVIGATION_ROUTE_MISMATCH');
  };
  const local = async () => {
    const snapshot = {};
    for (const collection of domain.COLLECTIONS) snapshot[collection] = await runtime('return s.db()[' + JSON.stringify(collection) + '];');
    return snapshot;
  };
  const journal = () => runtime('return (s.db()._commandJournal||[]).map(entry=>entry.command.commandId);');
  const unchanged = async (before, commands) => {
    const after = await local(), cloud = cloudSnapshot(admin, owner);
    assertCancelStable(before, after, cloud); protect(cloud);
    assert.deepEqual(await journal(), commands, 'CANCEL_ISSUED_COMMAND');
  };
  const capture = async (commands, type, id = type, restore = false) => {
    const entries = await runtime(`return (s.db()._commandJournal||[]).filter(entry=>!${JSON.stringify(commands)}.includes(entry.command.commandId));`);
    const matches = entries.filter(item => item.command.commandType === type || (item.command.operations || []).some(operation => operation.commandType === type));
    assert.ok(matches.length <= 1, 'PAGE_COMMAND_AMBIGUOUS:' + type);
    const entry = matches[0];
    assert.ok(entry, 'PAGE_COMMAND_MISSING:' + type);
    const key = restore ? 'restoreCommandId' : 'commandId';
    if (evidence.cases[id]?.[key]) assert.equal(entry.command.commandId, evidence.cases[id][key], 'ORIGINAL_COMMAND_CHANGED');
    record(id, { status: 'issued', [key]: entry.command.commandId, [restore ? 'restoreEntry' : 'entry']: entry });
    return entry;
  };
  const applied = async (commands, type, id = type, restore = false) => {
    const entry = await capture(commands, type, id, restore);
    await runtime('await require("utils/sync.js").flush();return true;');
    const current = await runtime(`return s.business.entry(${JSON.stringify(entry.command.commandId)});`);
    assert.equal(current?.status, 'cloudApplied', 'PAGE_COMMAND_NOT_APPLIED:' + type);
    return entry;
  };
  const previous = fs.existsSync(path.join(STORE, 'remaining-evidence.json')) ? read('remaining-evidence.json') : null;
  const fingerprint = productFingerprint();
  const evidence = initialEvidence(previous, owner, prefix + '_remaining', new Date().toISOString(), fingerprint);
  const persist = () => save('remaining-evidence.json', evidence);
  const record = (id, row) => {
    const prior = evidence.cases[id] || { productFingerprint: fingerprint };
    evidence.cases[id] = { ...prior, ...row, currentCandidate: (row.productFingerprint || prior.productFingerprint) === fingerprint && productFingerprint() === fingerprint };
    evidence.attempts.push(JSON.parse(JSON.stringify({ id, ...evidence.cases[id], observedAt: new Date().toISOString() }))); persist();
  };
  let activeId;
  const issue = async (id, commands, selector, restore = false) => {
    activeId = id;
    assert.equal(productFingerprint(), fingerprint, 'PRODUCT_CHANGED_BEFORE_ISSUE');
    record(id, { status: 'issuing', productFingerprint: fingerprint, [restore ? 'restoreBeforeCommands' : 'beforeCommands']: commands, cancelVerified: true });
    await tap(selector);
  };
  const finish = async (id, commands, type, route, expect) => {
    const entry = await applied(commands, type);
    await navigate(route);
    const cloud = cloudSnapshot(admin, owner), current = await local();
    protect(cloud);
    expect(current, cloud);
    for (const change of entry.changes) {
      const actual = domain.collectionRecord(cloud, change.collection, change.id);
      assert.equal(domain.version(actual), domain.version(change.next), 'CLOUD_READBACK_MISMATCH:' + change.collection + ':' + change.id);
    }
    assert.equal(productFingerprint(), fingerprint, 'PRODUCT_CHANGED_DURING_READBACK');
    record(id, { status: 'passed', commandId: entry.command.commandId, cancelVerified: true, refreshVerified: true, cloudReadback: true });
  };
  const eligible = row => row && (row.id || '').includes(prefix) && !protectedRefs.has('costs:' + row.id) && !protectedRefs.has('logs:' + row.id) && !protectedRefs.has('seasons:' + row.id);
  for (const definition of CASES) {
    if (only && definition.path !== only) continue;
    const id = definition.path;
    activeId = id;
    try {
      const pending = definition.ids.find(key => { const row = evidence.cases[key]; return row && (row.status !== 'passed' || key === 'configuration.apply' && !row.restored) && (row.beforeCommands || row.commandId); });
      if (pending) {
        activeId = pending;
        throw new Error('ORIGINAL_COMMAND_READBACK_REQUIRED:' + (evidence.cases[pending].restoreCommandId || evidence.cases[pending].commandId || 'unknown'));
      }
      if (definition.ids.every(key => evidence.cases[key]?.status === 'passed' && (key !== 'configuration.apply' || evidence.cases[key].restored))) continue;
      if (id === 'season.update') {
        record(id, blocked(id, 'NATIVE_EDIT_HANDOFF:season.update 当前品种/整地编辑使用原生ActionSheet/Modal，由main确认，不在non-native runner伪造')); continue;
      }
      if (id === 'weather') {
        const seasonId = fixtures.season, plotId = fixtures.plot, date = '2026-11-05';
        await navigate('/pages/season/season?id=' + seasonId); await tap('.tab[data-t="wx"]');
        const index = await runtime(`return p.data.wxRows.findIndex(row=>row.date===${JSON.stringify(date)});`);
        assert.ok(index >= 0, 'WEATHER_FIXTURE_DATE_MISSING');
        if (evidence.cases['weather.correct']?.status !== 'passed') {
          activeId = 'weather.correct';
          const before = await local(), commands = await journal();
          await tap(`.wx-line[data-i="${index}"]`); await input('#weather-temperature', '-4'); await tap('.sheet .sh-close'); await unchanged(before, commands);
          await tap(`.wx-line[data-i="${index}"]`); await input('#weather-temperature', '-4'); await input('#weather-rainfall', ''); await input('#weather-wind', '3'); await issue('weather.correct', commands, '.save-weather');
          await finish('weather.correct', commands, 'weather.correct', '/pages/season/season?id=' + seasonId, (local, cloud) => {
            for (const snapshot of [local, cloud]) { const day = snapshot.weather[plotId][date]; assert.equal(day.t, -4); assert.equal(day.p, null); assert.equal(day.wind, 3); }
          });
        }
        if (evidence.cases['weather.reset']?.status === 'passed') continue;
        activeId = 'weather.reset';
        const resetBefore = await local(), resetCommands = await journal();
        await tap('.tab[data-t="wx"]'); await tap(`.wx-line[data-i="${index}"]`); await tap('.chip[data-k="p"]'); await tap('.chip[data-k="wind"]'); await issue('weather.reset', resetCommands, '.reset-weather');
        await finish('weather.reset', resetCommands, 'weather.reset', '/pages/season/season?id=' + seasonId, (local, cloud) => {
          for (const snapshot of [local, cloud]) { const day = snapshot.weather[plotId][date]; assert.equal(day.t, day.apiValues.t); assert.ok(!Object.hasOwn(day.manualOverlay || {}, 't')); assert.equal(day.manualOverlay.p, null); assert.equal(day.manualOverlay.wind, 3); }
        });
        continue;
      }
      if (id === 'task.reopen') {
        const task = (await local()).tasks.find(row => row.id === fixtures.task);
        assert.ok(eligible(task), 'ORIGINAL_TASK_REFUSED');
        assert.ok(['done', 'dismissed'].includes(task.status), 'TASK_DONE_OR_DISMISSED_FIXTURE_REQUIRED');
        const route = '/pages/task/task?id=' + task.id, before = await local(), commands = await journal();
        await navigate(route); await navigate('/pages/index/index'); await unchanged(before, commands);
        await navigate(route); await issue(id, commands, '.reopen-task');
        await finish(id, commands, id, route, (local, cloud) => { for (const snapshot of [local, cloud]) assert.equal(snapshot.tasks.find(row => row.id === task.id).status, 'open'); });
      }
      if (id === 'recycle.restore' || id === 'season.restore') {
        const snapshot = await local(), collection = id === 'season.restore' ? 'seasons' : '';
        const target = id === 'season.restore' ? snapshot.seasons.find(row => eligible(row) && row.deletedAt) : ['costs', 'logs'].flatMap(name => snapshot[name].map(row => ({ ...row, collection: name }))).find(row => eligible(row) && row.deletedAt && !row.deletedWithSeason);
        assert.ok(target, 'EXISTING_SOFT_DELETED_RUN_FIXTURE_REQUIRED:' + id);
        const col = collection || target.collection, before = await local(), commands = await journal();
        await navigate('/subpackages/finance/trash/trash'); await navigate('/pages/index/index'); await unchanged(before, commands);
        await navigate('/subpackages/finance/trash/trash'); await issue(id, commands, `.restore-record[data-col="${col}"][data-id="${target.id}"]`);
        await finish(id, commands, id, '/subpackages/finance/trash/trash', (local, cloud) => { for (const item of [local, cloud]) assert.ok(!item[col].find(row => row.id === target.id).deletedAt); });
      }
      if (id === 'configuration.apply') {
        const before = await local(), commands = await journal(), original = before.tags.logStock !== false;
        await navigate('/subpackages/finance/tags/tags?tab=log'); await tap('.trow[data-n="施肥"]'); await input('.sheet input.input', '取消修改'); await tap('.sheet .sh-close'); await unchanged(before, commands);
        await issue(id, commands, '.toggle-log-stock');
        await finish(id, commands, id, '/subpackages/finance/tags/tags?tab=log', (local, cloud) => { for (const snapshot of [local, cloud]) assert.equal(snapshot.tags.logStock, !original); });
        const revertCommands = await journal();
        await issue(id, revertCommands, '.toggle-log-stock', true);
        const revert = await applied(revertCommands, id, id, true);
        const cloud = cloudSnapshot(admin, owner); protect(cloud);
        assert.equal(cloud.tags.logStock, original, 'CONFIGURATION_RESTORE_FAILED');
        assert.equal(productFingerprint(), fingerprint, 'PRODUCT_CHANGED_DURING_READBACK');
        record(id, { status: 'passed', restored: true, restoreCommandId: revert.command.commandId });
      }
    } catch (error) {
      const row = evidence.cases[activeId];
      if (row?.beforeCommands) {
        const restore = !!row.restoreBeforeCommands;
        try { await capture(restore ? row.restoreBeforeCommands : row.beforeCommands, activeId, activeId, restore); }
        catch (recoveryError) { record(activeId, { recoveryError: recoveryError.message }); }
      }
      record(activeId, { status: /REQUIRED|MISSING|REFUSED|HANDOFF/.test(error.message) ? 'blocked' : 'failed', reason: error.message });
    }
  }
  const unchangedProduct = productFingerprint() === fingerprint;
  for (const row of Object.values(evidence.cases)) row.currentCandidate = unchangedProduct && row.productFingerprint === fingerprint;
  evidence.finishedAt = new Date().toISOString(); persist(); return evidence;
}

if (require.main === module) {
  const index = process.argv.indexOf('--only');
  main({ only: index >= 0 ? process.argv[index + 1] : '' }).then(result => {
    console.log(JSON.stringify(result, null, 2));
    if (Object.values(result.cases).some(row => row.status !== 'passed')) process.exitCode = 1;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { CASES, main, initialEvidence, assertCancelStable, protectRecords };

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const filename = path.join(__dirname, '../../scripts/capability-page-remaining.js');
const source = fs.readFileSync(filename, 'utf8');
const { CASES, initialEvidence, assertCancelStable, protectRecords } = require('../../scripts/capability-page-remaining');
const domain = require('../utils/business-domain');

test('remaining runner限定6条真实页面路径和7个能力ID', () => {
  assert.equal(CASES.length, 6);
  assert.deepEqual(CASES.flatMap(row => row.ids), ['season.update', 'weather.correct', 'weather.reset', 'task.reopen', 'recycle.restore', 'season.restore', 'configuration.apply']);
  assert.ok(source.split('\n').length <= 250, 'runner must stay <=250 lines');
});

test('remaining runner只复用既有夹具并保留安全阻断', () => {
  assert.match(source, /ai-full-workflow\.json/);
  assert.match(source, /ORIGINAL_USER_RECORD_CHANGED/);
  assert.match(source, /PENDING_OPERATIONS/);
  assert.match(source, /EXISTING_SOFT_DELETED_RUN_FIXTURE_REQUIRED/);
  assert.match(source, /NATIVE_EDIT_HANDOFF/);
  assert.doesNotMatch(source, /wx\.showModal\s*=|getWXContext\s*=\s*\(\)|mock|fixture\s*=\s*\{\s*id:/);
});

function weatherFixture() {
  return { plots: [], seasons: [], costs: [], logs: [], tasks: [], memory: [], tags: domain.normalizeTags({}), weather: { p: { d: { t: 1, src: 'api' } } } };
}

test('取消只允许云读回一致的API天气刷新', () => {
  const before = weatherFixture(), after = weatherFixture(), cloud = weatherFixture();
  after.weather.p.d.t = 2; cloud.weather.p.d.t = 2;
  assert.doesNotThrow(() => assertCancelStable(before, after, cloud));
  cloud.weather.p.d.t = 3;
  assert.throws(() => assertCancelStable(before, after, cloud), /CANCEL_API_VERSION_MISMATCH/);
  const changed = weatherFixture(); changed.costs.push({ id: 'unexpected' });
  assert.throws(() => assertCancelStable(before, changed, before), /CANCEL_CHANGED_LOCAL_BUSINESS/);
});

test('运行证据追加attempt且不清空历史失败', () => {
  const attempts = [{ id: 'weather.reset', status: 'failed' }];
  const evidence = initialEvidence({ attempts }, 'owner', 'run', 'now');
  assert.deepEqual(evidence.attempts, attempts);
  assert.notEqual(evidence.attempts, attempts);
  assert.equal(evidence.cases['weather.reset'].status, 'failed');
  assert.equal(evidence.cases['weather.reset'].currentCandidate, false);
  assert.equal(evidence.acceptanceComplete, false);
});

test('passed cases and completed attempts retain their original candidate provenance', () => {
  const previous = { owner: 'owner', runId: 'run', productFingerprint: 'old', cases: { 'task.reopen': { status: 'passed', commandId: 'original' } }, attempts: [{ id: 'weather.correct', status: 'passed', commandId: 'weather-command', productFingerprint: 'old' }] };
  const same = initialEvidence(previous, 'owner', 'run', 'now', 'old');
  assert.equal(same.cases['task.reopen'].currentCandidate, true);
  assert.equal(same.cases['weather.correct'].currentCandidate, true);
  const changed = initialEvidence(same, 'owner', 'run', 'later', 'new');
  for (const row of Object.values(changed.cases)) { assert.equal(row.status, 'passed'); assert.equal(row.productFingerprint, 'old'); assert.equal(row.currentCandidate, false); }
  same.cases['task.reopen'].commandId = 'changed';
  assert.equal(previous.cases['task.reopen'].commandId, 'original');
  assert.equal(changed.cases['task.reopen'].commandId, 'original');
  assert.throws(() => initialEvidence(previous, 'other', 'run', 'now', 'old'), /OWNER_MISMATCH/);
  assert.throws(() => initialEvidence(previous, 'owner', 'other', 'now', 'old'), /RUN_MISMATCH/);
  const legacy = initialEvidence({ attempts: [{ id: 'task.reopen', status: 'passed' }] }, 'owner', 'run', 'now', 'new');
  assert.equal(legacy.cases['task.reopen'].currentCandidate, false);
  assert.equal(initialEvidence(legacy, 'owner', 'run', 'later', 'new').cases['task.reopen'].currentCandidate, false);
});

test('runtime protection and cancel reject every manual overlay and non-api source', () => {
  const before = weatherFixture(), after = weatherFixture(); after.weather.p.d.t = 2;
  const refs = new Map([['weather:p@d', domain.version(before.weather.p.d)]]);
  assert.doesNotThrow(() => protectRecords(before, after, refs));
  for (const invalid of [{ src: 'manual' }, { src: 'forecast' }, { manualOverlay: {} }, { manualOverlay: { t: 2 } }]) {
    const changed = weatherFixture(); Object.assign(changed.weather.p.d, { t: 2 }, invalid);
    assert.throws(() => protectRecords(before, changed, refs), /ORIGINAL_USER_RECORD_CHANGED/);
    assert.throws(() => assertCancelStable(before, changed, changed), /CANCEL_CHANGED_LOCAL_BUSINESS/);
    assert.throws(() => assertCancelStable(changed, after, after), /CANCEL_CHANGED_LOCAL_BUSINESS/);
    assert.throws(() => assertCancelStable(before, after, changed), /CANCEL_API_REFRESH_NOT_CLOUD_VERIFIED/);
  }
  const removed = weatherFixture(); delete removed.weather.p.d;
  assert.throws(() => protectRecords(before, removed, refs), /ORIGINAL_USER_RECORD_CHANGED/);
});

function runnerHarness({ failAt = 'navigation', only = 'configuration.apply' } = {}) {
  let evidence, issued = 0, flushes = 0, failed = false, fingerprint = 'candidate';
  const entries = [], snapshot = weatherFixture(), files = new Map();
  const owner = 'owner', runId = 'run', fixtures = { ready: true, season: 'run-season', plot: 'p', task: 'run-task' };
  snapshot.tags.logStock = true;
  snapshot.tasks.push({ id: fixtures.task, status: 'done' });
  const base = { owner, runId, before: weatherFixture() };
  const module = { exports: {} };
  const runtime = async (_, expression) => {
    if (expression.includes('await require("utils/sync.js").flush()')) {
      flushes++; entries.forEach(entry => { entry.status = 'cloudApplied'; });
      if (failAt === 'flush' && !failed) { failed = true; throw new Error('READBACK_HARNESS_FAILED'); }
      return true;
    }
    if (expression.includes('s.business.entry(')) return entries.at(-1);
    if (expression.includes('.map(entry=>entry.command.commandId)')) return entries.map(entry => entry.command.commandId);
    if (expression.includes('_commandJournal') && failAt === 'journal' && issued && !failed) { failed = true; throw new Error('JOURNAL_READBACK_FAILED'); }
    if (expression.includes('_commandJournal')) {
      const excluded = JSON.parse(expression.match(/!([\s\S]*?)\.includes\(entry.command.commandId\)/)?.[1] || '[]');
      return entries.filter(entry => !excluded.includes(entry.command.commandId));
    }
    if (expression.includes('wxRows.findIndex')) return 0;
    const collection = expression.match(/return s\.db\(\)\["(\w+)"\]/)?.[1];
    assert.ok(collection, expression);
    return structuredClone(snapshot[collection]);
  };
  const client = async (tool, flags) => {
    if (tool === 'automation_navigate' && issued && failAt === 'navigation' && !failed) { failed = true; throw new Error('READBACK_HARNESS_FAILED'); }
    if (tool !== 'automation_element_action' || !flags.includes('tap')) return;
    const selector = flags[flags.indexOf('--selector') + 1];
    const type = { '.toggle-log-stock': 'configuration.apply', '.reopen-task': 'task.reopen', '.save-weather': 'weather.correct', '.reset-weather': 'weather.reset' }[selector];
    if (!type) return;
    const previous = type === 'configuration.apply' ? structuredClone(snapshot.tags) : type === 'task.reopen' ? structuredClone(snapshot.tasks[0]) : structuredClone(snapshot.weather.p.d);
    if (type === 'configuration.apply') snapshot.tags.logStock = !snapshot.tags.logStock;
    if (type === 'task.reopen') snapshot.tasks[0].status = 'open';
    if (type === 'weather.correct') snapshot.weather.p['2026-11-05'] = { t: -4, p: null, wind: 3 };
    issued++;
    const collection = type === 'configuration.apply' ? 'tags' : type === 'task.reopen' ? 'tasks' : 'weather';
    const id = collection === 'tasks' ? fixtures.task : collection === 'weather' ? 'p@2026-11-05' : 'tags';
    entries.push({ command: { commandId: 'original-' + issued, commandType: type }, status: 'cloudApplied', changes: [{ collection, id, previous, next: structuredClone(domain.collectionRecord(snapshot, collection, id)) }] });
    if ((failAt === 'tap' || failAt === 'restore' && issued === 2) && !failed) { failed = true; throw new Error('ISSUED_TAP_RESPONSE_LOST'); }
  };
  const fakeFs = {
    existsSync: () => !!evidence,
    readFileSync: filename => filename.endsWith('remaining-evidence.json') ? evidence : JSON.stringify(filename.endsWith('ai-full-workflow.json') ? { owner, aiFixtures: fixtures } : base),
    writeFileSync: (filename, value) => files.set(filename, value),
    renameSync: filename => { evidence = files.get(filename); }
  };
  vm.runInNewContext(source, { module, require: name => name === 'node:fs' ? fakeFs : name === './regression-ide' ? { createClient: () => client, evaluate: runtime, runtimeIdentity: async () => ({ owner, status: 'authenticated', pending: 0, commands: 0 }), waitPage: async (_, route) => ({ path: route }) } : name === './cloud-admin' ? { ROOT: '/unused', createAdmin: () => ({}) } : name === './capability-ai-parallel' ? { productFingerprint: () => fingerprint, cloudSnapshot: () => structuredClone(snapshot) } : name.includes('business-domain') ? domain : require(name), process });
  return { run: () => module.exports.main({ only }), counts: () => ({ issued, flushes }), state: () => JSON.parse(evidence), changeProduct: () => { fingerprint = 'new-candidate'; } };
}

test('cloud-applied command survives navigation, flush and issued-tap readback failures without reissue', async () => {
  for (const failAt of ['navigation', 'flush', 'tap', 'journal']) {
    const harness = runnerHarness({ failAt });
    const first = await harness.run();
    assert.equal(first.cases['configuration.apply'].commandId, 'original-1');
    assert.notEqual(first.cases['configuration.apply'].status, 'passed');
    const counts = harness.counts(), second = await harness.run();
    assert.equal(second.cases['configuration.apply'].commandId, 'original-1');
    assert.match(second.cases['configuration.apply'].reason, /ORIGINAL_COMMAND_READBACK_REQUIRED/);
    assert.deepEqual(harness.counts(), counts);
    assert.ok(harness.state().attempts.length >= first.attempts.length);
  }
});

test('completed task rerun keeps passed evidence even though the fixture is already open', async () => {
  const harness = runnerHarness({ failAt: 'none', only: 'task.reopen' });
  const first = await harness.run(), second = await harness.run();
  assert.equal(first.cases['task.reopen'].status, 'passed');
  assert.equal(second.cases['task.reopen'].status, 'passed');
  assert.equal(second.cases['task.reopen'].currentCandidate, true);
  assert.equal(harness.counts().issued, 1);
  harness.changeProduct();
  const changed = await harness.run();
  assert.equal(changed.cases['task.reopen'].status, 'passed');
  assert.equal(changed.cases['task.reopen'].currentCandidate, false);
  assert.equal(harness.counts().issued, 1);
});

test('weather failures are recorded against the issued capability rather than the path group', async () => {
  for (const failAt of ['navigation', 'restore']) {
    const harness = runnerHarness({ only: 'weather', failAt });
    const first = await harness.run(), second = await harness.run();
    assert.equal(first.cases['weather.correct'].commandId, 'original-1');
    assert.equal(second.cases['weather.correct'].commandId, 'original-1');
    assert.equal(second.cases.weather, undefined);
    if (failAt === 'restore') { assert.equal(second.cases['weather.correct'].status, 'passed'); assert.equal(second.cases['weather.reset'].commandId, 'original-2'); }
    assert.equal(harness.counts().issued, failAt === 'restore' ? 2 : 1);
  }
});

test('configuration restoration preserves both issued IDs when its response is lost', async () => {
  const harness = runnerHarness({ failAt: 'restore' });
  const first = await harness.run(), second = await harness.run();
  assert.equal(first.cases['configuration.apply'].commandId, 'original-1');
  assert.equal(first.cases['configuration.apply'].restoreCommandId, 'original-2');
  assert.equal(second.cases['configuration.apply'].commandId, 'original-1');
  assert.equal(second.cases['configuration.apply'].restoreCommandId, 'original-2');
  assert.equal(harness.counts().issued, 2);
});

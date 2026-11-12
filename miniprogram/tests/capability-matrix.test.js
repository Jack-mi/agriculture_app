'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { capabilities, auditCoverage, renderReport, verifyEvidence } = require('../../scripts/capability-matrix');

test('50 commands are complete and profile stays on its dedicated non-AI path', () => {
  const commands = capabilities.filter(item => item.kind === 'command');
  assert.equal(commands.length, 50);
  assert.equal(new Set(commands.map(item => item.id)).size, 50);
  assert.deepEqual(new Set(commands.map(item => item.prd)), new Set(Array.from({ length: 25 }, (_, index) => `C${String(index + 1).padStart(2, '0')}`)));
  assert.equal(capabilities.filter(item => item.kind === 'query').length, 9);
  assert.deepEqual(capabilities.filter(item => item.kind === 'query').map(item => item.prd), Array.from({ length: 9 }, (_, index) => `Q0${index + 1}`));
  const profile = commands.find(item => item.id === 'profile.update');
  assert.equal(profile.prd, 'C24');
  assert.equal(profile.aiMode, 'dedicated/not-ai');
  assert.equal(profile.aiRequired, false);
  for (const item of capabilities) {
    for (const field of ['aiRequired', 'pageRequired', 'cloudRequired', 'cancelOrNegativeRequired', 'cleanupRequired']) assert.equal(typeof item[field], 'boolean', `${item.id}.${field}`);
  }
});

test('destructive operations are explicitly marked', () => {
  for (const id of ['plot.remove', 'season.purge', 'recycle.purge', 'recycle.empty', 'recurring.releaseOccurrence', 'cost.remove', 'log.remove', 'memory.forget']) {
    assert.equal(capabilities.find(item => item.id === id).risk, 'destructive', id);
  }
  assert.equal(capabilities.find(item => item.id === 'queryFinance').risk, 'read');
  assert.equal(capabilities.find(item => item.id === 'cost.create').risk, 'write');
});

function fixture(overrides = {}) {
  const item = {
    id: 'cost.create', prd: 'C05', kind: 'command', risk: 'write', aiRequired: true,
    aiMode: 'draft-confirm', pageRequired: true, cloudRequired: true,
    cancelOrNegativeRequired: true, cleanupRequired: true, aiTools: ['draft_cost'], pages: ['cost-edit'],
    ...overrides
  };
  const sources = {
    ai: "T('draft_cost', 'draft')", adapter: "AI_COMMAND_SCHEMAS; actionOperations; 'cost.create'",
    pages: { 'cost-edit': "store.executeBusiness('cost.create', payload)" },
    cloud: "domain.execute(snapshot, command); 'cost.create'",
    tests: [{ file: 'fixture.test.js', source: "test('cost.create C05')" }]
  };
  const e2eEvidence = { 'cost.create': { ai: true, page: true, cloud: true, cancelOrNegative: true, cleanup: true } };
  return { capabilities: [item], sources, e2eEvidence };
}

test('minimal fixture passes only with AI, page, cloud, test and cleanup evidence', () => {
  const audit = auditCoverage(fixture());
  assert.equal(audit.ok, true);
  assert.equal(audit.results[0].implemented, true);
  assert.equal(audit.results[0].verified, true);
});

for (const missing of ['ai', 'page', 'cloud', 'test', 'cleanup']) {
  test(`minimal fixture fails without ${missing}`, () => {
    const options = fixture();
    if (missing === 'ai') options.sources.ai = '';
    if (missing === 'page') options.sources.pages['cost-edit'] = '';
    if (missing === 'cloud') options.sources.cloud = '';
    if (missing === 'test') options.sources.tests = [];
    if (missing === 'cleanup') options.e2eEvidence['cost.create'].cleanup = false;
    const audit = auditCoverage(options);
    assert.equal(audit.ok, false);
    assert.ok(audit.results[0].missing.includes(missing), `${missing}: ${audit.results[0].missing}`);
  });
}

test('static implementation never implies E2E verification', () => {
  const options = fixture();
  options.e2eEvidence = {};
  const audit = auditCoverage(options);
  assert.equal(audit.results[0].implemented, true);
  assert.equal(audit.results[0].verified, false);
  assert.equal(audit.ok, false);
  const report = renderReport(audit);
  assert.match(report, /implemented=true verified=false/);
  assert.match(report, /Static presence is not E2E passed/);
  assert.match(report, /FAIL/);
});

test('static AI tools do not hide missing or failed real-model evidence', () => {
  for (const ai of [undefined, false, 'passed']) {
    const options = fixture();
    options.e2eEvidence['cost.create'].ai = ai;
    const audit = auditCoverage(options);
    assert.equal(audit.ok, false);
    assert.equal(audit.results[0].status, 'failed');
    assert.ok(audit.results[0].missing.includes('ai'));
  }
});

test('default repository audit exposes current gaps instead of a green result', () => {
  const audit = auditCoverage();
  assert.equal(audit.total, 59);
  assert.equal(audit.ok, false);
  assert.equal(audit.verified, 0);
  assert.ok(audit.failed > 0);
  assert.match(renderReport(audit), /Capability coverage: FAIL/);
});

test('old disconnected probe receipts cannot become full-chain acceptance', () => {
  for (const receipt of [{ ok: true, evidence: {} }, { schema: 1, results: {} }, null]) {
    const audit = verifyEvidence(receipt, { env: 'cloud1-d5gzevmwkdff99eb5', owner: 'fixture' });
    assert.equal(audit.ok, false);
    assert.equal(audit.verified, 0);
  }
});

test('partial page writes cannot overwrite AI proof or skip cleanup and candidate invalidation', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../scripts/capability-page-e2e.js'), 'utf8');
  assert.doesNotMatch(source, /Object\.assign\(run\.evidence\[id\], run\.pageEvidence\[id\]/);
  const receipt = { schema: 2, root: require('node:fs').realpathSync(require('node:path').join(__dirname, '../..')), inputHash: require('../../scripts/capability-matrix').inputHash(), environment: 'env', owner: 'owner', cloudCodeVerified: true, completedAt: new Date().toISOString(), evidence: {}, cleaned: false };
  assert.equal(verifyEvidence(receipt, { env: 'env', owner: 'owner' }).verified, 0);
  receipt.cleaned = true; receipt.invalidatedInputs = [{ inputHash: 'old' }];
  assert.equal(verifyEvidence(receipt, { env: 'env', owner: 'owner' }).verified, 0);
});

test('live workflow refuses original user records and defines unique explicit assertions', () => {
  const { safeChanges, scenarios, queryScenarios } = require('../../scripts/capability-page-e2e');
  assert.throws(() => safeChanges([{ collection: 'costs', id: 'original' }], new Set(['costs:original']), new Set()), /REFUSE_EXISTING_USER_RECORD/);
  assert.doesNotThrow(() => safeChanges([{ collection: 'costs', id: 'new' }], new Set(['costs:original']), new Set()));
  const originalTags = { accounts: [{ key: 'original-wallet', name: '原钱包', openingCents: 1000 }] };
  assert.throws(() => safeChanges([{ collection: 'tags', next: { accounts: [] } }], new Set(), new Set(), originalTags), /REFUSE_EXISTING_TAG_RECORD/);
  assert.doesNotThrow(() => safeChanges([{ collection: 'tags', next: { accounts: originalTags.accounts.concat({ key: 'test-wallet', name: '新测试钱包' }) } }], new Set(), new Set(), originalTags));
  const rows = scenarios({ name: 'fixture' });
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  assert.equal(rows.length, 50);
  assert.deepEqual(new Set(rows.map(row => row.id)), new Set(capabilities.filter(row => row.kind === 'command').map(row => row.id)));
  for (const row of rows) { assert.equal(typeof row.expect, 'function'); if (!row.nonAi) assert.ok(row.text); assert.ok(row.collection); }
  assert.deepEqual(new Set(queryScenarios({ name: 'fixture' }).map(row => row.id)), new Set(capabilities.filter(row => row.kind === 'query').map(row => row.id)));
});

test('pre-confirm check allows only test-season derived task refresh, not real writes', () => {
  const { assertNoBusinessWrite } = require('../../scripts/capability-page-e2e');
  const before = { tasks: [{ id: 'derived', seasonId: 'new', source: 'record', status: 'open' }], costs: [] };
  const after = { ...before, tasks: [{ ...before.tasks[0], status: 'expired' }] };
  assert.doesNotThrow(() => assertNoBusinessWrite(before, after, ['new']));
  assert.throws(() => assertNoBusinessWrite(before, after, []), /pre_confirm_business_write/);
  assert.throws(() => assertNoBusinessWrite(before, { ...after, costs: [{ id: 'new-cost', totalCents: 100 }] }, ['new']), /pre_confirm_business_write/);
});

test('weather cloud readback compares the day payload, retaining all observed weather fields', () => {
  const { cloudBusinessRecord } = require('../../scripts/capability-page-e2e');
  const domain = require('../utils/business-domain');
  const day = { t: -5, p: null, wind: 2, src: 'manual', apiValues: { t: null, p: null, wind: null }, manualOverlay: { t: -5, p: null, wind: 2 } };
  const remote = { ...day, _id: 'plot@2026-11-05', _openid: 'owner', plotId: 'plot', date: '2026-11-05', updatedAt: 123 };
  assert.equal(domain.version(cloudBusinessRecord('weather', remote)), domain.version(day));
  assert.notEqual(domain.version(cloudBusinessRecord('weather', { ...remote, t: 0 })), domain.version(day));
  assert.equal(remote.plotId, 'plot');
  assert.equal(cloudBusinessRecord('costs', remote), remote);
  assert.equal(cloudBusinessRecord('weather', null), null);
});

test('cancel checks permit independently cloud-verified API refreshes, never manual or business changes', () => {
  const { assertNoBusinessWrite } = require('../../scripts/capability-page-e2e');
  const domain = require('../utils/business-domain');
  const before = { weather: { p: { '2026-11-10': { t: 10, src: 'api' } } }, costs: [] };
  const after = { weather: { p: { '2026-11-10': { t: 11, src: 'api' } } }, costs: [] };
  const refs = [{ id: 'p@2026-11-10', version: domain.version(after.weather.p['2026-11-10']) }];
  assert.doesNotThrow(() => assertNoBusinessWrite(before, after, [], refs));
  assert.throws(() => assertNoBusinessWrite(before, after), /pre_confirm_business_write/);
  assert.throws(() => assertNoBusinessWrite(before, { ...after, costs: [{ id: 'unexpected' }] }, [], refs), /pre_confirm_business_write/);
  const manual = { ...after, weather: { p: { '2026-11-10': { t: 11, src: 'manual' } } } };
  assert.throws(() => assertNoBusinessWrite(before, manual, [], refs), /unverified_manual_weather_change/);
});

test('query acceptance rejects fake responses, missing sources, wrong versions and totals', () => {
  const { assertQueryReceipt } = require('../../scripts/capability-page-e2e');
  const domain = require('../utils/business-domain');
  const snapshot = { costs: [{ id: 'c1', seasonId: 's1', amount: 100, date: '2026-11-01' }], seasons: [{ id: 's1', plotId: 'p1' }], plots: [{ id: 'p1', area: 3 }] };
  const result = { ok: true, actions: [], stageDurations: { modelCalls: 1 }, toolTrace: ['记账:query_summary'], queryEvidence: [{ tool: 'query_summary', scope: { filter: { seasonId: 's1' } }, source: 'cloud', complete: true, truncated: false, warnings: [], sourceRefs: [{ collection: 'costs', id: 'c1' }], observedVersions: [{ collection: 'costs', id: 'c1', version: domain.version(snapshot.costs[0]) }], summary: { income: 0, expense: 100, net: -100, receivable: 0, payable: 0 } }] };
  const definition = { id: 'queryLedger', tools: ['query_summary'] };
  assert.doesNotThrow(() => assertQueryReceipt(definition, result, snapshot));
  for (const mutate of [value => value.actions.push({ type: 'cost.create' }), value => { value.stageDurations.modelCalls = 0; }, value => { value.queryEvidence = []; }, value => { delete value.queryEvidence[0].sourceRefs; }, value => { value.queryEvidence[0].summary.expense = 99; }, value => { value.queryEvidence[0].observedVersions[0].version = 'wrong'; }]) {
    const changed = JSON.parse(JSON.stringify(result)); mutate(changed);
    assert.throws(() => assertQueryReceipt(definition, changed, snapshot));
  }
});

test('query acceptance accepts either allowed original-record tool with authoritative evidence', () => {
  const { assertQueryReceipt } = require('../../scripts/capability-page-e2e');
  const domain = require('../utils/business-domain');
  const snapshot = { costs: [{ id: 'c1', seasonId: 's1', amount: 100, date: '2026-11-01' }], seasons: [{ id: 's1', plotId: 'p1' }], plots: [{ id: 'p1', area: 3 }] };
  const result = { ok: true, actions: [], stageDurations: { modelCalls: 1 }, toolTrace: ['记账:query_costs'], queryEvidence: [{ tool: 'query_costs', scope: { filter: {} }, source: 'cloud', complete: true, truncated: false, warnings: [], sourceRefs: [{ collection: 'costs', id: 'c1' }], observedVersions: [{ collection: 'costs', id: 'c1', version: domain.version(snapshot.costs[0]) }] }] };
  assert.doesNotThrow(() => assertQueryReceipt({ id: 'readRecord', tools: ['read_record', 'query_costs'] }, result, snapshot));
});

test('cleanup cannot run while the original request is unfinished and never writes in that case', async () => {
  const { cleanup } = require('../../scripts/capability-page-e2e');
  let writes = 0;
  const client = async tool => {
    assert.equal(tool, 'automation_evaluate');
    return { result: { result: { owner: 'owner', pending: 0, commands: 0 } } };
  };
  const admin = { wx() { writes++; }, query() { throw new Error('must_not_read_for_cleanup'); } };
  await assert.rejects(cleanup({ owner: 'owner', active: { id: 'original-request' } }, client, admin), /cleanup_unfinished_original_task/);
  assert.equal(writes, 0);
});

test('progress report keeps partial observations distinct from completed acceptance', () => {
  const { workflowStatus } = require('../../scripts/capability-page-e2e');
  const report = workflowStatus({ runId: 'fixture', evidence: { 'cost.create': { confirmed: true, cloudReadback: true } }, pageEvidence: { 'cost.create': { pageInteraction: true, cloudReadback: true, cancelVerified: true } }, active: { id: 'stock.move', reqId: 'original' } });
  assert.equal(report.acceptanceComplete, false);
  assert.equal(report.aiChainsObserved, 1); assert.equal(report.pageWritesObserved, 1);
  assert.equal(report.capabilities.length, 59); assert.equal(report.active.reqId, 'original');
});

test('live quota preflight matches server-only test-account exemption, not client source labels', () => {
  const { modelQuotaReached } = require('../../scripts/capability-page-e2e');
  let access;
  const admin = { query: expression => ({ rows: expression.includes('advisor_test_access_') ? access ? [access] : [] : [{ n: 30 }] }) };
  assert.equal(modelQuotaReached(admin, 'owner', '2026-11-10'), true);
  access = { _openid: 'other', unlimitedDailyRequests: true };
  assert.equal(modelQuotaReached(admin, 'owner', '2026-11-10'), true);
  access = { _openid: 'owner', unlimitedDailyRequests: 'true' };
  assert.equal(modelQuotaReached(admin, 'owner', '2026-11-10'), true);
  access = { _openid: 'owner', unlimitedDailyRequests: true };
  assert.equal(modelQuotaReached(admin, 'owner', '2026-11-10'), false);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { auditSnapshot } = require('../../scripts/audit-cost-allocations.js');
const { orderedQueryScenarios, missingTerminalDraft, scenarios, acceptanceToday } = require('../../scripts/capability-page-e2e.js');

const owner = 'owner-a';
const plots = [{ _openid: owner, id: 'p1', name: '东地', area: 10 }, { _openid: owner, id: 'p2', name: '西地', area: 20 }];
const seasons = [
  { _openid: owner, id: 's1', plotId: 'p1', crop: 'corn', sowDate: '2026-05-01', status: 'done', harvestDate: '2026-09-30' },
  { _openid: owner, id: 's2', plotId: 'p2', crop: 'wheat', sowDate: '2026-10-01', status: 'growing' }
];
const users = [{ _openid: owner }, { _openid: 'empty-account' }];

function fixture() {
  return {
    users, plots, seasons,
    costs: [
      { _openid: owner, id: 'ledger', dir: 'out', date: '2026-11-05', category: 'agri', totalCents: 10000, allocationLedger: [{ seasonId: 's2', originSeasonId: 's2', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unknown' } },
      { _openid: owner, id: 'legacy', dir: 'out', date: '2026-11-05', cat: 'agri', amount: 60, allocations: [{ seasonId: 's2', amount: 60 }], debt: null },
      { _openid: owner, id: 'multi', dir: 'out', date: '2026-11-05', category: 'mach', totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 4000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 6000, attributionState: 'active' }], settlement: { state: 'partial', party: '机手' }, settlements: [{ id: 'pay', amountCents: 2000, occurredOn: '2026-11-05' }] }
    ]
  };
}

test('生产三种旧账格式只读审计均兼容，空账户无需处理且输入不被改写', () => {
  const input = fixture(), before = JSON.stringify(input);
  const report = auditSnapshot(input, { today: '2026-11-18', identify: value => value });
  assert.equal(report.summary.registeredUsers, 2);
  assert.equal(report.summary.auditedAccounts, 2);
  assert.equal(report.summary.costs, 3);
  assert.equal(report.summary.requiredRepair, 0);
  assert.equal(report.summary.legacyLedger, 2);
  assert.equal(report.summary.legacyAllocations, 1);
  assert.equal(report.summary.multiSeason, 1);
  assert.equal(report.issues.length, 0);
  assert.equal(JSON.stringify(input), before);
});

test('回收站旧账只盘点不恢复，新按地账与跨季旧账可以同时存在', () => {
  const input = fixture();
  input.costs[0].deletedAt = '2026-11-10T00:00:00Z';
  input.costs.push({ _openid: owner, id: 'plot', dir: 'out', date: '2026-11-05', category: 'agri', totalCents: 5000, allocationKind: 'plot', allocationLedger: [{ plotId: 'p2', originPlotId: 'p2', seasonId: 's2', originSeasonId: 's2', amountCents: 5000, attributionState: 'active' }], settlement: { state: 'unknown' } });
  const report = auditSnapshot(input, { today: '2026-11-18' });
  assert.equal(report.summary.requiredRepair, 0);
  assert.equal(report.summary.plotMode, 1);
  assert.equal(report.accounts.find(account => account.costs).deleted, 1);
});

test('缺分摊、金额不一致、重复编号和缺账户归属必须列为修复项', () => {
  const input = fixture();
  input.costs[0].totalCents = 9999;
  input.costs[1].allocations = [];
  delete input.costs[1].seasonId;
  input.costs.push({ ...input.costs[2] }, { id: 'orphan', totalCents: 100, allocations: [{ seasonId: 's2', amount: 1 }] });
  const report = auditSnapshot(input, { today: '2026-11-18' });
  assert.ok(report.summary.requiredRepair >= 3);
  assert.ok(report.issues.some(issue => issue.reason === 'ALLOCATION_MISMATCH'));
  assert.ok(report.issues.some(issue => issue.reason === 'missing_allocation'));
  assert.ok(report.issues.some(issue => issue.reason === 'duplicate_record_id'));
  assert.ok(report.issues.some(issue => issue.reason === 'missing_owner'));
});

test('失效查询重跑时优先恢复原请求，不被其他查询阻断', () => {
  const rows = orderedQueryScenarios({ name: '验收', queryActive: { id: 'queryLedger' } });
  assert.equal(rows[0].id, 'queryLedger');
  assert.equal(orderedQueryScenarios({ name: '验收' })[0].id, 'queryDataAccount');
});

test('成功但未出草稿的原请求可以重试，待补槽请求不会被重复提交', () => {
  assert.equal(missingTerminalDraft({ status: 'succeeded', result: { actions: [] } }), true);
  assert.equal(missingTerminalDraft({ status: 'succeeded', result: { actions: [], interaction: { kind: 'clarify' } } }), false);
  assert.equal(missingTerminalDraft({ status: 'succeeded', result: { actions: [{ type: 'cost.remove' }] } }), false);
});

test('待办验收使用未来日期，避免新建即过期造成假冲突', () => {
  const run = { name: '验收' };
  const definition = scenarios(run).find(item => item.id === 'task.create');
  assert.ok(run.taskDate > new Date().toISOString().slice(0, 10));
  assert.match(definition.text, /请拟\d+月\d+日/);
  assert.doesNotMatch(definition.text, /11月13日/);
});

test('配置验收根据原偏好测试真实变更，待办改期也在未来', () => {
  const enabled = { name: '验收', before: { tags: { logStock: true } } };
  assert.match(scenarios(enabled).find(item => item.id === 'configuration.apply').text, /联动库存关闭/);
  const disabled = { name: '验收', before: { tags: { logStock: false } } };
  assert.match(scenarios(disabled).find(item => item.id === 'configuration.apply').text, /联动库存打开/);
  assert.ok(disabled.taskNextDate > disabled.taskDate);
});

test('验收预演使用上海当天，允许模型默认今天完成的草稿', () => {
  assert.equal(acceptanceToday(Date.parse('2026-11-18T16:30:00Z')), '2026-11-19');
  assert.equal(acceptanceToday(Date.parse('2026-11-18T12:00:00Z')), '2026-11-18');
});

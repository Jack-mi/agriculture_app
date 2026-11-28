'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const ROOT = path.resolve(__dirname, '../..');
const DIR = path.join(ROOT, '.archon/workflows/agri/.shared/scripts');
let lib;
test('新文件级复核 API 可加载', async () => { lib = await import(pathToFileURL(path.join(DIR, 'lib.ts')).href); });

test('文件分类与检查清单覆盖文档、金额、同步、生命周期、云端和 factory', () => {
  const cases = [
    ['docs/a.md', 'docs', ['scope', 'claims']],
    ['miniprogram/utils/store.js', 'mp', ['scope', 'sync']],
    ['miniprogram/pages/cost-edit/cost-edit.js', 'mp', ['scope', 'ledger', 'lifecycle']],
    ['miniprogram/pages/index/index.wxml', 'ui', ['scope']],
    ['miniprogram/app.json', 'ui', ['scope', 'claims']],
    ['cloudfunctions/userRecords/service.js', 'cloud', ['scope', 'sync']],
    ['tooling/factory/agri.sh', 'factory', ['scope']],
    ['miniprogram/tests/sample.test.js', 'tests', ['scope']],
  ];
  for (const [file, category, checks] of cases) {
    assert.equal(lib.categoryOf(file), category, file);
    assert.deepEqual(lib.lensesFor(file), checks, file);
  }
});
const finding = (detail = '缺少验证', file = 'docs/a.md', severity = 'P1') => ({ severity, kind: 'code', file, line: 1, detail });
const file = (p = 'docs/a.md', hash = 'h1') => ({ path: p, hash, status: 'M', category: 'docs' });
const state = () => lib.emptyState('/repo');
const result = extra => ({ status: 'completed', summary: '已核对', findings: [], loose_decisions: [], next_action: '无需修改', ...extra });
const selection = extra => ({
  root: '/repo', files: [file()], pending: ['docs/a.md'], previous: state(), policyHash: 'p1',
  candidateHash: 'c1', inputs: { focus: [], focusProvided: false, fresh: false, round: '' },
  counts: { changed_total: 1, pending: 1, loose_pending: 0, miniprogram_changed: 0, ui_changed: 0, reviewed_reused: 0 },
  ...extra,
});

test('暂存改名同时保留旧路径删除，带引号的新文件名不被 JSON 解码', () => temp(dir => {
  const git = args => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: dir, stdio: 'ignore' });
  git(['init', '-q']); put(dir, 'old.js', 'same'); git(['add', '.']); git(['commit', '-qm', 'fixture']);
  git(['mv', 'old.js', 'new.js']); put(dir, '"literal"', 'new');
  const changed = lib.changedFiles(dir);
  assert.ok(changed.some(f => f.path === 'old.js' && f.status === 'D'));
  assert.ok(changed.some(f => f.path === 'new.js'));
  assert.ok(changed.some(f => f.path === '"literal"'));
}));

test('checkout 指纹覆盖 regression roots 外的 skill、新文件、删除；不读凭据和外链', () => temp(dir => {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  put(dir, '.gitignore', '.env\n');
  put(dir, '.codex/skills/sample/SKILL.md', 'one');
  put(dir, '.env', 'only-fake-no-read');
  const before = lib.checkoutSnapshot(dir);
  assert.ok(before['.codex/skills/sample/SKILL.md']);
  assert.equal(before['.env'], undefined);
  put(dir, '.codex/skills/sample/SKILL.md', 'two');
  assert.notEqual(lib.checkoutSnapshot(dir)['.codex/skills/sample/SKILL.md'], before['.codex/skills/sample/SKILL.md']);
  fs.unlinkSync(path.join(dir, '.codex/skills/sample/SKILL.md'));
  assert.equal(lib.checkoutSnapshot(dir)['.codex/skills/sample/SKILL.md'], undefined);
  fs.symlinkSync(path.join(dir, '.env'), path.join(dir, 'external.js'));
  assert.match(lib.checkoutSnapshot(dir)['external.js'], /^symlink:/);
  assert.throws(() => lib.sourceHash(dir, { path: 'external.js', status: '??' }), /非普通文件/);
  assert.throws(() => lib.sourceHash(dir, { path: '.env', status: 'M' }), /敏感文件/);
}));

test('sandbox 证据按安全配置、引擎、通路失效，普通 policy 变化不触发重跑', () => temp(dir => {
  const { fingerprint, check } = require('../../tooling/factory/sandbox-evidence.cjs');
  for (const p of ['tooling/factory/archon.env', 'tooling/factory/sandbox-probe-fixture.sh',
    '.archon/workflows/agri/sandbox/commands/probe-read.md',
    '.archon/workflows/agri/.shared/scripts/sandbox-verdict.ts', '.archon/workflows/agri/.shared/scripts/safety.ts']) put(dir, p, 'fixture');
  const yaml = '    sandbox: &readonly\n      enabled: true\n      denyWrite: [\"/\"]\n';
  put(dir, '.archon/workflows/agri/review/review.yaml', yaml);
  const hash = fingerprint(dir); const receipt = path.join(dir, 'evidence.json');
  put(dir, 'evidence.json', { status: 'passed', runId: 'fixture', fingerprint: hash });
  assert.equal(check(dir, receipt).runId, 'fixture');
  put(dir, '.archon/workflows/agri/.shared/policy/scope.md', '普通复核标准变化');
  assert.equal(fingerprint(dir), hash);
  put(dir, '.archon/workflows/agri/review/review.yaml', yaml.replace('true', 'false'));
  assert.throws(() => check(dir, receipt), /变化/);
  put(dir, '.archon/workflows/agri/review/review.yaml', yaml);
  const channel = process.env.AGRI_FACTORY_CHANNEL;
  try {
    process.env.AGRI_FACTORY_CHANNEL = 'different-channel';
    assert.throws(() => check(dir, receipt), /变化/);
  } finally {
    if (channel === undefined) delete process.env.AGRI_FACTORY_CHANNEL; else process.env.AGRI_FACTORY_CHANNEL = channel;
  }
  put(dir, 'tooling/factory/archon.env', 'new-pin');
  assert.throws(() => check(dir, receipt), /变化/);
  const stale = spawnSync(process.execPath, [path.join(ROOT, 'tooling/factory/sandbox-evidence.cjs'), 'record', dir, receipt, 'run', hash], { encoding: 'utf8' });
  assert.notEqual(stale.status, 0);
}));

test('保存在仓库的引擎补丁有固定 base/pin 与可校验摘要', () => {
  const crypto = require('node:crypto');
  const base = path.join(ROOT, 'tooling/factory');
  const info = JSON.parse(fs.readFileSync(path.join(base, 'archon-patch.json')));
  assert.match(info.base, /^[0-9a-f]{40}$/); assert.match(info.pin, /^[0-9a-f]{40}$/);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(base, 'archon-sandbox.patch'))).digest('hex'), info.patchSha256);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(base, 'archon-sandbox.bundle'))).digest('hex'), info.bundleSha256);
  // bundle 是恢复材料：bundleRef 必须指向 pin，否则恢复时 checkout 不到声明的提交。
  const heads = execFileSync('git', ['bundle', 'list-heads', path.join(base, 'archon-sandbox.bundle')], { encoding: 'utf8' });
  assert.ok(heads.split('\n').some(line => line.trim() === `${info.pin} ${info.bundleRef}`), 'bundle 头提交必须是 pin');
});
const settle = extra => lib.settleReview({
  selection: selection(), result: result(), baselineHash: 'c1', candidateNow: 'c1',
  gateState: 'passed', ideStatus: '', ideStatusNote: '', ideStatusFailed: false, ideNodeState: 'completed',
  uiDecision: '', uiText: '', at: '2026-11-28T00:00:00Z', ...extra,
});
const temp = fn => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-state-'));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const put = (dir, p, value) => {
  const target = path.join(dir, p); fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
};

test('按文件复用：内容、规则、目标/HEAD 摘要、状态变化及 --fresh 都强制重审', () => {
  const s = state();
  s.entries['docs/a.md'] = { hash: 'h1', policy: 'p1', status: 'completed', findings: [] };
  assert.deepEqual(lib.computePending([file()], s, 'p1'), []);
  assert.deepEqual(lib.computePending([file()], s, 'p1', true), ['docs/a.md']);
  assert.deepEqual(lib.computePending([file()], s, 'p2'), ['docs/a.md']);
  assert.deepEqual(lib.computePending([file('docs/a.md', 'h2')], s, 'p1'), ['docs/a.md']);
  for (const status of ['blocked', 'awaiting_human', 'needs_changes']) {
    s.entries['docs/a.md'].status = status;
    assert.deepEqual(lib.computePending([file()], s, 'p1'), ['docs/a.md'], status);
  }
  s.entries['docs/a.md'].status = 'completed';
  s.entries['docs/a.md'].findings = [finding()];
  assert.deepEqual(lib.computePending([file()], s, 'p1'), ['docs/a.md']);
  s.entries['docs/a.md'].findings = [finding('待办', 'docs/a.md', 'P3')];
  assert.deepEqual(lib.computePending([file()], s, 'p1'), []);
});

test('focus 严格 JSON、空数组不扩大、范围外不计数', () => {
  const old = { ...process.env };
  try {
    process.env.INPUTS_FOCUS = '[]';
    process.env.INPUTS_FRESH = 'false';
    assert.deepEqual(lib.scopedChangedFiles([file()], lib.reviewInputs()), []);
    process.env.INPUTS_FOCUS = '["docs/a.md"]';
    assert.deepEqual(lib.scopedChangedFiles([file(), file('docs/b.md')], lib.reviewInputs()).map(f => f.path), ['docs/a.md']);
    for (const bad of ['[', '{}', '[null]', '["../a"]', '["/tmp/a"]', '["a\\\\nb"]']) {
      process.env.INPUTS_FOCUS = bad;
      assert.throws(() => lib.reviewInputs(), undefined, bad);
    }
    process.env.INPUTS_FOCUS = ''; process.env.INPUTS_FRESH = 'yes';
    assert.throws(() => lib.reviewInputs(), /fresh/);
  } finally {
    for (const k of ['INPUTS_FOCUS', 'INPUTS_FRESH']) {
      if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
    }
  }
});

test('所有汇总结论与 R0/模型独立：模型通过不能洗绿失败或跳过的机械门', () => {
  assert.equal(settle().report.verdict, 'passed');
  for (const gateState of ['failed', 'skipped']) assert.equal(settle({ gateState }).report.verdict, 'gate_failed');
  for (const status of ['blocked', 'awaiting_human', 'needs_changes']) {
    assert.equal(settle({ result: result({ status }) }).report.verdict,
      { blocked: 'blocked', awaiting_human: 'needs_human', needs_changes: 'needs_changes' }[status]);
  }
  assert.equal(settle({ result: undefined }).report.verdict, 'gate_failed');
  assert.equal(settle({ result: result({ findings: [finding()] }) }).report.verdict, 'needs_changes');
  assert.equal(settle({ uiDecision: 'reject', uiText: '窄屏遮挡' }).report.verdict, 'needs_changes');
  const empty = selection({ files: [], pending: [], counts: {} });
  assert.equal(settle({ selection: empty, result: undefined, gateState: 'skipped' }).report.verdict, 'nothing_to_review');
  // reviewer 结果整体不合规（某条裁决 reason 为空）：结论 fail-closed，但已报出的合法发现不能随之丢失。
  const broken = settle({ result: result({ findings: [finding()], loose_decisions: [{ id: 'x', verdict: 'resolved', reason: ' ' }] }) });
  assert.equal(broken.report.verdict, 'gate_failed');
  assert.equal(broken.report.blocking, 1);
  assert.equal(broken.report.findings.length, 1, '不合规结果里的合法发现要留在 loose_findings');
  assert.equal(broken.state.entries['docs/a.md'], undefined, '不合规结果不能把文件标成已审');
  assert.equal(settle({ result: result({ findings: [{ ...finding(), line: -1 }] }) }).report.findings.length, 0, '不合法的单条发现不保留');
  // R2 状态：ide 节点没运行（miniprogram_changed=0）时是 not_needed，运行了但 --ide off 才是 skipped。
  assert.equal(settle({ ideStatus: 'skipped' }).report.ide, 'not_needed');
  assert.equal(settle({ selection: selection({ counts: { miniprogram_changed: 1 } }), ideStatus: 'skipped' }).report.ide, 'skipped');
  assert.equal(settle({ ideStatus: 'failed' }).report.ide, 'failed', '真实状态不能被 not_needed 覆盖');
  // --ide auto 时 ide 节点本身失败/超时，ide_status 会被跳过：不能当成主动关 IDE 的 skipped 放行。
  const mp = selection({ counts: { miniprogram_changed: 1 } });
  const ideDied = settle({ selection: mp, ideNodeState: 'failed', ideStatus: '' });
  assert.equal(ideDied.report.verdict, 'gate_failed');
  assert.equal(ideDied.report.ide, 'failed');
  assert.match(ideDied.report.summary, /IDE 节点未完成（失败或超时）/);
  assert.equal(settle({ selection: mp, ideNodeState: 'completed', ideStatus: 'skipped' }).report.verdict, 'passed', 'ide 节点跑完且用户主动 --ide off 仍是 skipped');
  assert.equal(settle({ selection: mp, ideNodeState: 'completed', ideStatus: 'passed' }).report.verdict, 'passed');
  assert.equal(settle({ selection: mp, ideNodeState: 'completed', ideStatus: 'failed', ideStatusNote: '四 TAB 冒烟失败' }).report.verdict, 'gate_failed');
});

test('build-outcome：HEAD 守卫未通过时不接受 Builder 的 completed；守卫通过才看 Builder 状态', () => temp(dir => {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  put(dir, 'scripts/regression.js', 'module.exports = {};');
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', 'add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', 'commit', '-qm', 'fixture'], { cwd: dir, stdio: 'ignore' });
  const artifacts = path.join(dir, 'artifacts');
  fs.mkdirSync(path.join(artifacts, 'agri'), { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'agri', 'build-before.json'), JSON.stringify(lib.checkoutSnapshot(dir)));
  const run = nodes => {
    const outcomes = path.join(dir, 'node-outcomes.json');
    fs.writeFileSync(outcomes, JSON.stringify({ nodes }));
    return JSON.parse(execFileSync(process.execPath, [path.join(DIR, 'build-outcome.ts')], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, PACK_DIR: path.dirname(DIR), STATE_DIR: path.join(dir, 'state'), ARTIFACTS_DIR: artifacts, NODE_OUTCOMES_FILE: outcomes },
    }));
  };
  const builder = { node_id: 'build__builder', state: 'completed', output: { status: 'completed', summary: '已实现', next_action: '手动复核' } };
  const guard = ok => ({ node_id: 'build__head-guard', state: 'completed', output: { ok } });
  const blocked = run([builder, guard(false)]);
  assert.equal(blocked.status, 'blocked');
  assert.match(blocked.summary, /HEAD 守卫没有通过/);
  const ok = run([builder, guard(true)]);
  assert.equal(ok.status, 'completed');
  assert.equal(ok.summary, '已实现');
  assert.deepEqual(ok.changed_files, ['artifacts/agri/build-before.json', 'node-outcomes.json'], 'changed_files 来自前后源码指纹，不只信模型自报');
  const builderFailed = run([{ node_id: 'build__builder', state: 'failed' }, guard(true)]);
  assert.equal(builderFailed.status, 'blocked');
}));

test('UI：默认 IDE off 不通过，IDE 通过仍需人 approve，拒绝不能沿用', () => {
  const ui = selection({ counts: { ui_changed: 1, miniprogram_changed: 1, reviewed_reused: 0 } });
  assert.equal(settle({ selection: ui, ideStatus: 'skipped' }).report.verdict, 'needs_human');
  assert.equal(settle({ selection: ui, ideStatus: 'passed' }).report.verdict, 'needs_human');
  assert.equal(settle({ selection: ui, ideStatus: 'passed', uiDecision: 'approve' }).report.verdict, 'passed');
  assert.equal(settle({ selection: ui, ideStatus: 'failed', uiDecision: 'approve' }).report.verdict, 'gate_failed');
  assert.equal(settle({ selection: ui, ideStatus: 'passed', uiDecision: 'reject' }).report.verdict, 'needs_changes');
  assert.equal(settle({ ideStatus: 'blocked' }).report.verdict, 'blocked');
  const uiBlocked = settle({ selection: ui, ideStatus: 'blocked', ideStatusNote: 'R2 没有执行完：IDE 未登录' });
  assert.equal(uiBlocked.report.verdict, 'blocked');
  assert.match(uiBlocked.report.summary, /IDE 未登录/);
  const failed = settle({ ideStatus: 'failed', ideStatusNote: '本地检查未通过' });
  assert.match(failed.report.summary, /本地检查未通过/);
  assert.doesNotMatch(failed.report.summary, /IDE/);
  assert.equal(settle({ ideStatusFailed: true }).report.verdict, 'gate_failed');
});

test('候选失效/缺基线不写状态，也不修改输入；失败门禁仍保留模型发现', () => {
  for (const extra of [{ candidateNow: 'c2' }, { baselineHash: '' }]) {
    const s = selection(); const copy = JSON.stringify(s);
    const settled = settle({ selection: s, result: result({ findings: [finding()] }), ...extra });
    assert.equal(settled.shouldWrite, false);
    assert.equal(settled.report.verdict, 'invalidated');
    assert.equal(JSON.stringify(s), copy);
  }
  const failed = settle({ gateState: 'failed', result: result({ findings: [finding()] }) });
  assert.equal(failed.report.verdict, 'gate_failed');
  assert.equal(failed.state.entries['docs/a.md'].findings.length, 1);
});

test('游离发现跨候选、模型漏答、错误 ID、空理由、矛盾及重复裁决不会消失', () => {
  const f = finding('范围外问题', 'scripts/missing.js');
  const first = settle({ result: result({ findings: [f] }) });
  assert.equal(first.report.blocking, 1);
  const previous = first.state; const id = previous.loose_findings[0].id;
  const s = selection({ previous, files: [], pending: [], counts: {} });
  for (const loose_decisions of [[], [{ id: 'wrong', verdict: 'resolved', reason: '证据' }],
    [{ id, verdict: 'keep', reason: '仍成立' }],
    [{ id, verdict: 'resolved', reason: '' }],
    [{ id, verdict: 'resolved', reason: '已修' }, { id, verdict: 'invalid', reason: '无效' }]]) {
    const next = settle({ selection: s, result: result({ loose_decisions }) });
    assert.equal(next.state.loose_findings.length, 1, JSON.stringify(loose_decisions));
  }
  for (const verdict of ['resolved', 'invalid']) {
    const next = settle({ selection: s, result: result({ loose_decisions: [{ id, verdict, reason: '具体证据' }] }) });
    assert.equal(next.state.loose_findings.length, 0);
    assert.equal(next.report.verdict, 'passed');
  }
  const contradiction = settle({ selection: s, result: result({ findings: [f], loose_decisions: [{ id, verdict: 'resolved', reason: '矛盾' }] }) });
  assert.equal(contradiction.state.loose_findings.length, 1);
});

test('不完整 reviewer 不覆盖旧发现，新发现保存在 loose section，未知结构拒绝', () => {
  const previous = state();
  previous.entries['docs/a.md'] = { hash: 'h1', policy: 'p1', status: 'needs_changes', findings: [finding('旧发现')] };
  const next = settle({ selection: selection({ previous }), result: result({ status: 'blocked', findings: [finding('新发现')] }) });
  assert.equal(next.state.entries['docs/a.md'].findings[0].detail, '旧发现');
  assert.equal(next.state.loose_findings[0].finding.detail, '新发现');
  assert.equal(next.report.verdict, 'blocked');
  assert.equal(lib.validResult(result({ findings: [{ detail: '缺字段' }] })), false);
});

test('旧台账保守迁移：不复用旧审批，文件和游离发现均保留、原件不改', () => temp(dir => {
  const f = finding();
  const old = { version: 1, entries: { 'scope|docs/a.md': { findings: [f] }, 'claims|*': { findings: [f] }, 'scope|docs/b.md': { findings: [] } } };
  put(dir, 'agri/ledger.json', old);
  const before = fs.readFileSync(path.join(dir, 'agri/ledger.json'), 'utf8');
  const migrated = lib.readReviewState(dir, '/repo');
  assert.deepEqual(migrated.entries, {});
  assert.equal(migrated.loose_findings.length, 1);
  lib.writeReviewState(dir, migrated);
  assert.deepEqual(lib.readReviewState(dir, '/repo'), migrated);
  assert.equal(fs.readFileSync(path.join(dir, 'agri/ledger.json'), 'utf8'), before);
  assert.equal(fs.statSync(path.join(dir, 'agri/report.json')).mode & 0o777, 0o600);
}));

test('损坏报告/旧台账/错误项目不当空状态；无状态才初始化', () => temp(dir => {
  assert.deepEqual(lib.readReviewState(dir, '/repo'), state());
  put(dir, 'agri/ledger.json', '{');
  assert.throws(() => lib.readReviewState(dir, '/repo'));
  put(dir, 'agri/report.json', { version: 2, root: '/another', entries: {}, loose_findings: [] });
  assert.throws(() => lib.readReviewState(dir, '/repo'), /损坏|另一个/);
  put(dir, 'agri/report.json', { ...state(), entries: { bad: {} } });
  assert.throws(() => lib.readReviewState(dir, '/repo'), /损坏/);
}));

test('HEAD 守卫检查同名暂存内容变化；缺少基线的 verify 返回失败', () => temp(dir => {
  const git = args => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: dir, stdio: 'ignore' });
  git(['init', '-q']); put(dir, 'a.js', 'one'); git(['add', '.']); git(['commit', '-qm', 'fixture']);
  put(dir, 'a.js', 'two'); git(['add', '.']); const before = lib.headSnapshot(dir);
  put(dir, 'a.js', 'three'); git(['add', '.']); const after = lib.headSnapshot(dir);
  assert.deepEqual(before.staged, after.staged);
  assert.equal(lib.evaluateHeadGuard(before, after).ok, false);
  put(dir, 'scripts/regression.js', 'module.exports={}');
  const output = execFileSync(process.execPath, [path.join(DIR, 'head-guard.ts')], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, PACK_DIR: path.dirname(DIR), STATE_DIR: path.join(dir, 'state'), ARTIFACTS_DIR: path.join(dir, 'artifacts'), INPUTS_PHASE: 'verify' },
  });
  assert.equal(JSON.parse(output).ok, false);
  assert.equal(fs.existsSync(path.join(dir, 'artifacts/agri/head.json')), false);
}));

test('兼容 develop 只用单轮结果，未完成 build 不能判 local_verified', () => {
  const n = (node_id, output, state = 'completed') => ({ node_id, state, output });
  const base = [n('plan__investigator', { status: 'completed' }), n('build__build-outcome', { status: 'completed' })];
  for (const verdict of ['passed', 'needs_changes', 'gate_failed', 'invalidated', 'blocked', 'needs_human', 'nothing_to_review']) {
    assert.equal(lib.developOutcome([...base, n('review__settle', { verdict })]).outcome,
      verdict === 'passed' ? 'local_verified' : ['invalidated', 'blocked', 'needs_human'].includes(verdict) ? verdict : 'verification_failed');
  }
  assert.equal(lib.developOutcome([base[0]]).outcome, 'blocked');
  assert.equal(lib.developOutcome([n('plan__investigator', { status: 'awaiting_human' })]).outcome, 'needs_human');
});

test('CLI 参数错误在启动模型前拒绝，不能删除未解决发现', () => {
  const cases = [
    [['review', '--ide'], /--ide 缺少/],
    [['review', '--ide', 'yes'], /--ide 只接受/],
    [['review', '--wat'], /未知参数/],
    [['develop'], /develop 需要目标/],
    [['forget', '*'], /forget 已退役/],
    [['review', '--focus', '{}'], /focus 格式无效/],
  ];
  for (const [args, error] of cases) temp(dir => {
    const factory = path.join(dir, 'never-created');
    const run = spawnSync('bash', [path.join(ROOT, 'tooling/factory/agri.sh'), ...args], {
      encoding: 'utf8', env: { ...process.env, AGRI_ARCHON_DIR: path.join(dir, 'missing-engine'), AGRI_FACTORY_HOME: factory },
    });
    assert.notEqual(run.status, 0, args.join(' '));
    assert.doesNotMatch(run.stdout, /runId/);
    assert.match(run.stderr, error);
    assert.equal(fs.existsSync(factory), false, '错参不能创建配置或清理工具目录');
  });
});

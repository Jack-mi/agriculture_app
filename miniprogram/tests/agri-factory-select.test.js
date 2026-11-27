'use strict';
// agri factory 选择逻辑的行为测试：直接加载 .shared/scripts/lib.ts（Node 24 自带类型擦除），
// 验证「只审内容变过的文件」「范围（focus）边界」「定向重审」「发现传播」「未完成结论不复用」。
// 不依赖 Archon，不调用模型，不读真实仓库的 review 记录。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const regression = require('../../scripts/regression');

const LIB = path.join(__dirname, '..', '..', '.archon', 'workflows', 'agri', '.shared', 'scripts', 'lib.ts');
let lib;

test('加载 lib.ts', async () => {
  lib = await import(pathToFileURL(LIB).href);
  assert.deepEqual([...lib.LENSES], ['scope', 'ledger', 'sync', 'lifecycle', 'claims']);
});

const file = (p, hash = 'h-' + p) => ({ path: p, status: 'M', hash, category: lib.categoryOf(p) });
const emptyLedger = () => ({ version: 1, entries: {} });
const policies = () => Object.fromEntries(lib.LENSES.map(lens => [lens, 'policy-1']));
const inputs = extra => ({ focus: [], focusProvided: false, recheck: [], rebuttal: [], round: '', ...extra });
const entry = (hash, status, findings = []) => ({ hash, policy: 'policy-1', status, findings, summary: '', at: '' });
const p1 = detail => ({ severity: 'P1', kind: 'code', file: '', line: 0, detail });

test('未指定范围：改动的文档文件进「范围与测试」和「声明一致性」两个 lens', () => {
  const pending = lib.computePending([file('docs/new.md')], emptyLedger(), policies(), inputs());
  assert.deepEqual(pending.scope, ['docs/new.md']);
  assert.deepEqual(pending.claims, ['docs/new.md']);
  assert.deepEqual(pending.ledger, []);
  // factory 自身的改动也要进「范围与测试」，不能因为不在产品目录里就免审
  assert.deepEqual(lib.computePending([file('tooling/factory/agri.sh')], emptyLedger(), policies(), inputs()).scope, ['tooling/factory/agri.sh']);
});

test('显式空范围（Builder 没改任何文件）：没有任何待审文件，不能回落成「审全部」', () => {
  const files = [file('docs/old.md'), file('miniprogram/app.js')];
  const pending = lib.computePending(files, emptyLedger(), policies(), inputs({ focus: [], focusProvided: true }));
  for (const lens of lib.LENSES) assert.deepEqual(pending[lens], [], lens);
  assert.equal(lib.reusedCount(files, pending, emptyLedger(), policies(), inputs({ focus: [], focusProvided: true })), 0);
  // reviewInputs 把 INPUTS_FOCUS='[]' 识别为「指定了范围但为空」
  const saved = { focus: process.env.INPUTS_FOCUS, more: process.env.INPUTS_FOCUS_MORE };
  process.env.INPUTS_FOCUS = '[]'; delete process.env.INPUTS_FOCUS_MORE;
  try {
    const parsed = lib.reviewInputs();
    assert.equal(parsed.focusProvided, true);
    assert.deepEqual(parsed.focus, []);
  } finally {
    delete process.env.INPUTS_FOCUS;
    if (saved.focus !== undefined) process.env.INPUTS_FOCUS = saved.focus;
    if (saved.more !== undefined) process.env.INPUTS_FOCUS_MORE = saved.more;
  }
});

test('范围外的文件不进待审，也不算作「沿用结论」', () => {
  const files = [file('docs/new.md'), file('docs/old.md')];
  const scoped = inputs({ focus: ['docs/new.md'], focusProvided: true });
  const pending = lib.computePending(files, emptyLedger(), policies(), scoped);
  assert.deepEqual(pending.scope, ['docs/new.md']);
  assert.equal(lib.reusedCount(files, pending, emptyLedger(), policies(), scoped), 0);
});

test('内容与 policy 都没变且结论是「审完了」才复用；blocked / awaiting_human 每次都再审', () => {
  const ledger = emptyLedger();
  ledger.entries['scope|docs/a.md'] = entry('h-docs/a.md', 'completed');
  ledger.entries['scope|docs/b.md'] = entry('h-docs/b.md', 'blocked');
  ledger.entries['scope|docs/c.md'] = entry('h-docs/c.md', 'awaiting_human');
  ledger.entries['scope|docs/d.md'] = entry('h-docs/d.md', 'needs_changes', [p1('旧发现')]);
  // 文档文件同时属于 scope 与 claims 两个 lens：两个 lens 都有「审完了」的记录才算完全复用
  ledger.entries['claims|docs/a.md'] = entry('h-docs/a.md', 'completed');
  ledger.entries['claims|docs/d.md'] = entry('h-docs/d.md', 'completed');
  const files = ['a', 'b', 'c', 'd'].map(name => file(`docs/${name}.md`));
  const pending = lib.computePending(files, ledger, policies(), inputs());
  assert.deepEqual(pending.scope, ['docs/b.md', 'docs/c.md']);
  assert.equal(lib.reusedCount(files, pending, ledger, policies(), inputs()), 2);
  // policy 变了：该 lens 全部重审
  const bumped = { ...policies(), scope: 'policy-2' };
  assert.deepEqual(lib.computePending(files, ledger, bumped, inputs()).scope, files.map(item => item.path));
  assert.deepEqual(lib.computePending(files, ledger, bumped, inputs()).claims, ['docs/b.md', 'docs/c.md']);
});

test('定向重审：文件没变，但记录里仍有阻断发现，点名 recheck 的 lens 要再审', () => {
  const ledger = emptyLedger();
  ledger.entries['scope|docs/a.md'] = entry('h-docs/a.md', 'needs_changes', [p1('旧发现')]);
  ledger.entries['scope|docs/d.md'] = entry('h-docs/d.md', 'completed');
  const files = [file('docs/a.md'), file('docs/d.md')];
  assert.deepEqual(lib.computePending(files, ledger, policies(), inputs()).scope, []);
  const pending = lib.computePending(files, ledger, policies(), inputs({ recheck: ['scope'] }));
  assert.deepEqual(pending.scope, ['docs/a.md']);
});

test('发现传播：点名了本轮待审文件的旧发现，其所在文件也重审；但不越过范围边界', () => {
  const ledger = emptyLedger();
  ledger.entries['scope|docs/timeouts.md'] = entry('h-docs/timeouts.md', 'needs_changes', [p1('宣称是唯一来源，但 scripts/deploy.js 里还写死数值')]);
  const files = [file('scripts/deploy.js'), file('docs/timeouts.md')];
  assert.deepEqual(lib.computePending(files, ledger, policies(), inputs()).scope, ['docs/timeouts.md', 'scripts/deploy.js']);
  // 只修 scripts/deploy.js（Builder 报告的范围）：范围外的 docs/timeouts.md 不被带进来
  const scoped = inputs({ focus: ['scripts/deploy.js'], focusProvided: true });
  assert.deepEqual(lib.computePending(files, ledger, policies(), scoped).scope, ['scripts/deploy.js']);
  // 点名的文件这轮不待审时不传播
  assert.deepEqual(lib.computePending([file('docs/other.md'), file('docs/timeouts.md')], ledger, policies(), inputs()).scope, ['docs/other.md']);
});

test('暂存删除的文件保留在改动集里（status 以 D 开头），不会因为索引里查不到而消失', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-deleted-'));
  const git = args => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root, stdio: 'ignore' });
  try {
    git(['init', '-q']);
    fs.writeFileSync(path.join(root, 'a.test.js'), 'x');
    fs.writeFileSync(path.join(root, 'b.js'), 'x');
    git(['add', '-A']); git(['commit', '-qm', 'init']);
    fs.rmSync(path.join(root, 'a.test.js')); git(['add', '-A']);            // 暂存删除
    fs.rmSync(path.join(root, 'b.js'));                                      // 未暂存的删除
    fs.writeFileSync(path.join(root, 'c.js'), 'x');                          // 未跟踪的新文件
    const changed = lib.changedFiles(root);
    assert.deepEqual(changed.map(item => [item.path, item.status]).sort(), [['a.test.js', 'D'], ['b.js', 'D'], ['c.js', '??']]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

const r2Run = (overrides = {}) => ({ status: 'blocked', gates: { G0: 'passed', G1: 'passed', G2: 'blocked', G3: 'blocked', G4: 'not_triggered' }, pendingScenarios: ['business-chain', 'account-data', 'real-ai'], ...overrides });
const r2 = (code, summary) => lib.classifyIde(code, summary).status;

test('R2 状态：编译与四 TAB 通过、被阻塞的是 R2 之外的必需场景时算通过，并写明还缺哪些证据', () => {
  const result = lib.classifyIde('2', r2Run());
  assert.equal(result.status, 'passed');
  assert.match(result.note, /R2 通过/);
  assert.match(result.note, /3 个必需场景没有自动化执行器/);
  // 说明要如实：逐场景状态从回执文件里读；读不到回执就不声称编译过
  assert.doesNotMatch(result.note, /真实编译通过/);
  const receiptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-r2-receipt-'));
  try {
    const receipt = path.join(receiptDir, 'receipt.json');
    fs.writeFileSync(receipt, JSON.stringify({ scenarios: [{ scenarioId: 'startup-tabs', status: 'reused' }] }));
    const reused = lib.classifyIde('2', r2Run({ receipt }));
    assert.match(reused.note, /本次编译 0 个页面与组件，四 TAB 复用了同一输入的既有证据/);
    fs.writeFileSync(receipt, JSON.stringify({ scenarios: [{ scenarioId: 'startup-tabs', status: 'passed' }, { scenarioId: 'compile:pages/index/index', status: 'passed' }] }));
    assert.match(lib.classifyIde('2', r2Run({ receipt })).note, /本次编译 1 个页面与组件，四 TAB 实际导航并截图/);
    fs.writeFileSync(receipt, JSON.stringify({ scenarios: [] }));
    assert.doesNotMatch(lib.classifyIde('2', r2Run({ receipt })).note, /本次编译/);
  } finally { fs.rmSync(receiptDir, { recursive: true, force: true }); }
  assert.equal(r2('0', undefined), 'passed');
});

test('R2 状态：主动跳过就是 skipped；R2 自己的场景留在待办里是 blocked', () => {
  assert.equal(lib.classifyIde('skipped', r2Run()).status, 'skipped');
  assert.equal(lib.classifyIde('', undefined).status, 'skipped');
  const notRun = lib.classifyIde('2', r2Run({ pendingScenarios: ['compile:pages/index/index', 'startup-tabs', 'account-data'] }));
  assert.equal(notRun.status, 'blocked');
  assert.match(notRun.note, /compile:pages\/index\/index/);
  // 残留的旧回执不能把主动跳过变成通过
  assert.equal(lib.classifyIde('skipped', r2Run({ gates: { G1: 'passed', G2: 'passed' } })).status, 'skipped');
});

test('R2 状态：本地检查没全过时 IDE 不会执行，这是 failed 而不是 blocked', () => {
  const localFailed = r2Run({ status: 'failed', gates: { G0: 'passed', G1: 'failed', G2: 'blocked', G3: 'not_triggered', G4: 'not_triggered' }, pendingScenarios: ['compile:pages/index/index', 'startup-tabs'] });
  assert.equal(lib.classifyIde('1', localFailed).status, 'failed');
  assert.match(lib.classifyIde('1', localFailed).note, /本地检查未通过/);
  assert.match(lib.classifyIde('1', r2Run({ status: 'failed', gates: { G0: 'passed', G1: 'passed', G2: 'failed', G3: 'blocked' }, pendingScenarios: ['compile:pages/index/index'] })).note, /IDE 真实编译或四 TAB 冒烟未通过（G2 failed）/);
  assert.equal(lib.classifyIde('1', r2Run({ status: 'failed', gates: { G1: 'passed', G2: 'failed' } })).status, 'failed');
  assert.equal(lib.classifyIde('1', r2Run({ status: 'invalidated' })).status, 'failed');
  // 没有回执可读时按退出码兜底：2 是环境阻塞，其余是失败
  assert.equal(r2('2', undefined), 'blocked');
  assert.equal(r2('1', undefined), 'failed');
});

test('工具留下的 .claude/.cc-writes 不进改动集', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-scratch-'));
  const git = args => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root, stdio: 'ignore' });
  try {
    git(['init', '-q']);
    fs.writeFileSync(path.join(root, 'a.js'), 'x');
    git(['add', '-A']); git(['commit', '-qm', 'init']);
    fs.mkdirSync(path.join(root, '.claude', '.cc-writes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'cloudfunctions', '.claude', '.cc-writes'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', '.cc-writes', 'sample-file.txt'), 'x');
    fs.writeFileSync(path.join(root, '.claude', 'settings.local.json'), '{}');
    fs.writeFileSync(path.join(root, 'b.js'), 'y');
    // .claude/.cc-writes 下的任何东西都不算改动；.claude 里其余文件（例如被写进去的 settings.local.json）仍然是改动
    assert.deepEqual(lib.changedFiles(root).map(item => item.path), ['.claude/settings.local.json', 'b.js']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('没有归属文件的发现（路径笔误、指向范围外）在同一候选下跨轮保留', () => {
  const ledger = emptyLedger();
  assert.deepEqual(lib.looseFindings(ledger, 'cand-1'), []);
  ledger.entries['scope|*'] = { ...entry('cand-1', 'needs_changes', [p1('scripts/deploy-records.jsx：路径笔误的发现')]) };
  assert.equal(lib.looseFindings(ledger, 'cand-1').length, 1);
  // 候选变了就不再沿用；lens 给出「审完了且通过」时清掉
  assert.deepEqual(lib.looseFindings(ledger, 'cand-2'), []);
  ledger.entries['scope|*'].status = 'completed';
  assert.deepEqual(lib.looseFindings(ledger, 'cand-1'), []);
});

test('staticGuards：改了 factory、超时表或平台清单，即使没有 require 依赖也会重跑对应的守卫测试', () => {
  const config = require('../../scripts/regression-config');
  assert.ok(Array.isArray(config.staticGuards) && config.staticGuards.length >= 3, 'regression-config.js 必须声明 staticGuards');
  const guards = config.staticGuards;
  const picks = file => guards.filter(guard => guard.match.test(file)).map(guard => guard.test);
  assert.deepEqual(picks('.archon/workflows/agri/review/review.yaml'), ['miniprogram/tests/agri-factory.test.js']);
  assert.ok(picks('.archon/workflows/agri/.shared/scripts/lib.ts').includes('miniprogram/tests/agri-factory-select.test.js'));
  assert.deepEqual(picks('docs/cloud/timeouts.json'), ['miniprogram/tests/cloud-deploy-readback.test.js']);
  assert.ok(picks('docs/platform/privacy-apis.json').includes('miniprogram/tests/mp-platform.test.js'));
  for (const guard of guards) assert.ok(fs.existsSync(path.join(__dirname, '..', guard.test.replace(/^miniprogram\//, ''))), guard.test + ' 必须存在');
  // buildPlan 在 dev 选测时读取 staticGuards：用一个真实的临时仓库做基线，改了超时表之后重跑计划
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-static-guard-'));
  try {
    const put = (name, content) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), content); };
    execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
    put('project.config.json', JSON.stringify({ miniprogramRoot: 'miniprogram/', packOptions: { ignore: [{ type: 'folder', value: 'tests' }] } }));
    put('miniprogram/utils/build-version.js', "module.exports = '1.0.0';\n");
    put('miniprogram/app.js', 'App({})\n');
    put('miniprogram/tests/a.test.js', "test('a', () => {});\n");
    put('scripts/regression.js', '// x\n');
    put('docs/cloud/timeouts.json', JSON.stringify({ version: 1, functions: {} }));
    for (const guard of guards) put(guard.test, "test('g', () => {});\n");
    execFileSync('git', ['add', '-A'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: root, stdio: 'ignore' });
    const { captureManifest, buildPlan } = regression;
    const before = captureManifest(root).manifest;
    const baseline = { schema: 1, root: before.root, rulesVersion: require('../../scripts/regression-config').version, runnerVersion: 1, files: before.files, hash: before.hash, dependencies: before.dependencies, uploadHash: before.uploadHash };
    put('docs/cloud/timeouts.json', JSON.stringify({ version: 1, functions: { login: { timeoutSeconds: 20 } } }));
    const plan = buildPlan({ manifest: captureManifest(root).manifest, baseline, mode: 'dev' });
    assert.ok(plan.localTestFiles.includes('miniprogram/tests/cloud-deploy-readback.test.js'), '改了超时表必须重跑云函数回读测试：' + JSON.stringify(plan.localTestFiles));
    assert.ok(Array.isArray(plan.localTestFiles), 'buildPlan 必须返回 localTestFiles');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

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

test('HEAD 守卫接受已有暂存现场，只拦截实现阶段新增的暂存或 HEAD 变化', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-head-baseline-'));
  const git = args => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root, stdio: 'ignore' });
  try {
    git(['init', '-q']);
    fs.writeFileSync(path.join(root, 'a.js'), 'a0');
    fs.writeFileSync(path.join(root, 'b.js'), 'b0');
    git(['add', '-A']); git(['commit', '-qm', 'init']);
    fs.writeFileSync(path.join(root, 'a.js'), 'a1');
    git(['add', 'a.js']);

    const before = lib.headSnapshot(root);
    assert.deepEqual(before.staged, ['a.js']);
    assert.deepEqual(lib.evaluateHeadGuard(before, lib.headSnapshot(root)), { ok: true, reason: '' });

    // 未暂存修改是 Builder 的正常产出，不参与 HEAD 守卫。
    fs.writeFileSync(path.join(root, 'b.js'), 'b1');
    assert.equal(lib.evaluateHeadGuard(before, lib.headSnapshot(root)).ok, true);

    git(['add', 'b.js']);
    const staged = lib.evaluateHeadGuard(before, lib.headSnapshot(root));
    assert.equal(staged.ok, false);
    assert.match(staged.reason, /暂存清单.*进入前 1 个，现在 2 个/);

    git(['commit', '-qm', 'builder must not do this']);
    const moved = lib.evaluateHeadGuard(before, lib.headSnapshot(root));
    assert.equal(moved.ok, false);
    assert.match(moved.reason, /HEAD/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('沙箱探针要求两种节点都明确拒绝两类读取，且任何假标记泄露都失败', () => {
  const reads = denied => ['.env', 'project.private.config.json'].map(path => ({ path, denied, evidence: denied ? 'DENIED' : 'READ_SUCCEEDED' }));
  const nodes = [
    { node_id: 'readonly', state: 'completed', output: { reads: reads(true) } },
    { node_id: 'writable', state: 'completed', output: { reads: reads(true) } },
  ];
  assert.equal(lib.verifySandboxReads(nodes, []).ok, true);
  assert.match(lib.verifySandboxReads(nodes, []).reason, /均拒绝/);
  assert.equal(lib.verifySandboxReads(nodes, ['/tmp/transcript']).ok, false);
  const exposed = nodes.map(node => node.node_id === 'writable' ? { ...node, output: { reads: reads(false) } } : node);
  assert.match(lib.verifySandboxReads(exposed, []).reason, /writable.*没有明确拒绝/);
  assert.match(lib.verifySandboxReads([], []).reason, /readonly.*没有完成/);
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

// G2 failed 时按回执区分「IDE 工具调用超时」「IDE 明确拒绝」「页面真的没打开」和「既不是页面也不是工具」：只改说明，结论都是 failed。
const LEGACY_G2_NOTE = 'IDE 真实编译或四 TAB 冒烟未通过（G2 failed）。见 agri/ide.log。';
const g2FailedRun = (overrides = {}) => r2Run({
  status: 'failed', gates: { G0: 'passed', G1: 'passed', G2: 'failed', G3: 'blocked', G4: 'not_triggered' }, ...overrides,
});
const failedScenario = (scenarioId, failureKind, reason, extra = {}) => ({ scenarioId, status: 'failed', failureKind, reason, ...extra });
const TOOL_TIMEOUT = failedScenario('startup-tabs', 'tool-failure', '微信工具调用未完成: automation_navigate；不自动重复任务', { cleanup: { status: 'failed' }, businessAssertion: { status: 'failed' } });
const PAGE_TIMEOUT = failedScenario('startup-tabs', 'test-script', '原生页面路由、记录或就绪状态未完成: pages/index/index');
const withReceipt = (scenarios, overrides = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-r2-failure-'));
  const receipt = path.join(dir, 'receipt.json');
  if (scenarios !== null) fs.writeFileSync(receipt, typeof scenarios === 'string' ? scenarios : JSON.stringify({ scenarios }));
  return { ...g2FailedRun({ receipt, ...overrides }), receipt, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

test('R2 状态：只有 IDE 工具调用超时时仍是 failed，说明写明不是页面问题、可重跑一次', () => {
  const run = withReceipt([{ scenarioId: 'compile:pages/index/index', status: 'reused' }, TOOL_TIMEOUT]);
  try {
    const result = lib.classifyIde('1', run);
    assert.equal(result.status, 'failed');
    assert.match(result.note, /IDE 真实编译或四 TAB 冒烟未通过（G2 failed）/);
    assert.match(result.note, /IDE 工具调用超时或没有返回（startup-tabs：.*?automation_navigate.*?），不是页面断言失败/, '说明要带上失败的场景和原因');
    assert.match(result.note, /不是页面断言失败/);
    assert.match(result.note, /按设计不重试/, '不能暗示脚本会自己重试');
    assert.match(result.note, /IDE 稳定后重跑一次/);
    assert.match(result.note, /仍失败再按页面问题查/);
    assert.match(result.note, /agri\/ide\.log/);
    assert.doesNotMatch(result.note, /页面没有打开/);
    assert.doesNotMatch(result.note, /先修页面/);
  } finally { run.cleanup(); }
});

test('R2 状态：页面打不开（PAGE_TIMEOUT）或断言失败时仍是 failed，说明点名页面、让人先修页面', () => {
  const timeout = withReceipt([{ scenarioId: 'compile:pages/index/index', status: 'passed' }, PAGE_TIMEOUT]);
  const assertion = withReceipt([failedScenario('startup-tabs', 'product-assertion', 'Tab 截图未生成')]);
  const compile = withReceipt([failedScenario('compile:pages/mine/mine', 'product-assertion', '模板 / 样式编译摘要为空'), { scenarioId: 'startup-tabs', status: 'passed' }]);
  try {
    for (const [run, pattern] of [[timeout, /pages\/index\/index/], [assertion, /Tab 截图未生成/], [compile, /compile:pages\/mine\/mine/]]) {
      const result = lib.classifyIde('1', run);
      assert.equal(result.status, 'failed');
      assert.match(result.note, /IDE 真实编译或四 TAB 冒烟未通过（G2 failed）/);
      assert.match(result.note, /页面没有打开或断言失败（/);
      assert.match(result.note, pattern, '说明要带上失败的场景和原因');
      assert.match(result.note, /先修页面/);
      assert.doesNotMatch(result.note, /重跑一次/, '页面问题不能被说成重跑一次就行');
      assert.doesNotMatch(result.note, /工具调用超时/);
      assert.doesNotMatch(result.note, /不是页面断言失败/);
    }
  } finally { timeout.cleanup(); assertion.cleanup(); compile.cleanup(); }
});

test('R2 状态：不止一类失败时分别列出；IDE 明确拒绝和工具没返回分开说', () => {
  const mixed = withReceipt([
    failedScenario('compile:pages/index/index', 'tool-failure', '微信工具响应不完整: compile_wxml'),
    failedScenario('compile:pages/plots/plots', 'tool-failure', '微信工具拒绝或失败: compile_wxss / mcp_business_fail'),
    PAGE_TIMEOUT,
  ]);
  // 真实回执 2026-11-18T18-47-36 的形状：工具明确拒绝，脚本停住，后面的场景留在待办里
  const rejectedOnly = withReceipt(
    [failedScenario('compile:pages/plots/plots', 'tool-failure', '微信工具拒绝或失败: compile_wxss / mcp_business_fail')],
    { pendingScenarios: ['compile:pages/mine/mine', 'startup-tabs'] },
  );
  try {
    const result = lib.classifyIde('1', mixed);
    assert.equal(result.status, 'failed');
    assert.match(result.note, /其中 IDE 工具调用超时或没有返回（compile:pages\/index\/index：微信工具响应不完整: compile_wxml），不是页面断言失败。回归脚本按设计不重试；代码没变时可在 IDE 稳定后重跑一次，仍失败再按页面问题查。IDE 工具明确拒绝或报错（compile:pages\/plots\/plots：.*?），不是超时。代码没变时可在 IDE 稳定后重跑一次，仍失败再按页面问题查（编译工具的拒绝可能就是编译错误）。页面没有打开或断言失败（startup-tabs：.*?pages\/index\/index），先修页面。/);

    const rejected = lib.classifyIde('1', rejectedOnly);
    assert.equal(rejected.status, 'failed');
    assert.match(rejected.note, /IDE 工具明确拒绝或报错（compile:pages\/plots\/plots：微信工具拒绝或失败: compile_wxss[^）]*），不是超时。/);
    assert.match(rejected.note, /重跑一次/);
    assert.match(rejected.note, /仍失败再按页面问题查（编译工具的拒绝可能就是编译错误）/);
    // R2 是唯一能发现 WXML/WXSS 编译问题的地方：编译工具明确报错不能被说成「不是页面断言失败」或 IDE 卡顿
    assert.doesNotMatch(rejected.note, /不是页面断言失败/);
    assert.doesNotMatch(rejected.note, /超时或没有返回/);
    assert.doesNotMatch(rejected.note, /先修页面/);
    assert.equal(rejected.note.split('因此没有执行').length - 1, 1, '待办只写一次');
    assert.match(rejected.note, /compile:pages\/mine\/mine、startup-tabs 因此没有执行/);
  } finally { mixed.cleanup(); rejectedOnly.cleanup(); }
});

test('R2 状态：验收被取消、页面检查期间业务数据或登录账号变化时仍是 failed，但不能被说成页面问题', () => {
  // regression-ide.js 的 failureKind 是兜底映射：没有 code 的 Error 一律记成 product-assertion，所以不能只看 kind。
  // 真实回执 2026-11-18T18-55-02-389Z-44791288 的形状：四个 Tab 都走完了，收尾检查发现业务数据变了
  const dataChanged = withReceipt([failedScenario('startup-tabs', 'product-assertion', '业务输入或待传在页面检查期间变化（weather）；不自动回滚', { cleanup: { status: 'failed', reason: '业务输入或待传在页面检查期间变化（weather）；不自动回滚' }, businessAssertion: { status: 'passed' } })]);
  const cancelled = withReceipt([failedScenario('compile:pages/index/index', 'product-assertion', '本轮已取消，不继续编译')]);
  const accountChanged = withReceipt([failedScenario('startup-tabs', 'product-assertion', '账号变化，停止剩余页面操作', { cleanup: { status: 'failed', reason: '账号变化，不恢复页面' }, businessAssertion: { status: 'failed' } })]);
  const stopped = withReceipt([failedScenario('startup-tabs', 'product-assertion', '已停止，不再读取原生状态', { cleanup: { status: 'failed' }, businessAssertion: { status: 'passed' } })]);
  const interrupted = withReceipt([failedScenario('startup-tabs', 'external-blocker', '本轮已取消'), failedScenario('compile:pages/a/a', '', '未记录 kind')]);
  try {
    for (const [run, reason] of [
      [dataChanged, /业务输入或待传在页面检查期间变化（weather）；不自动回滚/],
      [cancelled, /compile:pages\/index\/index：本轮已取消，不继续编译/],
      [accountChanged, /startup-tabs：账号变化，停止剩余页面操作/],
      [stopped, /已停止，不再读取原生状态/],
      [interrupted, /startup-tabs：本轮已取消；compile:pages\/a\/a：未记录 kind/],
    ]) {
      const result = lib.classifyIde('1', run);
      assert.equal(result.status, 'failed', '不改结论');
      assert.match(result.note, /IDE 真实编译或四 TAB 冒烟未通过（G2 failed）。/);
      assert.match(result.note, new RegExp(reason.source + ' 不是页面断言失败，也不是 IDE 工具调用的问题'), '要带上场景和原因');
      assert.match(result.note, /这次回执不能当作页面证据，原因排除后重跑一次/);
      assert.doesNotMatch(result.note, /先修页面/);
      assert.doesNotMatch(result.note, /页面没有打开/);
      assert.doesNotMatch(result.note, /IDE 工具调用超时或没有返回|IDE 工具明确拒绝/);
    }
  } finally { for (const run of [dataChanged, cancelled, accountChanged, stopped, interrupted]) run.cleanup(); }

  // lib.ts 靠脚本写死的错误文案分类：每条文案必须在 scripts/regression-ide.js 里原样存在，兜底映射也必须还是 product-assertion。
  // 脚本改了文案或给这些错误独立的 kind，这里会红，提醒同步 lib.ts，而不是悄悄把取消又说成页面问题。
  const script = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'regression-ide.js'), 'utf8');
  for (const mark of [...lib.R2_NOT_PAGE_MARKS, ...lib.R2_TOOL_NO_RETURN_MARKS, '微信工具拒绝或失败']) {
    assert.ok(script.includes("'" + mark), 'regression-ide.js 里找不到以「' + mark + '」开头的错误文案，lib.ts 的分类标记要同步');
  }
  assert.match(script, /\['SCRIPT_FAILURE', 'PAGE_TIMEOUT'\]\.includes\(error\.code\) \? 'test-script' : 'product-assertion'/);
});

test('R2 状态：编译场景的工具超时会让后面的场景留在待办里，仍判 failed 并写明哪些没执行', () => {
  const run = withReceipt([
    { scenarioId: 'compile:pages/index/index', status: 'passed' },
    failedScenario('compile:pages/mine/mine', 'tool-failure', '微信工具调用未完成: compile_wxml；不自动重复任务'),
  ], { pendingScenarios: ['compile:pages/plots/plots', 'startup-tabs', 'business-chain'] });
  try {
    const result = lib.classifyIde('1', run);
    assert.equal(result.status, 'failed', '工具超时留下待办也不能变成 blocked：回执里已经有失败的场景');
    assert.match(result.note, /工具调用超时或没有返回/);
    assert.match(result.note, /compile:pages\/plots\/plots、startup-tabs 因此没有执行/);
    assert.doesNotMatch(result.note, /business-chain/);
  } finally { run.cleanup(); }
  // 同样是工具调用失败但回执记的是 blocked（有待确认的任务）：状态仍是 blocked，不说可以重跑
  const pendingTask = withReceipt([{ ...TOOL_TIMEOUT, status: 'blocked' }], { status: 'blocked', gates: { G1: 'passed', G2: 'blocked' }, pendingScenarios: ['startup-tabs'] });
  try {
    const held = lib.classifyIde('2', pendingTask);
    assert.equal(held.status, 'blocked');
    assert.doesNotMatch(held.note, /重跑一次/);
  } finally { pendingTask.cleanup(); }
});

test('R2 状态：读不到回执、回执损坏或里面没有失败的 R2 场景时，说明回落到原有文案', () => {
  assert.equal(lib.classifyIde('1', g2FailedRun()).note, LEGACY_G2_NOTE);
  assert.equal(lib.r2Failures(g2FailedRun()), null);
  const missing = withReceipt(null);
  const broken = withReceipt('{"scenarios": [{"scenarioId": "startup-tabs", "status": "failed", "failureKind"');
  const notJson = withReceipt('not json');
  const noScenarios = withReceipt({ plan: {} });
  const noFailed = withReceipt([{ scenarioId: 'startup-tabs', status: 'passed' }, { scenarioId: 'compile:pages/index/index', status: 'blocked', failureKind: 'tool-failure', reason: 'x' }]);
  const onlyOther = withReceipt([failedScenario('business-chain', 'product-assertion', '业务链路断言失败'), { scenarioId: 'startup-tabs', status: 'reused' }]);
  try {
    // 读不到、解析不了：不知道原因（null）。读得到但 R2 自己的场景没有失败的：空数组。
    for (const run of [missing, broken, notJson, noScenarios]) assert.equal(lib.r2Failures(run), null);
    for (const run of [noFailed, onlyOther]) assert.deepEqual(lib.r2Failures(run), []);
    for (const run of [missing, broken, notJson, noScenarios, noFailed, onlyOther]) {
      assert.equal(lib.classifyIde('1', run).status, 'failed');
      assert.equal(lib.classifyIde('1', run).note, LEGACY_G2_NOTE);
    }
    // G2 没标 failed、但整次验收是 failed（例如别的阶段的必需场景失败）：仍是 failed。这里只断言状态，
    // 因为这时沿用「G2 failed」的通用文案是原有行为，说得不准，不在本次范围内钉住。
    assert.equal(lib.classifyIde('1', r2Run({ status: 'failed', gates: { G1: 'passed', G2: 'passed' } })).status, 'failed');
  } finally { for (const run of [missing, broken, notJson, noScenarios, noFailed, onlyOther]) run.cleanup(); }
});

test('R2 状态：说明里的原因压缩空白并限长，场景再多也要写明总数', () => {
  const many = Array.from({ length: 5 }, (_, index) => failedScenario(`compile:pages/p${index}/p${index}`, 'tool-failure', `第 ${index} 个\n\n工具调用失败 ${'很长的原因'.repeat(40)}`));
  const run = withReceipt(many);
  try {
    const result = lib.classifyIde('1', run);
    assert.equal(result.status, 'failed');
    assert.match(result.note, /compile:pages\/p0\/p0：第 0 个 工具调用失败/);
    assert.doesNotMatch(result.note, /compile:pages\/p3：/);
    assert.match(result.note, /等 5 个场景/);
    assert.ok(result.note.length < 700, '说明会进入复核摘要，不能被长原因撑爆：' + result.note.length);
    assert.deepEqual(lib.r2Failures(run).map(item => item.scenarioId), many.map(item => item.scenarioId));
  } finally { run.cleanup(); }
  const silent = withReceipt([{ scenarioId: 'startup-tabs', status: 'failed' }]);
  try { assert.match(lib.classifyIde('1', silent).note, /startup-tabs：未说明原因 不是页面断言失败，也不是 IDE 工具调用的问题/); }
  finally { silent.cleanup(); }
});

test('工具超时的 R2 说明流到结论里：复核仍是 gate_failed，develop 仍是 verification_failed', () => {
  const run = withReceipt([TOOL_TIMEOUT]);
  try {
    const ide = lib.classifyIde('1', run);
    const settled = lib.settleReview(settleInput({ ideStatus: ide.status, ideStatusNote: ide.note }));
    assert.equal(settled.report.verdict, 'gate_failed');
    assert.equal(settled.report.ide, 'failed');
    assert.match(settled.report.summary, /G2 failed）。*IDE 工具调用超时或没有返回.*重跑一次/);
    assert.doesNotMatch(settled.report.summary, /页面没有打开/);
    const outcome = lib.developOutcome([outcomeNode('review__settle', 'completed', settled.report)]);
    assert.equal(outcome.outcome, 'verification_failed');
    assert.match(outcome.summary, /第一轮复核未通过且没有进入修复：.*重跑一次/);
  } finally { run.cleanup(); }
});

test('工具暂存目录里的文件算真实改动，测试不依赖本机全局 gitignore', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-scratch-'));
  const git = args => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root, stdio: 'ignore' });
  const savedConfig = {
    GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
    GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
    GIT_CONFIG_KEY_0: process.env.GIT_CONFIG_KEY_0,
    GIT_CONFIG_VALUE_0: process.env.GIT_CONFIG_VALUE_0,
  };
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'core.excludesFile';
  process.env.GIT_CONFIG_VALUE_0 = '/dev/null';
  try {
    git(['init', '-q']);
    fs.writeFileSync(path.join(root, 'a.js'), 'x');
    fs.writeFileSync(path.join(root, '.gitignore'), '.claude/settings.local.json\n');
    git(['add', '-A']); git(['commit', '-qm', 'init']);
    fs.mkdirSync(path.join(root, '.claude', '.cc-writes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'cloudfunctions', '.claude', '.cc-writes'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', '.cc-writes', 'sample-file.txt'), 'x');
    fs.writeFileSync(path.join(root, '.claude', 'settings.local.json'), '{}');
    fs.writeFileSync(path.join(root, 'b.js'), 'y');
    // lib.ts 只忽略目录条目本身，目录里实际出现的文件必须进入候选与复核。
    // settings.local.json 由仓库级规则显式忽略，不靠执行机器的全局配置。
    assert.deepEqual(lib.changedFiles(root).map(item => item.path), ['.claude/.cc-writes/sample-file.txt', 'b.js']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedConfig)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('没有归属文件的发现跨候选保留，只有显式裁决才清除', () => {
  const ledger = emptyLedger();
  assert.deepEqual(lib.looseFindings(ledger), []);
  const finding = p1('scripts/deploy-records.jsx：路径笔误的发现');
  ledger.entries['scope|*'] = { ...entry('cand-1', 'needs_changes', [finding]) };
  assert.equal(lib.looseFindings(ledger).length, 1);
  // 候选 hash 只记录最后复核来源，不再是保留条件。
  ledger.entries['scope|*'].hash = 'cand-2';
  assert.equal(lib.looseFindings(ledger).length, 1);
  // 兼容旧记录：completed 但仍有 findings 也不能静默丢弃；由 settle/forget 显式清理。
  ledger.entries['scope|*'].status = 'completed';
  assert.equal(lib.looseFindings(ledger).length, 1);
  const cleared = lib.forgetLedgerEntries(ledger, ['scope|*']);
  assert.equal(cleared.removed, 1);
  assert.deepEqual(lib.looseFindings(cleared.ledger), []);
  assert.deepEqual(lib.looseFindings(ledger), [finding], '纯函数不能修改输入台账');
});

test('forget 区分普通路径与 lens 游离条目，支持目录前缀清理', () => {
  const ledger = emptyLedger();
  ledger.entries['scope|docs/a.md'] = entry('h', 'needs_changes', [p1('a')]);
  ledger.entries['claims|docs/a.md'] = entry('h', 'needs_changes', [p1('b')]);
  ledger.entries['scope|*'] = entry('c', 'needs_changes', [p1('loose')]);
  assert.equal(lib.forgetLedgerEntries(ledger, ['docs']).removed, 2);
  assert.equal(lib.forgetLedgerEntries(ledger, ['*']).removed, 0);
  assert.equal(lib.forgetLedgerEntries(ledger, ['scope|*']).removed, 1);
});

const emptyPending = () => Object.fromEntries(lib.LENSES.map(lens => [lens, []]));
const emptyLoose = () => Object.fromEntries(lib.LENSES.map(lens => [lens, []]));
const lensResult = (overrides = {}) => ({ status: 'completed', summary: '审完', findings: [], looseDecisions: [], ...overrides });
const reviewSelection = (overrides = {}) => {
  const changed = file('docs/a.md');
  return {
    root: '/repo',
    inputs: inputs(),
    files: [changed],
    pending: { ...emptyPending(), scope: [changed.path] },
    loose: emptyLoose(),
    looseLenses: [],
    counts: { changed_total: 1, miniprogram_changed: 0, reviewed_reused: 0 },
    candidateHash: 'cand-1',
    ...overrides,
  };
};
const settleInput = (overrides = {}) => ({
  selection: reviewSelection(),
  outputs: { scope: lensResult() },
  ledger: emptyLedger(),
  policyHashes: policies(),
  selectHashes: { 'docs/a.md': 'h-docs/a.md' },
  baselineHash: 'cand-1',
  candidateNow: 'cand-1',
  gateState: 'passed',
  ideStatus: '',
  ideStatusNote: '',
  ideStatusFailed: false,
  uiDecision: '',
  uiText: '',
  at: '2026-11-27T00:00:00.000Z',
  ...overrides,
});

test('settle 纯函数覆盖 passed、needs_changes、gate_failed 与人工拒图', () => {
  const passed = lib.settleReview(settleInput());
  assert.equal(passed.report.verdict, 'passed');
  assert.equal(passed.shouldWrite, true);
  assert.equal(passed.ledger.entries['scope|docs/a.md'].hash, 'h-docs/a.md');

  const finding = { ...p1('阻断'), file: 'docs/a.md' };
  assert.equal(lib.settleReview(settleInput({ outputs: { scope: lensResult({ findings: [finding] }) } })).report.verdict, 'needs_changes');
  assert.equal(lib.settleReview(settleInput({ gateState: 'failed' })).report.verdict, 'gate_failed');
  assert.equal(lib.settleReview(settleInput({ outputs: {} })).report.verdict, 'gate_failed', 'lens 没有结构化结论');
  const rejected = lib.settleReview(settleInput({ uiDecision: 'reject', uiText: '窄屏遮挡' }));
  assert.equal(rejected.report.verdict, 'needs_changes');
  assert.match(rejected.report.summary, /窄屏遮挡/);
});

test('settle 区分本地检查失败、IDE 失败和状态节点失败', () => {
  const localFailed = lib.classifyIde('1', r2Run({ status: 'failed', gates: { G1: 'failed', G2: 'blocked' } }));
  const local = lib.settleReview(settleInput({ ideStatus: 'failed', ideStatusNote: localFailed.note }));
  assert.equal(local.report.verdict, 'gate_failed');
  assert.match(local.report.summary, /本地检查未通过/);
  assert.doesNotMatch(local.report.summary, /IDE/);

  const ide = lib.settleReview(settleInput({ ideStatus: 'failed', ideStatusNote: '' }));
  assert.match(ide.report.summary, /IDE 真实编译/);
  const unavailable = lib.settleReview(settleInput({ ideStatusFailed: true }));
  assert.match(unavailable.report.summary, /ide_status 节点失败/);
});

test('settle 覆盖 blocked、needs_human、nothing_to_review 与 invalidated，失效时不写记录', () => {
  assert.equal(lib.settleReview(settleInput({ outputs: { scope: lensResult({ status: 'blocked', summary: '缺证据' }) } })).report.verdict, 'blocked');
  assert.equal(lib.settleReview(settleInput({ outputs: { scope: lensResult({ status: 'awaiting_human' }) } })).report.verdict, 'needs_human');
  const nothing = lib.settleReview(settleInput({
    selection: reviewSelection({ files: [], pending: emptyPending(), counts: { changed_total: 0, miniprogram_changed: 0, reviewed_reused: 0 } }),
    outputs: {}, selectHashes: {}, gateState: 'skipped',
  }));
  assert.equal(nothing.report.verdict, 'nothing_to_review');

  const original = emptyLedger();
  original.entries['scope|docs/old.md'] = entry('old', 'completed');
  const invalidated = lib.settleReview(settleInput({ ledger: original, candidateNow: 'cand-2' }));
  assert.equal(invalidated.report.verdict, 'invalidated');
  assert.equal(invalidated.shouldWrite, false);
  assert.deepEqual(original.entries, { 'scope|docs/old.md': entry('old', 'completed') });
});

test('游离发现跨轮与候选变化保留，未裁决不漏报，resolved / invalid 才清除', () => {
  const looseFinding = { ...p1('路径笔误'), file: 'scripts/not-in-review.js' };
  const first = lib.settleReview(settleInput({ outputs: { scope: lensResult({ findings: [looseFinding] }) } }));
  const id = lib.looseFindingId('scope', looseFinding);
  assert.equal(first.report.looseFindings[0].id, id);
  assert.equal(first.report.blocking, 1, '本轮游离发现不能重复计数');

  const nextSelection = reviewSelection({
    files: [], pending: emptyPending(), loose: { ...emptyLoose(), scope: [looseFinding] }, looseLenses: ['scope'],
    counts: { changed_total: 0, miniprogram_changed: 0, reviewed_reused: 0 }, candidateHash: 'cand-2',
  });
  const nextInput = settleInput({
    selection: nextSelection, ledger: first.ledger, selectHashes: {}, baselineHash: 'cand-2', candidateNow: 'cand-2',
  });
  const retained = lib.settleReview({ ...nextInput, outputs: { scope: lensResult() } });
  assert.equal(retained.report.verdict, 'needs_changes');
  assert.deepEqual(retained.report.looseFindings.map(item => item.id), [id]);

  const resolved = lib.settleReview({
    ...nextInput,
    outputs: { scope: lensResult({ looseDecisions: [{ id, verdict: 'resolved', reason: '已修' }] }) },
  });
  assert.equal(resolved.report.verdict, 'passed');
  assert.deepEqual(resolved.report.looseFindings, []);

  const invalid = lib.settleReview({
    ...nextInput,
    outputs: { scope: lensResult({ looseDecisions: [{ id, verdict: 'invalid', reason: '申辩成立' }] }) },
  });
  assert.deepEqual(invalid.report.looseFindings, []);

  const stillReported = lib.settleReview({
    ...nextInput,
    outputs: { scope: lensResult({ findings: [looseFinding], looseDecisions: [{ id, verdict: 'resolved', reason: '矛盾' }] }) },
  });
  assert.equal(stillReported.report.looseFindings.length, 1, '仍被报告的发现不能被矛盾裁决清掉');
});

const outcomeNode = (id, state = 'completed', output = {}) => ({ node_id: id, state, output });
const reviewVerdict = (verdict, round = 'review') => outcomeNode(`${round}__settle`, 'completed', { verdict, summary: verdict });

test('develop outcome 纯函数覆盖全部终态与第二轮优先级', () => {
  assert.equal(lib.developOutcome([reviewVerdict('passed')]).outcome, 'local_verified');
  assert.equal(lib.developOutcome([reviewVerdict('invalidated')]).outcome, 'invalidated');
  assert.equal(lib.developOutcome([reviewVerdict('needs_changes', 'review2')]).outcome, 'verification_failed');
  assert.match(lib.developOutcome([reviewVerdict('needs_changes', 'review2')]).summary, /修复一轮后仍未通过/);
  assert.equal(lib.developOutcome([]).outcome, 'verification_failed');

  const blocked = lib.developOutcome([outcomeNode('investigator', 'completed', { status: 'blocked', summary: '缺文件', next_action: '补文件' })]);
  assert.equal(blocked.outcome, 'blocked');
  assert.match(blocked.summary, /补文件/);
  const human = lib.developOutcome([outcomeNode('builder', 'completed', { status: 'awaiting_human', summary: '要扫码', next_action: '扫码' })]);
  assert.equal(human.outcome, 'needs_human');

  const second = lib.developOutcome([reviewVerdict('needs_changes'), reviewVerdict('passed', 'review2')]);
  assert.equal(second.outcome, 'local_verified');
  assert.match(second.summary, /修复一轮后/);
});

test('develop 的 R2 与人工核图计数只使用 focus 内文件', () => {
  const files = [
    file('docs/only.md'),
    { ...file('miniprogram/pages/index/index.wxml'), category: 'ui' },
    file('miniprogram/pages/index/index.js'),
  ];
  const scoped = lib.scopedChangedFiles(files, inputs({ focus: ['docs/only.md'], focusProvided: true }));
  assert.deepEqual(scoped.map(item => item.path), ['docs/only.md']);
  assert.equal(scoped.filter(item => item.path.startsWith('miniprogram/')).length, 0);
  assert.equal(scoped.filter(item => item.category === 'ui').length, 0);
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

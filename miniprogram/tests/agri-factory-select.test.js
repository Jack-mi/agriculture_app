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

test('R2 状态：PAGE_TIMEOUT 不直接归责页面，明确断言失败才提示修页面，二者仍 failed', () => {
  const timeout = withReceipt([{ scenarioId: 'compile:pages/index/index', status: 'passed' }, PAGE_TIMEOUT]);
  const assertion = withReceipt([failedScenario('startup-tabs', 'product-assertion', 'Tab 截图未生成')]);
  const compile = withReceipt([failedScenario('compile:pages/mine/mine', 'product-assertion', '模板 / 样式编译摘要为空'), { scenarioId: 'startup-tabs', status: 'passed' }]);
  try {
    const uncertain = lib.classifyIde('1', timeout);
    assert.equal(uncertain.status, 'failed');
    assert.match(uncertain.note, /pages\/index\/index/);
    assert.match(uncertain.note, /waitPage 可能吸收过一次工具失败/);
    assert.match(uncertain.note, /不能据此断定页面代码有错/);
    assert.doesNotMatch(uncertain.note, /先修页面/);
    for (const [run, pattern] of [[assertion, /Tab 截图未生成/], [compile, /compile:pages\/mine\/mine/]]) {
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
    assert.match(result.note, /其中 IDE 工具调用超时或没有返回/);
    assert.match(result.note, /IDE 工具明确拒绝或报错（compile:pages\/plots\/plots/);
    assert.match(result.note, /页面就绪或测试脚本未完成（startup-tabs：.*pages\/index\/index/);
    assert.match(result.note, /waitPage 可能吸收过一次工具失败/);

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

test('staticGuards：改了 factory、超时表或平台清单，即使没有 require 依赖也会重跑对应的守卫测试', () => {
  const config = require('../../scripts/regression-config');
  assert.ok(Array.isArray(config.staticGuards) && config.staticGuards.length >= 3, 'regression-config.js 必须声明 staticGuards');
  const guards = config.staticGuards;
  const picks = file => guards.filter(guard => guard.match.test(file)).map(guard => guard.test);
  assert.deepEqual(picks('.archon/workflows/agri/review/review.yaml'), ['miniprogram/tests/agri-factory.test.js', 'miniprogram/tests/agri-factory-state.test.js']);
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

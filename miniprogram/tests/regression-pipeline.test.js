const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { captureManifest, buildPlan, changedFiles, acquireLock, runProcess, executeLocal, finishReceipt, parseArgs, fingerprint, redact, validateDocuments, packIgnored, reuseEvidence, evidenceBundle, resumeScenario } = require('../../scripts/regression');
const { executeIde, waitPage, runtimeIdentity, responseResult, compileInput, compilerEnvironment } = require('../../scripts/regression-ide');
const { canRecoverTerminalModel } = require('../../scripts/capability-page-e2e');

function fixture(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-regression-'));
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });fs.writeFileSync(path.join(root, file), text); };
  put('project.config.json', JSON.stringify({ miniprogramRoot: 'miniprogram/', packOptions: { ignore: [], include: [] } }));
  put('miniprogram/utils/build-version.js', "module.exports = '1.0.0';\n");
  put('miniprogram/app.json', JSON.stringify({ pages: ['pages/index/index', 'pages/ledger/ledger', 'pages/report/report'] }));
  put('miniprogram/app.wxss', 'page { color: green; }');
  for (const page of ['index', 'ledger', 'report']) {
    put(`miniprogram/pages/${page}/${page}.js`, page === 'index' ? 'Page({ todos: [] });' : "const stats = require('../../utils/stats'); Page({ stats });");
    put(`miniprogram/pages/${page}/${page}.wxml`, '<view>页面</view>');
    put(`miniprogram/pages/${page}/${page}.wxss`, '.row { color: green; }');
    put(`miniprogram/pages/${page}/${page}.json`, '{}');
  }
  put('miniprogram/utils/stats.js', 'module.exports = {};');
  put('miniprogram/utils/sync.js', 'module.exports = {};');
  put('miniprogram/utils/advisor-runtime.js', 'module.exports = {};');
  put('miniprogram/utils/advisor-template.wxss', '.chat { color: green; }');
  put('cloudfunctions/advisorAgent/index.js', 'exports.main = async () => ({});');
  put('miniprogram/tests/existing.test.js', "require('node:test')('fixture', () => {});");
  put('docs/design.html', '<html><script>const demo = 1;</script></html>');
  const baseline = captureManifest(root).manifest;
  const plan = (mode = 'candidate') => buildPlan({ ...captureManifest(root), baseline, baselineId: 'fixture-baseline', mode });
  return Promise.resolve().then(() => run({ root, put, baseline, plan })).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

test('首页 JS 改待办只选首页和编译，不误扩大到云 / AI / 真机', () => fixture(({ put, plan }) => {
  put('miniprogram/pages/index/index.js', 'Page({ todos: [1, 2, 3] });');
  const result = plan();
  assert.equal(result.effectiveMode, 'candidate');
  assert.ok(result.scenarios.some(item => item.id === 'home-workspace' && item.testIds.includes('T02')));
  assert.ok(result.scenarios.some(item => item.id === 'compile:pages/index/index'));
  assert.ok(result.scenarios.some(item => item.id === 'startup-tabs'));
  assert.equal(result.scenarios.some(item => ['real-ai', 'business-chain', 'native-layout', 'finance'].includes(item.id)), false);
  assert.equal(result.gates.G2, 'blocked');assert.equal(result.gates.G3, 'not_triggered');
  assert.equal(result.localRequired, true);
}));

test('dev selects transitive dependent tests while frozen candidate retains the full suite', () => fixture(({ root, put }) => {
  put('miniprogram/tests/home-only.test.js', "require('../pages/index/index'); require('node:test')('home',()=>{});");
  put('miniprogram/tests/report-only.test.js', "require('../subpackages/finance/report/report'); require('node:test')('report',()=>{});");
  const baseline = captureManifest(root).manifest;
  put('miniprogram/pages/index/index.js', 'Page({ todos: [1] });');
  const current = captureManifest(root);
  const dev = buildPlan({ ...current, baseline, mode: 'dev' });
  assert.ok(dev.localTestFiles.includes('miniprogram/tests/home-only.test.js'));
  assert.equal(dev.localTestFiles.includes('miniprogram/tests/report-only.test.js'), false);
  assert.match(dev.localTestReason, /dev仅执行/);
  const candidate = buildPlan({ ...current, baseline, mode: 'candidate' });
  assert.ok(candidate.localTestFiles.includes('miniprogram/tests/home-only.test.js'));
  assert.ok(candidate.localTestFiles.includes('miniprogram/tests/report-only.test.js'));
}));

test('dev expands when dependency resolution cannot justify a selective test set', () => fixture(({ root, put }) => {
  const baseline = captureManifest(root).manifest;
  put('scripts/new-contract.js', 'module.exports = 1;');
  const dev = buildPlan({ ...captureManifest(root), baseline, mode: 'dev' });
  assert.deepEqual(dev.localTestFiles, ['miniprogram/tests/existing.test.js']);
  assert.match(dev.localTestReason, /保守执行全量/);
}));

test('首页模板 / 安全区变化保留手机专项说明但不作为必验门禁', () => fixture(({ put, plan }) => {
  put('miniprogram/pages/index/index.wxml', '<view class="safe-area">待办</view>');
  const result = plan();
  assert.ok(result.scenarios.some(item => item.id === 'native-layout' && item.status === 'not_triggered' && !item.required));
  assert.equal(result.gates.G3, 'not_triggered');
  assert.equal(result.scenarios.some(item => item.id === 'real-ai'), false);
}));

test('页面 JS 键盘计算变化增加真机，而远离计算片段的待办小改不会误触发', () => fixture(({ root, put }) => {
  const first = 'Page({\n onAdvisorKeyboard(event) {\n const keyboardHeight = event.height;\n const baseViewport = 800;\n this.height = baseViewport - keyboardHeight;\n },\n' + '\n'.repeat(30) + ' todos: []\n});';
  put('miniprogram/pages/index/index.js', first);
  const baseline = captureManifest(root).manifest;
  put('miniprogram/pages/index/index.js', first.replace('todos: []', 'todos: [1]'));
  assert.equal(buildPlan({ ...captureManifest(root), baseline, mode: 'candidate' }).scenarios.some(item => item.id === 'native-layout'), false);
  put('miniprogram/pages/index/index.js', first.replace('baseViewport - keyboardHeight', 'baseViewport - keyboardHeight - 20'));
  assert.ok(buildPlan({ ...captureManifest(root), baseline, mode: 'candidate' }).scenarios.some(item => item.id === 'native-layout'));
}));

test('stats 反向依赖选择账本和报表，已删除CSV场景不再触发', () => fixture(({ put, plan }) => {
  put('miniprogram/utils/stats.js', 'module.exports = { leapYear: true };');
  let result = plan();
  assert.ok(result.affectedFiles.includes('miniprogram/pages/ledger/ledger.js'));
  assert.ok(result.affectedFiles.includes('miniprogram/pages/report/report.js'));
  assert.ok(result.scenarios.some(item => item.id === 'ledger-range'));
  assert.ok(result.scenarios.some(item => item.id === 'finance'));
  assert.ok(result.scenarios.some(item => item.id === 'compile:pages/report/report'));
  assert.ok(result.scenarios.some(item => item.id === 'compile:pages/ledger/ledger'));
  assert.equal(result.scenarios.some(item => item.id === 'native-csv'), false);
}));

test('当前位置定位与手选逻辑选择真实手机定位权限，不把天气服务或待办小改扩大为定位测试', () => fixture(({ put, plan }) => {
  put('miniprogram/utils/home-weather.js', 'module.exports = { start: () => wx.getLocation({ type: "wgs84" }), manual: () => wx.chooseLocation({}) };');
  const result = plan();
  const location = result.scenarios.find(item => item.id === 'native-location');
  assert.ok(location);
  assert.equal(location.executor, 'device');
  assert.equal(location.status, 'not_triggered');
  assert.equal(location.required, false);
  assert.ok(location.testIds.includes('T01'));
  assert.ok(location.testIds.includes('T41'));
  assert.match(location.assertions, /定位拒绝.*手动.*当前位置/);
  assert.equal(result.scenarios.some(item => item.id === 'real-ai'), false);
}));

test('建地选点逻辑需要真实手机定位，而纯天气云查询不依赖手机授权', () => fixture(({ put, plan }) => {
  put('miniprogram/subpackages/plot/edit.js', 'Page({ locate() { wx.chooseLocation({}); } });');
  assert.ok(plan().scenarios.some(item => item.id === 'native-location'));
}));

test('纯天气云查询保留真实接口验证，不误要求手机重新授权', () => fixture(({ put, plan }) => {
  put('cloudfunctions/weatherForecast/index.js', 'exports.main = async () => ({ temperature: null });');
  const result = plan();
  assert.ok(result.scenarios.some(item => item.id === 'real-weather'));
  assert.equal(result.scenarios.some(item => item.id === 'native-location'), false);
}));

test('真机媒体专项明确覆盖语音转写核对和拒绝权限T11', () => {
  const config = require('../../scripts/regression-config');
  const media = config.scenarios.find(item => item.id === 'native-media');
  assert.ok(media.testIds.includes('T11'));
  assert.equal(media.executor, 'device');
  assert.match(media.assertions, /语音权限.*转写核对/);
});

test('sync / auth 规则变化保留完整云链门禁，但不要求手机证据', () => fixture(({ put, plan }) => {
  put('miniprogram/utils/sync.js', 'module.exports = { accountFence: true };');
  const result = plan();
  assert.equal(result.effectiveMode, 'full');
  assert.ok(result.scenarios.some(item => item.id === 'business-chain' && item.required && item.status === 'blocked'));
  assert.ok(result.scenarios.some(item => item.id === 'native-layout' && item.status === 'not_triggered' && !item.required));
  assert.equal(result.release.authorizedByRun, false);
}));

test('AI 云 prompt 选真实 AI，纯本地聊天 CSS 不选付费模型', () => fixture(({ put, plan }) => {
  put('miniprogram/utils/advisor-template.wxss', '.chat { color: blue; }');
  let result = plan();
  assert.ok(result.scenarios.some(item => item.id === 'advisor-ui'));
  assert.equal(result.scenarios.some(item => item.id === 'real-ai'), false);
  put('cloudfunctions/advisorAgent/index.js', 'exports.main = async () => ({ prompt: "新提示词" });');
  result = plan();
  assert.ok(result.scenarios.some(item => item.id === 'real-ai'));
}));

test('删除 / 改名 / untracked / 动态 require / 选择器变化无静默漏测', () => fixture(({ root, put, baseline, plan }) => {
  fs.unlinkSync(path.join(root, 'miniprogram/utils/stats.js'));
  put('miniprogram/utils/stats-new.js', 'module.exports = {};');
  let result = plan();
  assert.ok(result.changedFiles.includes('miniprogram/utils/stats.js'));
  assert.ok(result.affectedFiles.includes('miniprogram/pages/report/report.js'));
  assert.equal(result.effectiveMode, 'full');
  put('miniprogram/pages/index/index.js', 'const modulePath = "../../utils/stats-new"; require(modulePath);');
  result = plan();
  assert.ok(result.impactReasons.some(reason => reason.includes('动态 require')));
  put('scripts/regression-config.js', 'module.exports = {};');
  assert.equal(plan().effectiveMode, 'full');
  assert.equal(buildPlan({ ...captureManifest(root), baseline: { hash: baseline.hash }, mode: 'candidate' }).effectiveMode, 'full');
}));

test('文档-only不选云、编译或上传；源码引用文档时不能借标签跳过', () => fixture(({ root, put, plan }) => {
  put('docs/design.html', '<html><script>const demo = 2;</script></html>');
  let result = plan();
  assert.equal(result.documentationOnly, true);
  assert.equal(result.localRequired, false);
  assert.equal(result.scenarios.length, 0);
  assert.equal(result.release.upload, 'not_started');
  put('miniprogram/pages/index/index.js', "require('../../../docs/design.html');");
  const baseline = captureManifest(root).manifest;
  put('docs/design.html', '<html><script>const demo = 3;</script></html>');
  result = buildPlan({ ...captureManifest(root), baseline, mode: 'candidate' });
  assert.equal(result.documentationOnly, false);
  assert.equal(result.localRequired, true);
}));

test('候选期间改文件使通过证据 invalidated；无关文档不改变手机场景 inputHash', () => fixture(({ root, put, plan }) => {
  put('miniprogram/pages/index/index.wxml', '<view>键盘改动</view>');
  const before = captureManifest(root).manifest, first = plan();
  put('docs/design.html', '<html><script>const demo = 2;</script></html>');
  const second = plan();
  assert.equal(first.scenarios.find(item => item.id === 'native-layout').inputHash, second.scenarios.find(item => item.id === 'native-layout').inputHash);
  put('miniprogram/pages/index/index.wxml', '<view>键盘再次改变</view>');
  assert.notEqual(first.scenarios.find(item => item.id === 'native-layout').inputHash, plan().scenarios.find(item => item.id === 'native-layout').inputHash);
  const receipt = finishReceipt(first, before, captureManifest(root).manifest, [{ status: 'passed', scenarioId: 'fixture' }]);
  assert.equal(receipt.status, 'invalidated');
  assert.equal(receipt.local[0].originalStatus, 'passed');
  assert.equal(receipt.local[0].status, 'invalidated');
  assert.equal(receipt.acceptance.releaseAllowed, false);
}));

test('版本单改仍绑定新上传 hash，不触发无变化云端写入', () => fixture(({ put, baseline, plan }) => {
  put('miniprogram/utils/build-version.js', "module.exports = '1.0.1';");
  const result = plan();
  assert.equal(result.candidateVersion, '1.0.1');
  assert.notEqual(result.uploadInputHash, baseline.uploadHash);
  assert.equal(result.scenarios.some(item => item.id === 'business-chain'), false);
}));

test('逐文件 manifest 包含 untracked 与打包 tests，敏感配置只存允许字段 hash', () => fixture(({ root, put, baseline }) => {
  put('miniprogram/tests/new.test.js', "require('node:test')('new', () => {});");
  put('.env', 'TOKEN=secret');
  put('project.private.config.json', JSON.stringify({ token: 'secret', setting: { compileHotReLoad: true } }));
  const current = captureManifest(root).manifest;
  assert.ok(current.uploadFiles['miniprogram/tests/new.test.js']);
  assert.ok(changedFiles(current, baseline).includes('miniprogram/tests/new.test.js'));
  assert.equal(current.files['.env'], undefined);
  assert.doesNotMatch(JSON.stringify(current), /secret/);
  assert.equal(packIgnored('tests/new.test.js', { type: 'folder', value: 'tests' }), true);
  assert.throws(() => packIgnored('x', { type: 'unknown', value: '' }), /未知/);
}));

test('真实项目上传排除测试和夹具，本地回归仍能读取它们', () => {
  const current = captureManifest(path.resolve(__dirname, '../..')).manifest;
  assert.ok(Object.keys(current.files).some(file => file.startsWith('miniprogram/tests/')));
  assert.equal(Object.keys(current.uploadFiles).some(file => file.startsWith('miniprogram/tests/')), false);
  assert.ok(current.uploadFiles['miniprogram/utils/store.js']);
  assert.ok(current.uploadFiles['miniprogram/pages/index/index.wxml']);
});
test('只改编译配置也改变上传完整输入指纹，包内文件集合仍独立保留', () => fixture(({ root, put, baseline }) => {
  put('project.config.json', JSON.stringify({ miniprogramRoot: 'miniprogram/', setting: { es6: false, minified: false }, packOptions: { ignore: [], include: [] } }));
  const after = captureManifest(root).manifest;
  assert.deepEqual(after.uploadFiles, baseline.uploadFiles);
  assert.notEqual(after.uploadHash, baseline.uploadHash);
  put('project.private.config.json', JSON.stringify({ setting: { minifyWXML: true }, token: 'not-in-manifest' }));
  assert.notEqual(captureManifest(root).manifest.uploadHash, after.uploadHash);
}));

test('同资源跨进程原子互斥；不因锁过期或原进程消失而自动重启写任务', () => fixture(({ root }) => {
  const locks = path.join(root, 'locks'), resource = 'release:fixture-app';
  const lock = acquireLock(locks, resource, { runId: 'original', taskId: 'original-upload' });
  const modulePath = path.resolve(__dirname, '../../scripts/regression.js');
  const child = spawnSync(process.execPath, ['-e', `try { require(${JSON.stringify(modulePath)}).acquireLock(${JSON.stringify(locks)},${JSON.stringify(resource)},{runId:'second'});process.exit(1) } catch(error) { console.log(error.code);process.exit(error.code==='RESOURCE_LOCKED'?0:2) }`], { encoding: 'utf8' });
  assert.equal(child.status, 0);
  assert.match(child.stdout, /RESOURCE_LOCKED/);
  lock.heartbeat();
  assert.equal(JSON.parse(fs.readFileSync(lock.file, 'utf8')).taskId, 'original-upload');
  assert.throws(() => acquireLock(locks, resource, { runId: 'second' }), error => error.code === 'RESOURCE_LOCKED' && error.holder.alive);
  lock.release();
  const dead = acquireLock(locks, resource, { runId: 'dead' });
  const holder = JSON.parse(fs.readFileSync(dead.file));holder.pid = 99999999;holder.createdAt = '2000-01-01';fs.writeFileSync(dead.file, JSON.stringify(holder));
  assert.throws(() => acquireLock(locks, resource, {}), error => error.code === 'RESOURCE_LOCKED' && !error.holder.alive);
  dead.release();
}));

test('独立本地任务实际并发，失败 / 超时 / 取消保留真实状态，不自动重试', () => fixture(async ({ root, plan, baseline }) => {
  const directory = path.join(root, 'run');fs.mkdirSync(directory);
  const starts = [];
  const jobs = ['first', 'second'].map(id => ({ id, run: () => new Promise(resolve => { starts.push(id);setTimeout(() => resolve({ status: 'passed', output: id }), 30); }) }));
  const results = await executeLocal({ root, plan: plan(), manifest: baseline, directory, jobs });
  assert.deepEqual(starts, ['first', 'second']);
  assert.equal(results.length, 2);
  assert.equal(results.every(item => item.status === 'passed' && fs.existsSync(item.artifacts[0])), true);
  const failure = await runProcess({ root, command: process.execPath, args: ['-e', 'console.error("failed");process.exit(7)'] });
  assert.equal(failure.status, 'failed');assert.equal(failure.exitCode, 7);
  const timeout = await runProcess({ root, command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], timeoutMs: 50 });
  assert.equal(timeout.status, 'failed');assert.equal(timeout.timedOut, true);
  const controller = new AbortController();setTimeout(() => controller.abort(), 30);
  const cancelled = await runProcess({ root, command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], signal: controller.signal });
  assert.equal(cancelled.status, 'failed');assert.equal(cancelled.cancelled, true);
}));

test('structured IDE JSON keeps split UTF-8 and escaped fields intact before presentation redaction', async () => {
  const program = `const b=Buffer.from(JSON.stringify({value:'中文',sessionToken:'private-fixture'}));process.stdout.write(b.subarray(0,11));setTimeout(()=>process.stdout.write(b.subarray(11)),5);`;
  const raw = await runProcess({ root: process.cwd(), command: process.execPath, args: ['-e', program], redactOutput: false });
  assert.deepEqual(JSON.parse(raw.output), { value: '中文', sessionToken: 'private-fixture' });
  const normal = await runProcess({ root: process.cwd(), command: process.execPath, args: ['-e', 'process.stdout.write("token=private-fixture")'] });
  assert.doesNotMatch(normal.output, /private-fixture/);
});

test('本地全绿但真实验收 blocked 不能提审；dev 和文档通过也不代表完整目标完成', () => fixture(({ root, put, plan }) => {
  put('miniprogram/pages/index/index.js', 'Page({ todos: [1] });');
  const current = captureManifest(root).manifest;
  const receipt = finishReceipt(plan(), current, current, [{ scenarioId: 'tests', status: 'passed' }]);
  assert.equal(receipt.status, 'blocked');assert.equal(receipt.acceptance.localPassed, true);assert.equal(receipt.acceptance.complete, false);
  assert.equal(receipt.acceptance.releaseAllowed, false);
  assert.equal(receipt.release.review, 'not_started');
  const dev = finishReceipt(plan('dev'), current, current, [{ scenarioId: 'tests', status: 'passed' }]);
  assert.equal(dev.status, 'passed');assert.equal(dev.acceptance.complete, false);
}));

test('本轮已通过或复用场景不继续继承为待验，失败缺口与dev新场景仍保留', () => fixture(({ root, put }) => {
  const captured = captureManifest(root);
  const result = buildPlan({ ...captured, baseline: captured.manifest, mode: 'candidate', pendingScenarios: ['startup-tabs', 'compile:pages/index/index', 'native-layout', 'business-chain'] });
  result.scenarios = result.scenarios.map(item => ({ ...item, evidenceVerified: item.scenarioId === 'startup-tabs' || item.scenarioId.startsWith('compile:'), status: item.scenarioId === 'startup-tabs' ? 'passed' : item.scenarioId.startsWith('compile:') ? 'reused' : item.status }));
  const receipt = finishReceipt(result, captured.manifest, captured.manifest, [{ status: 'passed' }]);
  assert.deepEqual(receipt.inheritedPending, ['business-chain']);
  assert.equal(receipt.acceptance.releaseAllowed, false);
  put('miniprogram/pages/index/index.wxml', '<view>新输入</view>');
  const invalidated = finishReceipt(result, captured.manifest, captureManifest(root).manifest, [{ status: 'passed' }]);
  assert.ok(invalidated.inheritedPending.includes('startup-tabs'));
  assert.ok(invalidated.inheritedPending.includes('compile:pages/index/index'));
  const dev = buildPlan({ ...captureManifest(root), baseline: captured.manifest, mode: 'dev', pendingScenarios: ['business-chain'] });
  const devReceipt = finishReceipt(dev, captureManifest(root).manifest, captureManifest(root).manifest, [{ status: 'passed' }]);
  assert.ok(devReceipt.inheritedPending.includes('business-chain'));
  assert.ok(devReceipt.inheritedPending.includes('home-workspace'));
  assert.ok(devReceipt.inheritedPending.includes('compile:pages/index/index'));
}));

test('历史编译缺口只继承当前仍存在的页面，已删除页面不会阻塞新候选', () => fixture(({ root }) => {
  const current = captureManifest(root);
  const result = buildPlan({ ...current, baseline: current.manifest, mode: 'full', pendingScenarios: [
    'compile:pages/deleted/deleted', 'compile:pages/index/index', 'business-chain'
  ] });
  assert.equal(result.inheritedPending.includes('compile:pages/deleted/deleted'), false);
  assert.equal(result.inheritedPending.includes('compile:pages/index/index'), true);
  assert.equal(result.scenarios.some(item => item.scenarioId === 'compile:pages/deleted/deleted'), false);
  assert.ok(result.inheritedPending.includes('business-chain'));
}));
test('小修和 dev 本地检查点不会洗掉上次完整改版仍未完成的真实验收', () => fixture(({ root, put }) => {
  const baseline = captureManifest(root).manifest;
  put('docs/design.html', '<html><script>const updated = true;</script></html>');
  const pendingScenarios = ['native-layout', 'business-chain', 'real-ai'];
  const current = captureManifest(root), result = buildPlan({ ...current, baseline, mode: 'candidate', pendingScenarios });
  assert.deepEqual(result.inheritedPending, ['business-chain', 'real-ai']);
  assert.equal(result.scenarios.filter(item => item.required && item.status === 'blocked').length, 2);
  assert.equal(result.gates.G3, 'blocked');
  const receipt = finishReceipt(result, current.manifest, current.manifest, [{ status: 'passed' }]);
  assert.equal(receipt.status, 'blocked');
  assert.equal(receipt.acceptance.releaseAllowed, false);
  const dev = buildPlan({ ...current, baseline, mode: 'dev', pendingScenarios });
  assert.deepEqual(dev.inheritedPending, ['business-chain', 'real-ai']);
  assert.equal(dev.scenarios.filter(item => item.required).length, 0);
}));

test('dev 本轮新增未验场景写入检查点，candidate 无新改动也必须保留', () => fixture(({ root, put }) => {
  const before = captureManifest(root).manifest;
  put('miniprogram/pages/index/index.wxml', '<view>本轮 dev 布局变更</view>');
  const current = captureManifest(root), dev = buildPlan({ ...current, baseline: before, mode: 'dev' });
  const pendingScenarios = [...new Set([...dev.inheritedPending, ...dev.scenarios.map(item => item.scenarioId)])];
  const candidate = buildPlan({ ...current, baseline: current.manifest, mode: 'candidate', pendingScenarios });
  assert.equal(candidate.scenarios.some(item => item.id === 'native-layout'), false);
  assert.ok(candidate.scenarios.some(item => item.id === 'home-workspace' && item.required));
  assert.ok(candidate.scenarios.some(item => item.id === 'compile:pages/index/index' && item.required));
}));

test('手机专项在full中明确不执行，旧必验缺口不继承且不抹掉云端验收', () => fixture(({ root }) => {
  const current = captureManifest(root);
  const result = buildPlan({ ...current, baseline: current.manifest, mode: 'full', pendingScenarios: ['native-layout', 'native-media', 'native-location', 'real-ai', 'business-chain'] });
  const device = result.scenarios.filter(item => item.executor === 'device');
  assert.equal(device.length, 3);
  for (const item of device) {
    assert.equal(item.required, false);
    assert.equal(item.status, 'not_triggered');
    assert.match(item.reason, /用户.*取消手机真机测试要求/);
    assert.equal(item.evidenceLevel, 'unverified');
  }
  assert.deepEqual(result.inheritedPending, ['real-ai', 'business-chain']);
  result.scenarios = result.scenarios.map(item => item.required ? { ...item, status: 'passed', evidenceVerified: true } : item);
  const receipt = finishReceipt(result, current.manifest, current.manifest, [{ status: 'passed' }]);
  assert.equal(receipt.gates.G3, 'passed');
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.inheritedPending.length, 0);
  assert.equal(receipt.acceptance.selectedContractsComplete, true);
  assert.equal(receipt.acceptance.complete, false);
  const failed = finishReceipt({ ...result, scenarios: result.scenarios.map(item => item.id === 'business-chain' ? { ...item, status: 'failed' } : item) }, current.manifest, current.manifest, [{ status: 'passed' }]);
  assert.equal(failed.status, 'failed');
  assert.ok(failed.acceptance.pending.includes('business-chain'));
}));
test('取消等待父进程退出也要清理忽略 TERM 的后代，再完成回执', { skip: process.platform === 'win32' }, () => fixture(async ({ root }) => {
  const pidFile = path.join(root, 'descendant-pid');
  const descendant = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000);`;
  const parent = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore'}).unref();process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);`;
  const controller = new AbortController();
  const task = runProcess({ root, command: process.execPath, args: ['-e', parent], signal: controller.signal });
  for (let attempts = 0; attempts < 100 && !fs.existsSync(pidFile); attempts++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(pidFile));const descendantPid = Number(fs.readFileSync(pidFile, 'utf8'));
  try {
    controller.abort();const result = await task;
    assert.equal(result.cancelled, true);assert.ok(result.durationMs >= 1000);
    for (let attempts = 0; attempts < 30; attempts++) {
      const state = spawnSync('ps', ['-o', 'stat=', '-p', String(descendantPid)], { encoding: 'utf8' }).stdout.trim();
      if (!state || state.startsWith('Z')) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('取消后仍有运行中的后代');
  } finally { try { process.kill(descendantPid, 'SIGKILL'); } catch {} }
}));

test('CLI 禁止任意执行 / 隐式上传；日志脱敏；设计脚本语法错误失败', () => fixture(({ root, put }) => {
  assert.deepEqual(parseArgs(['--mode', 'candidate', '--run']), { mode: 'candidate', action: 'run' });
  assert.throws(() => parseArgs(['--run', '--plan']), /只能选一个/);
  assert.throws(() => parseArgs(['--mode', 'unknown']), /mode/);
  assert.throws(() => parseArgs(['--execute', 'upload']), /未知/);
  assert.throws(() => parseArgs(['--ide', '--run']), /只用于/);
  assert.throws(() => parseArgs(['--ide', '--mode', 'candidate', '--plan']), /只用于/);
  assert.equal(parseArgs(['--ide', '--mode', 'candidate', '--run']).ide, true);
  assert.throws(() => parseArgs(['--business', '--mode', 'candidate', '--run', '--ide']), /--business 必须/);
  assert.equal(parseArgs(['--business', '--mode', 'full', '--run', '--ide']).business, true);
  assert.equal(parseArgs(['--business', '--business-evidence', '/tmp/evidence.json', '--mode', 'full', '--run', '--ide']).businessEvidence, '/tmp/evidence.json');
  assert.throws(() => parseArgs(['--business-evidence', '/tmp/evidence.json', '--mode', 'full', '--run', '--ide']), /--business-evidence 必须/);
  assert.throws(() => parseArgs(['--business', '--business', '--mode', 'full', '--run', '--ide']), /--business 只能指定一次/);
  assert.doesNotMatch(redact('Bearer SECRET api_key=SECRET https://example.com/?token=SECRET'), /SECRET/);
  put('docs/design.html', '<html><script>const = ;</script></html>');
  assert.equal(validateDocuments(root, ['docs/design.html']).status, 'failed');
  assert.equal(fingerprint({ b: '2', a: '1' }), fingerprint({ a: '1', b: '2' }));
}));

test('IDE 只执行明确选择的编译和四 Tab，恢复原页；部分字段缺失与账号变化不能通过', () => fixture(async ({ root, put, baseline }) => {
  put('miniprogram/app.json', JSON.stringify({ pages: [], tabBar: { list: ['index', 'ledger', 'plots', 'mine'].map(page => ({ pagePath: `pages/${page}/${page}`, iconPath: page + '.png', selectedIconPath: page + '-on.png' })) } }));
  put('.codex/skills/wechatide-skill/SKILL.md', '---\nversion: 0.3.11\n---');
  const directory = path.join(root, 'ide-run');fs.mkdirSync(directory);
  let route = 'pages/ledger/ledger', changedOwner = false, missingStyles = false;
  const calls = [];
  const client = (tool, flags) => {
    calls.push(tool);
    if (tool === 'check_wechatide_status') return { loginExpired: false, versionRelation: 'equal' };
    if (tool === 'automation_runtime_info') return { currentPage: { path: route, title: '页面' } };
    if (tool === 'automation_evaluate') return { result: { result: { path: route, data: {}, owner: changedOwner && route.includes('mine') ? 'different' : 'owner', status: 'authenticated', pending: 0, commands: 0, original: 'original-hash', page: route } } };
    if (tool === 'compile_wxml') return { codeLength: 100 };
    if (tool === 'compile_wxss') return { totalCodeLength: missingStyles ? 0 : 100 };
    if (tool === 'automation_navigate') { route = flags[3].slice(1);return {}; }
    if (tool === 'simulator_screenshot') { fs.writeFileSync(flags[1], Buffer.alloc(200));return { path: flags[1], imageWidth: 390, imageHeight: 844 }; }
    throw new Error('未授权工具: ' + tool);
  };
  const plan = { scenarios: [{ scenarioId: 'compile:pages/index/index', required: true, stage: 'G2' }, { scenarioId: 'startup-tabs', required: true, stage: 'G2' }, { scenarioId: 'real-ai', required: true, stage: 'G3' }] };
  const results = await executeIde({ root, plan, manifest: baseline, directory, client });
  assert.equal(results.length, 2);assert.ok(results.every(item => item.status === 'passed'));
  assert.equal(route, 'pages/ledger/ledger');assert.equal(calls.includes('upload'), false);
  assert.equal(results.find(item => item.scenarioId === 'startup-tabs').tabs.length, 4);
  missingStyles = true;
  const failed = await executeIde({ root, plan: { scenarios: [plan.scenarios[0]] }, manifest: baseline, directory, client });
  assert.equal(failed[0].status, 'failed');
  missingStyles = false;changedOwner = true;
  const accountChanged = await executeIde({ root, plan: { scenarios: [plan.scenarios[1]] }, manifest: baseline, directory, client });
  assert.equal(accountChanged[0].status, 'failed');assert.match(accountChanged[0].reason, /账号/);
}));

test('编译缓存只复用模板完整依赖和实际IDE/基础库环境一致的原生证据', () => fixture(async ({ root, put }) => {
  put('miniprogram/pages/index/index.wxss', '@import "../../utils/advisor-template.wxss";');
  put('.codex/skills/wechatide-skill/SKILL.md', '---\nversion: 0.3.11\n---');
  const environment = { ideVersion: '2.0.0', skillVersion: '0.3.11' };
  assert.equal(compilerEnvironment({}, {}), null);
  assert.deepEqual(compilerEnvironment(environment, { systemInfo: { result: { SDKVersion: '3.17.4' } } }), { ideVersion: '2.0.0', skillVersion: '0.3.11', sdkVersion: '3.17.4' });
  let sdkVersion = '3.17.4', count = 0;
  const client = async (tool, flags) => {
    if (tool === 'check_wechatide_status') return { ...environment, loginExpired: false, versionRelation: 'equal' };
    if (tool === 'automation_runtime_info') return flags[1] === 'systemInfo' ? { systemInfo: { result: { SDKVersion: sdkVersion } } } : { currentPage: { path: 'pages/index/index' } };
    if (tool === 'automation_evaluate') return { result: { result: { owner: 'one', status: 'authenticated', pending: 0, commands: 0, original: 'unchanged' } } };
    if (tool === 'compile_wxml') { count++; return { codeLength: 100 }; }
    if (tool === 'compile_wxss') return { totalCodeLength: 200 };
    throw new Error('unexpected ' + tool);
  };
  const run = async name => {
    const directory = path.join(root, name); fs.mkdirSync(directory);
    return executeIde({ root, directory, client, cacheDirectory: path.join(root, 'cache'), manifest: captureManifest(root).manifest, plan: { scenarios: [{ scenarioId: 'compile:pages/index/index', required: true, stage: 'G2' }] } });
  };
  assert.equal((await run('first'))[0].status, 'passed');
  const input = compileInput(root, 'pages/index/index');
  put('miniprogram/tests/unrelated.test.js', 'test();');
  assert.equal(compileInput(root, 'pages/index/index'), input);
  assert.equal((await run('second'))[0].status, 'reused');
  assert.equal(count, 1);
  put('miniprogram/utils/advisor-template.wxss', '.chat { color: red; }');
  assert.notEqual(compileInput(root, 'pages/index/index'), input);
  assert.equal((await run('third'))[0].status, 'passed');
  sdkVersion = '3.18.0';
  assert.equal((await run('fourth'))[0].status, 'passed');
  assert.equal(count, 3);
  fs.rmSync(path.join(root, 'fourth'), { recursive: true });
  assert.equal((await run('fifth'))[0].status, 'passed');
  assert.equal(count, 4);
  put('miniprogram/pages/index/index.wxml', '<wxs src="../../utils/format.wxs" module="format" /><view>{{format.value}}</view>');
  put('miniprogram/utils/format.wxs', 'module.exports = require("./other.wxs");');
  put('miniprogram/utils/other.wxs', 'module.exports = {value:1};');
  const firstWxs = compileInput(root, 'pages/index/index');
  assert.ok(firstWxs);
  put('miniprogram/utils/other.wxs', 'module.exports = {value:2};');
  assert.notEqual(compileInput(root, 'pages/index/index'), firstWxs);
  put('miniprogram/pages/index/index.wxml', '<wxs module="format">module.exports=require("../../utils/other.wxs");</wxs>');
  const inlineManifest = captureManifest(root).manifest;
  const inlineHash = compileInput(root, 'pages/index/index');
  put('miniprogram/utils/other.wxs', 'module.exports = {value:3};');
  assert.notEqual(compileInput(root, 'pages/index/index'), inlineHash);
  assert.ok(buildPlan({ ...captureManifest(root), baseline: inlineManifest }).affectedFiles.includes('miniprogram/pages/index/index.wxml'));
}));

test('编译过程中依赖发生变化不写入缓存，组件模板变更使消费者缓存失效', () => fixture(async ({ root, put }) => {
  put('.codex/skills/wechatide-skill/SKILL.md', '---\nversion: 0.3.11\n---');
  put('miniprogram/pages/index/index.json', JSON.stringify({ usingComponents: { custom: '/components/custom/custom' } }));
  put('miniprogram/components/custom/custom.js', 'Component({});');
  put('miniprogram/components/custom/custom.wxml', '<view>old</view>');
  put('miniprogram/components/custom/custom.wxss', 'view { color: green; }');
  put('miniprogram/components/custom/custom.json', '{"component":true}');
  const hash = compileInput(root, 'pages/index/index');
  put('miniprogram/components/custom/custom.wxml', '<view>new</view>');
  assert.notEqual(compileInput(root, 'pages/index/index'), hash);
  const directory = path.join(root, 'run'); fs.mkdirSync(directory);
  const client = async tool => {
    if (tool === 'check_wechatide_status') return { ideVersion: '2', skillVersion: '0.3.11', loginExpired: false, versionRelation: 'equal' };
    if (tool === 'automation_runtime_info') return { systemInfo: { SDKVersion: '3' } };
    if (tool === 'automation_evaluate') return { result: { result: { owner: 'one', pending: 0, commands: 0, original: 'same' } } };
    if (tool === 'compile_wxml') { put('miniprogram/pages/index/index.wxml', '<view>changed during compile</view>');return { codeLength: 100 }; }
    if (tool === 'compile_wxss') return { totalCodeLength: 100 };
  };
  const cacheDirectory = path.join(root, 'cache');
  const result = await executeIde({ root, directory, client, cacheDirectory, manifest: captureManifest(root).manifest, plan: { scenarios: [{ scenarioId: 'compile:pages/index/index', required: true }] } });
  assert.equal(result[0].status, 'invalidated');
  assert.equal(fs.existsSync(cacheDirectory), false);
}));

test('外部失败不能被本地绿覆盖；候选变动使真实证据也 invalidated', () => fixture(({ baseline }) => {
  const plan = { scenarios: [{ scenarioId: 'compile:x', required: true, stage: 'G2', status: 'failed' }], gates: {}, inheritedPending: [] };
  assert.equal(finishReceipt(plan, baseline, baseline, [{ status: 'passed' }]).status, 'failed');
  plan.scenarios[0].status = 'passed';
  const invalidated = finishReceipt(plan, baseline, { ...baseline, hash: 'changed' }, [{ status: 'passed' }]);
  assert.equal(invalidated.scenarios[0].status, 'invalidated');assert.equal(invalidated.scenarios[0].originalStatus, 'passed');
  plan.scenarios[0].status = 'invalidated';
  const partial = finishReceipt(plan, baseline, baseline, [{ status: 'passed' }]);
  assert.equal(partial.status, 'invalidated');
  assert.equal(partial.gates.G2, 'invalidated');
  assert.equal(partial.acceptance.releaseAllowed, false);
}));

test('IDE pending 持久化并立即停止，恢复只查原任务再使用其结果', () => fixture(async ({ root, put, baseline }) => {
  put('.codex/skills/wechatide-skill/SKILL.md', '---\nversion: 0.3.11\n---');
  const directory = path.join(root, 'pending-run');fs.mkdirSync(directory);
  const pendingPath = path.join(root, 'ide-pending.json'), calls = [];
  let resolved = false, sent = false;
  const client = async (tool) => {
    calls.push(tool);
    if (tool === 'check_wechatide_status') return { loginExpired: false, versionRelation: 'equal', skillVersion: '0.3.11', ideVersion: '2' };
    if (tool === 'automation_runtime_info') return { currentPage: { path: 'pages/index/index' }, systemInfo: { SDKVersion: '3' } };
    if (tool === 'automation_evaluate') return { result: { result: { owner: 'owner', pending: 0, commands: 0, original: 'same', page: 'pages/index/index' } } };
    if (tool === 'compile_wxml') {
      if (sent) throw new Error('原操作被重复发送');
      sent = true;throw Object.assign(new Error('pending'), { taskId: 'same-task', tool });
    }
    if (tool === 'polling_task_result') return { status: resolved ? 'success' : 'pending', result: { codeLength: 100 } };
    if (tool === 'compile_wxss') return { totalCodeLength: 100 };
    throw new Error(tool);
  };
  const plan = { scenarios: [{ scenarioId: 'compile:pages/index/index', required: true }, { scenarioId: 'compile:subpackages/finance/report/report', required: true }] };
  let results = await executeIde({ root, plan, manifest: baseline, directory, client, pendingPath });
  assert.equal(results.length, 1);assert.equal(results[0].status, 'blocked');
  assert.equal(results[0].pendingTask.taskId, 'same-task');assert.equal(calls.includes('compile_wxss'), false);
  assert.equal(JSON.parse(fs.readFileSync(pendingPath)).taskId, 'same-task');
  calls.length = 0;
  results = await executeIde({ root, plan, manifest: baseline, directory, client, pendingPath });
  assert.equal(calls[0], 'polling_task_result');assert.equal(calls.includes('compile_wxml'), false);
  assert.ok(results.every(item => item.status === 'blocked'));
  resolved = true;calls.length = 0;
  results = await executeIde({ root, plan: { scenarios: [plan.scenarios[0]] }, manifest: baseline, directory, client, pendingPath });
  assert.equal(results[0].status, 'passed');assert.equal(calls.includes('compile_wxml'), false);
  assert.equal(JSON.parse(fs.readFileSync(pendingPath)).status, 'consumed');
}));

test('编译pending换SDK后不消费旧摘要，WXSS恢复不重发已完成的WXML', () => fixture(async ({ root, put }) => {
  put('.codex/skills/wechatide-skill/SKILL.md', '---\nversion: 0.3.11\n---');
  const directory = path.join(root, 'run');fs.mkdirSync(directory);
  const pendingPath = path.join(root, 'pending.json'), cacheDirectory = path.join(root, 'cache');
  let sdk = '3', pending = true, wxmlCalls = 0, wxssCalls = 0;
  const client = async tool => {
    if (tool === 'check_wechatide_status') return { ideVersion: '2', skillVersion: '0.3.11', loginExpired: false, versionRelation: 'equal' };
    if (tool === 'automation_runtime_info') return { systemInfo: { SDKVersion: sdk } };
    if (tool === 'automation_evaluate') return { result: { result: { owner: 'one', pending: 0, commands: 0 } } };
    if (tool === 'compile_wxml') { wxmlCalls++;return { codeLength: 100 }; }
    if (tool === 'compile_wxss') { wxssCalls++;if(pending)throw Object.assign(new Error('pending'), {taskId:'wxss-task'});return {totalCodeLength:100}; }
    if (tool === 'polling_task_result') return { status: 'success', result: { totalCodeLength: 100 } };
  };
  const manifest = captureManifest(root).manifest, plan = {scenarios:[{scenarioId:'compile:pages/index/index',required:true}]};
  const run = () => executeIde({root,directory,pendingPath,cacheDirectory,client,manifest,plan});
  assert.equal((await run())[0].status, 'blocked');
  sdk = '4';pending = false;
  assert.equal((await run())[0].status, 'invalidated');
  assert.equal(wxmlCalls, 1);assert.equal(wxssCalls, 1);
  assert.equal(fs.existsSync(cacheDirectory), false);
  sdk = '3';
  assert.equal((await run())[0].status, 'passed');
  assert.equal(wxmlCalls, 1);assert.equal(wxssCalls, 1);
}));

test('损坏的编译证据artifact按cache miss处理，不能复用或阻断重编译', () => fixture(async ({root,put}) => {
  put('.codex/skills/wechatide-skill/SKILL.md','---\nversion: 0.3.11\n---');
  const directory = path.join(root,'run');fs.mkdirSync(directory);const cacheDirectory = path.join(root,'cache');
  let count = 0;
  const client = async tool => {
    if(tool==='check_wechatide_status')return {ideVersion:'2',skillVersion:'0.3.11',loginExpired:false,versionRelation:'equal'};
    if(tool==='automation_runtime_info')return {systemInfo:{SDKVersion:'3'}};
    if(tool==='automation_evaluate')return {result:{result:{pending:0,commands:0}}};
    if(tool==='compile_wxml'){count++;return {codeLength:100};}
    if(tool==='compile_wxss')return {totalCodeLength:100};
  };
  let index = 0;
  const run=()=>{const current=path.join(directory,String(index++));fs.mkdirSync(current);return executeIde({root,directory:current,cacheDirectory,client,manifest:captureManifest(root).manifest,plan:{scenarios:[{scenarioId:'compile:pages/index/index',required:true}]}});};
  const first=(await run())[0];fs.writeFileSync(first.artifacts.at(-1),'{broken');
  const second=(await run())[0];assert.equal(second.status,'passed');assert.equal(count,2);
  fs.rmSync(second.artifacts.at(-1));fs.mkdirSync(second.artifacts.at(-1));
  const result=await run();
  assert.equal(result[0].status,'passed');
  assert.equal(count,3);
  fs.rmSync(second.artifacts.at(-1),{recursive:true});
  assert.equal((await run())[0].status,'reused');assert.equal(count,3);
}));

test('IDE 取消在每次调用前生效，不继续 WXSS 或下一个页面', () => fixture(async ({ root, put, baseline }) => {
  put('.codex/skills/wechatide-skill/SKILL.md', '---\nversion: 0.3.11\n---');
  const directory = path.join(root, 'cancel-run');fs.mkdirSync(directory);
  const controller = new AbortController(), calls = [];
  const client = async tool => {
    calls.push(tool);
    if (tool === 'check_wechatide_status') return { loginExpired: false, versionRelation: 'equal' };
    if (tool === 'automation_runtime_info') return { currentPage: { path: 'pages/index/index' } };
    if (tool === 'automation_evaluate') return { result: { result: { owner: 'owner', pending: 0, commands: 0, original: 'same' } } };
    if (tool === 'compile_wxml') { await new Promise(resolve => setTimeout(resolve, 10));controller.abort();return { codeLength: 100 }; }
    throw new Error('取消后继续执行: ' + tool);
  };
  const plan = { scenarios: [{ scenarioId: 'compile:pages/index/index', required: true }, { scenarioId: 'compile:subpackages/finance/report/report', required: true }, { scenarioId: 'startup-tabs', required: true }] };
  const results = await executeIde({ root, plan, manifest: baseline, directory, client, signal: controller.signal });
  assert.equal(results.length, 1);assert.equal(calls.filter(tool => tool === 'compile_wxml').length, 1);
  assert.equal(calls.includes('compile_wxss'), false);assert.equal(calls.includes('automation_navigate'), false);
}));

test('Tab 导航只轮询状态而不重复跳转，tasks/weather 都参与原业务指纹', async () => {
  let count = 0;
  const page = await waitPage(async tool => { assert.equal(tool, 'automation_evaluate');return { result: { result: { path: ++count < 2 ? 'pages/index/index' : '/pages/ledger/ledger' } } }; }, 'pages/ledger/ledger', null, { intervalMs: 0 });
  assert.equal(page.path, '/pages/ledger/ledger');assert.equal(count, 2);
  let source;
  await runtimeIdentity(async (tool, flags) => { assert.equal(tool, 'automation_evaluate');source = flags[1];return { result: { result: {} } }; });
  assert.match(source, /tasks:db.tasks/);assert.match(source, /weather:db.weather/);
});

test('只改可解析账本测试选择相关场景，不把未知夹具默默缩测', () => fixture(({ root, put }) => {
  put('miniprogram/tests/ledger.test.js', "const stats = require('../utils/stats');");
  const baseline = captureManifest(root).manifest;
  put('miniprogram/tests/ledger.test.js', "const stats = require('../utils/stats'); stats.changed = true;");
  const result = buildPlan({ ...captureManifest(root), baseline, mode: 'candidate' });
  assert.equal(result.effectiveMode, 'candidate');
  assert.ok(result.scenarios.some(item => item.id === 'ledger-range'));
  assert.equal(result.scenarios.some(item => item.id === 'real-ai'), false);
  put('miniprogram/tests/fixture.js', 'module.exports = {};');
  assert.equal(buildPlan({ ...captureManifest(root), baseline, mode: 'candidate' }).effectiveMode, 'full');
}));

test('不同页面输入独立，相关依赖和相关测试失效，不绑无关报表页面', () => fixture(({ root, put }) => {
  const first = buildPlan({ ...captureManifest(root), mode: 'full' });
  const homeHash = first.scenarios.find(item => item.id === 'home-workspace').inputHash;
  put('miniprogram/subpackages/finance/report/report.wxml', '<view>新的报表</view>');
  const second = buildPlan({ ...captureManifest(root), mode: 'full' });
  assert.equal(second.scenarios.find(item => item.id === 'home-workspace').inputHash, homeHash);
  assert.notEqual(second.scenarios.find(item => item.id === 'finance').inputHash, first.scenarios.find(item => item.id === 'finance').inputHash);
  put('miniprogram/pages/index/index.js', 'Page({ changed: true });');
  assert.notEqual(buildPlan({ ...captureManifest(root), mode: 'full' }).scenarios.find(item => item.id === 'home-workspace').inputHash, homeHash);
}));

test('完整证据复用需同时核对契约、实时环境、全部检查、清理、时间和原件摘要', () => fixture(({ root, plan, baseline }) => {
  const currentPlan = plan();
  const scenario = currentPlan.scenarios.find(item => item.id === 'startup-tabs');
  const environment = { ideVersion: '2', ownerHash: 'owner', fixtureHash: 'fixture' };
  const source = path.join(root, 'proof.json');
  const proof = { ...scenario, status: 'passed', evidenceLevel: 'ide', evidenceEnvironment: environment, executedAt: new Date().toISOString(), checks: [{ id: 'startup-tabs', status: 'passed' }], cleanup: { status: 'passed' } };
  fs.writeFileSync(source, JSON.stringify(proof));
  const bundle = evidenceBundle(root, baseline, environment, { ...proof, artifacts: [source] });
  const reuse = (actual = bundle, actualEnvironment = environment) => reuseEvidence(currentPlan, [actual], { root, environment: actualEnvironment });
  assert.equal(reuse().scenarios.find(item => item.id === 'startup-tabs').status, 'reused');
  assert.equal(reuse(bundle, { ...environment, ownerHash: 'other' }).rejected.length, 1);
  assert.equal(reuseEvidence(currentPlan, [null], { root, environment }).rejected.length, 1);
  assert.equal(reuse({ ...bundle, executedAt: '2020-01-01' }).rejected.length, 1);
  const original = fs.readFileSync(source);
  fs.writeFileSync(source, JSON.stringify({ ...proof, checks: [] }));
  const partial = evidenceBundle(root, baseline, environment, { ...proof, artifacts: [source] });
  assert.match(reuse(partial).rejected[0].reason, /部分证据/);
  fs.writeFileSync(source, JSON.stringify({ ...proof, cleanup: { status: 'failed' } }));
  assert.match(reuse(evidenceBundle(root, baseline, environment, { ...proof, artifacts: [source] })).rejected[0].reason, /清理未完成/);
  fs.writeFileSync(source, JSON.stringify({ ...proof, inputHash: 'changed' }));
  assert.match(reuse(evidenceBundle(root, baseline, environment, { ...proof, artifacts: [source] })).rejected[0].reason, /相同输入/);
  fs.writeFileSync(source, original);
  fs.appendFileSync(source, ' ');
  assert.match(reuse().rejected[0].reason, /内容改变/);
  fs.unlinkSync(source);
  assert.equal(reuse().rejected.length, 1);
}));

test('必需契约及验证证据齐全能收敛完成，但不隐式授权发布或用空测试通过', () => fixture(({ root, baseline, plan }) => {
  const result = plan();
  result.scenarios = result.scenarios.map(item => item.required ? { ...item, status: 'passed', evidenceVerified: true } : item);
  const receipt = finishReceipt(result, baseline, baseline, [{ status: 'passed' }]);
  assert.equal(receipt.acceptance.selectedContractsComplete, true);
  assert.equal(receipt.acceptance.complete, false);
  const full = finishReceipt({ ...result, capabilityAcceptance: { ok: true, total: 59, verified: 59 } }, baseline, baseline, [{ status: 'passed' }]);
  assert.equal(full.acceptance.complete, true);
  assert.equal(full.acceptance.releaseAllowed, false);
  assert.equal(receipt.acceptance.releaseAllowed, false);
  assert.equal(receipt.release.upload, 'not_started');
  assert.equal(receipt.release.publish, 'not_started');
  assert.equal(finishReceipt(result, baseline, baseline, []).acceptance.complete, false);
  result.scenarios[0].evidenceVerified = false;
  const unverified = finishReceipt(result, baseline, baseline, [{ status: 'passed' }]);
  assert.equal(unverified.acceptance.complete, false);
  assert.equal(unverified.status, 'blocked');
  assert.ok(unverified.inheritedPending.includes(result.scenarios[0].scenarioId));
  assert.ok(unverified.acceptance.pending.includes(result.scenarios[0].scenarioId));
}));

test('权威路由还需目标记录和就绪字段；只读通道恢复一次不重发原导航或保存', async () => {
  let reads = 0, recoveries = 0;
  const client = async tool => {
    if (tool === 'automation_runtime_info') { recoveries++;return {}; }
    assert.equal(tool, 'automation_evaluate');
    reads++;
    if (reads === 1) throw Object.assign(new Error('disconnected'), { code: 'TOOL_FAILURE' });
    return { result: { result: { path: 'pages/harvest/harvest', data: reads === 2 ? { id: 'wrong' } : { id: 'original', loaded: false } } } };
  };
  const page = await waitPage(client, 'pages/harvest/harvest', null, { intervalMs: 0, record: { key: 'id', value: 'original' }, readyFields: ['loaded'] });
  assert.equal(page.data.id, 'original');
  assert.equal(recoveries, 1);
  await assert.rejects(waitPage(async () => ({ result: { result: { path: 'pages/index/index' } } }), 'pages/mine/mine', null, { attempts: 2, intervalMs: 0 }), error => error.code === 'PAGE_TIMEOUT');
  await assert.rejects(waitPage(async () => { throw Object.assign(new Error('broken'), { code: 'TOOL_FAILURE' }); }, 'pages/mine/mine', null, { attempts: 2, intervalMs: 0 }), error => error.code === 'TOOL_FAILURE');
});

test('长链断点先固化请求，已提交回执丢失只观察原命令，清理失败保留恢复点', () => fixture(async ({ root, plan }) => {
  const scenario = plan().scenarios.find(item => item.id === 'startup-tabs');
  const checkpoint = path.join(root, 'checkpoint.json');
  let writes = 0, cleanupCalls = 0, ready = false, canClean = false;
  const steps = [
    { id: 'save', request: { id: 'original-command' }, start: async () => { writes++;throw new Error('timeout-after-commit'); }, observe: async request => ({ pending: !ready, commandId: request.id, total: 10000 }), assert: result => assert.equal(result.total, 10000) },
    { id: 'cleanup', request: { id: 'original-cleanup' }, start: async () => { cleanupCalls++; }, observe: async () => ({ pending: !canClean, remaining: canClean ? 0 : 1 }), assert: result => assert.equal(result.remaining, 0) }
  ];
  const run = () => resumeScenario({ scenario, environment: { owner: 'fixture' }, checkpoint, steps });
  await assert.rejects(run(), error => error.code === 'STEP_PENDING');
  ready = true;
  await assert.rejects(run(), error => error.code === 'STEP_PENDING');
  assert.equal(JSON.parse(fs.readFileSync(checkpoint)).steps.save.status, 'passed');
  canClean = true;
  assert.equal((await run()).steps.cleanup.status, 'passed');
  assert.equal(writes, 1);assert.equal(cleanupCalls, 1);
  await assert.rejects(resumeScenario({ scenario, environment: { owner: 'fixture' }, checkpoint, steps: steps.map(step => ({ ...step, request: { id: 'other-request' } })) }), error => error.code === 'CHECKPOINT_CHANGED');
  await assert.rejects(resumeScenario({ scenario: { ...scenario, inputHash: 'changed' }, environment: { owner: 'fixture' }, checkpoint, steps }), error => error.code === 'CHECKPOINT_CHANGED');
}));

test('原生路由已到达仍等精确交互结果，嵌套记录和零结果不误判为未就绪', async () => {
  let reads = 0;
  const page = await waitPage(async tool => {
    assert.equal(tool, 'automation_evaluate');
    reads++;
    return { result: { result: { path: 'pages/ledger/ledger', data: reads === 1 ? { sheet: '', view: 'list', total: { count: 6 }, target: { id: 'wrong' }, loading: true } : { sheet: 'filter', view: 'week', total: { count: 0 }, target: { id: 'original' }, loading: false } } } };
  }, 'pages/ledger/ledger', null, { intervalMs: 0, record: { key: 'target.id', value: 'original' }, readyFields: ['total.count'], expectedData: { sheet: 'filter', view: 'week', 'total.count': 0, loading: false } });
  assert.equal(reads, 2);
  assert.equal(page.data.total.count, 0);
  await assert.rejects(waitPage(async () => ({ result: { result: { path: 'pages/ledger/ledger', data: { loading: true } } } }), 'pages/ledger/ledger', null, { attempts: 2, intervalMs: 0, expectedData: { loading: false } }), error => error.code === 'PAGE_TIMEOUT');
});

test('云端证据不靠IDE环境或离线声明复用，缺实时云代码指纹必须拒绝', () => fixture(({ root, baseline }) => {
  const result = buildPlan({ ...captureManifest(root), mode: 'full' });
  const scenario = result.scenarios.find(item => item.id === 'business-chain');
  const environment = { ideVersion: '2', ownerHash: 'owner', fixtureHash: 'fixture' };
  const source = path.join(root, 'cloud-proof.json');
  const proof = { ...scenario, status: 'passed', evidenceLevel: 'cloud', evidenceEnvironment: environment, executedAt: new Date().toISOString(), checks: scenario.testIds.map(id => ({ id, status: 'passed' })), cleanup: { status: 'passed' } };
  fs.writeFileSync(source, JSON.stringify(proof));
  const bundle = evidenceBundle(root, baseline, environment, { ...proof, artifacts: [source] });
  const reused = reuseEvidence(result, [bundle], { root, environment });
  assert.match(reused.rejected[0].reason, /实时云端/);
  assert.equal(reused.scenarios.find(item => item.id === 'business-chain').status, 'blocked');
}));

test('微信只读元素结果允许数值 / 文本，不把协议允许的 primitive 判为失败', () => {
  assert.equal(responseResult({ ok: true, result: 1156 }, 'automation_element_action'), 1156);
  assert.equal(responseResult({ ok: true, result: '' }, 'get_simulator_console'), '');
  assert.throws(() => responseResult({ ok: false, result: 1 }, 'automation_element_action'), /拒绝或失败/);
  assert.throws(() => responseResult({ ok: true, result: { success: false } }, 'automation_navigate'), /拒绝或失败/);
  assert.throws(() => responseResult({ ok: true, result: { status: 'pending', taskId: 'original' } }, 'automation_navigate'), error => error.taskId === 'original');
});

test('模型恢复只接受终态零动作请求，其他断言和已有草稿不重放', () => {
  const timeout = new Error('real_model_request_not_succeeded:req');
  assert.equal(canRecoverTerminalModel(timeout, { status: 'timed_out', result: { actions: [] } }), true);
  assert.equal(canRecoverTerminalModel(timeout, { status: 'succeeded', result: { actions: [{ type: 'plot.create' }] } }), false);
  assert.equal(canRecoverTerminalModel(new Error('page_semantic_assertion'), { status: 'timed_out', result: { actions: [] } }), false);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync: realExecFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const repo = path.join(__dirname, '../..');
const filename = path.join(repo, 'scripts/deploy-records.js');
const nativeRequire = createRequire(filename);
const PRODUCTION = { appid: 'wxd63b1265355b0538', env: 'cloud1-d5gzevmwkdff99eb5' };
const FUNCTIONS = ['accountCleanup', 'advisorAgent', 'advisorChat', 'feedback', 'login', 'plotRecognition', 'userRecords', 'weatherBackfill', 'weatherDaily', 'weatherForecast'];

// 与 rich-release-contract.test.js 相同的做法：在 vm 沙箱里加载脚本，只替换 ./cloud-admin 与 child_process，绝不触达真实云端。
function load({ root = repo, state = 'Active', timeout = 20, cloud: extra = {}, request = () => Buffer.from('zip'), execFileSync } = {}) {
  const calls = [];
  const cloud = (service, action, input) => {
    calls.push({ action, input });
    if (action === 'GetFunction') return { Status: state, Timeout: timeout, ModTime: 'fixture' };
    if (action === 'GetFunctionAddress') return { Url: 'https://fixture.cos.ap-shanghai.myqcloud.com/code.zip' };
    if (action in extra) return extra[action]();
    if (action === 'UpdateFunctionCode') return {};
    throw new Error('unexpected_action ' + action);
  };
  const module = { exports: {} };
  const sandbox = { module, exports: module.exports, process, console, Buffer, URL, require: name => name === './cloud-admin' ? { ROOT: root, createAdmin: () => ({ ...PRODUCTION, cloud }), request }
    : name === 'child_process' ? { execFileSync: execFileSync || (() => { throw new Error('unexpected_command'); }) } : nativeRequire(name) };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  return { helper: module.exports, calls };
}

// 云端 zip 的内存替身：entries 是「文件名 → 内容」；值为 THROWS 表示清单里有但读不出字节。
const THROWS = Symbol('unreadable');
function fakeUnzip(entries) {
  return (command, args) => {
    assert.equal(command, 'unzip');
    if (args[0] === '-Z1') return Buffer.from(Object.keys(entries).map(name => name + '\n').join(''));
    assert.equal(args[0], '-p');
    if (!(args[2] in entries) || entries[args[2]] === THROWS) throw new Error('not in archive');
    return Buffer.from(entries[args[2]]);
  };
}

test('可部署函数由 cloudfunctions/ 目录推导，共 10 个且与超时表一一对应', () => {
  const { helper } = load();
  assert.deepEqual([...helper.functionNames()], FUNCTIONS);
  const table = helper.timeoutTable();
  assert.deepEqual([...Object.keys(table).sort()], FUNCTIONS);
  assert.equal(table.advisorAgent.timeoutSeconds, 120);
  // 目录之外的函数名（探针临时函数等）仍然拒绝
  assert.throws(() => helper.verify('probe_temp'), /未授权/);
  // deploy 的打包排除规则：node_modules 与 *.test.js 不进候选清单
  for (const name of FUNCTIONS) assert.ok(helper.candidateFiles(name).every(file => !file.includes('node_modules') && !file.endsWith('.test.js')));
});

test('逐文件回读区分内容不同、云端缺失、无法读取，云端多出的文件单列', () => {
  const { helper, calls } = load({ execFileSync: fakeUnzip({ 'index.js': fs.readFileSync(path.join(repo, 'cloudfunctions/login/index.js')), 'auth.js': 'wrong-code', 'leftover.js': 'x' }) });
  const report = helper.readback('login');
  assert.equal(report.ok, false);
  assert.equal(report.verified, false);
  assert.equal(report.outcome, 'may-have-landed');
  const status = Object.fromEntries(report.fileResults.map(item => [item.file, item.status]));
  assert.equal(status['index.js'], 'match');
  assert.equal(status['auth.js'], 'mismatch');
  assert.equal(status['package.json'], 'missing');
  assert.equal(status['package-lock.json'], 'missing');
  assert.deepEqual([...report.extraFiles], ['leftover.js']);
  // 旧接口 verify 在不一致时抛错并点名文件；只读，不产生任何写调用
  assert.throws(() => helper.verify('login'), error => error.code === 'CODE_MISMATCH' && /auth\.js（内容不同）/.test(error.message) && /package\.json（云端缺失）/.test(error.message));
  assert.throws(() => helper.verify('login'), /package-lock\.json（云端缺失）/);
  assert.ok(calls.every(call => ['GetFunction', 'GetFunctionAddress'].includes(call.action)));
});

test('清单里有但读不出字节的文件记为无法读取，不会算作通过', () => {
  const { helper } = load({ execFileSync: fakeUnzip({ 'index.js': THROWS, 'auth.js': THROWS }) });
  const report = helper.readback('login');
  assert.equal(report.ok, false);
  assert.ok(report.fileResults.filter(item => ['index.js', 'auth.js'].includes(item.file)).every(item => item.status === 'unreadable'));
});

test('函数仍在部署中（Creating/Updating）时回读直接拒绝，绝不报成功', () => {
  for (const state of ['Creating', 'Updating']) {
    const { helper, calls } = load({ state });
    assert.throws(() => helper.verify('login'), error => error.code === 'NOT_ACTIVE' && error.state === state && /尚未可用/.test(error.message));
    assert.ok(calls.every(call => call.action === 'GetFunction'), '不应下载或比对代码');
    assert.equal(helper.deploymentOutcome('login').outcome, 'pending');
  }
  assert.equal(load({ state: 'Failed' }).helper.deploymentOutcome('login').outcome, 'failed');
  assert.equal(load({ state: 'UpdateFailed' }).helper.deploymentOutcome('login').outcome, 'failed');
});

test('写入失败与可能已落地是两种结果：提交失败不回读；提交成功但代码不一致是 may-have-landed', () => {
  const zipOnly = (command, args) => { assert.equal(command, 'zip'); fs.writeFileSync(args[2], 'fixture-zip'); };
  const failed = load({ execFileSync: zipOnly, cloud: { UpdateFunctionCode: () => { throw new Error('UpdateFunctionCode: ResourceUnavailable'); } } });
  assert.throws(() => failed.helper.deploy('login'), /ResourceUnavailable/);
  assert.ok(failed.calls.every(call => ['GetFunction', 'UpdateFunctionCode'].includes(call.action)), '写失败后不应回读');
  const landed = load({ execFileSync: (command, args) => command === 'zip' ? zipOnly(command, args) : fakeUnzip({ 'index.js': 'old' })(command, args) });
  assert.equal(landed.helper.deploy('login').state, 'submitted');
  assert.equal(landed.helper.readback('login').outcome, 'may-have-landed');
  assert.equal(landed.helper.deploymentOutcome('login').outcome, 'may-have-landed');
});

test('timeout-verify 只读比对线上超时与 docs/cloud/timeouts.json，并报告不一致', () => {
  const ok = load({ timeout: 20 });
  const single = ok.helper.timeoutVerify('login');
  assert.equal(single.functions[0].expected, 20);
  assert.equal(single.ok, true);
  // 全量比对：mock 对所有函数返回 20 秒，只有 login 与 weatherBackfill 真正是 20
  const all = ok.helper.timeoutVerify();
  assert.equal(all.functions.length, 10);
  assert.equal(all.ok, false);
  assert.deepEqual([...all.functions].filter(item => item.matches).map(item => item.function), ['login', 'weatherBackfill']);
  assert.equal(all.functions.find(item => item.function === 'advisorAgent').actual, 20);
  assert.equal(all.functions.find(item => item.function === 'advisorAgent').expected, 120);
  assert.ok(ok.calls.every(call => call.action === 'GetFunction'), '不得有任何写调用');
  assert.throws(() => load().helper.timeoutVerify('probe_temp'), /未授权/);
});

test('超时表本身坏了要报错，不能拿坏表放过比对', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-timeout-table-'));
  try {
    fs.mkdirSync(path.join(root, 'docs/cloud'), { recursive: true });
    fs.mkdirSync(path.join(root, 'cloudfunctions/login'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs/cloud/timeouts.json'), JSON.stringify({ version: 1, functions: { login: { timeoutSeconds: 0, why: '坏值' } } }));
    assert.throws(() => load({ root }).helper.timeoutVerify('login'), /超时表条目无效: login/);
    fs.writeFileSync(path.join(root, 'docs/cloud/timeouts.json'), JSON.stringify({ version: 2, functions: {} }));
    assert.throws(() => load({ root }).helper.timeoutVerify('login'), /超时表格式无效/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('用真实 zip/unzip 验证回读：与 deploy 相同的打包命令得到逐文件一致，改动后分出不一致、缺失与多余', t => {
  try { realExecFileSync('zip', ['-v']); realExecFileSync('unzip', ['-v']); }
  catch { t.skip('本机没有 zip/unzip'); return; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-readback-zip-'));
  const pack = (files, exclude) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-readback-src-'));
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
      fs.writeFileSync(path.join(directory, name), content);
    }
    // 与 deploy 一致：zip 放在源目录之外的临时目录，不打进包里
    const archive = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-readback-zip-')), 'code.zip');
    const args = ['-q', '-r', archive, '.'];
    if (exclude) args.push('-x', 'node_modules/*', '*.test.js');
    realExecFileSync('zip', args, { cwd: directory });
    const bytes = fs.readFileSync(archive);
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(path.dirname(archive), { recursive: true, force: true });
    return bytes;
  };
  try {
    const directory = path.join(root, 'cloudfunctions/login');
    const files = { 'index.js': 'exports.main = 1\n', 'auth.js': 'auth\n', 'lib/nested.js': 'nested\n', 'package.json': '{}\n', 'node_modules/dep/index.js': 'dep\n', 'login.test.js': 'test\n' };
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
      fs.writeFileSync(path.join(directory, name), content);
    }
    const real = { root, execFileSync: realExecFileSync };
    const same = load({ ...real, request: () => pack(files, true) });
    const report = same.helper.readback('login');
    assert.equal(report.outcome, 'verified', JSON.stringify(report.fileResults));
    assert.deepEqual([...report.fileResults].map(item => item.file), ['auth.js', 'index.js', 'lib/nested.js', 'package.json']);
    assert.deepEqual([...report.extraFiles], []);
    assert.equal(same.helper.verify('login').verified, true);

    const stale = load({ ...real, request: () => pack({ ...files, 'auth.js': 'changed\n', 'leftover.js': 'old\n' }, true) });
    const drifted = stale.helper.readback('login');
    assert.equal(drifted.ok, false);
    assert.deepEqual([...drifted.fileResults].filter(item => item.status !== 'match').map(item => item.file + ':' + item.status), ['auth.js:mismatch']);
    assert.deepEqual([...drifted.extraFiles], ['leftover.js']);
    const gone = load({ ...real, request: () => pack({ 'index.js': 'exports.main = 1\n' }, true) });
    assert.deepEqual([...gone.helper.readback('login').fileResults].map(item => item.status), ['missing', 'match', 'missing', 'missing']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('云端 zip 带函数名前缀目录时按去掉前缀比对', () => {
  const { helper } = load({ execFileSync: fakeUnzip({ 'login/index.js': fs.readFileSync(path.join(repo, 'cloudfunctions/login/index.js'), 'utf8'), 'login/auth.js': 'nope' }) });
  const report = helper.readback('login');
  assert.equal(report.fileResults.find(item => item.file === 'index.js').status, 'match');
  assert.equal(report.fileResults.find(item => item.file === 'auth.js').status, 'mismatch');
});

test('入库的超时表能被 timeoutTable 读取，并覆盖 cloudfunctions 下的每一个函数', () => {
  const real = require('../../scripts/deploy-records');
  const table = real.timeoutTable();
  const names = fs.readdirSync(path.join(__dirname, '../../cloudfunctions'), { withFileTypes: true }).filter(entry => entry.isDirectory() && fs.existsSync(path.join(__dirname, '../../cloudfunctions', entry.name, 'package.json'))).map(entry => entry.name).sort();
  assert.deepEqual(Object.keys(table).sort(), names);
  for (const [name, row] of Object.entries(table)) assert.ok(Number.isSafeInteger(row.timeoutSeconds) && row.timeoutSeconds > 0 && row.why.trim(), name + ' 的取值与依据必须完整');
});

test('cloudfunctions/<函数>/config.json 的 timeout 与 docs/cloud/timeouts.json 一致，config.json 一改就重跑本测试', () => {
  const cloud = path.join(__dirname, '../../cloudfunctions');
  const table = require('../../scripts/deploy-records').timeoutTable();
  const declared = [];
  for (const name of fs.readdirSync(cloud, { withFileTypes: true })) {
    const file = path.join(cloud, name.name, 'config.json');
    if (!name.isDirectory() || !fs.existsSync(file)) continue;
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 没有 timeout 字段的 config.json（只有 triggers）不参与比对
    if (!('timeout' in config)) continue;
    declared.push(name.name);
    assert.ok(table[name.name], name.name + ' 的 config.json 声明了 timeout，但超时表里没有这个函数');
    assert.equal(config.timeout, table[name.name].timeoutSeconds, name.name + ' 的 config.json timeout 与 docs/cloud/timeouts.json 不一致');
  }
  // 曾经漂移过的 advisorAgent（config.json 60 对超时表 120）必须仍在比对范围内
  assert.ok(declared.includes('advisorAgent') && declared.includes('advisorChat'), '声明了 timeout 的函数：' + declared.join(', '));
  // 静态守卫：只改 config.json 时 dev 选测也必须重跑本测试，因为它不 require config.json
  const guards = require('../../scripts/regression-config').staticGuards.filter(guard => guard.test === 'miniprogram/tests/cloud-deploy-readback.test.js');
  assert.equal(guards.length, 1);
  assert.ok(guards[0].match.test('cloudfunctions/advisorAgent/config.json'));
  assert.ok(!guards[0].match.test('cloudfunctions/advisorAgent/nested/config.json'), '只匹配函数目录下一层的 config.json');
});

test('inspectRuntimeDeps 拦截 Nodejs16.13 下装入 sax@2.0.0 或 engines.node >= 22 的依赖', () => {
  const loginFiles = Object.fromEntries(
    ['index.js', 'auth.js', 'config.json', 'package.json', 'package-lock.json'].map(file => [file, fs.readFileSync(path.join(repo, 'cloudfunctions/login', file))])
  );
  const badEntries = {
    ...loginFiles,
    'node_modules/sax/package.json': JSON.stringify({ name: 'sax', version: '2.0.0', engines: { node: '>=22' } }),
    'node_modules/good/package.json': JSON.stringify({ name: 'good', version: '1.0.0', engines: { node: '>=14' } })
  };
  const bad = load({ execFileSync: fakeUnzip(badEntries) });
  const report = bad.helper.readback('login');
  assert.equal(report.ok, false);
  assert.equal(report.outcome, 'dep-incompatible');
  assert.equal(report.runtimeDepsCompatible, false);
  assert.equal(report.incompatibleDeps.length, 1);
  assert.equal(report.incompatibleDeps[0].name, 'sax');
  assert.throws(() => bad.helper.verify('login'), error => error.code === 'RUNTIME_DEP_INCOMPATIBLE' && /sax@2\.0\.0/.test(error.message));

  const goodEntries = {
    ...loginFiles,
    'node_modules/good/package.json': JSON.stringify({ name: 'good', version: '1.0.0', engines: { node: '>=16' } })
  };
  const good = load({ execFileSync: fakeUnzip(goodEntries) });
  const okReport = good.helper.verify('login');
  assert.equal(okReport.runtimeDepsCompatible, true);
  assert.equal(okReport.runtimeDepsChecked, 1);
});

test('smoke 冒烟拦截 145 code exit unexpected 并放行正常业务返回', () => {
  const crash = load({
    cloud: {
      Invoke: () => ({ Result: { ErrMsg: '145 code exit unexpected', RetMsg: JSON.stringify({ errorCode: 1, errorMessage: '145 code exit unexpected' }) } })
    }
  });
  const bad = crash.helper.smoke('weatherBackfill');
  assert.equal(bad.ok, false);
  assert.match(bad.errMsg, /145/);

  const healthy = load({
    cloud: {
      Invoke: () => ({ Result: { ErrMsg: '', RetMsg: JSON.stringify({ ok: false, reason: 'noauth' }) } })
    }
  });
  const ok = healthy.helper.smoke('weatherBackfill');
  assert.equal(ok.ok, true);
  const all = healthy.helper.smoke();
  assert.equal(all.ok, true);
  assert.equal(all.checked, 10);
});


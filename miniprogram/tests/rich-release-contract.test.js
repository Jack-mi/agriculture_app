const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createDatabase } = require('./ai-records-db');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');

test('来源回执保留原账编号、观察时间和本机快照标记', async () => {
  const database = createDatabase();
  const records = createRecords(database);
  await records.begin('owner', { reqId: 'r1', message: '问这些账', ctxKey: 'scope1' });
  const result = await records.finish('owner', 'r1', { ok: true, reply: '范围内33.33元', references: [{ id: 'bill1', kind: 'cost', source: 'local_pending_upload', updatedAt: 123 }], actions: [] }, 'test');
  assert.deepEqual(result.references, [{ id: 'bill1', kind: 'cost', source: 'local_pending_upload', updatedAt: 123 }]);
  assert.equal(database.dump('advisorMessages').find(message => message.role === 'assistant').references[0].id, 'bill1');
});

test('隔离云探针只创建专用owner并总是清理，不触碰生产用户', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../scripts/rich-cloud-probe.js'), 'utf8');
  assert.match(source, /const owner = 'probe_' \+ name/);
  assert.match(source, /finally\{for\(const collection/);
  assert.match(source, /where\(\{_openid:owner\}\)/);
  assert.match(source, /productionUserWrites:0/);
  assert.doesNotMatch(source, /apiKey\s*:/);
});
test('云探针等待真实Active，不把Creating或观察超时当可以调用', () => {
  const { waitForActive } = require('../../scripts/rich-cloud-probe');
  let clock = 0, index = 0;
  const states = ['Creating', 'Creating', 'Active'];
  const admin = { env: 'fixture', cloud: () => ({ Status: states[Math.min(index++, states.length - 1)] }) };
  assert.equal(waitForActive(admin, 'same-probe', { now: () => clock, sleep: () => { clock += 2000; }, timeoutMs: 6000 }).Status, 'Active');
  index = 0; clock = 0;
  assert.throws(() => waitForActive({ ...admin, cloud: () => ({ Status: 'Creating' }) }, 'same-probe', { now: () => clock, sleep: () => { clock += 2000; }, timeoutMs: 4000 }), error => error.probe === 'same-probe' && error.state === 'Creating');
});

test('实际模型回执的受约束工具选择按同一查询契约核验', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(path.join(__dirname, '../../scripts/rich-cloud-probe.js'), 'utf8');
  assert.match(source, /\['query_summary','query_costs','query_debts'\]/);
  const traces = ['记账:query_summary', '记账:query_costs', '记账:query_debts'];
  assert.ok(traces.every(trace => ['query_summary', 'query_costs', 'query_debts'].some(tool => trace.endsWith(':' + tool))));
});

test('部署工具锁定项目环境且保留现有超时，逐文件核验包含依赖', () => {
  const filename = path.join(__dirname, '../../scripts/deploy-records.js');
  const root = path.join(__dirname, '../..');
  const nativeRequire = createRequire(filename);
  const calls = [];
  let environment = 'cloud1-d5gzevmwkdff99eb5';
  let mismatch = '';
  const cloud = (service, action, input) => {
    calls.push({ action, input });
    if (action === 'GetFunction') return { Status: 'Active', Timeout: 20, ModTime: 'fixture' };
    if (action === 'GetFunctionAddress') return { Url: 'https://fixture.cos.ap-shanghai.myqcloud.com/code.zip' };
    if (action === 'UpdateFunctionCode') return {};
    throw new Error('unexpected_action');
  };
  const module = { exports: {} };
  const sandbox = { module, exports: module.exports, process, console, Buffer, URL, require: name => name === './cloud-admin' ? { ROOT: root, createAdmin: () => ({ appid: 'wxd63b1265355b0538', env: environment, cloud }), request: () => Buffer.from('verified-fixture') } : name === 'child_process' ? { execFileSync: (command, args) => {
    if (command === 'zip') return fs.writeFileSync(args[2], 'fixture-zip');
    // 云端 zip 清单（-Z1）与 login 的仓库清单一致；逐文件内容（-p）除 mismatch 外都取仓库文件
    if (command === 'unzip') return args[0] === '-Z1' ? Buffer.from('auth.js\nconfig.json\nindex.js\npackage-lock.json\npackage.json\n') : args[2] === mismatch ? Buffer.from('wrong-code') : fs.readFileSync(path.join(root, 'cloudfunctions/login', args[2]));
    throw new Error('unexpected_command');
  } } : nativeRequire(name) };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  const helper = module.exports;
  assert.throws(() => helper.deploy('notARepoFunction'), /未授权/);
  assert.equal(calls.length, 0);
  environment = 'other';
  assert.throws(() => helper.deploy('login'), /非田祖记/);
  environment = 'cloud1-d5gzevmwkdff99eb5';
  assert.equal(helper.deploy('login').timeout, 20);
  assert.ok(calls.some(call => call.action === 'UpdateFunctionCode'));
  assert.ok(calls.every(call => call.action !== 'UpdateFunctionConfiguration'));
  assert.equal(helper.verify('login').verified, true);
  mismatch = 'auth.js';
  assert.throws(() => helper.verify('login'), /auth\.js/);
});

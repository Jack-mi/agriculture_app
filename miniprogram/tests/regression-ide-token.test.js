'use strict';
// 回归脚本的 IDE 客户端：CLI 令牌是可选的。IDE 未开启令牌校验时本机没有令牌也要能调用；
// 配置了令牌才带 --token；IDE 明确要求令牌时归为 blocked（退出码 2），不算候选的代码失败。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const regression = require('../../scripts/regression');
const ide = require('../../scripts/regression-ide');

async function withClient(extraEnv, response, run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agri-ide-token-'));
  const saved = { runProcess: regression.runProcess, env: { ...process.env } };
  const calls = [];
  regression.runProcess = async options => { calls.push(options.args); return { cancelled: false, output: JSON.stringify({ ok: true, tool: 't', result: response }) }; };
  Object.assign(process.env, { HOME: home, WECHATIDE_TOKEN: '', ...extraEnv });
  try {
    await run(client => client('check_wechatide_status', ['--skill-version', '0.3.11']), calls);
  } finally {
    regression.runProcess = saved.runProcess;
    // 逐项还原而不是整体替换 process.env：整体替换不会改回真实环境变量，os.homedir() 读的是真实环境。
    for (const key of Object.keys(process.env)) if (!(key in saved.env)) delete process.env[key];
    Object.assign(process.env, saved.env);
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('没有令牌时不带 --token，照样能调用', async () => {
  await withClient({}, { success: true, loginExpired: false, versionRelation: 'equal' }, async (call, calls) => {
    const result = await ide.createClient(process.cwd());
    await call(result);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].includes('--token'), false);
  });
});

test('配置了 WECHATIDE_TOKEN 或 ~/.wechatide-token 才带 --token', async () => {
  await withClient({ WECHATIDE_TOKEN: 'from-env' }, { success: true }, async (call, calls) => {
    await call(ide.createClient(process.cwd()));
    assert.equal(calls[0][calls[0].indexOf('--token') + 1], 'from-env');
  });
  await withClient({}, { success: true }, async (call, calls) => {
    // withClient 已把 HOME 指到临时目录；写一个令牌文件再建客户端
    fs.writeFileSync(path.join(os.homedir(), '.wechatide-token'), 'from-file\n');
    await call(ide.createClient(process.cwd()));
    assert.equal(calls[0][calls[0].indexOf('--token') + 1], 'from-file');
  });
});

test('IDE 明确要求令牌时归为 blocked，而不是 TOOL_FAILURE', () => {
  assert.throws(() => ide.responseResult({ ok: false, reason: 'cli_token_required' }, 'compile_wxml'), error => error.code === 'BLOCKED' && /令牌/.test(error.message));
});

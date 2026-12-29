const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const guard = require('../../scripts/pitfall-guard');

const ROOT = path.resolve(__dirname, '../..');
const HOOK_SCRIPT = path.join(ROOT, '.agents/hooks/pitfall-pretool.js');
const HOOKS_JSON = path.join(ROOT, '.agents/hooks.json');
const PRE_COMMIT = path.join(ROOT, '.githooks/pre-commit');

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-pitfall-'));
}

function putFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function runHook(payload) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const out = execFileSync(process.execPath, [HOOK_SCRIPT], { input, encoding: 'utf8' });
  return JSON.parse(out.trim());
}

test('docs/pitfalls.md 与 scripts/pitfall-guard.js 的 12 条编号完全同步', () => {
  const md = fs.readFileSync(path.join(ROOT, 'docs/pitfalls.md'), 'utf8');
  const mdIds = [...md.matchAll(/^### (PF-\d{3})[：:]/gm)].map(m => m[1]);
  const codeIds = guard.PITFALLS.map(p => p.id);
  assert.equal(codeIds.length, 12);
  assert.deepEqual(mdIds, codeIds);
});

test('真实仓库全量 pitfall-guard check 通过且覆盖 PF-001/002/003/006/007', () => {
  const result = guard.runChecks({ root: ROOT, stage: 'all' });
  assert.equal(result.ok, true, result.problems.join('\n'));
  for (const id of ['PF-001', 'PF-002', 'PF-003', 'PF-006', 'PF-007']) {
    assert.ok(result.checked.includes(id), `应检查 ${id}`);
  }
});

test('合成夹具可拦截 PF-001 / PF-002 / PF-006 / PF-007', () => {
  const root = makeTempRoot();
  try {
    // PF-001: 旧版 wx-server-sdk
    putFile(root, 'cloudfunctions/login/package.json', JSON.stringify({ dependencies: { 'wx-server-sdk': '~2.6.3' } }));
    assert.equal(guard.checkPF001(root).status, 'failed');

    // PF-002: 缺少 POST 兼容层
    putFile(root, 'cloudfunctions/userRecords/index.js', 'exports.main = () => rawStorage.getUploadMetadata({});');
    assert.equal(guard.checkPF002(root).status, 'failed');

    // PF-006: publicMine 缺 onReady + 首页新增未白名单事件
    putFile(root, 'miniprogram/utils/auth.js', [
      "const publicMine = ['onLoad', 'onShow'];",
      "function canBrowse(route, method) { return route === 'pages/index/index' && ['weatherPosition'].includes(method); }",
      'module.exports = { canBrowse };'
    ].join('\n'));
    putFile(root, 'miniprogram/pages/index/index.wxml', '<scroll-view id="home-context-scroll" bindtap="mysteryGuestTap"></scroll-view>');
    const pf006 = guard.checkPF006(root);
    assert.equal(pf006.status, 'failed');
    assert.match(pf006.problems.join('\n'), /onReady/);
    assert.match(pf006.problems.join('\n'), /mysteryGuestTap/);

    // PF-007: app.json 缺 voice 页 + holdStart 缺 voiceConsent.hasConsented
    putFile(root, 'miniprogram/app.json', JSON.stringify({ subpackages: [{ root: 'subpackages/legal', pages: ['terms', 'privacy'] }] }));
    putFile(root, 'miniprogram/utils/advisor-runtime.js', 'const d = { holdStart() { wx.authorize({ scope: "scope.record" }); } };');
    const pf007 = guard.checkPF007(root);
    assert.equal(pf007.status, 'failed');
    assert.match(pf007.problems.join('\n'), /voice/);
    assert.match(pf007.problems.join('\n'), /voiceConsent\.hasConsented/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('inspectCommand 精准拦截高危命令并放行安全鉴权赋值', () => {
  // PF-011: /tmp 软链路径
  assert.equal(guard.inspectCommand('/Applications/wechatwebdevtools.app/Contents/MacOS/cli upload --project "$PWD" -v 0.16.29 -i /tmp/out.json').decision, 'deny');
  assert.equal(guard.inspectCommand('WECHAT_DEVTOOLS_CLI_TOKEN="$(cat ~/.wechatide-token)" /Applications/wechatwebdevtools.app/Contents/MacOS/cli upload --project "$PWD" -v 0.16.29 -i "$PWD/tmp/out.json"').decision, 'allow');

  // PF-012: 凭据泄露 vs 安全环境变量赋值
  assert.equal(guard.inspectCommand('cat .env').decision, 'deny');
  assert.equal(guard.inspectCommand('cat ~/.wechatide-token').decision, 'deny');
  assert.equal(guard.inspectCommand('echo "$WECHAT_DEVTOOLS_CLI_TOKEN"').decision, 'deny');
  assert.equal(guard.inspectCommand('export WECHAT_DEVTOOLS_CLI_TOKEN="$(tr -d "\\r\\n" < ~/.wechatide-token)"').decision, 'allow');

  // PF-012: ego-browser evaluate 合成点击提审按钮
  assert.equal(guard.inspectCommand("ego-browser nodejs -e 'await page.evaluate(() => { btn.click(); /* 继续提交 */ })'").decision, 'deny');
  assert.equal(guard.inspectCommand("ego-browser nodejs -e 'await page.click(\"text=继续提交\")'").decision, 'allow');

  // 只读部署校验命令放行
  assert.equal(guard.inspectCommand('node scripts/deploy-records.js smoke').decision, 'allow');
  assert.equal(guard.inspectCommand('node scripts/deploy-records.js verify login').decision, 'allow');
});

test('PreToolUse Hook 子进程契约（allow / deny / Edits 数组 / 异常 fail-open）', () => {
  assert.deepEqual(runHook({ toolCall: { name: 'run_command', args: { CommandLine: 'cat ~/.wechatide-token' } } }).decision, 'deny');
  assert.deepEqual(runHook({ toolCall: { name: 'run_command', args: { CommandLine: 'ls -la' } } }), { decision: 'allow' });
  assert.equal(runHook({
    toolCall: {
      name: 'edit_file',
      args: {
        Path: path.join(ROOT, 'cloudfunctions/login/package.json'),
        Edits: [{ Target: '"wx-server-sdk": "^4.0.3"', Replacement: '"wx-server-sdk": "~2.6.3"' }]
      }
    }
  }).decision, 'deny');
  assert.equal(runHook({
    toolCall: {
      name: 'write_file',
      args: {
        Path: path.join(ROOT, 'cloudfunctions/userRecords/index.js'),
        Content: 'exports.main = async () => rawStorage.getUploadMetadata({});'
      }
    }
  }).decision, 'deny');
  // 非法 JSON fail-open
  assert.deepEqual(runHook('{not valid json'), { decision: 'allow' });
});

test('.agents/hooks.json 与 .githooks/pre-commit 就绪', () => {
  const cfg = JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8'));
  assert.ok(cfg['agriculture-pitfall-guard']);
  assert.ok(Array.isArray(cfg['agriculture-pitfall-guard'].PreToolUse));
  const entry = cfg['agriculture-pitfall-guard'].PreToolUse[0];
  assert.equal(entry.matcher, 'run_command|edit_file|write_file');
  assert.equal(entry.hooks[0].command, 'node ./hooks/pitfall-pretool.js');
  const stat = fs.statSync(PRE_COMMIT);
  assert.ok((stat.mode & 0o111) !== 0, '.githooks/pre-commit 必须具备可执行权限');
});

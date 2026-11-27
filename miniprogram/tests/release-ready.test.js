const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { captureManifest } = require('../../scripts/regression');
const ready = require('../../scripts/check-release-ready');

// 临时 git 仓库夹具：一次发布（准备 1.2.3 候选），之后在工作区模拟各种改动；不触碰真实仓库与真实回执目录。
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-release-ready-'));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-release-ready-store-'));
  const git = args => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (name, content) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), content); };
  const versionFile = version => put('miniprogram/utils/build-version.js', "module.exports = '" + version + "';\n");
  const receipt = fields => {
    put('.store/receipt.json', JSON.stringify({ status: 'passed', acceptance: { complete: true }, finalCandidateHash: captureManifest(root).manifest.hash, ...fields }));
    fs.writeFileSync(path.join(store, 'latest-accepted.json'), JSON.stringify({ receipt: path.join(root, '.store/receipt.json') }));
  };
  git(['init', '-q']);
  put('miniprogram/app.js', 'App({})\n');
  versionFile('1.2.2');
  git(['add', '-A']); git(['commit', '-q', '-m', 'init']);
  versionFile('1.2.3');
  put('docs/platform/privacy-apis.json', JSON.stringify({ apis: [{ api: 'wx.getLocation', purpose: '定位', guide: '位置', files: ['app.js'] }] }));
  put('docs/releases.md', '# 发布记录\n\n## 2026-01-01 示例功能 1.2.3（开发包上传成功）\n\n- 候选提交 `abc`，上传任务 success / execution_success。\n');
  git(['add', '-A']); git(['commit', '-q', '-m', '准备1.2.3正式候选：示例功能']);
  const run = (options = {}) => ready.checkReleaseReady({ root, store, env: {}, ...options });
  const cleanup = () => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(store, { recursive: true, force: true }); };
  return { root, store, git, put, versionFile, receipt, run, cleanup, rule: (result, name) => result.results.find(item => item.rule === name) };
}

test('miniprogram 改了但版本没升 → 不通过；升版本后通过', () => {
  const f = fixture();
  try {
    assert.equal(f.rule(f.run(), 'version-bump').data.lastRelease.version, '1.2.3');
    f.put('miniprogram/app.js', 'App({ changed: true })\n');
    const stale = f.run();
    assert.equal(stale.ok, false);
    assert.match(f.rule(stale, 'version-bump').lines.join('\n'), /未升版本/);
    assert.deepEqual(f.rule(stale, 'version-bump').data.miniprogramChanged, ['miniprogram/app.js']);
    f.versionFile('1.2.4');
    f.receipt();
    const fresh = f.run();
    assert.equal(fresh.ok, true, ready.render(fresh));
    assert.equal(f.rule(fresh, 'version-bump').status, 'passed');
    assert.equal(f.rule(fresh, 'release-notes').status, 'passed');
    assert.equal(f.rule(fresh, 'acceptance-receipt').status, 'passed');
    assert.equal(f.rule(fresh, 'privacy-declaration').status, 'passed');
    // 只改测试不算产品改动（不需要升版本）；但测试文件属于候选输入，回执仍要对应新的候选
    f.put('miniprogram/tests/x.test.js', 'test()\n');
    const testsOnly = f.run();
    assert.equal(f.rule(testsOnly, 'version-bump').status, 'passed');
    assert.deepEqual(f.rule(testsOnly, 'version-bump').data.miniprogramChanged, ['miniprogram/app.js', 'miniprogram/utils/build-version.js']);
    assert.equal(f.rule(testsOnly, 'acceptance-receipt').status, 'failed');
  } finally { f.cleanup(); }
});

test('隐私接口声明清单缺失或声明了不存在的文件 → 不通过（清单已入库，缺失不是跳过）', () => {
  const f = fixture();
  try {
    f.versionFile('1.2.4');
    f.receipt();
    assert.equal(f.rule(f.run(), 'privacy-declaration').status, 'passed');
    f.put('docs/platform/privacy-apis.json', JSON.stringify({ apis: [{ api: 'wx.getLocation', purpose: '定位', guide: '位置', files: ['pages/gone/*.js'] }] }));
    assert.equal(f.rule(f.run(), 'privacy-declaration').status, 'failed');
    fs.rmSync(path.join(f.root, 'docs/platform/privacy-apis.json'));
    const missing = f.rule(f.run(), 'privacy-declaration');
    assert.equal(missing.status, 'failed');
    assert.match(missing.lines.join('\n'), /缺少 docs\/platform\/privacy-apis\.json/);
  } finally { f.cleanup(); }
});

test('BYPASS：AGRICULTURE_UPLOAD_GATE=0 没写原因 → 不通过；写了 AGRI_GATE_BYPASS_REASON → 通过但明示绕过', () => {
  const f = fixture();
  try {
    f.put('miniprogram/app.js', 'App({ changed: true })\n');
    f.versionFile('1.2.4');
    const silent = f.run({ env: { AGRICULTURE_UPLOAD_GATE: '0' } });
    assert.equal(silent.ok, false);
    assert.match(ready.render(silent), /BYPASS: AGRICULTURE_UPLOAD_GATE=0 .*AGRI_GATE_BYPASS_REASON/);
    const explained = f.run({ env: { AGRICULTURE_UPLOAD_GATE: '0', AGRI_GATE_BYPASS_REASON: ' 仅定位范围，用户已授权 ' } });
    assert.equal(explained.ok, true);
    assert.equal(f.rule(explained, 'acceptance-receipt').status, 'bypassed');
    assert.match(ready.render(explained), /BYPASS: AGRICULTURE_UPLOAD_GATE=0 .*原因：.*仅定位范围/);
    // 未设置或设为 1 时都不绕过：没有回执就不通过
    assert.equal(f.run().ok, false);
    assert.equal(f.run({ env: { AGRICULTURE_UPLOAD_GATE: '1' } }).ok, false);
  } finally { f.cleanup(); }
});

test('验收回执哈希不一致、未完成或未通过 → 不通过', () => {
  const f = fixture();
  try {
    f.receipt({ finalCandidateHash: 'f'.repeat(64) });
    const mismatch = f.run();
    assert.equal(mismatch.ok, false);
    assert.match(f.rule(mismatch, 'acceptance-receipt').lines.join('\n'), /finalCandidateHash/);
    f.receipt({ acceptance: { complete: false } });
    assert.match(f.rule(f.run(), 'acceptance-receipt').lines.join('\n'), /acceptance\.complete/);
    f.receipt({ status: 'blocked' });
    assert.match(f.rule(f.run(), 'acceptance-receipt').lines.join('\n'), /status="blocked"/);
    // 回执对应的是生成时的候选；之后任何候选文件变化都会让哈希失配
    f.receipt();
    assert.equal(f.rule(f.run(), 'acceptance-receipt').status, 'passed');
    f.put('cloudfunctions/login/index.js', 'exports.main = () => ({})\n');
    assert.equal(f.rule(f.run(), 'acceptance-receipt').status, 'failed');
  } finally { f.cleanup(); }
});

test('发布记录：同一行多个版本各算各的，上传状态取该版本片段里最后一个状态词', () => {
  const notes = [
    '## 旧版 1.2.3（已上传）',
    '- `1.2.4` 已上传，审核已撤回。',
    '- `1.2.5` 首次上传失败；重试上传成功。',
    '- `1.2.6` 开发包上传成功，`1.2.7` 待上传。',
    '## 1.2.8（上传失败）',
    '## 1.2.9（未上传）',
  ].join('\n');
  const parsed = ready.parseReleaseNotes(notes);
  assert.deepEqual(parsed.uploaded.map(item => item.version), ['1.2.3', '1.2.4', '1.2.5', '1.2.6']);
});

test('发布提交识别规则与发布记录解析', () => {
  for (const subject of ['准备0.16.12正式候选：欠款分段范围名与报表统一', '发布0.16.11开发包：修复回归并记录上传', '记录0.16.10自动更新包上传', '记录 0.16.8 图文教程与上传', 'docs: 记录0.16.13腾讯定位验证与候选上传', '准备0.16.10自动更新版本']) assert.match(subject, ready.RELEASE_SUBJECT, subject);
  for (const subject of ['fix: 0.16.13 国内腾讯定位与全应用坐标对齐', '记录天气上游超时的查实结论与三条待办', '完整收口 UI 大改版，准备 0.16.0 正式提审', '记录新版介绍全用户重置与云端校验结果']) assert.doesNotMatch(subject, ready.RELEASE_SUBJECT, subject);
  assert.deepEqual(ready.parseVersion('0.16.13'), [0, 16, 13]);
  for (const bad of ['0.16', 'v0.16.13', '0.16.13-beta', '00.16.13', '1.2.3.4']) assert.equal(ready.parseVersion(bad), null, bad);
  assert.equal(ready.readVersion("module.exports = '1.2.3';\n"), '1.2.3');
  const notes = ready.parseReleaseNotes([
    '## 2026-11-26 国内腾讯定位与全应用坐标对齐 0.16.13（正式发布候选已上传）',
    '- 平台 selfCheck?version=0.16.12 返回 success:false。',
    '- `0.16.1` 任务 confirmation_upload_x 因 2221KB 超限失败。',
    '- 唯一上传任务 `confirmation_upload_y` 终态 success / execution_success，完整包 1 字节。',
    '- **2026-10-30：`0.11.3` 已正式发布上线。**'
  ].join('\n'));
  assert.deepEqual(notes.mentioned, ['0.11.3', '0.16.1', '0.16.12', '0.16.13']);
  assert.deepEqual(notes.uploaded.map(item => item.version), ['0.16.13', '0.11.3']);
  assert.equal(notes.uploaded.find(item => item.version === '0.16.13').kind, 'heading');
});

test('同一行的各版本只按自己的后续状态判断上传结果', () => {
  for (const line of [
    '- `1.2.3` 已上传；下一候选 `1.2.4` 待上传。',
    '- `1.2.3` 已上传；下一候选 `1.2.4` 未上传。',
    '- `1.2.4` 上传失败；当前版本 `1.2.3` 已上传。',
    '- `1.2.3` 未上传；重试 `1.2.3` 已上传；下一候选 `1.2.4` 准备上传。',
    '## 当前版本 1.2.3（已上传）；下一候选 1.2.4（体验版准备上传）'
  ]) {
    const notes = ready.parseReleaseNotes(line);
    assert.deepEqual(notes.mentioned, ['1.2.3', '1.2.4'], line);
    assert.deepEqual(notes.uploaded, [{ version: '1.2.3', line: 1, kind: line.startsWith('## ') ? 'heading' : 'line' }], line);
    const result = ready.checkReleaseNotes({ version: '1.2.4', notes });
    assert.equal(result.data.highestUploaded, '1.2.3', line);
    assert.equal(result.data.newerThanEveryUploaded, true, line);
  }
});

test('标题里的上传失败、未上传和准备上传不算已上传', () => {
  for (const status of ['上传失败', '未上传', '准备上传', '待上传']) {
    for (const suffix of ['', '，体验版']) {
      const line = '## 候选 1.2.4（' + status + suffix + '）';
      const notes = ready.parseReleaseNotes(line);
      assert.deepEqual(notes.mentioned, ['1.2.4'], line);
      assert.deepEqual(notes.uploaded, [], line);
    }
  }
});

test('找不到发布提交时退回到最早提交作为基线并说明', () => {
  const f = fixture();
  try {
    // git 替身只把发布提交从 log 里隐去，其余命令照常；相当于一个从未按约定写发布提交的仓库
    f.put('miniprogram/app.js', 'App({ changed: true })\n');
    f.versionFile('1.2.4');
    const git = args => args[0] === 'log' ? f.git(['log', '--format=%H%x09%s']).split('\n').filter(line => line && !/准备|记录/.test(line)).join('\n') + '\n' : f.git(args);
    const fallback = f.run({ git });
    const rule = f.rule(fallback, 'version-bump');
    assert.equal(rule.data.baselineKind, 'earliest-commit');
    assert.equal(rule.data.baseline, f.git(['rev-list', '--max-parents=0', 'HEAD']).trim());
    assert.match(rule.lines.join('\n'), /找不到发布提交/);
    assert.equal(rule.status, 'passed');
  } finally { f.cleanup(); }
});

test('隐私声明清单：缺失只警告；存在时校验结构及声明文件真实存在', () => {
  const f = fixture();
  try {
    f.put('miniprogram/pages/mine/mine.js', 'Page({})\n');
    f.put('docs/platform/privacy-apis.json', JSON.stringify({ apis: [{ api: 'wx.getLocation', purpose: '定位', guide: '位置', files: ['pages/mine/*.js'] }] }));
    const valid = f.rule(f.run(), 'privacy-declaration');
    assert.equal(valid.status, 'passed');
    assert.equal(valid.data.apis, 1);
    f.put('docs/platform/privacy-apis.json', JSON.stringify({ apis: [{ api: 'wx.getLocation', files: ['pages/gone/*.js'] }] }));
    assert.equal(f.rule(f.run(), 'privacy-declaration').status, 'failed');
    f.put('docs/platform/privacy-apis.json', '{bad json');
    assert.equal(f.rule(f.run(), 'privacy-declaration').status, 'failed');
    f.put('docs/platform/privacy-apis.json', JSON.stringify({ apis: [] }));
    assert.equal(f.rule(f.run(), 'privacy-declaration').status, 'failed');
  } finally { f.cleanup(); }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { check } = require('../../scripts/check-release-version');

const root = path.resolve(__dirname, '../..');
const version = require('../utils/build-version');

test('upload requires the canonical project and matching embedded log version', () => {
  assert.equal(check(['upload', '--project', root, '--upload-version', version]), version);
  assert.equal(check(['upload', '--project=' + root, '--upload-version=' + version]), version);
  assert.throws(() => check(['upload', '--project', root, '--upload-version', '0.9.5']), /拒绝旧编号/);
  assert.throws(() => check(['upload', '--project', os.tmpdir(), '--upload-version', version]), /当前项目根目录/);
  assert.throws(() => check(['upload', '--project', root]), /只能指定一次/);
  assert.throws(() => check(['upload', '--project', root, '--upload-version', version, '--upload-version', '0.9.5']), /只能指定一次/);
  assert.equal(check(['simulator_refresh', '--project', root]), undefined);
});

test('the wrapper rejects a stale upload before credentials, popup handling or cloud calls', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-release-version-test-'));
  try {
    const result = spawnSync('bash', [path.join(root, 'scripts/wxrun.sh'), 'upload', '--project', root, '--upload-version', '0.9.5'], {
      cwd: root, env: { ...process.env, HOME: temporary, WECHATIDE_TOKEN: '' }, encoding: 'utf8', timeout: 5000
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /拒绝旧编号/);
    assert.doesNotMatch(result.stderr, /缺少令牌/);
    assert.doesNotMatch(result.stdout, /wechatide|异步任务/);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});

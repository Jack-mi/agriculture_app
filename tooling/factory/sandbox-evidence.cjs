'use strict';
// Security evidence, not workflow scheduling state. No credentials or model calls.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');

function fingerprint(root) {
  const pack = path.join(root, '.archon/workflows/agri');
  const rules = [];
  for (const directory of fs.readdirSync(pack).sort()) {
    const dir = path.join(pack, directory);
    if (!fs.statSync(dir).isDirectory() || directory.startsWith('.')) continue;
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.yaml')).sort()) {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      const configs = [...text.matchAll(/^\s{4}(?:sandbox|codex):[^\n]*\n(?:\s{6}.*\n)*/gm)].map(m => m[0].trim());
      if (configs.length) rules.push([directory, name, configs]);
    }
  }
  return hash(JSON.stringify([
    fs.realpathSync(root), process.env.AGRI_FACTORY_CHANNEL || 'catpaw', rules,
    fs.readFileSync(path.join(root, 'tooling/factory/archon.env'), 'utf8'),
    fs.readFileSync(path.join(root, 'tooling/factory/sandbox-probe-fixture.sh'), 'utf8'),
    ...['sandbox/commands/probe-read.md', '.shared/scripts/sandbox-verdict.ts', '.shared/scripts/safety.ts'].map(file => fs.readFileSync(path.join(pack, file), 'utf8')),
    fs.readFileSync(__filename, 'utf8'),
  ]));
}

function check(root, file) {
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (receipt.fingerprint !== fingerprint(root) || receipt.status !== 'passed' || !receipt.runId) {
    throw new Error('引擎或沙箱配置已变化，请先运行 agri.sh probe-sandbox');
  }
  return receipt;
}

if (require.main === module) {
  const [action, root, file, runId, expected] = process.argv.slice(2);
  try {
    if (action === 'fingerprint') {
      console.log(fingerprint(root));
    } else if (action === 'record' && runId) {
      if (expected !== fingerprint(root)) throw new Error('探针运行期间安全配置变化，不记录过期证据');
      const receipt = { status: 'passed', fingerprint: fingerprint(root), runId, at: new Date().toISOString() };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(receipt), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
      console.log('agri: 已记录当前安全配置的探针证据 ' + runId);
    } else if (action === 'check') {
      console.log('agri: 沙箱探针证据匹配 ' + check(root, file).runId);
    } else throw new Error('未知探针证据操作');
  } catch (error) {
    console.error('agri: 安全证据不可用：' + (error.code === 'ENOENT' ? '请先运行 agri.sh probe-sandbox' : error.message));
    process.exitCode = 1;
  }
}
module.exports = { fingerprint, check };

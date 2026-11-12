const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

function check(args, root) {
  root = root || path.resolve(__dirname, '..');
  if (args[0] !== 'upload') return;
  function option(name) {
    const positions = args.map((value, index) => value === name || value.startsWith(name + '=') ? index : -1).filter(index => index >= 0);
    if (positions.length !== 1) throw new Error('上传必须且只能指定一次 ' + name);
    const index = positions[0];
    return args[index].includes('=') ? args[index].slice(name.length + 1) : args[index + 1];
  }
  const project = option('--project');
  const version = option('--upload-version');
  if (!project || fs.realpathSync(project) !== fs.realpathSync(root)) throw new Error('上传工程必须为当前项目根目录');
  const source = fs.readFileSync(path.join(root, 'miniprogram/utils/build-version.js'), 'utf8');
  const match = source.match(/^module\.exports\s*=\s*'([0-9]+\.[0-9]+\.[0-9]+)';\s*$/);
  if (!match || version !== match[1]) throw new Error('上传版本必须等于 miniprogram/utils/build-version.js，拒绝旧编号或日志版本不一致的包');
  return version;
}

function acceptanceGate(root = path.resolve(__dirname, '..'), store = path.join(os.homedir(), '.local/share/agriculture/regression')) {
  let pointer, receipt, artifact;
  try {
    pointer = JSON.parse(fs.readFileSync(path.join(store, 'latest-accepted.json'), 'utf8'));
    receipt = JSON.parse(fs.readFileSync(pointer.receipt, 'utf8'));
    artifact = JSON.parse(fs.readFileSync(pointer.capabilities, 'utf8'));
  } catch (error) { throw new Error('全业务真实验收未完成，拒绝上传'); }
  const manifest = require('./regression').captureManifest(root).manifest;
  if (!receipt.acceptance || receipt.acceptance.complete !== true || receipt.status !== 'passed' || receipt.finalCandidateHash !== manifest.hash || receipt.uploadInputHash !== manifest.uploadHash) throw new Error('验收候选已变化或未完整通过，拒绝上传');
  if (!pointer.capabilitiesSha256 || pointer.capabilitiesSha256 !== crypto.createHash('sha256').update(fs.readFileSync(pointer.capabilities)).digest('hex')) throw new Error('验收汇总件已变化，拒绝上传');
  const audit = require('./capability-matrix').verifyEvidence(artifact, { env: artifact.environment, owner: artifact.owner }, root);
  if (!audit.ok) throw new Error('AI、页面、云读回或清理证据不完整，拒绝上传');
  const deployments = require('./deploy-records');
  deployments.verify('login'); deployments.verify('userRecords'); deployments.verify('advisorAgent');
  return receipt;
}

if (require.main === module) {
  try { const args = process.argv.slice(2); check(args); if (args[0] === 'upload' && process.env.AGRICULTURE_UPLOAD_GATE === '1') acceptanceGate(); }
  catch (error) { console.error('[release] ' + error.message); process.exitCode = 1; }
}

module.exports = { check, acceptanceGate };

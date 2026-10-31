const fs = require('fs');
const path = require('path');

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

if (require.main === module) {
  try { check(process.argv.slice(2)); }
  catch (error) { console.error('[release] ' + error.message); process.exitCode = 1; }
}

module.exports = { check };

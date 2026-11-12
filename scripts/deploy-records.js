const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, request, ROOT } = require('./cloud-admin');

const FUNCTIONS = ['login', 'userRecords', 'advisorAgent', 'advisorChat', 'accountCleanup', 'weatherBackfill', 'weatherForecast'];
function target(name) {
  if (!FUNCTIONS.includes(name)) throw new Error('拒绝部署未授权函数');
  const admin = createAdmin();
  if (admin.appid !== 'wxd63b1265355b0538' || admin.env !== 'cloud1-d5gzevmwkdff99eb5') throw new Error('拒绝操作非田祖记生产环境');
  return admin;
}

function deploy(name) {
  const admin = target(name);
  const directory = path.join(ROOT, 'cloudfunctions', name);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-deploy-'));
  const filename = path.join(temporary, 'code.zip');
  try {
    execFileSync('zip', ['-q', '-r', filename, '.', '-x', 'node_modules/*', '*.test.js'], { cwd: directory });
    const code = fs.readFileSync(filename);
    let existing;
    try { existing = admin.cloud('scf', 'GetFunction', { FunctionName: name, Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16'); }
    catch (error) { if (!/ResourceNotFound/.test(error.message)) throw error; }
    if (existing) admin.cloud('scf', 'UpdateFunctionCode', { FunctionName: name, Namespace: admin.env, ZipFile: code.toString('base64'), InstallDependency: 'TRUE', Handler: 'index.main', CodeSource: 'ZipFile' }, '2018-04-16');
    else {
      const original = admin.cloud('scf', 'GetFunction', { FunctionName: 'login', Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
      const environment = original.Environment;
      const result = admin.cloud('tcb', 'CreateFunction', { FunctionName: name, EnvId: admin.env, Stamp: 'MINI_QCBASE', Code: { ZipFile: code.toString('base64') }, CodeSource: 'ZipFile', Handler: 'index.main', InstallDependency: 'TRUE', Runtime: original.Runtime, Role: original.Role, Environment: environment, Timeout: 30, MemorySize: 256 });
      if (result.SCFErrorCode) throw new Error('CreateFunction: ' + result.SCFErrorCode + ' ' + result.SCFErrorMsg);
    }
    const timeout = existing ? existing.Timeout : 30;
    return { function: name, bytes: code.length, sha256: crypto.createHash('sha256').update(code).digest('hex'), timeout, state: 'submitted', env: admin.env };
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function status(name) {
  const admin = target(name);
  const result = admin.cloud('scf', 'GetFunction', { FunctionName: name, Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
  return { function: name, state: result.Status, timeout: result.Timeout, modifiedAt: result.ModTime };
}

function configure(name) {
  if (!['userRecords', 'advisorAgent', 'advisorChat'].includes(name)) throw new Error('拒绝修改未授权函数');
  const admin = target(name);
  const current = status(name);
  if (current.state !== 'Active') throw new Error('函数尚未可用，不能修改配置');
  admin.cloud('scf', 'UpdateFunctionConfiguration', { FunctionName: name, Namespace: admin.env, Timeout: name === 'advisorAgent' ? 120 : 30 }, '2018-04-16');
  return status(name);
}

function verify(name) {
  const admin = target(name);
  const current = status(name);
  if (current.state !== 'Active') throw new Error('函数尚未可用，不能核验代码');
  const address = admin.cloud('scf', 'GetFunctionAddress', { FunctionName: name, Namespace: admin.env }, '2018-04-16');
  const url = new URL(address.Url);
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname.endsWith('.myqcloud.com')) throw new Error('代码下载地址不属于腾讯云');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-verify-'));
  const filename = path.join(temporary, 'code.zip');
  try {
    const code = request(address.Url, undefined, {}, true);
    fs.writeFileSync(filename, code);
    const files = [];
    const directory = path.join(ROOT, 'cloudfunctions', name);
    function collect(relative) {
      fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).forEach(entry => {
        if (entry.name === 'node_modules' || entry.name.endsWith('.test.js')) return;
        const next = path.join(relative, entry.name);
        if (entry.isDirectory()) collect(next);
        else if (entry.isFile()) files.push(next);
      });
    }
    collect('');
    const mismatches = files.filter(file => {
      try { return !execFileSync('unzip', ['-p', filename, file], { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).equals(fs.readFileSync(path.join(directory, file))); }
      catch (error) { return true; }
    });
    if (mismatches.length) throw new Error('云端代码与候选不一致：' + mismatches.join('、'));
    return { ...current, env: admin.env, verified: true, files: files.length, codeSha256: crypto.createHash('sha256').update(code).digest('hex'), observedAt: new Date().toISOString() };
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

if (require.main === module) {
  try { console.log(JSON.stringify(process.argv[2] === 'verify' ? verify(process.argv[3]) : process.argv[2] === 'status' ? status(process.argv[3]) : process.argv[2] === 'configure' ? configure(process.argv[3]) : deploy(process.argv[2]))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { deploy, status, configure, verify };

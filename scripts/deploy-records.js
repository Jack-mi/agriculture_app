const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, ROOT } = require('./cloud-admin');

function deploy(name) {
  if (!['userRecords', 'advisorAgent', 'advisorChat'].includes(name)) throw new Error('拒绝部署未授权函数');
  const directory = path.join(ROOT, 'cloudfunctions', name);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-deploy-'));
  const filename = path.join(temporary, 'code.zip');
  try {
    execFileSync('zip', ['-q', '-r', filename, '.', '-x', 'node_modules/*', '*.test.js'], { cwd: directory });
    const code = fs.readFileSync(filename);
    const admin = createAdmin();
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
    const timeout = name === 'advisorAgent' ? 60 : 30;
    return { function: name, bytes: code.length, sha256: crypto.createHash('sha256').update(code).digest('hex'), timeout, state: 'submitted', env: admin.env };
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function status(name) {
  const admin = createAdmin();
  const result = admin.cloud('scf', 'GetFunction', { FunctionName: name, Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
  return { function: name, state: result.Status, timeout: result.Timeout, modifiedAt: result.ModTime };
}

function configure(name) {
  if (!['userRecords', 'advisorAgent', 'advisorChat'].includes(name)) throw new Error('拒绝修改未授权函数');
  const admin = createAdmin();
  const current = status(name);
  if (current.state !== 'Active') throw new Error('函数尚未可用，不能修改配置');
  admin.cloud('scf', 'UpdateFunctionConfiguration', { FunctionName: name, Namespace: admin.env, Timeout: name === 'advisorAgent' ? 60 : 30 }, '2018-04-16');
  return status(name);
}

if (require.main === module) {
  try { console.log(JSON.stringify(process.argv[2] === 'status' ? status(process.argv[3]) : process.argv[2] === 'configure' ? configure(process.argv[3]) : deploy(process.argv[2]))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { deploy, status, configure };

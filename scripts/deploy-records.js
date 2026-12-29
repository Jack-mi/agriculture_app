const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, request, ROOT } = require('./cloud-admin');

// 超时表的唯一来源：scripts/fix-fn-timeout.sh 按它写回，timeout-verify 按它只读比对。
const TIMEOUT_TABLE = 'docs/cloud/timeouts.json';
const PRODUCTION = { appid: 'wxd63b1265355b0538', env: 'cloud1-d5gzevmwkdff99eb5' };

// 可部署函数 = 仓库 cloudfunctions/ 下的目录。目录之外的函数名（隔离探针的临时函数等）一律拒绝。
// 一个目录是云函数，当且仅当它有自己的 package.json。工具留下的隐藏目录（例如代理的 .claude）不算。
function functionNames() {
  return fs.readdirSync(path.join(ROOT, 'cloudfunctions'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(ROOT, 'cloudfunctions', entry.name, 'package.json'))).map(entry => entry.name).sort();
}

// 部署 zip 与回读共用的排除规则：deploy 用 `zip -x node_modules/* *.test.js` 打包，回读按同一规则筛云端清单。
function excludedFromDeploy(file) {
  return file.split('/').includes('node_modules') || file.endsWith('.test.js');
}

function target(name) {
  if (!functionNames().includes(name)) throw new Error('拒绝部署未授权函数');
  const admin = createAdmin();
  if (admin.appid !== PRODUCTION.appid || admin.env !== PRODUCTION.env) throw new Error('拒绝操作非田祖记生产环境');
  return admin;
}

function deploy(name) {
  const admin = target(name);
  const { checkCloudSdkVersions } = require('./check-shared-sync');
  const sdkProblems = checkCloudSdkVersions(ROOT).filter(line => line.includes(`cloudfunctions/${name}/`));
  if (sdkProblems.length) {
    throw new Error('部署前 SDK 版本校验失败（PF-001）：\n' + sdkProblems.join('\n'));
  }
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
      const result = admin.cloud('tcb', 'CreateFunction', { FunctionName: name, EnvId: admin.env, Stamp: 'MINI_QCBASE', Code: { ZipFile: code.toString('base64') }, CodeSource: 'ZipFile', Handler: 'index.main', InstallDependency: 'TRUE', Runtime: original.Runtime, Role: original.Role, Environment: environment, Timeout: timeoutTable()[name].timeoutSeconds, MemorySize: 256 });
      if (result.SCFErrorCode) throw new Error('CreateFunction: ' + result.SCFErrorCode + ' ' + result.SCFErrorMsg);
    }
    const timeout = existing ? existing.Timeout : timeoutTable()[name].timeoutSeconds;
    return {
      function: name, bytes: code.length, sha256: crypto.createHash('sha256').update(code).digest('hex'),
      timeout, state: 'submitted', env: admin.env,
      nextRequiredGates: ['status(Active)', 'verify', 'smoke', 'timeout-verify']
    };
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function status(name, admin) {
  admin = admin || target(name);
  const result = admin.cloud('scf', 'GetFunction', { FunctionName: name, Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
  return { function: name, state: result.Status, timeout: result.Timeout, runtime: result.Runtime || 'Nodejs16.13', modifiedAt: result.ModTime };
}

function configure(name) {
  if (!['userRecords', 'advisorAgent', 'advisorChat'].includes(name)) throw new Error('拒绝修改未授权函数');
  const admin = target(name);
  const current = status(name);
  if (current.state !== 'Active') throw new Error('函数尚未可用，不能修改配置');
  admin.cloud('scf', 'UpdateFunctionConfiguration', { FunctionName: name, Namespace: admin.env, Timeout: timeoutTable()[name].timeoutSeconds }, '2018-04-16');
  // 取值只来自 docs/cloud/timeouts.json，与 timeout-verify、fix-fn-timeout.sh 同一来源
  return status(name);
}

// 超时表读取即校验：表本身坏了要在这里报错，不能拿坏表去改线上或放过比对。
function timeoutTable() {
  const table = JSON.parse(fs.readFileSync(path.join(ROOT, TIMEOUT_TABLE), 'utf8'));
  if (!table || table.version !== 1 || !table.functions || typeof table.functions !== 'object' || Array.isArray(table.functions)) throw new Error('超时表格式无效: ' + TIMEOUT_TABLE);
  for (const [name, row] of Object.entries(table.functions)) {
    if (!row || !Number.isSafeInteger(row.timeoutSeconds) || row.timeoutSeconds <= 0 || typeof row.why !== 'string' || !row.why.trim()) throw new Error('超时表条目无效: ' + name);
  }
  return table.functions;
}

// 只读：逐函数比对线上 timeout 与 docs/cloud/timeouts.json，不修改任何配置。
function timeoutVerify(name) {
  const table = timeoutTable();
  const names = name ? (target(name), [name]) : functionNames();
  const functions = names.map(item => {
    const current = status(item);
    const expected = table[item] ? table[item].timeoutSeconds : null;
    return { function: item, state: current.state, expected, actual: current.timeout, matches: expected !== null && expected === current.timeout };
  });
  // 只在比对单个函数时不把表里其余函数算作「未知」
  const unknownInTable = name ? [] : Object.keys(table).filter(item => !names.includes(item));
  return { ok: functions.every(item => item.matches) && !unknownInTable.length, table: TIMEOUT_TABLE, env: PRODUCTION.env, functions, unknownInTable };
}

// 与 deploy 打包内容一致的本地清单（工作区文件，排除 node_modules 与 *.test.js）。
function candidateFiles(name) {
  const directory = path.join(ROOT, 'cloudfunctions', name);
  const files = [];
  function collect(relative) {
    fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).forEach(entry => {
      const next = path.join(relative, entry.name);
      if (entry.name === 'node_modules' || entry.name.endsWith('.test.js')) return;
      if (entry.isDirectory()) collect(next);
      else if (entry.isFile()) files.push(next);
    });
  }
  collect('');
  return files.sort();
}

// 纯函数：本地清单 × 云端 zip 清单 → 逐文件 match / mismatch / missing / unreadable，另列云端多出的文件。
// read(file) 返回云端字节，local(file) 返回仓库字节；云端清单里没有的文件记 missing，列了但读不出记 unreadable。
function classifyFiles(expected, cloudEntries, read, local) {
  const cloud = new Set(cloudEntries);
  const fileResults = expected.map(file => {
    if (!cloud.has(file)) return { file, status: 'missing', sha256: null };
    let bytes;
    try { bytes = read(file); }
    catch { return { file, status: 'unreadable', sha256: null }; }
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    return { file, status: bytes.equals(local(file)) ? 'match' : 'mismatch', sha256 };
  });
  const wanted = new Set(expected);
  return { fileResults, extraFiles: cloudEntries.filter(file => !wanted.has(file)) };
}

// 云端 zip 清单：去掉目录项；若全部文件都带 `<函数名>/` 前缀则去掉前缀；再按部署排除规则筛掉 node_modules 与 *.test.js。
// 返回 { files, prefix }，回读字节时要把前缀拼回去。
function normalizeEntries(name, entries) {
  const listed = entries.map(entry => entry.trim()).filter(entry => entry && !entry.endsWith('/'));
  const prefix = listed.length && listed.every(entry => entry.startsWith(name + '/')) ? name + '/' : '';
  return { files: listed.map(entry => entry.slice(prefix.length)).filter(entry => !excludedFromDeploy(entry)), prefix };
}

function parseRuntimeMajor(runtime) {
  const match = String(runtime || 'Nodejs16.13').match(/(\d+)/);
  return match ? Number(match[1]) : 16;
}

function minRequiredNodeMajor(enginesNode) {
  if (typeof enginesNode !== 'string' || !enginesNode.trim()) return 0;
  // 处理 ">=22"、">=18.0.0"、"^20"、">=14 || >=22"（若任意分支允许 <= runtime 则不判不兼容）
  const branches = enginesNode.split('||').map(part => part.trim()).filter(Boolean);
  if (!branches.length) return 0;
  const mins = branches.map(branch => {
    const match = branch.match(/(?:>=|>|\^|~)?\s*(\d+)/);
    return match ? Number(match[1]) : 0;
  });
  return Math.min(...mins);
}

// 扫描云端部署 zip 中 node_modules/**/package.json 的 engines.node，拦截要求高于运行时的包（例如 Nodejs16.13 下装进 sax@2.0.0）
function inspectRuntimeDeps(entries, readRaw, runtime = 'Nodejs16.13') {
  const runtimeMajor = parseRuntimeMajor(runtime);
  const rawList = entries.map(entry => entry.trim()).filter(entry => entry && !entry.endsWith('/'));
  const pkgEntries = rawList.filter(entry => /(?:^|\/)node_modules\/.+package\.json$/.test(entry));
  if (!pkgEntries.length) return { checked: 0, runtimeMajor, incompatibleDeps: [], ok: true };
  const incompatibleDeps = [];
  let checked = 0;
  for (const entry of pkgEntries) {
    let raw;
    try { raw = readRaw(entry); } catch { continue; }
    let meta;
    try { meta = JSON.parse(raw.toString('utf8')); } catch { continue; }
    if (!meta || typeof meta !== 'object') continue;
    checked++;
    const pkgName = meta.name || entry;
    const version = meta.version || '';
    const engines = meta.engines && typeof meta.engines.node === 'string' ? meta.engines.node : '';
    const minMajor = minRequiredNodeMajor(engines);
    const versionMajor = Number(String(version).split('.')[0]);
    const isBadSax = pkgName === 'sax' && versionMajor >= 2 && runtimeMajor < 22;
    if ((minMajor > runtimeMajor) || isBadSax) {
      incompatibleDeps.push({ name: pkgName, version, engines: engines || (isBadSax ? '>=22 (sax@2)' : ''), entry });
    }
  }
  return { checked, runtimeMajor, incompatibleDeps, ok: incompatibleDeps.length === 0 };
}

// 逐文件回读云端代码并与仓库比对。只有 Active 才回读；Creating/Updating 等中间态绝不算通过。
function readback(name) {
  const admin = target(name);
  const current = status(name, admin);
  if (current.state !== 'Active') {
    const error = new Error('函数尚未可用，不能核验代码');
    error.code = 'NOT_ACTIVE';
    error.state = current.state;
    throw error;
  }
  const address = admin.cloud('scf', 'GetFunctionAddress', { FunctionName: name, Namespace: admin.env }, '2018-04-16');
  const url = new URL(address.Url);
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname.endsWith('.myqcloud.com')) throw new Error('代码下载地址不属于腾讯云');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-verify-'));
  const filename = path.join(temporary, 'code.zip');
  try {
    const code = request(address.Url, undefined, {}, true);
    fs.writeFileSync(filename, code);
    let entries;
    try { entries = execFileSync('unzip', ['-Z1', filename], { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').split('\n'); }
    catch { throw new Error('云端代码包无法列出文件，不能核验代码'); }
    const { files: cloudFiles, prefix } = normalizeEntries(name, entries);
    const directory = path.join(ROOT, 'cloudfunctions', name);
    const expected = candidateFiles(name);
    const read = file => execFileSync('unzip', ['-p', filename, prefix + file], { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    const readRaw = entry => execFileSync('unzip', ['-p', filename, entry], { maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    const { fileResults, extraFiles } = classifyFiles(expected, cloudFiles, read, file => fs.readFileSync(path.join(directory, file)));
    const depReport = inspectRuntimeDeps(entries, readRaw, current.runtime || 'Nodejs16.13');
    const codeOk = fileResults.every(item => item.status === 'match');
    const ok = codeOk && depReport.ok;
    return {
      ...current, env: admin.env, verified: ok, ok, outcome: !codeOk ? 'may-have-landed' : !depReport.ok ? 'dep-incompatible' : 'verified',
      files: expected.length, fileResults, extraFiles, cloudFiles: cloudFiles.length,
      runtimeDepsChecked: depReport.checked, runtimeDepsCompatible: depReport.ok, incompatibleDeps: depReport.incompatibleDeps,
      codeSha256: crypto.createHash('sha256').update(code).digest('hex'), observedAt: new Date().toISOString()
    };
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

// 与旧接口兼容：一致时返回回读报告，不一致时抛错（错误上带 readback 报告，区分「写失败」与「可能已落地但不一致」）。
function verify(name) {
  const report = readback(name);
  const codeMismatch = report.fileResults.filter(item => item.status !== 'match');
  if (codeMismatch.length) {
    const label = { mismatch: '内容不同', missing: '云端缺失', unreadable: '无法读取' };
    const error = new Error('云端代码与候选不一致：' + codeMismatch.map(item => item.file + '（' + label[item.status] + '）').join('、'));
    error.code = 'CODE_MISMATCH';
    error.readback = report;
    throw error;
  }
  if (!report.runtimeDepsCompatible) {
    const detail = report.incompatibleDeps.map(dep => dep.name + '@' + dep.version + '(' + dep.engines + ')').join('、');
    const error = new Error('云端依赖与运行时 ' + (report.runtime || 'Nodejs16.13') + ' 不兼容：' + detail);
    error.code = 'RUNTIME_DEP_INCOMPATIBLE';
    error.readback = report;
    throw error;
  }
  return report;
}

// 真实 SCF Invoke 冒烟：传空 {}（所有业务云函数均只做鉴权/入参校验，零业务写入），拦截 145 code exit unexpected 等启动崩溃。
function smokeOne(admin, name) {
  const response = admin.cloud('scf', 'Invoke', { FunctionName: name, Namespace: admin.env, ClientContext: JSON.stringify({}) }, '2018-04-16');
  const result = response && response.Result ? response.Result : {};
  const errMsg = result.ErrMsg || '';
  const retRaw = result.RetMsg === undefined || result.RetMsg === null ? '' : String(result.RetMsg);
  let parsed = null;
  try { parsed = retRaw ? JSON.parse(retRaw) : null; } catch { parsed = null; }
  const isObject = !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
  const hasErrorCode = isObject && parsed.errorCode !== undefined;
  const ok = !errMsg && isObject && !hasErrorCode;
  return {
    function: name,
    ok,
    errMsg,
    retMsg: retRaw.slice(0, 240)
  };
}

function smoke(name) {
  if (name) {
    const admin = target(name);
    return smokeOne(admin, name);
  }
  const names = functionNames();
  const admin = target(names[0]);
  const functions = names.map(item => smokeOne(admin, item));
  return {
    ok: functions.every(item => item.ok),
    env: PRODUCTION.env,
    checked: functions.length,
    failed: functions.filter(item => !item.ok).map(item => item.function),
    functions
  };
}

// 写入结果三分：提交后函数 Failed 等为 failed；Active 但代码不一致为 may-have-landed；Creating/Updating 为 pending；只有 Active 且逐文件一致为 landed。
function deploymentOutcome(name) {
  const admin = target(name);
  const current = status(name, admin);
  if (current.state !== 'Active') {
    const failed = ['Failed', 'CreateFailed', 'UpdateFailed', 'Deleted'].includes(current.state);
    return { function: name, state: current.state, outcome: failed ? 'failed' : 'pending' };
  }
  const report = readback(name);
  return { function: name, state: current.state, outcome: report.outcome, extraFiles: report.extraFiles, fileResults: report.fileResults, runtimeDepsCompatible: report.runtimeDepsCompatible, incompatibleDeps: report.incompatibleDeps };
}

if (require.main === module) {
  const [command, name] = process.argv.slice(2);
  try {
    const result = command === 'verify' ? verify(name) : command === 'status' ? status(name) : command === 'configure' ? configure(name)
      : command === 'timeout-verify' ? timeoutVerify(name) : command === 'readback' ? readback(name) : command === 'smoke' ? smoke(name) : deploy(command);
    console.log(JSON.stringify(result));
    if ((command === 'timeout-verify' || command === 'readback' || command === 'smoke') && !result.ok) process.exitCode = 1;
  }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { deploy, status, configure, verify, readback, timeoutVerify, timeoutTable, functionNames, candidateFiles, normalizeEntries, classifyFiles, inspectRuntimeDeps, smoke, deploymentOutcome };

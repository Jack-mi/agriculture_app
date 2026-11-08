const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { key, KEY_PATH, sha256 } = require('./data-backup');

const ROOT = path.resolve(__dirname, '..');
const HOME = path.join(os.homedir(), '.local/share/agriculture');
const DIRECTORY = path.join(HOME, 'local-backups');
const CHUNK_SIZE = 12000;

function skillVersion(root = ROOT) {
  const source = fs.readFileSync(path.join(root, '.codex/skills/wechatide-skill/SKILL.md'), 'utf8');
  const match = source.match(/^version:\s*([0-9]+\.[0-9]+\.[0-9]+)\s*$/m);
  if (!match) throw new Error('项目微信工具技能版本缺失');
  return match[1];
}

function executor() {
  const token = process.env.WECHATIDE_TOKEN || fs.readFileSync(path.join(os.homedir(), '.wechatide-token'), 'utf8').trim();
  function command(tool, flags) {
    let output;
    try {
      output = execFileSync('wechatide', ['-c', 'codex', tool, ...flags, '--token', token], { encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      throw new Error('微信工具读取失败: ' + tool + '，凭据及原始输出未写入日志');
    }
    let response;
    try { response = JSON.parse(output.slice(output.indexOf('{'))); }
    catch (error) { throw new Error('微信工具输出不完整: ' + tool); }
    if (!response.ok || !response.result || response.result.success !== true) throw new Error('微信工具未成功: ' + tool);
    return response.result;
  }
  const status = command('check_wechatide_status', ['--skill-version', skillVersion()]);
  if (status.loginExpired !== false || !['equal', 'agent_ahead'].includes(status.versionRelation)) throw new Error('微信工具登录或版本尚未核验');
  return source => {
    const response = command('automation_evaluate', ['--project', ROOT, '--fn-source', source]);
    if (!response.result || !Object.prototype.hasOwnProperty.call(response.result, 'result')) throw new Error('运行时读取结果不完整');
    return response.result.result;
  };
}

function readString(evaluate, expression) {
  let serialized = '';
  let expected;
  while (expected === undefined || serialized.length < expected) {
    const offset = serialized.length;
    const response = evaluate('function(){const value=(' + expression + ');if(typeof value!=="string")throw new Error("Invalid serialized value");return {length:value.length,chunk:value.slice(' + offset + ',' + (offset + CHUNK_SIZE) + ')};}');
    if (!response || !Number.isSafeInteger(response.length) || response.length < 0 || typeof response.chunk !== 'string' || response.chunk.length > CHUNK_SIZE) throw new Error('本机数据分块未完整返回');
    if (expected !== undefined && response.length !== expected) throw new Error('本机数据分块期间变化');
    expected = response.length;
    if (!response.chunk.length && serialized.length < expected) throw new Error('本机数据分块缺失');
    serialized += response.chunk;
    if (serialized.length > expected) throw new Error('本机数据分块长度错误');
  }
  return serialized;
}

function storageKeys(evaluate) {
  const keys = evaluate('function(){return wx.getStorageInfoSync().keys;}');
  if (!Array.isArray(keys) || keys.some(item => typeof item !== 'string' || !item) || new Set(keys).size !== keys.length) throw new Error('本机Storage清单缺失或重复');
  return keys.slice().sort();
}

function readEntry(evaluate, name) {
  let entry;
  try { entry = JSON.parse(readString(evaluate, 'JSON.stringify({key:' + JSON.stringify(name) + ',value:wx.getStorageSync(' + JSON.stringify(name) + ')})')); }
  catch (error) { throw new Error('本机Storage内容读取不完整'); }
  if (!entry || entry.key !== name || !Object.prototype.hasOwnProperty.call(entry, 'value')) throw new Error('本机Storage内容缺失');
  return entry;
}

function fileReferences(entries) {
  const references = new Set();
  const local = value => typeof value === 'string' && /^(wxfile:\/\/|http:\/\/tmp\/|https?:\/\/usr\/)/.test(value);
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (value.localPath && !value.fileID) {
      if (!local(value.localPath)) throw new Error('本机附件引用不是可核验的本地路径');
      references.add(value.localPath);
    }
    if (local(value.avatarUrl)) references.add(value.avatarUrl);
    Object.values(value).forEach(visit);
  }
  entries.forEach(entry => visit(entry.value));
  return references;
}

function verify(snapshot) {
  if (!snapshot || snapshot.format !== 'agriculture-local-snapshot-v2' || !Array.isArray(snapshot.entries) || !Array.isArray(snapshot.files) || typeof snapshot.appid !== 'string' || !snapshot.appid || !Number.isFinite(Date.parse(snapshot.capturedAt))) throw new Error('本机备份结构不完整');
  const keys = new Set();
  for (const entry of snapshot.entries) {
    if (!entry || typeof entry.key !== 'string' || !entry.key || keys.has(entry.key) || !Object.prototype.hasOwnProperty.call(entry, 'value') || entry.sha256 !== sha256(JSON.stringify({ key: entry.key, value: entry.value }))) throw new Error('本机Storage校验失败');
    keys.add(entry.key);
  }
  if (snapshot.entryCount !== keys.size || snapshot.inventorySha256 !== sha256(JSON.stringify([...keys].sort()))) throw new Error('本机Storage清单校验失败');
  const paths = new Set();
  for (const file of snapshot.files) {
    if (!file || typeof file.path !== 'string' || !file.path || paths.has(file.path) || typeof file.data !== 'string' || !Number.isSafeInteger(file.bytes) || file.bytes < 0) throw new Error('本机附件清单校验失败');
    const content = Buffer.from(file.data, 'base64');
    if (content.toString('base64') !== file.data || content.length !== file.bytes || sha256(content) !== file.sha256) throw new Error('本机附件长度或哈希校验失败');
    paths.add(file.path);
  }
  const references = fileReferences(snapshot.entries);
  if (references.size !== paths.size || [...references].some(reference => !paths.has(reference))) throw new Error('本机附件引用缺失或清单不一致');
  const ledger = snapshot.entries.find(entry => entry.key === 'guyuji_db_v1');
  if (ledger && ledger.value && ledger.value._ledgerVersion === 2) {
    const accounts = ledger.value.accounts;
    if (!accounts || typeof accounts !== 'object' || Array.isArray(accounts) || Object.entries(accounts).some(([owner, data]) => !owner || !data || data._owner !== owner)) throw new Error('本机账号归属结构不一致');
  }
  return { capturedAt: snapshot.capturedAt, entries: keys.size, files: paths.size, platform: snapshot.platform, verified: true, coverage: 'this simulator storage and all referenced pending local files; not a phone or cloud backup' };
}

function decrypt(filename, options) {
  options = options || {};
  try {
    const envelope = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (envelope.format !== 'agriculture-local-backup-v2') throw new Error('unsupported');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(options.keyPath || KEY_PATH), Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
    if (sha256(plaintext) !== envelope.sha256) throw new Error('hash');
    const snapshot = JSON.parse(plaintext.toString('utf8'));
    verify(snapshot);
    return snapshot;
  } catch (error) { throw new Error('本机加密备份无法完整解密核验；请恢复原密钥及原文件'); }
}

function writeReceipt(filename, receipt) {
  const temporary = filename + '.' + crypto.randomBytes(5).toString('hex') + '.tmp';
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  fs.writeFileSync(temporary, JSON.stringify(receipt, null, 2), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, filename);
}

function publish(snapshot, options) {
  options = options || {};
  verify(snapshot);
  const directory = options.directory || DIRECTORY;
  const secret = key(options.keyPath || KEY_PATH);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const plaintext = Buffer.from(JSON.stringify(snapshot));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const filename = path.join(directory, snapshot.capturedAt.replace(/[:.]/g, '-') + '-' + crypto.randomBytes(4).toString('hex') + '.enc.json');
  const envelope = { format: 'agriculture-local-backup-v2', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), sha256: sha256(plaintext), data: encrypted.toString('base64') };
  const temporary = filename + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(envelope), { mode: 0o600, flag: 'wx' });
  const summary = verify(decrypt(temporary, options));
  fs.renameSync(temporary, filename);
  const receipt = { ...summary, filename, encrypted: true, verifiedAt: new Date().toISOString(), productionWrites: 0, userCacheCleared: false };
  writeReceipt(path.join(path.dirname(directory), 'local-backup-status.json'), receipt);
  const cutoff = Date.now() - 30 * 86400000;
  for (const name of fs.readdirSync(directory)) {
    if (!/^\d{4}-\d{2}-\d{2}T[\d-]+Z-[a-f0-9]{8}\.enc\.json$/.test(name)) continue;
    const candidate = path.join(directory, name);
    if (candidate === filename || fs.statSync(candidate).mtimeMs >= cutoff) continue;
    const envelope = JSON.parse(fs.readFileSync(candidate, 'utf8'));
    if (envelope.format === 'agriculture-local-backup-v2') fs.unlinkSync(candidate);
  }
  return receipt;
}

function capture(options) {
  options = options || {};
  const evaluate = options.evaluate || executor();
  const appid = options.appid || JSON.parse(fs.readFileSync(path.join(ROOT, 'project.config.json'), 'utf8')).appid;
  const runtime = evaluate('function(){const account=wx.getAccountInfoSync();const system=wx.getDeviceInfo?wx.getDeviceInfo():wx.getSystemInfoSync();return {appid:account.miniProgram.appId,platform:system.platform};}');
  if (!runtime || runtime.appid !== appid || runtime.platform !== 'devtools') throw new Error('当前运行时不是本项目模拟器；不读取其他项目或设备');
  const names = storageKeys(evaluate);
  const entries = names.map(name => {
    const entry = readEntry(evaluate, name);
    return { ...entry, sha256: sha256(JSON.stringify(entry)) };
  });
  const files = [...fileReferences(entries)].map(filename => {
    const expression = 'wx.getFileSystemManager().readFileSync(' + JSON.stringify(filename) + ',"base64")';
    const data = readString(evaluate, expression);
    const content = Buffer.from(data, 'base64');
    return { path: filename, bytes: content.length, sha256: sha256(content), data };
  });
  if (JSON.stringify(names) !== JSON.stringify(storageKeys(evaluate))) throw new Error('备份期间本机Storage清单变化；未发布');
  for (const entry of entries) if (sha256(JSON.stringify(readEntry(evaluate, entry.key))) !== entry.sha256) throw new Error('备份期间本机Storage内容变化；未发布');
  for (const file of files) {
    const current = readString(evaluate, 'wx.getFileSystemManager().readFileSync(' + JSON.stringify(file.path) + ',"base64")');
    if (current !== file.data) throw new Error('备份期间本机附件变化；未发布');
  }
  if (JSON.stringify(names) !== JSON.stringify(storageKeys(evaluate))) throw new Error('发布前本机Storage清单变化；未发布');
  const snapshot = { format: 'agriculture-local-snapshot-v2', capturedAt: new Date().toISOString(), appid, platform: runtime.platform, entryCount: names.length, inventorySha256: sha256(JSON.stringify(names)), entries, files };
  verify(snapshot);
  return (options.publish || publish)(snapshot, options);
}

function restoreDrill(filename, options) {
  options = options || {};
  const snapshot = decrypt(filename, options);
  const summary = verify(snapshot);
  const directory = fs.mkdtempSync(path.join(options.temporaryRoot || os.tmpdir(), 'agriculture-local-restore-'));
  const receipt = { ...summary, verified: false, cleanup: false, startedAt: new Date().toISOString(), liveUserStorageWrites: 0, productionWrites: 0, restore: 'private local file reconstruction and isolated mini-program module runtime; not phone import' };
  try {
    const storageFile = path.join(directory, 'storage.json');
    fs.writeFileSync(storageFile, JSON.stringify(snapshot.entries.map(entry => ({ key: entry.key, value: entry.value }))), { mode: 0o600, flag: 'wx' });
    const recovered = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
    if (sha256(JSON.stringify(recovered)) !== sha256(JSON.stringify(snapshot.entries.map(entry => ({ key: entry.key, value: entry.value }))))) throw new Error('本机Storage物理恢复不一致');
    snapshot.files.forEach((file, index) => {
      const target = path.join(directory, 'file-' + index + '.bin');
      fs.writeFileSync(target, Buffer.from(file.data, 'base64'), { mode: 0o600, flag: 'wx' });
      const content = fs.readFileSync(target);
      if (content.length !== file.bytes || sha256(content) !== file.sha256) throw new Error('本机附件物理恢复不一致');
    });
    const storage = new Map(recovered.map(entry => [entry.key, entry.value]));
    const modules = new Map();
    const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    const wx = { getStorageSync: name => clone(storage.get(name)), setStorageSync: (name, value) => storage.set(name, clone(value)), removeStorageSync: name => storage.delete(name) };
    const root = path.join(ROOT, 'miniprogram');
    function load(filename) {
      if (!filename.startsWith(root + path.sep)) throw new Error('隔离恢复模块路径越界');
      if (modules.has(filename)) return modules.get(filename).exports;
      const module = { exports: {} };
      modules.set(filename, module);
      const context = vm.createContext({ wx, Date, Promise, setTimeout: () => 0, clearTimeout() {}, getApp: () => null, module, exports: module.exports, require: name => { if (!name.startsWith('.')) throw new Error('隔离恢复不调用外部服务'); return load(path.resolve(path.dirname(filename), name.endsWith('.js') ? name : name + '.js')); } });
      const fixture = filename.endsWith('/auth.js') ? '\nmodule.exports.verifyRestore = accept; module.exports.resetRestore = invalidate;' : '';
      vm.runInContext(fs.readFileSync(filename, 'utf8') + fixture, context, { filename, timeout: 3000 });
      return module.exports;
    }
    const store = load(path.join(root, 'utils/store.js'));
    const chatlog = load(path.join(root, 'utils/chatlog.js'));
    const ledger = storage.get('guyuji_db_v1');
    const originalLedger = JSON.stringify(ledger);
    const originalLegacy = JSON.stringify(storage.get('guyuji_chat_threads'));
    const owners = ledger && ledger._ledgerVersion === 2 ? Object.keys(ledger.accounts) : ledger && ledger._owner ? [ledger._owner] : [];
    const originalOwner = storage.get('guyuji_openid') || '';
    const checkOwners = [...new Set(owners.concat(originalOwner, 'verify_unrelated_owner'))].filter(Boolean);
    const auth = load(path.join(root, 'utils/auth.js'));
    function assume(owner) {
      auth.resetRestore('checking');
      auth.verifyRestore({ ok: true, openid: owner, accountStatus: 'active', sessionToken: 'a'.repeat(64), expiresAt: Date.now() + 86400000, serverTime: Date.now() }, auth.state().generation);
    }
    const count = { accounts: owners.length, legacySources: 0, preservedLegacyThreads: 0 };
    for (const owner of checkOwners) {
      storage.set('guyuji_openid', owner);
      assume(owner);
      const data = store.db();
      if (data._owner !== owner) throw new Error('隔离恢复账本归属不一致');
      const expected = ledger && ledger._ledgerVersion === 2 ? owner ? ledger.accounts[owner] : ledger.guest : ledger && ledger._owner === owner && owner ? ledger : null;
      if (!expected && ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].some(name => data[name].length)) throw new Error('隔离恢复其他账号看到了原账本');
      if (expected && JSON.stringify(data._outbox) !== JSON.stringify(expected._outbox || [])) throw new Error('隔离恢复待传队列不一致');
      if (expected) {
        for (const field of ['dead', 'conflicts', 'pullAt', 'reconcileAt', 'pullErrors']) {
          if (expected._sync && expected._sync[field] !== undefined && JSON.stringify(data._sync[field]) !== JSON.stringify(expected._sync[field])) throw new Error('隔离恢复冲突或同步水位不一致');
        }
        for (const name of ['plots', 'seasons', 'tasks', 'memory']) if (JSON.stringify(data[name]) !== JSON.stringify(expected[name] || [])) throw new Error('隔离恢复业务记录不一致');
      }
      count.legacySources = Math.max(count.legacySources, store.localSources().length);
    }
    storage.set('guyuji_openid', originalOwner);
    if (originalOwner) { assume(originalOwner); chatlog.status(); }
    else {
      auth.resetRestore('logged_out');
      const view = store.db();
      if (['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].some(name => view[name].length) || store.outbox().length) throw new Error('logout_data_exposed');
      try { store.plots.save({ id: 'verify_forbidden_guest_write' }); throw new Error('logout_gate_missing'); }
      catch (error) { if (error.code !== 'noauth') throw error; }
    }
    const legacy = storage.get('guyuji_chat_threads') || {};
    count.preservedLegacyThreads = Object.keys(legacy).length;
    if (JSON.stringify(storage.get('guyuji_db_v1')) !== originalLedger || JSON.stringify(storage.get('guyuji_chat_threads')) !== originalLegacy) throw new Error('隔离恢复擅自改写了原账本或旧问答');
    receipt.runtime = count;
    receipt.verified = true;
  } catch (error) {
    receipt.error = '本机隔离恢复未通过；原备份和用户缓存未改变';
    throw new Error(receipt.error);
  } finally {
    try { fs.rmSync(directory, { recursive: true, force: true }); } catch (error) { receipt.cleanup = false; }
    receipt.cleanup = !fs.existsSync(directory);
    receipt.completedAt = new Date().toISOString();
    const receiptDirectory = options.receiptDirectory || HOME;
    writeReceipt(path.join(receiptDirectory, 'local-restore-receipts', Date.now() + '-' + crypto.randomBytes(5).toString('hex') + '.json'), receipt);
    writeReceipt(path.join(receiptDirectory, 'local-restore-status.json'), receipt);
    if (!receipt.cleanup) throw new Error('本机隔离恢复临时目录未清理');
  }
  return receipt;
}

if (require.main === module) {
  try {
    const action = process.argv[2];
    if (action === 'capture') console.log(JSON.stringify(capture()));
    else if (action === 'verify') console.log(JSON.stringify(verify(decrypt(process.argv[3]))));
    else if (action === 'restore-drill') console.log(JSON.stringify(restoreDrill(process.argv[3])));
    else throw new Error('支持 capture / verify <文件> / restore-drill <文件>');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { capture, verify, decrypt, publish, restoreDrill, readString, executor, skillVersion };

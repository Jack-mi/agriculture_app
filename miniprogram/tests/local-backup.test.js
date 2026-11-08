const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { capture, verify, publish, decrypt, restoreDrill, readString, skillVersion } = require('../../scripts/local-data-backup');
const { sha256 } = require('../../scripts/data-backup');

test('backup runtime follows the project WeChat skill version instead of a stale hardcoded version', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-skill-version-'));
  try {
    const directory = path.join(root, '.codex/skills/wechatide-skill');fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'SKILL.md'), '---\nversion: 0.3.11\n---\n');
    assert.equal(skillVersion(root), '0.3.11');
    fs.writeFileSync(path.join(directory, 'SKILL.md'), '---\nversion: 0.3.12\n---\n');
    assert.equal(skillVersion(root), '0.3.12');
    fs.writeFileSync(path.join(directory, 'SKILL.md'), 'missing version');
    assert.throws(() => skillVersion(root), /版本缺失/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function fixture() {
  const localPath = 'wxfile://receipt';
  const ledger = { _ledgerVersion: 2, accounts: {
    ownerA: { _owner: 'ownerA', plots: [{ id: 'pA', name: 'A' }], costs: [{ id: 'cA', amount: 15, attachments: [{ name: 'receipt', localPath }] }], _outbox: [{ col: 'costs', op: 'upsert', id: 'cA', version: 'v1', data: { id: 'cA', amount: 15 }, base: null }], _sync: { pullAt: { costs: 123 }, conflicts: [] } },
    ownerB: { _owner: 'ownerB', plots: [{ id: 'pB', name: 'B' }], _outbox: [], _sync: { pullAt: { plots: 456 }, conflicts: [] } }
  }, legacy: { plots: [{ id: 'legacy' }] }, guest: null };
  const storage = { guyuji_openid: 'ownerA', guyuji_db_v1: ledger, guyuji_chat_threads: { g: { msgs: [{ id: 'm1', role: 'me', text: '尚未认领的旧对话' }] } }, large: '秘密原文'.repeat(15000) };
  const files = new Map([[localPath, Buffer.from('真实本机附件')]]);
  let reads = 0;
  const control = { wrongApp: false, changed: false, inventoryChanged: false, missingFile: false, calls: 0 };
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { appId: control.wrongApp ? 'otherApp' : 'fixtureApp' } }),
    getDeviceInfo: () => ({ platform: 'devtools' }),
    getStorageInfoSync: () => ({ keys: Object.keys(storage).concat(control.inventoryChanged && reads > 2 ? ['lateKey'] : []) }),
    getStorageSync(name) { reads++; return name === 'large' && control.changed && reads > 10 ? storage[name] + '变' : storage[name]; },
    getFileSystemManager: () => ({ readFileSync(filename, encoding) { if (control.missingFile || !files.has(filename)) throw new Error('file unavailable'); assert.equal(encoding, 'base64'); return files.get(filename).toString('base64'); } })
  };
  const evaluate = source => {
    control.calls++;
    return JSON.parse(JSON.stringify(vm.runInNewContext('(' + source + ')()', { wx })));
  };
  return { storage, files, control, evaluate, appid: 'fixtureApp', publish: value => value };
}

function temporary() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-local-backup-test-'));
  const keyPath = path.join(root, 'backup.key');
  fs.writeFileSync(keyPath, crypto.randomBytes(32), { mode: 0o600 });
  return { root, keyPath, directory: path.join(root, 'backups'), receiptDirectory: root, temporaryRoot: root };
}

test('large local values use complete chunks, inventory and pending attachment bytes', () => {
  const value = fixture();
  const snapshot = capture(value);
  assert.equal(verify(snapshot).entries, 4);
  assert.equal(snapshot.entries.find(entry => entry.key === 'large').value, value.storage.large);
  assert.equal(snapshot.files.length, 1);
  assert.equal(Buffer.from(snapshot.files[0].data, 'base64').toString(), '真实本机附件');
  assert.ok(value.control.calls > 12);
});

test('missing chunks and lengths changing mid-read never certify a local backup', () => {
  assert.throws(() => readString(() => ({ length: 10, chunk: '' }), '"anything"'), /分块缺失/);
  let calls = 0;
  assert.throws(() => readString(() => ({ length: calls++ ? 5 : 4, chunk: 'a' }), '"anything"'), /期间变化/);
  assert.throws(() => readString(() => ({ length: 1, chunk: 'ab' }), '"anything"'), /长度错误/);
});

test('changed inventory, changed content, wrong app and missing pending files refuse publication', () => {
  for (const flag of ['changed', 'inventoryChanged', 'wrongApp', 'missingFile']) {
    const value = fixture();
    value.control[flag] = true;
    let published = false;
    assert.throws(() => capture({ ...value, publish() { published = true; } }));
    assert.equal(published, false);
  }
});

test('local verification catches storage hashes, owner mismatch and missing attachment entities', () => {
  const snapshot = capture(fixture());
  const missing = structuredClone(snapshot);
  missing.files = [];
  assert.throws(() => verify(missing), /引用缺失/);
  const duplicate = structuredClone(snapshot);
  duplicate.entries.push(duplicate.entries[0]);
  assert.throws(() => verify(duplicate), /Storage校验/);
  const corrupted = structuredClone(snapshot);
  corrupted.files[0].bytes++;
  assert.throws(() => verify(corrupted), /长度或哈希/);
  const wrongOwner = structuredClone(snapshot);
  const ledger = wrongOwner.entries.find(entry => entry.key === 'guyuji_db_v1');
  ledger.value.accounts.ownerA._owner = 'ownerB';
  ledger.sha256 = sha256(JSON.stringify({ key: ledger.key, value: ledger.value }));
  assert.throws(() => verify(wrongOwner), /归属/);
});

test('snapshot publication is encrypted, authenticated and private with no raw text in receipts', () => {
  const options = temporary();
  try {
    const snapshot = capture(fixture());
    const result = publish(snapshot, options);
    assert.deepEqual(decrypt(result.filename, options), snapshot);
    assert.equal(fs.statSync(result.filename).mode & 0o077, 0);
    assert.doesNotMatch(fs.readFileSync(result.filename, 'utf8'), /秘密原文|尚未认领|ownerA/);
    assert.doesNotMatch(fs.readFileSync(path.join(options.root, 'local-backup-status.json'), 'utf8'), /秘密原文|尚未认领|ownerA/);
    const envelope = JSON.parse(fs.readFileSync(result.filename, 'utf8'));
    envelope.data = 'AA' + envelope.data.slice(2);
    fs.writeFileSync(result.filename, JSON.stringify(envelope));
    assert.throws(() => decrypt(result.filename, options), /无法完整解密/);
  } finally { fs.rmSync(options.root, { recursive: true, force: true }); }
});

test('a missing original key never generates a replacement local-backup key', () => {
  const options = temporary();
  try {
    fs.unlinkSync(options.keyPath);
    assert.throws(() => publish(capture(fixture()), options), /密钥缺失/);
    assert.equal(fs.existsSync(options.keyPath), false);
    assert.equal(fs.existsSync(options.directory), false);
  } finally { fs.rmSync(options.root, { recursive: true, force: true }); }
});

test('physical local restore runs isolated modules and preserves owners, outboxes and legacy without live writes', () => {
  const value = fixture();
  const before = JSON.stringify(value.storage);
  const options = temporary();
  try {
    const snapshot = capture(value);
    const result = publish(snapshot, options);
    const receipt = restoreDrill(result.filename, options);
    assert.equal(receipt.verified, true);
    assert.equal(receipt.cleanup, true);
    assert.equal(receipt.runtime.accounts, 2);
    assert.equal(receipt.runtime.legacySources, 1);
    assert.equal(receipt.runtime.preservedLegacyThreads, 1);
    assert.equal(receipt.liveUserStorageWrites, 0);
    assert.equal(receipt.files, 1);
    assert.equal(JSON.stringify(value.storage), before);
    assert.equal(fs.readdirSync(options.root).some(name => name.startsWith('agriculture-local-restore-')), false);
    assert.equal(fs.statSync(path.join(options.root, 'local-restore-status.json')).mode & 0o077, 0);
  } finally { fs.rmSync(options.root, { recursive: true, force: true }); }
});

test('failed isolated module recovery retains failure receipt and cleans only its own temporary directory', () => {
  const value = fixture();
  value.storage.guyuji_db_v1.accounts.ownerA._outbox[0].data = undefined;
  value.storage.guyuji_db_v1.accounts.ownerA._outbox[0].col = 'invalid';
  const options = temporary();
  try {
    const result = publish(capture(value), options);
    assert.throws(() => restoreDrill(result.filename, options), /隔离恢复未通过/);
    const receipt = JSON.parse(fs.readFileSync(path.join(options.root, 'local-restore-status.json'), 'utf8'));
    assert.equal(receipt.verified, false);
    assert.equal(receipt.cleanup, true);
    assert.equal(receipt.productionWrites, 0);
    assert.equal(fs.readdirSync(path.join(options.root, 'local-restore-receipts')).length, 1);
    assert.equal(fs.existsSync(result.filename), true);
  } finally { fs.rmSync(options.root, { recursive: true, force: true }); }
});

test('successful publication prunes only its own expired encrypted local snapshots', () => {
  const options = temporary();
  try {
    const snapshot = capture(fixture());
    const old = publish(snapshot, options);
    const expired = new Date(Date.now() - 31 * 86400000);
    fs.utimesSync(old.filename, expired, expired);
    const unrelated = path.join(options.directory, 'manual-copy.enc.json');
    fs.writeFileSync(unrelated, 'preserve this unrelated file');
    fs.utimesSync(unrelated, expired, expired);
    const next = publish(snapshot, options);
    assert.equal(fs.existsSync(old.filename), false);
    assert.equal(fs.existsSync(next.filename), true);
    assert.equal(fs.existsSync(unrelated), true);
  } finally { fs.rmSync(options.root, { recursive: true, force: true }); }
});

test('old guest data is preserved in backup but hidden from browsing and other account ledgers', () => {
  const value = fixture();
  value.storage.guyuji_openid = '';
  value.storage.guyuji_db_v1.guest = { _owner: '', plots: [{ id: 'guest-plot' }], _outbox: [], _sync: {} };
  const options = temporary();
  try {
    const result = publish(capture(value), options);
    assert.equal(restoreDrill(result.filename, options).verified, true);
  } finally { fs.rmSync(options.root, { recursive: true, force: true }); }
});

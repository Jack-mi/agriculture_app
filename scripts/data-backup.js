const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createAdmin, readPages } = require('./cloud-admin.js');

const HOME = path.join(os.homedir(), '.local/share/agriculture');
const KEY_PATH = path.join(os.homedir(), '.config/agriculture/backup.key');
const BACKUP_DIR = path.join(HOME, 'backups');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function key(filename, create) {
  filename = filename || KEY_PATH;
  if (!fs.existsSync(filename)) {
    if (!create) throw new Error('备份密钥缺失，请恢复原密钥；不会生成替代密钥');
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filename, crypto.randomBytes(32), { mode: 0o600, flag: 'wx' });
  }
  fs.chmodSync(filename, 0o600);
  const value = fs.readFileSync(filename);
  if (value.length !== 32) throw new Error('备份密钥损坏');
  return value;
}

function decrypt(filename) {
  const envelope = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (envelope.format !== 'agriculture-backup-v1') throw new Error('备份格式不兼容');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
  if (sha256(plaintext) !== envelope.sha256) throw new Error('备份校验失败');
  return JSON.parse(plaintext.toString('utf8'));
}

function verify(snapshot) {
  let count = 0;
  for (const collection of snapshot.collections) {
    if (collection.count !== collection.rows.length || collection.sha256 !== sha256(JSON.stringify(collection.rows))) throw new Error('集合校验失败: ' + collection.name);
    const ids = new Set(collection.rows.map(row => row._id));
    if (ids.size !== collection.count) throw new Error('集合ID重复: ' + collection.name);
    count += collection.count;
  }
  for (const file of snapshot.files) {
    if (file.sha256 !== sha256(Buffer.from(file.data, 'base64'))) throw new Error('文件校验失败');
  }
  if (snapshot.environment) {
    const fileIds = new Set();
    for (const file of snapshot.files) {
      const storage = (snapshot.environment.Storages || []).find(value => value.Bucket === file.bucket && value.Region === file.region);
      const fileId = 'cloud://' + snapshot.env + '.' + file.bucket + '/' + file.key;
      if (!storage || !file.key || fileIds.has(fileId) || file.bytes !== Buffer.from(file.data, 'base64').length) throw new Error('文件清单归属、重复或长度校验失败');
      fileIds.add(fileId);
    }
    function checkReferences(value) {
      if (typeof value === 'string' && value.startsWith('cloud://') && !fileIds.has(value)) throw new Error('云文件引用缺失，拒绝不完整备份');
      if (Array.isArray(value)) value.forEach(checkReferences);
      else if (value && typeof value === 'object') Object.values(value).forEach(checkReferences);
    }
    snapshot.collections.forEach(collection => checkReferences(collection.rows));
  }
  return { env: snapshot.env, capturedAt: snapshot.capturedAt, collections: snapshot.collections.length, documents: count, files: snapshot.files.length, counts: Object.fromEntries(snapshot.collections.map(collection => [collection.name, collection.count])), coverage: snapshot.coverage || { database: 'all collections', storage: 'entire bucket', metadata: 'live schema and ACL' } };
}

function xmlValue(xml, name) {
  const match = xml.match(new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>'));
  return match ? match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&') : '';
}

function indexDefinitions(schema) {
  if (!schema || !Array.isArray(schema.Indexes)) throw new Error('集合索引清单未完整返回');
  const names = new Set();
  return schema.Indexes.map(index => {
    if (!index || typeof index.Name !== 'string' || !index.Name || names.has(index.Name) || !Array.isArray(index.Keys) || !index.Keys.length || index.Keys.some(field => !field || typeof field.Name !== 'string' || !field.Name || typeof field.Direction !== 'string' || !field.Direction)) throw new Error('集合索引定义缺失或重复');
    names.add(index.Name);
    return { name: index.Name, keys: index.Keys, unique: !!index.Unique, sparse: !!index.Sparse, partialFilterExpression: index.PartialFilterExpression || '' };
  }).sort((first, second) => first.name.localeCompare(second.name));
}

function tableInventory(admin) {
  return readPages((offset, limit) => {
    const result = admin.cloud('tcb', 'DescribeTables', { EnvId: admin.env, MgoLimit: limit, MgoOffset: offset });
    return { rows: result.Tables, total: result.Pager && result.Pager.Total };
  }, table => table.TableName).filter(table => !table.TableName.startsWith('verify_restore_'));
}

function storageInventory(admin, storage) {
  const files = [];
  const seen = new Set();
  let marker = '';
  while (true) {
    const xml = admin.cos(storage.Bucket, storage.Region, '', { marker, 'max-keys': '1000' }).toString('utf8');
    const truncated = xmlValue(xml, 'IsTruncated');
    if (!/<ListBucketResult(?:\s|>)/.test(xml) || !['true', 'false'].includes(truncated)) throw new Error('云存储清单未完整返回');
    const contents = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)];
    for (const content of contents) {
      const filename = xmlValue(content[1], 'Key');
      const size = xmlValue(content[1], 'Size');
      if (!filename || seen.has(filename) || !/^\d+$/.test(size) || !Number.isSafeInteger(Number(size))) throw new Error('云存储清单文件缺失、重复或长度无效');
      seen.add(filename);
      files.push({ key: filename, bytes: Number(size), etag: xmlValue(content[1], 'ETag'), modifiedAt: xmlValue(content[1], 'LastModified') });
    }
    if (truncated === 'false') return files.sort((first, second) => first.key.localeCompare(second.key));
    const next = xmlValue(xml, 'NextMarker') || (contents.length && xmlValue(contents[contents.length - 1][1], 'Key'));
    if (!next || next <= marker) throw new Error('云存储分页未完整返回');
    marker = next;
  }
}

function capture(options) {
  options = options || {};
  const admin = options.admin || createAdmin();
  const environment = admin.cloud('tcb', 'DescribeEnvs', { EnvId: admin.env }).EnvList[0];
  if (!environment || environment.EnvId !== admin.env || !Array.isArray(environment.Storages)) throw new Error('云环境或存储清单未核验');
  const tables = tableInventory(admin);
  const snapshot = { format: 1, env: admin.env, capturedAt: new Date().toISOString(), environment, collections: [], files: [] };
  for (const table of tables) {
    const name = table.TableName;
    const rows = admin.all(name);
    const schema = admin.cloud('tcb', 'DescribeTable', { EnvId: admin.env, TableName: name });
    const acl = admin.cloud('tcb', 'DescribeDatabaseACL', { EnvId: admin.env, CollectionName: name });
    const second = admin.all(name);
    if (sha256(JSON.stringify(rows)) !== sha256(JSON.stringify(second))) throw new Error('备份期间数据变化，未发布不完整备份，请重试: ' + name);
    snapshot.collections.push({ name, count: rows.length, sha256: sha256(JSON.stringify(rows)), schema, acl, rows });
  }
  for (const storage of environment.Storages) {
    const files = storageInventory(admin, storage);
    for (const file of files) {
      const data = admin.cos(storage.Bucket, storage.Region, file.key);
      if (data.length !== file.bytes) throw new Error('云存储文件未下载完整');
      snapshot.files.push({ bucket: storage.Bucket, region: storage.Region, key: file.key, bytes: data.length, sha256: sha256(data), data: data.toString('base64') });
    }
    if (JSON.stringify(files) !== JSON.stringify(storageInventory(admin, storage))) throw new Error('备份期间云存储内容变化，未发布');
  }
  if (JSON.stringify(tables.map(table => table.TableName).sort()) !== JSON.stringify(tableInventory(admin).map(table => table.TableName).sort())) throw new Error('备份期间集合清单变化，未发布');
  for (const collection of snapshot.collections) {
    if (sha256(JSON.stringify(admin.all(collection.name))) !== collection.sha256) throw new Error('备份期间集合内容变化，未发布: ' + collection.name);
    const schema = admin.cloud('tcb', 'DescribeTable', { EnvId: admin.env, TableName: collection.name });
    const acl = admin.cloud('tcb', 'DescribeDatabaseACL', { EnvId: admin.env, CollectionName: collection.name });
    if (JSON.stringify(indexDefinitions(schema)) !== JSON.stringify(indexDefinitions(collection.schema)) || acl.AclTag !== collection.acl.AclTag) throw new Error('备份期间集合索引或权限变化，未发布: ' + collection.name);
  }
  const current = admin.cloud('tcb', 'DescribeEnvs', { EnvId: admin.env }).EnvList[0];
  if (!current || JSON.stringify(current.Storages) !== JSON.stringify(environment.Storages)) throw new Error('备份期间云环境存储清单变化，未发布');
  return (options.publish || publish)(snapshot);
}

function publish(snapshot) {
  verify(snapshot);
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const plaintext = Buffer.from(JSON.stringify(snapshot));
  const iv = crypto.randomBytes(12);
  const hasBackups = fs.readdirSync(BACKUP_DIR).some(name => name.endsWith('.enc.json'));
  const cipher = crypto.createCipheriv('aes-256-gcm', key(KEY_PATH, !hasBackups), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const filename = path.join(BACKUP_DIR, snapshot.capturedAt.replace(/[:.]/g, '-') + '.enc.json');
  const envelope = { format: 'agriculture-backup-v1', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), sha256: sha256(plaintext), data: encrypted.toString('base64') };
  fs.writeFileSync(filename + '.tmp', JSON.stringify(envelope), { mode: 0o600, flag: 'wx' });
  fs.renameSync(filename + '.tmp', filename);
  const result = verify(decrypt(filename));
  fs.writeFileSync(path.join(HOME, 'backup-status.json'), JSON.stringify({ ...result, filename, verifiedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  const cutoff = Date.now() - 30 * 86400000;
  fs.readdirSync(BACKUP_DIR).filter(name => name.endsWith('.enc.json')).forEach(name => {
    const candidate = path.join(BACKUP_DIR, name);
    if (candidate !== filename && fs.statSync(candidate).mtimeMs < cutoff) fs.unlinkSync(candidate);
  });
  return { ...result, filename, encrypted: true, verified: true };
}

function restoreCheck(filename) {
  const snapshot = decrypt(filename);
  const summary = verify(snapshot);
  const restored = new Map(snapshot.collections.map(collection => [collection.name, new Map(collection.rows.map(row => [row._id, structuredClone(row)]))]));
  const costs = [...(restored.get('costs') || new Map()).values()];
  const active = costs.filter(row => !row.deletedAt);
  const money = active.reduce((totals, row) => {
    const amount = Array.isArray(row.allocations) && row.allocations.length ? row.allocations.reduce((sum, allocation) => sum + Math.round((+allocation.amount || 0) * 100), 0) : Math.round((+row.amount || 0) * 100);
    totals[row.dir === 'in' ? 'incomeCents' : 'expenseCents'] += amount;
    return totals;
  }, { incomeCents: 0, expenseCents: 0 });
  const relations = [];
  const plots = restored.get('plots') || new Map();
  const seasons = restored.get('seasons') || new Map();
  for (const season of seasons.values()) if (!plots.has(season.plotId)) relations.push({ collection: 'seasons', id: season._id, missing: 'plot' });
  for (const row of active) {
    for (const allocation of row.allocations || []) if (!seasons.has(allocation.seasonId)) relations.push({ collection: 'costs', id: row._id, missing: 'season' });
  }
  for (const row of (restored.get('logs') || new Map()).values()) if (!row.deletedAt && row.seasonId && !seasons.has(row.seasonId)) relations.push({ collection: 'logs', id: row._id, missing: 'season' });
  if (relations.length) throw new Error('备份含不完整关联关系，共 ' + relations.length + ' 项');
  return { ...summary, ...money, relationshipCheck: true, restore: 'isolated in-memory reconstruction', productionWrites: 0, verified: true };
}

if (require.main === module) {
  try {
    const action = process.argv[2] || 'capture';
    if (action === 'capture') console.log(JSON.stringify(capture()));
    else if (action === 'verify') console.log(JSON.stringify(verify(decrypt(process.argv[3]))));
    else if (action === 'restore-check') console.log(JSON.stringify(restoreCheck(process.argv[3])));
    else throw new Error('支持 capture / verify <文件> / restore-check <文件>');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { capture, decrypt, verify, restoreCheck, sha256, BACKUP_DIR, KEY_PATH, key, publish, tableInventory, storageInventory, indexDefinitions };

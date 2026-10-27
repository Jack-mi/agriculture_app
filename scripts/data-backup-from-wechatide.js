const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createAdmin, request, ROOT, readPages } = require('./cloud-admin');
const { decrypt, sha256, publish, BACKUP_DIR, indexDefinitions } = require('./data-backup');

function captureData() {
  const admin = createAdmin();
  const token = process.env.WECHATIDE_TOKEN || fs.readFileSync(path.join(os.homedir(), '.wechatide-token'), 'utf8').trim();
  const previous = fs.readdirSync(BACKUP_DIR).filter(name => name.endsWith('.enc.json')).sort().reverse().map(name => decrypt(path.join(BACKUP_DIR, name))).find(snapshot => snapshot.env === admin.env && (!snapshot.coverage || snapshot.coverage.metadata === 'live schema and ACL'));
  if (!previous) throw new Error('缺少已经核验完整环境及权限的原始备份，不推测云存储位置');
  function cli(tool, flags) {
    let output;
    try { output = execFileSync('wechatide', ['-c', 'codex', tool, '--appid', admin.appid, '--env', admin.env, ...flags, '--token', token], { encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { throw new Error('已登录微信工具读取失败: ' + tool + ' (exit ' + error.status + ')'); }
    const response = JSON.parse(output.slice(output.indexOf('{')));
    if (!response.ok || !response.result || response.result.success !== true) throw new Error('微信工具未完整返回: ' + tool);
    return response.result;
  }
  function inventory() {
    return readPages((offset, limit) => {
      const result = admin.wx('/tcb/databasecollectionget', { env: admin.env, limit, offset });
      return { rows: result.collections, total: result.pager && result.pager.Total };
    }, table => table.name).filter(table => !table.name.startsWith('verify_restore_'));
  }
  const tables = inventory();
  const snapshot = { format: 1, env: admin.env, capturedAt: new Date().toISOString(), environment: previous.environment, collections: [], files: [], coverage: { database: 'all collections', storage: 'application-managed prefixes, previous prefixes and live references', metadata: 'live schema; ACL and environment from verified baseline', metadataVerifiedAt: previous.capturedAt, fullEnvironmentBackup: false } };
  const prefixes = new Set(['avatars/', 'attach/']);
  previous.files.forEach(file => prefixes.add(file.key.includes('/') ? file.key.slice(0, file.key.indexOf('/') + 1) : file.key));
  const references = new Set();
  function collectReferences(value) {
    if (typeof value === 'string' && value.startsWith('cloud://')) references.add(value);
    else if (Array.isArray(value)) value.forEach(collectReferences);
    else if (value && typeof value === 'object') Object.values(value).forEach(collectReferences);
  }
  for (const table of tables) {
    const rows = admin.all(table.name);
    const schema = cli('cloud_db_read_struct', ['--action', 'describeCollection', '--collection-name', table.name]);
    if (!Array.isArray(schema.indexes) || schema.indexes.length !== schema.indexNum) throw new Error('集合索引清单未完整返回: ' + table.name);
    indexDefinitions({ Indexes: schema.indexes });
    const baseline = previous.collections.find(collection => collection.name === table.name);
    const recordCollection = ['advisorThreads', 'advisorMessages', 'advisorRequests', 'advisorActions', 'userEvents'].includes(table.name);
    const acl = baseline ? baseline.acl : recordCollection ? { AclTag: 'ADMINONLY', evidence: 'verified during records-schema deployment on 2026-10-27' } : { AclTag: null, evidence: 'not verified' };
    snapshot.collections.push({ name: table.name, count: rows.length, sha256: sha256(JSON.stringify(rows)), schema: { Indexes: schema.indexes }, acl, aclVerifiedAt: baseline ? previous.capturedAt : recordCollection ? '2026-10-27' : null, rows });
    collectReferences(rows);
  }
  const storage = previous.environment.Storages || [];
  if (storage.length !== 1) throw new Error('当前微信工具备份仅支持明确的单存储桶');
  const bucket = storage[0].Bucket;
  const files = new Map();
  references.forEach(fileid => {
    const prefix = 'cloud://' + admin.env + '.' + bucket + '/';
    if (!fileid.startsWith(prefix)) throw new Error('记录引用了未授权云环境文件');
    const key = fileid.slice(prefix.length);
    files.set(key, { key });
    prefixes.add(key.includes('/') ? key.slice(0, key.indexOf('/') + 1) : key);
  });
  const listings = new Map();
  function listPrefix(prefix) {
    const result = cli('cloud_query_storage', ['--action', 'list', '--cloud-path', prefix]);
    const list = result.data && result.data.files;
    if (!Array.isArray(list) || list.length !== result.data.totalCount) throw new Error('云存储目录未返回完整: ' + prefix);
    const seen = new Set();
    return list.map(file => {
      if (typeof file.Key !== 'string' || !file.Key.startsWith(prefix) || seen.has(file.Key) || !Number.isSafeInteger(Number(file.Size)) || Number(file.Size) < 0) throw new Error('云存储清单无效、重复或目录不匹配');
      seen.add(file.Key);
      return { key: file.Key, bytes: Number(file.Size), etag: file.ETag || '', modifiedAt: file.LastModified || '' };
    }).sort((first, second) => first.key.localeCompare(second.key));
  }
  for (const prefix of prefixes) {
    const list = listPrefix(prefix);
    listings.set(prefix, list);
    list.forEach(file => files.set(file.key, { key: file.key, bytes: file.bytes }));
  }
  const keys = [...files.keys()].sort();
  for (let offset = 0; offset < keys.length; offset += 50) {
    const batch = keys.slice(offset, offset + 50);
    const downloaded = admin.wx('/tcb/batchdownloadfile', { env: admin.env, file_list: batch.map(key => ({ fileid: 'cloud://' + admin.env + '.' + bucket + '/' + key, max_age: 300 })) }).file_list;
    if (!Array.isArray(downloaded) || downloaded.length !== batch.length) throw new Error('附件下载清单缺失');
    for (const file of downloaded) {
      if (file.status !== 0 || !file.download_url) throw new Error('附件无法下载，拒绝发布部分备份');
      const prefix = 'cloud://' + admin.env + '.' + bucket + '/';
      if (!file.fileid.startsWith(prefix)) throw new Error('附件下载回执环境不一致');
      const key = file.fileid.slice(prefix.length);
      const data = request(file.download_url, undefined, undefined, true);
      if (!files.has(key) || files.get(key).bytes !== undefined && files.get(key).bytes !== data.length) throw new Error('附件长度不一致');
      snapshot.files.push({ bucket, region: storage[0].Region, key, bytes: data.length, sha256: sha256(data), data: data.toString('base64') });
    }
  }
  if (snapshot.files.length !== keys.length) throw new Error('附件内容未下载完整');
  for (const [prefix, before] of listings) if (JSON.stringify(before) !== JSON.stringify(listPrefix(prefix))) throw new Error('备份期间应用云文件目录变化，未发布');
  const finalTables = inventory();
  if (tables.map(table => table.name).sort().join() !== finalTables.map(table => table.name).sort().join()) throw new Error('备份时集合清单改变，请重试');
  for (const collection of snapshot.collections) {
    if (sha256(JSON.stringify(admin.all(collection.name))) !== collection.sha256) throw new Error('备份时集合内容改变，未发布: ' + collection.name);
    const schema = cli('cloud_db_read_struct', ['--action', 'describeCollection', '--collection-name', collection.name]);
    if (!Array.isArray(schema.indexes) || schema.indexes.length !== schema.indexNum || JSON.stringify(indexDefinitions({ Indexes: schema.indexes })) !== JSON.stringify(indexDefinitions(collection.schema))) throw new Error('备份期间集合索引变化，未发布: ' + collection.name);
  }
  return publish(snapshot);
}

if (require.main === module) {
  try { console.log(JSON.stringify(captureData())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { captureData };

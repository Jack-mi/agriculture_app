const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { createAdmin, readPages } = require('./cloud-admin.js');
const { decrypt, verify, sha256, indexDefinitions } = require('./data-backup.js');

function clean(row) {
  const value = structuredClone(row);
  delete value._id;
  return value;
}

function inventory(admin) {
  return readPages((offset, limit) => {
    const result = admin.cloud('tcb', 'DescribeTables', { EnvId: admin.env, MgoLimit: limit, MgoOffset: offset });
    return { rows: result.Tables, total: result.Pager && result.Pager.Total };
  }, table => table.TableName).map(table => table.TableName);
}

function drill(filename, options) {
  options = options || {};
  const snapshot = options.snapshot || decrypt(filename);
  verify(snapshot);
  const admin = options.admin || createAdmin();
  if (snapshot.env !== admin.env) throw new Error('备份不属于当前项目');
  snapshot.collections.forEach(collection => indexDefinitions(collection.schema));
  const prefix = 'verify_restore_' + Date.now().toString(36) + '_' + crypto.randomBytes(5).toString('hex') + '_';
  const restored = [];
  const fileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-restore-files-'));
  const receipt = { startedAt: new Date().toISOString(), env: admin.env, backup: path.basename(filename), prefix, productionCollectionsChanged: false, verified: false, cleanup: false, collections: [], files: 0, fileRestore: 'private local temporary files; no cloud storage upload' };
  try {
    for (const original of snapshot.collections) {
      const target = prefix + original.name;
      restored.push(target);
      admin.cloud('tcb', 'CreateTable', { EnvId: admin.env, TableName: target, PermissionInfo: { EnvId: admin.env, AclTag: 'ADMINONLY' } });
      const indexes = original.schema.Indexes.filter(index => index.Name !== '_id_');
      if (indexes.length) {
        admin.cloud('tcb', 'UpdateTable', { EnvId: admin.env, TableName: target, CreateIndexes: indexes.map(index => ({ IndexName: index.Name, MgoKeySchema: { MgoIndexKeys: index.Keys.map(field => ({ Name: field.Name, Direction: field.Direction })), MgoIsUnique: !!index.Unique, MgoIsSparse: !!index.Sparse, PartialFilterExpression: index.PartialFilterExpression || '' } })) });
        const schema = admin.cloud('tcb', 'DescribeTable', { EnvId: admin.env, TableName: target });
        if (JSON.stringify(indexDefinitions({ Indexes: indexes })) !== JSON.stringify(indexDefinitions({ Indexes: schema.Indexes.filter(index => index.Name !== '_id_') }))) throw new Error('隔离恢复索引不一致: ' + original.name);
      }
      const acl = admin.cloud('tcb', 'DescribeDatabaseACL', { EnvId: admin.env, CollectionName: target });
      if (acl.AclTag !== 'ADMINONLY') throw new Error('隔离演练集合权限不安全');
      for (const row of original.rows) {
        admin.wx('/tcb/databaseadd', { env: admin.env, query: 'db.collection(' + JSON.stringify(target) + ').add({data:' + JSON.stringify({ ...clean(row), _id: row._id }) + '})' });
      }
      const actual = admin.all(target);
      const expected = original.rows.slice().sort((first, second) => first._id.localeCompare(second._id));
      actual.sort((first, second) => first._id.localeCompare(second._id));
      function stable(value) {
        if (Array.isArray(value)) return value.map(stable);
        if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(name => [name, stable(value[name])]));
        return value;
      }
      if (sha256(JSON.stringify(stable(actual))) !== sha256(JSON.stringify(stable(expected)))) throw new Error('云端恢复不一致: ' + original.name);
      receipt.collections.push({ name: original.name, count: actual.length, verified: true, indexes: indexes.length, isolatedPermission: acl.AclTag, sourcePermission: original.acl.AclTag });
    }
    snapshot.files.forEach((file, index) => {
      const target = path.join(fileDirectory, String(index));
      fs.writeFileSync(target, Buffer.from(file.data, 'base64'), { mode: 0o600 });
      if (sha256(fs.readFileSync(target)) !== file.sha256) throw new Error('附件恢复校验失败');
      receipt.files++;
    });
    receipt.verified = true;
  } catch (error) {
    receipt.error = error.message;
    throw error;
  } finally {
    const failures = [];
    try {
      fs.rmSync(fileDirectory, { recursive: true, force: true });
      if (fs.existsSync(fileDirectory)) throw new Error('local_cleanup_failed');
    } catch (error) { failures.push('local_files'); }
    if (restored.length) {
      let existing;
      try { existing = new Set(inventory(admin)); }
      catch (error) { failures.push('collection_inventory'); }
      for (const name of restored) {
        if (!name.startsWith(prefix)) { failures.push('unsafe_cleanup_target'); continue; }
        if (existing && !existing.has(name)) continue;
        try { admin.cloud('tcb', 'DeleteTable', { EnvId: admin.env, TableName: name }); } catch (error) { failures.push(name); }
      }
      try {
        const remaining = new Set(inventory(admin));
        for (const name of restored) if (remaining.has(name) && !failures.includes(name)) failures.push(name);
      } catch (error) { failures.push('cleanup_readback'); }
    }
    receipt.cleanup = failures.length === 0;
    receipt.cleanupFailures = failures;
    receipt.completedAt = new Date().toISOString();
    const directory = options.receiptDirectory || path.join(os.homedir(), '.local/share/agriculture');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const history = path.join(directory, 'restore-drill-receipts');
    fs.mkdirSync(history, { recursive: true, mode: 0o700 });
    const serialized = JSON.stringify(receipt, null, 2);
    fs.writeFileSync(path.join(history, prefix + '.json'), serialized, { mode: 0o600, flag: 'wx' });
    const temporary = path.join(directory, 'restore-drill-status.json.tmp');
    fs.writeFileSync(temporary, serialized, { mode: 0o600 });
    fs.renameSync(temporary, path.join(directory, 'restore-drill-status.json'));
    if (failures.length) throw new Error('隔离演练集合未清理: ' + failures.join(','));
  }
  return receipt;
}

if (require.main === module) {
  try { console.log(JSON.stringify(drill(process.argv[2]))); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { drill };

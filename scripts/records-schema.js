const { createAdmin } = require('./cloud-admin.js');

const COLLECTIONS = ['advisorThreads', 'advisorMessages', 'advisorRequests', 'advisorActions', 'userEvents'];
const LOG_INDEXES = [
  { IndexName: 'error_time', MgoKeySchema: { MgoIndexKeys: [{ Name: 'name', Direction: '1' }, { Name: 'at', Direction: '-1' }, { Name: '_id', Direction: '1' }], MgoIsUnique: false, MgoIsSparse: false } },
  { IndexName: 'owner_error_expiry', MgoKeySchema: { MgoIndexKeys: [{ Name: '_openid', Direction: '1' }, { Name: 'name', Direction: '1' }, { Name: 'expiresAt', Direction: '1' }], MgoIsUnique: false, MgoIsSparse: false } }
];

function ensureLogIndexes(admin) {
  admin = admin || createAdmin();
  const acl = admin.cloud('tcb', 'DescribeDatabaseACL', { EnvId: admin.env, CollectionName: 'userEvents' });
  if (acl.AclTag !== 'ADMINONLY') throw new Error('日志集合必须已经为ADMINONLY；本操作不自动修改权限');
  const schema = admin.cloud('tcb', 'DescribeTable', { EnvId: admin.env, TableName: 'userEvents' });
  for (const expected of LOG_INDEXES) {
    const existing = (schema.Indexes || []).find(index => index.Name === expected.IndexName);
    if (existing && JSON.stringify(existing.Keys) !== JSON.stringify(expected.MgoKeySchema.MgoIndexKeys)) throw new Error('现有日志索引定义不符；不自动删除或替换');
  }
  const missing = LOG_INDEXES.filter(index => !(schema.Indexes || []).some(existing => existing.Name === index.IndexName));
  if (missing.length) admin.cloud('tcb', 'UpdateTable', { EnvId: admin.env, TableName: 'userEvents', CreateIndexes: missing });
  const verified = admin.cloud('tcb', 'DescribeTable', { EnvId: admin.env, TableName: 'userEvents' });
  if (!LOG_INDEXES.every(expected => (verified.Indexes || []).some(index => index.Name === expected.IndexName && JSON.stringify(index.Keys) === JSON.stringify(expected.MgoKeySchema.MgoIndexKeys)))) throw new Error('日志索引创建后回读未确认；不重复提交');
  return { collection: 'userEvents', acl: acl.AclTag, indexes: LOG_INDEXES.map(index => index.IndexName), created: missing.length, businessWrites: 0 };
}

function ensureRecords() {
  const admin = createAdmin();
  const tables = new Set((admin.cloud('tcb', 'DescribeTables', { EnvId: admin.env, MgoLimit: 1000 }).Tables || []).map(table => table.TableName));
  const results = [];
  for (const name of COLLECTIONS) {
    if (!tables.has(name)) admin.cloud('tcb', 'CreateTable', { EnvId: admin.env, TableName: name, PermissionInfo: { EnvId: admin.env, AclTag: 'ADMINONLY' } });
    admin.cloud('tcb', 'ModifyDatabaseACL', { EnvId: admin.env, CollectionName: name, AclTag: 'ADMINONLY' });
    const acl = admin.cloud('tcb', 'DescribeDatabaseACL', { EnvId: admin.env, CollectionName: name });
    if (acl.AclTag !== 'ADMINONLY') throw new Error('记录集合权限未确认: ' + name);
    const fields = name === 'advisorMessages' || name === 'advisorRequests' ? ['_openid', 'threadKey', 'orderKey'] : name === 'advisorActions' ? [] : ['_openid', 'orderKey'];
    if (fields.length) {
      const schema = admin.cloud('tcb', 'DescribeTable', { EnvId: admin.env, TableName: name });
      if (!(schema.Indexes || []).some(index => index.Name === 'owner_order')) admin.cloud('tcb', 'UpdateTable', { EnvId: admin.env, TableName: name, CreateIndexes: [{ IndexName: 'owner_order', MgoKeySchema: { MgoIndexKeys: fields.map(field => ({ Name: field, Direction: field === 'orderKey' ? '-1' : '1' })), MgoIsUnique: false, MgoIsSparse: false } }] });
      if (name === 'userEvents') {
        ensureLogIndexes(admin);
      }
    }
    results.push({ collection: name, acl: acl.AclTag, created: !tables.has(name), paginationIndex: fields.length > 0 });
  }
  return results;
}

if (require.main === module) {
  try { console.log(JSON.stringify(process.argv.includes('--logs-only') ? ensureLogIndexes() : ensureRecords())); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { ensureRecords, ensureLogIndexes, COLLECTIONS, LOG_INDEXES };

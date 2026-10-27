const { createAdmin } = require('./cloud-admin.js');

const COLLECTIONS = ['advisorThreads', 'advisorMessages', 'advisorRequests', 'advisorActions', 'userEvents'];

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
    }
    results.push({ collection: name, acl: acl.AclTag, created: !tables.has(name), paginationIndex: fields.length > 0 });
  }
  return results;
}

if (require.main === module) {
  try { console.log(JSON.stringify(ensureRecords())); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { ensureRecords, COLLECTIONS };

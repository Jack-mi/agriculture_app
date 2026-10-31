const { createAdmin } = require('./cloud-admin');

function cleanup(options) {
  options = options || {};
  const admin = options.admin || createAdmin();
  const cutoff = options.now || Date.now();
  const filter = '{name:"runtime_error",expiresAt:db.command.lte(' + cutoff + ')}';
  const target = 'db.collection("userEvents").where(' + filter + ')';
  const count = () => admin.wx('/tcb/databasecount', { env: admin.env, query: target + '.count()' }).count;
  const before = count();
  if (!Number.isSafeInteger(before) || before < 0) throw new Error('过期诊断日志条数无效');
  if (!options.apply) return { dryRun: true, expired: before, deleted: 0, businessWrites: 0 };
  let deleted = 0;
  while (true) {
    const page = admin.query(target + '.field({_id:true,name:true,expiresAt:true}).orderBy("_id","asc").limit(100).get()');
    if (!page.rows.length) break;
    for (const row of page.rows) {
      if (row.name !== 'runtime_error' || !Number.isSafeInteger(row.expiresAt) || row.expiresAt > cutoff || typeof row._id !== 'string' || !/^[a-f0-9]{64}$/.test(row._id)) throw new Error('拒绝删除非本格式诊断日志');
      const result = admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection("userEvents").where({_id:' + JSON.stringify(row._id) + ',name:"runtime_error",expiresAt:db.command.lte(' + cutoff + ')}).remove()' });
      if (result.deleted !== 1) throw new Error('诊断日志删除回执未确认');
      deleted++;
      if (deleted > before) throw new Error('过期诊断日志清理条数变化');
    }
  }
  const remaining = count();
  if (remaining !== 0 || deleted !== before) throw new Error('过期诊断日志清理未通过回读');
  return { dryRun: false, expired: before, deleted, remaining, verified: true, businessWrites: 0 };
}

if (require.main === module) {
  try { console.log(JSON.stringify(cleanup({ apply: process.argv.includes('--apply') }))); }
  catch (error) { console.error('过期诊断日志清理失败；请核对权限、记录格式或清理回执。'); process.exitCode = 1; }
}

module.exports = { cleanup };

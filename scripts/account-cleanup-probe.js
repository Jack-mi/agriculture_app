const { createAdmin } = require('./cloud-admin');

const OWNED = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags', 'advisorThreads', 'advisorMessages', 'advisorRequests', 'advisorActions', 'userEvents'];

function run() {
  const admin = createAdmin();
  const marker = 'probe_cleanup_' + Date.now().toString(36);
  const target = marker + '_target';
  const other = marker + '_other';
  function add(collection, data) {
    return admin.wx('/tcb/databaseadd', { env: admin.env, query: 'db.collection(' + JSON.stringify(collection) + ').add({data:' + JSON.stringify(data) + '})' });
  }
  function removeOwned(collection, owner) {
    return admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection(' + JSON.stringify(collection) + ').where(' + JSON.stringify({ _openid: owner }) + ').remove()' });
  }
  function count(collection, owner) {
    return admin.wx('/tcb/databasecount', { env: admin.env, query: 'db.collection(' + JSON.stringify(collection) + ').where(' + JSON.stringify({ _openid: owner }) + ').count()' }).count;
  }
  try {
    add('users', { _openid: target, status: 'closing', deletionScheduledAt: 1, nickName: 'probe', avatarUrl: '' });
    add('users', { _openid: other, status: 'active', nickName: 'other' });
    for (const collection of OWNED) {
      add(collection, { _openid: target, source: 'test' });
      add(collection, { _openid: other, source: 'test' });
    }
    add('config', { _id: 'advisor_ai_' + target, apiKey: 'probe-only' });
    add('config', { _id: 'rl_agent_' + target + '_2026-01-01', n: 1 });
    add('advisorProgress', { _id: target, reqId: 'probe' });
    const response = admin.cloud('scf', 'Invoke', { FunctionName: 'accountCleanup', Namespace: admin.env, InvocationType: 'RequestResponse', ClientContext: '{}' }, '2018-04-16');
    const result = JSON.parse(response.Result.RetMsg);
    if (!result.ok) throw new Error('清理函数未通过: ' + JSON.stringify(result));
    for (const collection of OWNED) {
      if (count(collection, target) !== 0 || count(collection, other) !== 1) throw new Error('集合隔离清理失败: ' + collection);
    }
    const users = admin.query('db.collection("users").where({status:"deleted"}).get()').rows.filter(row => row._openid === target);
    if (users.length !== 1 || users[0].nickName !== '') throw new Error('注销墓碑未确认');
    if (count('users', other) !== 1) throw new Error('其他账号受影响');
    const config = admin.query('db.collection("config").where({_id:' + JSON.stringify('advisor_ai_' + target) + '}).get()').rows;
    if (config.length) throw new Error('个人AI配置未删除');
    return { ok: true, checkedCollections: OWNED.length, targetDeleted: true, otherPreserved: true, marker };
  } finally {
    for (const collection of OWNED.concat('users')) {
      for (const owner of [target, other]) removeOwned(collection, owner);
    }
    for (const id of ['advisor_ai_' + target, 'rl_agent_' + target + '_2026-01-01']) {
      admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection("config").where({_id:' + JSON.stringify(id) + '}).remove()' });
    }
    admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection("advisorProgress").where({_id:' + JSON.stringify(target) + '}).remove()' });
  }
}

if (require.main === module) {
  try { console.log(JSON.stringify(run())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { run };

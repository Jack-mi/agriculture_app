const crypto = require('crypto');
const { createAdmin } = require('./cloud-admin');

function report() {
  const admin = createAdmin();
  function projected(collection, fields) {
    const rows = [];
    let total;
    while (true) {
      const offset = rows.length;
      const result = admin.query('db.collection(' + JSON.stringify(collection) + ').field(' + JSON.stringify(fields) + ').orderBy("_id","asc").skip(' + offset + ').limit(100).get()');
      if (!Number.isSafeInteger(result.total) || total !== undefined && total !== result.total) throw new Error('行为摘要分页总条数未核验或变化');
      total = result.total;
      rows.push(...result.rows);
      if (rows.length === total) return rows;
      if (rows.length > total || !result.rows.length) throw new Error('行为摘要分页未完整返回');
    }
  }
  const users = projected('users', { _openid: true, lastLoginAt: true });
  const events = projected('userEvents', { _openid: true, name: true, at: true, status: true, source: true }).filter(event => event.name && event.source !== 'test');
  const requests = projected('advisorRequests', { _openid: true, status: true, source: true, deadlineAt: true, deletedAt: true }).filter(request => !request.deletedAt && request.source !== 'test');
  const alias = openid => crypto.createHash('sha256').update(admin.env + ':' + openid).digest('hex').slice(0, 10);
  const day = timestamp => new Date(timestamp).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  return {
    at: new Date().toISOString(),
    accounts: users.length,
    users: users.map(user => {
      const own = events.filter(event => event._openid === user._openid);
      const ownRequests = requests.filter(request => request._openid === user._openid);
      const writing = own.filter(event => ['cost_saved', 'cost_updated'].includes(event.name));
      return {
        account: alias(user._openid),
        lastLoginAt: user.lastLoginAt || 0,
        activeDays: [...new Set(own.filter(event => event.name === 'app_open').map(event => day(event.at)))].sort(),
        bookkeepingDays: [...new Set(writing.map(event => day(event.at)))].sort(),
        actions: own.reduce((counts, event) => { counts[event.name] = (counts[event.name] || 0) + 1; return counts; }, {}),
        aiRequests: ownRequests.length,
        aiSucceeded: ownRequests.filter(request => request.status === 'succeeded').length,
        aiFailed: ownRequests.filter(request => ['failed', 'timeout', 'timed_out'].includes(request.status) || request.status === 'running' && request.deadlineAt < Date.now()).length,
        recent: own.slice().sort((first, second) => second.at - first.at).slice(0, 20).map(event => ({ name: event.name, at: event.at, status: event.status, source: event.source }))
      };
    }),
    rawConversationRead: false,
    testEventsExcluded: true
  };
}

if (require.main === module) {
  try { console.log(JSON.stringify(report())); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { report };

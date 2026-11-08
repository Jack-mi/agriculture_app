const crypto = require('crypto');
const { createAdmin, readPages } = require('./cloud-admin');

function percentile(values, ratio) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
}
function countBy(rows, field) {
  return rows.reduce((result, row) => { const key = row[field] || 'legacy_unknown'; result[key] = (result[key] || 0) + 1; return result; }, {});
}
function report(options) {
  options = options || {};
  const admin = options.admin || createAdmin();
  const read = (collection, fields) => readPages((offset, limit) => admin.query('db.collection(' + JSON.stringify(collection) + ').field(' + JSON.stringify(fields) + ').orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'), row => row._id, 100);
  const requests = read('advisorRequests', { _openid: true, reqId: true, status: true, source: true, startedAt: true, elapsedMs: true, deletedAt: true, route: true, intent: true, stageDurations: true, interactionKind: true, evidenceCount: true, recoveredFrom: true, evidenceGuarded: true }).filter(row => !row.deletedAt && row.source !== 'test');
  const actions = read('advisorActions', { _openid: true, reqId: true, actionType: true, status: true, claimedAt: true, finishedAt: true }).filter(row => requests.some(request => request._openid === row._openid && request.reqId === row.reqId));
  const alias = openid => crypto.createHash('sha256').update(admin.env + ':' + openid).digest('hex').slice(0, 10);
  const accounts = [...new Set(requests.map(row => row._openid))].map(openid => {
    const own = requests.filter(row => row._openid === openid);
    const ownActions = actions.filter(row => row._openid === openid);
    return { account: alias(openid), requests: own.length, succeeded: own.filter(row => row.status === 'succeeded').length, clarifications: own.filter(row => row.interactionKind === 'clarify').length, drafts: own.filter(row => row.interactionKind === 'draft').length, actions: ownActions.length, cloudApplied: ownActions.filter(row => row.status === 'cloudApplied').length };
  });
  const durations = requests.map(row => row.elapsedMs).filter(Number.isFinite);
  return {
    at: new Date().toISOString(),
    requests: requests.length,
    accounts,
    funnel: {
      succeeded: requests.filter(row => row.status === 'succeeded').length,
      clarifications: requests.filter(row => row.interactionKind === 'clarify').length,
      drafts: requests.filter(row => row.interactionKind === 'draft').length,
      actions: actions.length,
      cloudApplied: actions.filter(row => row.status === 'cloudApplied').length
    },
    routes: countBy(requests, 'route'),
    intents: countBy(requests, 'intent'),
    recovered: countBy(requests.filter(row => row.recoveredFrom), 'recoveredFrom'),
    evidenceGuarded: requests.filter(row => row.evidenceGuarded).length,
    latencyMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95), max: durations.length ? Math.max(...durations) : 0 },
    modelCalls: requests.reduce((sum, row) => sum + (row.stageDurations && row.stageDurations.modelCalls || 0), 0),
    toolCalls: requests.reduce((sum, row) => sum + (row.stageDurations && row.stageDurations.toolCalls || 0), 0),
    rawConversationRead: false,
    testRequestsExcluded: true
  };
}

if (require.main === module) {
  try { console.log(JSON.stringify(report(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { report, percentile };

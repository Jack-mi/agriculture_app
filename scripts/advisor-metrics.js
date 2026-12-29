const crypto = require('crypto');
const { createAdmin, readPages } = require('./cloud-admin');

function percentile(values, ratio) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
}
function roundRate(value) {
  return Math.round(value * 10000) / 10000;
}
function countBy(rows, field) {
  return rows.reduce((result, row) => { const key = row[field] || 'legacy_unknown'; result[key] = (result[key] || 0) + 1; return result; }, {});
}
function positiveInt(value) {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}
function readFeedbackEvents(admin) {
  try {
    const fields = { _openid: true, name: true, status: true, source: true, reqId: true, entityId: true, at: true, deletedAt: true };
    const rows = readPages(
      (offset, limit) => admin.query('db.collection("userEvents").where({name:"ai_answer_feedback"}).field(' + JSON.stringify(fields) + ').orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'),
      row => row._id,
      100
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}
function summarizeFeedback(events, validRequestKeys) {
  const byReq = new Map();
  for (const row of events) {
    if (!row || row.name !== 'ai_answer_feedback' || row.deletedAt || row.source === 'test') continue;
    if (row.status !== 'helpful' && row.status !== 'unhelpful') continue;
    const reqId = row.reqId || row.entityId || '';
    if (!reqId) continue;
    const key = (row._openid || '') + ':' + reqId;
    if (!validRequestKeys.has(key)) continue;
    const prev = byReq.get(key);
    const at = Number.isFinite(row.at) ? row.at : 0;
    const prevAt = prev && Number.isFinite(prev.at) ? prev.at : -1;
    if (!prev || at >= prevAt) byReq.set(key, { status: row.status, at });
  }
  let helpful = 0;
  let unhelpful = 0;
  for (const item of byReq.values()) {
    if (item.status === 'helpful') helpful += 1;
    else if (item.status === 'unhelpful') unhelpful += 1;
  }
  const total = helpful + unhelpful;
  return { helpful, unhelpful, helpfulRate: total ? roundRate(helpful / total) : null };
}
function summarizeTokenUsage(requests) {
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  for (const row of requests) {
    const sd = row.stageDurations && typeof row.stageDurations === 'object' ? row.stageDurations : null;
    if (!sd) continue;
    const pt = positiveInt(sd.promptTokens);
    const ct = positiveInt(sd.completionTokens);
    const tt = positiveInt(sd.totalTokens) || (pt + ct);
    promptTokens += pt;
    completionTokens += ct;
    totalTokens += tt;
  }
  return { promptTokens, completionTokens, totalTokens };
}
function summarizeByModel(requests) {
  const groups = new Map();
  for (const row of requests) {
    const model = row.model || 'legacy_unknown';
    if (!groups.has(model)) groups.set(model, []);
    groups.get(model).push(row);
  }
  const result = {};
  for (const [model, rows] of groups.entries()) {
    const succeeded = rows.filter(row => row.status === 'succeeded').length;
    const durations = rows.map(row => row.elapsedMs).filter(Number.isFinite);
    result[model] = {
      requests: rows.length,
      succeeded,
      successRate: rows.length ? roundRate(succeeded / rows.length) : 0,
      latencyMs: {
        p50: percentile(durations, 0.5),
        p95: percentile(durations, 0.95),
        max: durations.length ? Math.max(...durations) : 0
      }
    };
  }
  return result;
}
function readCohortSignals(admin) {
  const releaseUsers = new Set();
  const trialOrDevUsers = new Set();
  try {
    const events = readPages(
      (offset, limit) => admin.query('db.collection("userEvents").field({_openid:true,name:true,envVersion:true,source:true}).orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'),
      row => row._id,
      100
    );
    for (const row of events) {
      if (!row || !row._openid || row.source === 'test' || typeof row.name !== 'string') continue;
      if (row.envVersion === 'release') releaseUsers.add(row._openid);
      else if (row.envVersion === 'trial' || row.envVersion === 'develop') trialOrDevUsers.add(row._openid);
    }
  } catch {}
  try {
    const plots = readPages(
      (offset, limit) => admin.query('db.collection("plots").field({_openid:true,name:true,deletedAt:true}).orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'),
      row => row._id,
      100
    );
    for (const row of plots) {
      if (!row || !row._openid || row.deletedAt || row.reqId || row.actionType) continue;
      releaseUsers.add(row._openid);
    }
  } catch {}
  return { releaseUsers, trialOrDevUsers };
}
function summarizeCohort(rows, actions, feedbackEvents) {
  const validKeys = new Set(rows.map(row => (row._openid || '') + ':' + (row.reqId || '')));
  const scopedActions = actions.filter(row => validKeys.has((row._openid || '') + ':' + (row.reqId || '')));
  const durations = rows.map(row => row.elapsedMs).filter(Number.isFinite);
  const succeeded = rows.filter(row => row.status === 'succeeded').length;
  return {
    requests: rows.length,
    accounts: new Set(rows.map(row => row._openid)).size,
    succeeded,
    successRate: rows.length ? roundRate(succeeded / rows.length) : null,
    drafts: rows.filter(row => row.interactionKind === 'draft').length,
    cloudApplied: scopedActions.filter(row => row.status === 'cloudApplied').length,
    tokenUsage: summarizeTokenUsage(rows),
    byModel: summarizeByModel(rows),
    feedback: summarizeFeedback(feedbackEvents, validKeys),
    latencyMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95), max: durations.length ? Math.max(...durations) : 0 }
  };
}
function report(options) {
  options = options || {};
  const admin = options.admin || createAdmin();
  const read = (collection, fields) => readPages((offset, limit) => admin.query('db.collection(' + JSON.stringify(collection) + ').field(' + JSON.stringify(fields) + ').orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'), row => row._id, 100);
  const requests = read('advisorRequests', { _openid: true, reqId: true, status: true, source: true, model: true, startedAt: true, elapsedMs: true, deletedAt: true, route: true, intent: true, stageDurations: true, interactionKind: true, evidenceCount: true, recoveredFrom: true, evidenceGuarded: true }).filter(row => !row.deletedAt && row.source !== 'test');
  const validRequestKeys = new Set(requests.map(row => (row._openid || '') + ':' + (row.reqId || '')));
  const actions = read('advisorActions', { _openid: true, reqId: true, actionType: true, status: true, claimedAt: true, finishedAt: true }).filter(row => validRequestKeys.has((row._openid || '') + ':' + (row.reqId || '')));
  const feedbackEvents = readFeedbackEvents(admin);
  const cohortSignals = readCohortSignals(admin);
  const releaseRows = requests.filter(row => cohortSignals.releaseUsers.has(row._openid));
  const trialOrDevRows = requests.filter(row => !cohortSignals.releaseUsers.has(row._openid));
  const alias = openid => crypto.createHash('sha256').update(admin.env + ':' + openid).digest('hex').slice(0, 10);
  const accounts = [...new Set(requests.map(row => row._openid))].map(openid => {
    const own = requests.filter(row => row._openid === openid);
    const ownActions = actions.filter(row => row._openid === openid);
    return { account: alias(openid), requests: own.length, succeeded: own.filter(row => row.status === 'succeeded').length, clarifications: own.filter(row => row.interactionKind === 'clarify').length, drafts: own.filter(row => row.interactionKind === 'draft').length, actions: ownActions.length, cloudApplied: ownActions.filter(row => row.status === 'cloudApplied').length };
  });
  const durations = requests.map(row => row.elapsedMs).filter(Number.isFinite);
  const evidenceGuarded = requests.filter(row => row.evidenceGuarded).length;
  const cloudApplied = actions.filter(row => row.status === 'cloudApplied').length;
  const rejected = actions.filter(row => row.status === 'rejected').length;
  const cancelled = actions.filter(row => row.status === 'cancelled').length;
  return {
    at: new Date().toISOString(),
    requests: requests.length,
    accounts,
    funnel: {
      succeeded: requests.filter(row => row.status === 'succeeded').length,
      clarifications: requests.filter(row => row.interactionKind === 'clarify').length,
      drafts: requests.filter(row => row.interactionKind === 'draft').length,
      actions: actions.length,
      cloudApplied
    },
    routes: countBy(requests, 'route'),
    intents: countBy(requests, 'intent'),
    recovered: countBy(requests.filter(row => row.recoveredFrom), 'recoveredFrom'),
    evidenceGuarded,
    guardRate: requests.length ? roundRate(evidenceGuarded / requests.length) : 0,
    draftAdoption: {
      total: actions.length,
      cloudApplied,
      rejected,
      cancelled,
      adoptionRate: actions.length ? roundRate(cloudApplied / actions.length) : null
    },
    feedback: summarizeFeedback(feedbackEvents, validRequestKeys),
    tokenUsage: summarizeTokenUsage(requests),
    byModel: summarizeByModel(requests),
    cohorts: {
      release: summarizeCohort(releaseRows, actions, feedbackEvents),
      trialOrDev: summarizeCohort(trialOrDevRows, actions, feedbackEvents)
    },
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

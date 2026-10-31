const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAdmin } = require('./cloud-admin');
const errorInfo = require('../miniprogram/utils/error-info');

function report(options) {
  options = options || {};
  const admin = options.admin || createAdmin();
  const days = options.days === undefined ? 7 : Number(options.days);
  if (!Number.isInteger(days) || days < 1 || days > 14 || options.account && !/^[a-f0-9]{10}$/.test(options.account)) throw new Error('日志筛选参数无效');
  const since = (options.now || Date.now()) - days * 86400000;
  const alias = openid => crypto.createHash('sha256').update(admin.env + ':' + openid).digest('hex').slice(0, 10);
  const fields = { _openid: true, id: true, at: true, receivedAt: true, expiresAt: true, source: true, diagnostic: true, entityType: true, entityId: true, reqId: true, appVersion: true, envVersion: true };
  const rows = [];
  const ids = new Set();
  let total;
  while (true) {
    const result = admin.query('db.collection("userEvents").where({name:"runtime_error",at:db.command.gte(' + since + ')}).field(' + JSON.stringify(fields) + ').orderBy("at","desc").orderBy("_id","asc").skip(' + rows.length + ').limit(100).get()');
    if (!Number.isSafeInteger(result.total) || result.total < 0 || total !== undefined && total !== result.total) throw new Error('诊断日志分页期间总数变化');
    total = result.total;
    for (const row of result.rows) {
      if (!row._id || ids.has(row._id)) throw new Error('诊断日志分页标识缺失或重复');
      ids.add(row._id);
      rows.push(row);
    }
    if (rows.length === total) break;
    if (!result.rows.length || rows.length > total) throw new Error('诊断日志分页不完整');
  }
  const items = rows.filter(row => (options.includeTest || row.source !== 'test' && row.envVersion !== 'develop') && errorInfo.valid(row.diagnostic) && row.expiresAt > (options.now || Date.now()) && (!options.account || alias(row._openid) === options.account)).map(row => ({
    origin: 'userEvents',
    account: alias(row._openid), eventId: row.id, at: row.at, receivedAt: row.receivedAt,
    diagnostic: row.diagnostic, entityType: row.entityType || '', entityId: row.entityId || '', reqId: row.reqId || '',
    appVersion: row.appVersion || '', envVersion: row.envVersion || '', source: row.source
  }));
  let offset = 0;
  let requestTotal;
  const requestIds = new Set();
  while (true) {
    const fields = { _openid: true, reqId: true, startedAt: true, finishedAt: true, deadlineAt: true, status: true, source: true, deletedAt: true, diagnostic: true, diagnostics: true };
    const result = admin.query('db.collection("advisorRequests").where({startedAt:db.command.gte(' + since + ')}).field(' + JSON.stringify(fields) + ').orderBy("_id","asc").skip(' + offset + ').limit(100).get()');
    if (!Number.isSafeInteger(result.total) || result.total < 0 || requestTotal !== undefined && requestTotal !== result.total) throw new Error('AI诊断分页期间总数变化');
    requestTotal = result.total;
    for (const row of result.rows) {
      if (!row._id || requestIds.has(row._id)) throw new Error('AI诊断分页标识缺失或重复');
      requestIds.add(row._id);
      if (!row.reqId || row.deletedAt || !options.includeTest && row.source === 'test' || options.account && alias(row._openid) !== options.account) continue;
      const diagnostics = Array.isArray(row.diagnostics) ? row.diagnostics : row.diagnostic ? [row.diagnostic] : [];
      if (!diagnostics.length && row.status === 'running' && row.deadlineAt < (options.now || Date.now())) diagnostics.push({ stage: 'ai.model', code: 'timeout' });
      for (const diagnostic of diagnostics.filter(errorInfo.valid).slice(0, 5)) items.push({ origin: 'advisorRequests', account: alias(row._openid), at: row.finishedAt || row.startedAt, reqId: row.reqId, diagnostic, source: row.source });
    }
    offset += result.rows.length;
    if (offset === requestTotal) break;
    if (!result.rows.length || offset > requestTotal) throw new Error('AI诊断分页不完整');
  }
  items.sort((left, right) => right.at - left.at);
  return { at: new Date().toISOString(), days, total: items.length, counts: items.reduce((counts, row) => { const key = row.diagnostic.stage + ':' + row.diagnostic.code; counts[key] = (counts[key] || 0) + 1; return counts; }, {}), items, rawConversationRead: false, productionWrites: 0 };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const accountAt = args.indexOf('--account');
    const daysAt = args.indexOf('--days');
    const result = report({ account: accountAt < 0 ? undefined : args[accountAt + 1], days: daysAt < 0 ? undefined : args[daysAt + 1], includeTest: args.includes('--include-test') });
    const directory = path.join(os.homedir(), '.local/share/agriculture/error-reports');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const filename = path.join(directory, new Date().toISOString().replace(/[:.]/g, '-') + '.json');
    fs.writeFileSync(filename, JSON.stringify(result, null, 2), { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ filename, total: result.total, counts: result.counts, rawConversationRead: false, productionWrites: 0 }));
  } catch (error) { console.error('诊断日志查询失败，请核对配置、权限或分页一致性；未输出原始响应。'); process.exitCode = 1; }
}

module.exports = { report };

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAdmin } = require('./cloud-admin');
const errorInfo = require('../miniprogram/utils/error-info');

function report(options) {
  options = options || {};
  const admin = options.admin || createAdmin();
  const name = options.function || 'advisorAgent';
  if (!['advisorAgent', 'advisorChat', 'userRecords'].includes(name)) throw new Error('不支持的云函数');
  const days = options.days === undefined ? 1 : Number(options.days);
  if (!Number.isInteger(days) || days < 1 || days > 14) throw new Error('查询时间范围无效');
  const configuration = admin.cloud('scf', 'GetFunction', { FunctionName: name, Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
  if (!configuration.ClsTopicId) return { ok: false, reason: 'cls_not_configured', function: name, productionWrites: 0 };
  const to = options.now || Date.now();
  const request = { TopicId: configuration.ClsTopicId, From: to - days * 86400000, To: to, QueryString: '"agriculture.error"', QuerySyntax: 1, Sort: 'desc', Limit: 100 };
  const items = [];
  const contexts = new Set();
  let scanned = 0;
  while (true) {
    const page = admin.cloud('cls', 'SearchLog', request, '2020-10-16');
    if (!Array.isArray(page.Results) || typeof page.ListOver !== 'boolean') throw new Error('日志服务回包不完整');
    scanned += page.Results.length;
    for (const row of page.Results) {
      let content;
      try { content = JSON.parse(row.LogJson); } catch (ignored) { continue; }
      let entry = content;
      if (typeof content.message === 'string') { try { entry = JSON.parse(content.message); } catch (ignored) { continue; } }
      const diagnostic = {};
      ['stage', 'code', 'nativeCode', 'httpStatus', 'location', 'errorType'].forEach(field => { if (entry[field] !== undefined) diagnostic[field] = entry[field]; });
      if (entry.event !== 'agriculture.error' || !errorInfo.valid(diagnostic)) continue;
      items.push({ at: row.Time, diagnostic, reqId: /^[a-zA-Z0-9_-]{1,80}$/.test(entry.reqId || '') ? entry.reqId : '' });
    }
    if (page.ListOver) return { ok: true, function: name, scanned, items, productionWrites: 0 };
    if (!page.Context || contexts.has(page.Context) || scanned >= 10000) throw new Error('日志服务分页未完成；请缩小时间范围');
    contexts.add(page.Context);
    request.Context = page.Context;
  }
}

if (require.main === module) {
  try {
    const result = report({ function: process.argv[2] || 'advisorAgent' });
    if (!result.ok) { console.log(JSON.stringify(result)); process.exitCode = 1; }
    else {
      const directory = path.join(os.homedir(), '.local/share/agriculture/error-reports');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const filename = path.join(directory, 'cloud-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
      fs.writeFileSync(filename, JSON.stringify(result, null, 2), { mode: 0o600, flag: 'wx' });
      console.log(JSON.stringify({ ok: true, filename, function: result.function, errors: result.items.length, productionWrites: 0 }));
    }
  } catch (error) { console.error('CLS日志查询失败，未输出原始日志或凭据。'); process.exitCode = 1; }
}

module.exports = { report };

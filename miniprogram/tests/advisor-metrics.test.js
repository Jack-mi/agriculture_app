const test = require('node:test');
const assert = require('node:assert/strict');
const { report, percentile } = require('../../scripts/advisor-metrics');

test('AI 漏斗按 reqId 去重统计，不读正文且排除测试和已删除请求', () => {
  const rows = {
    advisorRequests: [
      { _id: '1', _openid: 'owner', reqId: 'r1', status: 'succeeded', source: 'manual', elapsedMs: 100, interactionKind: 'draft', route: 'deterministic', stageDurations: { modelCalls: 0, toolCalls: 1 } },
      { _id: '2', _openid: 'owner', reqId: 'r2', status: 'timed_out', source: 'manual', elapsedMs: 200, recoveredFrom: 'model_timeout' },
      { _id: '3', _openid: 'owner', reqId: 'test', status: 'succeeded', source: 'test' },
      { _id: '4', _openid: 'owner', reqId: 'deleted', status: 'deleted', deletedAt: 1 }
    ],
    advisorActions: [{ _id: 'a1', _openid: 'owner', reqId: 'r1', actionType: 'log.create', status: 'cloudApplied' }]
  };
  const admin = { env: 'test', query(expression) {
    const collection = expression.includes('advisorActions') ? 'advisorActions' : 'advisorRequests';
    const skip = +(expression.match(/skip\((\d+)\)/) || [0, 0])[1];
    const limit = +(expression.match(/limit\((\d+)\)/) || [0, 100])[1];
    return { rows: rows[collection].slice(skip, skip + limit), total: rows[collection].length };
  } };
  const result = report({ admin });
  assert.equal(result.requests, 2);
  assert.equal(result.funnel.drafts, 1);
  assert.equal(result.funnel.cloudApplied, 1);
  assert.equal(result.routes.deterministic, 1);
  assert.equal(result.latencyMs.p95, 200);
  assert.equal(result.rawConversationRead, false);
  assert.equal(JSON.stringify(result).includes('今天干了活'), false);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
});

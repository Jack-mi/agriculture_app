const test = require('node:test');
const assert = require('node:assert/strict');
const suggestions = require('../../cloudfunctions/advisorAgent/suggestions');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');
const { createDatabase } = require('./ai-records-db');

test('每轮回答生成恰好三条紧扣本轮问答的候选追问', async () => {
  let seen;
  const values = await suggestions.generate({ message: '东地这季花了多少', context: { plotId: 'east' } }, { ok: true, reply: '东地本季农资支出120元。' }, { apiKey: 'fixture', deadlineAt: Date.now() + 10000 }, async (cfg, messages) => {
    seen = messages;
    return { choices: [{ message: { content: '{"suggestions":["农资具体花了哪些","和上一季相比多不多","下一笔预算怎么安排"]}' } }] };
  });
  assert.deepEqual(values, ['农资具体花了哪些', '和上一季相比多不多', '下一笔预算怎么安排']);
  assert.match(seen[1].content, /东地这季花了多少/);
  assert.match(seen[1].content, /农资支出120元/);
});

test('建议异常时仍有当前范围的三条降级候选且解析拒绝重复和超长项', async () => {
  assert.deepEqual(suggestions.parse('{"suggestions":["下一步怎么安排","下一步怎么安排","短","继续核对天气"]}', '问题', '回答'), ['下一步怎么安排', '继续核对天气']);
  const values = await suggestions.generate({ context: { scopeType: 'ledger' } }, { ok: true, reply: '账本汇总' }, null, null);
  assert.equal(values.length, 3);
  assert.ok(values.every(value => value.length >= 4));
});

test('最终请求记录和云消息保留三条建议', async () => {
  const db = createDatabase();
  const records = createRecords(db);
  await records.begin('owner', { reqId: 'suggestions', ctxKey: 'g', message: '继续', context: {} });
  const result = await records.finish('owner', 'suggestions', { ok: true, reply: '回答', suggestions: ['细节追问一', '细节追问二', '细节追问三'] }, 'fixture');
  assert.deepEqual(result.suggestions, ['细节追问一', '细节追问二', '细节追问三']);
  assert.deepEqual(db.dump('advisorRequests').find(row => row.reqId === 'suggestions').result.suggestions, ['细节追问一', '细节追问二', '细节追问三']);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const flow = require('../../cloudfunctions/advisorAgent/task-flow');

test('删除回收站与忘掉不落入确定性新建，周期天气记忆直达对应专家', async () => {
  for (const message of ['把云测化肥账移入回收站', '把巡田记录删掉', '彻底删除这季', '忘掉这条记忆', '把临时品项移出库存', '把金额改成120元', '这条待办已完成', '把任务放回待办', '尿素出库1袋', '登记今天收获1000斤']) {
    const calls = [];
    const result = await flow.attempt({ message, context: {} }, 'owner', async (owner, name) => { calls.push(name); return []; }, '2026-11-10');
    assert.equal(result, null, message);assert.deepEqual(calls, [], message);
  }
  assert.equal(flow.route({ message: '补记这期地租' }), 'bookkeeper');
  assert.equal(flow.route({ message: '今天气温和雨量怎么样' }), 'agronomist');
  assert.equal(flow.route({ message: '记住这块地的偏好' }), 'agronomist');
  assert.equal(flow.route({ message: '登记今天收获1000斤' }), 'agronomist');
  assert.equal(flow.route({ message: '给东地开一季小麦，11月1日播种' }), 'agronomist');
  assert.equal(flow.route({ message: '把东地播种日期改为11月1日' }), 'agronomist');
  assert.equal(flow.route({ message: '今天播种了，记一条农事' }), 'logger');
  assert.equal(flow.route({ message: '拟本季卖粮100斤，不再登记收获' }), 'bookkeeper');
});

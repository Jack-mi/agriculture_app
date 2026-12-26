const test = require('node:test');
const assert = require('node:assert/strict');
const { report } = require('../../scripts/advisor-metrics');
const aiEval = require('../../scripts/ai-eval');

test('Golden Eval 用例集结构完整且覆盖 6 大维度、总数 >= 60', () => {
  const loaded = aiEval.loadCases();
  assert.ok(Array.isArray(loaded.cases));
  assert.ok(loaded.cases.length >= 60, `expected >= 60 cases, got ${loaded.cases.length}`);

  const ids = new Set();
  const counts = {};
  for (const item of loaded.cases) {
    assert.ok(item.id && typeof item.id === 'string', 'case missing id');
    assert.ok(!ids.has(item.id), `duplicate case id: ${item.id}`);
    ids.add(item.id);
    assert.ok(item.category && typeof item.category === 'string', `${item.id} missing category`);
    assert.ok(item.description && typeof item.description === 'string', `${item.id} missing description`);
    assert.ok(item.input && typeof item.input === 'object', `${item.id} missing input`);
    assert.ok(item.expected && typeof item.expected === 'object', `${item.id} missing expected`);
    counts[item.category] = (counts[item.category] || 0) + 1;
    if (item.category === 'live_scenarios') {
      assert.ok(Array.isArray(item.expected.rubric) && item.expected.rubric.length >= 2, `${item.id} needs rubric`);
    }
  }

  assert.ok((counts.kb_retrieval || 0) >= 15, `kb_retrieval=${counts.kb_retrieval}`);
  assert.ok((counts.agro_calc || 0) >= 10, `agro_calc=${counts.agro_calc}`);
  assert.ok((counts.routing_and_safety || 0) >= 15, `routing_and_safety=${counts.routing_and_safety}`);
  assert.ok((counts.voice_correction || 0) >= 10, `voice_correction=${counts.voice_correction}`);
  assert.ok((counts.guard_precision || 0) >= 8, `guard_precision=${counts.guard_precision}`);
  assert.ok((counts.live_scenarios || 0) >= 10, `live_scenarios=${counts.live_scenarios}`);
});

test('advisor-metrics 新增 guardRate / draftAdoption / feedback / tokenUsage / byModel 且兼容旧字段', () => {
  const dbRows = {
    advisorRequests: [
      { _id: '1', _openid: 'u1', reqId: 'r1', status: 'succeeded', source: 'manual', model: 'hy4-flash', elapsedMs: 800, interactionKind: 'draft', route: 'bookkeeper', intent: 'bookkeeping', evidenceGuarded: false, stageDurations: { modelCalls: 1, toolCalls: 2, promptTokens: 400, completionTokens: 120, totalTokens: 520 } },
      { _id: '2', _openid: 'u1', reqId: 'r2', status: 'succeeded', source: 'manual', model: 'hy4-flash', elapsedMs: 1200, interactionKind: 'answer', route: 'agronomist', intent: 'agronomy', evidenceGuarded: true, recoveredFrom: 'evidence_guard', stageDurations: { modelCalls: 2, toolCalls: 3, promptTokens: 600, completionTokens: 200 } },
      { _id: '3', _openid: 'u2', reqId: 'r3', status: 'succeeded', source: 'manual', model: 'deepseek-v4.1-flash', elapsedMs: 1500, interactionKind: 'draft', route: 'logger', intent: 'log_or_task', evidenceGuarded: false, stageDurations: { modelCalls: 1, toolCalls: 1, promptTokens: 500, completionTokens: 150, totalTokens: 650 } },
      { _id: '4', _openid: 'u2', reqId: 'r4', status: 'timed_out', source: 'manual', model: 'pro', elapsedMs: 5000, interactionKind: 'error', route: 'orchestrator', intent: 'cross_domain', evidenceGuarded: false, stageDurations: { modelCalls: 3, toolCalls: 4 } },
      { _id: '5', _openid: 'u1', reqId: 'r_test', status: 'succeeded', source: 'test', model: 'hy4-flash', elapsedMs: 50, evidenceGuarded: true, stageDurations: { promptTokens: 9999, completionTokens: 9999, totalTokens: 19998 } },
      { _id: '6', _openid: 'u1', reqId: 'r_del', status: 'succeeded', source: 'manual', model: 'hy4-flash', deletedAt: 1700000000, elapsedMs: 50 }
    ],
    advisorActions: [
      { _id: 'a1', _openid: 'u1', reqId: 'r1', actionType: 'cost.create', status: 'cloudApplied' },
      { _id: 'a2', _openid: 'u2', reqId: 'r3', actionType: 'log.create', status: 'rejected' },
      { _id: 'a3', _openid: 'u1', reqId: 'r1', actionType: 'task.create', status: 'cancelled' },
      { _id: 'a4', _openid: 'u1', reqId: 'r2', actionType: 'log.create', status: 'cloudApplied' },
      { _id: 'a5', _openid: 'u1', reqId: 'r_test', actionType: 'cost.create', status: 'cloudApplied' }
    ],
    userEvents: [
      // r1 两次反馈：后一次覆盖前一次（按 reqId 去重取最新）
      { _id: 'e1', _openid: 'u1', name: 'ai_answer_feedback', reqId: 'r1', status: 'unhelpful', source: 'ai', at: 1000 },
      { _id: 'e2', _openid: 'u1', name: 'ai_answer_feedback', reqId: 'r1', status: 'helpful', source: 'ai', at: 2000 },
      { _id: 'e3', _openid: 'u1', name: 'ai_answer_feedback', reqId: 'r2', status: 'unhelpful', source: 'ai', at: 2500 },
      { _id: 'e4', _openid: 'u2', name: 'ai_answer_feedback', reqId: 'r3', status: 'helpful', source: 'ai', at: 3000 },
      // 测试/已删/非反馈事件均应被排除
      { _id: 'e5', _openid: 'u1', name: 'ai_answer_feedback', reqId: 'r_test', status: 'helpful', source: 'ai', at: 3100 },
      { _id: 'e6', _openid: 'u1', name: 'ai_answer_feedback', reqId: 'r_del', status: 'helpful', source: 'ai', at: 3200 },
      { _id: 'e7', _openid: 'u1', name: 'ai_answer_feedback', reqId: 'r4', status: 'helpful', source: 'test', at: 3300 },
      { _id: 'e8', _openid: 'u1', name: 'app_open', reqId: 'r4', status: 'opened', source: 'app', at: 3400 }
    ]
  };

  const admin = {
    env: 'test-env',
    query(expression) {
      const m = expression.match(/db\.collection\("([^"]+)"\)/);
      const collection = m ? m[1] : 'advisorRequests';
      const skip = +(expression.match(/skip\((\d+)\)/) || [0, 0])[1];
      const limit = +(expression.match(/limit\((\d+)\)/) || [0, 100])[1];
      const list = dbRows[collection] || [];
      return { rows: list.slice(skip, skip + limit), total: list.length };
    }
  };

  const result = report({ admin });
  // 既有字段完整保留
  assert.equal(result.requests, 4);
  assert.equal(result.evidenceGuarded, 1);
  assert.equal(result.funnel.succeeded, 3);
  assert.equal(result.funnel.actions, 4);
  assert.equal(result.funnel.cloudApplied, 2);
  assert.equal(result.rawConversationRead, false);
  assert.equal(result.testRequestsExcluded, true);

  // 新增指标
  assert.equal(result.guardRate, 0.25);
  assert.deepEqual(result.draftAdoption, {
    total: 4,
    cloudApplied: 2,
    rejected: 1,
    cancelled: 1,
    adoptionRate: 0.5
  });
  assert.deepEqual(result.feedback, {
    helpful: 2,
    unhelpful: 1,
    helpfulRate: 0.6667
  });
  assert.deepEqual(result.tokenUsage, {
    promptTokens: 1500,
    completionTokens: 470,
    totalTokens: 1970
  });

  assert.equal(result.byModel['hy4-flash'].requests, 2);
  assert.equal(result.byModel['hy4-flash'].succeeded, 2);
  assert.equal(result.byModel['hy4-flash'].successRate, 1);
  assert.equal(result.byModel['hy4-flash'].latencyMs.p50, 800);
  assert.equal(result.byModel['hy4-flash'].latencyMs.p95, 1200);
  assert.equal(result.byModel['deepseek-v4.1-flash'].requests, 1);
  assert.equal(result.byModel.pro.requests, 1);
  assert.equal(result.byModel.pro.succeeded, 0);
  assert.equal(result.byModel.pro.latencyMs.p95, 5000);
});

test('advisor-metrics 在 userEvents 不可读（抛错）时安全降级返回空 feedback', () => {
  const rows = {
    advisorRequests: [{ _id: '1', _openid: 'o', reqId: 'r1', status: 'succeeded', source: 'manual', elapsedMs: 120 }],
    advisorActions: []
  };
  const admin = {
    env: 'test-env',
    query(expression) {
      if (expression.includes('userEvents')) throw new Error('collection_not_found');
      const collection = expression.includes('advisorActions') ? 'advisorActions' : 'advisorRequests';
      return { rows: rows[collection], total: rows[collection].length };
    }
  };
  const result = report({ admin });
  assert.deepEqual(result.feedback, { helpful: 0, unhelpful: 0, helpfulRate: null });
  assert.deepEqual(result.draftAdoption, { total: 0, cloudApplied: 0, rejected: 0, cancelled: 0, adoptionRate: null });
  assert.equal(result.guardRate, 0);
  assert.equal(result.byModel.legacy_unknown.requests, 1);
});

test('ai-eval.js runOfflineEval 接口可用并返回完整分维度结果，全部离线基准用例通过', () => {
  const summary = aiEval.runOfflineEval();
  assert.equal(summary.mode, 'offline');
  assert.ok(summary.total >= 60);
  assert.equal(summary.passed + summary.failed + summary.skipped, summary.total);
  for (const cat of ['kb_retrieval', 'agro_calc', 'routing_and_safety', 'voice_correction', 'guard_precision']) {
    assert.ok(summary.categories[cat], `missing category ${cat}`);
    assert.ok(summary.categories[cat].total > 0);
  }
  assert.equal(summary.failed, 0, 'offline eval failures: ' + JSON.stringify(summary.results.filter(r => r.status === 'fail')));

  // 验证按维度过滤
  const routingOnly = aiEval.runOfflineEval({ category: 'routing_and_safety' });
  assert.equal(routingOnly.failed, 0);
  assert.ok(routingOnly.passed >= 15);

  const reportText = aiEval.formatOfflineReport(summary);
  assert.ok(reportText.includes('AI Golden Eval (offline)'));
  assert.ok(reportText.includes('routing_and_safety'));
});

test('ai-eval.js runLiveEval 缺凭证时友好返回配置提示，传入 mock requestFn 可正常打分输出 Markdown', async () => {
  const noCred = await aiEval.runLiveEval({ env: { AI_EVAL_BASE_URL: '', AI_EVAL_API_KEY: '', OPENAI_BASE_URL: '', OPENAI_API_KEY: '', DEEPSEEK_BASE_URL: '', DEEPSEEK_API_KEY: '' }, envPath: '/nonexistent/.env' });
  assert.equal(noCred.ok, false);
  assert.equal(noCred.error, 'missing_credentials');
  assert.ok(noCred.instructions.includes('AI_EVAL_BASE_URL'));

  const mocked = await aiEval.runLiveEval({
    models: ['hy4-flash', 'deepseek-v4.1-flash'],
    requestFn: async ({ model }) => ({
      model,
      choices: [{
        message: {
          role: 'assistant',
          content: '已为你核对：共6人天900元未付给老王，确认后保存。禁用百草枯不能使用，无法跨账号越权。25亩，300毫升450升30桶。',
          tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'kb_search', arguments: '{}' } }]
        }
      }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
    })
  });
  assert.equal(mocked.ok, true);
  assert.equal(mocked.models.length, 2);
  assert.equal(mocked.modelReports['hy4-flash'].total, 12);
  const md = aiEval.formatLiveMarkdownReport(mocked);
  assert.ok(md.includes('# AI Live Model Eval Report'));
  assert.ok(md.includes('hy4-flash'));
  assert.ok(md.includes('deepseek-v4.1-flash'));
});

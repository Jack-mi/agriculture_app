const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createDatabase } = require('./ai-records-db');
const prompts = require('../../cloudfunctions/advisorAgent/prompts');

function harness(options) {
  options = options || {};
  const db = createDatabase();
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) };
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? cloud : name === './auth' ? { ...nativeRequire(name), touch: async () => {} } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  const model = options.model || 'callDS=async()=>{requests++;throw new Error("model_not_expected");};';
  const injected = `
  let requests=0;
  ${model}
  exports.check=event=>sessionContext.run({openid:'owner',event,references:new Map(),metrics:{}},()=>runAgent(event,'owner',{apiKey:'fixture',deadlineAt:Date.now()+10000}));
  exports.requests=()=>requests;`;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + injected, sandbox, { filename });
  return { db, sandbox };
}
async function seed(db, seasons) {
  for (const item of seasons) {
    await db.collection('plots').doc(item.plotId).set({ data: { _openid: 'owner', id: item.plotId, name: item.name, area: item.area } });
    await db.collection('seasons').doc(item.seasonId).set({ data: { _openid: 'owner', id: item.seasonId, plotId: item.plotId, crop: 'wheat', sowDate: '2026-09-30', status: item.status || 'growing' } });
  }
}
function event(message, pendingInteraction, context) {
  return { message, pendingInteraction, context: Object.assign({ today: '2026-11-07' }, context || {}), reqId: 'r_' + Math.random().toString(36).slice(2, 8) };
}

test('prompt 按角色、事实、补槽、工具、输出分层，禁止多头追问和自由编数字', () => {
  for (const text of [prompts.orchestrator({}), prompts.expert('logger', {}, ''), prompts.expert('agronomist', {}, '')]) {
    assert.match(text, /【事实优先级】/);
    assert.match(text, /【补槽规则】/);
    assert.match(text, /【工具与权限】/);
    assert.match(text, /【输出约束】/);
    assert.match(text, /每轮最多问一个问题/);
    assert.match(text, /系统已经知道的信息不得再问/);
    assert.match(text, /不得根据记忆、常识或地块名猜数字/);
    assert.match(text, /不输出 JSON、内部分析或思维过程/);
  }
});

test('单个在种季：先只问农活，补充后原范围生成草稿且不调用模型、不写业务', async () => {
  const { db, sandbox } = harness();
  await seed(db, [{ plotId: 'p1', seasonId: 's1', name: '东地', area: 2 }]);
  const first = await sandbox.exports.check(event('今天干了活，帮我记一笔'));
  assert.equal(first.interaction.kind, 'clarify');
  assert.equal(first.interaction.slot, 'operation');
  assert.equal(first.interaction.draft.seasonId, 's1');
  assert.equal(first.reply, '今天主要干了啥？');
  assert.equal(first.stageDurations.modelCalls || 0, 0);
  assert.equal(sandbox.exports.requests(), 0);
  const second = await sandbox.exports.check(event('打药', first.interaction));
  assert.equal(second.interaction.kind, 'draft');
  assert.equal(second.actions.length, 1);
  assert.equal(second.actions[0].type, 'log.create');
  assert.deepEqual(second.actions[0].log.ops, ['打药']);
  assert.deepEqual(second.actions[0].log.seasonIds, ['s1']);
  assert.equal(second.actions[0].log.date, '2026-11-07');
  assert.equal(db.dump('logs').length, 0);
  assert.equal(sandbox.exports.requests(), 0);
});

test('多个在种季只问地块，选择后再问农活，不一次抛出全部槽位', async () => {
  const { db, sandbox } = harness();
  await seed(db, [{ plotId: 'p1', seasonId: 's1', name: '东地', area: 2 }, { plotId: 'p2', seasonId: 's2', name: '西地', area: 12 }]);
  const first = await sandbox.exports.check(event('今天干了活，帮我记一笔'));
  assert.equal(first.interaction.slot, 'season');
  assert.equal(first.interaction.options.length, 2);
  assert.equal(first.reply, '这笔记在哪块地？');
  const choice = first.interaction.options[1];
  const second = await sandbox.exports.check(event(choice.label, Object.assign({}, first.interaction, { selectedOption: choice.value })));
  assert.equal(second.interaction.slot, 'operation');
  assert.equal(second.interaction.draft.seasonId, 's2');
  const third = await sandbox.exports.check(event('施肥', second.interaction));
  assert.deepEqual(third.actions[0].log.seasonIds, ['s2']);
  assert.deepEqual(third.actions[0].log.ops, ['施肥']);
});

test('完整费用描述直接出草稿，面积数字不会被误当金额', async () => {
  const { db, sandbox } = harness();
  await seed(db, [{ plotId: 'p1', seasonId: 's1', name: '东地', area: 2 }]);
  const cost = await sandbox.exports.check(event('昨天买化肥花了120元'));
  assert.equal(cost.actions[0].type, 'cost.create');
  assert.equal(cost.actions[0].cost.money.amount, 120);
  assert.equal(cost.actions[0].cost.cat, 'agri');
  assert.equal(cost.actions[0].cost.sub, '化肥');
  assert.equal(cost.actions[0].cost.date, '2026-11-06');
  const combined = await sandbox.exports.check(event('2亩打药花了120元'));
  assert.equal(combined.actions[0].type, 'log.create');
  assert.equal(combined.actions[0].cost.money.amount, 120);
  assert.deepEqual(combined.actions[0].log.ops, ['打药']);
  assert.equal(db.dump('costs').length, 0);
});

test('模型回答亩数与地块证据不一致时拦截，不展示错误数字', async () => {
  const model = `callDS=async()=>{requests++;if(requests===1)return {choices:[{message:{tool_calls:[{id:'a',function:{name:'query_plots',arguments:'{}'}}]}}]};return {choices:[{message:{content:'暖棚1是12亩。'}}]};};`;
  const { db, sandbox } = harness({ model });
  await seed(db, [{ plotId: 'p1', seasonId: 's1', name: '暖棚1', area: 2 }]);
  const result = await sandbox.exports.check(event('暖棚1地块面积对吗'));
  assert.equal(result.recoveredFrom, 'evidence_guard');
  assert.equal(result.evidenceGuarded, true);
  assert.match(result.reply, /2 亩/);
  assert.doesNotMatch(result.reply, /12\s*亩/);
  assert.equal(sandbox.exports.requests(), 2);
});

test('通用记一笔先选类型，再补金额；连续无法理解给手动出口', async () => {
  const { db, sandbox } = harness();
  await seed(db, [{ plotId: 'p1', seasonId: 's1', name: '东地', area: 2 }]);
  const kind = await sandbox.exports.check(event('帮我记一笔'));
  assert.equal(kind.interaction.slot, 'kind');
  const amount = await sandbox.exports.check(event('记支出', Object.assign({}, kind.interaction, { selectedOption: 'out' })));
  assert.equal(amount.interaction.slot, 'amount');
  const draft = await sandbox.exports.check(event('120', amount.interaction));
  assert.equal(draft.actions[0].cost.money.amount, 120);
  const first = await sandbox.exports.check(event('今天干了活，帮我记一笔'));
  const second = await sandbox.exports.check(event('其他', first.interaction));
  const third = await sandbox.exports.check(event('其他', second.interaction));
  assert.equal(third.interaction.kind, 'error');
  assert.equal(third.interaction.manualKind, 'log');
});

test('请求结果和云消息保留交互、证据和路由指标', async () => {
  const db = createDatabase();
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  await records.begin('owner', { reqId: 'metrics', message: '测试', context: {} });
  const saved = await records.finish('owner', 'metrics', {
    ok: true, reply: '已拟好', route: 'deterministic', intent: 'log_create', stageDurations: { modelCalls: 0, toolCalls: 1, modelMs: 0, toolMs: 3 },
    interaction: { kind: 'draft', intent: 'log_create', draft: { seasonId: 's1', ops: ['打药'] } },
    evidenceRefs: [{ kind: 'season', id: 's1', label: '东地', fields: ['area'], source: 'cloud' }]
  }, 'fixture');
  assert.equal(saved.route, 'deterministic');
  assert.equal(saved.stageDurations.toolCalls, 1);
  assert.equal(saved.interaction.draft.seasonId, 's1');
  assert.equal(saved.evidenceRefs[0].label, '东地');
  const message = db.dump('advisorMessages').find(item => item.reqId === 'metrics' && item.role === 'assistant');
  const checked = require('../../cloudfunctions/userRecords/service').messageRecord(message);
  assert.equal(checked.interaction.kind, 'draft');
  assert.equal(checked.evidenceRefs[0].id, 's1');
});

test('同一请求重复只读查询只执行一次并复用证据', async () => {
  const model = `callDS=async()=>{requests++;if(requests===1)return {choices:[{message:{tool_calls:[{id:'a',function:{name:'query_plots',arguments:'{}'}},{id:'b',function:{name:'query_plots',arguments:'{}'}}]}}]};return {choices:[{message:{content:'查到东地2亩。'}}]};};`;
  const { db, sandbox } = harness({ model });
  await seed(db, [{ plotId: 'p1', seasonId: 's1', name: '东地', area: 2 }]);
  const result = await sandbox.exports.check(event('东地地块面积是多少'));
  assert.equal(result.ok, true);
  assert.equal(result.stageDurations.toolCalls, 1);
  assert.equal(sandbox.exports.requests(), 2);
  assert.equal(result.evidenceRefs.length, 1);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { authenticate, clientFixture } = require('./account-test-db');
clientFixture();
const chatlog = require('../utils/chatlog');
const chat = require('../utils/chat');
const runtime = require('../utils/advisor-runtime');
const service = require('../../cloudfunctions/userRecords/service');

let memory;
function reset() {
  memory = { guyuji_openid: 'one' };
  global.wx = {
    getStorageSync: key => memory[key] && JSON.parse(JSON.stringify(memory[key])),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    showToast() {}, showModal() {}
  };
  authenticate('one');
}
function panel() {
  return Object.assign({}, runtime, {
    data: JSON.parse(JSON.stringify(runtime.data)), ctx: {}, history: [], cards: {}, _account: 'one', _closed: false,
    setData(update) { Object.assign(this.data, update); }, persist() { return true; }, updateSync() {},
    stopThinkTimer() {}, stopProgressPoll() {}
  });
}

test('客户端保留补槽、证据和降级协议', () => {
  const result = chat.responseResult({ ok: true, reqId: 'r1', reply: '今天主要干了啥？', status: 'succeeded', interaction: { kind: 'clarify', slot: 'operation', options: [{ label: '打药', value: '打药' }] }, evidenceRefs: [{ kind: 'plot', id: 'p1', label: '东地', source: 'cloud' }], recoveredFrom: 'model_timeout' }, {});
  assert.equal(result.interaction.slot, 'operation');
  assert.equal(result.evidenceRefs[0].id, 'p1');
  assert.equal(result.recoveredFrom, 'model_timeout');
});

test('补槽回复进入 pending，点选项携带选中值而不是重新猜意图', () => {
  reset();
  const instance = panel();
  instance.reply({ reply: '今天主要干了啥？', status: 'succeeded', cards: [], interaction: { kind: 'clarify', slot: 'operation', options: [{ label: '打药', value: '打药' }] } }, null, 'r2');
  assert.equal(instance.pending.slot, 'operation');
  let sent;
  instance.send = (text, source, pending) => { sent = { text, source, pending }; };
  instance.tapInteraction({ currentTarget: { dataset: { label: '打药', value: '打药' } } });
  assert.equal(sent.text, '打药');
  assert.equal(sent.pending.selectedOption, '打药');
  assert.equal(sent.pending.slot, 'operation');
});

test('思考中默认展开且实时步骤最多保留三行', async () => {
  reset();
  const instance = panel();
  instance.startProgressPoll = () => {};
  const ask = chat.ask;
  chat.ask = () => new Promise(() => {});
  try {
    instance.send('测试思考状态');
    const thinking = instance.data.msgs.find(message => message.thinking);
    assert.equal(thinking.thinkOpen, true);
  } finally { chat.ask = ask; }
  const template = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
  assert.match(template, /item\.thinkOpen && item\.liveSteps/);
  instance.startProgressPoll = runtime.startProgressPoll;
  const call = chatlog.call;
  const interval = global.setInterval;
  wx.cloud = { callFunction() {} };
  chatlog.call = async () => ({ request: { toolNames: ['农事:query_plots', '农事:query_weather', '记账:query_costs', '记账:query_debts'] } });
  global.setInterval = operation => { operation(); return 1; };
  try {
    instance.push({ id: 'thinking-live', role: 'ai', thinking: true, thinkOpen: true });
    instance.startProgressPoll('thinking-live', 'r-live');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(instance.data.msgs.find(message => message.id === 'thinking-live').liveSteps.length, 3);
  } finally { chatlog.call = call; global.setInterval = interval; }
});

test('地块详情示例只填输入；首页当前回答的建议按钮才直接提问', () => {
  reset();
  const instance = panel();
  instance.ctx = { sourcePage: 'plot-detail', plotId: 'east' };
  const calls = [];
  instance.send = text => calls.push(text);
  instance.tapPrompt({ currentTarget: { dataset: { t: '看这块地的天气' } } });
  assert.equal(instance.data.text, '看这块地的天气');
  assert.deepEqual(calls, []);
  instance.sendText();
  assert.deepEqual(calls, ['看这块地的天气']);
  instance.ctx = { sourcePage: 'index', homeConversation: true };
  instance._latestHomeRequest = 'current';
  instance.tapPrompt({ currentTarget: { dataset: { t: '旧地块问题', req: 'old' } } });
  instance.tapPrompt({ currentTarget: { dataset: { t: '继续问当前地块', req: 'current' } } });
  assert.deepEqual(calls, ['看这块地的天气', '继续问当前地块']);
});

test('恢复首页历史时输入框上方只展示最新请求的建议', () => {
  reset();
  const instance = panel();
  instance.ctx = { homeConversation: true };
  const turn = (reqId, at, label) => [
    { id: 'user:' + reqId, reqId, at, role: 'me', text: '问题' },
    { id: 'ai:' + reqId, reqId, at: at + 1, role: 'ai', status: 'succeeded', text: '回复', effectiveScope: { plotId: label, label, scopeDigest: label }, prompts: [label + '的建议'] }
  ];
  instance.applyPack({ msgs: [...turn('old', 1, '西地'), ...turn('now', 3, '东地')] });
  assert.deepEqual(instance.data.homeSuggestions, ['东地的建议']);
  assert.equal(instance.data.latestHomeRequest, 'now');
  assert.equal(instance.ctx.plotId, '东地');
});

test('仅剩开场消息的本地会话恢复后仍显示可点击问题', () => {
  reset();
  const instance = panel();
  instance.ctx = { homeConversation: true };
  instance.applyPack({ msgs: [{ id: 'm0', role: 'ai', text: '' }], cards: {} });
  assert.equal(instance.data.msgs.length, 1);
  assert.equal(instance.data.msgs[0].id, 'm0');
  assert.ok(instance.data.homeSuggestions.length > 0);
  assert.match(instance.data.msgs[0].text, /我是你的AI参谋/);
});

test('首页恢复不展示无范围凭据的旧回答、引用或确认卡', () => {
  reset();
  const instance = panel();
  instance.ctx = { homeConversation: true };
  instance.applyPack({ msgs: [
    { id: 'user:r', reqId: 'r', role: 'me', at: 1, text: '看这块地' },
    { id: 'ai:r', reqId: 'r', role: 'ai', at: 2, status: 'succeeded', text: '未核实旧正文', effectiveScope: { label: '无凭据' }, cards: [{ id: 'old', type: 'cost.create' }], references: [{ id: 'old-cost' }], prompts: ['旧建议'] }
  ] });
  assert.equal(instance.data.msgs[1].status, 'failed');
  assert.match(instance.data.msgs[1].text, /无法核对/);
  assert.equal(instance.data.msgs[1].cards, undefined);
  assert.equal(instance.data.msgs[1].references, undefined);
  assert.ok(!instance.data.homeSuggestions.includes('旧建议'));
  assert.ok(instance.data.homeSuggestions.includes('这几块地怎么管'));
  assert.deepEqual(instance.history, []);
});

test('本机会话保存和重载不丢补槽、证据与反馈', () => {
  reset();
  const message = { id: 'ai:r3', role: 'ai', reqId: 'r3', text: '回答', at: Date.now(), status: 'succeeded', interaction: { kind: 'answer' }, evidenceRefs: [{ kind: 'plot', id: 'p1', label: '东地' }], feedback: 'helpful' };
  chatlog.save({}, { msgs: [message], cards: {} });
  const loaded = chatlog.load({});
  assert.equal(loaded.msgs[0].interaction.kind, 'answer');
  assert.equal(loaded.msgs[0].evidenceRefs[0].label, '东地');
  assert.equal(loaded.msgs[0].feedback, 'helpful');
});

test('AI 新事件仅接受白名单状态，模板包含补槽、依据、反馈和手动出口', () => {
  const base = { id: 'e1', at: Date.now(), source: 'ai', version: '1', reqId: 'r4', entityType: 'request', entityId: 'r4' };
  assert.equal(service.eventRecord({ ...base, name: 'ai_chat_opened', status: 'opened' }).name, 'ai_chat_opened');
  assert.equal(service.eventRecord({ ...base, name: 'ai_answer_feedback', status: 'helpful' }).status, 'helpful');
  assert.equal(service.eventRecord({ ...base, name: 'ai_action_completed', status: 'synced', entityType: 'cost', entityId: 'c1' }).status, 'synced');
  assert.throws(() => service.eventRecord({ ...base, name: 'ai_answer_feedback', status: 'helpful', text: '原始聊天' }), /badargs/);
  const template = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
  for (const name of ['tapInteraction', 'toggleEvidence', 'feedback', 'openManual']) assert.match(template, new RegExp(name));
});

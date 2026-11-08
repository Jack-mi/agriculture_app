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

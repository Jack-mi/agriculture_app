const { authenticate, clientFixture } = require('./account-test-db');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createDatabase } = require('./ai-records-db');
const { createAuthenticatedService: createService } = require('./ai-records-db');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');
clientFixture();
const chat = require('../utils/chat');
const chatlog = require('../utils/chatlog');
const store = require('../utils/store');
const activity = require('../utils/activity');
let memory;
let service;
let db;
function reset() {
  memory = { guyuji_openid: 'one' };
  db = createDatabase();
  service = createService(db);
  global.getApp = () => null;
  global.wx = {
    getStorageSync: key => memory[key] && JSON.parse(JSON.stringify(memory[key])),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    cloud: { callFunction: async ({ name, data }) => { assert.equal(name, 'userRecords'); return { result: await service.dispatch('one', data) }; } },
    showToast() {}
  };
  authenticate('one');
  store.replaceAll({});
}
async function prepare() {
  const records = createRecords(db);
  await records.begin('one', { reqId: 'r1', ctxKey: 'g', message: '建南地' });
  const result = await records.finish('one', 'r1', { ok: true, reply: '拟好了', actions: [{ type: 'plot.create', name: '南地', area: 12 }] }, 'actual-model');
  const response = chat.responseResult(result, {});
  chatlog.save({}, { msgs: [{ id: 'ai:r1', role: 'ai', reqId: 'r1', status: 'succeeded', text: '拟好了', at: Date.now(), cards: response.cards }], cards: Object.fromEntries(response.cards.map(card => [card.id, card])) });
  return response.cards[0];
}
test('confirmed business creates deterministic target once, activity source ai, other device cannot replay', async () => {
  reset();
  activity.install(store);
  const card = await prepare();
  const result = await chat.executeConfirmed(card);
  assert.equal(result.ok, true);
  assert.equal(store.plots.all().length, 1);
  assert.equal(store.plots.all()[0].id, 'ai_r1:0:0');
  assert.ok(memory[activity.KEY + 'one'].some(event => event.name === 'plot_created' && event.source === 'ai'));
  assert.equal((await chat.executeConfirmed(card)).duplicate, true);
  delete memory[chatlog.PREFIX + 'one'];
  chatlog.load({});
  assert.equal((await chat.executeConfirmed(card)).duplicate, true);
  assert.equal(store.plots.all().length, 1);
});
test('lost claim acknowledgement recovers on original device, never runs twice', async () => {
  reset();
  const card = await prepare();
  const normal = wx.cloud.callFunction;
  let drop = true;
  wx.cloud.callFunction = async args => {
    const result = await normal(args);
    if (args.data.action === 'claimAction' && drop) { drop = false; throw new Error('connection lost after commit'); }
    return result;
  };
  await assert.rejects(chat.executeConfirmed(card));
  assert.equal(store.plots.all().length, 0);
  assert.equal((await chat.executeConfirmed(card)).ok, true);
  assert.equal(store.plots.all().length, 1);
});
test('double tap confirmation shares one admitted local execution', async () => {
  reset();
  const card = await prepare();
  const results = await Promise.all([chat.executeConfirmed(card), chat.executeConfirmed(card), chat.executeConfirmed(card)]);
  assert.ok(results.every(result => result.ok));
  assert.equal(store.plots.all().length, 1);
});
test('one confirmation saves the shown farm log and linked expense atomically', async () => {
  reset();
  const plot = { id: 'east', name: '东地', area: 12 };
  const season = { id: 'east-season', plotId: plot.id, crop: 'wheat', status: 'growing', sowDate: '2026-10-01' };
  store.replaceAll({ _owner: 'one', plots: [plot], seasons: [season] });
  await db.collection('plots').doc(plot.id).set({ data: { ...plot, _openid: 'one' } });
  await db.collection('seasons').doc(season.id).set({ data: { ...season, _openid: 'one' } });
  const records = createRecords(db);
  const event = { reqId: 'home-linked', ctxKey: 'home-advisor', message: '东地巡田，花了80元' };
  const home = await require('../../cloudfunctions/advisorAgent/home-scope').resolveHomeScope(db, 'one', event.message, {});
  await records.begin('one', event, [], home);
  const log = { seasonIds: [season.id], date: '2026-11-05', ops: ['巡田'], stockChoice: 'recordOnly', materials: [] };
  const cost = { seasonIds: [season.id], date: log.date, dir: 'out', cat: 'mach', sub: '巡查费用', money: { mode: 'fixed', amount: 80 }, settlement: { state: 'unknown' } };
  const remote = await records.finish('one', event.reqId, { ok: true, reply: '核对农事和费用', actions: [{ type: 'log.create', log, cost }] }, 'fixture');
  const ctx = { homeConversation: true, threadKey: event.ctxKey, plotId: plot.id };
  const { cards: [card] } = chat.responseResult(remote, ctx);
  assert.equal(card.payload.cost.money.amount, 80);
  chatlog.save(ctx, { msgs: [{ id: 'ai:' + event.reqId, reqId: event.reqId, role: 'ai', status: 'succeeded', text: remote.reply, cards: [card] }], cards: { [card.id]: card } });
  await chatlog.flush();
  const restored = (await chatlog.pull(ctx)).cards[card.id];
  assert.equal(restored.payload.cost.money.amount, 80);
  assert.equal(store.logs.bySeason(season.id).length, 0);
  assert.equal(store.costs.bySeason(season.id).length, 0);
  const result = await chat.executeConfirmed(restored);
  assert.equal(result.ok, true);
  const [savedLog] = store.logs.bySeason(season.id);
  const [savedCost] = store.costs.bySeason(season.id);
  assert.equal(savedCost.logId, savedLog.id);
  assert.equal(savedCost.totalCents, 8000);
  assert.equal(savedCost.settlement.state, 'unknown');
  assert.deepEqual(result.targets.map(target => target.entityType), ['log', 'cost']);
  const confirmed = (await service.dispatch('one', { action: 'getAction', actionId: card.actionId })).action.confirmedCommand;
  const first = await service.dispatch('one', { action: 'applyBusinessCommand', command: confirmed });
  assert.equal(first.status, 'cloudApplied');
  assert.equal((await service.dispatch('one', { action: 'applyBusinessCommand', command: confirmed })).duplicate, true);
  assert.equal(db.dump('logs').length, 1);
  assert.equal(db.dump('costs').length, 1);
});
test('crash after prepared checkpoint resumes only original device; other device cannot claim', async () => {
  reset();
  const card = await prepare();
  const normal = wx.cloud.callFunction;
  let drop = true;
  wx.cloud.callFunction = async args => {
    if (args.data.action === 'prepareBusinessAction' && drop) { drop = false; throw new Error('crashed before effect'); }
    return normal(args);
  };
  await assert.rejects(chat.executeConfirmed(card));
  assert.equal(store.plots.all().length, 0);
  const original = memory[chatlog.PREFIX + 'one'];
  delete memory[chatlog.PREFIX + 'one'];
  chatlog.load({});
  assert.equal((await chat.executeConfirmed(card)).uncertain, true);
  assert.equal(store.plots.all().length, 0);
  memory[chatlog.PREFIX + 'one'] = original;
  assert.equal((await chat.executeConfirmed(card)).ok, true);
  assert.equal(store.plots.all().length, 1);
});
test('saved local effect with lost finish retries receipt only, target ids available for reconciliation', async () => {
  reset();
  const card = await prepare();
  const normal = wx.cloud.callFunction;
  wx.cloud.callFunction = async args => {
    if (args.data.action === 'markBusinessLocalSaved') throw new Error('offline');
    return normal(args);
  };
  assert.equal((await chat.executeConfirmed(card)).ok, true);
  assert.equal(store.plots.all().length, 1);
  assert.ok(store.business.pending().length);
  wx.cloud.callFunction = normal;
  assert.equal((await chat.executeConfirmed(card)).duplicate, true);
  assert.equal(store.plots.all().length, 1);
  assert.equal((await service.dispatch('one', { action: 'getAction', actionId: 'r1:0' })).action.confirmedCommand.payload.id, 'ai_r1:0:0');
});
function page() {
  let definition;
  const filename = path.join(__dirname, '../pages/chat/chat.js');
  const context = { Page: value => { definition = value; }, require: value => require(path.resolve(path.dirname(filename), value)), requirePlugin: () => { throw new Error('no plugin'); }, wx, setInterval, clearInterval, console };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  const instance = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)), ctx: {}, history: [], cards: {}, _account: 'one', setData(update) { Object.assign(this.data, update); } });
  return instance;
}

test('删除会话后迟到真实请求结果不能进入新会话或恢复旧正文', async () => {
  reset();
  const records = createRecords(db);
  let finish;
  const normal = wx.cloud.callFunction;
  wx.showModal = options => { options.success({ confirm: true }); };
  wx.cloud.callFunction = async args => {
    if (args.name !== 'advisorAgent') return normal(args);
    await records.begin('one', args.data);
    return new Promise(resolve => { finish = async () => { const result = await records.finish('one', args.data.reqId, { ok: true, reply: '迟到的旧正文', actions: [] }, 'fixture'); resolve({ result }); }; });
  };
  const instance = page();
  instance.ctx = { threadKey: 'deleting' };
  instance.send('原会话问题');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(typeof finish, 'function');
  instance.deleteHistory();
  await new Promise(resolve => setTimeout(resolve, 10));
  const newKey = chatlog.threadKey(instance.ctx);
  assert.notEqual(newKey, 'deleting');
  await finish();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(chatlog.load({ threadKey: 'deleting' }), null);
  assert.ok(!instance.data.msgs.some(message => String(message.text).includes('迟到的旧正文')));
  instance.onUnload();
});
test('page send uses same server/client message IDs, passes ctxKey, no reasoning persists', async () => {
  reset();
  const records = createRecords(db);
  const normal = wx.cloud.callFunction;
  let seen;
  wx.cloud.callFunction = async args => {
    if (args.name !== 'advisorAgent') return normal(args);
    seen = args.data;
    await records.begin('one', args.data);
    return { result: await records.finish('one', args.data.reqId, { ok: true, reply: '收到了', reasoning: 'not stored', actions: [] }, 'actual-model') };
  };
  const instance = page();
  instance.ctx = { seasonId: 'wheat' };
  instance.send('你好');
  await new Promise(resolve => setTimeout(resolve, 20));
  await chatlog.flush();
  assert.equal(seen.ctxKey, 's_wheat');
  assert.equal(db.dump('advisorMessages').length, 2);
  assert.equal(new Set(db.dump('advisorMessages').map(message => message.id)).size, 2);
  assert.ok(db.dump('advisorMessages').some(message => message.id === 'user:' + seen.reqId));
  assert.ok(db.dump('advisorMessages').some(message => message.id === 'ai:' + seen.reqId));
  assert.ok(!JSON.stringify(memory).includes('not stored'));
  instance.onUnload();
});
test('page exit result restores final answer and cards without a second inference', async () => {
  reset();
  await prepare();
  const instance = page();
  const pulled = await chatlog.pull({});
  instance.applyPack(pulled);
  assert.equal(instance.data.msgs.find(message => message.id === 'ai:r1').cards.length, 0);
  await instance.recoverRequests();
  assert.equal(instance.data.msgs.filter(message => message.id === 'ai:r1').length, 1);
  assert.equal(instance.data.msgs.find(message => message.id === 'ai:r1').cards[0].id, 'r1:0');
  await instance.recoverRequests();
  assert.equal(instance.data.msgs.filter(message => message.id === 'ai:r1').length, 1);
  instance._closed = true;
  instance.reply({ reqId: 'r2', status: 'succeeded', reply: '退出后回答', cards: [] }, null, 'r2');
  await chatlog.flush();
  assert.ok(chatlog.load({}).msgs.some(message => message.id === 'ai:r2'));
});
test('offline original question survives restart and retries the exact envelope once', async () => {
  reset();
  const records = createRecords(db);
  const normal = wx.cloud.callFunction;
  let firstInput;
  let retryInput;
  let inferences = 0;
  let offline = true;
  wx.cloud.callFunction = async args => {
    if (offline) {
      if (args.name === 'advisorAgent') firstInput = JSON.parse(JSON.stringify(args.data));
      throw new Error('offline before server');
    }
    if (args.name !== 'advisorAgent') return normal(args);
    inferences += 1;
    retryInput = JSON.parse(JSON.stringify(args.data));
    await records.begin('one', args.data);
    return { result: await records.finish('one', args.data.reqId, { ok: true, reply: '原问题收到了', actions: [] }, 'actual-model') };
  };
  const instance = page();
  instance.ctx = { threadKey: 'offline_test' };
  instance.history = [{ role: 'user', content: '上一个问题' }, { role: 'assistant', content: '上一条回答' }];
  instance.send('明天该干什么');
  await new Promise(resolve => setTimeout(resolve, 20));
  const reqId = firstInput.reqId;
  const original = chatlog.requestInput(instance.ctx, reqId);
  assert.deepEqual(original, firstInput);
  assert.equal(instance.data.msgs.find(message => message.reqId === reqId && message.role === 'ai').status, 'running');
  instance.onUnload();
  store.plots.save({ id: 'later_plot', name: '发送后新增', area: 4 });
  offline = false;
  const resumed = page();
  resumed.ctx = instance.ctx;
  resumed.applyPack(chatlog.load(resumed.ctx));
  assert.ok(!resumed.history.some(message => message.content.includes('网络连接中断')));
  await resumed.queryResult({ currentTarget: { dataset: { req: reqId } } });
  assert.equal(resumed.data.msgs.find(message => message.reqId === reqId && message.role === 'ai').status, 'retryable');
  await Promise.all([resumed.retryOriginal({ currentTarget: { dataset: { req: reqId } } }), resumed.retryOriginal({ currentTarget: { dataset: { req: reqId } } })]);
  assert.deepEqual(retryInput, firstInput);
  assert.equal(inferences, 1);
  assert.equal(resumed.data.msgs.filter(message => message.id === 'user:' + reqId).length, 1);
  assert.equal(resumed.data.msgs.filter(message => message.id === 'ai:' + reqId).length, 1);
  await chatlog.recover(resumed.ctx);
  assert.deepEqual(chatlog.requestInput(resumed.ctx, reqId), original);
  await chat.retryRequest(reqId, resumed.ctx);
  assert.equal(inferences, 1);
  resumed.reply({ status: 'running', reply: '迟到的处理中', cards: [] }, null, reqId);
  assert.equal(resumed.data.msgs.filter(message => message.reqId === reqId && message.role === 'ai').length, 1);
  assert.equal(resumed.data.msgs.find(message => message.id === 'ai:' + reqId).text, '原问题收到了');
  resumed.onUnload();
});
test('retry checks server first and never invokes a running, final, or deleted request again', async () => {
  reset();
  const records = createRecords(db);
  const normal = wx.cloud.callFunction;
  let inferences = 0;
  let loseReply = true;
  wx.cloud.callFunction = async args => {
    if (args.name !== 'advisorAgent') return normal(args);
    inferences += 1;
    await records.begin('one', args.data);
    if (loseReply) throw new Error('lost acknowledgement after admission');
    return { result: await records.finish('one', args.data.reqId, { ok: true, reply: '完成', actions: [] }, 'actual-model') };
  };
  const ctx = { threadKey: 'admitted_test' };
  chatlog.save(ctx, { msgs: [{ id: 'user:admitted', role: 'me', reqId: 'admitted', text: '问题' }] });
  assert.equal((await chat.ask('问题', ctx, null, [], 'admitted')).status, 'running');
  assert.equal((await chat.retryRequest('admitted', ctx)).status, 'running');
  assert.equal(inferences, 1);
  loseReply = false;
  await records.finish('one', 'admitted', { ok: true, reply: '云端已完成', actions: [] }, 'actual-model');
  assert.equal((await chat.retryRequest('admitted', ctx)).reply, '云端已完成');
  assert.equal(inferences, 1);
  await chatlog.deleteThread(ctx);
  await assert.rejects(chat.retryRequest('admitted', ctx), /thread_deleted/);
  assert.equal(inferences, 1);
});
test('image retries never persist base64 and require reselection when the server received nothing', async () => {
  reset();
  const normal = wx.cloud.callFunction;
  wx.cloud.callFunction = async args => {
    if (args.name === 'advisorAgent') throw new Error('offline');
    return normal(args);
  };
  const ctx = { threadKey: 'image_test' };
  chatlog.save(ctx, { msgs: [{ id: 'user:image_req', role: 'me', reqId: 'image_req', kind: 'image', text: '查看图片' }] });
  await chat.askImage('查看图片', 'private_image_base64', ctx, 'image_req');
  assert.ok(!JSON.stringify(memory).includes('private_image_base64'));
  assert.equal(chatlog.requestInput(ctx, 'image_req'), null);
  await assert.rejects(chat.retryRequest('image_req', ctx), /original_image_required/);
});
test('homepage never sends the question or image to a cloud version without plot scope', async () => {
  reset();
  const seen = [];
  wx.cloud.callFunction = async ({ data }) => { seen.push(data); return { result: { ok: false, reason: 'badargs' } }; };
  const ctx = { homeConversation: true, threadKey: 'home-advisor' };
  const text = await chat.ask('不发给旧版函数', ctx, null, [], 'home-offline');
  assert.equal(text.reason, 'home_scope_unavailable');
  assert.equal(text.status, 'retryable');
  const image = await chat.askImage('不发给旧版函数', 'aW1hZ2U=', ctx, 'home-image');
  assert.equal(image.reason, 'home_scope_unavailable');
  assert.equal(image.status, 'needs_image');
  assert.deepEqual(seen, [{ action: 'capabilities' }, { action: 'capabilities' }]);
  assert.equal(chatlog.requestInput(ctx, 'home-image'), null);
  assert.equal(chatlog.requestInput(ctx, 'home-offline').message, '不发给旧版函数');
});

test('an unsent homepage question can be retried with the same request after the server is ready', async () => {
  reset();
  const normal = wx.cloud.callFunction;
  const records = createRecords(db);
  const ctx = { homeConversation: true, threadKey: 'home-advisor' };
  const reqId = 'home-upgrade-retry';
  const inference = [];
  let ready = false;
  wx.cloud.callFunction = async args => {
    if (args.name !== 'advisorAgent') return normal(args);
    if (args.data.action === 'capabilities') return { result: ready ? { ok: true, homeScopeVersion: 1 } : { ok: false, reason: 'badargs' } };
    inference.push(args.data);
    const home = await require('../../cloudfunctions/advisorAgent/home-scope').resolveHomeScope(db, 'one', args.data.message, args.data.context);
    await records.begin('one', args.data, [], home);
    return { result: await records.finish('one', args.data.reqId, { ok: true, reply: '暂无地块' }, 'fixture') };
  };
  const first = await chat.ask('查看我的地块', ctx, null, [], reqId);
  assert.equal(first.status, 'retryable');
  const original = chatlog.requestInput(ctx, reqId);
  assert.equal(inference.length, 0);
  ready = true;
  const retried = await chat.retryRequest(reqId, ctx);
  assert.equal(retried.status, 'succeeded');
  assert.equal(retried.effectiveScope.scopeType, 'allPlots');
  assert.deepEqual(inference, [original]);
  assert.equal((await chat.retryRequest(reqId, ctx)).status, 'succeeded');
  assert.equal(inference.length, 1);
});

test('homepage sends one scoped request after the handshake and drops unscoped successes', async () => {
  reset();
  const ctx = { homeConversation: true, threadKey: 'home-advisor' };
  const seen = [];
  wx.cloud.callFunction = async ({ data }) => {
    seen.push(data);
    if (data.action === 'capabilities') return { result: { ok: true, homeScopeVersion: 1 } };
    return { result: { ok: true, reqId: data.reqId, status: 'succeeded', reply: '范围未核实', actions: [] } };
  };
  const reply = await chat.ask('有哪些地块', ctx, null, [], 'home-msg');
  assert.equal(reply.reason, 'home_scope_unavailable');
  assert.equal(seen.at(-1).context.homeConversation, true);
  assert.equal(seen.at(-1).reqId, 'home-msg');
  assert.notEqual(reply.reply, '范围未核实');
  const calls = seen.length;
  await chat.ask('换一个问题', ctx, null, [], 'home-after-rollback');
  assert.deepEqual(seen[calls], { action: 'capabilities' });
});
test('retry cannot cross accounts while waiting for server query', async () => {
  reset();
  const ctx = { threadKey: 'switch_test' };
  wx.cloud.callFunction = async () => { throw new Error('offline'); };
  await chat.ask('问题', ctx, null, [], 'switch_req');
  let inferences = 0;
  wx.cloud.callFunction = async args => {
    if (args.name === 'advisorAgent') inferences += 1;
    memory.guyuji_openid = 'two';
    return { result: { ok: true, request: null } };
  };
  await assert.rejects(chat.retryRequest('switch_req', ctx), /account_changed/);
  assert.equal(inferences, 0);
  assert.equal(chatlog.requestInput(ctx, 'switch_req'), null);
});
test('crash before pending bubble renders restores a query entry and only-save never invokes model', async () => {
  reset();
  const ctx = { threadKey: 'crash_test' };
  const normal = wx.cloud.callFunction;
  let inferences = 0;
  wx.cloud.callFunction = async args => {
    if (args.name === 'advisorAgent') { inferences += 1; throw new Error('offline'); }
    return normal(args);
  };
  chatlog.save(ctx, { msgs: [{ id: 'user:crash_req', role: 'me', reqId: 'crash_req', text: '问题' }] });
  await chat.ask('问题', ctx, null, [], 'crash_req');
  const instance = page();
  instance.ctx = ctx;
  instance.applyPack(chatlog.load(ctx));
  assert.ok(instance.data.msgs.some(message => message.id === 'pending:crash_req' && message.status === 'running'));
  await instance.retrySync();
  assert.equal(inferences, 1);
  assert.equal(db.dump('advisorRequests').length, 0);
  instance.onUnload();
});

test('expired read-only task resumes the exact original input with pending interaction', async () => {
  reset();
  const records = createRecords(db), normal = wx.cloud.callFunction;
  const context = { threadKey: 'resume_readonly_ui', currentSeasonId: 'season', plotId: 'plot' };
  const reqId = 'resume-readonly-ui';
  const pendingInteraction = require('../../cloudfunctions/advisorAgent/task-flow').interaction({ kind: 'clarify', slot: 'operation' });
  const input = { reqId, ctxKey: context.threadKey, message: '请只读核对账本和种植季，不修改任何记录', context: { currentSeasonId: 'season', plotId: 'plot' }, history: [], pendingInteraction, source: 'test', expectedOpenid: 'one' };
  chatlog.trackRequest(context, reqId, 'test', input);
  await records.begin('one', input);
  await records.checkpoint('one', reqId, { version: 'mas-harness-mvp/1', readOnly: true, status: 'running' }, 1);
  const stored = db.dump('advisorRequests').find(row => row.reqId === reqId);
  await db.collection('advisorRequests').doc(stored._id).update({ data: { deadlineAt: 1 } });
  let resumeInput, inferences = 0;
  wx.cloud.callFunction = async args => {
    if (args.name !== 'advisorAgent') return normal(args);
    inferences += 1;
    resumeInput = JSON.parse(JSON.stringify(args.data));
    const admitted = await records.begin('one', args.data);
    assert.equal(admitted.started, true);
    assert.equal(admitted.record.executionGeneration, 2);
    return { result: await records.finish('one', reqId, { ok: true, reply: '续跑完成', actions: [] }, 'actual-model', undefined, 2) };
  };
  const instance = page();
  instance.ctx = context;
  await instance.queryResult({ currentTarget: { dataset: { req: reqId } } });
  assert.equal(instance.data.msgs.find(message => message.reqId === reqId).status, 'retryable');
  await instance.retryOriginal({ currentTarget: { dataset: { req: reqId } } });
  assert.equal(inferences, 1);
  assert.deepEqual(resumeInput, { ...input, resume: true });
  assert.deepEqual(resumeInput.pendingInteraction, pendingInteraction);
  assert.equal(instance.data.msgs.find(message => message.id === 'ai:' + reqId).text, '续跑完成');
  instance.onUnload();
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createDatabase, createAuthenticatedService } = require('./ai-records-db');
const { resolveHomeScope } = require('../../cloudfunctions/advisorAgent/home-scope');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');
const scope = require('../../cloudfunctions/advisorAgent/scope');
const taskFlow = require('../../cloudfunctions/advisorAgent/task-flow');
const { transcript } = require('../utils/home-advisor-history');

async function fixture() {
  const db = createDatabase();
  for (const [id, name, owner, deletedAt] of [['east', '东地', 'one'], ['west', '西地', 'one'], ['hidden', '外地', 'other'], ['deleted', '老地', 'one', 1]]) {
    await db.collection('plots').doc(id).set({ data: { name, _openid: owner, ...(deletedAt ? { deletedAt } : {}) } });
  }
  await db.collection('seasons').doc('east-current').set({ data: { _openid: 'one', plotId: 'east', status: 'growing' } });
  await db.collection('seasons').doc('east-past').set({ data: { _openid: 'one', plotId: 'east', status: 'done' } });
  return db;
}

test('home scope includes fallow plots, changes the actual authorized IDs and does not guess', async () => {
  const db = await fixture();
  const ask = (message, previous = {}, pending) => resolveHomeScope(db, 'one', message, previous, pending);
  const all = await ask('什么情况');
  assert.deepEqual(all.range.filter.plotIds, ['east', 'west']);
  assert.deepEqual(all.range.filter.seasonIds, ['east-current', 'east-past']);
  const fallow = await ask('西地怎么样');
  assert.deepEqual(fallow.range.filter, { plotId: 'west', plotIds: ['west'], seasonIds: [] });
  assert.equal((await ask('接下来呢', fallow.effectiveScope)).effectiveScope.plotId, 'west');
  assert.equal((await ask('看全部地块', fallow.effectiveScope)).effectiveScope.plotId, '');
  for (const message of ['东地和西地', '不要看东地', '只看外地', '切换到老地']) {
    const ambiguous = await ask(message, fallow.effectiveScope);
    assert.equal(ambiguous.clarification, true);
    assert.equal(ambiguous.effectiveScope.plotId, 'west');
    assert.ok(ambiguous.options.every(item => ['east', 'west'].includes(item.value)));
  }
  await db.collection('plots').doc('east2').set({ data: { _openid: 'one', name: '东地' } });
  const ambiguous = await ask('东地');
  assert.equal(ambiguous.clarification, true);
  assert.equal(new Set(ambiguous.options.map(item => item.label)).size, 2);
  const candidate = ambiguous.options.find(item => item.value === 'east2');
  assert.equal((await ask(candidate.label, {}, { slot: 'plot', selectedOption: candidate.value })).effectiveScope.plotId, 'east2');
  assert.equal((await ask('东地', {}, { slot: 'plot', selectedOption: 'east2' })).effectiveScope.plotId, 'east2');
  await db.collection('plots').doc('large-east').set({ data: { _openid: 'one', name: '大东地' } });
  assert.equal((await ask('大东地怎么样')).effectiveScope.plotId, 'large-east');
  assert.equal((await ask('对比大东地和东地')).clarification, true);
});

test('admission persists the authoritative scope on the reply and same-request lookup keeps it', async () => {
  const db = await fixture();
  const records = createRecords(db);
  const service = createAuthenticatedService(db);
  const event = { reqId: 'request-home', ctxKey: 'home-advisor', message: '西地怎么样', context: { homeConversation: true } };
  const home = await resolveHomeScope(db, 'one', event.message, event.context);
  const admitted = await records.begin('one', event, [], home);
  const reply = await records.finish('one', admitted.reqId, { ok: true, reply: '没有当前季', interaction: { kind: 'answer' }, suggestions: ['看这块地的天气'] }, 'test');
  const messages = await service.dispatch('one', { action: 'getMessages', threadKey: event.ctxKey });
  assert.equal(messages.items.find(message => message.role === 'assistant').effectiveScope.plotId, 'west');
  assert.equal(reply.effectiveScope.scopeDigest, admitted.record.scopeDigest);
  const lookup = await records.begin('one', event, [], await resolveHomeScope(db, 'one', '看全部地块', event.context));
  assert.equal(lookup.started, false);
  assert.equal(lookup.result.effectiveScope.plotId, 'west');
});

test('reloading and late recovery inject only the current contiguous text scope', () => {
  const turn = (reqId, at, scopeDigest, options = {}) => [
    { reqId, at, role: 'me', kind: options.kind, text: reqId },
    { reqId, at: options.finishedAt || at + 1, role: 'ai', status: 'succeeded', effectiveScope: { scopeDigest }, text: reqId + ' reply' }
  ];
  const messages = [...turn('all', 1, 'all'), ...turn('early', 3, 'late-only', { finishedAt: 30 }), ...turn('east', 5, 'east'), ...turn('picture', 7, 'east', { kind: 'image' }), ...turn('followup', 9, 'east')].sort((left, right) => left.at - right.at);
  const result = transcript(messages);
  assert.equal(result.effectiveScope.scopeDigest, 'east');
  assert.equal(result.latestRequest, 'followup');
  assert.deepEqual(result.history.map(item => item.content), ['east', 'east reply', 'followup', 'followup reply']);
  assert.deepEqual(transcript([...messages, ...turn('reset', 31, 'all')]).history.map(item => item.content), ['reset', 'reset reply']);
});

test('plot-only debts use the same share scope as the booked amount, including fallow', () => {
  const cost = { dir: 'out', allocationKind: 'plot', totalCents: 10000, settlement: { state: 'partial' }, settlements: [{ amountCents: 2500 }], allocationLedger: [
    { plotId: 'east', seasonId: 'east-current', amountCents: 6000, attributionState: 'active' },
    { plotId: 'west', seasonId: null, amountCents: 4000, attributionState: 'active' }
  ] };
  const range = scope.normalize({ ledgerRange: { filter: { plotIds: ['west'], seasonIds: [] } } });
  assert.equal(scope.matches(cost, range, [], []), true);
  assert.equal(scope.amount(cost, range, []), 40);
  assert.equal(scope.scopedRemaining(cost, range, []), 3000);
});

test('home cost waits for a direction and an explicit season even with one candidate', async () => {
  const calls = [];
  const impl = async (_, name, args) => {
    calls.push({ name, args });
    if (name === 'query_seasons') return [{ seasonId: 'east-current', status: 'growing', plot: '东地', area: 12 }];
    return { drafted: true };
  };
  const today = '2026-11-21', context = { homeConversation: true };
  const first = await taskFlow.attempt({ message: '500', context, pendingInteraction: { kind: 'clarify', slot: 'kind', options: [{ label: '记收入', value: 'in' }, { label: '记支出', value: 'out' }] } }, 'one', impl, today);
  assert.equal(first.interaction.draft.amount, 500);
  assert.equal(first.interaction.slot, 'kind');
  const next = await taskFlow.attempt({ message: '记收入', context, pendingInteraction: { ...first.interaction, selectedOption: 'in' } }, 'one', impl, today);
  assert.equal(next.interaction.slot, 'season');
  assert.equal(calls.some(call => call.name.startsWith('draft_')), false);
  await taskFlow.attempt({ message: '东地', context: { ...context, plotId: 'east' }, pendingInteraction: next.interaction }, 'one', impl, today);
  assert.equal(calls.at(-1).args.dir, 'in');
  assert.equal(calls.at(-1).args.amount, 500);
});

test('convert suggestion to a task requires explicit owned plot, title and non-past date before drafting', async () => {
  const db = await fixture(), today = '2026-11-21';
  const all = await resolveHomeScope(db, 'one', '', {});
  const east = await resolveHomeScope(db, 'one', '东地', {});
  const west = await resolveHomeScope(db, 'one', '西地', {});
  const calls = [];
  const impl = async (owner, name, args, drafts) => { calls.push({ owner, name, args }); drafts.push({ type: 'task.create', ...args }); return { drafted: true }; };
  const ask = (message, home, pendingInteraction) => taskFlow.attempt({ message, context: home.context, pendingInteraction }, 'one', impl, today);
  const initial = { kind: 'clarify', intent: 'task_create' };
  assert.equal((await ask('转为待办', all, initial)).interaction.slot, 'plot');
  assert.equal((await ask('转为待办', west, initial)).interaction.kind, 'error');
  const title = await ask('转为待办', east, initial);
  assert.equal(title.interaction.slot, 'task_title');
  assert.equal((await ask('明天', east, title.interaction)).interaction.slot, 'task_title');
  const date = await ask('巡田', east, title.interaction);
  assert.equal(date.interaction.slot, 'task_date');
  for (const invalid of ['2026-02-31', '2026-11-20', '下周有空']) assert.equal((await ask(invalid, east, date.interaction)).interaction.slot, 'task_date');
  assert.equal(calls.length, 0);
  const drafted = await ask('明天', east, date.interaction);
  assert.deepEqual(calls, [{ owner: 'one', name: 'draft_task', args: { seasonId: 'east-current', title: '巡田', date: '2026-11-22' } }]);
  assert.equal(drafted.interaction.kind, 'draft');
  assert.equal(drafted.actions.length, 1);
  assert.equal(db.dump('tasks').length, 0);
});

test('home agronomy questions are not silently converted into logging or bookkeeping drafts', async () => {
  for (const message of ['东地明天能不能打药', '西地现在适合施肥吗', '东地怎么浇水']) {
    const event = { message, context: { homeConversation: true } };
    assert.equal(taskFlow.route(event), 'agronomist');
    assert.equal(await taskFlow.attempt(event, 'one', () => assert.fail('advice must not draft'), '2026-11-21'), null);
  }
});

test('home draft intake defers detailed amounts and does not replace invalid or future farm dates with today', async () => {
  const context = { homeConversation: true, plotId: 'east' };
  const noDraft = () => assert.fail('these requests must not use the simple deterministic draft path');
  for (const message of ['今天干了啥活', '东地今天施肥两袋', '东地按地块记支出100元', '东地记下每亩20元']) {
    assert.equal(await taskFlow.attempt({ message, context }, 'one', noDraft, '2026-11-21'), null);
  }
  for (const message of ['明天东地巡田', '2026-02-31东地巡田']) {
    const result = await taskFlow.attempt({ message, context, pendingInteraction: { kind: 'clarify', intent: 'log_create' } }, 'one', noDraft, '2026-11-21');
    assert.equal(result.interaction.kind, 'error');
    assert.equal(result.actions.length, 0);
  }
});

test('home advisor cloud entry persists scope and drives opt-in task slots without invoking a model', async () => {
  const db = await fixture();
  const owner = 'one', sessionToken = createHash('sha256').update(owner).digest('hex');
  const service = createAuthenticatedService(db);
  await service.dispatch(owner, { action: 'getThreads' });
  const filename = require.resolve('../../cloudfunctions/advisorAgent/index');
  const requireFrom = createRequire(filename);
  const exported = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports: exported, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => db, getWXContext: () => ({ OPENID: owner }) } : requireFrom(name), setTimeout, clearTimeout, process, Buffer, console }, { filename });
  assert.equal((await exported.main({ action: 'capabilities' })).reason, 'noauth');
  assert.equal((await exported.main({ action: 'capabilities', expectedOpenid: owner, sessionToken })).homeScopeVersion, 1);
  assert.equal(db.dump('advisorRequests').length, 0);
  const ask = (reqId, message, scope = {}, pendingInteraction) => exported.main({ reqId, ctxKey: 'home-advisor', message, expectedOpenid: owner, sessionToken, context: { homeConversation: true, plotId: scope.plotId || '', scopeDigest: scope.scopeDigest || '' }, pendingInteraction });
  const start = await ask('task-start', '转为待办', {}, { kind: 'clarify', intent: 'task_create' });
  assert.equal(start.effectiveScope.scopeType, 'allPlots');
  assert.equal(start.interaction.slot, 'plot');
  const plot = await ask('task-plot', '东地', start.effectiveScope, { ...start.interaction, selectedOption: 'east' });
  assert.equal(plot.effectiveScope.plotId, 'east');
  assert.equal(plot.interaction.slot, 'task_title');
  const title = await ask('task-title', '查看田间积水', plot.effectiveScope, plot.interaction);
  assert.equal(title.interaction.slot, 'task_date');
  const last = await ask('task-day', '明天', title.effectiveScope, title.interaction);
  assert.equal(last.actions[0].type, 'task.create');
  assert.equal(last.actions[0].seasonId, 'east-current');
  assert.equal(last.actions[0].title, '查看田间积水');
  assert.equal(db.dump('tasks').length, 0);
  assert.equal((await ask('task-day', '明天', title.effectiveScope, title.interaction)).actions[0].actionId, last.actions[0].actionId);
  const logInput = await ask('log-cost-start', '今天巡田，花了80元运费', {}, { kind: 'clarify', intent: 'log_create' });
  assert.equal(logInput.interaction.slot, 'season');
  const canceled = await ask('log-cost-cancel', '取消', logInput.effectiveScope, logInput.interaction);
  assert.match(canceled.reply, /未保存/);
  assert.equal(canceled.interaction.kind, 'answer');
  assert.equal(canceled.actions.length, 0);
  const candidate = logInput.interaction.options[0];
  const logCost = await ask('log-cost-pick', candidate.label, logInput.effectiveScope, { ...logInput.interaction, selectedOption: candidate.value });
  assert.equal(logCost.actions[0].type, 'log.create');
  assert.equal(logCost.actions[0].cost.cat, 'trans');
  assert.equal(logCost.actions[0].cost.money.amount, 80);
  assert.deepEqual([...logCost.actions[0].log.seasonIds], ['east-current']);
  assert.equal(db.dump('logs').length, 0);
  assert.equal(db.dump('costs').length, 0);
  const change = await ask('select-name-only', '西地', logCost.effectiveScope);
  assert.equal(change.effectiveScope.plotId, 'west');
  assert.equal(change.status, 'succeeded');
  assert.equal(change.actions.length, 0);
  const resetScope = await ask('reset-scope', '看全部地块。', change.effectiveScope, { kind: 'clarify', intent: 'log_create', slot: 'season', draft: { amount: 80 } });
  assert.equal(resetScope.effectiveScope.scopeType, 'allPlots');
  assert.equal(resetScope.actions.length, 0);
  assert.equal(resetScope.interaction.kind, 'answer');
});

test('home model transport sees only the selected plot and its real tool results', async () => {
  const db = await fixture();
  const owner = 'one', sessionToken = createHash('sha256').update(owner).digest('hex');
  await createAuthenticatedService(db).dispatch(owner, { action: 'getThreads' });
  await db.collection('config').doc('advisor_ai_one').set({ data: { apiKey: 'fixture-model-key' } });
  await db.collection('costs').doc('east-cost').set({ data: { _openid: owner, seasonId: 'east-current', amount: 120, dir: 'out', cat: 'agri', date: '2026-11-21' } });
  await db.collection('costs').doc('outside-cost').set({ data: { _openid: owner, seasonId: 'outside', amount: 800, dir: 'out', cat: 'agri', date: '2026-11-21' } });
  const filename = require.resolve('../../cloudfunctions/advisorAgent/index');
  const requireFrom = createRequire(filename), exported = {}, payloads = [];
  const transport = { request(url, options, callback) {
    const request = new EventEmitter();
    request.destroy = error => request.emit('error', error);
    request.write = data => payloads.push(JSON.parse(data));
    request.end = () => queueMicrotask(() => {
      const response = new EventEmitter();
      response.statusCode = 200;
      callback(response);
      const message = payloads.length === 1 ? { role: 'assistant', tool_calls: [{ id: 'summary-call', type: 'function', function: { name: 'query_summary', arguments: '{}' } }] }
        : payloads.length === 2 ? { role: 'assistant', content: '东地已记支出 120 元。' }
        : { role: 'assistant', content: '{"suggestions":["按类别看看支出","有哪些尚未结款","看看当前季记录"]}' };
      response.emit('data', Buffer.from(JSON.stringify({ model: 'fixture', choices: [{ message }] })));
      response.emit('end');
    });
    return request;
  } };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports: exported, require: name => name === 'https' ? transport : name === 'wx-server-sdk' ? { init() {}, database: () => db, getWXContext: () => ({ OPENID: owner }) } : requireFrom(name), setTimeout, clearTimeout, process, Buffer, console }, { filename });
  const result = await exported.main({ reqId: 'r-scope-transport', ctxKey: 'home-advisor', expectedOpenid: owner, sessionToken, message: '只看东地，查询账本支出', context: { homeConversation: true }, history: [{ role: 'assistant', content: 'previous unrelated west reply' }] });
  assert.equal(result.ok, true);
  assert.equal(result.effectiveScope.plotId, 'east');
  assert.equal(result.actions.length, 0);
  assert.equal(result.suggestions.length, 3);
  assert.equal(payloads.length, 3);
  assert.doesNotMatch(JSON.stringify(payloads), /previous unrelated west reply|西地|outside-cost/);
  const tool = JSON.parse(payloads[1].messages.find(message => message.role === 'tool').content);
  assert.equal(tool.expense, 120);
  assert.deepEqual(tool.references.map(item => item.id), ['east-cost']);
});

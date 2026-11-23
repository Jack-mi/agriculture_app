const test = require('node:test');
const assert = require('node:assert/strict');
const suggestions = require('../../cloudfunctions/advisorAgent/suggestions');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');
const { createDatabase } = require('./ai-records-db');
const fs = require('node:fs');
const vm = require('node:vm');
const C = require('../utils/const.js');

function localAdvisor(overrides = {}) {
  const data = Object.assign({
    plots: [{ id: 'east', name: '东大块' }, { id: 'west', name: '西地' }, { id: 'hidden', name: '隐藏地', hidden: true }],
    seasons: [{ id: 'east-now', plotId: 'east', crop: 'wheat', status: 'growing', sowDate: '2026-10-10' }, { id: 'west-now', plotId: 'west', crop: 'corn', status: 'growing', sowDate: '2026-06-01' }, { id: 'east-old', plotId: 'east', crop: 'corn', status: 'done', sowDate: '2025-06-01' }, { id: 'hidden-now', plotId: 'hidden', crop: 'wheat', status: 'growing' }],
    logs: [{ id: 'latest', seasonId: 'east-now', date: '2026-11-20', ops: ['施肥'] }],
    tasks: [{ id: 'west-task', seasonId: 'west-now', plotId: 'west', title: '检查玉米苗', status: 'open' }], costs: []
  }, overrides);
  const store = {
    plots: { all: () => data.plots, get: id => data.plots.find(record => record.id === id) },
    seasons: {
      all: () => data.seasons.filter(record => !record.deletedAt),
      get: id => data.seasons.find(record => record.id === id && !record.deletedAt),
      growing: () => data.seasons.filter(record => record.status === 'growing' && !record.deletedAt),
      current: id => data.seasons.find(record => record.plotId === id && record.status === 'growing' && !record.deletedAt),
      byPlot: id => data.seasons.filter(record => record.plotId === id && !record.deletedAt)
    },
    logs: { bySeason: id => data.logs.filter(record => record.seasonId === id && !record.deletedAt).sort((first, second) => second.date.localeCompare(first.date)) },
    tasks: { get: id => data.tasks.find(record => record.id === id), open: () => data.tasks.filter(record => record.status === 'open' && !record.deletedAt) },
    costs: {
      all: filter => data.costs.filter(record => !record.deletedAt && (!filter || filter(record))),
      allocOf: record => record.allocations || [],
      allocationPlotId: allocation => allocation.plotId || store.seasons.get(allocation.seasonId)?.plotId
    },
    allocTotal: record => (record.allocations || []).reduce((total, allocation) => total + allocation.amount, 0),
    dirOf: record => record.dir || 'out', isDebtOpen: record => record.settlement?.state === 'unpaid',
    accounts: { name: () => { throw new Error('Unexpected account lookup'); } }
  };
  function load(name, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(require.resolve('../utils/' + name + '.js'), 'utf8'), {
      module, exports: module.exports, require: path => dependencies[path] || {},
      wx: { getStorageSync: () => '', request: () => { throw new Error('Unexpected network'); } }
    });
    return module.exports;
  }
  const ledger = load('ledger-range', { './store.js': store, './const.js': C });
  const chat = load('chat', { './store.js': store, './const.js': C, './util.js': { today: () => '2026-11-23' }, './business-domain.js': { AI_COMMAND_SCHEMAS: {} }, './ledger-range.js': ledger });
  const runtime = load('advisor-runtime', { './chat.js': chat, './store.js': store, './advisor-entry.js': { contextLabel: () => '当前范围' }, './md.js': { mdNodes: text => text }, './chatlog.js': { flush: async () => {} }, './activity.js': { record() {} } });
  return { data, chat, runtime, ledger };
}

function localQuestions(chat, context) {
  const questions = Array.from(chat.chipsFor(context));
  assert.equal(questions.length, 3);
  assert.equal(new Set(questions).size, 3);
  return questions;
}

test('本地候选绑定当前作物播种日和真实农事，不把缺测天气或预测阶段当事实', () => {
  const { chat, data } = localAdvisor();
  const questions = localQuestions(chat, { plotId: 'east' });
  assert.match(questions[0], /东大块本季小麦.*2026-10-10播种/);
  assert.match(questions[1], /2026-11-20.*施肥/);
  assert.match(questions[2], /东大块本季小麦投入/);
  assert.doesNotMatch(questions.join(''), /西地|玉米|下雨|降雨|拔节|提醒我/);
  data.logs.push({ seasonId: 'east-now', date: '2026-11-22', ops: ['删除打药'], deletedAt: 1 }, { seasonId: 'east-now', date: '2026-11-22', ops: ['隐藏打药'], hidden: true }, { seasonId: 'west-now', date: '2026-11-22', ops: ['西地打药'] }, { seasonId: 'east-now', date: '2026-11-24', ops: ['未来打药'] });
  assert.deepEqual(localQuestions(chat, { plotId: 'east' }), questions);
  data.seasons[0].sowDate = '';
  data.logs = [];
  const incomplete = localQuestions(chat, { seasonId: 'east-now' });
  assert.match(incomplete[0], /播种日.*补齐/);
  assert.match(incomplete[1], /农事日期和内容.*补齐/);
});

test('allPlots忽略残留ID且只点名可见在种地块的真实未完成任务', () => {
  const { chat, data } = localAdvisor();
  data.tasks.unshift({ seasonId: 'hidden-now', title: '隐藏任务', status: 'open' }, { seasonId: 'east-now', title: '已完成任务', status: 'done' }, { seasonId: 'east-now', title: '已删除任务', status: 'open', deletedAt: 1 }, { seasonId: 'east-now', title: '隐藏待办', status: 'open', hidden: true }, { seasonId: 'missing', title: '孤立任务', status: 'open' }, { seasonId: 'east-now', plotId: 'west', title: '错配任务', status: 'open' });
  const questions = localQuestions(chat, { scopeType: 'allPlots', plotId: 'east', seasonId: 'east-old', taskId: 'missing' });
  assert.match(questions[0], /比较在种地块/);
  assert.match(questions[1], /西地.*检查玉米苗/);
  assert.match(questions[2], /全部地块本月投入/);
  assert.doesNotMatch(questions.join(''), /隐藏|已完成|已删除|孤立|错配|东大块/);
  data.tasks = [];
  assert.doesNotMatch(localQuestions(chat, { scopeType: 'allPlots' }).join(''), /待办|检查玉米苗/);
});

test('目标缺失错配不跨地，明确往季不替换成当前季', () => {
  const { chat } = localAdvisor();
  for (const context of [{ plotId: 'east', seasonId: 'west-now' }, { plotId: 'missing' }, { seasonId: 'missing' }, { plotId: 'hidden' }, { taskId: 'missing' }, { plotId: 'east', taskId: 'west-task' }]) {
    assert.doesNotMatch(localQuestions(chat, context).join(''), /东大块|西地|小麦|玉米|检查玉米苗/);
  }
  const past = localQuestions(chat, { plotId: 'east', seasonId: 'east-old' });
  assert.match(past[0], /东大块往季玉米.*2025-06-01.*复盘/);
  assert.ok(past.every(question => question.includes('往季')));
  assert.doesNotMatch(past.join(''), /本季|小麦|2026-11-20/);
  const task = localQuestions(chat, { taskId: 'west-task' });
  assert.ok(task.every(question => question.includes('西地的「检查玉米苗」')));
  assert.match(task[1], /核对.*天气窗口/);
});

test('空地块与休耕明确补资料，首页快捷入口不改结构', () => {
  const empty = localAdvisor({ plots: [], seasons: [], tasks: [], logs: [] });
  assert.deepEqual(localQuestions(empty.chat, {}), ['第一块地需要补齐哪些位置资料', '记录作物和播种日需要哪些信息', '第一条农事需要记哪些内容']);
  const idle = localAdvisor({ seasons: [], tasks: [], logs: [] });
  assert.match(localQuestions(idle.chat, { plotId: 'east' })[1], /东大块的位置.*补齐/);
  const { chat } = localAdvisor();
  assert.deepEqual(localQuestions(chat, { homeConversation: true, scopeType: 'allPlots' }), ['这几块地怎么管', '记今天的活', '东大块这季花了多少']);
});

test('账本沿用normalize rows title，保持时间分类未知结款和种植季筛选', () => {
  const { chat, ledger } = localAdvisor({ costs: [
    { date: '2025-08-01', cat: 'agri', settlement: { state: 'unknown' }, allocations: [{ seasonId: 'east-old', amount: 50 }] },
    { date: '2025-08-01', cat: 'agri', settlement: { state: 'unpaid' }, allocations: [{ seasonId: 'west-now', amount: 50 }] },
    { date: '2026-11-01', cat: 'agri', settlement: { state: 'unpaid' }, allocations: [{ seasonId: 'east-old', amount: 50 }] },
    { date: '2025-08-01', cat: 'mach', settlement: { state: 'unpaid' }, allocations: [{ seasonId: 'east-old', amount: 50 }] },
    { date: '2025-08-01', cat: 'agri', deletedAt: 1, settlement: { state: 'unpaid' }, allocations: [{ seasonId: 'east-old', amount: 50 }] }
  ] });
  const range = { filter: { plotId: 'east', seasonId: 'east-old', from: '2025-07-01', to: '2025-09-01', cats: ['agri'] } };
  const questions = localQuestions(chat, { plotId: 'west', seasonId: 'west-now', ledgerRange: range });
  assert.equal(ledger.rows(range).length, 1);
  assert.ok(questions.every(question => question.startsWith(ledger.title(range))));
  assert.match(questions[1], /结款情况需要核对/);
  assert.doesNotMatch(questions.join(''), /本月|西地|未结款记录/);
  assert.deepEqual(localQuestions(chat, { rangeSnapshot: { range }, plotId: 'west' }), questions);
  const unpaid = localQuestions(chat, { ledgerRange: { filter: { seasonId: 'west-now', onlyDebt: true } } });
  assert.match(unpaid[1], /西地.*未结款.*先处理/);
  const none = localQuestions(chat, { ledgerRange: { filter: { seasonIds: [], cats: ['agri'] } } });
  assert.match(none[2], /第一笔账.*补齐/);
  assert.doesNotMatch(localQuestions(chat, { ledgerRange: { filter: { plotId: 'east', seasonId: 'west-now' } } }).join(''), /东大块|西地/);
});

test('账本裸ID保留往季，明确seasonId优先于currentSeasonId', () => {
  const { chat } = localAdvisor({ costs: [
    { date: '2025-08-01', settlement: { state: 'unpaid' }, allocations: [{ seasonId: 'east-old', amount: 50 }] }
  ] });
  const expected = localQuestions(chat, { ledgerRange: { filter: { plotId: 'east', seasonId: 'east-old' } } });
  const past = localQuestions(chat, { scopeType: 'ledger', plotId: 'east', seasonId: 'east-old', currentSeasonId: 'east-now' });
  assert.deepEqual(past, expected);
  assert.match(past[0], /^东大块 · 往季 · 2025-06-01/);
  assert.match(past[1], /未结款/);
  assert.doesNotMatch(past.join(''), /小麦|西地/);
  assert.deepEqual(localQuestions(chat, { scopeType: 'ledger', plotId: 'east', currentSeasonId: 'east-old' }), expected);
});

test('账本裸plotId只限定地块，不自动补当前种植季', () => {
  const { chat } = localAdvisor({ costs: [
    { date: '2025-08-01', settlement: { state: 'unpaid' }, allocations: [{ seasonId: 'east-old', amount: 50 }] },
    { date: '2026-11-01', settlement: { state: 'unknown' }, allocations: [{ seasonId: 'west-now', amount: 50 }] }
  ] });
  const questions = localQuestions(chat, { scopeType: 'ledger', plotId: 'east' });
  assert.deepEqual(questions, localQuestions(chat, { ledgerRange: { filter: { plotId: 'east' } } }));
  assert.match(questions[0], /东大块/);
  assert.match(questions[1], /未结款/);
  assert.doesNotMatch(questions.join(''), /小麦|西地|结款情况需要核对/);
});

test('账本裸ID缺失隐藏删除或错配沿用范围缺失提示', () => {
  const { chat, data } = localAdvisor();
  data.seasons.find(season => season.id === 'east-old').hidden = true;
  data.plots.push({ id: 'deleted', name: '删除地', deletedAt: 1 });
  data.seasons.push({ id: 'deleted-season', plotId: 'east', deletedAt: 1 });
  const missing = ['如何确认当前所选地块和种植季', '当前范围缺少哪些地块资料', '如何补齐当前范围的第一条农事'];
  for (const context of [{ plotId: 'missing' }, { seasonId: 'missing' }, { currentSeasonId: 'missing' }, { plotId: 'hidden' }, { seasonId: 'hidden-now' }, { seasonId: 'east-old' }, { plotId: 'deleted' }, { seasonId: 'deleted-season' }, { plotId: 'east', seasonId: 'west-now' }]) {
    assert.deepEqual(localQuestions(chat, { scopeType: 'ledger', ...context }), missing);
  }
});

test('账本明确range和snapshot优先，空明确范围不混入裸ID', () => {
  const { chat } = localAdvisor();
  const range = { filter: { plotId: 'east', seasonId: 'east-old' } };
  const snapshot = { range: { filter: { plotId: 'west', seasonId: 'west-now' } } };
  const stale = { scopeType: 'ledger', plotId: 'missing', seasonId: 'missing', currentSeasonId: 'missing' };
  for (const [context, expectedRange] of [[{ ledgerRange: range, rangeSnapshot: snapshot }, range], [{ rangeSnapshot: { range } }, range], [{ ledgerRange: {}, rangeSnapshot: snapshot }, {}], [{ rangeSnapshot: { range: {} } }, {}]]) {
    assert.deepEqual(localQuestions(chat, { ...stale, ...context }), localQuestions(chat, { ledgerRange: expectedRange }));
  }
  assert.deepEqual(localQuestions(chat, { scopeType: 'ledger' }), localQuestions(chat, { ledgerRange: {} }));
});

test('欢迎候选和plotExamples chips保持原点击原文，模型追问不被本地候选覆盖', () => {
  const { chat, runtime } = localAdvisor();
  for (const context of [{ scopeType: 'ledger', ledgerRange: { filter: { seasonId: 'east-old' } } }, { sourcePage: 'plot-detail', plotId: 'east' }]) {
    const page = { ctx: context, data: { sending: false, msgs: [] }, setData(update) { Object.assign(this.data, update); } };
    runtime.setHello.call(page);
    const prompts = Array.from(page.data.msgs[0].prompts);
    assert.deepEqual(prompts, localQuestions(chat, context));
    let sent, draft;
    page.send = text => { sent = text; };
    page.saveDraft = () => { draft = page.data.text; };
    runtime.tapPrompt.call(page, { currentTarget: { dataset: { t: prompts[0] } } });
    if (context.sourcePage === 'plot-detail') {
      assert.equal(draft, prompts[0]);
      assert.equal(sent, undefined);
      runtime.tapChip.call(page, { currentTarget: { dataset: { t: draft } } });
    }
    assert.equal(sent, prompts[0]);
  }
  const page = { ctx: { plotId: 'east' }, _account: '', data: { msgs: [] }, cards: {}, setData(update) { Object.assign(this.data, update); }, stopThinkTimer() {}, stopProgressPoll() {}, push(message) { this.data.msgs.push(message); }, persist() {}, updateSync() {} };
  const actual = ['模型真实追问一', '模型真实追问二', '模型真实追问三'];
  runtime.reply.call(page, { status: 'succeeded', reply: '本轮回答', suggestions: actual }, null, 'request');
  assert.deepEqual(page.data.msgs[0].prompts, actual);
  const source = fs.readFileSync(require.resolve('../utils/advisor-runtime.js'), 'utf8');
  assert.match(source, /plotExamples: chat\.chipsFor\(this\.ctx\)/);
  assert.match(source, /head, chips: chat\.chipsFor\(this\.ctx\)/);
});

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

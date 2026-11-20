const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createDatabase } = require('./ai-records-db');
test('every provider tool and each expert tool list has a unique function name', () => {
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => ({}) } : nativeRequire(name), console, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.tools={TOOLS,BOOK_TOOLS,LOG_TOOLS,AGRI_TOOLS};', sandbox);
  for (const [name, list] of Object.entries(sandbox.exports.tools)) assert.equal(new Set(list.map(tool => tool.function.name)).size, list.length, name);
});
test('查支出和花了多少钱是只读查询，不进入新增费用追问或草稿', async () => {
  const flow = require('../../cloudfunctions/advisorAgent/task-flow');
  for (const message of ['查当前季支出', '花了多少钱', '查看化肥花费', '统计本月收入']) {
    const calls = [];
    const result = await flow.attempt({message,context:{currentSeasonId:'season'}}, 'owner', async (owner,name) => {calls.push(name);return name==='query_seasons'?[{seasonId:'season',plot:'东地',area:12,status:'growing'}]:[];}, '2026-11-07');
    assert.equal(result,null,message);assert.ok(calls.every(name=>!name.startsWith('draft_')));
  }
});
test('工具已完成的草稿在解释超时后保留同请求，不写业务且注明解释未完成', async () => {
  const db = createDatabase();
  await db.collection('plots').doc('plot').set({ data: { _openid: 'owner', name: '东地', area: 10 } });
  await db.collection('seasons').doc('season').set({ data: { _openid: 'owner', id: 'season', plotId: 'plot', status: 'growing', sowDate: '2026-01-01' } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) };
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? cloud : name === './auth' ? { ...nativeRequire(name), touch: async () => {} } : name === './task-flow' ? { ...nativeRequire(name), attempt: async () => null, route: () => 'orchestrator' } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  const injected = `
  let requestCount=0;
  callDS=async()=>{
    requestCount++;
    if(requestCount>2)throw new Error('timeout');
    return {choices:[{message:{role:'assistant',tool_calls:[{id:'call'+requestCount,function:{name:requestCount===1?'ask_bookkeeper':'draft_cost',arguments:requestCount===1?'{"request":"给当前季拟一笔未付费用"}':'{"seasonIds":["season"],"dir":"out","cat":"agri","sub":"化肥","date":"2026-11-05","mode":"fixed","amount":120,"debt":{"party":"老王"}}'}}]}}]};
  };
  exports.check=()=>sessionContext.run({openid:'owner',event:{context:{currentSeasonId:'season',plotId:'plot'}},references:new Map()},()=>runAgent({message:'处理一下',context:{currentSeasonId:'season',plotId:'plot'}},'owner',{apiKey:'fixture',deadlineAt:Date.now()+10000}));`;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + injected, sandbox, { filename });
  const result = await sandbox.exports.check();
  assert.equal(result.ok, true);
  assert.equal(result.recoveredFrom, 'draft_explanation_timeout');
  assert.equal(result.explanationComplete, false);
  assert.match(result.reply, /解释等待超时/);
  assert.match(result.reply, /尚未保存业务记录/);
  assert.equal(result.actions.length, 1);
  assert.equal(result.actions[0].cost.money.amount, 120);
  assert.equal(result.actions[0].cost.settlement.state, 'unpaid');
  assert.equal(db.dump('costs').length, 0);
  const records = require('../../cloudfunctions/advisorAgent/records').createRecords(db);
  await records.begin('owner', { reqId: 'draft-timeout', ctxKey: 'g', message: '同请求草稿' });
  const saved = await records.finish('owner', 'draft-timeout', result, 'fixture');
  assert.equal(saved.recoveredFrom, 'draft_explanation_timeout');
  assert.equal(saved.explanationComplete, false);
  assert.equal(saved.actions[0].actionId, 'draft-timeout:0');
  assert.equal(db.dump('advisorRequests')[0].result.actions.length, 1);
  assert.equal(db.dump('costs').length, 0);
  await records.begin('owner', { reqId: 'deleted-draft-timeout', ctxKey: 'deleted', message: '删除前请求' });
  const deletedRequest = db.dump('advisorRequests').find(record => record.reqId === 'deleted-draft-timeout');
  await db.collection('advisorThreads').doc(deletedRequest.threadKey ? require('../../cloudfunctions/advisorAgent/records').key('owner', deletedRequest.threadKey) : '').update({ data: { deletedAt: Date.now() } });
  const late = await records.finish('owner', 'deleted-draft-timeout', result, 'fixture');
  assert.equal(late.ok, false);
  assert.equal(late.status, 'deleted');
  assert.equal(db.dump('advisorRequests').find(record => record.reqId === 'deleted-draft-timeout').result, undefined);
  assert.equal(db.dump('costs').length, 0);
});
test('T17真实账目工具返回完整数量与汇总，明细截断明确且仅引用展示原编号', async () => {
  const db = createDatabase();
  await db.collection('plots').doc('plot').set({ data: { _openid: 'owner', name: '测试地', area: 10 } });
  await db.collection('seasons').doc('season').set({ data: { _openid: 'owner', id: 'season', plotId: 'plot', status: 'growing', sowDate: '2026-01-01' } });
  for (let index = 0; index < 105; index++) await db.collection('costs').doc('cost-' + String(index).padStart(3, '0')).set({ data: { _openid: 'owner', id: 'cost-' + String(index).padStart(3, '0'), date: '2026-11-05', cat: 'mach', dir: 'out', amount: 1, seasonId: 'season' } });
  await db.collection('costs').doc('foreign').set({ data: { _openid: 'other', id: 'foreign', date: '2026-11-05', amount: 999, seasonId: 'season' } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.queryCosts=()=>sessionContext.run({event:{context:{currentSeasonId:"season"}},references:new Map()},()=>impl("owner","query_costs",{},[]));', sandbox, { filename });
  const result = await sandbox.exports.queryCosts();
  assert.equal(result.totalCount, 105);
  assert.equal(result.shownCount, 8);
  assert.equal(result.truncated, true);
  assert.equal(result.summary.expense, 105);
  assert.equal(result.records.length, 8);
  assert.ok(result.records.every(record => record.id.startsWith('cost-') && record.amount === 1 && record.total === 1));
});

test('AI支出工具只按明确地块起草，并拒绝越权地块', async () => {
  const db = createDatabase();
  for (const id of ['p1', 'p2']) await db.collection('plots').doc(id).set({ data: { _openid: 'owner', id, name: id, area: 10 } });
  await db.collection('plots').doc('foreign').set({ data: { _openid: 'other', id: 'foreign', name: '其他账号', area: 99 } });
  for (const [id, plotId] of [['s1', 'p1'], ['s2', 'p2']]) await db.collection('seasons').doc(id).set({ data: { _openid: 'owner', id, plotId, status: 'growing', sowDate: '2026-01-01' } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) };
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? cloud : nativeRequire(name), console, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.draft=args=>sessionContext.run({event:{context:{}}},()=>{const drafts=[];return impl("owner","draft_cost",args,drafts).then(result=>({result,drafts}));});', sandbox, { filename });
  const input = { plotIds: ['p1', 'p2'], dir: 'out', cat: 'agri', sub: '化肥', date: '2026-11-05', mode: 'fixed', amount: 100 };
  const drafted = await sandbox.exports.draft(input);
  assert.equal(drafted.result.drafted, true);
  assert.deepEqual(drafted.drafts[0].cost.plotIds, ['p1', 'p2']);
  assert.equal(drafted.drafts[0].cost.seasonIds, undefined);
  const rejected = await sandbox.exports.draft({ ...input, plotIds: ['foreign'] });
  assert.equal(rejected.result.error, 'scope_mismatch');
  const crossSeason = await sandbox.exports.draft({ allocationMode: 'season', seasonIds: ['s1', 's2'], dir: 'out', cat: 'agri', date: '2026-11-05', mode: 'fixed', amount: 100 });
  assert.equal(crossSeason.drafts[0].cost.allocationMode, 'season');
  assert.deepEqual(crossSeason.drafts[0].cost.seasonIds, ['s1', 's2']);
  assert.equal(crossSeason.drafts[0].cost.plotIds, undefined);
});

test('生育期校准草稿保留农户明确观察日期并拒绝坏日期', async () => {
  const db = createDatabase();
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) };
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? cloud : nativeRequire(name), console, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.draft=args=>sessionContext.run({event:{context:{}}},()=>{const drafts=[];return impl("owner","draft_stage",args,drafts).then(result=>({result,drafts}));});', sandbox, { filename });
  const drafted = await sandbox.exports.draft({ seasonId: 'season', stage: '出苗期', date: '2026-11-10' });
  assert.equal(drafted.result.drafted, true);
  assert.equal(drafted.drafts[0].date, '2026-11-10');
  const rejected = await sandbox.exports.draft({ seasonId: 'season', stage: '出苗期', date: 'not-a-date' });
  assert.equal(rejected.result.error, 'VALIDATION');
  assert.equal(rejected.drafts.length, 0);
});

test('真实工具汇总已完成后模型超时保留准确范围、原账和明确超时说明', async () => {
  const db = createDatabase();
  await db.collection('plots').doc('p1').set({ data: { _openid: 'owner', name: '东地' } });
  await db.collection('plots').doc('p2').set({ data: { _openid: 'owner', name: '西地' } });
  await db.collection('seasons').doc('s1').set({ data: { _openid: 'owner', plotId: 'p1', status: 'growing' } });
  await db.collection('seasons').doc('s2').set({ data: { _openid: 'owner', plotId: 'p2', status: 'growing' } });
  await db.collection('costs').doc('c1').set({ data: { _openid: 'owner', date: '2026-11-04', allocations: [{ seasonId: 's1', amount: 33.33 }, { seasonId: 's2', amount: 66.67 }], debt: { settled: false, paidAmount: 40 }, cat: 'agri' } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) };
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? cloud : name === './auth' ? Object.assign({}, nativeRequire(name), { touch: async () => {} }) : name === './task-flow' ? { ...nativeRequire(name), attempt: async () => null, route: () => 'orchestrator' } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  const injected = `
  let requestCount = 0;
  callDS = async () => {
    requestCount++;
    if (requestCount > 2) throw new Error('timeout');
    return { choices: [{ message: { role: 'assistant', tool_calls: [{ id: 'call' + requestCount, function: { name: requestCount === 1 ? 'ask_bookkeeper' : 'query_summary', arguments: requestCount === 1 ? '{"request":"查当前季支出"}' : '{}' } }] } }] };
  };
  exports.check = () => sessionContext.run({ openid: 'owner', event: { context: { currentSeasonId: 's1', plotId: 'p1' } }, references: new Map() }, () => runAgent({ message: '查当前季支出', context: { currentSeasonId: 's1', plotId: 'p1' } }, 'owner', { apiKey: 'fixture', deadlineAt: Date.now() + 10000 }));`;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + injected, sandbox, { filename });
  const result = await sandbox.exports.check();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.reply, /等待超时/);
  assert.match(result.reply, /33\.33 元/);
  assert.match(result.reply, /19\.99 元/);
  assert.equal(result.recoveredFrom, 'model_timeout');
  assert.ok(result.toolTrace.includes('记账:query_summary'));
  assert.equal(db.dump('costs').length, 1);
});

test('天气范围查询完整分页而不只取40天，负温与缺测来源不丢', async () => {
  const db = createDatabase();
  await db.collection('seasons').doc('season').set({ data: { _openid: 'owner', plotId: 'plot', status: 'growing', sowDate: '2026-01-01' } });
  for (let index = 0; index < 105; index++) {
    const date = new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10);
    await db.collection('weather').doc('weather-' + String(index).padStart(3, '0')).set({ data: { _openid: 'owner', plotId: 'plot', date, t: index === 0 ? -5 : null, p: null, src: 'manual', updatedAt: index + 1 } });
  }
  await db.collection('weather').doc('foreign').set({ data: { _openid: 'other', plotId: 'plot', date: '2026-01-01', t: 50, p: 100 } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.queryWeather=()=>sessionContext.run({event:{context:{currentSeasonId:"season"}}},()=>impl("owner","query_weather",{},[]));', sandbox, { filename });
  const { records: rows } = await sandbox.exports.queryWeather();
  assert.equal(rows.length, 105);
  assert.equal(rows.at(-1).t, -5);
  assert.equal(rows.at(-1).p, null);
  assert.equal(rows.at(-1).source, 'manual');
  assert.equal(rows.at(-1).observedAt, 1);
});

test('记忆工具与地块范围一致，不把其他地块的季记忆送入模型', async () => {
  const db = createDatabase();
  for (const season of [{ id: 'past', plotId: 'p', status: 'done' }, { id: 'current-p', plotId: 'p', status: 'growing' }, { id: 'current-q', plotId: 'q', status: 'growing' }]) await db.collection('seasons').doc(season.id).set({ data: { _openid: 'owner', ...season } });
  for (const memory of [{ id: 'past-memory', plotId: 'p', seasonId: 'past', text: '南地往季' }, { id: 'q-memory', plotId: 'q', seasonId: 'current-q', text: '北地在种' }, { id: 'global-memory', text: '全局' }]) await db.collection('memory').doc(memory.id).set({ data: { _openid: 'owner', ...memory } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.queryMemory=context=>sessionContext.run({event:{context}},()=>impl("owner","memory_search",{},[]));', sandbox, { filename });
  const plot = await sandbox.exports.queryMemory({ plotId: 'p' });
  assert.deepEqual(plot.records.map(item => item.id).sort(), ['global-memory', 'past-memory']);
  const growing = await sandbox.exports.queryMemory({ ledgerRange: { filter: { currentGrowing: true } } });
  assert.deepEqual(growing.records.map(item => item.id).sort(), ['global-memory', 'q-memory']);
});

test('生产main实际入口完成认证与请求登记，不能引用尚未定义的admission', async () => {
  const db = createDatabase();
  const auth = require('../../cloudfunctions/advisorAgent/auth');
  const token = 'b'.repeat(64);
  await db.collection('users').doc('runtime-owner').set({ data: { _openid: 'owner', status: 'active', version: 1 } });
  await db.collection('config').doc('session_' + auth.digest(token)).set({ data: { _openid: 'owner', userId: 'runtime-owner', expiresAt: Date.now() + 86400000 } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nrunAgent=async()=>({ok:true,reply:"通过真实入口",actions:[],toolTrace:[]});', sandbox, { filename });
  const result = await sandbox.exports.main({ expectedOpenid: 'owner', sessionToken: token, reqId: 'runtime-check', ctxKey: 'g', message: '验证入口', context: { ledgerRange: { filter: { currentGrowing: true } } } });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'succeeded');
  assert.equal(db.dump('advisorRequests').length, 1);
  assert.deepEqual(db.dump('advisorRequests')[0].scopeRange.filter.seasonIds, []);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createDatabase } = require('./ai-records-db');
const harness = require('../../cloudfunctions/advisorAgent/harness/mvp');
const skills = require('../../cloudfunctions/advisorAgent/harness/skills');

test('MVP only admits explicit read-only cross-domain tasks', () => {
  assert.equal(harness.eligible({ message: '请只读核对账本并结合农业知识分析，不修改任何记录' }, 'orchestrator'), true);
  assert.equal(harness.eligible({ message: '只读核对账本，但顺便删除一笔账' }, 'orchestrator'), false);
  assert.equal(harness.eligible({ message: '查账本和农事建议' }, 'orchestrator'), false);
  assert.equal(harness.shouldOrchestrate({ message: '请核对当前季账本和种植季，并为当前季拟一笔今天100元化肥费，未付老王，只生成草稿，不执行任何操作。' }), true);
  assert.equal(harness.eligible({ message: '请只读核对账本和农事，不修改记录' }, 'bookkeeper'), false);
});

test('Skill metadata is versioned and MVP tools exclude all writes', () => {
  for (const role of ['bookkeeper', 'agronomist', 'logger']) {
    const skill = skills.load(role);
    assert.match(skill.sha256, /^[a-f0-9]{64}$/);
    assert.match(skill.text, /禁止/);
  }
  for (const name of ['query_summary', 'read_record', 'kb_search', 'weather_forecast']) assert.equal(harness.READ_ONLY_TOOL.test(name), true, name);
  for (const name of ['draft_cost', 'memory_save', 'memory_forget', 'draft_plot', 'execute_anything']) assert.equal(harness.READ_ONLY_TOOL.test(name), false, name);
});

test('Scheduler executes independent packets concurrently and preserves input order', async () => {
  let active = 0, peak = 0;
  const transitions = [];
  const packets = ['a', 'b', 'c'].map(id => ({ id, agent: 'reader' }));
  const results = await harness.schedule(packets, async packet => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, packet.id === 'a' ? 25 : 5));
    active--;
    return { answer: packet.id };
  }, { maxParallel: 2, transition: async value => { transitions.push(value); } });
  assert.equal(peak, 2);
  assert.deepEqual(results.map(row => row.answer), ['a', 'b', 'c']);
  assert.equal(transitions.filter(row => row.status === 'succeeded').length, 3);
});

test('Read-only expert routing cannot reintroduce draft tools for recurring or recycle requests', () => {
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => ({}) } : nativeRequire(name), console, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.check=()=>expertTools({role:"bookkeeper",tools:BOOK_TOOLS.filter(tool=>masHarness.READ_ONLY_TOOL.test(tool.function.name)),skill:{name:"bookkeeping",version:"1.0.0",text:"readonly"}},"回收站周期账").map(tool=>tool.function.name);', sandbox);
  const names = sandbox.exports.check();
  assert.ok(names.length > 0);
  assert.ok(names.every(name => harness.READ_ONLY_TOOL.test(name)));
});

test('Recurring release keeps its dedicated tools even when the original occurrence was permanently deleted', () => {
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => ({}) } : nativeRequire(name), console, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.check=()=>expertTools({role:"bookkeeper",tools:BOOK_TOOLS},"周期期次原账已永久删除，需要释放后重新补记").map(tool=>tool.function.name);', sandbox);
  const names = sandbox.exports.check();
  assert.ok(names.includes('draft_recurring_releaseOccurrence'));
  assert.ok(names.includes('draft_recurring_release'));
  assert.ok(names.includes('query_recurring'));
  assert.ok(names.includes('query_recycle'));
});

test('Scheduler rejects a draft instead of treating it as read-only success', async () => {
  const results = await harness.schedule([{ id: 'p', agent: 'bookkeeper' }], async () => ({ drafted: true }));
  assert.equal(results[0].error, 'packet_failed');
});

test('Packet failure is terminal and cannot be summarized as a successful MAS run', async () => {
  const records = {
    async checkpoint() {},
  };
  const run = harness.createRun({ reqId: 'failed-run', openid: 'owner', records, experts: {
    ask_bookkeeper: { role: 'bookkeeper', tools: [{ function: { name: 'query_summary' } }] },
    ask_agronomist: { role: 'agronomist', tools: [{ function: { name: 'kb_search' } }] }
  }, budget: { n: 2 } });
  await run.begin();
  const packets = run.prepare([
    { id: 'a', function: { name: 'ask_bookkeeper', arguments: '{"request":"账本"}' } },
    { id: 'b', function: { name: 'ask_agronomist', arguments: '{"request":"农事"}' } }
  ]);
  await run.execute(packets, async packet => packet.agent === 'bookkeeper' ? { answer: 'ok' } : { error: 'timeout' });
  assert.equal(run.summary().succeeded, 1);
  assert.equal(run.summary().failed, 1);
});

test('Final synthesis cannot contradict an authoritative nonempty ledger summary', () => {
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => ({}) } : nativeRequire(name), console, setTimeout, clearTimeout, Buffer, process };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.check=()=>({denied:masReplyConsistent("暂未登记成本账目",{lastSummary:{complete:true,expense:100,income:0}}),allowed:masReplyConsistent("支出100元",{lastSummary:{complete:true,expense:100,income:0}})});', sandbox);
  const check = sandbox.exports.check();
  assert.equal(check.denied, false);
  assert.equal(check.allowed, true);
});

test('Real entry runs two experts concurrently, persists checkpoints and recovers the original reqId', async () => {
  const db = createDatabase();
  await db.collection('users').doc('owner').set({ data: { _openid: 'owner', status: 'active', version: 1 } });
  await db.collection('plots').doc('plot').set({ data: { _openid: 'owner', id: 'plot', name: '东地', area: 10 } });
  await db.collection('seasons').doc('season').set({ data: { _openid: 'owner', id: 'season', plotId: 'plot', status: 'growing', crop: 'wheat', sowDate: '2026-11-01' } });
  await db.collection('costs').doc('cost').set({ data: { _openid: 'owner', id: 'cost', dir: 'out', cat: 'agri', amount: 100, date: '2026-11-01', allocations: [{ seasonId: 'season', amount: 100 }] } });
  await db.collection('config').doc('advisor_ai_owner').set({ data: { apiKey: 'fixture', model: 'deepseek-flash' } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) };
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? cloud : name === './auth' ? { ...nativeRequire(name), verify: async () => {}, touch: async () => {} } : name === './task-flow' ? { ...nativeRequire(name), route: () => 'orchestrator', attempt: async () => null } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  const injected = `
  let activeExperts=0,peakExperts=0,physicalCalls=0;
  callDS=async(cfg,messages,tools)=>{
    physicalCalls++;
    if(tools===ORCH_TOOLS){
      if(!messages.some(m=>m.role==='tool'))return {choices:[{message:{tool_calls:[
        {id:'book',function:{name:'ask_bookkeeper',arguments:JSON.stringify({request:'核对当前季账本支出'})}},
        {id:'agri',function:{name:'ask_agronomist',arguments:JSON.stringify({request:'结合农业知识给当前小麦管理建议'})}}
      ]}}]};
      return {choices:[{message:{content:'账本已核对，农事建议仅作参考。'}}]};
    }
    const names=tools.map(t=>t.function.name);
    if(!names.every(name=>!name.startsWith('draft_')&&name!=='memory_save'&&name!=='memory_forget'))throw new Error('write_tool_exposed');
    activeExperts++;peakExperts=Math.max(peakExperts,activeExperts);
    await new Promise(resolve=>setTimeout(resolve,30));
    activeExperts--;
    if(!messages.some(m=>m.role==='tool')){
      const name=names.includes('query_summary')?'query_summary':'kb_search';
      return {choices:[{message:{tool_calls:[{id:'read-'+name,function:{name,arguments:'{}'}}]}}]};
    }
    return {choices:[{message:{content:names.includes('query_summary')?'支出100元。':'建议依据农业知识核对生育期。'}}]};
  };
  exports.peak=()=>peakExperts;
  exports.calls=()=>physicalCalls;`;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + injected, sandbox, { filename });
  const event = { reqId: 'mas-mvp-integration', ctxKey: 'mas-mvp-thread', source: 'test', message: '请只读核对当前季账本并结合农业知识给管理建议，不修改任何记录', context: { currentSeasonId: 'season', plotId: 'plot', today: '2026-11-11' } };
  const before = JSON.stringify(db.dump('costs'));
  const result = await sandbox.exports.main(event);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.mas.packetCount, 2);
  assert.equal(result.mas.succeeded, 2, JSON.stringify(result));
  assert.equal(result.mas.failed, 0);
  assert.equal(result.actions.length, 0);
  assert.equal(sandbox.exports.peak(), 2);
  assert.deepEqual(result.mas.skills.map(skill => skill.name).sort(), ['agronomy', 'bookkeeping']);
  assert.equal(JSON.stringify(db.dump('costs')), before);
  const saved = db.dump('advisorRequests').find(row => row.reqId === event.reqId);
  assert.equal(saved.mas.packets.length, 2);
  assert.ok(saved.mas.packets.every(packet => packet.status === 'succeeded' && packet.allowedTools.every(name => !name.startsWith('draft_'))));
  assert.equal(saved.mas.summary.packetCount, 2);
  const calls = sandbox.exports.calls();
  const recovered = await sandbox.exports.main(event);
  assert.equal(recovered.reqId, result.reqId);
  assert.equal(sandbox.exports.calls(), calls, 'idempotent retry called model again');
  assert.equal(db.dump('advisorMessages').length, 2);
});

test('Approval-gated MAS serializes packets and returns the same draft without business writes', async () => {
  const db = createDatabase();
  await db.collection('users').doc('owner').set({ data: { _openid: 'owner', status: 'active', version: 1 } });
  await db.collection('plots').doc('plot').set({ data: { _openid: 'owner', id: 'plot', name: '东地', area: 10 } });
  await db.collection('seasons').doc('season').set({ data: { _openid: 'owner', id: 'season', plotId: 'plot', status: 'growing', crop: 'wheat', sowDate: '2026-11-01' } });
  await db.collection('costs').doc('original-cost').set({ data: { _openid: 'owner', id: 'original-cost', dir: 'out', cat: 'agri', amount: 50, date: '2026-11-01', allocations: [{ seasonId: 'season', amount: 50 }] } });
  await db.collection('config').doc('advisor_ai_owner').set({ data: { apiKey: 'fixture', model: 'deepseek-flash' } });
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js'), nativeRequire = createRequire(filename);
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'owner' }) };
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? cloud : name === './auth' ? { ...nativeRequire(name), verify: async () => {}, touch: async () => {} } : name === './task-flow' ? { ...nativeRequire(name), route: () => 'orchestrator', attempt: async () => null } : nativeRequire(name), console: { error() {} }, setTimeout, clearTimeout, Buffer, process };
  const injected = `
  let activeExperts=0,peakExperts=0,physicalCalls=0;
  callDS=async(cfg,messages,tools)=>{
    physicalCalls++;
    if(tools===ORCH_TOOLS){
      if(!messages.some(m=>m.role==='tool'))return {choices:[{message:{tool_calls:[
        {id:'draft-book',function:{name:'ask_bookkeeper',arguments:JSON.stringify({request:'为当前季拟今天100元化肥费，未付老王'})}},
        {id:'draft-agri',function:{name:'ask_agronomist',arguments:JSON.stringify({request:'核对当前种植季和农业知识'})}}
      ]}}]};
      return {choices:[{message:{content:'暂未登记成本账目。'}}]};
    }
    const names=tools.map(t=>t.function.name);
    activeExperts++;peakExperts=Math.max(peakExperts,activeExperts);
    await new Promise(resolve=>setTimeout(resolve,20));activeExperts--;
    if(names.includes('draft_cost')&&!messages.some(m=>m.role==='tool'))return {choices:[{message:{tool_calls:[{id:'summary-read',function:{name:'query_summary',arguments:'{}'}}]}}]};
    if(names.includes('draft_cost')&&messages.filter(m=>m.role==='tool').length===1)return {choices:[{message:{tool_calls:[{id:'cost-draft',function:{name:'draft_cost',arguments:JSON.stringify({seasonIds:['season'],dir:'out',cat:'agri',sub:'化肥',date:'2026-11-11',mode:'fixed',amount:100,settlement:{state:'unpaid',party:'老王'}})}}]}}]};
    if(!messages.some(m=>m.role==='tool'))return {choices:[{message:{tool_calls:[{id:'kb-read',function:{name:'kb_search',arguments:'{}'}}]}}]};
    return {choices:[{message:{content:'当前季为小麦，建议只作参考。'}}]};
  };
  exports.peak=()=>peakExperts;exports.calls=()=>physicalCalls;`;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + injected, sandbox, { filename });
  const event = { reqId: 'mas-draft-integration', ctxKey: 'mas-draft-thread', source: 'test', message: '请核对当前季账本和种植季，然后为当前季拟一笔今天100元化肥费，未付款，只生成草稿不执行。', context: { currentSeasonId: 'season', plotId: 'plot', today: '2026-11-11' } };
  const result = await sandbox.exports.main(event);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.mas.version, 'mas-harness-draft/1');
  assert.equal(result.mas.readOnly, false);
  assert.equal(result.mas.maxParallel, 1);
  assert.equal(result.mas.packetCount, 2);
  assert.equal(result.mas.failed, 0);
  assert.equal(sandbox.exports.peak(), 1);
  assert.deepEqual(result.mas.skills.map(skill => skill.name).sort(), ['agronomy-draft', 'bookkeeping-draft']);
  assert.equal(result.actions.length, 1);
  assert.equal(result.actions[0].type, 'cost.create');
  assert.equal(result.actions[0].cost.money.amount, 100);
  assert.equal(result.actions[0].cost.settlement.state, 'unpaid');
  assert.equal(db.dump('costs').length, 1);
  assert.equal(result.recoveredFrom, 'evidence_guard');
  assert.equal(result.explanationComplete, false);
  const saved = db.dump('advisorRequests').find(row => row.reqId === event.reqId);
  assert.equal(saved.mas.packets.length, 2);
  assert.ok(saved.mas.packets.some(packet => packet.allowedTools.includes('draft_cost')));
  const calls = sandbox.exports.calls();
  const recovered = await sandbox.exports.main(event);
  assert.equal(recovered.actions[0].actionId, result.actions[0].actionId);
  assert.equal(sandbox.exports.calls(), calls);
});

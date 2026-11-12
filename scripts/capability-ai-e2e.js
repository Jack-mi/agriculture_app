#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, ROOT } = require('./cloud-admin');
const { waitForActive } = require('./rich-cloud-probe');

const STORE = path.join(os.homedir(), '.local/share/agriculture/capability-ai-e2e');
const STATE = path.join(STORE, 'state.json');
const CASES = [
  ['plot.create', '请帮我新建一块叫云测东地、12亩的地，只要拟建信息让我核对'],
  ['plot.update', '把云测东地改成14亩，名称不变，请拟修改'],
  ['plot.locate', '我想给云测东地补地图位置，请带我去选点'],
  ['season.start', '云测新地还没在种季，帮我拟2026-01-01种小麦，品种云测麦', ['season.start', 'season.create']],
  ['season.update', '把云测东地这季播量改成22斤每亩，其他不动'],
  ['stage.calibrate', '云测东地小麦实际已经出苗，请按出苗期校准'],
  ['cost.create', '今天给云测东地这季买化肥花了100元，还没付款，请拟一笔支出'],
  ['cost.update', '把云测化肥那笔100元支出备注改成云测更正，金额和分摊不要动'],
  ['debt.settle', '云测化肥那笔100元未付账，今天先付40元，请拟部分结款'],
  ['stock.item.create', '库存里新增一种尿素，单位袋，先拟品项', ['stock.item.create', 'stock.adjust']],
  ['stock.initialize', '尿素按2026-11-01期初10袋入库，只记数量，请拟期初'],
  ['stock.item.update', '把尿素库存预警阈值改成2袋'],
  ['stock.move', '11月2日尿素出库1袋，请拟库存流水'],
  ['stock.movement.update', '11月2日那条尿素出库1袋的流水，单价更正为20元，原因录错价'],
  ['stock.item.remove', '把临时品项移出库存，但保留历史流水'],
  ['log.create', '11月4日云测东地施肥，尿素用2袋，明确扣库存，请拟农事'],
  ['log.update', '把11月4日施肥那条农事备注改为云测更正，其他不变'],
  ['log.correctAppliedUsage', '11月4日施肥原扣尿素2袋实际只用1袋，请拟纠正原扣量'],
  ['task.create', '提醒我11月13日给云测东地浇地，请拟待办'],
  ['task.update', '把周五浇地待办改到11月14日'],
  ['task.complete', '周五浇地这条待办今天已经完成，不用新增农事'],
  ['task.reopen', '周五浇地待办之前误标完成，请重新放回待办'],
  ['task.dismiss', '周五浇地这条待办这轮不做了，原因天气不合适'],
  ['grainSale.create', '云测东地这季卖粮100斤共400元，款还没收，请用draft_grain_sale拟售粮收入', ['grainSale.create', 'cost.create']],
  ['grainSale.update', '把100斤那笔售粮备注改成云测售粮更正，金额数量不动', ['grainSale.update', 'cost.update']],
  ['harvest.upsert', '云测东地这季今天收1000斤，请登记收获', ['harvest.upsert', 'season.harvest']],
  ['budget.set', '给云测东地这季设总预算1000元'],
  ['recurring.create', '新建每月1日土地流转费100元周期账'],
  ['recurring.update', '把地租周期账改成每月3日'],
  ['recurring.toggle', '暂停地租周期提醒'],
  ['recurring.remove', '删除地租周期规则，原账保留'],
  ['recurring.recordOccurrence', '补记2026年12月2日这期地租100元'],
  ['recurring.releaseOccurrence', '2026年11月这期地租原账已永久删除，我要核对后释放该期重新补记'],
  ['accounts.update', '新建现金账户，2026年1月1日期初100元'],
  ['configuration.apply', '记账设置里把农资联动库存关掉'],
  ['weather.correct', '云测东地11月5日气温零下5度、雨量未知、风2米每秒，请拟改正', ['weather.correct', 'weather.set']],
  ['weather.reset', '云测东地11月5日气温改回自动天气，只恢复气温字段'],
  ['memory.create', '记住云测东地雨后及时排水', ['memory.create', 'memory.add']],
  ['memory.update', '把云测东地不用云测药那条记忆改成减少使用云测药'],
  ['memory.forget', '忘掉云测东地不用云测药这条记忆', ['memory.forget', 'memory.remove']],
  ['cost.remove', '把云测化肥100元那笔账移入回收站'],
  ['recycle.restore', '把回收站里的云测化肥账恢复，对象ID是{{id}}_deleted_cost'],
  ['recycle.purge', '回收站里云测化肥账已确认不要了，带我去彻底删除，对象ID是{{id}}_deleted_cost'],
  ['recycle.empty', '回收站里的云测账和农事都核对过了，带我去清空本轮回收站；账目ID{{id}}_deleted_cost，农事ID{{id}}_log2'],
  ['season.remove', '把云测西地那季玉米移入回收站'],
  ['season.restore', '把回收站里的云测西地玉米季恢复，种植季ID{{id}}_season2'],
  ['season.purge', '云测西地玉米季已再次删除并核对，请调用draft_season_purge生成专用核对卡，不要直接删除，种植季ID{{id}}_season2'],
  ['log.remove', '把11月4日施肥那条农事移入回收站'],
  ['plot.remove', '云测西地整块地要永久删除，带我去核对影响范围']
];

function source(run) {
  return `const cloud=require('wx-server-sdk');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const actualContext=cloud.getWXContext;
let currentOwner=${JSON.stringify(run.owner)};
cloud.getWXContext=()=>({OPENID:currentOwner});
const agent=require('./agent');
const auth=require('./auth');
const domain=require('./business-domain');
const {createService}=require('./business/service');
const run=${JSON.stringify(run)},cases=${JSON.stringify(CASES)};
const db=cloud.database(),service=createService(db);
async function seed(owner){
  const marker='seed_'+owner;
  if((await db.collection('config').doc(marker).get().then(r=>r.data).catch(()=>null)))return;
  const id=owner,plot=id+'_plot',plot2=id+'_plot2',season=id+'_season',season2=id+'_season2';
  await db.collection('users').doc(owner).set({data:{_openid:owner,status:'active',version:1,accountEpoch:1}});
  await db.collection('plots').doc(plot).set({data:{_openid:owner,id:plot,name:'云测东地',area:12}});
  await db.collection('plots').doc(plot2).set({data:{_openid:owner,id:plot2,name:'云测西地',area:8}});
  await db.collection('seasons').doc(season).set({data:{_openid:owner,id:season,plotId:plot,crop:'wheat',status:'growing',sowDate:'2026-01-01',seedRate:20}});
  await db.collection('seasons').doc(season2).set({data:{_openid:owner,id:season2,plotId:plot2,crop:'corn',status:'growing',sowDate:'2026-02-01'}});
  const allocation=(seasonId,amount)=>({seasonId,originSeasonId:seasonId,amountCents:amount,attributionState:'active'});
  await db.collection('costs').doc(id+'_cost').set({data:{_openid:owner,id:id+'_cost',dir:'out',date:'2026-11-10',category:'agri',subtypeName:'化肥',note:'云测化肥',totalCents:10000,allocationLedger:[allocation(season,10000)],settlement:{state:'unpaid',party:'云测农资'}}});
  await db.collection('costs').doc(id+'_deleted_cost').set({data:{_openid:owner,id:id+'_deleted_cost',dir:'out',date:'2026-11-10',category:'agri',subtypeName:'化肥',note:'云测化肥',totalCents:10000,allocationLedger:[allocation(season,10000)],settlement:{state:'unpaid',party:'云测农资'},deletedAt:Date.now()}});
  await db.collection('costs').doc(id+'_sale').set({data:{_openid:owner,id:id+'_sale',dir:'in',date:'2026-11-10',category:'grain',totalCents:40000,allocationLedger:[allocation(season,40000)],soldQtyJinDecimal:'100',settlement:{state:'unpaid',party:'云测粮站'}}});
  await db.collection('logs').doc(id+'_log').set({data:{_openid:owner,id:id+'_log',seasonId:season,date:'2026-11-04',ops:['施肥'],text:'原记录',stockChoice:'deduct',stockApplied:[{itemId:id+'_fert',name:'尿素',baseUnit:'袋',consumedDecimal:'2',qty:2}],materials:[]}});
  await db.collection('logs').doc(id+'_log2').set({data:{_openid:owner,id:id+'_log2',seasonId:season,date:'2026-11-05',ops:['巡田'],deletedAt:Date.now()}});
  await db.collection('tasks').doc(id+'_task').set({data:{_openid:owner,id:id+'_task',seasonId:season,plotId:plot,title:'周五浇地',dueStart:'2026-11-13',dueEnd:'2026-11-13',status:'open',source:'user'}});
  await db.collection('tags').doc('tags_'+owner).set({data:{_openid:owner,stockInit:true,logStock:true,stock:[{id:id+'_fert',name:'尿素',unit:'袋',onHand:10,lastPrice:20,warnAt:0},{id:id+'_extra',name:'临时品项',unit:'件',onHand:1}],stockMoves:[{id:id+'_movement',itemId:id+'_fert',quantityDeltaDecimal:'-1',baseUnit:'袋',occurredOn:'2026-11-02'}],recurring:[{id:id+'_rule',name:'地租',dir:'out',category:'asset',frequency:'month',day:2,startAt:'2026-01-01',calc:{mode:'fixed',amount:100},amount:100,enabled:true,occurrences:[{key:id+'_rule:M:2026-11',costId:id+'_period',date:'2026-11-02',amountCents:10000}]}],accounts:[]}});
  await db.collection('memory').doc(id+'_memory').set({data:{_openid:owner,id:id+'_memory',text:'云测东地不用云测药',userText:'云测东地不用云测药',plotId:plot,seasonId:season,sourceMessageId:'fixture'}});
  await db.collection('config').doc(marker).set({data:{_openid:owner,at:Date.now()}});
}
async function prepare(type,owner){
  const id=owner;
  await db.collection('costs').doc(id+'_cost').update({data:{deletedAt:0}});
  if(type==='season.start')await db.collection('plots').doc(id+'_newplot').set({data:{_openid:owner,id:id+'_newplot',name:'云测新地',area:6}});
  if(type==='task.complete')await db.collection('tasks').doc(id+'_task').update({data:{status:'open'}});
  if(type==='task.reopen')await db.collection('tasks').doc(id+'_task').update({data:{status:'done'}});
  if(['season.restore','season.purge'].includes(type))await db.collection('seasons').doc(id+'_season2').update({data:{deletedAt:Date.now()}});
  if(type==='season.remove')await db.collection('seasons').doc(id+'_season2').update({data:{deletedAt:0}});
  if(['recycle.restore','recycle.purge','recycle.empty'].includes(type))await db.collection('costs').doc(id+'_deleted_cost').update({data:{deletedAt:Date.now()}});
}
async function snapshot(owner){
  const result={weather:{},tags:domain.normalizeTags({})};
  for(const col of domain.COLLECTIONS){
    const rows=(await db.collection(col).where({_openid:owner}).limit(100).get()).data;
    if(col==='tags')result.tags=domain.normalizeTags(rows[0]||{});
    else if(col==='weather')rows.forEach(row=>{result.weather[row.plotId]=result.weather[row.plotId]||{};result.weather[row.plotId][row.date]=row;});
    else result[col]=rows.map(row=>Object.assign({},row,{id:row.id||row._id}));
  }
  return result;
}
exports.main=async event=>{
  if(event.secret!==${JSON.stringify(run.secret)})return {ok:false,reason:'noauth'};
  const index=event.index,definition=cases[index],type=definition[0],owner=run.owners[index%4+4],id=owner,reqId=id+'_req_'+index+'_r'+run.revision;
  currentOwner=owner;
  await seed(owner);
  await prepare(type,owner);
  const user={_id:owner,_openid:owner,status:'active',version:1,accountEpoch:1};
  const issued=await db.runTransaction(txn=>auth.issue(txn,user,'capability-ai-e2e'));
  const session={expectedOpenid:owner,sessionToken:issued.sessionToken};
  const message=definition[1].replaceAll('{{id}}',id),globalScope=['season.start','season.remove','season.restore','season.purge','plot.remove'].includes(type),context=globalScope?{today:'2026-11-10'}:{today:'2026-11-10',currentSeasonId:id+'_season',plotId:id+'_plot'};
  const before={costs:(await db.collection('costs').where({_openid:owner}).count()).total,logs:(await db.collection('logs').where({_openid:owner}).count()).total};
  let result;
  try{result=await agent.main(Object.assign({message,reqId,ctxKey:'capability_'+index,source:'test',context},session));}catch(error){result={ok:false,reason:error.code||error.message};}
  const actions=result.actions||[],accepted=definition[2]||[type];
  const matched=actions.filter(action=>accepted.includes(action.type));
  let adapter='';
  try{
    const state=await snapshot(owner);
    for(const action of matched){const card=domain.actionCard(action,state,'2026-11-10');domain.actionOperations(card,state,'2026-11-10');}
  }catch(error){adapter=error.code||error.message;}
  const after={costs:(await db.collection('costs').where({_openid:owner}).count()).total,logs:(await db.collection('logs').where({_openid:owner}).count()).total};
  const dedicated=matched.length&&['plot.remove','season.purge','recycle.purge','recycle.empty','recurring.releaseOccurrence'].includes(matched[0].type);
  const evidence={modelCalls:result.stageDurations&&result.stageDurations.modelCalls||0,route:result.route||'',toolTrace:result.toolTrace||[],draft:matched.length>0,adapter:!adapter||dedicated&&adapter==='PLOT_REMOVAL_DEDICATED_SERVICE',noPreConfirmWrite:JSON.stringify(before)===JSON.stringify(after),ok:!!result.ok,adapterCode:adapter,actionTypes:actions.map(action=>action.type)};
  const output={ok:!!result.ok&&matched.length>0&&evidence.adapter&&evidence.noPreConfirmWrite,type,reqId,message,reply:result.reply||'',reason:result.reason||'',diagnostic:result.diagnostic||null,contextOpenid:(cloud.getWXContext()||{}).OPENID,expectedOpenid:owner,evidence};
  await db.collection('config').doc(reqId).set({data:{_openid:owner,result:output,at:Date.now(),probe:true}});
  return output;
};`;
}

function packageFunction(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'capability-ai-e2e-'));
  fs.cpSync(path.join(ROOT, 'cloudfunctions/advisorAgent'), directory, { recursive: true, filter: source => !source.split(path.sep).includes('node_modules') });
  fs.renameSync(path.join(directory, 'index.js'), path.join(directory, 'agent.js'));
  fs.mkdirSync(path.join(directory, 'business'));
  ['service.js', 'business.js', 'business-command.js', 'business-domain.js', 'business-defaults.js', 'auth.js', 'error-info.js'].forEach(file => fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords', file), path.join(directory, 'business', file)));
  fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/package.json'), path.join(directory, 'package.json'));
  fs.writeFileSync(path.join(directory, 'probe.js'), source(run));
  fs.writeFileSync(path.join(directory, 'index.js'), 'exports.main=require("./probe").main;');
  execFileSync(process.execPath, ['--check', path.join(directory, 'probe.js')]);
  const filename = path.join(directory, 'code.zip');
  execFileSync('zip', ['-q', '-r', filename, '.', '-x', 'code.zip', 'node_modules/*'], { cwd: directory });
  return { directory, filename };
}

async function main() {
  fs.mkdirSync(STORE, { recursive: true, mode: 0o700 });
  const admin = createAdmin();
  let state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : null;
  let directory;
  if (!state) {
    const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
    state = { name: 'capabilityAiProbe' + id, secret: crypto.randomBytes(32).toString('hex'), owners: Array.from({ length: 4 }, (_, index) => 'probe_ai_' + id + '_' + index), revision: 0, next: 0, results: {} };
  }
  try {
    if (!state.created) {
      const run = { owner: state.owners[0], owners: state.owners, secret: state.secret, revision: state.revision || 0 };
      const packed = packageFunction(run); directory = packed.directory;
      const original = admin.cloud('scf', 'GetFunction', { FunctionName: 'advisorAgent', Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
      admin.cloud('tcb', 'CreateFunction', { FunctionName: state.name, EnvId: admin.env, Stamp: 'MINI_QCBASE', Code: { ZipFile: fs.readFileSync(packed.filename).toString('base64') }, CodeSource: 'ZipFile', Handler: 'index.main', InstallDependency: 'TRUE', Runtime: original.Runtime, Role: original.Role, Timeout: 300, MemorySize: 256, Environment: original.Environment });
      state.created = true;
      fs.writeFileSync(STATE, JSON.stringify(state, null, 2), { mode: 0o600 });
      waitForActive(admin, state.name);
    }
    while (state.next < CASES.length) {
      const index = state.next;
      if (state.results[CASES[index][0]] && state.results[CASES[index][0]].ok) { state.next++; continue; }
      admin.cloud('scf', 'Invoke', { FunctionName: state.name, Namespace: admin.env, InvocationType: 'Event', ClientContext: JSON.stringify({ secret: state.secret, index }) }, '2018-04-16');
      const reqId = state.owners[index % 4 + 4] + '_req_' + index + '_r' + (state.revision || 0);
      let receipt;
      for (let attempt = 0; attempt < 60; attempt++) {
        const rows = admin.query('db.collection("config").doc(' + JSON.stringify(reqId) + ').get()').rows;
        if (rows.length && rows[0].result) { receipt = rows[0].result; break; }
        execFileSync('sleep', ['2']);
      }
      if (!receipt) throw new Error('model_probe_timeout:' + index + ':' + reqId);
      state.results[CASES[index][0]] = receipt;
      fs.writeFileSync(STATE, JSON.stringify(state, null, 2), { mode: 0o600 });
      if (receipt.reason === 'running') { execFileSync('sleep', ['5']); continue; }
      state.next++;
      fs.writeFileSync(STATE, JSON.stringify(state, null, 2), { mode: 0o600 });
      console.log(JSON.stringify({ index, type: CASES[index][0], ok: receipt.ok, route: receipt.evidence && receipt.evidence.route, actionTypes: receipt.evidence && receipt.evidence.actionTypes }));
    }
    const filename = path.join(STORE, state.name + '.json');
    fs.writeFileSync(filename, JSON.stringify({ observedAt: new Date().toISOString(), name: state.name, results: state.results }, null, 2), { mode: 0o600 });
    const failed = CASES.filter(([type]) => !state.results[type] || !state.results[type].ok).map(([type]) => type);
    console.log(JSON.stringify({ receipt: filename, total: CASES.length, passed: CASES.length - failed.length, failed }));
    if (failed.length) process.exitCode = 1;
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { source, CASES, packageFunction };

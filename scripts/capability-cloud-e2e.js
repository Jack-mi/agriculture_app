#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, ROOT } = require('./cloud-admin');
const { waitForActive } = require('./rich-cloud-probe');

const STORE = path.join(os.homedir(), '.local/share/agriculture/capability-cloud-e2e');
const PENDING = path.join(STORE, 'pending.json');
const COLLECTIONS = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags', 'config', 'users', 'advisorThreads', 'advisorMessages', 'advisorRequests', 'advisorActions', 'advisorProgress', 'userEvents'];

function source(run) {
  return `const cloud=require('wx-server-sdk');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const actualContext=cloud.getWXContext;
cloud.getWXContext=()=>({OPENID:${JSON.stringify(run.owner)}});
const auth=require('./auth');
const domain=require('./business-domain');
const {createService}=require('./service');
const run=${JSON.stringify(run)};
const execute=async event=>{
if(event.secret!==${JSON.stringify(run.secret)})return {ok:false,reason:'noauth'};
const db=cloud.database(),service=createService(db),evidence={},ids={};
let session;
const call=value=>service.dispatch(run.owner,Object.assign({},value,session));
const fresh=async()=>{
  const snapshot={weather:{},tags:domain.normalizeTags({})};
  for(const col of domain.COLLECTIONS){
    const rows=(await db.collection(col).where({_openid:run.owner}).limit(100).get()).data;
    if(col==='tags')snapshot.tags=domain.normalizeTags(rows[0]||{});
    else if(col==='weather')rows.forEach(row=>{snapshot.weather[row.plotId]=snapshot.weather[row.plotId]||{};const day=Object.assign({},row);delete day.plotId;delete day.date;snapshot.weather[row.plotId][row.date]=day;});
    else snapshot[col]=rows.map(row=>Object.assign({},row,{id:row.id||row._id}));
  }
  return snapshot;
};
const apply=async(type,payload)=>{
  const snapshot=await fresh(),commandId=run.owner+'_'+(ids[type]=(ids[type]||0)+1)+'_'+type;
  const command={contractVersion:2,commandId,commandType:type,payload,occurredAtMs:Date.now()};
  const local=domain.execute(snapshot,command,{today:'2026-11-10',now:Date.now()});
  command.expectedVersions=local.requiredReferences;command.payloadHash=domain.fingerprint(payload);
  const result=await call({action:'applyBusinessCommand',command});
  if(!result.ok||result.status!=='cloudApplied')throw new Error(type+':'+(result.reason||'not_applied'));
  const remote=await fresh();
  for(const change of local.changes){
    const record=domain.collectionRecord(remote,change.collection,change.id);
    if(change.next&&!record)throw new Error(type+':cloud_target_missing:'+change.id);
    if(!change.next&&record)throw new Error(type+':cloud_target_not_removed:'+change.id);
  }
  const repeated=await call({action:'applyBusinessCommand',command});
  if(!repeated.duplicate)throw new Error(type+':not_idempotent');
  const changed=Object.assign({},command,{payload:Object.assign({},payload,{note:'__changed__'})});changed.payloadHash=domain.fingerprint(changed.payload);
  let conflict='';try{await call({action:'applyBusinessCommand',command:changed});}catch(error){conflict=error.code||error.message;}
  if(conflict!=='id_conflict')throw new Error(type+':changed_id_not_rejected:'+conflict);
  evidence[type]={cloud:true,cancelOrNegative:true,cleanup:false};
};
const cost=(id,seasonId,amount)=>({id,dir:'out',date:'2026-11-10',category:'agri',subtypeName:'化肥',totalCents:amount,allocationLedger:[{seasonId,originSeasonId:seasonId,amountCents:amount,attributionState:'active'}],calc:{mode:'fixed'},settlement:{state:'unpaid',party:'测试往来'},attachments:[]});
const cleanup=async()=>{
  for(const collection of ${JSON.stringify(COLLECTIONS)}){
    for(;;){
      const rows=(await db.collection(collection).where({_openid:run.owner}).limit(100).get()).data;
      if(!rows.length)break;
      await Promise.all(rows.map(row=>db.collection(collection).doc(row._id).remove()));
    }
  }
  const remaining={};
  for(const collection of ${JSON.stringify(COLLECTIONS)}){
    const count=(await db.collection(collection).where({_openid:run.owner}).count()).total;
    if(count)remaining[collection]=count;
  }
  return remaining;
};
try{
  const user={_id:run.owner,_openid:run.owner,status:'active',version:1,accountEpoch:1};
  await db.collection('users').doc(run.owner).set({data:{_openid:run.owner,status:'active',version:1,accountEpoch:1}});
  const issued=await db.runTransaction(txn=>auth.issue(txn,user,'capability-cloud-e2e'));
  session={expectedOpenid:run.owner,sessionToken:issued.sessionToken};
  await apply('plot.create',{id:run.owner+'_plot',name:'测试东地',areaDecimal:'12',address:''});
  await apply('plot.update',{id:run.owner+'_plot',patch:{name:'测试东地改',areaDecimal:'13'}});
  await apply('plot.locate',{plotId:run.owner+'_plot',selectedPosition:{lat:36.1,lng:120.2,address:'测试位置'},selectionReceiptId:run.owner+'_select-1'});
  await apply('season.start',{id:run.owner+'_season',plotId:run.owner+'_plot',crop:'wheat',sowDate:'2026-01-01',variety:'测试麦',seedRateDecimal:'20',tillage:'旋耕'});
  await apply('plot.create',{id:run.owner+'_plot2',name:'测试西地',areaDecimal:'8'});
  await apply('season.start',{id:run.owner+'_season2',plotId:run.owner+'_plot2',crop:'corn',sowDate:'2026-02-01'});
  await apply('season.update',{seasonId:run.owner+'_season',patch:{variety:'测试麦2',tillage:'深松'}});
  await apply('stage.calibrate',{seasonId:run.owner+'_season',observedStage:'出苗期',date:'2026-11-01'});
  await apply('cost.create',cost(run.owner+'_cost',run.owner+'_season',10000));
  await apply('cost.update',{id:run.owner+'_cost',patch:{note:'原账更正'}});
  await apply('debt.settle',{costId:run.owner+'_cost',payment:{id:run.owner+'_payment',amountCents:4000,occurredOn:'2026-11-10',timePrecision:'date'}});
  await apply('configuration.apply',{kind:'preference',operation:'update',values:{stockInit:true,logStock:true}});
  await apply('stock.item.create',{id:run.owner+'_fert',name:'尿素',baseUnit:'袋'});
  await apply('stock.initialize',{itemId:run.owner+'_fert',name:'尿素',baseUnit:'袋',openingQtyDecimal:'10',openingOn:'2026-11-01',quantityOnly:true});
  await apply('stock.item.update',{itemId:run.owner+'_fert',patch:{warnAt:2}});
  await apply('stock.move',{id:run.owner+'_movement',itemId:run.owner+'_fert',direction:'out',quantityDecimal:'1',baseUnit:'袋',occurredOn:'2026-11-02',recordOnly:false});
  await apply('stock.movement.update',{itemId:run.owner+'_fert',eventId:run.owner+'_movement',patch:{occurredOn:'2026-11-03',unitCostDecimal:'20'},reason:'核对原单价'});
  await apply('log.create',{id:run.owner+'_log',seasonId:run.owner+'_season',date:'2026-11-04',ops:['施肥'],stockChoice:'deduct',materials:[{type:'化肥',name:'尿素',quantityBasis:'total',quantityDecimal:'2',baseUnit:'袋'}]});
  await apply('log.update',{logId:run.owner+'_log',patch:{text:'原农事更正'}});
  const currentLog=(await fresh()).logs.find(row=>row.id===run.owner+'_log');
  await apply('log.correctAppliedUsage',{logId:run.owner+'_log',oldAppliedRef:domain.fingerprint(currentLog.stockApplied||[]),desiredApplied:[{itemId:run.owner+'_fert',name:'尿素',baseUnit:'袋',consumedDecimal:'1',qty:1}],reason:'核对实际用量'});
  await apply('task.create',{id:run.owner+'_task',seasonId:run.owner+'_season',title:'周五浇地',dueStart:'2026-11-13',source:'user',why:[],steps:[],ref:'',ops:[]});
  await apply('task.update',{taskId:run.owner+'_task',patch:{dueStart:'2026-11-14',dueEnd:'2026-11-14'}});
  await apply('task.complete',{taskId:run.owner+'_task',date:'2026-11-10'});
  await apply('task.reopen',{taskId:run.owner+'_task',reason:'还需核对'});
  await apply('task.dismiss',{taskId:run.owner+'_task',reason:'本轮不做'});
  await apply('grainSale.create',Object.assign(cost(run.owner+'_sale',run.owner+'_season',40000),{dir:'in',category:'grain',soldQtyJinDecimal:'100',grainAllocations:[{seasonId:run.owner+'_season',quantityJinDecimal:'100'}]}));
  await apply('grainSale.update',{costId:run.owner+'_sale',patch:{note:'售粮更正'}});
  await apply('harvest.upsert',{mode:'single',seasonId:run.owner+'_season',date:'2026-11-10',yieldJinDecimal:'1000',note:'已收'});
  await apply('budget.set',{seasonId:run.owner+'_season',mode:'total',totalCents:100000,categories:{agri:500}});
  await apply('recurring.create',{id:run.owner+'_rule',name:'地租',dir:'out',category:'asset',frequency:'month',day:1,startAt:'2026-01-01',calc:{mode:'fixed',amount:100},enabled:true});
  await apply('recurring.update',{ruleId:run.owner+'_rule',patch:{day:2}});
  await apply('recurring.toggle',{ruleId:run.owner+'_rule',enabled:false});
  await apply('recurring.toggle',{ruleId:run.owner+'_rule',enabled:true});
  await apply('recurring.recordOccurrence',{ruleId:run.owner+'_rule',occurrenceKey:run.owner+'_rule:M:2026-11',date:'2026-11-02',costPayload:Object.assign(cost(run.owner+'_period',run.owner+'_season',10000),{date:'2026-11-02',recurringId:run.owner+'_rule',recurringDate:'2026-11-02',occurrenceKey:run.owner+'_rule:M:2026-11'})});
  await apply('cost.remove',{costId:run.owner+'_period',reason:'先软删'});
  await apply('recycle.purge',{collection:'costs',id:run.owner+'_period'});
  await apply('recurring.releaseOccurrence',{ruleId:run.owner+'_rule',occurrenceKey:run.owner+'_rule:M:2026-11',deletedCostRef:{costId:run.owner+'_period',commandId:''},reason:'原期账已永久删除',explicitReRecord:true});
  await apply('recurring.create',{id:run.owner+'_rule2',name:'其他周期',dir:'out',category:'asset',frequency:'month',day:1,startAt:'2026-01-01',calc:{mode:'fixed',amount:50},enabled:true});
  await apply('recurring.remove',{ruleId:run.owner+'_rule2'});
  await apply('accounts.update',{listPatch:[{operation:'create',accountKey:run.owner+'_cash',values:{name:'现金',openingCents:10000,openingDate:'2026-01-01',openingKnown:true}}]});
  await apply('configuration.apply',{kind:'subtype',operation:'create',values:{category:'agri',name:'测试细分'}});
  await apply('weather.correct',{plotId:run.owner+'_plot',date:'2026-11-05',fields:{t:-5,p:null,wind:2}});
  await apply('weather.reset',{plotId:run.owner+'_plot',date:'2026-11-05',resetFields:['t']});
  await apply('memory.create',{id:run.owner+'_memory',userText:'东地不用测试药',scope:{plotId:run.owner+'_plot',seasonId:run.owner+'_season'},sourceMessageId:run.owner+'_manual:test'});
  await apply('memory.update',{memoryId:run.owner+'_memory',userText:'东地减少测试药',sourceMessageId:run.owner+'_manual:test'});
  await apply('memory.forget',{memoryId:run.owner+'_memory'});
  await apply('cost.remove',{costId:run.owner+'_cost',reason:'核对软删'});
  await apply('recycle.restore',{collection:'costs',id:run.owner+'_cost'});
  await apply('cost.remove',{costId:run.owner+'_cost',reason:'再次软删'});
  await apply('log.create',{id:run.owner+'_log2',seasonId:run.owner+'_season',date:'2026-11-05',ops:['巡田'],stockChoice:'recordOnly',materials:[]});
  await apply('log.remove',{logId:run.owner+'_log2',reason:'核对软删'});
  await apply('recycle.restore',{collection:'logs',id:run.owner+'_log2'});
  await apply('log.remove',{logId:run.owner+'_log2',reason:'再次软删'});
  await apply('recycle.empty',{targets:[{collection:'costs',id:run.owner+'_cost'},{collection:'logs',id:run.owner+'_log2'}]});
  await apply('season.remove',{seasonId:run.owner+'_season2',reason:'核对删季'});
  await apply('season.restore',{seasonId:run.owner+'_season2'});
  await apply('season.remove',{seasonId:run.owner+'_season2',reason:'再次删季'});
  await apply('season.purge',{seasonId:run.owner+'_season2',reason:'用户强确认'});
  await apply('stock.item.create',{id:run.owner+'_extra',name:'临时品项',baseUnit:'件'});
  await apply('stock.item.remove',{itemId:run.owner+'_extra'});
  const impactSnapshot=await fresh(),impact=domain.plotRemovalImpact(impactSnapshot,run.owner+'_plot2');
  await apply('plot.remove',{plotId:run.owner+'_plot2',impactReceiptId:run.owner+'_impact-plot2',affectedRecordIds:impact.affectedRecordIds});
  const generic={contractVersion:2,commandId:run.owner+'_profile',commandType:'profile.update',payload:{nickname:'不应通用写入'},expectedVersions:[],payloadHash:domain.fingerprint({nickname:'不应通用写入'})};
  let dedicated='';try{await call({action:'applyBusinessCommand',command:generic});}catch(error){dedicated=error.code||error.message;}
  if(dedicated!=='PROFILE_DEDICATED_SERVICE')throw new Error('profile.dedicated:'+dedicated);
  evidence['profile.update']={cloud:true,cancelOrNegative:true,cleanup:false};
  const remaining=await cleanup();
  const cleaned=!Object.keys(remaining).length;
  Object.keys(evidence).forEach(key=>{evidence[key].cleanup=cleaned;});
  return {ok:cleaned&&Object.keys(evidence).length===50,evidence,remaining,productionUserWrites:0};
}catch(error){const remaining=await cleanup();Object.keys(evidence).forEach(key=>{evidence[key].cleanup=!Object.keys(remaining).length;});return {ok:false,evidence,remaining,code:error.code||error.message,message:String(error.message).slice(0,300)}}
};
exports.main=async event=>{const result=await execute(event);const db=cloud.database();await db.collection('config').doc(run.receiptId).set({data:{_openid:run.owner,result,at:Date.now(),probe:true}});return result;};
`;
}

function packageFunction(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'capability-cloud-e2e-'));
  fs.cpSync(path.join(ROOT, 'cloudfunctions/userRecords'), directory, { recursive: true, filter: source => !source.split(path.sep).includes('node_modules') });
  fs.writeFileSync(path.join(directory, 'probe.js'), source(run));
  fs.renameSync(path.join(directory, 'index.js'), path.join(directory, 'service-entry.js'));
  fs.writeFileSync(path.join(directory, 'index.js'), `exports.main=require('./probe').main;exports.service=require('./service-entry').main;`);
  execFileSync(process.execPath, ['--check', path.join(directory, 'probe.js')]);
  const filename = path.join(directory, 'code.zip');
  execFileSync('zip', ['-q', '-r', filename, '.', '-x', 'code.zip', 'node_modules/*'], { cwd: directory });
  return { directory, filename };
}

async function main() {
  fs.mkdirSync(STORE, { recursive: true, mode: 0o700 });
  const admin = createAdmin();
  if (admin.env !== 'cloud1-d5gzevmwkdff99eb5') throw new Error('unexpected_environment');
  let pending = fs.existsSync(PENDING) ? JSON.parse(fs.readFileSync(PENDING, 'utf8')) : null;
  let run = pending && pending.run;
  let created = false, completed = false, directory;
  try {
    if (!run) {
      const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
      run = { name: 'capabilityCloudProbe' + id, owner: 'probe_capability_' + id, receiptId: 'capability_receipt_' + id, secret: crypto.randomBytes(32).toString('hex') };
      const packed = packageFunction(run); directory = packed.directory;
      const original = admin.cloud('scf', 'GetFunction', { FunctionName: 'userRecords', Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
      admin.cloud('tcb', 'CreateFunction', { FunctionName: run.name, EnvId: admin.env, Stamp: 'MINI_QCBASE', Code: { ZipFile: fs.readFileSync(packed.filename).toString('base64') }, CodeSource: 'ZipFile', Handler: 'index.main', InstallDependency: 'TRUE', Runtime: original.Runtime, Role: original.Role, Timeout: 300, MemorySize: 256, Environment: original.Environment });
      created = true;
      fs.writeFileSync(PENDING, JSON.stringify({ run }, { mode: 0o600 }));
      waitForActive(admin, run.name);
      admin.cloud('scf', 'Invoke', { FunctionName: run.name, Namespace: admin.env, InvocationType: 'Event', ClientContext: JSON.stringify({ secret: run.secret }) }, '2018-04-16');
    }
    let receipt;
    for (let attempt = 0; attempt < 90; attempt++) {
      const rows = admin.query('db.collection("config").doc(' + JSON.stringify(run.receiptId) + ').get()').rows;
      if (rows.length && rows[0].result) { receipt = rows[0].result; break; }
      execFileSync('sleep', ['2']);
    }
    if (!receipt) throw new Error('probe_receipt_timeout');
    completed = true;
    const filename = path.join(STORE, run.name + '.json');
    fs.writeFileSync(filename, JSON.stringify({ observedAt: new Date().toISOString(), run: { name: run.name, owner: run.owner }, ...receipt }, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ receipt: filename, ok: receipt.ok, evidenceCount: Object.keys(receipt.evidence || {}).length, remaining: receipt.remaining || null }));
    if (!receipt.ok) process.exitCode = 1;
  } finally {
    if (completed) {
      try { admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection("config").doc(' + JSON.stringify(run.receiptId) + ').remove()' }); } catch (error) {}
      if (created || run) admin.cloud('tcb', 'DeleteFunction', { EnvId: admin.env, FunctionName: run.name });
      if (fs.existsSync(PENDING)) fs.rmSync(PENDING);
    } else if (run) {
      fs.writeFileSync(PENDING, JSON.stringify({ run }, { mode: 0o600 }));
      console.error(JSON.stringify({ pending: true, function: run.name, receiptId: run.receiptId, message: '只恢复此句柄，不重建测试对象' }));
    }
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { source };

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, ROOT } = require('./cloud-admin');
const { waitForActive } = require('./rich-cloud-probe');

function run() {
  const admin = createAdmin();
  if (admin.env !== 'cloud1-d5gzevmwkdff99eb5') throw new Error('unexpected_environment');
  const name = 'advisorFlowProbe' + Date.now().toString(36);
  const owner = 'probe_' + name;
  const receiptId = name + '_receipt';
  const secret = crypto.randomBytes(32).toString('hex');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'advisor-flow-probe-'));
  let created = false;
  let runError;
  try {
    fs.cpSync(path.join(ROOT, 'cloudfunctions/advisorAgent'), directory, { recursive: true, filter: source => !source.split(path.sep).includes('node_modules') });
    fs.renameSync(path.join(directory, 'index.js'), path.join(directory, 'agent.js'));
    fs.mkdirSync(path.join(directory, 'business'));
    ['service.js', 'business.js', 'business-command.js', 'business-domain.js', 'business-defaults.js', 'auth.js', 'error-info.js'].forEach(file => fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords', file), path.join(directory, 'business', file)));
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/package.json'), path.join(directory, 'package.json'));
    fs.writeFileSync(path.join(directory, 'index.js'), `const cloud=require('wx-server-sdk');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const actualContext=cloud.getWXContext;
cloud.getWXContext=()=>({OPENID:${JSON.stringify(owner)}});
const agent=require('./agent');
const auth=require('./auth');
const {createService}=require('./business/service');
const run=async event=>{
if(event.secret!==${JSON.stringify(secret)})return {ok:false,reason:'noauth'};
const db=cloud.database(),owner=${JSON.stringify(owner)},checks={};
const reqId=value=>owner+'_'+value;
const context={today:'2026-11-07',currentSeasonId:owner+'_season',plotId:owner+'_plot'};
let session;
const service=createService(db);
const call=value=>service.dispatch(owner,Object.assign({},value,session));
const ask=(message,id,pendingInteraction,ctxKey)=>agent.main(Object.assign({message,reqId:reqId(id),ctxKey:ctxKey||'flow',source:'test',context,pendingInteraction},session));
try{
const user={_id:owner,_openid:owner,status:'active',version:1,accountEpoch:1};
await db.collection('users').doc(owner).set({data:{_openid:owner,status:'active',version:1,accountEpoch:1}});
const issued=await db.runTransaction(txn=>auth.issue(txn,user,'advisor-flow-probe'));
session={expectedOpenid:owner,sessionToken:issued.sessionToken};
await db.collection('plots').doc(owner+'_plot').set({data:{_openid:owner,id:owner+'_plot',name:'隔离东地',area:2}});
await db.collection('seasons').doc(owner+'_season').set({data:{_openid:owner,id:owner+'_season',plotId:owner+'_plot',crop:'wheat',sowDate:'2026-09-30',status:'growing'}});
await db.collection('costs').doc(owner+'_cost').set({data:{_openid:owner,id:owner+'_cost',dir:'out',cat:'agri',sub:'化肥',date:'2026-11-01',amount:100,allocations:[{seasonId:owner+'_season',amount:100}]}});
const clarify=await ask('今天干了活，帮我记一笔','clarify');
checks.singleSlot=clarify.ok&&clarify.interaction&&clarify.interaction.slot==='operation'&&clarify.reply==='今天主要干了啥？';
checks.deterministicNoModel=clarify.stageDurations&&clarify.stageDurations.modelCalls===0;
const draftEvent={message:'打药',reqId:reqId('draft'),ctxKey:'flow',source:'test',context,pendingInteraction:clarify.interaction};
const draft=await agent.main(Object.assign({},draftEvent,session));
checks.draftCreated=draft.ok&&draft.actions&&draft.actions.length===1&&draft.actions[0].type==='log.create'&&draft.actions[0].log.ops[0]==='打药';
checks.noLogWrite=(await db.collection('logs').where({_openid:owner}).count()).total===0;
const repeated=await agent.main(Object.assign({},draftEvent,session));
checks.idempotent=repeated.ok&&repeated.actions[0].actionId===draft.actions[0].actionId;
const requests=await call({action:'getRequests',threadKey:'flow',limit:20});
checks.idempotentPersistence=requests.items.length===2;
const saved=await call({action:'getRequest',reqId:reqId('draft')});
checks.structuredInteraction=!!saved.request&&saved.request.result.interaction&&saved.request.result.interaction.kind==='draft';
checks.structuredMetrics=!!saved.request&&saved.request.result.stageDurations&&saved.request.result.stageDurations.toolCalls===2;
checks.structuredEvidence=!!saved.request&&Array.isArray(saved.request.result.evidenceRefs)&&saved.request.result.evidenceRefs.length>0;
checks.structuredDiagnostic={interactionKind:saved.request&&saved.request.result&&saved.request.result.interaction&&saved.request.result.interaction.kind||'',stageDurations:saved.request&&saved.request.result&&saved.request.result.stageDurations||{},evidenceCount:saved.request&&saved.request.result&&saved.request.result.evidenceRefs&&saved.request.result.evidenceRefs.length||0};
const messages=await call({action:'getMessages',threadKey:'flow',limit:20});
checks.messagePersistence=messages.items.some(item=>item.role==='assistant'&&item.reqId===reqId('draft')&&item.interaction&&item.interaction.kind==='draft'&&item.evidenceRefs.length>0);
const cost=await ask('昨天买化肥花了120元','cost');
checks.costDraft=cost.ok&&cost.actions&&cost.actions[0].cost.money.amount===120&&cost.actions[0].cost.date==='2026-11-06';
checks.noCostWrite=(await db.collection('costs').where({_openid:owner}).count()).total===1;
const accepted=await call({action:'putEvents',events:[{id:reqId('feedback'),name:'ai_answer_feedback',at:Date.now(),source:'test',status:'helpful',version:'1',entityType:'request',entityId:reqId('draft'),reqId:reqId('draft')}]});
checks.aiEventAccepted=accepted.ok&&accepted.acceptedIds.includes(reqId('feedback'));
const real=await ask('查当前季支出','real','', 'real');
checks.realModel=real.ok&&real.stageDurations&&real.stageDurations.modelCalls>=1;
checks.realDirectRoute=real.route==='bookkeeper'&&!(real.toolTrace||[]).includes('ask_bookkeeper');
checks.realAnswer=/100/.test(real.reply||'');
checks.realDiagnostics={ok:real.ok,status:real.status||'',reason:real.reason||'',route:real.route||'',modelCalls:real.stageDurations&&real.stageDurations.modelCalls||0,toolTrace:real.toolTrace||[]};
return {ok:Object.values(checks).filter(value=>typeof value==='boolean').every(Boolean),checks,productionUserWrites:0};
}catch(error){return {ok:false,checks,code:error.code||error.errCode||'',message:String(error.message).slice(0,300)}}
finally{for(const collection of ['plots','seasons','costs','logs','tasks','tags','config','users','advisorThreads','advisorMessages','advisorRequests','advisorActions','advisorProgress','userEvents']){for(;;){const rows=await db.collection(collection).where({_openid:owner}).limit(100).get();if(!rows.data.length)break;await Promise.all(rows.data.map(row=>db.collection(collection).doc(row._id).remove()));}}}
};
exports.main=async event=>{if(event.secret!==${JSON.stringify(secret)})return {ok:false};const result=await run(event);await cloud.database().collection('config').doc(${JSON.stringify(receiptId)}).set({data:{result,at:Date.now(),probe:true}});return result;};`);
    execFileSync(process.execPath, ['--check', path.join(directory, 'index.js')]);
    const filename = path.join(directory, 'code.zip');
    execFileSync('zip', ['-q', '-r', filename, '.', '-x', 'code.zip', 'node_modules/*'], { cwd: directory });
    const original = admin.cloud('scf', 'GetFunction', { FunctionName: 'advisorAgent', Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
    admin.cloud('tcb', 'CreateFunction', { FunctionName: name, EnvId: admin.env, Stamp: 'MINI_QCBASE', Code: { ZipFile: fs.readFileSync(filename).toString('base64') }, CodeSource: 'ZipFile', Handler: 'index.main', InstallDependency: 'TRUE', Runtime: original.Runtime, Role: original.Role, Timeout: 150, MemorySize: 256, Environment: original.Environment });
    created = true;
    waitForActive(admin, name);
    admin.cloud('scf', 'Invoke', { FunctionName: name, Namespace: admin.env, InvocationType: 'Event', ClientContext: JSON.stringify({ secret }) }, '2018-04-16');
    let receipt;
    for (let attempt = 0; attempt < 80; attempt++) {
      const rows = admin.query('db.collection("config").doc(' + JSON.stringify(receiptId) + ').get()').rows;
      if (rows.length && rows[0].result) { receipt = rows[0].result; break; }
      execFileSync('sleep', ['2']);
    }
    if (!receipt) throw new Error('probe_receipt_timeout');
    return receipt;
  } catch (error) { runError = error; throw error; }
  finally {
    try { admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection("config").doc(' + JSON.stringify(receiptId) + ').remove()' }); } catch (error) {}
    if (created) {
      try { admin.cloud('tcb', 'DeleteFunction', { EnvId: admin.env, FunctionName: name }); }
      catch (error) { if (!runError) throw error; }
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    const receipt = run();
    const filename = path.join(os.homedir(), '.local/share/agriculture/advisor-e2e-probe.json');
    fs.writeFileSync(filename, JSON.stringify(Object.assign({ observedAt: new Date().toISOString(), cleanup: true }, receipt), null, 2), { mode: 0o600 });
    console.log(JSON.stringify(receipt));
    if (!receipt.ok) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { run };

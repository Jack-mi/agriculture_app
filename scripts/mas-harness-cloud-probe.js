#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createAdmin, ROOT } = require('./cloud-admin');
const { waitForActive } = require('./rich-cloud-probe');

async function run() {
  const admin = createAdmin();
  if (admin.env !== 'cloud1-d5gzevmwkdff99eb5') throw new Error('unexpected_environment');
  const name = 'masMvpProbe' + Date.now().toString(36);
  const owner = 'probe_' + name;
  const receiptId = name + '_receipt';
  const secret = crypto.randomBytes(32).toString('hex');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mas-mvp-probe-'));
  let created = false, runError, cleaned = false;
  try {
    fs.cpSync(path.join(ROOT, 'cloudfunctions/advisorAgent'), directory, { recursive: true, filter: source => !source.split(path.sep).includes('node_modules') });
    fs.renameSync(path.join(directory, 'index.js'), path.join(directory, 'agent.js'));
    fs.appendFileSync(path.join(directory, 'agent.js'), `\nexports.__begin=(event)=>sessionContext.run({openid:event.expectedOpenid,event,references:new Map(),metrics:{}},()=>records.begin(event.expectedOpenid,event));\nexports.__checkpoint=(reqId,update,generation,event)=>sessionContext.run({openid:event.expectedOpenid,event,references:new Map(),metrics:{}},()=>records.checkpoint(event.expectedOpenid,reqId,update,generation));\nexports.__finish=(reqId,result,generation,event)=>sessionContext.run({openid:event.expectedOpenid,event,references:new Map(),metrics:{}},()=>records.finish(event.expectedOpenid,reqId,result,'stale-probe',[],generation));`);
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js', dependencies: { 'wx-server-sdk': '~2.6.3' } }, null, 2));
    fs.writeFileSync(path.join(directory, 'index.js'), `const cloud=require('wx-server-sdk');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
cloud.getWXContext=()=>({OPENID:${JSON.stringify(owner)}});
const agent=require('./agent'),auth=require('./auth');
const finish=async result=>{await cloud.database().collection('config').doc(${JSON.stringify(receiptId)}).set({data:{result,at:Date.now(),probe:true}});return result;};
exports.main=async event=>{
if(event.secret!==${JSON.stringify(secret)})return {ok:false,reason:'noauth'};
const db=cloud.database(),owner=${JSON.stringify(owner)},checks={};
const ids={plot:owner+'_plot',season:owner+'_season',cost:owner+'_cost'};
const reqId=owner+'_mas_mvp';
try{
await db.collection('users').doc(owner).set({data:{_openid:owner,status:'active',version:1,accountEpoch:1}});
const issued=await db.runTransaction(txn=>auth.issue(txn,{_id:owner,_openid:owner,status:'active',version:1,accountEpoch:1},'mas-mvp-probe'));
const session={expectedOpenid:owner,sessionToken:issued.sessionToken};
await db.collection('plots').doc(ids.plot).set({data:{_openid:owner,id:ids.plot,name:'隔离东地',area:10}});
await db.collection('seasons').doc(ids.season).set({data:{_openid:owner,id:ids.season,plotId:ids.plot,crop:'wheat',sowDate:'2026-11-01',status:'growing'}});
await db.collection('costs').doc(ids.cost).set({data:{_openid:owner,id:ids.cost,dir:'out',cat:'agri',sub:'化肥',date:'2026-11-01',amount:100,allocations:[{seasonId:ids.season,amount:100}]}});
const input={message:'请只读核对当前季账本和种植季情况，并结合农业知识给出管理建议，不修改任何记录。',reqId,ctxKey:owner+'_thread',source:'test',context:{today:'2026-11-11',currentSeasonId:ids.season,plotId:ids.plot}};
const result=await agent.main(Object.assign({},input,session));
checks.realModel=!!(result.ok&&result.stageDurations&&result.stageDurations.modelCalls>0);
checks.masVersion=!!(result.mas&&result.mas.version==='mas-harness-mvp/1'&&result.mas.readOnly);
checks.twoPackets=!!(result.mas&&result.mas.packetCount>=2&&result.mas.failed===0&&result.mas.succeeded===result.mas.packetCount);
checks.skillVersions=!!(result.mas&&result.mas.skills.length>=2&&result.mas.skills.every(skill=>/^[a-f0-9]{64}$/.test(skill.sha256)));
checks.noBusinessDraft=Array.isArray(result.actions)&&result.actions.length===0;
checks.authoritativeAmount=/100/.test(result.reply||'');
const saved=await db.collection('advisorRequests').where({_openid:owner,reqId}).limit(2).get();
checks.singleOriginalRequest=saved.data.length===1;
const record=saved.data[0]||{},packets=record.mas&&record.mas.packets||[];
checks.checkpointsPersisted=packets.length>=2&&packets.every(packet=>packet.status==='succeeded'&&packet.allowedTools.every(name=>!name.startsWith('draft_')));
checks.parallelOverlap=packets.length>=2&&packets.some((a,index)=>packets.slice(index+1).some(b=>a.startedAt<b.finishedAt&&b.startedAt<a.finishedAt));
const calls=result.stageDurations&&result.stageDurations.modelCalls;
const recovered=await agent.main(Object.assign({},input,session));
checks.originalRecovery=recovered.ok&&recovered.reqId===reqId&&recovered.stageDurations.modelCalls===calls;
checks.idempotentMessages=(await db.collection('advisorMessages').where({_openid:owner}).count()).total===2;
const resumeInput={message:'请只读核对账本和种植季，并结合农业知识给管理建议，不修改任何记录。',reqId:owner+'_resume',ctxKey:owner+'_resume_thread',source:'test',context:{today:'2026-11-11',currentSeasonId:ids.season,plotId:ids.plot}};
await agent.__begin(Object.assign({},resumeInput,session));
await agent.__checkpoint(resumeInput.reqId,{version:'mas-harness-mvp/1',readOnly:true,status:'running'},1,session);
const admitted=await db.collection('advisorRequests').where({_openid:owner,reqId:resumeInput.reqId}).limit(1).get();
await db.collection('advisorRequests').doc(admitted.data[0]._id).update({data:{deadlineAt:1}});
const resumed=await agent.main(Object.assign({},resumeInput,{resume:true},session));
const resumedRows=await db.collection('advisorRequests').where({_openid:owner,reqId:resumeInput.reqId}).limit(1).get();
checks.resumeRealModel=!!(resumed.ok&&resumed.mas&&resumed.mas.packetCount>=2&&resumed.stageDurations.modelCalls>0);
checks.resumeGeneration=resumedRows.data.length===1&&resumedRows.data[0].executionGeneration===2;
const stale=await agent.__finish(resumeInput.reqId,{ok:true,reply:'旧进程不应覆盖',actions:[]},1,session);
checks.staleFinishRejected=stale.reason==='stale_execution';
const resumeMessages=await db.collection('advisorMessages').where({_openid:owner,reqId:resumeInput.reqId}).limit(10).get();
checks.resumeMessageNotOverwritten=resumeMessages.data.filter(message=>message.role==='assistant').length===1&&resumeMessages.data.every(message=>message.text!=='旧进程不应覆盖');
checks.noBusinessWrite=(await db.collection('costs').where({_openid:owner}).count()).total===1&&(await db.collection('logs').where({_openid:owner}).count()).total===0;
return finish({ok:Object.values(checks).every(Boolean),checks,observation:{reqId,modelCalls:calls,mas:result.mas,packets:packets.map(packet=>({packetId:packet.packetId,agent:packet.agent,status:packet.status,startedAt:packet.startedAt,finishedAt:packet.finishedAt,durationMs:packet.durationMs,skill:packet.skill})),reply:result.reply||'',resume:{ok:resumed.ok,reqId:resumed.reqId,generation:resumedRows.data[0]&&resumedRows.data[0].executionGeneration,modelCalls:resumed.stageDurations&&resumed.stageDurations.modelCalls,mas:resumed.mas,reason:resumed.reason||'',diagnostics:resumed.diagnostics||[],reply:resumed.reply||'',recoveredFrom:resumed.recoveredFrom||''},reason:result.reason||'',route:result.route||'',intent:result.intent||'',toolTrace:result.toolTrace||[],queryEvidence:result.queryEvidence||[],diagnostics:result.diagnostics||[]}});
}catch(error){return finish({ok:false,checks,error:{code:error.code||error.errCode||'',message:String(error.message).slice(0,300)}})}
finally{for(const collection of ['plots','seasons','costs','logs','tasks','weather','memory','tags','config','users','advisorThreads','advisorMessages','advisorRequests','advisorActions','advisorProgress','userEvents','businessCommands'])for(;;){const rows=await db.collection(collection).where({_openid:owner}).limit(100).get();if(!rows.data.length)break;await Promise.all(rows.data.map(row=>db.collection(collection).doc(row._id).remove()));}}
};`);
    execFileSync(process.execPath, ['--check', path.join(directory, 'index.js')]);
    execFileSync('zip', ['-q', '-r', path.join(directory, 'code.zip'), '.', '-x', 'code.zip', 'node_modules/*'], { cwd: directory });
    const original = admin.cloud('scf', 'GetFunction', { FunctionName: 'advisorAgent', Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
    admin.cloud('tcb', 'CreateFunction', { FunctionName: name, EnvId: admin.env, Stamp: 'MINI_QCBASE', Code: { ZipFile: fs.readFileSync(path.join(directory, 'code.zip')).toString('base64') }, CodeSource: 'ZipFile', Handler: 'index.main', InstallDependency: 'TRUE', Runtime: original.Runtime, Role: original.Role, Timeout: 180, MemorySize: 256, Environment: original.Environment });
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
    try { admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection("config").doc(' + JSON.stringify(receiptId) + ').remove()' }); } catch (error) { if (!runError) throw error; }
    if (created) {
      try {
        admin.cloud('tcb', 'DeleteFunction', { EnvId: admin.env, FunctionName: name });
        for (let attempt = 0; attempt < 30; attempt++) {
          try { admin.cloud('scf', 'GetFunction', { FunctionName: name, Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16'); execFileSync('sleep', ['1']); }
          catch (error) { if (/not found|ResourceNotFound/i.test(error.message)) { cleaned = true; break; } throw error; }
        }
      } catch (error) { if (!runError) throw error; }
    }
    fs.rmSync(directory, { recursive: true, force: true });
    run.cleanupVerified = cleaned;
  }
}

if (require.main === module) {
  run().then(receipt => {
    const directory = path.join(os.homedir(), '.local/share/agriculture/mas-harness-mvp');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const filename = path.join(directory, 'isolated-cloud-probe.json');
    fs.writeFileSync(filename, JSON.stringify({ observedAt: new Date().toISOString(), evidenceLevel: 'isolated_real_cloud_and_model_not_miniprogram_ui', cleanupVerified: run.cleanupVerified === true, ...receipt }, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ ok: receipt.ok, checks: receipt.checks, cleanupVerified: run.cleanupVerified === true, error: receipt.error, filename }));
    if (!receipt.ok || !run.cleanupVerified) process.exitCode = 1;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { run };

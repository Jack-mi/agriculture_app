const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { createAdmin, ROOT } = require('./cloud-admin');

function verifyLive() {
  const token = process.env.WECHATIDE_TOKEN || fs.readFileSync(path.join(os.homedir(), '.wechatide-token'), 'utf8').trim();
  const marker = 'verify_' + Date.now().toString(36);
  const admin = createAdmin();
  const receipt = { at: new Date().toISOString(), marker, checks: {}, cleanup: false, businessWrites: 0, realUserContentRead: false };
  function evaluate(source) {
    let output;
    try {
      output = execFileSync('wechatide', ['-c', 'codex', 'automation_evaluate', '--project', ROOT, '--fn-source', source, '--token', token], { encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      throw new Error('微信运行时验证失败 (exit ' + error.status + ')');
    }
    const response = JSON.parse(output.slice(output.indexOf('{')));
    if (!response.ok || !response.result.success) throw new Error('微信运行时验证未完成');
    return response.result.result.result;
  }
  let owner;
  const eventId = marker + '_event';
  const weatherId = marker + '_weather';
  const requestId = marker + '_request';
  try {
    owner = evaluate('function(){return wx.getStorageSync("guyuji_openid")}');
    if (!owner) throw new Error('模拟器未登录');
    const prelude = 'const owner=wx.getStorageSync("guyuji_openid"),threadKey=' + JSON.stringify(marker) + ';const call=async(action,data)=>{const response=await wx.cloud.callFunction({name:"userRecords",data:Object.assign({action,expectedOpenid:owner},data)});if(!response.result.ok)throw new Error(response.result.reason);return response.result};';
    for (let offset = 0; offset < 65; offset += 5) {
      const size = Math.min(5, 65 - offset);
      const result = evaluate('async function(){' + prelude + 'const at=Date.now();const messages=Array.from({length:' + size + '},(_,index)=>({id:"m"+(index+' + offset + '),role:"me",text:"isolated verification "+(index+' + offset + '),at:at+index,source:"test"}));const result=await call("putMessages",{threadKey,messages});return {accepted:result.acceptedIds.length}}');
      if (result.accepted !== size) throw new Error('测试消息未完整持久化');
    }
    Object.assign(receipt.checks, evaluate('async function(){' + prelude + 'const first=await call("getMessages",{threadKey,limit:30});const second=await call("getMessages",{threadKey,limit:30,cursor:first.nextCursor});const third=await call("getMessages",{threadKey,limit:30,cursor:second.nextCursor});const ids=[...first.items,...second.items,...third.items].map(item=>item.id);const denied=await wx.cloud.callFunction({name:"userRecords",data:{action:"getMessages",threadKey,expectedOpenid:"not-this-account"}});const original=third.items.find(item=>item.id==="m0");const repeat=await call("putMessages",{threadKey,messages:[{id:original.id,role:original.role,text:original.text,at:original.at,source:original.source}]});const events=await call("putEvents",{events:[{id:' + JSON.stringify(eventId) + ',name:"app_open",at:Date.now(),source:"test",version:"1"}]});return {pagination:first.items.length===30&&second.items.length===30&&third.items.length===5&&new Set(ids).size===65,accountGuard:denied.result.reason==="account_changed",idempotentMessage:repeat.acceptedIds.length===1,eventReceipt:events.acceptedIds.includes(' + JSON.stringify(eventId) + ')}}'));
    Object.assign(receipt.checks, evaluate('async function(){const db=wx.cloud.database(),command=db.command,id=' + JSON.stringify(weatherId) + ';const collection=db.collection("weather");await collection.add({data:{_id:id,plotId:' + JSON.stringify(marker) + ',date:"2026-10-27",t:1,source:"test",updatedAt:1,syncRevision:1,extension:{old:true}}});const created=await collection.doc(id).get();const updated=await collection.where({_id:id,updatedAt:1,syncRevision:1,missing:command.exists(false)}).update({data:{t:2,extension:command.set({new:true}),updatedAt:2,syncRevision:2}});const race=await collection.where({_id:id,updatedAt:1,syncRevision:1}).update({data:{t:99}});await collection.where({_id:id,updatedAt:2,syncRevision:2}).update({data:{extension:command.remove()}});const final=await collection.doc(id).get();await collection.doc(id).remove();return {clientSdkCreate:created.data._id===id,conditionalUpdate:updated.stats.updated===1,concurrentWriteRejected:race.stats.updated===0,replaceAndDeleteField:final.data.t===2&&final.data.extension===undefined}}'));
    Object.assign(receipt.checks, evaluate('async function(){' + prelude + 'const data={message:"只回复：验证收到。不要查询、不要创建任何记录。",context:{ctxKey:threadKey},ctxKey:threadKey,reqId:' + JSON.stringify(requestId) + ',source:"test"};const response=await wx.cloud.callFunction({name:"advisorAgent",data});const stored=await call("getRequest",{reqId:data.reqId});const repeated=await wx.cloud.callFunction({name:"advisorAgent",data});return {requestPersisted:!!stored.request&&stored.request.reqId===data.reqId,requestFinal:!!stored.request&&["succeeded","failed","timed_out"].includes(stored.request.status),sameRequestNotRepeated:repeated.result.reqId===data.reqId&&repeated.result.status===response.result.status,agentSucceeded:response.result.ok===true}}'));
    Object.assign(receipt.checks, evaluate('async function(){' + prelude + 'const cardId=threadKey+"_card",actionId="legacy:"+cardId;await call("putMessages",{threadKey,messages:[{id:"action_protocol",role:"ai",text:"isolated action protocol",at:Date.now(),source:"test",cards:[{id:cardId,type:"plot.create",title:"isolated, never executed",ok:"确认",state:"open",payload:{name:"isolated",area:1}}]}]});const claim=await call("claimAction",{threadKey,cardId,actionId});const repeated=await call("claimAction",{threadKey,cardId,actionId});const fields={actionId,claimToken:claim.claimToken,targets:claim.action.expectedTargets};const prepared=await call("prepareAction",fields);const missing=await call("reconcileAction",{actionId});const mismatch=await wx.cloud.callFunction({name:"userRecords",data:{action:"resumeAction",expectedOpenid:owner,actionId,claimToken:"wrong-token",verifiedUnchanged:true}});const resumed=await call("resumeAction",Object.assign({},fields,{verifiedUnchanged:true}));const unexecuted=await call("finishAction",Object.assign({},fields,{status:"not_executed"}));const resumedAgain=await call("resumeAction",Object.assign({},fields,{verifiedUnchanged:true}));const uncertain=await call("finishAction",Object.assign({},fields,{status:"uncertain"}));const checked=await call("reconcileAction",{actionId});return {actionClaimedOnce:claim.claimed===true&&repeated.claimed===false,actionPrepared:prepared.action.status==="prepared",missingTargetNotCompleted:missing.needsReconciliation===true,actionTokenMismatchRejected:mismatch.result.reason==="claim_mismatch",originalDeviceResume:resumed.claimed===true,unexecutedReceipt:unexecuted.action.status==="not_executed",resumeUnexecuted:resumedAgain.claimed===true,uncertainReceipt:uncertain.action.status==="uncertain",uncertainNotRepeated:checked.needsReconciliation===true}}'));
    Object.assign(receipt.checks, evaluate('async function(){' + prelude + 'await call("deleteThread",{threadKey});const deleted=await call("getMessages",{threadKey,limit:30});const request=await call("getRequest",{reqId:' + JSON.stringify(requestId) + '});const late=await wx.cloud.callFunction({name:"userRecords",data:{action:"putMessages",expectedOpenid:owner,threadKey,messages:[{id:"late",role:"me",text:"verification",at:Date.now(),source:"test"}]}});return {threadDelete:deleted.items.length===0&&request.request===null,lateWriteBlocked:late.result.reason==="thread_deleted"}}'));
  } catch (error) {
    receipt.error = error.message;
    throw error;
  } finally {
    const failures = [];
    if (owner) {
      let sealed = false;
      try {
        sealed = evaluate('async function(){const response=await wx.cloud.callFunction({name:"userRecords",data:{action:"deleteThread",expectedOpenid:wx.getStorageSync("guyuji_openid"),threadKey:' + JSON.stringify(marker) + '}});return response.result.ok===true}') === true;
      } catch (error) { failures.push('seal_thread'); }
      for (const collection of ['advisorMessages', 'advisorRequests', 'advisorActions', 'advisorThreads']) {
        if (!sealed) continue;
        if (collection === 'advisorThreads' && receipt.error) { failures.push('retained_test_thread_seal'); continue; }
        try {
          const filter = JSON.stringify({ _openid: owner, threadKey: marker });
          admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection(' + JSON.stringify(collection) + ').where(' + filter + ').remove()' });
          if (admin.query('db.collection(' + JSON.stringify(collection) + ').where(' + filter + ').get()').rows.length) throw new Error('cleanup_incomplete');
        }
        catch (error) { failures.push(collection); }
      }
      for (const [collection, filter] of [['userEvents', { _openid: owner, id: eventId }], ['weather', { _openid: owner, _id: weatherId }], ['advisorProgress', { _openid: owner, reqId: requestId }]]) {
        try { admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection(' + JSON.stringify(collection) + ').where(' + JSON.stringify(filter) + ').remove()' }); }
        catch (error) { failures.push(collection); }
      }
      receipt.cleanup = failures.length === 0;
    }
    receipt.cleanupFailures = failures;
    receipt.ok = receipt.cleanup && Object.keys(receipt.checks).length > 0 && Object.values(receipt.checks).every(Boolean);
    const directory = path.join(os.homedir(), '.local/share/agriculture');
    const history = path.join(directory, 'live-records-receipts');
    fs.mkdirSync(history, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(history, marker + '.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
    fs.writeFileSync(path.join(directory, 'live-records-status.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
  }
  return receipt;
}

if (require.main === module) {
  try { const receipt = verifyLive(); console.log(JSON.stringify(receipt)); if (!receipt.ok) process.exitCode = 1; }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { verifyLive };

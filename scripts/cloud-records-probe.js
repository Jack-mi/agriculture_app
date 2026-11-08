const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, ROOT } = require('./cloud-admin');

function probe(options) {
  options = options || {};
  const admin = createAdmin();
  const name = 'recordsProbe' + Date.now().toString(36);
  const secret = crypto.randomBytes(32).toString('hex');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-records-probe-'));
  const filename = path.join(directory, 'code.zip');
  const owners = ['probe_' + name + '_a', 'probe_' + name + '_b'];
  let created = false;
  try {
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/service.js'), path.join(directory, 'service.js'));
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/auth.js'), path.join(directory, 'auth.js'));
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/business.js'), path.join(directory, 'business.js'));
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/error-info.js'), path.join(directory, 'error-info.js'));
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/advisorAgent/records.js'), path.join(directory, 'records.js'));
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/package.json'), path.join(directory, 'package.json'));
    fs.writeFileSync(path.join(directory, 'index.js'), `const cloud = require('wx-server-sdk');
const {createService}=require('./service');
const {createRecords}=require('./records');
const auth=require('./auth');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
exports.main=async event=>{
if(event.secret!==${JSON.stringify(secret)})return {ok:false,reason:'noauth'};
const db=cloud.database(),storage=require('@cloudbase/node-sdk').init({env:cloud.DYNAMIC_CURRENT_ENV}),rawService=createService(db,undefined,storage),records=createRecords(db),sessions={};
const service={dispatch:(owner,event)=>rawService.dispatch(owner,Object.assign({},event,sessions[owner]))};
const first=${JSON.stringify(owners[0])},second=${JSON.stringify(owners[1])},at=Date.now();
try{
for(const owner of [first,second]){
const user={_id:owner,_openid:owner,status:'active',version:1,accountEpoch:1};
await db.collection('users').doc(owner).set({data:{_openid:owner,status:'active',version:1,accountEpoch:1}});
const issued=await db.runTransaction(txn=>auth.issue(txn,user,'isolated-probe'));
sessions[owner]={expectedOpenid:owner,sessionToken:issued.sessionToken};
}
if(${options.logsOnly === true}){
const event={id:'log_fixture',name:'runtime_error',at,source:'test',status:'failed',version:'1',appVersion:'0.11.1',envVersion:'trial',diagnostic:{stage:'voice.recognize',code:'unknown',nativeCode:'-30003'}};
const firstPut=await service.dispatch(first,{action:'putEvents',events:[event]});
await service.dispatch(first,{action:'putEvents',events:[event]});
const before=await service.dispatch(first,{action:'getEvents'});
const other=await service.dispatch(second,{action:'getEvents'});
let denied=false;
try{await service.dispatch(first,{action:'putEvents',events:[Object.assign({},event,{id:'bad',diagnostic:{stage:'voice.recognize',code:'unknown',message:'fixture forbidden'}})]})}catch(error){denied=error.code==='badargs'}
const oldId=require('crypto').createHash('sha256').update(first+'expired').digest('hex');
await db.collection('userEvents').doc(oldId).set({data:{_openid:first,id:'expired',name:'runtime_error',expiresAt:at-1,at:at-15*86400000,source:'test',version:'1'}});
await service.dispatch(first,{action:'putEvents',events:[event]});
const expired=await db.collection('userEvents').doc(oldId).get().then(()=>false).catch(()=>true);
const reqId='probeDiagnosticRequest';
await records.begin(first,{message:'fixture only',reqId,threadKey:'probe_diagnostic',source:'test'},[]);
const diagnostic={stage:'ai.tool',code:'upstream',httpStatus:503};
const final=await records.finish(first,reqId,{ok:true,reply:'fixture only',diagnostics:[diagnostic,diagnostic]},'fixture',[]);
const saved=await service.dispatch(first,{action:'getRequest',reqId});
const checks={logStored:firstPut.acceptedIds.includes(event.id),logIdempotence:before.items.length===1,nativeCodePreserved:before.items[0].diagnostic.nativeCode==='-30003',serverExpiry:before.items[0].expiresAt>=at+14*86400000,foreignOwnerDenied:other.items.length===0,sensitiveFieldDenied:denied,lazyCleanup:expired,aiToolDiagnosticRetained:!!saved.request&&saved.request.diagnostics.length===1&&saved.request.diagnostics[0].httpStatus===503&&final.diagnostics.length===1};
return {ok:Object.values(checks).every(Boolean),checks};
}
const messages=Array.from({length:65},(_,index)=>({id:'m'+index,role:'me',text:'isolated probe '+index,at:at+index,source:'test'}));
for(let offset=0;offset<messages.length;offset+=30)await service.dispatch(first,{action:'putMessages',threadKey:'probe',messages:messages.slice(offset,offset+30)});
const page=await service.dispatch(first,{action:'getMessages',threadKey:'probe',limit:30});
const next=await service.dispatch(first,{action:'getMessages',threadKey:'probe',limit:30,cursor:page.nextCursor});
const other=await service.dispatch(second,{action:'getMessages',threadKey:'probe',limit:30});
await service.dispatch(first,{action:'putMessages',threadKey:'probe',messages:[messages[0]]});
const events=await service.dispatch(first,{action:'putEvents',events:[{id:'event1',name:'app_open',at,source:'test',version:'1'}]});
const begin=await records.begin(first,{message:'test request',reqId:'probeReq',threadKey:'probe',source:'test'});
const final=await records.finish(first,'probeReq',{ok:true,reply:'test reply',actions:[],toolTrace:['农事决策:query_plots']},'test-model',[]);
const repeat=await records.begin(first,{message:'test request',reqId:'probeReq',threadKey:'probe',source:'test'});
const foreign=await service.dispatch(second,{action:'getRequest',reqId:'probeReq'});
const businessId='probe_'+require('crypto').createHash('sha256').update(first).digest('hex');
const business={id:businessId,note:'isolated probe',aiActions:{'req:a0':true},attachments:[]};
await service.dispatch(first,{action:'writeBusiness',collection:'costs',id:businessId,previous:null,next:business});
const stored=await service.dispatch(first,{action:'readBusiness',collection:'costs',id:businessId});
let forgedDenied=false,foreignDenied=false;
try{await rawService.dispatch(first,{action:'readBusiness',collection:'costs',id:businessId})}catch(error){forgedDenied=error.code==='noauth'}
try{await service.dispatch(second,{action:'readBusiness',collection:'costs',id:businessId})}catch(error){foreignDenied=error.code==='forbidden'}
const registration={action:'registerSubscriptions',registrationId:'probe_all_kinds',kinds:['weather','alert','task']};
const registered=await service.dispatch(first,registration),registeredAgain=await service.dispatch(first,registration);
let registrationConflict=false;
try{await service.dispatch(first,Object.assign({},registration,{kinds:['weather']}))}catch(error){registrationConflict=error.code==='id_conflict'}
const otherUser=(await db.collection('users').doc(second).get()).data;
const ticket=await service.dispatch(first,{action:'prepareFile',kind:'attachments',costId:businessId,size:8});
let uncommittedDenied=false;
try{await service.dispatch(first,{action:'getFileURLs',fileIDs:[ticket.fileID]})}catch(error){uncommittedDenied=error.code==='forbidden'}
await db.collection('config').doc('session_'+auth.digest(sessions[first].sessionToken)).update({data:{revokedAt:Date.now()}});
let revokedDenied=false;
try{await service.dispatch(first,{action:'readBusiness',collection:'costs',id:businessId})}catch(error){revokedDenied=error.code==='session_revoked'}
const checks={pagination:page.items.length===30&&next.items.length===30&&page.nextCursor!==next.nextCursor,isolation:other.items.length===0&&foreign.request===null,eventReceipt:events.acceptedIds.includes('event1'),durableRequest:begin.started&&final.ok&&!repeat.started,businessWithColonKey:stored.record.aiActions['req:a0']===true,missingSessionDenied:forgedDenied,foreignBusinessDenied:foreignDenied,subscriptionIdempotence:['weather','alert','task'].every(kind=>registered.user.subs[kind]===1&&registeredAgain.user.subs[kind]===1)&&registered.version===registeredAgain.version,subscriptionOwnerIsolation:!otherUser.subs,subscriptionConflictDenied:registrationConflict,uploadTicket:ticket.ok&&ticket.url.startsWith('https://')&&typeof ticket.formData['x-cos-meta-fileid']==='string'&&!!ticket.formData['x-cos-meta-fileid'],uncommittedFileDenied:uncommittedDenied,revokedSessionDenied:revokedDenied};
return {ok:Object.values(checks).every(Boolean),checks};
}catch(error){return {ok:false,stage:'probe',code:error.code||error.errCode||'',message:String(error.message).slice(0,400)}}
finally{for(const collection of ['advisorThreads','advisorMessages','advisorRequests','advisorActions','userEvents','costs','config','users'])for(const owner of [first,second]){await db.collection(collection).where({_openid:owner}).remove();const count=await db.collection(collection).where({_openid:owner}).count();if(count.total!==0)throw new Error('probe_cleanup_failed');}}
};`);
    execFileSync(process.execPath, ['--check', path.join(directory, 'index.js')]);
    execFileSync('zip', ['-q', '-r', filename, 'index.js', 'records.js', 'service.js', 'auth.js', 'business.js', 'error-info.js', 'package.json'], { cwd: directory });
    const original = admin.cloud('scf', 'GetFunction', { FunctionName: 'login', Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
    admin.cloud('tcb', 'CreateFunction', { FunctionName: name, EnvId: admin.env, Stamp: 'MINI_QCBASE', Code: { ZipFile: fs.readFileSync(filename).toString('base64') }, CodeSource: 'ZipFile', Handler: 'index.main', InstallDependency: 'TRUE', Runtime: original.Runtime, Role: original.Role, Timeout: 60, MemorySize: 256 });
    created = true;
    let active = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      const status = admin.cloud('scf', 'GetFunction', { FunctionName: name, Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
      if (status.Status === 'Active') { active = true; break; }
      execFileSync('sleep', ['2']);
    }
    if (!active) throw new Error('测试函数尚未可用');
    const result = admin.cloud('scf', 'Invoke', { FunctionName: name, Namespace: admin.env, InvocationType: 'RequestResponse', ClientContext: JSON.stringify({ secret }) }, '2018-04-16').Result;
    const response = JSON.parse(result.RetMsg);
    if (typeof response.ok !== 'boolean') throw new Error('探针运行异常，未取得验证回执');
    const receipt = { at: new Date().toISOString(), ...response, cleanup: true, productionUserWrites: 0 };
    fs.writeFileSync(path.join(os.homedir(), '.local/share/agriculture', options.logsOnly ? 'log-probe-status.json' : 'records-probe-status.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
    return receipt;
  } finally {
    if (created) admin.cloud('tcb', 'DeleteFunction', { EnvId: admin.env, FunctionName: name });
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try { const receipt = probe({ logsOnly: process.argv.includes('--logs-only') }); console.log(JSON.stringify(receipt)); if (!receipt.ok) process.exitCode = 1; } catch (error) { console.error('隔离记录探针未通过；请核对私有回执和云函数状态。'); process.exitCode = 1; }
}

module.exports = { probe };

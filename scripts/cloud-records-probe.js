const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, ROOT } = require('./cloud-admin');

function probe() {
  const admin = createAdmin();
  const name = 'recordsProbe' + Date.now().toString(36);
  const secret = crypto.randomBytes(32).toString('hex');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-records-probe-'));
  const filename = path.join(directory, 'code.zip');
  const owners = ['probe_' + name + '_a', 'probe_' + name + '_b'];
  let created = false;
  try {
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/service.js'), path.join(directory, 'service.js'));
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/advisorAgent/records.js'), path.join(directory, 'records.js'));
    fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords/package.json'), path.join(directory, 'package.json'));
    fs.writeFileSync(path.join(directory, 'index.js'), `const cloud = require('wx-server-sdk');
const {createService}=require('./service');
const {createRecords}=require('./records');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
exports.main=async event=>{
if(event.secret!==${JSON.stringify(secret)})return {ok:false,reason:'noauth'};
const db=cloud.database(),service=createService(db),records=createRecords(db);
const first=${JSON.stringify(owners[0])},second=${JSON.stringify(owners[1])},at=Date.now();
try{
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
const checks={pagination:page.items.length===30&&next.items.length===30&&page.nextCursor!==next.nextCursor,isolation:other.items.length===0&&foreign.request===null,eventReceipt:events.acceptedIds.includes('event1'),durableRequest:begin.started&&final.ok&&!repeat.started};
return {ok:Object.values(checks).every(Boolean),checks};
}catch(error){return {ok:false,stage:'probe',code:error.code||error.errCode||'',message:String(error.message).slice(0,400)}}
finally{for(const collection of ['advisorThreads','advisorMessages','advisorRequests','advisorActions','userEvents'])for(const owner of [first,second])await db.collection(collection).where({_openid:owner}).remove();}
};`);
    execFileSync('zip', ['-q', '-r', filename, 'index.js', 'records.js', 'service.js', 'package.json'], { cwd: directory });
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
    const receipt = { at: new Date().toISOString(), ...JSON.parse(result.RetMsg), productionUserWrites: 0 };
    fs.writeFileSync(path.join(os.homedir(), '.local/share/agriculture/records-probe-status.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
    return receipt;
  } finally {
    if (created) admin.cloud('tcb', 'DeleteFunction', { EnvId: admin.env, FunctionName: name });
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try { const receipt = probe(); console.log(JSON.stringify(receipt)); if (!receipt.ok) process.exitCode = 1; } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { probe };

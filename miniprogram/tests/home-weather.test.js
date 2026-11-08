const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
function fixture() {
  const calls = [], listeners = [];
  let pendingLocation, pendingChoice, action;
  const auth = { publicForecast: async position => { calls.push(position); return { result: { ok: true, days: [{date:'2026-11-07',tmin:-5,tmax:8,p:null}] } }; } };
  const wx = {
    getLocation: options => { pendingLocation = options; },
    chooseLocation: options => { pendingChoice = options; },
    showActionSheet: options => { action = options; }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../utils/home-weather.js'),'utf8'), { module, require: name => name === './auth.js' ? auth : {today:()=> '2026-11-07'}, wx, setTimeout, clearTimeout, Date, Promise });
  module.exports.subscribe(value => listeners.push(value));
  return { weather: module.exports, calls, listeners, auth, wx, located: result => pendingLocation.success(result), denied: () => pendingLocation.fail({errMsg:'getLocation:fail auth deny'}), chosen: result => pendingChoice.success(result), choiceCancelled:()=>pendingChoice.fail({errMsg:'chooseLocation:fail cancel'}), action:()=>action };
}
test('homepage requests the user current GPS position once and never a plot name or saved test coordinate', async () => {
  const f=fixture(),first=f.weather.start();
  assert.equal(f.weather.start(),first);
  f.located({latitude:31.2,longitude:121.4});
  await first;
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].coordinateSystem,'wgs84');
  assert.equal(f.calls[0].lat,31.2);
  assert.match(f.weather.state().line,/当前位置.*-5–8℃.*雨量缺测/);
  assert.doesNotMatch(f.weather.state().line,/测试位置|东地|无雨/);
});
test('denied location stays actionable without re-prompting on every page show and retries on click',async()=>{
  const f=fixture(),first=f.weather.start();f.denied();await first;
  assert.equal(f.weather.state().status,'locationFailed');
  assert.match(f.weather.state().line,/重新定位或选位置/);
  await f.weather.start();assert.equal(f.calls.length,0);
  f.weather.options();f.action().success({tapIndex:0});
  f.located({latitude:30,longitude:120});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.calls.length,1);
  assert.equal(f.weather.state().status,'ready');
});
test('manual map selection is separate, uses GCJ02, cancellation preserves the prior weather',async()=>{
  const f=fixture(),first=f.weather.start();f.located({latitude:30,longitude:120});await first;
  const before=f.weather.state(),cancel=f.weather.choose();f.choiceCancelled();await cancel;
  assert.equal(f.weather.state().line,before.line);
  const selected=f.weather.choose();f.chosen({latitude:40,longitude:116,name:'用户所选位置'});await selected;
  assert.equal(f.calls.at(-1).coordinateSystem,'gcj02');
  assert.equal(f.calls.at(-1).lat,40);
  assert.match(f.weather.state().line,/用户所选位置/);
});
test('late auto-location cannot overwrite the newly selected weather position',async()=>{
  const f=fixture(),first=f.weather.start(),manual=f.weather.choose();
  f.chosen({latitude:40,longitude:116,name:'新位置'});await manual;
  f.located({latitude:30,longitude:120});await first;
  assert.match(f.weather.state().line,/新位置/);
  assert.equal(f.calls.length,1);
});
test('page onShow cannot replace an unfinished manual position or its weather request',async()=>{
  const f=fixture(),first=f.weather.start();f.located({latitude:30,longitude:120});await first;
  let finish;
  f.auth.publicForecast=()=>new Promise(resolve=>{finish=resolve;});
  const selected=f.weather.choose();assert.equal(f.weather.start(),selected);
  f.chosen({latitude:40,longitude:116,name:'手选北京'});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(f.weather.start(),selected);
  finish({result:{ok:true,days:[{date:'2026-11-07',tmin:1,tmax:8,p:0}]}});
  await selected;assert.match(f.weather.state().line,/手选北京/);
});
test('empty rainfall and missing forecast days do not imply a dry week; zero and negative temperatures are valid',()=>{
  const f=fixture(),days=[{date:'2026-11-07',tmin:-2,tmax:0,p:0}];
  const line=f.weather.lineFor(days,{mode:'auto'});
  assert.match(line,/-2–0℃.*今天无雨/);assert.doesNotMatch(line,/未来7天无雨/);
});
test('manual weather network failure keeps the selected position and does not claim map selection failed',async()=>{
  const f=fixture();f.auth.publicForecast=async()=>{throw new Error('offline');};
  const selected=f.weather.choose();f.chosen({latitude:40,longitude:116,name:'用户选点'});await selected;
  assert.equal(f.weather.state().status,'weatherFailed');
  assert.equal(f.weather.state().position.name,'用户选点');
  assert.match(f.weather.state().line,/天气获取失败/);
});
function cloudFixture(platformContext = {OPENID:'platform-owner'}) {
  let requestedUrl, verifications=0;
  const cloud={init(){},database:()=>({}),getWXContext:()=>platformContext};
  const auth={verify:async()=>{verifications++;throw Object.assign(new Error('noauth'),{code:'noauth'});}};
  const https={get(url,callback){requestedUrl=url;const req=new EventEmitter();req.destroy=error=>req.emit('error',error);process.nextTick(()=>{const res=new EventEmitter();res.statusCode=200;callback(res);res.emit('data',Buffer.from(JSON.stringify({daily:{time:['2026-11-07'],temperature_2m_min:[-5],temperature_2m_max:[2]}})));res.emit('end');});return req;}};
  const exports={};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../cloudfunctions/weatherForecast/index.js'),'utf8'),{exports,require:name=>name==='wx-server-sdk'?cloud:name==='./auth'?auth:https,Buffer,setTimeout,clearTimeout,console});
  return {main:exports.main,url:()=>requestedUrl,verifications:()=>verifications};
}
test('guest weather accepts only the public position action and never authenticates or writes personal records',async()=>{
  const f=cloudFixture(),result=await f.main({mode:'current_location',lat:31,lng:121,coordinateSystem:'wgs84'});
  assert.equal(result.ok,true);assert.equal(result.days[0].p,null);assert.equal(result.days[0].tmin,-5);assert.equal(f.verifications(),0);
  assert.match(f.url(),/latitude=31&longitude=121/);
  const invalid = await f.main({mode:'current_location',lat:31,lng:121,plotId:'private'});
  assert.equal(invalid.ok,false);assert.equal(invalid.parameterIssue,'unsupported_fields');assert.deepEqual([...invalid.unsupportedFields],['plotId']);assert.doesNotMatch(JSON.stringify(invalid),/private/);
  assert.equal((await f.main({lat:31,lng:121})).reason,'noauth');assert.equal(f.verifications(),1);
});
test('public weather ignores platform userInfo and never uses a claimed identity to read private records',async()=>{
  const f=cloudFixture();
  const result=await f.main({mode:'current_location',lat:31,lng:121,userInfo:{openId:'untrusted-other',appId:'untrusted',unionId:'ignored'},tcbContext:{OPENID:'untrusted-other',ENV:'untrusted-env'}});
  assert.equal(result.ok,true);assert.equal(f.verifications(),0);
  assert.match(f.url(),/latitude=31&longitude=121/);
  assert.equal((await f.main({mode:'current_location',lat:31,lng:121,userInfo:{openId:'untrusted-other'},tcbContext:{plotId:'ignored-private'},plotId:'private'})).ok,false);
});
test('userInfo and tcbContext cannot supply a missing trusted platform identity',async()=>{
  const f=cloudFixture({});
  const result=await f.main({mode:'current_location',lat:31,lng:121,userInfo:{openId:'claimed-owner'},tcbContext:{OPENID:'claimed-owner'}});
  assert.equal(result.ok,false);assert.equal(result.parameterIssue,'missing_platform_identity');assert.equal(f.url(),undefined);assert.equal(f.verifications(),0);
});
test('weather rejects blank or invalid coordinates and converts manually selected GCJ02 to GPS for upstream',async()=>{
  const f=cloudFixture();
  for(const lat of ['',null,91,NaN]) { const result=await f.main({mode:'current_location',lat,lng:121});assert.equal(result.ok,false);assert.equal(result.parameterIssue,'invalid_position'); }
  const result=await f.main({mode:'current_location',lat:39.908823,lng:116.39747,coordinateSystem:'gcj02'});
  assert.equal(result.ok,true);
  const url=new URL(f.url()),latitude=Number(url.searchParams.get('latitude')),longitude=Number(url.searchParams.get('longitude'));
  assert.ok(Math.abs(latitude-39.90742)<0.0002);assert.ok(Math.abs(longitude-116.39123)<0.0002);
});

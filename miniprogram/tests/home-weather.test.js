const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
function fixture() {
  const calls = [], listeners = [];
  let pendingLocation, pendingChoice, action;
  const auth = { publicForecast: async position => { calls.push(position); return { result: { ok: true, place: { label: '上海市 · 浦东新区' }, days: [{date:'2026-11-07',tmin:-5,tmax:8,p:null}] } }; } };
  const wx = {
    getLocation: options => { pendingLocation = options; },
    chooseLocation: options => { pendingChoice = options; },
    showActionSheet: options => { action = options; }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../utils/home-weather.js'),'utf8'), { module, require: name => name === './auth.js' ? auth : {today:()=> '2026-11-07'}, wx, setTimeout, clearTimeout, Date, Promise });
  module.exports.subscribe(value => listeners.push(value));
  return { weather: module.exports, calls, listeners, auth, wx, pending: () => pendingLocation, located: result => pendingLocation.success(result), denied: () => pendingLocation.fail({errMsg:'getLocation:fail auth deny'}), chosen: result => pendingChoice.success(result), choiceCancelled:()=>pendingChoice.fail({errMsg:'chooseLocation:fail cancel'}), action:()=>action };
}
test('homepage requests the user current GPS position once and never a plot name or saved test coordinate', async () => {
  const f=fixture(),first=f.weather.start();
  assert.equal(f.weather.start(),first);
  assert.equal(f.pending().isHighAccuracy, true);
  assert.equal(f.pending().highAccuracyExpireTime, 5000);
  f.located({latitude:31.2,longitude:121.4});
  await first;
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].coordinateSystem,'gcj02');
  assert.equal(f.calls[0].resolvePlace,true);
  assert.equal(f.calls[0].lat,31.2);
  assert.match(f.weather.state().line,/上海市 · 浦东新区.*-5–8℃.*雨量缺测/);
  assert.doesNotMatch(f.weather.state().line,/GPS|°N|°E/);
  assert.equal(f.weather.state().range, '-5–8℃');
  assert.doesNotMatch(f.weather.state().line,/测试位置|东地|无雨/);
});
test('unresolved auto location never exposes GPS coordinates and stays retryable', async () => {
  const f = fixture();
  f.auth.publicForecast = async () => ({ result: { ok: true, days: [{ date: '2026-11-07', tmin: 1, tmax: 5, p: 0 }] } });
  const first = f.weather.start();
  f.located({ latitude: 40.0216, longitude: 116.4677 });
  await first;
  assert.equal(f.weather.state().position.name, '');
  assert.equal(f.weather.state().position.placeFailed, true);
  // 坐标拿到了就是定位成功：地名没查出来只能说「已定位」，绝不能说成定位有问题或待确认
  assert.match(f.weather.state().line, /已定位/);
  assert.doesNotMatch(f.weather.state().line, /位置待确认|定位未成功|定位失败|未定位/);
  assert.doesNotMatch(JSON.stringify(f.weather.state().line), /GPS|40\.0216|116\.4677|°N|°E/);
});
test('domestic place appears before slow weather and survives weather failure', async () => {
  const f = fixture();
  let finishWeather;
  const placeCalls = [];
  f.auth.publicPlace = async position => { placeCalls.push(position); return { result: { ok: true, place: { label: '北京市 · 朝阳区', source: 'TencentLBS' } } }; };
  f.auth.publicForecast = () => new Promise(resolve => { finishWeather = resolve; });
  const first = f.weather.start(); f.located({ latitude: 39.9219, longitude: 116.44355 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.weather.state().position.name, '北京市 · 朝阳区');
  assert.equal(f.weather.state().status, 'weather');
  assert.equal(placeCalls.length, 1);
  finishWeather({ result: { ok: false, reason: 'upstream', days: [] } });
  await first;
  assert.equal(f.weather.state().status, 'weatherFailed');
  assert.equal(f.weather.state().position.name, '北京市 · 朝阳区');
  assert.equal(f.weather.state().position.placeFailed, false);
});
test('late domestic geocoding cannot overwrite a newer manually selected position', async () => {
  const f = fixture(); let finishPlace;
  f.auth.publicPlace = () => new Promise(resolve => { finishPlace = resolve; });
  const first = f.weather.start(); f.located({ latitude: 31, longitude: 121 });
  await new Promise(resolve => setImmediate(resolve));
  const manual = f.weather.choose(); f.chosen({ latitude: 40, longitude: 116, name: '新选地块' }); await manual;
  finishPlace({ result: { ok: true, place: { label: '旧位置' } } }); await first;
  assert.equal(f.weather.state().position.name, '新选地块');
  assert.equal(f.weather.state().position.latitude, 40);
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
test('an explicit refresh retries the manually picked point without acquiring device location', async () => {
  const f = fixture();
  f.wx.getLocation = () => assert.fail('retry must not change the forecast location');
  const selected = f.weather.choose();
  f.chosen({ latitude: 40, longitude: 116, name: '手选地点' });
  await selected;
  f.auth.publicForecast = async () => { throw new Error('offline'); };
  f.weather.options();
  assert.equal(f.action().itemList.at(-1), '刷新所选位置天气');
  f.action().success({ tapIndex: 3 });
  await f.weather.start();
  assert.equal(f.weather.state().status, 'weatherFailed');
  assert.equal(f.weather.state().position.name, '手选地点');
  let retryPosition;
  f.auth.publicForecast = async position => {
    retryPosition = position;
    return { result: { ok: true, days: [{ date: '2026-11-07' }] } };
  };
  f.action().success({ tapIndex: 3 });
  await f.weather.start();
  assert.equal(retryPosition.lat, 40);
  assert.equal(retryPosition.resolvePlace, undefined);
  assert.equal(f.weather.state().status, 'ready');
});
test('the automatic location displays only the name returned for the current request', async () => {
  const f = fixture();
  f.auth.publicForecast = async () => ({ result: { ok: false, place: { label: '德州市 · 陵城区' } } });
  const auto = f.weather.start();
  f.located({ latitude: 37.44, longitude: 116.36, name: 'not a trusted label' });
  await auto;
  assert.equal(f.weather.state().position.name, '德州市 · 陵城区');
  assert.equal(f.weather.state().current, null);
  assert.equal(f.weather.state().status, 'weatherFailed');
  f.auth.publicForecast = async () => ({ result: { ok: true, days: [{ date: '2026-11-07' }], place: { label: '服务器解析名' } } });
  const manual = f.weather.choose();
  f.chosen({ latitude: 39, longitude: 116, name: '我选的地点' });
  await manual;
  assert.equal(f.weather.state().position.name, '我选的地点');
});

test('a simulator calibration label is retained only when the location provider supplies it', async () => {
  const f = fixture();
  f.auth.publicForecast = async () => ({ result: { ok: true, days: [{ date: '2026-11-07' }], place: null } });
  const first = f.weather.start();
  f.located({ latitude: 39.999, longitude: 116.470, name: '望京' });
  await first;
  assert.equal(f.weather.state().position.name, '望京');
});
test('a missing reverse-geocoded place stays explicitly unresolved without exposing coordinates', async () => {
  const f = fixture();
  f.auth.publicForecast = async () => ({ result: { ok: false, place: null } });
  const first = f.weather.start();
  f.located({ latitude: 39.9219, longitude: 116.44355 });
  await first;
  assert.equal(f.weather.state().position.name, '');
  assert.equal(f.weather.state().position.placeFailed, true);
  assert.doesNotMatch(JSON.stringify(f.weather.state()), /GPS|°N|°E/);
});
test('stored plot weather is an honest daily fallback, never a current-location substitute', () => {
  const f = fixture();
  const fallback = f.weather.storedFallback(
    [{ plotId: 'p1' }, { plotId: 'p2' }],
    [{ id: 'p1', name: '东大块' }, { id: 'p2', name: '河西地' }],
    (plotId, date) => plotId === 'p2' && date === '2026-11-07' ? { t: 1.2, tmin: -1.9, tmax: 4.9, wind: 2, weatherCode: 3 } : null,
    '2026-11-07'
  );
  assert.equal(fallback.position, undefined);
  assert.equal(fallback.current.temperatureC, 1.2);
  assert.equal(fallback.range, '-2–5℃');
  assert.equal(fallback.current.isDay, true);
  assert.doesNotMatch(JSON.stringify(fallback), /当前位置/);
  assert.equal(f.weather.storedFallback([{ plotId: 'p1' }], [{ id: 'p1' }], () => ({ t: null, tmin: null, tmax: null }), '2026-11-07'), null);
});
function cloudFixture(platformContext = {OPENID:'platform-owner'}, options = {}) {
  let requestedUrl, verifications=0;
  const calls = [];
  const weatherCalls = [];
  const qweather = {
    daily: async (lat, lng, days) => { weatherCalls.push({ kind: 'daily', lat, lng, days }); return options.qweatherDays || [{ date: '2026-11-07', t: 2, tmin: -5, tmax: 2, p: null, wind: 10, weatherCode: 100, precipProbabilityPct: 0 }]; },
    current: async (lat, lng) => { weatherCalls.push({ kind: 'current', lat, lng }); return options.qweatherCurrent || { time: '2026-11-07T10:00+08:00', temperatureC: 2, apparentTemperatureC: 0, weatherCode: 100, isDay: true, windKmh: 36 }; },
    hourly: async (lat, lng, hours) => { weatherCalls.push({ kind: 'hourly', lat, lng, hours }); return options.qweatherHourly || []; }
  };
  const cloud={init(){},database:()=>({}),getWXContext:()=>platformContext};
  const auth={verify:async()=>{verifications++;if(!options.authenticated)throw Object.assign(new Error('noauth'),{code:'noauth'});},read:async(_,collection,id)=>collection==='plots'&&options.plots?.[id]};
  const https={get(url,...args){requestedUrl=url;calls.push(url);const callback=args.at(-1),req=new EventEmitter();req.destroy=error=>req.emit('error',error);process.nextTick(()=>{const res=new EventEmitter(),geocoder=url.startsWith('https://apis.map.qq.com/'),bigDataCloud=url.startsWith('https://api.bigdatacloud.net/'),nominatim=url.startsWith('https://nominatim.openstreetmap.org/');res.statusCode=geocoder&&options.placeStatus||200;callback(res);res.emit('data',Buffer.from(JSON.stringify(geocoder?options.place:bigDataCloud?(options.bigDataCloud||{}):nominatim?(options.nominatim||{}):{...options.meteo,daily:{time:['2026-11-07'],temperature_2m_min:[-5],temperature_2m_max:[2],wind_speed_10m_max:[10],...((options.meteo||{}).daily||{})}})));res.emit('end');});return req;}};
  const nativeRequire = createRequire(path.join(__dirname, '../../cloudfunctions/weatherForecast/index.js'));
  const exports={};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../cloudfunctions/weatherForecast/index.js'),'utf8'),{exports,require:name=>name==='wx-server-sdk'?cloud:name==='./auth'?auth:name==='./weather-position'?nativeRequire(name):name==='./qweather'?qweather:https,Buffer,URLSearchParams,process:{env:options.env||{}},setTimeout,clearTimeout,console});
  const dailyCall = () => weatherCalls.find(call => call.kind === 'daily');
  return {main:exports.main,url:()=>requestedUrl,verifications:()=>verifications,calls,weatherCalls,dailyCall};
}
test('server reverse geocoding sends rounded GCJ-02, returns only an administrative label and degrades independently', async () => {
  const event = { mode: 'current_location', lat: 37.445321, lng: 116.366123, coordinateSystem: 'gcj02', includeCurrent: true, resolvePlace: true };
  const env = { TENCENT_LBS_WEB_SERVICE_KEY: 'fixture-key' };
  const place = { status: 0, result: { address: '不返回门牌号', address_component: { city: '德州市', district: '陵城区', province: '山东省' }, address_reference: { town: { title: '义渡口镇', _distance: 0 } }, location: { lat: 37.445321, lng: 116.366123 } } };
  const good = cloudFixture(undefined, { env, place });
  const result = await good.main(event);
  assert.equal(result.place.label, '德州市 · 陵城区');
  assert.doesNotMatch(JSON.stringify(result), /fixture-key|门牌号|37\.445321/);
  const request = new URL(good.calls[0]);
  assert.equal(request.hostname, 'apis.map.qq.com');
  assert.equal(request.searchParams.get('location'), '37.44532,116.36612');
  assert.equal(request.searchParams.get('get_poi'), '0');
  const failed = cloudFixture(undefined, { env, place: { status: 110 } });
  const logged = [];
  const realLog = console.log;
  console.log = line => logged.push(line);
  let fallback;
  try { fallback = await failed.main(event); } finally { console.log = realLog; }
  assert.equal(fallback.ok, true);
  assert.equal(fallback.place, null);
  // 腾讯失败原因独立保留；不能掉到境外兜底。
  assert.equal(fallback.placeIssue, 'tencent_status_110');
  const trace = logged.map(line => { try { return JSON.parse(line); } catch (error) { return null; } }).find(item => item && item.evt === 'weatherForecast');
  assert.ok(trace, '应输出一行结构化日志');
  assert.equal(trace.tencent, 'tencent_status_110');
  assert.equal(trace.tencentKey, true);
  assert.equal(trace.place.ok, false);
  assert.doesNotMatch(logged.join('\n'), /fixture-key/);
  const unset = cloudFixture();
  await unset.main(event);
  assert.equal(unset.calls.length, 0);
  assert.equal(unset.weatherCalls.length, 2);
  const noOptIn = cloudFixture(undefined, { env, place });
  await noOptIn.main({ ...event, resolvePlace: false });
  assert.equal(noOptIn.calls.length, 0);
  assert.equal(noOptIn.weatherCalls.length, 2);
});
test('missing Tencent key never sends location to a foreign geocoding service', async () => {
  const f = cloudFixture();
  const result = await f.main({ mode: 'current_location', lat: 40.0216, lng: 116.4677, coordinateSystem: 'gcj02', includeCurrent: true, resolvePlace: true });
  assert.equal(result.place, null);
  assert.equal(result.placeIssue, 'tencent_not_configured');
  assert.equal(f.calls.length, 0);
  assert.equal(f.weatherCalls.length, 2); // 日预报 + 实时；地名缺配置不能出境兜底。
  assert.ok(f.calls.every(url => !/bigdatacloud|nominatim/.test(url)));
  assert.doesNotMatch(JSON.stringify(result.place), /40\.0216|116\.4677/);
});
test('place-only resolves domestically without waiting for or requesting weather', async () => {
  const f = cloudFixture(undefined, { env: { TENCENT_LBS_WEB_SERVICE_KEY: 'fixture-key' }, place: { status: 0, result: { address_component: { city: '北京市', district: '朝阳区', street: '不返回街道' } } } });
  const event = { mode: 'current_location', lat: 39.9219, lng: 116.44355, coordinateSystem: 'gcj02', placeOnly: true, resolvePlace: true };
  const result = await f.main(event);
  assert.equal(result.ok, true);
  assert.equal(result.place.label, '北京市 · 朝阳区');
  assert.equal(result.place.source, 'TencentLBS');
  assert.equal(f.calls.length, 1);
  assert.equal(new URL(f.calls[0]).hostname, 'apis.map.qq.com');
  assert.equal(new URL(f.calls[0]).searchParams.get('location'), '39.92190,116.44355');
  assert.doesNotMatch(JSON.stringify(result), /fixture-key|39\.9219|116\.44355|不返回街道/);
  await f.main(event);
  assert.equal(f.calls.length, 1, '同点短时重复查地名命中缓存，不额外消耗配额');
});
test('place-only missing configuration or invalid opt-in performs no upstream requests', async () => {
  const f = cloudFixture();
  const event = { mode: 'current_location', lat: 31, lng: 121, coordinateSystem: 'gcj02', placeOnly: true, resolvePlace: true };
  assert.equal((await f.main(event)).placeIssue, 'tencent_not_configured');
  assert.equal((await f.main({ ...event, resolvePlace: false })).reason, 'badargs');
  assert.equal((await f.main({ ...event, includeHourly: true })).reason, 'badargs');
  assert.equal(f.calls.length, 0);
});
test('current and hourly data preserve missing values and use the owned plot coordinates only', async () => {
  const f = cloudFixture({ OPENID: 'platform-owner' }, { authenticated: true,
    plots: { owned: { _openid: 'platform-owner', lat: 60, lng: 110, coordinateSystem: 'wgs84' }, foreign: { _openid: 'other', lat: 31, lng: 121 }, unset: { _openid: 'platform-owner' } },
    qweatherDays: [{ date: '2026-11-07', t: 1, tmin: -5, tmax: 2, p: 0, wind: 10, weatherCode: 61, precipProbabilityPct: 70 }],
    qweatherCurrent: { time: '2026-11-07T07:00+08:00', temperatureC: -1, apparentTemperatureC: -3, weatherCode: 100, isDay: false, windKmh: 36 },
    qweatherHourly: [{ time: '2026-11-07T07:00+08:00', temperatureC: -1, humidityPct: 74, windKmh: 36, windDirectionDeg: 10, precipProbabilityPct: null, precipMm: null, weatherCode: 100 }]
  });
  assert.equal((await f.main({ plotId: 'foreign', includeHourly: true })).reason, 'plot_unavailable');
  assert.equal((await f.main({ plotId: 'unset', includeHourly: true })).reason, 'nolocation');
  assert.equal((await f.main({ mode: 'current_location', lat: 60, lng: 110, includeHourly: true })).reason, 'badargs');
  assert.equal(f.url(), undefined);
  const result = await f.main({ plotId: 'owned', lat: 31, lng: 121, includeHourly: true, includeCurrent: true });
  assert.equal(f.dailyCall().lat, 60);
  assert.equal(f.dailyCall().lng, 110);
  assert.equal(f.weatherCalls.find(call => call.kind === 'hourly').hours, 24);
  assert.equal(result.current.isDay, false);
  assert.equal(result.current.apparentTemperatureC, -3);
  assert.equal(result.current.windKmh, 36);
  assert.equal(result.days[0].weatherCode, 61);
  assert.equal(result.days[0].precipProbabilityPct, 70);
  assert.equal(result.days[0].wind, 10);
  assert.equal(result.hourly[0].windKmh, 36);
  assert.equal(result.hourly[0].precipProbabilityPct, null);
  assert.equal(result.hourly[0].humidityPct, 74);
});

test('an unverified legacy plot coordinate degrades without an upstream request', async () => {
  const f = cloudFixture({ OPENID: 'platform-owner' }, { authenticated: true,
    plots: { legacy: { _openid: 'platform-owner', lat: 31, lng: 121 } }
  });
  const result = await f.main({ plotId: 'legacy', includeHourly: true });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'coordinate_unverified');
  assert.equal(f.url(), undefined);
});

test('nine weather scenes use explicit WMO codes and never treat a missing code as clear', () => {
  const { scene } = require('../utils/weather-scene');
  for (const [code, isDay, windKmh, expected] of [[0, true, 0, 'sun'], [0, false, 0, 'night'], [2, true, 0, 'clouds'], [3, true, 0, 'overcast'], [45, true, 45, 'fog'], [1, true, 45, 'wind'], [61, true, 45, 'rain'], [95, true, 45, 'storm'], [71, true, 45, 'snow'], [null, true, 45, '']]) {
    assert.equal(scene({ weatherCode: code, isDay, windKmh }), expected);
  }
});
test('guest weather accepts only the public position action and never authenticates or writes personal records',async()=>{
  const f=cloudFixture(),result=await f.main({mode:'current_location',lat:31,lng:121,coordinateSystem:'wgs84'});
  assert.equal(result.ok,true);assert.equal(result.days[0].p,null);assert.equal(result.days[0].tmin,-5);assert.equal(f.verifications(),0);
  assert.equal(f.dailyCall().lat,31);assert.equal(f.dailyCall().lng,121);
  const invalid = await f.main({mode:'current_location',lat:31,lng:121,plotId:'private'});
  assert.equal(invalid.ok,false);assert.equal(invalid.parameterIssue,'unsupported_fields');assert.deepEqual([...invalid.unsupportedFields],['plotId']);assert.doesNotMatch(JSON.stringify(invalid),/private/);
  assert.equal((await f.main({lat:31,lng:121})).reason,'noauth');assert.equal(f.verifications(),1);
});
test('public weather ignores platform userInfo and never uses a claimed identity to read private records',async()=>{
  const f=cloudFixture();
  const result=await f.main({mode:'current_location',lat:31,lng:121,coordinateSystem:'wgs84',userInfo:{openId:'untrusted-other',appId:'untrusted',unionId:'ignored'},tcbContext:{OPENID:'untrusted-other',ENV:'untrusted-env'}});
  assert.equal(result.ok,true);assert.equal(f.verifications(),0);
  assert.equal(f.dailyCall().lat,31);assert.equal(f.dailyCall().lng,121);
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
  assert.ok(Math.abs(f.dailyCall().lat-39.90742)<0.0002);assert.ok(Math.abs(f.dailyCall().lng-116.39123)<0.0002);
});

const auth = require('./auth.js');
const U = require('./util.js');
const startupTrace = require('./startup-trace.js');
let view = { status: 'idle', line: '正在获取当前位置天气', position: null, current: null, range: '', fetchedAt: 0 };
let task, sequence = 0, lastOwner;
const listeners = new Set();
const valid = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

function state() { return JSON.parse(JSON.stringify(view)); }
function update(patch) { view = Object.assign({}, view, patch); listeners.forEach(listener => listener(state())); }
function subscribe(listener) { listeners.add(listener); listener(state()); return () => listeners.delete(listener); }
function location(method, options) {
  return new Promise((resolve, reject) => {
    if (!wx[method]) return reject(new Error('unsupported'));
    const timer = method === 'getLocation' ? setTimeout(() => reject(new Error('location_timeout')), 8000) : null;
    if (timer && timer.unref) timer.unref();
    try { wx[method](Object.assign({}, options, { success: result => { clearTimeout(timer); resolve(result); }, fail: error => { clearTimeout(timer); reject(error); } })); }
    catch (error) { clearTimeout(timer); reject(error); }
  });
}
function lineFor(days, position) {
  const today = days.find(day => day.date === U.today());
  if (!today) throw new Error('missing_today');
  const name = position.name || (position.mode === 'manual' ? '所选位置' : '当前位置');
  const temperature = valid(today.tmin) && valid(today.tmax) ? Math.round(today.tmin) + '–' + Math.round(today.tmax) + '℃' : '气温缺测';
  const rain = valid(today.p) ? Number(today.p) > 0 ? '今天有雨 ' + today.p + 'mm' : '今天无雨' : '雨量缺测';
  const future = days.filter(day => day.date > U.today()).slice(0, 7);
  const dry = future.length === 7 && future.every(day => valid(day.p) && Number(day.p) === 0);
  return name + ' · 预报 ' + temperature + ' · ' + rain + (dry ? ' · 未来7天无雨' : '');
}
function rangeFor(days) {
  const today = days.find(day => day.date === U.today());
  return today && valid(today.tmin) && valid(today.tmax) ? Math.round(today.tmin) + '–' + Math.round(today.tmax) + '℃' : '';
}
function storedFallback(seasons, plots, observedOf, today) {
  for (const season of seasons || []) {
    const day = observedOf(season.plotId, today);
    if (!day || ![day.t, day.tmin, day.tmax].some(valid)) continue;
    const plot = (plots || []).find(item => item.id === season.plotId) || {};
    return {
      current: { temperatureC: valid(day.t) ? Number(day.t) : null, weatherCode: valid(day.weatherCode) ? Number(day.weatherCode) : null, windKmh: valid(day.wind) ? Number(day.wind) * 3.6 : null, isDay: true },
      range: valid(day.tmin) && valid(day.tmax) ? Math.round(day.tmin) + '–' + Math.round(day.tmax) + '℃' : '',
      line: (plot.name || '地块') + ' · 今日已存天气'
    };
  }
  return null;
}
async function forecast(position, current) {
  if (!valid(position.latitude) || !valid(position.longitude) || Math.abs(Number(position.latitude)) > 90 || Math.abs(Number(position.longitude)) > 180) throw new Error('invalid_location');
  if (current !== sequence) return state();
  const samePosition = view.position && view.position.latitude === position.latitude && view.position.longitude === position.longitude && view.position.coordinateSystem === position.coordinateSystem;
  if (samePosition && !position.name && view.position.name) position = { ...position, name: view.position.name };
  update({ status: 'weather', position, current: samePosition ? view.current : null, range: samePosition ? view.range : '', fetchedAt: samePosition ? view.fetchedAt : 0, line: (position.name || (position.mode === 'manual' ? '所选位置' : '当前位置')) + ' · 正在获取天气' });
  const coordinates = { lat: Number(position.latitude), lng: Number(position.longitude), coordinateSystem: position.coordinateSystem };
  const separatePlace = typeof auth.publicPlace === 'function';
  // 地名独立返回并立即刷新；天气慢或断网不能挡住已成功的定位。sequence 拦住旧定位/切号的迟到结果。
  const placeTask = separatePlace && position.mode === 'auto' && !position.name ? auth.publicPlace(coordinates).then(response => {
    if (current !== sequence) return;
    const label = response.result?.place?.label;
    const name = typeof label === 'string' ? label.trim().slice(0, 60) : '';
    update({ position: { ...position, name, placeFailed: !name, placeIssue: response.result?.placeIssue || '' } });
  }).catch(() => { if (current === sequence) update({ position: { ...position, name: '', placeFailed: true, placeIssue: 'place_unavailable' } }); }) : null;
  const response = await auth.publicForecast({ ...coordinates, includeCurrent: true, ...(!separatePlace && position.mode === 'auto' ? { resolvePlace: true } : {}) });
  if (current !== sequence) return state();
  if (placeTask) await placeTask;
  if (current !== sequence) return state();
  const label = response.result?.place?.label || view.position?.name || position.name;
  const placeName = typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : '';
  const named = position.mode === 'auto' ? { ...position, name: placeName, placeFailed: !placeName, ...(view.position?.placeIssue ? { placeIssue: view.position.placeIssue } : {}) } : position;
  if (!response.result?.ok || !Array.isArray(response.result.days)) {
    update({ position: named });
    throw new Error('weather_failed');
  }
  update({ status: 'ready', position: named, line: lineFor(response.result.days, named.placeFailed ? { ...named, name: '已定位' } : named), current: response.result.current || null, range: rangeFor(response.result.days), fetchedAt: response.result.fetchedAt || Date.now() });
  return state();
}
function start(options = {}) {
  const owner = auth.state?.().openid || '';
  if (lastOwner !== undefined && owner !== lastOwner) {
    sequence++;
    task = null;
    update({ status: 'idle', line: '正在获取当前位置天气', position: null, current: null, range: '', fetchedAt: 0 });
  }
  lastOwner = owner;
  if (task && !options.force) return task;
  if (!options.force && ['locationFailed', 'weatherFailed'].includes(view.status)) return Promise.resolve(state());
  if (!options.force && view.status === 'ready' && Date.now() - view.fetchedAt < 30 * 60 * 1000) return Promise.resolve(state());
  const saved = options.reusePosition || !options.force && view.position?.mode === 'manual' ? view.position : null;
  const current = ++sequence;
  const timing = typeof startupTrace.span === 'function' ? startupTrace.span('home.weather') : { end() {} };
  update(saved ? { status: 'weather', line: '正在刷新天气' } : { status: 'locating', position: null, current: null, line: '正在定位，获取当地天气' });
  const running = (async () => {
    try {
      if (saved) return await forecast(saved, current);
      let result;
      const options = { type: 'gcj02', isHighAccuracy: true, highAccuracyExpireTime: 5000 };
      try { result = await location('getLocation', options); }
      catch (error) { if (error.code !== 'account_changed' || current !== sequence) throw error; result = await location('getLocation', options); }
      const calibratedName = typeof result.name === 'string' && result.name.trim() ? result.name.trim().slice(0, 60) : '';
      return await forecast({ latitude: result.latitude, longitude: result.longitude, mode: 'auto', coordinateSystem: 'gcj02', ...(calibratedName ? { name: calibratedName } : {}) }, current);
    } catch (error) {
      if (current === sequence) update({ status: view.position ? 'weatherFailed' : 'locationFailed', line: view.position ? '当地天气获取失败 · 点击重试' : '定位未成功 · 点击重新定位或选位置' });
      return state();
    }
  })();
  task = running;
  running.finally(() => { timing.end(); if (task === running) task = null; });
  return running;
}
function choose() {
  const previous = state(), current = ++sequence;
  update({ status: 'choosing', line: '请在地图上选择天气位置' });
  const running = (async () => {
    try {
      const position = await location('chooseLocation', {});
      return await forecast(Object.assign({}, position, { mode: 'manual', coordinateSystem: 'gcj02' }), current);
    } catch (error) {
      if (current === sequence) {
        const cancelled = /cancel/i.test(error.errMsg || error.message || '');
        update(cancelled && previous.position ? previous : view.status === 'weather' && view.position ? { status: 'weatherFailed', line: '所选位置天气获取失败 · 点击重试' } : { status: 'locationFailed', position: null, current: null, line: '未选定位置 · 点击重新定位或选位置' });
      }
      return state();
    }
  })();
  task = running;
  running.finally(() => { if (task === running) task = null; });
  return running;
}
function options() {
  const choices = ['重新获取当前位置', '手动选择天气位置', '打开定位权限设置'];
  if (view.position) choices.push('刷新所选位置天气');
  wx.showActionSheet({ itemList: choices, success: result => {
    if (result.tapIndex === 0) start({ force: true });
    else if (result.tapIndex === 1) choose();
    else if (result.tapIndex === 2 && wx.openSetting) wx.openSetting({ success: result => { if (result.authSetting?.['scope.userLocation']) start({ force: true }); } });
    else if (result.tapIndex === 3) start({ force: true, reusePosition: true });
  } });
}
module.exports = { start, state, subscribe, choose, options, lineFor, storedFallback };

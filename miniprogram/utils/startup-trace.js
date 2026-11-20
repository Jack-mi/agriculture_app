// Cold-start tracing stays dependency-free and in-memory until the first usable page is ready.
const MODULE_AT = Date.now();
const SLOW_MS = 3000;
const MAX_MARKS = 64;
const noop = { end() {} };
let state = null;
let observer = null;
let finishTimer = null;
let pending = [];
let flushScheduled = false;

function relative() { return Date.now() - state.origin; }
function active() { return !!state && !state.reported; }
function mark(name) {
  if (!active() || state.marks.length >= MAX_MARKS) return;
  state.marks.push({ name, at: relative() });
}
function span(name) {
  if (!active()) return noop;
  const start = Date.now();
  let done = false;
  return { end(status) {
    if (done) return;
    done = true;
    if (!active() || state.spans.length >= MAX_MARKS) return;
    const value = { name, start: start - state.origin, duration: Date.now() - start };
    if (status) value.status = String(status).slice(0, 60);
    state.spans.push(value);
  } };
}
function measure(name, operation) {
  const timing = span(name);
  try {
    const result = operation();
    timing.end();
    return result;
  } catch (error) {
    timing.end(error && error.code || 'error');
    throw error;
  }
}
function context(patch) {
  if (!active()) return;
  if (patch && patch.restoreIntended !== undefined) state.restoreIntended = !!patch.restoreIntended;
  Object.assign(state.context, patch || {});
}
function dataCounts(data) {
  if (!active() || !data) return;
  const counts = {};
  ['plots', 'seasons', 'costs', 'logs', 'tasks'].forEach(name => { counts[name] = (data[name] || []).length; });
  state.context.counts = counts;
}

function performanceEntry(entry) {
  const value = {};
  ['entryType', 'name', 'path', 'navigationType', 'moduleName', 'packageName'].forEach(key => {
    if (typeof entry[key] === 'string') value[key] = entry[key].slice(0, 160);
  });
  ['startTime', 'duration', 'pageId', 'packageSize', 'viewLayerReadyTime', 'initDataSendTime', 'initDataRecvTime', 'viewLayerRenderStartTime', 'viewLayerRenderEndTime'].forEach(key => {
    if (Number.isFinite(entry[key])) value[key] = entry[key];
  });
  if (Array.isArray(entry.fileList)) value.fileCount = entry.fileList.length;
  return value;
}
function appendEntry(list, entry, limit) { if (list.length < limit) list.push(performanceEntry(entry)); }
function receive(entries) {
  if (!active() || !Array.isArray(entries)) return;
  entries.forEach(entry => {
    if (!entry || typeof entry.name !== 'string') return;
    if (entry.name === 'resourceTiming') {
      const resources = state.native.resources;
      resources.count++;
      resources.totalDuration += Number.isFinite(entry.duration) ? entry.duration : 0;
      resources.maxDuration = Math.max(resources.maxDuration, Number.isFinite(entry.duration) ? entry.duration : 0);
      return;
    }
    const identity = JSON.stringify(performanceEntry(entry));
    if (state.entryIds.has(identity)) return;
    state.entryIds.add(identity);
    if (entry.name === 'appLaunch') state.native.appLaunch = performanceEntry(entry);
    else if (entry.name === 'firstRender') appendEntry(state.native.renders, entry, 8);
    else if (entry.name === 'route') appendEntry(state.native.routes, entry, 8);
    else if (entry.name === 'evaluateScript') appendEntry(state.native.scripts, entry, 20);
    else if (entry.name === 'downloadPackage') appendEntry(state.native.packages, entry, 10);
    else if (['firstPaint', 'firstContentfulPaint', 'largestContentfulPaint'].includes(entry.name)) appendEntry(state.native.paints, entry, 8);
  });
  maybeFinish();
}
function observe() {
  if (typeof wx.getPerformance !== 'function') return;
  try {
    const performance = wx.getPerformance();
    if (performance.setBufferSize) performance.setBufferSize(100);
    observer = performance.createObserver(list => receive(list.getEntries()));
    observer.observe({ entryTypes: ['navigation', 'render', 'script', 'loadPackage', 'resource'] });
    state.performanceSupported = true;
    receive(performance.getEntries());
  } catch (error) {
    if (observer) { try { observer.disconnect(); } catch (ignored) {} }
    observer = null;
    state.performanceSupported = false;
  }
}

function pageLifecycle(route, name, authenticated) {
  if (!active()) return;
  mark('page.' + name + '.' + route);
  if (name !== 'onReady') return;
  const ready = { route: String(route || '').slice(0, 160), at: relative(), authenticated: !!authenticated };
  if (!state.firstReady) state.firstReady = ready;
  if (!state.usableReady && (state.relaunched || !state.restoreIntended || state.authSettled)) state.usableReady = ready;
  maybeFinish();
}
function authStart() { if (active()) state.authStartedAt = Date.now(); mark('auth.login.start'); }
function authEnd(status) {
  if (!active() || state.authSettled) return;
  if (state.authStartedAt && state.spans.length < MAX_MARKS) state.spans.push({ name: 'auth.login', start: state.authStartedAt - state.origin, duration: Date.now() - state.authStartedAt, status: String(status || 'error').slice(0, 60) });
  state.authSettled = true;
  state.context.authStatus = String(status || 'error').slice(0, 60);
  mark('auth.login.end');
  if (!state.usableReady && state.firstReady && !state.relaunched) state.usableReady = state.firstReady;
  maybeFinish();
}
function relaunch() { if (!active()) return; state.relaunched = true; mark('auth.relaunch'); }

function maybeFinish() {
  if (!active() || !state.firstReady || !state.usableReady) return;
  if (state.restoreIntended && !state.authSettled) return;
  if (state.relaunched && state.usableReady === state.firstReady) return;
  if (state.performanceSupported && !state.native.appLaunch) {
    if (!state.completeTimer) {
      state.completeTimer = setTimeout(() => { state.completeTimer = null; finish('complete'); }, 1000);
      if (state.completeTimer.unref) state.completeTimer.unref();
    }
    return;
  }
  clearTimeout(state.completeTimer);
  finish('complete');
}
function deviceContext() {
  const result = {};
  try {
    const info = wx.getDeviceInfo ? wx.getDeviceInfo() : {};
    if (info.platform) result.platform = String(info.platform).slice(0, 40);
    if (info.model) result.model = String(info.model).slice(0, 80);
    if (info.system) result.system = String(info.system).slice(0, 80);
  } catch (error) {}
  try {
    const info = wx.getAppBaseInfo ? wx.getAppBaseInfo() : {};
    if (info.SDKVersion) result.SDKVersion = String(info.SDKVersion).slice(0, 40);
    if (info.version) result.wechatVersion = String(info.version).slice(0, 40);
  } catch (error) {}
  try {
    const info = wx.getDeviceBenchmarkInfo ? wx.getDeviceBenchmarkInfo() : {};
    if (info.benchmarkLevel !== undefined) result.deviceLevel = String(info.benchmarkLevel).slice(0, 40);
    if (Number.isFinite(info.score)) result.deviceScore = info.score;
  } catch (error) {}
  return result;
}
function buildEvent(status) {
  const custom = { marks: state.marks, spans: state.spans };
  if (state.firstReady) custom.firstReady = state.firstReady;
  if (state.usableReady) custom.usableReady = state.usableReady;
  return {
    id: state.id,
    at: state.at,
    status,
    performance: {
      native: state.native,
      custom,
      context: Object.assign({}, state.context, deviceContext(), {
        restoreIntended: state.restoreIntended,
        relaunched: state.relaunched,
        performanceSupported: state.performanceSupported
      })
    }
  };
}
function schedule(operation) {
  if (typeof wx.requestIdleCallback === 'function') wx.requestIdleCallback(operation);
  else {
    const timer = setTimeout(operation, 0);
    if (timer.unref) timer.unref();
  }
}
function slowLog(event) {
  const launch = event.performance.native.appLaunch;
  const usable = event.performance.custom.usableReady;
  if (event.status !== 'partial_timeout' && (!launch || launch.duration < SLOW_MS) && (!usable || usable.at < SLOW_MS)) return;
  try {
    if (typeof wx.getRealtimeLogManager === 'function') wx.getRealtimeLogManager().info('startup_perf', JSON.stringify(event));
  } catch (error) {}
}
function deliver(event) {
  slowLog(event);
  try {
    const activity = require('./activity.js');
    const id = activity.record('startup_perf', { source: 'system', status: event.status, performance: event.performance, eventId: event.id, eventAt: event.at });
    if (!id) { if (pending.length < 20) pending.push(event); return; }
    activity.flush().catch(() => null);
  } catch (error) { if (pending.length < 20) pending.push(event); }
}
function finish(reason, immediate) {
  if (!active()) return;
  state.reported = true;
  clearTimeout(finishTimer);
  clearTimeout(state.completeTimer);
  if (observer) { try { observer.disconnect(); } catch (error) {} }
  const status = reason === 'complete' ? 'complete' : reason === 'background' ? 'partial_background' : 'partial_timeout';
  const event = buildEvent(status);
  if (immediate) deliver(event);
  else schedule(() => deliver(event));
}
function flushPending() {
  if (!pending.length || flushScheduled) return;
  flushScheduled = true;
  schedule(() => {
    flushScheduled = false;
    if (!pending.length) return;
    try {
      const activity = require('./activity.js');
      const remaining = [];
      let uploaded = false;
      pending.forEach(event => {
        try {
          const id = activity.record('startup_perf', { source: 'system', status: event.status, performance: event.performance, eventId: event.id, eventAt: event.at });
          if (id) uploaded = true;
          else remaining.push(event);
        } catch (error) { remaining.push(event); }
      });
      pending = remaining;
      if (uploaded) activity.flush().catch(() => null);
    } catch (error) {}
  });
}
function start() {
  if (state) return;
  state = {
    id: 'sp_' + MODULE_AT.toString(36) + '_' + Math.random().toString(36).slice(2, 10),
    at: MODULE_AT,
    origin: MODULE_AT,
    reported: false,
    performanceSupported: false,
    restoreIntended: false,
    authSettled: false,
    relaunched: false,
    firstReady: null,
    usableReady: null,
    context: {},
    marks: [],
    spans: [],
    entryIds: new Set(),
    native: { renders: [], scripts: [], packages: [], routes: [], paints: [], resources: { count: 0, totalDuration: 0, maxDuration: 0 } }
  };
  try {
    const options = wx.getLaunchOptionsSync ? wx.getLaunchOptionsSync() : {};
    if (options.path) state.context.entryPath = String(options.path).slice(0, 160);
    if (Number.isFinite(options.scene)) state.context.scene = options.scene;
  } catch (error) {}
  observe();
  finishTimer = setTimeout(() => finish('timeout'), 30000);
  if (finishTimer.unref) finishTimer.unref();
}

module.exports = { start, mark, span, measure, context, dataCounts, pageLifecycle, authStart, authEnd, relaunch, finish, flushPending };

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createAuthenticatedService, createDatabase } = require('./ai-records-db');
const { summarize } = require('../../scripts/startup-performance-report');

function performanceFixture() {
  return {
    native: { appLaunch: { entryType: 'navigation', name: 'appLaunch', startTime: Date.now(), duration: 1800 }, renders: [{ entryType: 'render', name: 'firstRender', startTime: Date.now(), duration: 100 }], scripts: [], packages: [], routes: [], paints: [], resources: { count: 0, totalDuration: 0, maxDuration: 0 } },
    custom: { marks: [], spans: [], firstReady: { route: 'pages/index/index', at: 500, authenticated: false }, usableReady: { route: 'pages/index/index', at: 500, authenticated: false } },
    context: { platform: 'android', model: 'Pixel 8', restoreIntended: false, relaunched: false, performanceSupported: true, counts: { plots: 1, seasons: 1, costs: 2, logs: 3, tasks: 4 } }
  };
}

function traceHarness(options = {}) {
  const tasks = [], events = [], realtime = [], timers = [];
  let authenticated = false, observer;
  const wx = {
    getLaunchOptionsSync: () => ({ path: 'pages/index/index', scene: 1001 }),
    getPerformance: options.supported === false ? undefined : () => ({
      setBufferSize() {},
      createObserver(callback) { observer = { callback, observe() {}, disconnect() { this.disconnected = true; } }; return observer; },
      getEntries: () => []
    }),
    requestIdleCallback: callback => tasks.push(callback),
    getDeviceInfo: () => ({ platform: 'android', model: 'Pixel 8', system: 'Android 15' }),
    getAppBaseInfo: () => ({ SDKVersion: '3.4.0', version: '8.0.60' }),
    getDeviceBenchmarkInfo: () => ({ benchmarkLevel: 1, score: 80 }),
    getRealtimeLogManager: () => ({ info: (...args) => realtime.push(args) }),
    setStorageSync: () => { throw new Error('startup trace must not write storage'); }
  };
  const activity = {
    record(name, details) { events.push({ name, details }); return authenticated ? details.eventId : null; },
    flush: () => Promise.resolve()
  };
  const module = { exports: {} };
  const filename = require.resolve('../utils/startup-trace.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, wx, Date, Math, Promise,
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return { unref() {} }; }, clearTimeout() {},
    require: name => { assert.equal(name, './activity.js'); return activity; }
  }, { filename });
  return {
    trace: module.exports, events, realtime, tasks,
    emit(entries) { observer.callback({ getEntries: () => entries }); },
    runTasks() { while (tasks.length) tasks.shift()(); },
    runTimers(delay) { for (let index = timers.length - 1; index >= 0; index--) if (timers[index].delay === delay) timers.splice(index, 1)[0].callback(); },
    authenticate() { authenticated = true; }
  };
}

test('启动事件分别保留首次渲染与登录恢复后的可用时间，首屏前不上报', () => {
  const harness = traceHarness();
  harness.trace.start();
  harness.trace.context({ restoreIntended: true, networkType: 'wifi' });
  harness.trace.pageLifecycle('pages/index/index', 'onReady', false);
  assert.equal(harness.tasks.length, 0);
  harness.trace.authStart();
  harness.trace.relaunch();
  harness.trace.authEnd('success');
  harness.emit([{ entryType: 'navigation', name: 'appLaunch', startTime: 0, duration: 2100 }]);
  assert.equal(harness.tasks.length, 0);
  harness.trace.pageLifecycle('pages/index/index', 'onReady', true);
  harness.runTasks();
  assert.equal(harness.events.length, 1);
  const event = harness.events[0];
  assert.equal(event.name, 'startup_perf');
  assert.equal(event.details.status, 'complete');
  assert.equal(event.details.performance.context.relaunched, true);
  assert.equal(event.details.performance.context.model, 'Pixel 8');
  assert.equal(event.details.performance.custom.firstReady.authenticated, false);
  assert.equal(event.details.performance.custom.usableReady.authenticated, true);
  assert.ok(event.details.performance.custom.usableReady.at >= event.details.performance.custom.firstReady.at);
});

test('游客慢启动只留内存和实时明细，登录后补报且不写跨账号暂存', () => {
  const harness = traceHarness();
  harness.trace.start();
  harness.trace.pageLifecycle('pages/index/index', 'onReady', false);
  harness.emit([{ entryType: 'navigation', name: 'appLaunch', startTime: 0, duration: 3500 }]);
  harness.runTasks();
  assert.equal(harness.events.length, 1);
  assert.equal(harness.realtime.length, 1);
  harness.authenticate();
  harness.trace.flushPending();
  harness.runTasks();
  assert.equal(harness.events.length, 2);
  assert.equal(harness.events[1].details.eventId, harness.events[0].details.eventId);
});

test('启动中断保留部分事件，原生性能接口缺失不影响自定义链路', () => {
  const harness = traceHarness();
  harness.trace.start();
  harness.trace.finish('background', true);
  assert.equal(harness.events[0].details.status, 'partial_background');
  assert.equal(harness.events[0].details.performance.context.performanceSupported, true);
  const unsupported = traceHarness({ supported: false });
  unsupported.trace.start();
  unsupported.trace.pageLifecycle('pages/index/index', 'onReady', false);
  unsupported.runTasks();
  assert.equal(unsupported.events[0].details.status, 'complete');
  assert.equal(unsupported.events[0].details.performance.context.performanceSupported, false);
  const missingNative = traceHarness();
  missingNative.trace.start();
  missingNative.trace.pageLifecycle('pages/index/index', 'onReady', false);
  assert.equal(missingNative.tasks.length, 0);
  missingNative.runTimers(1000);
  missingNative.runTasks();
  assert.equal(missingNative.events[0].details.status, 'complete');
  assert.equal(missingNative.events[0].details.performance.native.appLaunch, undefined);
});

test('服务端严格校验性能字段并设置30天保留期', async () => {
  const now = Date.now();
  const db = createDatabase();
  const service = createAuthenticatedService(db, () => now);
  const event = { id: 'sp_valid', name: 'startup_perf', at: now, source: 'test', status: 'complete', version: '1', performance: performanceFixture() };
  const result = await service.dispatch('owner', { action: 'putEvents', events: [event] });
  assert.deepEqual(result.acceptedIds, ['sp_valid']);
  assert.equal(db.dump('userEvents')[0].expiresAt, now + 30 * 86400000);
  const partial = structuredClone(event);
  partial.id = 'sp_partial';
  partial.status = 'partial_background';
  partial.performance.custom = { marks: [], spans: [] };
  await service.dispatch('owner', { action: 'putEvents', events: [partial] });
  assert.equal(db.dump('userEvents').length, 2);
  const bad = structuredClone(event);
  bad.id = 'sp_bad';
  bad.performance.context.uri = 'https://example.com/private?token=secret';
  await assert.rejects(service.dispatch('owner', { action: 'putEvents', events: [bad] }), /badargs/);
  assert.equal(db.dump('userEvents').length, 2);
});

test('报表按机型分组并计算分位数，不将各原生阶段求和', () => {
  const first = { status: 'complete', appVersion: '0.15.3', envVersion: 'trial', performance: performanceFixture() };
  const second = structuredClone(first);
  second.performance.context.model = 'Redmi Note';
  second.performance.native.appLaunch.duration = 3000;
  const value = summarize([first, second]);
  assert.equal(value.events, 2);
  assert.equal(value.devices.length, 2);
  assert.equal(value.metrics.appLaunch.p50, 1800);
  assert.equal(value.metrics.appLaunch.p95, 3000);
  assert.equal(value.metrics.scriptEntries.count, 0);
  assert.equal(JSON.stringify(value).includes('_openid'), false);
});

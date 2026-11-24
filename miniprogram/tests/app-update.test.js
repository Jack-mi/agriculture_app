const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
  let app;
  const listeners = {}, modals = [], diagnostics = [];
  const manager = {
    checks: 0, applied: 0,
    onUpdateReady(callback) { listeners.ready = callback; },
    onUpdateFailed(callback) { listeners.failed = callback; },
    checkForUpdate() { this.checks++; },
    applyUpdate() { this.applied++; }
  };
  const wx = {
    getUpdateManager: () => manager,
    showModal: options => modals.push(options),
    getNetworkType: options => options.success({ networkType: 'wifi' }),
    onNetworkStatusChange() {}
  };
  const filename = path.join(__dirname, '../app.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    App: definition => { app = definition; },
    wx,
    require(name) {
      if (name.endsWith('/auth.js')) return { installPages() {}, canRestore: () => false, subscribe() {}, setOnline() {} };
      if (name.endsWith('/diagnostics.js')) return { report: (...args) => diagnostics.push(args) };
      if (name.endsWith('/activity.js')) return { install() {} };
      if (name.endsWith('/sync.js')) return { init() {} };
      if (name.endsWith('/background-jobs.js')) return { init() {} };
      if (name.endsWith('/home-weather.js')) return { start() {} };
      if (name.endsWith('/startup-trace.js')) return { start() {}, span: () => ({ end() {} }), context() {}, mark() {} };
      return {};
    }
  }, { filename });
  return { app, listeners, manager, modals, diagnostics };
}

test('launch installs official automatic-update callbacks without unsupported manual checks', () => {
  const { app, manager, modals } = fixture();
  app.onLaunch();
  app.onShow();
  app.onShow();
  assert.equal(manager.checks, 0);
  assert.deepEqual(modals, []);
});

test('a downloaded release offers explicit restart, preserves cancel and does not duplicate prompts', () => {
  const { app, listeners, manager, modals } = fixture();
  app.onLaunch();
  listeners.ready();
  listeners.ready();
  assert.equal(modals.length, 1);
  assert.equal(modals[0].confirmText, '立即更新');
  modals[0].success({ cancel: true });
  assert.equal(manager.applied, 0);
  app.onShow();
  assert.equal(modals.length, 2);
  assert.equal(manager.checks, 0);
  modals[1].success({ confirm: true });
  assert.equal(manager.applied, 1);
});

test('failed downloads remain quiet until the next official automatic check', () => {
  const { app, listeners, manager, modals, diagnostics } = fixture();
  app.onLaunch();
  listeners.failed({ errMsg: 'network unavailable' });
  app.onShow();
  assert.equal(modals.length, 0);
  assert.equal(manager.checks, 0);
  assert.equal(diagnostics[0][0], 'app.update_download');
});

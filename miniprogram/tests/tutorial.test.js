const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { createAccountDatabase } = require('./account-test-db');

function loadTutorial(wx) {
  const filename = path.join(__dirname, '../utils/tutorial.js');
  const module = { exports: {} };
  vm.runInNewContext('(function(module, exports) {' + fs.readFileSync(filename, 'utf8') + '\n})(module, module.exports)', { wx, Date, module }, { filename });
  return module.exports;
}

function homeHarness(saved = {}, authenticated = false) {
  const memory = JSON.parse(JSON.stringify(saved));
  const wx = {
    getStorageSync: key => memory[key],
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    getWindowInfo: () => ({ windowHeight: 640 })
  };
  const tutorial = loadTutorial(wx), app = { globalData: {} }, calls = [];
  const auth = {
    isAuthenticated: () => authenticated,
    canRestore: () => false,
    requestLogin: route => calls.push(route)
  };
  let definition;
  const context = vm.createContext({
    wx, getApp: () => app, Page: value => { definition = value; },
    setTimeout, clearTimeout, console
  });
  const startupTrace = { mark() {}, span: () => ({ end() {} }), measure: (name, fn) => fn() };
  const sample = { badge: '示例', plot: '东地', area: 20, crop: '小麦', dayN: 30 };
  const stubs = {
    '../../utils/startup-trace.js': startupTrace,
    '../../utils/tutorial.js': tutorial,
    '../../utils/auth.js': auth,
    '../../utils/guest-sample.js': sample
  };
  const filename = path.join(__dirname, '../pages/index/index.js');
  const module = { exports: {} };
  vm.runInContext('(function(require, module, exports) {' + fs.readFileSync(filename, 'utf8') + '\n})', context, { filename })(name => stubs[name] || {}, module, module.exports);
  const page = Object.assign({}, definition, {
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback(); },
    createSelectorQuery() {
      const query = {
        select(selector) { this.selector = selector; return this; },
        boundingClientRect(callback) { this.callback = callback; return this; },
        exec() { this.callback({ left: 20, top: 100, bottom: 200, width: 280, height: 100 }); }
      };
      return query;
    }
  });
  return { page, tutorial, memory, calls, app, auth };
}

function loadLogin(openid, db) {
  const filename = path.join(__dirname, '../../cloudfunctions/login/index.js');
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return { init() {}, DYNAMIC_CURRENT_ENV: 'test', database: () => db, getWXContext: () => ({ OPENID: openid }) };
    return original.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(filename)];
    return require(filename).main;
  } finally { Module._load = original; }
}

test('tutorial state defaults to unseen and accepts newer account state without downgrading', () => {
  const memory = {}, wx = {
    getStorageSync: key => memory[key],
    setStorageSync: (key, value) => { memory[key] = value; }
  };
  const tutorial = loadTutorial(wx);
  assert.deepEqual(JSON.parse(JSON.stringify(tutorial.read())), { tutorialVersionSeen: 0, tutorialShownAt: 0 });
  tutorial.markSeen();
  const shownAt = tutorial.read().tutorialShownAt;
  assert.equal(tutorial.read().tutorialVersionSeen, 1);
  assert.ok(shownAt > 0);
  tutorial.syncFromAccount({ user: { tutorialVersionSeen: 2, tutorialShownAt: shownAt + 1000 } });
  tutorial.markSeen();
  assert.equal(tutorial.read().tutorialVersionSeen, 2);
  assert.equal(tutorial.read().tutorialShownAt, shownAt + 1000);
});

test('four tutorial steps finish into the existing add-plot login route and skip does not force login', () => {
  const finished = homeHarness();
  finished.page.maybeStartTutorial();
  const titles = [finished.page.data.tutorialModel.title];
  finished.page.onTutorialNext(); titles.push(finished.page.data.tutorialModel.title);
  finished.page.onTutorialNext(); titles.push(finished.page.data.tutorialModel.title);
  finished.page.onTutorialNext(); titles.push(finished.page.data.tutorialModel.title);
  assert.equal(titles.length, 4);
  assert.equal(finished.page.data.tutorialModel.last, true);
  finished.page.onTutorialNext();
  assert.deepEqual(finished.calls, ['pages/plot-edit/plot-edit']);
  assert.equal(finished.tutorial.shouldShow(), false);

  const skipped = homeHarness();
  skipped.page.maybeStartTutorial();
  skipped.page.onTutorialSkip();
  assert.deepEqual(skipped.calls, []);
  assert.equal(skipped.tutorial.shouldShow(), false);
});

test('authenticated replay closes without another login request', () => {
  const harness = homeHarness({}, true);
  harness.app.globalData.tutorialReplay = true;
  harness.page.maybeStartTutorial();
  for (let index = 0; index < 4; index++) harness.page.onTutorialNext();
  assert.deepEqual(harness.calls, []);
  assert.equal(harness.page.data.tutorialPreview, false);
});

test('login stores tutorial version and timestamp idempotently', async () => {
  const db = createAccountDatabase(), login = loadLogin('tutorial-owner', db);
  const created = await login({ deviceId: 'device' });
  assert.equal(created.user.tutorialVersionSeen, 0);
  assert.equal(created.user.tutorialShownAt, 0);
  const session = { sessionToken: created.sessionToken, expectedOpenid: 'tutorial-owner', deviceId: 'device' };
  const completed = await login({ ...session, action: 'tutorial.complete', tutorialVersion: 1 });
  assert.equal(completed.user.tutorialVersionSeen, 1);
  assert.ok(completed.user.tutorialShownAt > 0);
  const repeated = await login({ ...session, action: 'tutorial.complete', tutorialVersion: 1 });
  assert.equal(repeated.user.tutorialShownAt, completed.user.tutorialShownAt);
  assert.equal(repeated.version, completed.version);
  assert.equal((await login({ ...session, action: 'tutorial.complete', tutorialVersion: 0 })).reason, 'badargs');
});

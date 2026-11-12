const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { authenticate } = require('./account-test-db');

const storage = {}, modals = [], messages = [], writes = [];
global.wx = {
  getStorageSync: key => storage[key],
  setStorageSync: (key, value) => { storage[key] = JSON.parse(JSON.stringify(value)); },
  removeStorageSync: key => { delete storage[key]; },
  showModal: options => modals.push(options),
  showToast: options => messages.push(options.title),
  setNavigationBarTitle() {},
  navigateBack() {}
};
global.getApp = () => null;
const auth = authenticate('one');
const store = require('../utils/store');
require('../utils/util').today = () => '2026-11-10';
const executeBusiness = store.executeBusiness;
store.executeBusiness = (...args) => {
  writes.push({ owner: auth.requireSession().openid, args });
  return executeBusiness(...args);
};

function seed(owner = 'one') {
  authenticate(owner);
  store.replaceAll({
    _owner: owner,
    plots: [{ id: 'plot', name: 'Field', area: 10 }],
    seasons: [{ id: 'season', plotId: 'plot', crop: 'wheat', sowDate: '2026-10-01' }],
    tasks: [{ id: 'task', seasonId: 'season', plotId: 'plot', title: 'Inspect field', dueStart: '2026-11-10', dueEnd: '2026-11-10', status: 'open', source: 'user' }],
    memory: [{ id: 'memory', userText: 'Original memory', sourceMessageId: 'original-message', scope: {}, createdAt: 1 }]
  });
  modals.length = 0; messages.length = 0; writes.length = 0;
}

function page(name) {
  const filename = path.join(__dirname, '../pages', name, name + '.js');
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: Module.createRequire(filename), wx: global.wx,
    Page: value => { definition = value; }, setTimeout: () => 0
  }, { filename });
  const instance = Object.assign({}, definition, {
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch) { Object.assign(this.data, patch); }
  });
  if (instance.onLoad) instance.onLoad({ id: 'task' });
  instance.onShow();
  return instance;
}

const event = { currentTarget: { dataset: { id: 'memory' } }, detail: { value: '2026-11-12' } };
const actions = [
  ['task', 'complete', 'task.complete', 'tasks', 'task'],
  ['task', 'dismiss', 'task.dismiss', 'tasks', 'task'],
  ['task', 'changeDue', 'task.update', 'tasks', 'task'],
  ['advisor-settings', 'addMemory', 'memory.create', 'memory'],
  ['advisor-settings', 'editMemory', 'memory.update', 'memory', 'memory'],
  ['advisor-settings', 'forgetMemory', 'memory.forget', 'memory', 'memory']
];

for (const [name, method, command, collection, id] of actions) {
  test(method + ': delayed confirmation never writes the switched account with identical IDs', () => {
    seed(); const instance = page(name); instance[method](event);
    const modal = modals.at(-1);
    seed('two');
    const before = JSON.stringify(storage);
    modal.success({ confirm: true, content: 'Confirmed memory or reason' });
    assert.equal(writes.length, 0);
    assert.equal(JSON.stringify(storage), before);
  });

  test(method + ': cancellation writes nothing', () => {
    seed(); page(name)[method](event);
    const before = JSON.stringify(storage);
    modals.at(-1).success({ confirm: false, content: 'Cancelled input' });
    assert.equal(writes.length, 0);
    assert.equal(JSON.stringify(storage), before);
  });

  test(method + ': expired original session cannot write after same-account reconnect', () => {
    seed(); page(name)[method](event);
    auth.invalidateFixture('error', 'session_expired'); authenticate('one');
    const before = JSON.stringify(storage);
    modals.at(-1).success({ confirm: true, content: 'Confirmed input' });
    assert.equal(writes.length, 0);
    assert.equal(JSON.stringify(storage), before);
  });

  test(method + ': valid confirmation applies only its captured command and target', () => {
    seed(); const instance = page(name); instance[method](event);
    instance.id = 'other-task'; event.currentTarget.dataset.id = 'other-memory';
    try { modals.at(-1).success({ confirm: true, content: '  Confirmed input  ' }); }
    finally { event.currentTarget.dataset.id = 'memory'; }
    assert.equal(writes.length, 1);
    assert.equal(writes[0].owner, 'one');
    assert.equal(writes[0].args[0], command);
    const payload = writes[0].args[1];
    assert.equal(payload.taskId || payload.memoryId || payload.id, id || store.memory.all().find(item => item.id !== 'memory').id);
    if (method === 'editMemory') assert.equal(store.memory.get(id).sourceMessageId, 'original-message');
    if (method === 'complete') assert.equal(store.tasks.get(id).status, 'done');
    if (method === 'dismiss') assert.equal(store.tasks.get(id).status, 'dismissed');
    if (method === 'changeDue') assert.equal(store.tasks.get(id).dueStart, '2026-11-12');
    if (method === 'forgetMemory') assert.equal(store.memory.get(id), undefined);
    if (method === 'editMemory' || method === 'addMemory') assert.equal(store.memory.get(payload.memoryId || payload.id).userText, 'Confirmed input');
    assert.equal((store.db()._commandJournal || []).length, 1);
  });

  if (!id) continue;
  for (const change of ['edited', 'removed']) {
    test(method + ': ' + change + ' record while modal is open rejects stale intent', () => {
      seed(); page(name)[method](event);
      if (change === 'edited') store[collection].get(id)[collection === 'tasks' ? 'title' : 'userText'] = 'Changed elsewhere';
      else store.db()[collection] = [];
      const before = JSON.stringify(store.db());
      modals.at(-1).success({ confirm: true, content: 'Stale input' });
      assert.equal(writes.length, 0);
      assert.equal(JSON.stringify(store.db()), before);
      assert.match(messages.at(-1), /已变化/);
    });
  }
}

for (const method of ['dismiss', 'addMemory', 'editMemory']) {
  test(method + ': blank confirmed input writes nothing', () => {
    seed(); page(method === 'dismiss' ? 'task' : 'advisor-settings')[method](event);
    const before = JSON.stringify(storage);
    modals.at(-1).success({ confirm: true, content: '  ' });
    assert.equal(writes.length, 0);
    assert.equal(JSON.stringify(storage), before);
  });
}

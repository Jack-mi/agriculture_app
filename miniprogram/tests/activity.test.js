const { authenticate, clientFixture } = require('./account-test-db');
const test = require('node:test');
const assert = require('node:assert/strict');
const memory = {};
let response = {};
let invoke = () => Promise.resolve({ result: response });
global.wx = { getStorageSync: name => memory[name], setStorageSync: (name, value) => { memory[name] = value; }, cloud: { callFunction: input => invoke(input) } };
authenticate();
const activity = require('../utils/activity.js');

test('行为记录仅采集白名单字段，错误名称不接受', () => {
  Object.keys(memory).forEach(name => delete memory[name]); authenticate();
  memory.guyuji_openid = 'test'; authenticate('test');
  assert.equal(activity.record('unknown'), null);
  activity.record('cost_saved', { entityId: 'cost1', text: '不应采集的备注', apiKey: '不应采集的凭据', source: 'manual' });
  const event = memory[activity.KEY + 'test'][0];
  assert.equal(event.entityId, 'cost1');
  assert.equal(event.text, undefined);
  assert.equal(event.apiKey, undefined);
});

test('服务器未确认保存，记录保留待传；确认只删除已接收事件', async () => {
  memory.guyuji_openid = 'test'; authenticate('test');
  response = { ok: false };
  await activity.flush();
  assert.equal(activity.status().pending, 1);
  const id = memory[activity.KEY + 'test'][0].id;
  activity.record('app_open', { source: 'system' });
  response = { ok: true, acceptedIds: [id] };
  await activity.flush();
  assert.equal(activity.status().pending, 1);
  assert.notEqual(memory[activity.KEY + 'test'][0].id, id);
});

test('上传前切换账号不会传出另一账号的事件', async () => {
  memory.guyuji_openid = 'accountA'; authenticate('accountA');
  const first = activity.record('cost_saved', { entityId: 'aCost' });
  memory.guyuji_openid = 'accountB'; authenticate('accountB');
  activity.record('app_open');
  invoke = input => {
    assert.equal(input.data.expectedOpenid, 'accountB');
    assert.equal(input.data.events.some(event => event.id === first), false);
    return Promise.resolve({ result: { ok: true, acceptedIds: input.data.events.map(event => event.id) } });
  };
  await activity.flush();
  assert.equal(activity.status().pending, 0);
  memory.guyuji_openid = 'accountA'; authenticate('accountA');
  assert.equal(activity.status().pending, 1);
});

test('上传途中切换账号不会清除任一账号的待传队列', async () => {
  let finish;
  const account = memory.guyuji_openid;
  const first = memory[activity.KEY + account][0].id;
  invoke = () => new Promise(resolve => { finish = resolve; });
  const uploading = activity.flush();
  memory.guyuji_openid = 'accountB'; authenticate('accountB');
  const second = activity.record('cost_saved');
  finish({ result: { ok: true, acceptedIds: [first, second] } });
  await uploading;
  assert.equal(activity.status().pending, 1);
  memory.guyuji_openid = account; authenticate(account);
  assert.equal(activity.status().pending, 1);
});

test('无登录归属不采集，删除失败保留队列，删除成功保留新的操作', async () => {
  memory.guyuji_openid = '';
  assert.equal(activity.record('app_open'), null);
  memory.guyuji_openid = 'accountA'; authenticate('accountA');
  invoke = () => Promise.resolve({ result: { ok: false } });
  await assert.rejects(activity.deleteAll(), /delete_failed/);
  assert.equal(activity.status().pending, 1);
  invoke = input => {
    assert.equal(input.data.expectedOpenid, 'accountA');
    const event = { id: 'future', name: 'app_open', at: input.data.before + 1 };
    memory[activity.KEY + 'accountA'].push(event);
    return Promise.resolve({ result: { ok: true } });
  };
  await activity.deleteAll();
  assert.equal(activity.status().pending, 1);
  assert.equal(memory[activity.KEY + 'accountA'][0].id, 'future');
});

test('old generation deletion and upload failure cannot affect a new same-owner session', async () => {
  authenticate('accountA');
  activity.record('app_open');
  let finish, deleted = 0;
  invoke = input => input.data.action === 'putEvents' ? new Promise(resolve => { finish = resolve; }) : (deleted++, Promise.resolve({ result: { ok: true } }));
  const upload = activity.flush();
  const deletion = activity.deleteAll();
  require('../utils/auth').invalidateFixture('checking'); authenticate('accountA');
  delete memory.guyuji_activity_status_v2_accountA;
  finish({ result: { ok: false } });
  await upload;
  await assert.rejects(deletion, { code: 'account_changed' });
  assert.equal(deleted, 0);
  assert.equal(memory.guyuji_activity_status_v2_accountA, undefined);
});

test('启动性能事件保留原始启动标识和时间，不夹带其他业务字段', () => {
  memory.guyuji_openid = 'performance-owner'; authenticate('performance-owner');
  const at = Date.now() - 1000;
  const performance = { native: {}, custom: {}, context: { platform: 'android', model: 'Pixel 8' } };
  const id = activity.record('startup_perf', { eventId: 'sp_original', eventAt: at, status: 'complete', performance, source: 'system', note: '不应采集' });
  const event = memory[activity.KEY + 'performance-owner'][0];
  assert.equal(id, 'sp_original');
  assert.equal(event.at, at);
  assert.equal(event.performance.context.model, 'Pixel 8');
  assert.equal(event.note, undefined);
});

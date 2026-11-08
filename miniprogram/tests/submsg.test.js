const { authenticate, clientFixture } = require('./account-test-db');
// 订阅消息客户端逻辑 · 最小用例（node --test miniprogram/tests/）
const test = require('node:test');
const assert = require('node:assert');

const mem = {};
global.wx = { getStorageSync: k => mem[k], setStorageSync: (k, v) => { mem[k] = v; } };

authenticate();
const submsg = require('../utils/submsg.js');

test('needKinds：低于水位线的类目都要补订', () => {
  assert.deepStrictEqual(submsg.needKinds({ weather: 0, alert: 5, task: 2 }), ['weather', 'task']);
  assert.deepStrictEqual(submsg.needKinds({ weather: 3, alert: 3, task: 3 }), []);
  assert.deepStrictEqual(submsg.needKinds({}), ['weather', 'alert', 'task']);
});

test('askedToday：同一天只弹一次', () => {
  assert.strictEqual(submsg.askedToday('2026-10-13', '2026-10-13'), true);
  assert.strictEqual(submsg.askedToday('2026-10-12', '2026-10-13'), false);
  assert.strictEqual(submsg.askedToday('', '2026-10-13'), false);
});

test('shouldShowBanner：没地不打扰、弹过不再弹、额度够不弹', () => {
  mem['guyuji_user_cache_test-user'] = { subs: { weather: 0, alert: 0, task: 0 } };
  mem['guyuji_sub_lastask_test-user'] = '';
  assert.strictEqual(submsg.shouldShowBanner(false, '2026-10-13'), false); // 没地块
  assert.strictEqual(submsg.shouldShowBanner(true, '2026-10-13'), true);
  mem['guyuji_sub_lastask_test-user'] = '2026-10-13';
  assert.strictEqual(submsg.shouldShowBanner(true, '2026-10-13'), false); // 今天弹过
  mem['guyuji_sub_lastask_test-user'] = '2026-10-12';
  mem['guyuji_user_cache_test-user'] = { subs: { weather: 9, alert: 9, task: 9 } };
  assert.strictEqual(submsg.shouldShowBanner(true, '2026-10-13'), false); // 额度充足
});

test('subscription banner uses only the authenticated account quota and ask date', () => {
  authenticate('other');
  assert.strictEqual(submsg.shouldShowBanner(true, '2026-10-13'), true);
  authenticate('test-user');
  assert.strictEqual(submsg.shouldShowBanner(true, '2026-10-13'), false);
  require('../utils/auth').invalidateFixture('logged_out');
  assert.strictEqual(submsg.shouldShowBanner(true, '2026-10-13'), false);
});

test('one gesture batch waits for registration and repeated clicks share the same authorization', async () => {
  authenticate('test-user');
  const sync = require('../utils/sync');
  const original = sync.registerSubscriptions;
  let panel, complete, calls = 0, registered;
  wx.requestSubscribeMessage = options => { calls++; panel = options; };
  sync.registerSubscriptions = (kinds, registrationId) => {
    registered = { kinds, registrationId };
    return new Promise(resolve => { complete = resolve; });
  };
  try {
    const pending = submsg.ask(null, '2026-11-02');
    assert.strictEqual(submsg.ask(null, '2026-11-02'), pending);
    const response = Object.fromEntries(submsg.KINDS.map(kind => [submsg.TMPL[kind], kind === 'alert' ? 'reject' : 'accept']));
    panel.success(response);
    let settled = false;
    pending.then(() => { settled = true; });
    await Promise.resolve();
    assert.strictEqual(settled, false);
    assert.deepStrictEqual(registered.kinds, ['weather', 'task']);
    assert.ok(registered.registrationId.startsWith('sub_'));
    complete();
    const result = await pending;
    assert.strictEqual(result.status, 'registered');
    assert.strictEqual(result.schedulerEnabled, false);
    assert.strictEqual(calls, 1);
  } finally { sync.registerSubscriptions = original; }
});

test('switch-off and platform errors are not user refusal, and stale callbacks do not register', async () => {
  authenticate('test-user');
  let panel;
  wx.requestSubscribeMessage = options => { panel = options; };
  let pending = submsg.ask();
  panel.fail({ errCode: 20004 });
  let result = await pending;
  assert.strictEqual(result.reason, 'switch_off');
  assert.deepStrictEqual(result.rejected, []);
  assert.match(submsg.feedback(result), /总开关/);
  pending = submsg.ask();
  panel.fail({ errCode: 10003 });
  result = await pending;
  assert.strictEqual(result.reason, 'subscription_failed');
  assert.deepStrictEqual(result.rejected, []);
  pending = submsg.ask();
  authenticate('other');
  panel.success({ [submsg.TMPL.weather]: 'accept' });
  result = await pending;
  assert.strictEqual(result.reason, 'account_changed');
});

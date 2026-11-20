const { authenticate, clientFixture } = require('./account-test-db');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const info = require('../utils/error-info');
const { createDatabase } = require('./ai-records-db');
const { createAuthenticatedService: createService } = require('./ai-records-db');
const { createRecords } = require('../../cloudfunctions/advisorAgent/records');
const { report } = require('../../scripts/error-report');
const { cleanup } = require('../../scripts/error-retention');
const { report: cloudReport } = require('../../scripts/cloud-error-report');
const { report: activityReport } = require('../../scripts/activity-report');
const { ensureLogIndexes, LOG_INDEXES } = require('../../scripts/records-schema');

function runtime() {
  const memory = { guyuji_openid: 'ownerA' };
  const logs = [];
  const scheduled = [];
  const definitions = {};
  const wx = {
    getStorageSync: name => memory[name],
    setStorageSync: (name, value) => { memory[name] = structuredClone(value); },
    getDeviceInfo: () => ({ platform: 'devtools' }),
    getAccountInfoSync: () => ({ miniProgram: { version: '0.11.1', envVersion: 'trial' } }),
    getRealtimeLogManager: () => ({ error: (...args) => logs.push(args), warn: (...args) => logs.push(args) })
  };
  function load(filename) {
    if (definitions[filename]) return definitions[filename].exports;
    const module = { exports: {} };
    definitions[filename] = module;
    const vm = require('node:vm');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8') + (filename.endsWith('/auth.js') ? '\nmodule.exports.acceptFixture = accept; module.exports.invalidateFixture = invalidate;' : ''), { wx, Date, Promise, clearTimeout() {}, module, exports: module.exports, setTimeout: (callback, delay) => { scheduled.push({ callback, delay }); return scheduled.length; }, require: name => load(path.resolve(path.dirname(filename), name.endsWith('.js') ? name : name + '.js')) }, { filename });
    return module.exports;
  }
  const auth = load(path.join(__dirname, '../utils/auth.js'));
  auth.acceptFixture({ ok: true, openid: 'ownerA', accountStatus: 'active', sessionToken: 'a'.repeat(64), expiresAt: Date.now() + 86400000, serverTime: Date.now() }, 0);
  scheduled.length = 0;
  return { auth, memory, wx, logs, scheduled, activity: load(path.join(__dirname, '../utils/activity.js')), diagnostics: load(path.join(__dirname, '../utils/diagnostics.js')) };
}

test('diagnostic extraction retains safe codes and source positions but never private error text', () => {
  const error = new TypeError('private phone 13800138000 secret sk-secret-value https://example.com?token=private');
  error.errCode = -30003;
  error.stack = 'TypeError: private\n at fn (https://host/private/utils/rec.js:23:8)\n at /Users/private/file.js:2:1';
  const value = info.build(error, 'voice.recognize');
  assert.deepEqual(value, { stage: 'voice.recognize', code: 'unknown', nativeCode: '-30003', location: 'utils/rec.js:23:8', errorType: 'TypeError' });
  assert.equal(info.valid(value), true);
  assert.equal(info.valid({ ...value, message: error.message }), false);
  assert.equal(info.valid({ ...value, location: 'private.js:1:1' }), false);
  assert.equal(info.build({ code: 'secret-key-string' }, 'unknown.stage'), null);
  assert.equal(info.build({ reason: 'upstream', httpStatus: 429 }, 'ai.model').httpStatus, 429);
  assert.equal(info.build(new Error('timeout'), 'attach.upload').code, 'timeout');
  assert.equal(info.build('TypeError: private\n at utils/chat.js:12:4', 'app.error').errorType, 'TypeError');
});

test('login rejection reaches safe realtime diagnostics before an authenticated event uploader exists', async () => {
  const value = runtime();
  value.auth.invalidateFixture('checking');
  delete value.memory.guyuji_openid;
  value.wx.cloud = { callFunction: async () => ({ result: { ok: false, reason: 'badargs' } }) };
  value.auth.installCloud();
  await assert.rejects(value.auth.login({ reconnect: true }), /badargs/);
  assert.equal(value.logs.length, 1);
  assert.equal(value.logs[0][0], 'agriculture.error');
  assert.equal(value.logs[0][1].diagnostic.stage, 'auth.login');
  assert.equal(value.logs[0][1].diagnostic.code, 'bad_arguments');
  assert.equal(value.activity.status().pending, 0);
  assert.equal(JSON.stringify(value.logs).includes('sessionToken'), false);
});

test('all packaged cloud error contracts are identical to the canonical client contract', () => {
  const canonical = fs.readFileSync(path.join(__dirname, '../utils/error-info.js'), 'utf8');
  for (const name of ['advisorAgent', 'advisorChat', 'userRecords']) assert.equal(fs.readFileSync(path.join(__dirname, '../../cloudfunctions', name, 'error-info.js'), 'utf8'), canonical);
});

test('WechatSI retcode and lowercase platform errcode retain numeric codes without plugin text', () => {
  const plugin = info.build({ retcode: -30003, msg: 'private speech or internal plugin details' }, 'voice.recognize');
  assert.equal(plugin.nativeCode, '-30003');
  assert.equal(JSON.stringify(plugin).includes('private'), false);
  assert.equal(info.build({ errcode: 47003, errmsg: 'private template data' }, 'subscription.request').nativeCode, '47003');
  assert.equal(info.build({ errCode: undefined, retcode: -30003 }, 'voice.recognize').nativeCode, '-30003');
});

test('client diagnostics are deduplicated, owner-safe, bounded and automatically test-labelled', () => {
  const value = runtime();
  const metadata = { owner: 'ownerA', entityType: 'cost', entityId: 'cost1', payload: 'private' };
  const error = { code: 'SYNC_CONFLICT', message: 'private original record' };
  const id = value.diagnostics.report('sync.conflict', error, metadata);
  assert.ok(id);
  assert.equal(value.diagnostics.report('sync.conflict', error, metadata), null);
  value.memory.guyuji_openid = 'ownerB';
  value.auth.invalidateFixture('checking');
  value.auth.acceptFixture({ ok: true, openid: 'ownerB', accountStatus: 'active', sessionToken: 'b'.repeat(64), expiresAt: Date.now() + 86400000, serverTime: Date.now() }, value.auth.state().generation);
  assert.equal(value.diagnostics.report('sync.conflict', error, metadata), null);
  assert.equal(value.diagnostics.report('chat.request', new Error('account_changed')), null);
  assert.equal(value.diagnostics.report('voice.recognize', new Error('chooseMedia:fail cancel')), null);
  const event = value.memory[value.activity.KEY + 'ownerA'][0];
  assert.equal(event.source, 'test');
  assert.equal(event.appVersion, require('../utils/build-version.js'));
  assert.equal(event.envVersion, 'trial');
  assert.equal(event.diagnostic.code, 'conflict');
  assert.equal(event.payload, undefined);
  assert.equal(JSON.stringify(value.logs).includes('private original'), false);
  for (let index = 0; index < 50; index++) value.diagnostics.report('attach.upload', new Error('timeout'), { entityId: 'c' + index, entityType: 'cost' });
  assert.equal(value.memory[value.activity.KEY + 'ownerB'].length, 20);
  for (let index = 0; index < 550; index++) value.activity.record('cost_saved', { entityId: 'c' + index });
  assert.equal(value.activity.status().pending, 500);
});

test('logging failures never mask the business exception or recurse through the uploader', async () => {
  const value = runtime();
  value.wx.setStorageSync = () => { throw new Error('disk unavailable'); };
  value.wx.getRealtimeLogManager = () => { throw new Error('platform unavailable'); };
  assert.doesNotThrow(() => value.diagnostics.report('local.save', new Error('private failure')));
  const second = runtime();
  second.activity.record('cost_saved');
  second.wx.cloud = { callFunction: () => Promise.reject(new Error('network')) };
  await second.activity.flush();
  assert.equal(second.activity.status().pending, 1);
  assert.equal(second.logs.length, 1);
});

test('diagnostics batch through the existing uploader and recover without adding a recursive error', async () => {
  const value = runtime();
  const inputs = [];
  value.wx.cloud = { callFunction: input => { inputs.push(input); return Promise.resolve({ result: { ok: true, acceptedIds: input.data.events.map(event => event.id) } }); } };
  value.diagnostics.report('attach.upload', new Error('timeout'), { entityType: 'cost', entityId: 'c1' });
  value.diagnostics.report('voice.recognize', { errCode: -30003 });
  assert.equal(value.scheduled.length, 1);
  assert.equal(value.scheduled[0].delay, 2000);
  value.scheduled[0].callback();
  await value.activity.flush();
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].data.events.length, 2);
  assert.equal(value.activity.status().pending, 0);
  value.wx.getRealtimeLogManager = () => { throw new Error('not supported'); };
  assert.ok(value.diagnostics.report('sync.pull', { errCode: -502001 }));
  assert.equal(value.activity.status().pending, 1);
});

test('server diagnostic events validate atomically, retry idempotently and retain server-controlled expiry', async () => {
  const db = createDatabase();
  const now = Date.now();
  const service = createService(db, () => now);
  const event = { id: 'e1', name: 'runtime_error', at: now, source: 'test', status: 'failed', version: '1', diagnostic: info.build({ errCode: -30003 }, 'voice.recognize') };
  await service.dispatch('one', { action: 'putEvents', events: [event] });
  await service.dispatch('one', { action: 'putEvents', events: [structuredClone(event)] });
  assert.equal(db.dump('userEvents').length, 1);
  assert.equal(db.dump('userEvents')[0].expiresAt, now + 14 * 86400000);
  const unsafe = { ...event, id: 'bad', diagnostic: { ...event.diagnostic, message: 'private input' } };
  await assert.rejects(service.dispatch('one', { action: 'putEvents', events: [{ ...event, id: 'valid' }, unsafe] }), { code: 'badargs' });
  assert.equal(db.dump('userEvents').length, 1);
  await assert.rejects(service.dispatch('one', { action: 'putEvents', events: [{ ...event, expiresAt: now + 999999 }] }), { code: 'badargs' });
  assert.equal((await service.dispatch('other', { action: 'getEvents' })).items.length, 0);
  await service.dispatch('one', { action: 'putEvents', events: [{ ...event, id: 'stale', at: now - 15 * 86400000 }] });
  assert.equal(db.dump('userEvents').length, 1);
});

test('lazy cleanup removes only expired diagnostics, preserving business events and recent errors', async () => {
  const db = createDatabase();
  let now = Date.now() - 16 * 86400000;
  const service = createService(db, () => now);
  const event = { id: 'old', name: 'runtime_error', at: now, source: 'test', status: 'failed', version: '1', diagnostic: info.build(new Error('timeout'), 'ai.request') };
  await service.dispatch('one', { action: 'putEvents', events: [event, { id: 'action', name: 'cost_saved', at: now, source: 'test', status: 'saved_local', version: '1' }] });
  now = Date.now();
  await service.dispatch('one', { action: 'putEvents', events: [{ ...event, id: 'recent', at: now }] });
  assert.deepEqual(db.dump('userEvents').map(row => row.id).sort(), ['action', 'recent']);
});

test('AI failure records preserve diagnostic codes and HTTP status without response body', async () => {
  const db = createDatabase();
  const records = createRecords(db);
  await records.begin('one', { reqId: 'r1', ctxKey: 'g', message: 'fixture input' });
  const result = await records.finish('one', 'r1', { ok: false, reason: 'model', message: 'secret', diagnostic: info.build({ reason: 'upstream', httpStatus: 503 }, 'ai.model') }, 'fixture');
  assert.equal(result.diagnostic.httpStatus, 503);
  assert.equal(JSON.stringify(result).includes('secret'), false);
  assert.equal(db.dump('advisorRequests')[0].diagnostic.code, 'upstream');
});

test('operator report pages completely, masks owners and excludes expired or test diagnostics', () => {
  const now = Date.now();
  const rows = Array.from({ length: 125 }, (_, index) => ({ _id: String(index), _openid: 'private-owner', id: 'e' + index, at: now, expiresAt: now + 10000, source: index === 0 ? 'test' : 'system', diagnostic: info.build(new Error('timeout'), 'ai.request') }));
  const admin = { env: 'fixture', query(query) {
    if (query.includes('collection("advisorRequests")')) return { rows: [], total: 0 };
    assert.equal(query.includes('input:true'), false);
    assert.equal(query.includes('text:true'), false);
    const offset = +query.match(/skip\((\d+)\)/)[1];
    return { rows: rows.slice(offset, offset + 100), total: rows.length };
  } };
  const result = report({ admin, now });
  assert.equal(result.total, 124);
  assert.equal(JSON.stringify(result).includes('private-owner'), false);
  assert.equal(result.productionWrites, 0);
  assert.equal(report({ admin, now, includeTest: true }).total, 125);
  assert.throws(() => report({ admin, days: 20 }), /筛选参数/);
  const duplicate = { ...admin, query(query) { const page = admin.query(query); if (query.includes('skip(100)')) page.rows[0] = rows[0]; return page; } };
  assert.throws(() => report({ admin: duplicate, now }), /重复/);
});

test('operator report includes bounded AI diagnostics and timeout inference without reading user prompts', () => {
  const now = Date.now();
  const requests = [
    { _id: 'r1', _openid: 'private-owner', reqId: 'r1', startedAt: now - 1000, finishedAt: now, source: 'manual', status: 'succeeded', diagnostics: [info.build({ httpStatus: 503 }, 'ai.tool')] },
    { _id: 'r2', _openid: 'private-owner', reqId: 'r2', startedAt: now - 1000, source: 'manual', status: 'running', deadlineAt: now - 1 },
    { _id: 'r3', _openid: 'private-owner', reqId: 'r3', source: 'test', status: 'failed', diagnostic: info.build(new Error('timeout'), 'ai.model') }
  ];
  const admin = { env: 'fixture', query(query) {
    assert.equal(/input:true|result:true|reply:true|messages:true/.test(query), false);
    return query.includes('collection("advisorRequests")') ? { rows: requests, total: requests.length } : { rows: [], total: 0 };
  } };
  const value = report({ admin, now });
  assert.equal(value.total, 2);
  assert.equal(value.items.every(row => row.origin === 'advisorRequests'), true);
  assert.equal(value.items.some(row => row.diagnostic.httpStatus === 503), true);
  assert.equal(value.items.some(row => row.reqId === 'r2' && row.diagnostic.code === 'timeout'), true);
  assert.equal(JSON.stringify(value).includes('private-owner'), false);
});

test('successful AI responses still persist a bounded deduplicated tool-error summary', async () => {
  const db = createDatabase();
  const records = createRecords(db);
  await records.begin('one', { reqId: 'tools1', ctxKey: 'g', message: 'fixture input' });
  const diagnostic = info.build({ httpStatus: 503 }, 'ai.tool');
  const final = await records.finish('one', 'tools1', { ok: true, reply: 'fixture reply', diagnostics: [diagnostic, diagnostic, { ...diagnostic, message: 'forbidden' }] }, 'fixture');
  assert.equal(final.diagnostics.length, 1);
  assert.equal(db.dump('advisorRequests')[0].diagnostics[0].httpStatus, 503);
  assert.equal(JSON.stringify(final).includes('forbidden'), false);
});

test('operator expiry cleanup is dry-run by default and conditionally deletes only error records', () => {
  const now = Date.now();
  let rows = [{ _id: 'a'.repeat(64), name: 'runtime_error', expiresAt: now - 1 }];
  const admin = { env: 'fixture', query: () => ({ rows: structuredClone(rows), total: rows.length }), wx(endpoint, body) {
    if (endpoint.endsWith('databasecount')) return { count: rows.length };
    assert.match(body.query, /name:"runtime_error",expiresAt:db.command.lte/);
    rows = [];
    return { deleted: 1 };
  } };
  assert.deepEqual(cleanup({ admin, now }), { dryRun: true, expired: 1, deleted: 0, businessWrites: 0 });
  assert.equal(rows.length, 1);
  assert.equal(cleanup({ admin, now, apply: true }).verified, true);
  rows = [{ _id: 'b'.repeat(64), name: 'cost_saved', expiresAt: now - 1 }];
  assert.throws(() => cleanup({ admin, now, apply: true }), /拒绝删除/);
});

test('CLS is explicitly unavailable without a topic and its queries paginate and strip private payloads', () => {
  let searches = 0;
  const noTopic = { env: 'fixture', cloud: () => ({}) };
  assert.equal(cloudReport({ admin: noTopic }).reason, 'cls_not_configured');
  const admin = { env: 'fixture', cloud(service, action, input, version) {
    if (action === 'GetFunction') return { ClsTopicId: 'fixture-topic' };
    assert.equal(service, 'cls');
    assert.equal(version, '2020-10-16');
    assert.equal(input.QueryString, '"agriculture.error"');
    searches++;
    return { Results: [{ Time: 123, LogJson: JSON.stringify({ message: JSON.stringify({ event: 'agriculture.error', stage: 'ai.model', code: 'timeout', reqId: 'r1', secret: 'private' }) }) }], Context: 'cursor', ListOver: searches === 2 };
  } };
  const value = cloudReport({ admin });
  assert.equal(value.ok, true);
  assert.equal(searches, 2);
  assert.equal(value.items.length, 2);
  assert.equal(JSON.stringify(value).includes('private'), false);
});

test('database index installer only adds known log indexes and refuses to change existing ACL or schema', () => {
  let indexes = [];
  const actions = [];
  const admin = { env: 'fixture', cloud(service, action, input) {
    actions.push(action);
    if (action === 'DescribeDatabaseACL') return { AclTag: 'ADMINONLY' };
    if (action === 'DescribeTable') return { Indexes: indexes };
    assert.equal(action, 'UpdateTable');
    indexes = input.CreateIndexes.map(index => ({ Name: index.IndexName, Keys: index.MgoKeySchema.MgoIndexKeys }));
    return {};
  } };
  assert.equal(ensureLogIndexes(admin).created, 2);
  assert.equal(ensureLogIndexes(admin).created, 0);
  assert.equal(actions.includes('ModifyDatabaseACL'), false);
  indexes[0].Keys = [];
  assert.throws(() => ensureLogIndexes(admin), /定义不符/);
  assert.equal(LOG_INDEXES.length, 2);
});

test('activity summaries do not count diagnostics or old unverified system events as farmer activity', () => {
  const rows = {
    users: [{ _id: 'u1', _openid: 'one', lastLoginAt: Date.now() }],
    userEvents: [
      { _id: 'e1', _openid: 'one', name: 'app_open', at: Date.now(), source: 'system' },
      { _id: 'e2', _openid: 'one', name: 'app_open', at: Date.now(), source: 'system', envVersion: 'trial' },
      { _id: 'e3', _openid: 'one', name: 'runtime_error', at: Date.now(), source: 'system' },
      { _id: 'e4', _openid: 'one', name: 'startup_perf', at: Date.now(), source: 'system', envVersion: 'trial' }
    ],
    advisorRequests: []
  };
  const admin = { env: 'fixture', query(query) { const name = query.match(/collection\("(\w+)"\)/)[1]; return { total: rows[name].length, rows: rows[name] }; } };
  const value = activityReport({ admin }).users[0];
  assert.equal(value.activeDays.length, 1);
  assert.equal(value.unverifiedSourceEvents, 1);
  assert.equal(value.actions.runtime_error, undefined);
  assert.equal(value.actions.startup_perf, undefined);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createDatabase } = require('./ai-records-db');

function harness() {
  const db = createDatabase(), filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  let guards = 0;
  const sandbox = { exports: {}, require: name => name === 'wx-server-sdk' ? { init() {}, database: () => db } : name === './auth' ? { ...nativeRequire(name), touch: async () => { guards++; } } : nativeRequire(name), console: { error() {} }, Buffer, process, setTimeout: callback => setTimeout(callback, 0), clearTimeout };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + `
    exports.quota=()=>sessionContext.run({openid:'owner',event:{}},()=>rateLimit('owner','agent',30));
    exports.query=value=>sessionContext.run({event:{},references:new Map()},()=>{captureEvidence('query_finance',{},value);return Array.from(sessionContext.getStore().queryEvidence.values())[0];});
    exports.tool=(name,args,context)=>sessionContext.run({openid:'owner',event:{context},references:new Map(),metrics:{}},()=>impl('owner',name,args,[]));
  `, sandbox, { filename });
  return { db, api: sandbox.exports, guards: () => guards };
}

test('quota conflict retries preserve the auth fence and consume the request counter once', async () => {
  const h = harness(), transact = h.db.runTransaction.bind(h.db);
  let calls = 0;
  h.db.runTransaction = callback => transact(async txn => {
    const result = await callback(txn);
    if (++calls <= 7) throw Object.assign(new Error('TransactionConflict'), { errCode: -501001 });
    return result;
  });
  assert.equal(await h.api.quota(), true);
  assert.equal(calls, 8); assert.equal(h.guards(), 8);
  assert.equal(h.db.dump('config').find(row => row._id.startsWith('rl_agent_')).n, 1);
});

test('quota retries are bounded and do not retry unrelated or revoked-session errors', async () => {
  for (const [message, expected] of [['TransactionConflict', 10], ['session_revoked', 1]]) {
    const h = harness(); let calls = 0;
    h.db.runTransaction = async () => { calls++; throw new Error(message); };
    await assert.rejects(h.api.quota(), new RegExp(message)); assert.equal(calls, expected);
  }
});

test('financial observations retain trend, account-wide balance scope and incomplete valuation evidence', () => {
  const h = harness();
  const value = { scope: { kind: 'season', seasonId: 's1' }, source: 'cloud', complete: true, truncated: false, warnings: ['account_incomplete'], sourceRefs: [], observedVersions: [], summary: { income: 0, expense: 100 }, trend: [{ ym: '2026-11', expense: 0 }], trendScope: { from: '2026-06-01', to: '2026-11-30' }, balanceScope: 'account_all_history', balance: { cash: null }, accounts: [{ key: 'cash', balance: null }], stockValuation: { complete: false, knownValue: 0 } };
  const observed = JSON.parse(JSON.stringify(h.api.query(value)));
  assert.deepEqual(observed, { tool: 'query_finance', ...value });
});

test('local pending record read returns the same local amount and version without falling back to cloud', async () => {
  const h = harness();
  const snapshot = { version: 1, owner: 'owner', pending: true, capturedAt: Date.now(), range: { filter: { seasonId: 's1' }, version: 1 }, seasons: [{ id: 's1', plotId: 'p1', status: 'growing' }], plots: [{ id: 'p1', name: 'test' }], records: [{ id: 'local1', dir: 'out', date: '2026-11-05', totalCents: 15000, businessVersion: '1234567890abcdef', allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 15000, attributionState: 'active' }] }] };
  const context = { rangeSnapshot: snapshot };
  const found = await h.api.tool('read_record', { collection: 'costs', id: 'local1' }, context);
  assert.equal(found.record.totalCents, 15000); assert.equal(found.version, '1234567890abcdef'); assert.equal(found.source, 'local_pending_upload');
  const absent = await h.api.tool('read_record', { collection: 'costs', id: 'cloud-only' }, context);
  assert.equal(absent.error, 'RECORD_NOT_IN_SNAPSHOT');
  const invalid = await h.api.tool('query_summary', {}, { rangeSnapshot: { ...snapshot, version: 2 } });
  assert.equal(invalid.error, 'snapshot_invalid');
  const draft = await h.api.tool('draft_cost_update', { id: 'local1', patch: { note: 'changed' } }, context);
  assert.equal(draft.error, 'LOCAL_PENDING_SYNC_REQUIRED');
  const combined = await h.api.tool('draft_log_cost', { log: {}, cost: {} }, context);
  assert.equal(combined.error, 'LOCAL_PENDING_SYNC_REQUIRED');
  for (const patch of [{ totalCents: undefined }, { businessVersion: undefined }, { date: '2026-99-99' }, { allocationLedger: [{ seasonId: 's1', amountCents: 1, attributionState: 'active' }] }]) {
    const broken = { ...snapshot, records: [{ ...snapshot.records[0], ...patch }] };
    const invalidRecord = await h.api.tool('query_summary', {}, { rangeSnapshot: broken });
    assert.equal(invalidRecord.error, 'snapshot_invalid');
  }
});

const test = require('node:test');
const assert = require('node:assert/strict');

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
const mem = {};
let cloudData = {};
let failWrites = false;
let failRemoves = false;
let failStorage = '';
let failReads = null;
let repeatPages = false;
let pageSize = 100;
let beforeUpdate = null;
let afterWrite = null;
let calls = [];
let uploads = 0;
let failUploads = false;
const marker = (kind, value) => ({ kind, value });
const command = {
  gt: value => marker('gt', value), exists: value => marker('exists', value),
  set: value => marker('set', value), remove: () => marker('remove')
};
function matches(record, where) {
  return Object.entries(where).every(([key, value]) => {
    if (value && value.kind === 'gt') return record[key] > value.value;
    if (value && value.kind === 'exists') return (record[key] !== undefined) === value.value;
    if (key === '_openid' && record[key] === undefined) return value === mem.guyuji_openid;
    return record[key] === value;
  });
}
function collection(name) {
  function query(where = {}, offset = 0, limit = 100) {
    function rows() { return (cloudData[name] || []).filter(record => matches(record, where)).sort((left, right) => left._id.localeCompare(right._id)); }
    function writeGuard() { if (failWrites) throw new Error('Permission denied'); }
    return {
      where: conditions => query(conditions, offset, limit),
      orderBy: () => query(where, offset, limit),
      skip: next => query(where, next, limit),
      limit: next => query(where, offset, next),
      async count() {
        calls.push({ name, type: 'count', where });
        if (failReads && failReads(name, 'count', offset)) throw new Error('Read unavailable');
        return { total: rows().length };
      },
      async get() {
        calls.push({ name, type: 'get', where, offset, limit });
        if (failReads && failReads(name, 'get', offset)) throw new Error('Read unavailable');
        return { data: clone(rows().slice(repeatPages ? 0 : offset, (repeatPages ? 0 : offset) + Math.min(limit, pageSize))) };
      },
      async update({ data }) {
        writeGuard();
        if (beforeUpdate) await beforeUpdate(name);
        const selected = rows();
        selected.forEach(record => {
          Object.entries(data).forEach(([key, value]) => {
            if (value && value.kind === 'remove') delete record[key];
            else record[key] = clone(value && value.kind === 'set' ? value.value : value);
          });
        });
        if (afterWrite) await afterWrite(name);
        return { stats: { updated: selected.length } };
      },
      async remove() {
        if (failRemoves || failWrites) throw new Error('Remove permission denied');
        if (beforeUpdate) await beforeUpdate(name);
        const selected = rows();
        cloudData[name] = (cloudData[name] || []).filter(record => !selected.includes(record));
        return { stats: { removed: selected.length } };
      },
      async add({ data }) {
        writeGuard();
        if (Object.prototype.hasOwnProperty.call(data, '_openid')) throw new Error('Invalid Key Name: _openid');
        const id = data._id || name + '-new';
        if ((cloudData[name] || []).some(record => record._id === id)) throw new Error('Duplicate document');
        cloudData[name] = (cloudData[name] || []).concat(Object.assign({ _id: id, _openid: mem.guyuji_openid }, clone(data)));
        if (afterWrite) await afterWrite(name);
        return { _id: id };
      },
      doc(id) {
        return {
          async get() {
            if (failReads && failReads(name, 'doc', 0)) throw new Error('Read unavailable');
            const data = (cloudData[name] || []).find(record => record._id === id);
            if (!data) { const error = new Error('Document does not exist'); error.code = 'DATABASE_DOCUMENT_NOT_EXIST'; throw error; }
            return { data: clone(data) };
          },
          async set({ data }) {
            writeGuard();
            cloudData[name] = (cloudData[name] || []).filter(record => record._id !== id).concat(Object.assign({ _id: id }, clone(data)));
            if (afterWrite) await afterWrite(name);
            return {};
          },
          async remove() {
            if (failRemoves || failWrites) throw new Error('Remove permission denied');
            cloudData[name] = (cloudData[name] || []).filter(record => record._id !== id);
            return { stats: { removed: 1 } };
          }
        };
      }
    };
  }
  return query();
}
global.wx = {
  getStorageSync: key => clone(mem[key]),
  setStorageSync(key, value) { if (key === failStorage) throw new Error('Storage full'); mem[key] = clone(value); },
  cloud: {
    init() {},
    callFunction: () => Promise.resolve({ result: { openid: 'test-user' } }),
    uploadFile: async ({ cloudPath }) => { uploads++; if (failUploads) throw new Error('Upload offline'); return { fileID: 'cloud://test/' + cloudPath }; },
    database: () => ({ command, collection })
  }
};
global.getApp = () => null;
const store = require('../utils/store.js');
const sync = require('../utils/sync.js');
const attach = require('../utils/attach.js');

function reset(data = {}) {
  Object.keys(mem).forEach(key => delete mem[key]);
  mem.guyuji_openid = 'test-user';
  cloudData = {};
  failWrites = false;
  failRemoves = false;
  failStorage = '';
  failReads = null;
  repeatPages = false;
  pageSize = 100;
  beforeUpdate = null;
  afterWrite = null;
  calls = [];
  uploads = 0;
  failUploads = false;
  store.replaceAll(Object.assign({ _owner: mem.guyuji_openid }, data));
  sync.init('test-env');
}
function clearPending() { store.updateSync(data => { data._outbox = []; }); }
function reload() { store.replaceAll(clone(mem[store.KEY].accounts[mem.guyuji_openid])); }
function sampleTags() {
  return { _id: 'tags-user', cost: { agri: ['custom'] }, income: ['custom-income'], log: [], templates: [{ id: 'template-user' }], accounts: [{ id: 'bank-user', name: 'custom-bank', initial: 55 }], accountsVer: 999, stock: [{ id: 'stock-user', onHand: 90 }], stockInit: true, logStock: false, recurring: [{ id: 'rec-user' }], budget: { season: 500 }, varieties: { wheat: ['custom-variety'] }, tillage: ['custom-tillage'], unknownExtension: { nested: 44 }, updatedAt: 10, revision: 7 };
}

test('remote record reads are owner-filtered and missing doc permission errors cannot block new writes', async () => {
  reset();
  failReads = (name, type) => type === 'doc';
  store.plots.save({ id: 'p1', name: 'new' });
  await sync.flush();
  assert.equal(store.outbox().length, 0);
  assert.equal(cloudData.plots[0]._openid, 'test-user');
  assert.ok(calls.some(call => call.type === 'get' && call.where._id === 'p1' && call.where._openid === 'test-user'));
});

test('unchanged API weather timestamps and default tags do not create false conflicts', async () => {
  reset();
  cloudData.tags = [{ _id: 'tags-user', updatedAt: 10 }];
  cloudData.weather = [{ _id: 'p1@2026-10-30', plotId: 'p1', date: '2026-10-30', t: 20, p: 1, wind: 2, src: 'api', updatedAt: 10 }];
  await sync.pull();
  store.weather.putApi('p1', { '2026-10-30': { t: 20, p: 1, wind: 2 } });
  store.db().tags.logStock = false;
  store.save();
  await sync.pull();
  assert.equal(sync.status().conflicts, 0);
  await sync.flush();
  assert.equal(sync.status().conflicts, 0);
  assert.equal(store.outbox().length, 0);
  assert.equal(cloudData.tags[0].logStock, false);
});

test('unresolved conflicts retain pending payload without automatic retry or deadletter churn', async () => {
  reset();
  cloudData.plots = [{ _id: 'p1', name: 'base', updatedAt: 1 }];
  await sync.pull();
  store.plots.save({ id: 'p1', name: 'local' });
  cloudData.plots[0].name = 'remote';
  cloudData.plots[0].updatedAt = 2;
  await sync.flush();
  const evidence = clone(store.outbox());
  const reads = calls.length;
  for (let attempt = 0; attempt < 8; attempt++) await sync.flush();
  assert.deepEqual(store.outbox(), evidence);
  assert.equal(calls.length, reads);
  assert.equal(sync.status().dead, 0);
  assert.equal(sync.status().conflicts, 1);
  assert.equal(cloudData.plots[0].name, 'remote');
});

test('cloud weather merge respects pending manual edits and preserves remote manual provenance', () => {
  reset();
  store.weather.setManual('p1', '2026-10-29', 99, 5);
  store.weather.putApi('p1', { '2026-10-29': { t: 20, p: 1 }, '2026-10-30': { t: 21, p: 2, src: 'manual', updatedAt: 10 } }, { fromCloud: true });
  assert.equal(store.weather.ofPlot('p1')['2026-10-29'].t, 99);
  assert.equal(store.weather.ofPlot('p1')['2026-10-30'].src, 'manual');
  assert.equal(store.weather.ofPlot('p1')['2026-10-30'].updatedAt, 10);
  assert.equal(store.outbox().length, 1);
});

test('conflict reporting survives restart and time windows without losing new remote evidence', async () => {
  reset();
  const diagnostics = require('../utils/diagnostics.js');
  const original = diagnostics.report;
  const clock = Date.now;
  const reported = [];
  diagnostics.report = (stage, error, metadata) => {
    if (stage !== 'sync.conflict') return null;
    reported.push(metadata);
    return 'receipt_' + reported.length;
  };
  try {
    cloudData.plots = [{ _id: 'p1', name: 'base', updatedAt: 1 }];
    await sync.pull();
    store.plots.save({ id: 'p1', name: 'local' });
    cloudData.plots[0] = { _id: 'p1', name: 'remote', updatedAt: 2 };
    await sync.flush();
    assert.equal(reported.length, 1);
    const evidence = clone(sync.conflicts());
    const pending = clone(store.outbox());
    reload();
    Date.now = () => clock() + 6 * 60 * 1000;
    for (let attempt = 0; attempt < 3; attempt++) { await sync.pull(); await sync.flush(); }
    assert.equal(reported.length, 1);
    assert.deepEqual(sync.conflicts(), evidence);
    assert.deepEqual(store.outbox(), pending);
    cloudData.plots[0] = { _id: 'p1', name: 'new remote', updatedAt: 3 };
    await sync.pull();
    assert.equal(reported.length, 2);
    assert.equal(sync.conflicts().length, 2);
    assert.equal(sync.conflicts()[1].local.name, 'local');
    assert.equal(sync.conflicts()[1].base.name, 'base');
    assert.equal(sync.conflicts()[1].remote.name, 'new remote');
    assert.equal(sync.status().dead, 0);
  } finally { diagnostics.report = original; Date.now = clock; }
});

test('deadletter keeps payload and does not mark synced; retry writes actual cloud data', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'local', area: 10 });
  failWrites = true;
  for (let index = 0; index < 6; index++) await sync.flush();
  assert.equal(store.outbox().length, 0);
  assert.equal(sync.status().dead, 1);
  assert.equal(sync.status().dirty, true);
  assert.equal(sync.status().syncedAt, 0);
  await sync.pull();
  assert.equal(store.plots.get('p1').name, 'local');
  failWrites = false;
  assert.equal(sync.retryDead(), 1);
  const result = await sync.flush();
  assert.equal(result.pending, 0);
  assert.equal(result.dead, 0);
  assert.equal(cloudData.plots[0].name, 'local');
  assert.ok(result.syncedAt > 0);
});

test('reconcile removes confirmed ghost but preserves pending new record', async () => {
  reset({ plots: [{ id: 'ghost', name: 'ghost', updatedAt: 1 }] });
  store.plots.save({ id: 'pending', name: 'not-uploaded' });
  await sync.pull();
  assert.deepEqual(store.db().plots.map(record => record.id), ['pending']);
});

test('reconcile is daily only after all collections were read and saved', async () => {
  reset({ plots: [{ id: 'p1', name: 'ghost' }] });
  failReads = (name, type) => name === 'tasks' && type === 'count';
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
  assert.equal(store.db()._sync.reconcileAt.plots, undefined);
  failReads = null;
  await sync.pull();
  assert.equal(store.db().plots.length, 0);
  store.plots.save({ id: 'p2' });
  clearPending();
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
});

test('profile temporary avatar becomes fileID before persistent readback', async () => {
  reset();
  await sync.updateProfile({ nickName: '  farmer  ', avatarUrl: 'wxfile://temporary' });
  assert.equal(sync.profile().nickName, 'farmer');
  assert.match(sync.profile().avatarUrl, /^cloud:\/\//);
  const before = uploads;
  await sync.updateProfile({ avatarUrl: sync.profile().avatarUrl });
  assert.equal(uploads, before);
});

test('full tags schema and unknown fields survive pull then real cloud rewrite', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  await sync.pull();
  for (const field of ['accounts', 'income', 'templates', 'stock', 'recurring', 'budget', 'unknownExtension', 'varieties', 'tillage']) assert.deepEqual(store.db().tags[field], sampleTags()[field]);
  const tagAt = store.db().tags.updatedAt;
  store.plots.save({ id: 'p1', name: 'business-write' });
  assert.equal(store.db().tags.updatedAt, tagAt);
  store.db().tags.budget.season = 650;
  store.save();
  assert.deepEqual(store.outbox().find(entry => entry.col === 'tags').fields, ['budget']);
  await sync.flush();
  assert.equal(cloudData.tags.length, 1);
  assert.equal(cloudData.tags[0].budget.season, 650);
  for (const field of ['accounts', 'income', 'templates', 'stock', 'recurring', 'unknownExtension', 'varieties', 'tillage']) assert.deepEqual(cloudData.tags[0][field], sampleTags()[field]);
  reload();
  assert.equal(store.db().tags.budget.season, 650);
});

test('complete tags snapshot removes synced extension and aiActions without requeue', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  delete cloudData.tags[0].unknownExtension;
  delete cloudData.tags[0].aiActions;
  cloudData.tags[0].updatedAt = 20;
  await sync.pull();
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.deepEqual(store.db().tags.stock, sampleTags().stock);
  assert.equal(store.outbox().length, 0);
  reload();
  store.plots.save({ id: 'p1', name: 'unrelated-save' });
  assert.equal(store.outbox().some(entry => entry.col === 'tags'), false);
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
});

test('latest complete tags document does not revive deleted fields from older duplicates', async () => {
  reset();
  const older = Object.assign(sampleTags(), { _id: 'tags-old', aiActions: { oldAction: true } });
  const latest = Object.assign(sampleTags(), { updatedAt: 20 });
  delete latest.unknownExtension;
  cloudData.tags = [older, latest];
  await sync.pull();
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.equal(store.db()._sync.tagsDocId, latest._id);
  assert.equal(store.outbox().length, 0);
});

test('pending tags fields survive while unrelated synced deletions apply', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  const pending = store.outbox();
  delete cloudData.tags[0].unknownExtension;
  delete cloudData.tags[0].aiActions;
  cloudData.tags[0].updatedAt = 20;
  await sync.pull();
  assert.deepEqual(store.outbox(), pending);
  assert.equal(store.db().tags.budget.season, 650);
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.equal(sync.status().conflicts, 0);
});

test('pending and dead tags retain deleted-field payloads and full conflict evidence', async () => {
  for (const queue of ['pending', 'dead']) {
    reset();
    cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
    await sync.pull();
    store.db().tags.unknownExtension = { nested: 99 };
    store.db().tags.aiActions.newAction = true;
    store.save();
    if (queue === 'dead') {
      failWrites = true;
      for (let attempt = 0; attempt < 6; attempt++) await sync.flush();
      failWrites = false;
    }
    const evidence = clone(queue === 'dead' ? store.db()._sync.dead : store.outbox());
    delete cloudData.tags[0].unknownExtension;
    delete cloudData.tags[0].aiActions;
    cloudData.tags[0].stock = [{ id: 'stock-user', onHand: 123 }];
    cloudData.tags[0].updatedAt = 20;
    await sync.pull();
    assert.deepEqual(queue === 'dead' ? store.db()._sync.dead : store.outbox(), evidence);
    assert.deepEqual(store.db().tags.unknownExtension, { nested: 99 });
    assert.deepEqual(store.db().tags.aiActions, { oldAction: true, newAction: true });
    assert.equal(store.db().tags.stock[0].onHand, 123);
    const item = sync.conflicts().find(record => !record.resolvedAt);
    assert.deepEqual(item.local, evidence[0].data);
    assert.deepEqual(item.base, evidence[0].base);
    assert.equal(item.remote.unknownExtension, undefined);
    assert.equal(item.remote.aiActions, undefined);
    assert.equal(item.remote.stock[0].onHand, 123);
    await sync.pull();
    assert.equal(sync.conflicts().filter(record => !record.resolvedAt).length, 1);
    sync.resolveConflict(item.key, 'remote');
    assert.equal(store.db().tags.unknownExtension, undefined);
    assert.equal(store.db().tags.aiActions, undefined);
    assert.equal(sync.status().pending, 0);
    assert.equal(sync.status().dead, 0);
    assert.deepEqual(sync.conflicts()[0].local, evidence[0].data);
    assert.equal(sync.conflicts()[0].choice, 'remote');
  }
});

test('complete remote tags deletion resets config without reuploading stale fields', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  cloudData.tags = [];
  await sync.pull();
  for (const field of ['unknownExtension', 'aiActions', 'budget', 'varieties', 'tillage']) assert.equal(store.db().tags[field], undefined);
  assert.deepEqual(store.db().tags.stock, []);
  assert.deepEqual(store.db().tags.recurring, []);
  assert.deepEqual(store.db().tags.templates, []);
  assert.equal(store.db().tags.accounts.some(account => account.id === 'bank-user'), false);
  assert.ok(Array.isArray(store.tags.cost('agri')));
  assert.ok(Array.isArray(store.db().tags.log));
  assert.equal(store.db()._sync.tagsDocId, undefined);
  reload();
  store.plots.save({ id: 'p1', name: 'unrelated-save' });
  assert.equal(store.outbox().some(entry => entry.col === 'tags'), false);
  await sync.flush();
  assert.deepEqual(cloudData.tags, []);
});

test('complete tags deletion keeps pending and dead evidence until explicit conflict resolution', async () => {
  for (const queue of ['pending', 'dead']) {
    reset();
    cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
    await sync.pull();
    store.db().tags.budget = { season: 650 };
    store.save();
    if (queue === 'dead') {
      failWrites = true;
      for (let attempt = 0; attempt < 6; attempt++) await sync.flush();
      failWrites = false;
    }
    const evidence = clone(queue === 'dead' ? store.db()._sync.dead : store.outbox());
    cloudData.tags = [];
    await sync.pull();
    assert.deepEqual(queue === 'dead' ? store.db()._sync.dead : store.outbox(), evidence);
    assert.equal(store.db().tags.budget.season, 650);
    assert.equal(store.db().tags.unknownExtension, undefined);
    assert.equal(store.db().tags.aiActions, undefined);
    assert.equal(store.db()._sync.tagsDocId, 'tags-user');
    const item = sync.conflicts().find(record => !record.resolvedAt);
    assert.equal(item.remote, null);
    assert.equal(item.remoteDocId, 'tags-user');
    assert.deepEqual(item.local, evidence[0].data);
    assert.deepEqual(item.base, evidence[0].base);
    if (queue === 'dead') sync.retryDead();
    await sync.flush();
    assert.deepEqual(cloudData.tags, []);
    sync.resolveConflict(item.key, 'remote');
    assert.equal(store.db().tags.budget, undefined);
    assert.equal(store.db()._sync.tagsDocId, undefined);
    assert.equal(sync.status().pending, 0);
    assert.equal(sync.status().dead, 0);
    assert.equal(sync.status().conflicts, 0);
    assert.deepEqual(sync.conflicts()[0].local, evidence[0].data);
    await sync.flush();
    assert.deepEqual(cloudData.tags, []);
  }
});

test('explicit local tags resolution may recreate deleted config without unrelated old fields', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  cloudData.tags = [];
  await sync.pull();
  const item = sync.conflicts().find(record => !record.resolvedAt);
  assert.ok(item);
  sync.resolveConflict(item.key, 'local');
  await sync.flush();
  assert.equal(cloudData.tags.length, 1);
  assert.equal(cloudData.tags[0].budget.season, 650);
  assert.equal(cloudData.tags[0].unknownExtension, undefined);
  assert.equal(cloudData.tags[0].aiActions, undefined);
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().conflicts, 0);
  assert.equal(sync.conflicts()[0].remote, null);
  assert.equal(sync.conflicts()[0].choice, 'local');
});

test('legacy tags changes preserve their full payload when remote config is deleted', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  store.updateSync(data => { delete data._outbox[0].fields; });
  const pending = store.outbox();
  const local = clone(store.db().tags);
  cloudData.tags = [];
  await sync.pull();
  assert.deepEqual(store.outbox(), pending);
  assert.deepEqual(store.db().tags, local);
  const item = sync.conflicts().find(record => !record.resolvedAt);
  assert.equal(item.remote, null);
  assert.deepEqual(item.local, pending[0].data);
  assert.deepEqual(item.base, pending[0].base);
});

test('failed tags snapshot read never applies config deletion', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  const before = clone(store.db().tags);
  cloudData.tags = [];
  failReads = name => name === 'tags';
  const result = await sync.pull();
  assert.deepEqual(store.db().tags, before);
  assert.equal(store.db()._sync.tagsDocId, 'tags-user');
  assert.ok(result.pullErrors.tags);
});

test('tags upload receipt replaces synced fields deleted remotely without a preceding pull', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  delete cloudData.tags[0].unknownExtension;
  delete cloudData.tags[0].aiActions;
  cloudData.tags[0].updatedAt = 20;
  await sync.flush();
  assert.equal(store.db().tags.budget.season, 650);
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.equal(cloudData.tags[0].unknownExtension, undefined);
  assert.equal(cloudData.tags[0].aiActions, undefined);
  assert.equal(sync.status().pending, 0);
});

test('choosing remote tags conflict replaces unrelated synced fields as a complete snapshot', async () => {
  reset();
  cloudData.tags = [Object.assign(sampleTags(), { aiActions: { oldAction: true } })];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  delete cloudData.tags[0].unknownExtension;
  delete cloudData.tags[0].aiActions;
  cloudData.tags[0].budget = { season: 800 };
  cloudData.tags[0].updatedAt = 20;
  await sync.flush();
  const item = sync.conflicts().find(record => !record.resolvedAt);
  sync.resolveConflict(item.key, 'remote');
  assert.equal(store.db().tags.budget.season, 800);
  assert.equal(store.db().tags.unknownExtension, undefined);
  assert.equal(store.db().tags.aiActions, undefined);
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().conflicts, 0);
  assert.deepEqual(sync.conflicts()[0].local.unknownExtension, sampleTags().unknownExtension);
  assert.deepEqual(sync.conflicts()[0].local.aiActions, { oldAction: true });
});

test('default local fields never overwrite unread cloud configuration on budget push', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  store.db().tags.budget = { season: 700 };
  store.save();
  const before = clone(cloudData.tags);
  const result = await sync.flush();
  assert.equal(result.conflicts, 1);
  assert.deepEqual(cloudData.tags, before);
  assert.equal(store.db().tags.budget.season, 700);
  sync.resolveConflict(sync.conflicts()[0].key, 'local');
  await sync.flush();
  assert.equal(cloudData.tags[0].budget.season, 700);
  assert.deepEqual(cloudData.tags[0].accounts, sampleTags().accounts);
  assert.deepEqual(cloudData.tags[0].unknownExtension, sampleTags().unknownExtension);
});

test('all saved direct tags changes auto enqueue with independent revision', () => {
  reset();
  const fields = ['budget', 'accounts', 'income', 'templates', 'stock', 'stockInit', 'logStock', 'recurring', 'cost', 'log', 'varieties', 'tillage', 'extension'];
  fields.forEach((field, index) => {
    store.db().tags[field] = { changed: index };
    store.save();
    const entry = store.outbox().find(item => item.col === 'tags');
    assert.ok(entry.fields.includes(field), field);
    assert.equal(store.db().tags.revision, index + 1);
  });
});

test('failed tags discovery cannot create duplicate document', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  store.db().tags.budget = { season: 650 };
  store.save();
  failReads = name => name === 'tags';
  await sync.flush();
  assert.equal(cloudData.tags.length, 1);
  assert.equal(sync.status().pending, 1);
  assert.equal(sync.status().syncedAt, 0);
});

test('independent watermarks retry failed collection despite newer successful collection', async () => {
  reset();
  cloudData.costs = [{ _id: 'c1', amount: 5, updatedAt: 5000 }];
  cloudData.logs = [{ _id: 'l1', text: 'saved', updatedAt: 900000 }];
  failReads = name => name === 'costs';
  await sync.pull();
  assert.equal(sync.status().collectionPullAt.costs, undefined);
  assert.equal(sync.status().collectionPullAt.logs, 900000);
  assert.match(sync.status().pullError, /Read unavailable/);
  failReads = null;
  await sync.pull();
  assert.equal(store.costs.get('c1').amount, 5);
  assert.equal(sync.status().collectionPullAt.costs, 5000);
});

test('pagination beyond 2000 rows restores everything before reconciliation', async () => {
  reset();
  cloudData.plots = Array.from({ length: 2105 }, (_, index) => ({ _id: 'p' + String(index).padStart(4, '0'), area: index, updatedAt: 20 }));
  await sync.pull();
  assert.equal(store.db().plots.length, 2105);
  assert.equal(store.plots.get('p2104').area, 2104);
  assert.ok(calls.some(call => call.name === 'plots' && call.offset === 2100));
});

test('page read failure and truncation never advance watermark or delete local data', async () => {
  reset({ plots: [{ id: 'ghost' }] });
  cloudData.plots = Array.from({ length: 110 }, (_, index) => ({ _id: 'p' + index, updatedAt: 100 }));
  failReads = (name, type, offset) => name === 'plots' && type === 'get' && offset > 0;
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
  assert.equal(sync.status().collectionPullAt.plots, undefined);
  failReads = null;
  pageSize = 10;
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
  assert.equal(sync.status().collectionPullAt.plots, undefined);
  pageSize = 100;
  await sync.pull();
  assert.equal(store.db().plots.length, 110);
});

test('repeated pagination page is an error rather than loop or partial snapshot', async () => {
  reset({ plots: [{ id: 'ghost' }] });
  cloudData.plots = Array.from({ length: 110 }, (_, index) => ({ _id: 'p' + index, updatedAt: 100 }));
  repeatPages = true;
  await sync.pull();
  assert.equal(store.db().plots.length, 1);
  assert.match(sync.status().pullError, /repeated page/);
});

test('remove permission failures stay pending even when remote document is absent', async () => {
  reset({ plots: [{ id: 'p1', name: 'existing', updatedAt: 1 }] });
  store.plots.remove('p1');
  failRemoves = true;
  const result = await sync.flush();
  assert.equal(result.pending, 1);
  assert.equal(result.syncedAt, 0);
  failRemoves = false;
  await sync.flush();
  assert.equal(sync.status().pending, 0);
});

test('notfound delete is idempotent but ordinary read failures cannot count as notfound', async () => {
  reset({ plots: [{ id: 'p1', updatedAt: 1 }] });
  store.plots.remove('p1');
  failReads = (name, type) => name === 'plots' && type === 'get';
  await sync.flush();
  assert.equal(sync.status().pending, 1);
  failReads = null;
  await sync.flush();
  assert.equal(sync.status().pending, 0);
});

test('soft-deleted records restore on fresh device until 30 days, never hard remove', async () => {
  reset();
  cloudData.costs = [{ _id: 'c1', amount: 20, date: '2026-10-01', deletedAt: Date.now() - 2 * 86400000, updatedAt: 10 }];
  cloudData.logs = [{ _id: 'old-log', deletedAt: Date.now() - 31 * 86400000, updatedAt: 10 }];
  await sync.pull();
  assert.equal(store.trash.count(), 1);
  assert.equal(store.costs.get('c1').amount, 20);
  assert.equal(store.logs.get('old-log'), undefined);
  store.trash.restore('costs', 'c1');
  await sync.flush();
  assert.equal(cloudData.costs[0].deletedAt, undefined);
});

test('expired pending trash is protected; acknowledged expired trash purges after reload', async () => {
  reset();
  store.logs.save({ id: 'l1', text: 'offline', date: '2026-10-01' });
  store.logs.remove('l1');
  const dump = clone(store.db());
  dump.logs[0].deletedAt = Date.now() - 31 * 86400000;
  store.replaceAll(dump);
  assert.equal(store.trash.count(), 1);
  clearPending();
  reload();
  assert.equal(store.trash.count(), 0);
});

test('pending record survives newer remote pull; conflict saves both versions and blocks push', async () => {
  reset();
  cloudData.costs = [{ _id: 'c1', note: 'original', amount: 5, updatedAt: 1 }];
  await sync.pull();
  store.costs.save({ id: 'c1', note: 'offline-local', amount: 5 });
  cloudData.costs[0].note = 'other-device';
  cloudData.costs[0].updatedAt = Date.now() + 100000;
  await sync.pull();
  assert.equal(store.costs.get('c1').note, 'offline-local');
  const result = await sync.flush();
  assert.equal(result.conflicts, 1);
  assert.equal(cloudData.costs[0].note, 'other-device');
  assert.equal(sync.conflicts()[0].local.note, 'offline-local');
  assert.equal(sync.conflicts()[0].remote.note, 'other-device');
  sync.resolveConflict(sync.conflicts()[0].key, 'remote');
  assert.equal(store.costs.get('c1').note, 'other-device');
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().conflicts, 0);
  assert.equal(sync.conflicts().length, 1);
});

test('tags pending fields preserve local but merge unrelated cloud fields without blind LWW', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  cloudData.tags[0].stock = [{ id: 'stock-user', onHand: 123 }];
  cloudData.tags[0].updatedAt = Date.now() + 1000;
  await sync.pull();
  assert.equal(store.db().tags.budget.season, 650);
  assert.equal(store.db().tags.stock[0].onHand, 123);
  await sync.flush();
  assert.equal(cloudData.tags[0].stock[0].onHand, 123);
  assert.equal(cloudData.tags[0].budget.season, 650);
});

test('choosing remote tags removes locally edited fields deleted in cloud without requeue', async () => {
  reset();
  cloudData.tags = [sampleTags()];
  await sync.pull();
  store.db().tags.budget = { season: 650 };
  store.save();
  delete cloudData.tags[0].budget;
  cloudData.tags[0].updatedAt = Date.now() + 1000;
  await sync.pull();
  const item = sync.conflicts().find(record => !record.resolvedAt);
  assert.equal(item.local.budget.season, 650);
  assert.equal(item.remote.budget, undefined);
  sync.resolveConflict(item.key, 'remote');
  assert.equal(store.db().tags.budget, undefined);
  assert.equal(sync.status().pending, 0);
  await sync.flush();
  assert.equal(cloudData.tags[0].budget, undefined);
  reload();
  assert.equal(store.db().tags.budget, undefined);
});

test('conditional update rejects race without overwriting concurrent remote change', async () => {
  reset();
  cloudData.logs = [{ _id: 'l1', text: 'base', updatedAt: 1 }];
  await sync.pull();
  store.logs.save({ id: 'l1', text: 'local' });
  beforeUpdate = async name => {
    if (name === 'logs') { cloudData.logs[0].text = 'racing-device'; cloudData.logs[0].updatedAt = Date.now() + 1000; beforeUpdate = null; }
  };
  await sync.flush();
  assert.equal(cloudData.logs[0].text, 'racing-device');
  assert.equal(sync.status().conflicts, 1);
});

test('save and queue are persisted atomically; failed storage throws and rolls cache back', () => {
  reset();
  failStorage = store.KEY;
  assert.throws(() => store.plots.save({ id: 'p1', name: 'unsaved' }), /Storage full/);
  assert.equal(store.plots.get('p1'), undefined);
  assert.equal(store.outbox().length, 0);
  assert.equal(mem[store.KEY].accounts[mem.guyuji_openid].plots.length, 0);
  assert.equal(mem.guyuji_storage_err, 1);
  failStorage = '';
  store.plots.save({ id: 'p2', name: 'saved' });
  assert.equal(mem[store.KEY].accounts[mem.guyuji_openid].plots[0].id, 'p2');
  assert.equal(mem[store.KEY].accounts[mem.guyuji_openid]._outbox[0].id, 'p2');
  assert.equal(sync.status().storageError, false);
  assert.equal(mem.guyuji_storage_err, 0);
});

test('acknowledgment storage failure leaves payload queued for idempotent retry', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'saved' });
  afterWrite = async () => { failStorage = store.KEY; };
  await assert.rejects(sync.flush(), /Storage full/);
  assert.equal(store.outbox().length, 1);
  assert.equal(sync.status().syncedAt, 0);
  failStorage = '';
  afterWrite = null;
  await sync.flush();
  assert.equal(store.outbox().length, 0);
  assert.equal(cloudData.plots.length, 1);
});

test('edit during upload is not dequeued and next retry uses acknowledged base', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'first' });
  afterWrite = async () => {
    afterWrite = null;
    store.plots.save({ id: 'p1', name: 'second' });
  };
  await sync.flush();
  assert.equal(store.outbox().length, 1);
  assert.equal(cloudData.plots[0].name, 'first');
  await sync.flush();
  assert.equal(cloudData.plots[0].name, 'second');
  assert.equal(store.outbox().length, 0);
});

test('flush uploads attachments once and reports failed attachment even after record push', async () => {
  reset();
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] });
  failUploads = true;
  const failed = await sync.flush();
  assert.equal(uploads, 1);
  assert.equal(failed.attachments, 1);
  assert.equal(failed.attachmentFailed, 1);
  assert.equal(failed.syncedAt, 0);
  assert.equal(failed.dirty, true);
  failUploads = false;
  const succeeded = await sync.flush();
  assert.equal(uploads, 2);
  assert.equal(succeeded.attachments, 0);
  assert.match(cloudData.costs[0].attachments[0].fileID, /^cloud:\/\//);
  assert.ok(succeeded.syncedAt > 0);
});

test('attachment flush accepts promises and callback mocks without duplicate upload', async () => {
  reset();
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] });
  const original = wx.cloud.uploadFile;
  wx.cloud.uploadFile = options => { uploads++; options.success({ fileID: 'cloud://callback' }); return {}; };
  try {
    await Promise.all([attach.flush('c1'), attach.flush('c1')]);
    assert.equal(uploads, 1);
    assert.equal(store.costs.get('c1').attachments[0].fileID, 'cloud://callback');
  } finally { wx.cloud.uploadFile = original; }
});

test('attachment fileID storage failure rejects without reporting saved success', async () => {
  reset();
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] });
  failStorage = store.KEY;
  await assert.rejects(attach.flush('c1'), /Storage full/);
  assert.equal(store.costs.get('c1').attachments[0].fileID, undefined);
  assert.equal(attach.pendingCount(store.costs.get('c1')), 1);
  assert.equal(mem[store.KEY].accounts[mem.guyuji_openid].costs[0].attachments[0].fileID, undefined);
  failStorage = '';
  assert.equal(await attach.flush('c1'), 1);
});

test('attachment callback from previous account cannot attach its fileID to current account', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] });
  const original = wx.cloud.uploadFile;
  let complete;
  wx.cloud.uploadFile = () => new Promise(resolve => { complete = resolve; });
  try {
    const pending = attach.flush('c1');
    mem.guyuji_openid = 'accountB';
    store.replaceAll({ _owner: mem.guyuji_openid, costs: [{ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] }] });
    complete({ fileID: 'cloud://previous-account/receipt' });
    await assert.rejects(pending, /account_changed/);
    assert.equal(store.costs.get('c1').attachments[0].fileID, undefined);
    assert.equal(store.outbox().length, 0);
  } finally { wx.cloud.uploadFile = original; }
});

test('old attachment upload failure cannot mark another account attachment failed', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] });
  const original = wx.cloud.uploadFile;
  let fail;
  wx.cloud.uploadFile = () => new Promise((resolve, reject) => { fail = reject; });
  try {
    const pending = attach.flush('c1');
    mem.guyuji_openid = 'accountB';
    store.replaceAll({ _owner: mem.guyuji_openid, costs: [{ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file', size: 12 }] }] });
    fail(new Error('old account upload failed'));
    await assert.rejects(pending, /account_changed/);
    assert.equal(store.costs.get('c1').attachments[0].uploadFailed, undefined);
  } finally { wx.cloud.uploadFile = original; }
});

test('attachment upload deduplication is scoped per account even with the same cost ID', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] });
  const original = wx.cloud.uploadFile;
  const complete = [];
  wx.cloud.uploadFile = () => new Promise(resolve => { complete.push(resolve); });
  let first;
  let second;
  try {
    first = attach.flush('c1');
    mem.guyuji_openid = 'accountB';
    store.replaceAll({ _owner: mem.guyuji_openid, costs: [{ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] }] });
    second = attach.flush('c1');
    assert.notEqual(first, second);
    assert.equal(complete.length, 2);
    complete[0]({ fileID: 'cloud://accountA/receipt' });
    complete[1]({ fileID: 'cloud://accountB/receipt' });
    await assert.rejects(first, /account_changed/);
    assert.equal(await second, 1);
    assert.equal(store.costs.get('c1').attachments[0].fileID, 'cloud://accountB/receipt');
  } finally {
    complete.forEach(resolve => resolve({ fileID: 'cloud://cleanup-test' }));
    await Promise.allSettled([first, second].filter(Boolean));
    wx.cloud.uploadFile = original;
  }
});

test('account change during upload prevents old cloud acknowledgment from mutating new outbox', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  store.plots.save({ id: 'p1', name: 'old owner' });
  afterWrite = async () => {
    mem.guyuji_openid = 'accountB';
    store.replaceAll({});
    store.plots.save({ id: 'new', name: 'new owner' });
  };
  await assert.rejects(sync.flush(), /account_changed/);
  assert.equal(store.plots.get('new').name, 'new owner');
  assert.equal(store.outbox().length, 1);
  assert.equal(store.db()._sync.syncedAt, undefined);
  assert.equal(store.db()._sync.dead.length, 0);
});

test('account change during cloud read prevents old records from merging into new account', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  cloudData.plots = [{ _id: 'old', name: 'old cloud', updatedAt: 10 }];
  const original = wx.cloud.database;
  wx.cloud.database = () => {
    const database = original();
    return { command: database.command, collection(name) {
      const result = database.collection(name);
      if (name !== 'plots') return result;
      const count = result.count;
      result.count = async () => {
        mem.guyuji_openid = 'accountB';
        store.replaceAll({ _owner: mem.guyuji_openid, plots: [{ id: 'new', name: 'new local' }] });
        return count();
      };
      result.where = () => result;
      return result;
    } };
  };
  try {
    await assert.rejects(sync.pull(), /account_changed/);
    assert.equal(store.plots.get('old'), undefined);
    assert.equal(store.plots.get('new').name, 'new local');
    assert.deepEqual(store.db()._sync.pullErrors, {});
  } finally { wx.cloud.database = original; }
});

test('logged out sync never uploads records or attachments under implicit cloud credentials', async () => {
  reset();
  delete mem.guyuji_openid;
  store.costs.save({ id: 'c1', attachments: [{ name: 'receipt', localPath: 'local-file' }] });
  await sync.flush();
  await sync.pull();
  assert.equal(uploads, 0);
  assert.equal(calls.length, 0);
  assert.equal(cloudData.costs, undefined);
  assert.equal(store.outbox().length, 1);
});

test('avatar upload ending after account change never overwrites current profile or calls profile save', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  mem.guyuji_profile = { nickName: 'old', avatarUrl: '' };
  const original = wx.cloud.uploadFile;
  let complete;
  wx.cloud.uploadFile = () => new Promise(resolve => { complete = resolve; });
  try {
    const pending = sync.updateProfile({ avatarUrl: 'wxfile://old-avatar' });
    mem.guyuji_openid = 'accountB';
    mem.guyuji_profile = { nickName: 'new', avatarUrl: 'cloud://new-avatar' };
    complete({ fileID: 'cloud://old-avatar' });
    await assert.rejects(pending, /account_changed/);
    assert.deepEqual(sync.profile(), { nickName: 'new', avatarUrl: 'cloud://new-avatar' });
  } finally { wx.cloud.uploadFile = original; }
});

test('late login response does not log in again after explicit local logout', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  const original = wx.cloud.callFunction;
  let complete;
  wx.cloud.callFunction = () => new Promise(resolve => { complete = resolve; });
  try {
    const pending = sync.login();
    delete mem.guyuji_openid;
    delete mem.guyuji_profile;
    complete({ result: { openid: 'accountA', user: { nickName: 'old', avatarUrl: 'cloud://old' } } });
    await assert.rejects(pending, /account_changed/);
    assert.equal(mem.guyuji_openid, undefined);
    assert.equal(mem.guyuji_profile, undefined);
  } finally { wx.cloud.callFunction = original; }
});

test('different cloud login identity is not silently bound to another account local data', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  const original = wx.cloud.callFunction;
  wx.cloud.callFunction = async () => ({ result: { openid: 'accountB', user: { nickName: 'new' } } });
  try {
    await assert.rejects(sync.login(), /account_changed/);
    assert.equal(mem.guyuji_openid, 'accountA');
  } finally { wx.cloud.callFunction = original; }
});

test('avatar response must contain fileID before local profile save', async () => {
  reset();
  mem.guyuji_profile = { nickName: 'old', avatarUrl: 'cloud://existing' };
  const original = wx.cloud.uploadFile;
  wx.cloud.uploadFile = async () => ({});
  try {
    await assert.rejects(sync.updateProfile({ avatarUrl: 'wxfile://new-avatar' }), /Missing avatar fileID/);
    assert.equal(sync.profile().avatarUrl, 'cloud://existing');
  } finally { wx.cloud.uploadFile = original; }
});

test('late subscription response cannot overwrite a different account allowance', async () => {
  reset();
  mem.guyuji_openid = 'accountA';
  mem.guyuji_subs = { weather: 1 };
  const original = wx.cloud.callFunction;
  let complete;
  wx.cloud.callFunction = () => new Promise(resolve => { complete = resolve; });
  try {
    const pending = sync.subInc('weather', 1);
    mem.guyuji_openid = 'accountB';
    mem.guyuji_subs = { weather: 5 };
    complete({ result: { openid: 'accountA', user: { subs: { weather: 2 } } } });
    await assert.rejects(pending, /account_changed/);
    assert.deepEqual(sync.subs(), { weather: 5 });
  } finally { wx.cloud.callFunction = original; }
});

test('local ownership metadata never becomes remotely writable business fields', async () => {
  reset();
  store.plots.save({ id: 'p1', name: 'owned', _owner: 'test-user', _localReviewed: ['legacy:123'] });
  await sync.flush();
  assert.equal(cloudData.plots[0].name, 'owned');
  assert.equal(cloudData.plots[0]._owner, undefined);
  assert.equal(cloudData.plots[0]._localReviewed, undefined);
});

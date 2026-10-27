const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { verify, sha256, key, capture, tableInventory, storageInventory, indexDefinitions } = require('../../scripts/data-backup');
const { readPages } = require('../../scripts/cloud-admin');
const { drill } = require('../../scripts/data-restore-drill');

function snapshot() {
  const rows = [{ _id: 'cost1', amount: 15 }];
  return { env: 'test', capturedAt: '2026-10-27T00:00:00Z', collections: [{ name: 'costs', count: 1, rows, sha256: sha256(JSON.stringify(rows)) }], files: [{ data: Buffer.from('附件').toString('base64'), sha256: sha256(Buffer.from('附件')) }] };
}

test('备份校验覆盖集合条数、每条数据与附件内容', () => {
  assert.equal(verify(snapshot()).documents, 1);
  const changed = snapshot();
  changed.collections[0].rows[0].amount = 20;
  assert.throws(() => verify(changed), /校验失败/);
  const file = snapshot();
  file.files[0].data = Buffer.from('已损坏').toString('base64');
  assert.throws(() => verify(file), /文件校验失败/);
});

test('丢失备份密钥必须报错，不能生成新密钥伪装恢复', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-backup-key-'));
  const filename = path.join(directory, 'backup.key');
  try {
    assert.throws(() => key(filename), /密钥缺失/);
    assert.equal(fs.existsSync(filename), false);
    const first = key(filename, true);
    assert.equal(first.length, 32);
    assert.deepEqual(key(filename), first);
    assert.equal(fs.statSync(filename).mode & 0o077, 0);
    fs.writeFileSync(filename, 'damaged');
    assert.throws(() => key(filename), /密钥损坏/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('服务端实际返回短页时持续读取，不能用短页当结束', () => {
  const items = Array.from({ length: 34 }, (_, index) => ({ _id: 'doc_' + index }));
  const offsets = [];
  const result = readPages(offset => { offsets.push(offset); return { rows: items.slice(offset, offset + 20), total: items.length }; }, row => row._id);
  assert.equal(result.length, 34);
  assert.deepEqual(offsets, [0, 20]);
});

test('漏页、重复页、错误总数、读取期间总数变化必须报错', () => {
  assert.throws(() => readPages(offset => ({ rows: offset ? [] : [{ _id: 'one' }], total: 2 }), row => row._id), /未完整/);
  assert.throws(() => readPages(() => ({ rows: [{ _id: 'one' }], total: 2 }), row => row._id), /重复/);
  assert.throws(() => readPages(() => ({ rows: [], total: undefined }), row => row._id), /总条数无效/);
  assert.throws(() => readPages(offset => ({ rows: [{ _id: 'row_' + offset }], total: offset ? 3 : 2 }), row => row._id), /总条数变化/);
  assert.throws(() => readPages(() => ({ rows: [{ _id: 'one' }], total: 0 }), row => row._id), /超过/);
});

test('集合清单分页同样处理短页，隔离集合排除而业务全集合不漏', () => {
  const tables = Array.from({ length: 121 }, (_, index) => ({ TableName: index === 120 ? 'verify_restore_test' : 'table_' + index }));
  const offsets = [];
  const admin = { env: 'test', cloud(service, action, args) {
    assert.equal(action, 'DescribeTables');
    offsets.push(args.MgoOffset);
    return { Tables: tables.slice(args.MgoOffset, args.MgoOffset + 20), Pager: { Total: tables.length } };
  } };
  assert.equal(tableInventory(admin).length, 120);
  assert.deepEqual(offsets, [0, 20, 40, 60, 80, 100, 120]);
});

function listing(contents, truncated, marker) {
  return Buffer.from('<ListBucketResult><IsTruncated>' + String(truncated) + '</IsTruncated>' + (marker ? '<NextMarker>' + marker + '</NextMarker>' : '') + contents.map(file => '<Contents><Key>' + file.key + '</Key><Size>' + file.bytes + '</Size><ETag>' + (file.etag || 'hash') + '</ETag><LastModified>2026-10-27T00:00:00Z</LastModified></Contents>').join('') + '</ListBucketResult>');
}

test('云文件分页和清单解码完整，错误响应和重复文件不能当空桶', () => {
  const storage = { Bucket: 'bucket', Region: 'ap-shanghai' };
  const admin = { cos(bucket, region, key, query) {
    return query.marker ? listing([{ key: 'b&amp;c.png', bytes: 2 }], false) : listing([{ key: 'a.png', bytes: 1 }], true, 'a.png');
  } };
  assert.deepEqual(storageInventory(admin, storage).map(file => file.key), ['a.png', 'b&c.png']);
  assert.throws(() => storageInventory({ cos: () => Buffer.from('<Error>Denied</Error>') }, storage), /清单未完整/);
  assert.throws(() => storageInventory({ cos: () => listing([{ key: 'a', bytes: 1 }, { key: 'a', bytes: 1 }], false) }, storage), /重复/);
  assert.throws(() => storageInventory({ cos: () => listing([{ key: 'a', bytes: -1 }], false) }, storage), /长度无效/);
  assert.throws(() => storageInventory({ cos: () => listing([], true) }, storage), /分页未完整/);
});

function backupAdmin() {
  const state = { tableCalls: 0, rowCalls: 0, listCalls: 0, tableChanged: false, rowsChanged: false, filesChanged: false, shortFile: false, aclCalls: 0, aclChanged: false, published: false };
  const rows = [{ _id: 'one', amount: 3 }];
  const admin = { env: 'test', cloud(service, action) {
    if (action === 'DescribeEnvs') return { EnvList: [{ EnvId: 'test', Storages: [{ Bucket: 'bucket', Region: 'ap-shanghai' }] }] };
    if (action === 'DescribeTables') {
      state.tableCalls++;
      const tables = [{ TableName: 'costs' }];
      if (state.tableChanged && state.tableCalls > 1) tables.push({ TableName: 'new_table' });
      return { Tables: tables, Pager: { Total: tables.length } };
    }
    if (action === 'DescribeTable') return { Indexes: [] };
    if (action === 'DescribeDatabaseACL') { state.aclCalls++; return { AclTag: state.aclChanged && state.aclCalls > 1 ? 'PUBLIC' : 'PRIVATE' }; }
    throw new Error('unexpected action');
  }, all() {
    state.rowCalls++;
    return state.rowsChanged && state.rowCalls > 2 ? [{ _id: 'one', amount: 4 }] : rows;
  }, cos(bucket, region, key) {
    if (key) return Buffer.from(state.shortFile ? 'x' : 'xy');
    state.listCalls++;
    return listing([{ key: 'a', bytes: 2, etag: state.filesChanged && state.listCalls > 1 ? 'changed' : 'hash' }], false);
  } };
  return { state, admin, publish(snapshot) { state.published = true; return snapshot; } };
}

test('完整备份最终复核合集、文件、金额及权限，变化时拒绝发布', () => {
  const normal = backupAdmin();
  assert.equal(capture(normal).files.length, 1);
  assert.equal(normal.state.published, true);
  for (const field of ['tableChanged', 'rowsChanged', 'filesChanged', 'shortFile', 'aclChanged']) {
    const fixture = backupAdmin();
    fixture.state[field] = true;
    assert.throws(() => capture(fixture), /变化|下载完整/);
    assert.equal(fixture.state.published, false);
  }
});

test('索引访问统计变化不冒充定义变化，唯一性、顺序和部分条件仍需核对', () => {
  const original = { Indexes: [{ Name: 'owner', Keys: [{ Name: '_openid', Direction: '1' }], Unique: false, Sparse: false, Accesses: { Ops: 3 }, Size: 12288 }] };
  const changed = structuredClone(original);
  changed.Indexes[0].Accesses.Ops = 5;
  changed.Indexes[0].Size = 24576;
  assert.deepEqual(indexDefinitions(original), indexDefinitions(changed));
  changed.Indexes[0].Unique = true;
  assert.notDeepEqual(indexDefinitions(original), indexDefinitions(changed));
  changed.Indexes[0].Unique = false;
  changed.Indexes[0].PartialFilterExpression = '{"active":true}';
  assert.notDeepEqual(indexDefinitions(original), indexDefinitions(changed));
  assert.throws(() => indexDefinitions({}), /未完整/);
});

test('记录引用云文件必须存在，不能用云数据完整掩盖附件丢失', () => {
  const value = snapshot();
  value.environment = { Storages: [{ Bucket: 'bucket', Region: 'ap-shanghai' }] };
  value.files[0] = Object.assign(value.files[0], { key: 'attach/one.png', bucket: 'bucket', region: 'ap-shanghai', bytes: Buffer.from(value.files[0].data, 'base64').length });
  value.collections[0].rows[0].attachments = [{ fileID: 'cloud://test.bucket/attach/one.png' }];
  value.collections[0].sha256 = sha256(JSON.stringify(value.collections[0].rows));
  assert.equal(verify(value).files, 1);
  const missing = structuredClone(value);
  missing.files = [];
  assert.throws(() => verify(missing), /引用缺失/);
  const repeated = structuredClone(value);
  repeated.files.push(repeated.files[0]);
  assert.throws(() => verify(repeated), /重复/);
  const wrongBucket = structuredClone(value);
  wrongBucket.files[0].bucket = 'not-this-project';
  assert.throws(() => verify(wrongBucket), /归属/);
  const shortFile = structuredClone(value);
  shortFile.files[0].bytes++;
  assert.throws(() => verify(shortFile), /长度/);
});

function restoreAdmin() {
  const state = { targets: new Set(), originals: new Set(['costs', 'production']), indexes: {}, added: {}, createReplyLost: false, deleteReplyWithoutEffect: false, readsMismatch: false };
  const admin = { env: 'test', cloud(service, action, args) {
    if (action === 'DescribeTables') {
      const tables = [...state.originals, ...state.targets].map(TableName => ({ TableName }));
      return { Tables: tables.slice(args.MgoOffset, args.MgoOffset + args.MgoLimit), Pager: { Total: tables.length } };
    }
    if (action === 'CreateTable') {
      assert.ok(args.TableName.startsWith('verify_restore_'));
      assert.equal(args.PermissionInfo.AclTag, 'ADMINONLY');
      state.targets.add(args.TableName);
      state.added[args.TableName] = [];
      if (state.createReplyLost) throw new Error('lost creation acknowledgement');
      return {};
    }
    if (action === 'UpdateTable') {
      state.indexes[args.TableName] = args.CreateIndexes.map(index => ({ Name: index.IndexName, Keys: index.MgoKeySchema.MgoIndexKeys, Unique: index.MgoKeySchema.MgoIsUnique, Sparse: index.MgoKeySchema.MgoIsSparse, PartialFilterExpression: index.MgoKeySchema.PartialFilterExpression }));
      return {};
    }
    if (action === 'DescribeTable') return { Indexes: state.indexes[args.TableName] || [] };
    if (action === 'DescribeDatabaseACL') return { AclTag: 'ADMINONLY' };
    if (action === 'DeleteTable') {
      assert.ok(args.TableName.startsWith('verify_restore_'));
      if (!state.deleteReplyWithoutEffect) state.targets.delete(args.TableName);
      return {};
    }
    throw new Error('unexpected cloud action');
  }, wx(endpoint, args) {
    assert.equal(endpoint, '/tcb/databaseadd');
    const matched = args.query.match(/^db\.collection\(("[^"]+")\)\.add\(\{data:(.*)\}\)$/);
    assert.ok(matched);
    state.added[JSON.parse(matched[1])].push(JSON.parse(matched[2]));
    return {};
  }, all(name) {
    return state.readsMismatch ? [] : state.added[name];
  } };
  const value = snapshot();
  value.collections[0].schema = { Indexes: [{ Name: 'active_owner', Keys: [{ Name: '_openid', Direction: '1' }], Unique: true, Sparse: false, PartialFilterExpression: '{"active":true}' }] };
  value.collections[0].acl = { AclTag: 'PRIVATE' };
  return { admin, state, snapshot: value };
}

test('隔离演练完整还原部分索引并回读清理，不修改生产集合', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-restore-receipt-'));
  try {
    const fixture = restoreAdmin();
    const result = drill('fixture.enc.json', { ...fixture, receiptDirectory: directory });
    assert.equal(result.verified, true);
    assert.equal(result.cleanup, true);
    assert.equal(result.files, 1);
    assert.equal(result.productionCollectionsChanged, false);
    assert.equal(fixture.state.targets.size, 0);
    assert.equal([...Object.values(fixture.state.indexes)][0][0].PartialFilterExpression, '{"active":true}');
    assert.deepEqual([...fixture.state.originals], ['costs', 'production']);
    assert.equal(fs.readdirSync(path.join(directory, 'restore-drill-receipts')).length, 1);
    assert.equal(fs.statSync(path.join(directory, 'restore-drill-status.json')).mode & 0o077, 0);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('创建成功但回包丢失仍定位并清理自己的演练集合', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-restore-receipt-'));
  try {
    const fixture = restoreAdmin();
    fixture.state.createReplyLost = true;
    assert.throws(() => drill('fixture.enc.json', { ...fixture, receiptDirectory: directory }), /lost creation/);
    const receipt = JSON.parse(fs.readFileSync(path.join(directory, 'restore-drill-status.json'), 'utf8'));
    assert.equal(receipt.verified, false);
    assert.equal(receipt.cleanup, true);
    assert.match(receipt.error, /lost creation/);
    assert.equal(fixture.state.targets.size, 0);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('删除接口返回成功但集合仍存在时不得称清理完成', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-restore-receipt-'));
  try {
    const fixture = restoreAdmin();
    fixture.state.deleteReplyWithoutEffect = true;
    assert.throws(() => drill('fixture.enc.json', { ...fixture, receiptDirectory: directory }), /未清理/);
    const receipt = JSON.parse(fs.readFileSync(path.join(directory, 'restore-drill-status.json'), 'utf8'));
    assert.equal(receipt.verified, true);
    assert.equal(receipt.cleanup, false);
    assert.equal(receipt.cleanupFailures.length, 1);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('恢复读回不一致保留失败回执并完成隔离清理', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-restore-receipt-'));
  try {
    const fixture = restoreAdmin();
    fixture.state.readsMismatch = true;
    assert.throws(() => drill('fixture.enc.json', { ...fixture, receiptDirectory: directory }), /恢复不一致/);
    const receipt = JSON.parse(fs.readFileSync(path.join(directory, 'restore-drill-status.json'), 'utf8'));
    assert.equal(receipt.verified, false);
    assert.equal(receipt.cleanup, true);
    assert.equal(fixture.state.targets.size, 0);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

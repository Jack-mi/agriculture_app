const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../utils/business-domain');

const cost = {
  id: 'cost-ai', dir: 'out', date: '2026-11-10', category: 'agri', subtypeName: '化肥', totalCents: 10000,
  allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 10000, attributionState: 'active' }],
  calc: { mode: 'fixed' }, settlement: { state: 'unknown' }, note: '', attachments: []
};
const valid = {
  'cost.create': cost,
  'cost.update': { costId: cost.id, patch: { note: '更正' } },
  'grainSale.create': { ...cost, dir: 'in', category: 'grain', soldQtyJinDecimal: '100' },
  'grainSale.update': { costId: cost.id, patch: { note: '售粮更正' } },
  'harvest.upsert': { mode: 'single', seasonId: 'season', date: '2026-11-10', yieldJinDecimal: '1000' },
  'season.restore': { seasonId: 'season' },
  'season.purge': { seasonId: 'season', reason: '用户核对' },
  'log.correctAppliedUsage': { logId: 'log', oldAppliedRef: 'ref', desiredApplied: [{ itemId: 'fert', baseUnit: '袋', consumedDecimal: '1' }], reason: '核对实际用量' },
  'stock.item.create': { id: 'fert', name: '尿素', baseUnit: '袋' },
  'stock.item.remove': { itemId: 'fert' },
  'recurring.create': { id: 'rule', name: '地租', dir: 'out', category: 'asset', frequency: 'month', startAt: '2026-11-01', calc: { mode: 'fixed', amount: 100 }, enabled: true },
  'recurring.recordOccurrence': { ruleId: 'rule', occurrenceKey: 'rule:M:2026-11', date: '2026-11-01', costPayload: cost },
  'recurring.releaseOccurrence': { ruleId: 'rule', occurrenceKey: 'rule:M:2026-11', deletedCostRef: { costId: cost.id }, reason: '原账已永久删除', explicitReRecord: true },
  'configuration.apply': { kind: 'preference', operation: 'update', values: { logStock: false } },
  'weather.correct': { plotId: 'plot', date: '2026-11-10', fields: { t: -5, p: null } },
  'recycle.restore': { collection: 'costs', id: cost.id },
  'recycle.purge': { collection: 'costs', id: cost.id },
  'recycle.empty': { targets: [{ collection: 'costs', id: cost.id }] },
  'memory.create': { id: 'memory', userText: '这块地不用某药', scope: { seasonId: 'season' }, sourceMessageId: 'request' }
};

test('person-day pricing validates people times days and never silently accepts a wrong quantity or mode', () => {
  const calc = { mode: 'perDay', unitPriceDecimal: '100', peopleDecimal: '3', daysDecimal: '2' };
  assert.equal(domain.calculatedCents(calc), 60000);
  assert.equal(domain.calculatedCents({ ...calc, quantityDecimal: '6' }), 60000);
  assert.throws(() => domain.calculatedCents({ ...calc, quantityDecimal: '3' }), /VALIDATION/);
  assert.throws(() => domain.calculatedCents({ ...calc, daysDecimal: undefined }), /VALIDATION/);
  assert.throws(() => domain.calculatedCents({ mode: 'invented', unitPriceDecimal: '100', quantityDecimal: '6' }), /VALIDATION/);
});

test('除专用资料服务外所有领域命令都有AI或既有草稿适配', () => {
  const legacy = ['plot.create', 'plot.update', 'plot.locate', 'plot.remove', 'season.start', 'season.update', 'stage.calibrate', 'season.remove', 'cost.remove', 'debt.settle', 'debt.unsettle', 'log.create', 'log.update', 'log.remove', 'task.create', 'task.update', 'task.complete', 'task.dismiss', 'memory.forget'];
  const covered = new Set([...Object.keys(domain.AI_COMMAND_SCHEMAS), ...legacy]);
  assert.deepEqual(domain.COMMANDS.filter(command => !covered.has(command)), ['profile.update']);
  assert.equal(domain.AI_COMMAND_SCHEMAS['profile.update'], undefined);
  for (const command of Object.keys(valid)) assert.ok(domain.AI_COMMAND_SCHEMAS[command], command);
});

test('新增规范草稿通过严格schema并映射到原命令', () => {
  const snapshot = { plots: [], seasons: [], costs: [], logs: [], tasks: [], memory: [], weather: {}, tags: {} };
  for (const [type, payload] of Object.entries(valid)) {
    assert.equal(domain.schemaMatches(payload, { type: 'object', additionalProperties: false, properties: domain.AI_COMMAND_SCHEMAS[type], required: domain.AI_COMMAND_REQUIRED[type] }), true, type);
    const operations = domain.actionOperations({ type, canonicalCommand: true, payload }, snapshot, '2026-11-10');
    assert.equal(operations.length, 1, type);
    assert.equal(operations[0].commandType, type);
  }
});

test('规范草稿拒绝未知字段和缺少原对象标识', () => {
  for (const type of Object.keys(valid)) {
    const payload = { ...valid[type], unexpected: true };
    assert.equal(domain.schemaMatches(payload, { type: 'object', additionalProperties: false, properties: domain.AI_COMMAND_SCHEMAS[type], required: domain.AI_COMMAND_REQUIRED[type] }), false, type);
  }
  for (const type of ['cost.update', 'grainSale.update']) {
    const payload = { ...valid[type] };
    delete payload.costId;
    assert.equal(domain.schemaMatches(payload, { type: 'object', additionalProperties: false, properties: domain.AI_COMMAND_SCHEMAS[type], required: domain.AI_COMMAND_REQUIRED[type] }), false, type);
  }
});

test('old saved log-edit cards with null optional fields preserve original operations and materials', () => {
  const log = { id: 'log', seasonId: 'season', date: '2026-11-01', ops: ['施肥'], materials: [{ type: '化肥', name: '尿素', quantityBasis: 'total', quantityDecimal: '2', baseUnit: '袋' }], stockChoice: 'recordOnly' };
  const snapshot = { logs: [log], seasons: [{ id: 'season' }], plots: [] };
  const operations = domain.actionOperations({ type: 'log.update', payload: { logId: 'log', patch: { text: '更正', ops: null, materials: null } } }, snapshot, '2026-11-10');
  assert.deepEqual(operations[0].payload.patch.ops, ['施肥']);
  assert.equal(operations[0].payload.patch.materials[0].quantityDecimal, '2');
});

test('editing log text after stock item removal preserves physical history without requiring the removed item', () => {
  const applied = [{ itemId: 'removed-fert', name: '尿素', baseUnit: '袋', consumedDecimal: '2' }];
  const log = { id: 'log', seasonId: 'season', date: '2026-11-01', phase: 'inSeason', ops: ['施肥'], materials: [{ name: '尿素', quantityBasis: 'total', quantityDecimal: '2', baseUnit: '袋' }], stockChoice: 'deduct', stockApplied: applied };
  const snapshot = { logs: [log], seasons: [{ id: 'season', plotId: 'plot', sowDate: '2026-01-01' }], plots: [{ id: 'plot', area: 10 }], tags: { stockInit: true, stock: [] } };
  const result = domain.execute(snapshot, { commandId: 'text-edit', commandType: 'log.update', payload: { logId: 'log', patch: { text: '更正说明' } } }, { today: '2026-11-10' });
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.snapshot.logs[0].stockApplied, applied);
  assert.equal(result.snapshot.logs[0].text, '更正说明');
  assert.throws(() => domain.execute(snapshot, { commandId: 'usage-edit', commandType: 'log.update', payload: { logId: 'log', patch: { materials: [{ name: '尿素', quantityBasis: 'total', quantityDecimal: '3', baseUnit: '袋' }] } } }, { today: '2026-11-10' }), /STOCK_UNIT_MISMATCH/);
});

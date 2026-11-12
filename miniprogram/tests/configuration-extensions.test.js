const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../utils/business-domain');
const defaults = require('../utils/business-defaults');

function fixture() {
  return {
    plots: [{ id: 'p1', name: '东地', area: 10 }],
    seasons: [{ id: 's1', plotId: 'p1', crop: 'wheat', variety: '济麦22', tillage: '旋耕', sowDate: '2026-01-01', status: 'growing' }],
    costs: [], logs: [], tasks: [], memory: [], weather: {},
    tags: { stock: [], stockMoves: [], accounts: [], recurring: [], templates: [] }
  };
}
function run(snapshot, commandType, payload, commandId = 'configuration-test') {
  return domain.execute(snapshot, { commandId, commandType, payload }, { today: '2026-11-05', now: 1000 });
}
function configure(snapshot, kind, operation, extra = {}) {
  return run(snapshot, 'configuration.apply', { kind, operation, ...extra }).snapshot;
}
function rejectsWithoutMutation(snapshot, kind, operation, extra, code) {
  const before = structuredClone(snapshot);
  assert.throws(() => configure(snapshot, kind, operation, extra), error => !code || error.code === code);
  assert.deepEqual(snapshot, before);
}

test('stock.item.remove只移出当前品项，完整保留账目农事和库存流水', () => {
  assert.ok(domain.COMMANDS.includes('stock.item.remove'));
  const state = fixture();
  state.tags.stock = [
    { id: 'fert', name: '肥料', unit: '袋', onHand: 8, openingQtyDecimal: '10' },
    { id: 'seed', name: '种子', unit: '斤', onHand: 20 }
  ];
  state.tags.stockMoves = [{ id: 'move-1', itemId: 'fert', quantityDeltaDecimal: '-2', occurredOn: '2026-11-01' }];
  state.costs = [{ id: 'cost-1', itemId: 'fert', totalCents: 10000 }];
  state.logs = [{ id: 'log-1', stockApplied: [{ itemId: 'fert', qty: 2 }] }];
  const history = structuredClone({ costs: state.costs, logs: state.logs, stockMoves: state.tags.stockMoves });
  const result = run(state, 'stock.item.remove', { itemId: 'fert' });
  assert.deepEqual(result.snapshot.tags.stock.map(item => item.id), ['seed']);
  assert.deepEqual(result.snapshot.costs, history.costs);
  assert.deepEqual(result.snapshot.logs, history.logs);
  assert.deepEqual(result.snapshot.tags.stockMoves, history.stockMoves);
  assert.deepEqual(result.changes.map(change => change.collection), ['tags']);
  assert.deepEqual(state.tags.stock.map(item => item.id), ['fert', 'seed']);
  assert.throws(() => run(state, 'stock.item.remove', { itemId: 'missing' }), error => error.code === 'RECORD_NOT_FOUND');
  assert.throws(() => run(state, 'stock.item.remove', { itemId: 'fert', name: '不允许' }), error => error.code === 'VALIDATION');
});

test('variety按crop维护默认及自定义清单，重名和缺crop不会静默追加', () => {
  let state = fixture();
  state = configure(state, 'variety', 'create', { values: { crop: 'wheat', name: '测试麦1号' } });
  assert.ok(state.tags.variety.wheat.includes('济麦22'));
  assert.equal(state.tags.variety.wheat.at(-1), '测试麦1号');
  rejectsWithoutMutation(state, 'variety', 'create', { values: { crop: 'wheat', name: '测试麦1号' } }, 'VALIDATION');
  rejectsWithoutMutation(state, 'variety', 'create', { values: { name: '缺作物' } }, 'VALIDATION');
  state = configure(state, 'variety', 'rename', { targetId: '测试麦1号', values: { crop: 'wheat', name: '测试麦2号' } });
  assert.ok(state.tags.variety.wheat.includes('测试麦2号'));
  assert.equal(state.seasons[0].variety, '济麦22');
  state = configure(state, 'variety', 'update', { targetId: '济麦22', values: { crop: 'wheat', name: '测试麦2号改名' } });
  assert.equal(state.seasons[0].variety, '测试麦2号改名');
  const order = state.tags.variety.wheat.slice().reverse();
  state = configure(state, 'variety', 'reorder', { values: { crop: 'wheat' }, order });
  assert.deepEqual(state.tags.variety.wheat, order);
  rejectsWithoutMutation(state, 'variety', 'reorder', { values: { crop: 'wheat' }, order: order.slice(1) }, 'VALIDATION');
  state = configure(state, 'variety', 'remove', { targetId: '测试麦2号', values: { crop: 'wheat' } });
  assert.equal(state.tags.variety.wheat.includes('测试麦2号'), false);
  rejectsWithoutMutation(state, 'variety', 'remove', { targetId: '不存在', values: { crop: 'wheat' } }, 'RECORD_NOT_FOUND');
});

test('tillage始终是字符串清单并支持增改删和完整排序', () => {
  let state = fixture();
  state = configure(state, 'tillage', 'create', { values: { name: '耙地' } });
  assert.deepEqual(state.tags.tillage, ['旋耕', '深翻', '深松', '免耕', '秸秆还田', '耙地']);
  rejectsWithoutMutation(state, 'tillage', 'create', { values: { name: '耙地' } }, 'VALIDATION');
  state = configure(state, 'tillage', 'rename', { targetId: '旋耕', values: { name: '浅旋' } });
  assert.equal(state.seasons[0].tillage, '浅旋');
  const order = state.tags.tillage.slice().reverse();
  state = configure(state, 'tillage', 'reorder', { order });
  assert.deepEqual(state.tags.tillage, order);
  assert.ok(state.tags.tillage.every(item => typeof item === 'string'));
  state = configure(state, 'tillage', 'remove', { targetId: '耙地' });
  assert.equal(state.tags.tillage.includes('耙地'), false);
  rejectsWithoutMutation(state, 'tillage', 'remove', { targetId: '耙地' }, 'RECORD_NOT_FOUND');
});

test('preference支持logStock和stockInit布尔标记并拒绝空值及非布尔值', () => {
  let state = fixture();
  state.tags.keyboard = { vibration: false };
  state = configure(state, 'preference', 'update', { values: { logStock: false, stockInit: true } });
  assert.equal(state.tags.logStock, false);
  assert.equal(state.tags.stockInit, true);
  assert.deepEqual(state.tags.keyboard, { vibration: false });
  state = configure(state, 'preference', 'update', { values: { stockInit: false } });
  assert.equal(state.tags.logStock, false);
  assert.equal(state.tags.stockInit, false);
  rejectsWithoutMutation(state, 'preference', 'update', { values: { logStock: 'false' } }, 'VALIDATION');
  rejectsWithoutMutation(state, 'preference', 'update', { values: {} }, 'VALIDATION');
  rejectsWithoutMutation(state, 'preference', 'update', { values: { unknown: true } }, 'VALIDATION');
});

test('template创建更新改名删除和排序均有稳定目标且不产生重复项', () => {
  let state = fixture();
  state = configure(state, 'template', 'create', { targetId: 'tpl-1', values: { name: '飞防模板', cat: 'mach', sub: '飞防', mode: 'perMu', unitPrice: 15, split: 'area' } });
  state = configure(state, 'template', 'create', { values: { id: 'tpl-2', name: '雇工模板', cat: 'labor', mode: 'perDay', unitPrice: 200, people: 3 } });
  assert.deepEqual(state.tags.templates.map(item => item.id), ['tpl-1', 'tpl-2']);
  assert.equal(state.tags.templates[0].splitMode, 'area');
  rejectsWithoutMutation(state, 'template', 'create', { targetId: 'tpl-3', values: { name: '飞防模板', mode: 'fixed', amount: 100 } }, 'VALIDATION');
  rejectsWithoutMutation(state, 'template', 'create', { values: { name: '缺ID', mode: 'fixed', amount: 100 } }, 'MISSING_REQUIRED');
  state = configure(state, 'template', 'update', { targetId: 'tpl-1', values: { unitPrice: 18, note: '新价格' } });
  assert.equal(state.tags.templates[0].unitPrice, 18);
  assert.equal(state.tags.templates[0].note, '新价格');
  state = configure(state, 'template', 'rename', { targetId: '飞防模板', values: { name: '无人机飞防' } });
  assert.equal(state.tags.templates[0].name, '无人机飞防');
  assert.equal(state.tags.templates[0].id, 'tpl-1');
  state = configure(state, 'template', 'reorder', { order: ['tpl-2', 'tpl-1'] });
  assert.deepEqual(state.tags.templates.map(item => item.id), ['tpl-2', 'tpl-1']);
  rejectsWithoutMutation(state, 'template', 'reorder', { order: ['tpl-1'] }, 'VALIDATION');
  rejectsWithoutMutation(state, 'template', 'update', { targetId: 'missing', values: { amount: 100 } }, 'RECORD_NOT_FOUND');
  rejectsWithoutMutation(state, 'template', 'update', { targetId: 'tpl-1', values: {} }, 'MISSING_REQUIRED');
  state = configure(state, 'template', 'remove', { targetId: 'tpl-1' });
  assert.deepEqual(state.tags.templates.map(item => item.id), ['tpl-2']);
  rejectsWithoutMutation(state, 'template', 'remove', { targetId: 'tpl-1' }, 'RECORD_NOT_FOUND');
});

test('收入农事和支出细分的改名删除排序严格校验且保留历史语义', () => {
  let state = fixture();
  state.costs = [{ id: 'in-1', dir: 'in', sub: '卖粮', subtypeName: '卖粮' }, { id: 'out-1', dir: 'out', cat: 'agri', sub: '化肥', subtypeName: '化肥' }];
  state.logs = [{ id: 'log-1', ops: ['施肥'] }];
  rejectsWithoutMutation(state, 'incomeType', 'create', { values: { name: '卖粮' } }, 'VALIDATION');
  state = configure(state, 'incomeType', 'rename', { targetId: '卖粮', values: { name: '售粮' } });
  assert.equal(state.costs[0].sub, '售粮');
  assert.ok(state.tags.income.includes('售粮'));
  const incomeOrder = state.tags.income.slice().reverse();
  state = configure(state, 'incomeType', 'reorder', { order: incomeOrder });
  assert.deepEqual(state.tags.income, incomeOrder);
  rejectsWithoutMutation(state, 'incomeType', 'rename', { targetId: '售粮', values: { name: '补贴' } }, 'VALIDATION');
  rejectsWithoutMutation(state, 'incomeType', 'reorder', { order: ['售粮'] }, 'VALIDATION');
  rejectsWithoutMutation(state, 'incomeType', 'remove', { targetId: '不存在' }, 'RECORD_NOT_FOUND');
  state = configure(state, 'logType', 'rename', { targetId: '施肥', values: { name: '追肥' } });
  assert.deepEqual(state.logs[0].ops, ['追肥']);
  const logOrder = state.tags.log.map(item => item.name).reverse();
  state = configure(state, 'logType', 'reorder', { order: logOrder });
  assert.deepEqual(state.tags.log.map(item => item.name), logOrder);
  rejectsWithoutMutation(state, 'logType', 'create', { values: { name: '追肥' } }, 'VALIDATION');
  rejectsWithoutMutation(state, 'logType', 'create', { values: { name: '新农事', fields: ['不支持'] } }, 'VALIDATION');
  state = configure(state, 'subtype', 'rename', { targetId: '化肥', values: { category: 'agri', name: '肥料' } });
  assert.equal(state.costs[1].sub, '肥料');
  assert.equal(state.tags.log.find(item => item.name === '追肥').costSub, '肥料');
  const subtypeOrder = state.tags.cost.agri.slice().reverse();
  state = configure(state, 'subtype', 'reorder', { values: { category: 'agri' }, order: subtypeOrder });
  assert.deepEqual(state.tags.cost.agri, subtypeOrder);
  state = configure(state, 'subtype', 'remove', { targetId: '肥料', values: { category: 'agri' } });
  assert.equal(state.costs[1].sub, '肥料');
  assert.equal(state.tags.log.find(item => item.name === '追肥').costSub, '');
  rejectsWithoutMutation(state, 'subtype', 'create', { values: { category: 'agri', name: '农药' } }, 'VALIDATION');
});

test('配置reset只恢复cost income log默认项，其他tags和历史记录逐字保留', () => {
  let state = fixture();
  state.tags = {
    ...state.tags,
    cost: { agri: ['自定义支出'] }, income: ['自定义收入'], log: [{ name: '自定义农事', fields: [] }],
    stock: [{ id: 'fert', name: '肥料', unit: '袋', onHand: 10 }], stockInit: true, logStock: false,
    templates: [{ id: 'tpl', name: '保留模板' }], variety: { wheat: ['保留品种'] }, tillage: ['保留整地'],
    keyboard: { vibration: false }, accounts: [{ key: 'custom', name: '保留账户' }], future: { kept: true }
  };
  state.costs = [{ id: 'cost-1', sub: '自定义支出' }];
  state.logs = [{ id: 'log-1', ops: ['自定义农事'] }];
  const preserved = structuredClone(state);
  state = configure(state, 'costType', 'reset');
  assert.deepEqual(state.tags.cost, defaults.cost);
  assert.deepEqual(state.tags.income, defaults.income);
  assert.deepEqual(state.tags.log, defaults.log);
  Object.keys(preserved.tags).filter(field => !['cost', 'income', 'log'].includes(field)).forEach(field => assert.deepEqual(state.tags[field], preserved.tags[field], field));
  assert.deepEqual(state.costs, preserved.costs);
  assert.deepEqual(state.logs, preserved.logs);
  rejectsWithoutMutation(state, 'template', 'reset', {}, 'VALIDATION');
});

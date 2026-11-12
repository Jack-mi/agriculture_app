const test = require('node:test');
const assert = require('node:assert/strict');
const { executeInventory, cleanTags } = require('../../scripts/capability-cleanup-execute');

test('cleanup is dry-run by default and refuses blocked original handles', async () => {
  const inventory = { owner: 'owner', business: [], config: [], reqIds: [], actionIds: [], threadKeys: [], commandIds: [], localStorageKeys: [], tags: { additions: [], originalObjects: [] }, blocked: [{}] };
  const result = await executeInventory({ inventory, apply: true });
  assert.equal(result.mode, 'dry-run');
  assert.equal(result.blocked, 1);
});

test('tag cleanup removes only test additions and restores original objects field by field', () => {
  const current = { stock: [{ id: 'original', onHand: 99 }, { id: 'test' }], log: [{ name: 'original' }, { name: 'test' }], cost: { agri: ['肥料'] }, income: ['卖粮'] };
  const baseline = { stock: [{ id: 'original', onHand: 8 }], log: [{ name: 'original' }], cost: { agri: ['化肥'] }, income: ['卖粮'] };
  const inventory = { tags: { additions: [{ field: 'stock', id: 'test' }, { field: 'log', id: 'test' }], originalObjects: [{ field: 'stock', id: 'original', fingerprint: 'old' }] } };
  const next = cleanTags(current, inventory, baseline);
  assert.deepEqual(next.stock, baseline.stock);
  assert.deepEqual(next.log, baseline.log);
  assert.deepEqual(next.cost, baseline.cost);
  assert.deepEqual(current.stock[0], { id: 'original', onHand: 99 });
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticate, clientFixture } = require('./account-test-db');
clientFixture();
const storage = {};
global.wx = { getStorageSync: key => storage[key], setStorageSync: (key, value) => { storage[key] = value; }, removeStorageSync: key => { delete storage[key]; } };
const store = require('../utils/store');

test('verified cloud receipt acknowledges tags after later version movement and translates dependencies', () => {
  authenticate('one');
  store.replaceAll({ _owner: 'one', tags: { stock: [{ id: 'stock', name: '化肥', unit: '袋', onHand: 1 }] } });
  const command = { commandId: 'remove-stock', commandType: 'stock.item.remove', payload: { itemId: 'stock' } };
  store.executeBusiness(command);
  const entry = store.business.entry(command.commandId);
  entry.status = 'failed';
  entry.error = 'RESULT_UNKNOWN';
  store.business.acknowledge(command.commandId, {
    commandId: command.commandId,
    commandType: command.commandType,
    actionStatus: 'cloudApplied',
    source: 'verified_cloud',
    targetVersions: [{ collection: 'tags', id: 'tags', version: '4698ee94021871a6' }]
  });
  const recovered = store.business.entry(command.commandId);
  assert.equal(recovered.status, 'cloudApplied');
  assert.equal(recovered.error, '');
  assert.equal(recovered.receipt.syncStatus, 'synced');
});

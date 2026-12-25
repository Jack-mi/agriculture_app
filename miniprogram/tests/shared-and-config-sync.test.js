const test = require('node:test');
const assert = require('node:assert/strict');
const { compareShared, checkCloudConfigs } = require('../../scripts/check-shared-sync');

test('all shared frontend/cloud-function module copies are byte-identical', () => {
  const result = compareShared();
  assert.deepEqual(result.problems, []);
  assert.ok(result.groupCount >= 8);
});

test('all cloud function config.json timeouts match docs/cloud/timeouts.json', () => {
  assert.deepEqual(checkCloudConfigs(), []);
});

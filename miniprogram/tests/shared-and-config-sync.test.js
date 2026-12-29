const test = require('node:test');
const assert = require('node:assert/strict');
const { compareShared, checkCloudConfigs, checkCloudSdkVersions } = require('../../scripts/check-shared-sync');

test('all shared frontend/cloud-function module copies are byte-identical', () => {
  const result = compareShared();
  assert.deepEqual(result.problems, []);
  assert.ok(result.groupCount >= 8);
});

test('all cloud function config.json timeouts match docs/cloud/timeouts.json', () => {
  assert.deepEqual(checkCloudConfigs(), []);
});

test('all cloud functions use wx-server-sdk >= 4.0.3 and have no sax@2 / 2.x SDK in lockfiles', () => {
  assert.deepEqual(checkCloudSdkVersions(), []);
});

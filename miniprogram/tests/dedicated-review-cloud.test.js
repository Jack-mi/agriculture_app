'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticate, clientFixture } = require('./account-test-db');
clientFixture();
const storage = {};
global.wx = { getStorageSync: key => storage[key], setStorageSync: (key, value) => { storage[key] = JSON.parse(JSON.stringify(value)); }, removeStorageSync: key => { delete storage[key]; }, showToast() {}, navigateBack() {} };
const auth = require('../utils/auth');
const store = require('../utils/store');
const entry = require('../utils/advisor-entry');
const domain = require('../utils/business-domain');

function fixture() {
  authenticate('one');
  store.replaceAll({ _owner: 'one', costs: [], plots: [], seasons: [], logs: [], tasks: [], memory: [], tags: {}, weather: {} });
  const actionId = 'review-missing-tombstone', reqId = 'review-request';
  const card = { id: actionId, actionId, reqId, type: 'recycle.empty', payload: { targets: [{ collection: 'costs', id: 'missing-old-cost' }] } };
  const command = { contractVersion: 2, commandId: 'review:' + actionId, actionId, requestId: reqId, commandType: card.type, payload: card.payload, impactReviewId: 'impact-id', impactHash: 'a'.repeat(64), expectedVersions: [{ collection: 'costs', id: 'missing-old-cost', version: '399dab4aafabc04c' }] };
  return { card, command, binding: { impactReviewId: 'impact-id', impactHash: 'a'.repeat(64), command, changes: [{ collection: 'costs', id: 'missing-old-cost', previous: { id: 'missing-old-cost' }, next: null }] } };
}

test('server-issued review does not require a local tombstone during presentation', () => {
  const f = fixture(), original = domain.execute;
  domain.execute = () => { throw new Error('local_preview_must_not_run'); };
  let token;
  try {
    token = entry.putReview(f.card, f.binding);
    const review = entry.readReview(token, 'recycle.empty');
    assert.equal(review.impactHash, f.binding.impactHash);
    assert.equal(review.command.payload.targets[0].id, 'missing-old-cost');
  } finally { domain.execute = original; }
});

test('dedicated review executes the original cloud command and records cloudApplied', async () => {
  const f = fixture(), chat = require('../utils/chat'), chatlog = require('../utils/chatlog'), sync = require('../utils/sync');
  const original = { claimAction: chatlog.claimAction, call: chatlog.call, prepareLocal: chatlog.prepareLocal, pull: sync.pull };
  const calls = [];
  chatlog.claimAction = async () => ({ claimToken: 'claim', action: { draftVersion: 1 } });
  chatlog.call = async (action, payload) => {
    calls.push({ action, payload });
    if (action === 'getBusinessCommand') return { ok: false, reason: 'not_found' };
    if (action === 'prepareBusinessAction') return { ok: true, status: 'cloudClaimed', generation: 1 };
    if (action === 'beginBusinessAction') return { ok: true, status: 'localSaving', generation: 1 };
    if (action === 'applyBusinessCommand') return { ok: true, receipt: { actionStatus: 'cloudApplied', commandId: f.command.commandId }, changes: f.binding.changes };
    throw new Error('unexpected_' + action);
  };
  let saved;
  chatlog.prepareLocal = (card, receipt) => { saved = receipt; };
  sync.pull = async () => {};
  try {
    const result = await chat.executeReviewed(f.card, f.command);
    assert.equal(result.ok, true);
    assert.equal(result.status, 'cloudApplied');
    assert.equal(calls[1].action, 'prepareBusinessAction');
    assert.equal(calls[2].action, 'beginBusinessAction');
    assert.equal(calls[3].payload.command, f.command);
    assert.equal(saved.commandId, f.command.commandId);
    assert.equal(saved.dedicatedReview, true);
  } finally {
    chatlog.claimAction = original.claimAction; chatlog.call = original.call; chatlog.prepareLocal = original.prepareLocal; sync.pull = original.pull;
  }
});

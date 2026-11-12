'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { capabilities } = require('../../scripts/capability-matrix');
const { verifyEvidence } = require('../../scripts/capability-matrix');
const { coverWithCapabilityEvidence } = require('../../scripts/regression');
const { finalize } = require('../../scripts/finalize-capability-acceptance');

function fixture() {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agriculture-final-evidence-'));
  const page = path.join(store, 'capability-page-e2e');
  fs.mkdirSync(page, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(page, name), JSON.stringify(value));
  write('capabilities.json', { capabilities: capabilities.map(item => ({ id: item.id, observed: { ai: item.aiRequired, page: true, cloud: true, cancel: true, cleanup: false }, evidence: { cloud: [{ originalIds: { commandId: 'command_' + item.id } }] } })) });
  write('ai-parallel-collection.json', { owner: 'owner', environment: 'env', cases: {} });
  write('cleanup-execution-final.json', { owner: 'owner', status: 'passed', blocked: 0, remaining: [] });
  const mas = path.join(store, 'mas-harness-mvp');
  fs.mkdirSync(mas, { recursive: true });
  fs.writeFileSync(path.join(mas, 'final-legacy-ai-cleanup.json'), JSON.stringify({ status: 'passed', cleanupVerified: true, remaining: [], cases: [] }));
  const inventory = { commandIds: capabilities.map(item => 'command_' + item.id), actionIds: [], sources: [] };
  return { store, write, inventory };
}

test('consolidation passes only when every required dimension is observed and cleaned', () => {
  const { store, inventory } = fixture();
  try {
    const receipt = finalize({ store, overrides: {}, inventory, now: () => new Date('2026-11-12T00:00:00Z') });
    assert.equal(Object.keys(receipt.evidence).length, 59);
    assert.equal(receipt.cleaned, true);
    assert.equal(receipt.evidence['profile.update'].aiSubmitted, false);
    assert.ok(receipt.sourceManifest.every(row => row.sha256.length === 64));
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('consolidation refuses a missing native page or incomplete cleanup', () => {
  for (const kind of ['page', 'cleanup']) {
    const { store, write, inventory } = fixture();
    try {
      if (kind === 'page') {
        const filename = path.join(store, 'capability-page-e2e/capabilities.json');
        const value = JSON.parse(fs.readFileSync(filename));
        value.capabilities.find(row => row.id === 'cost.create').observed.page = false;
        write('capabilities.json', value);
      } else write('cleanup-execution-final.json', { owner: 'owner', status: 'passed', blocked: 1, remaining: ['costs:original'] });
      assert.throws(() => finalize({ store, inventory }), kind === 'page' ? /CAPABILITY_GAPS:cost.create:page/ : /GLOBAL_CLEANUP_BLOCKED/);
    } finally { fs.rmSync(store, { recursive: true, force: true }); }
  }
});

test('upload verification rejects a changed original evidence file', () => {
  const { store, inventory } = fixture();
  try {
    const receipt = finalize({ store, overrides: {}, inventory });
    assert.equal(verifyEvidence(receipt, { env: 'env', owner: 'owner' }).ok, true);
    receipt.sourceManifest[0].sha256 = '0'.repeat(64);
    assert.equal(verifyEvidence(receipt, { env: 'env', owner: 'owner' }).ok, false);
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('verified consolidated evidence closes only blocked non-device scenarios', () => {
  const scenarios = [{ required: true, status: 'blocked', executor: 'cloud-write' }, { required: true, status: 'not_triggered', executor: 'device' }];
  const covered = coverWithCapabilityEvidence(scenarios, { ok: true, verified: 59 }, '/tmp/final.json');
  assert.equal(covered[0].status, 'reused');
  assert.equal(covered[0].evidenceVerified, true);
  assert.equal(covered[1].status, 'not_triggered');
  assert.equal(coverWithCapabilityEvidence(scenarios, { ok: false }, '/tmp/final.json'), scenarios);
});

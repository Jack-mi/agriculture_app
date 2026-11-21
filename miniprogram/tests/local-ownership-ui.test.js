const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  let definition;
  const state = { owner: 'accountA', modal: null, claimed: [], kept: [], messages: [], shown: 0 };
  const source = { key: 'legacy', version: 'legacy:123', plots: 1, costs: 7, logs: 2 };
  const store = {
    localSources() { return [source]; },
    readLocalSource() { return { plots: [{ id: 'p1', name: 'old plot' }], costs: [{ id: 'c1', amount: 123, note: 'old cost' }] }; },
    claimLocal(key, owner, version) { if (owner !== state.owner) throw new Error('account_changed'); state.claimed.push({ key, owner, version }); },
    keepLocal(owner) { if (owner !== state.owner) throw new Error('account_changed'); state.kept.push(owner); }
  };
  const filename = path.join(__dirname, '../pages/mine/mine.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page(value) { definition = value; },
    require(name) { if (name.includes('store')) return store; if (name.includes('auth')) return { requireSession: () => ({ openid: state.owner }) }; if (name.includes('util')) return { money: amount => String(amount), toast(message) { state.messages.push(message); } }; return {}; },
    wx: { getStorageSync() { return state.owner; }, showModal(options) { assert.ok(!options.confirmText || Array.from(options.confirmText).length <= 4); assert.ok(!options.cancelText || Array.from(options.cancelText).length <= 4); state.modal = options; } }
  }, { filename });
  const page = Object.assign({}, definition, { data: { ...definition.data }, setData(value) { Object.assign(this.data, value); }, onShow() { state.shown++; }, mergeSource(key, owner) { store.claimLocal(key, owner, source.version); this.onShow(); } });
  return { page, state };
}

test('ownership modal only binds data after explicit current-account confirmation', () => {
  const { page, state } = setup();
  page.reviewLocalData();
  assert.equal(state.claimed.length, 0);
  assert.equal(state.modal, null);
  assert.equal(page.data.localPreview.rows[0].title, 'old plot');
  page.reviewSelectedSource();
  assert.match(state.modal.content, /不上传/);
  state.modal.success({ confirm: true });
  assert.equal(state.claimed.length, 0);
  state.modal.success({ confirm: true });
  assert.equal(state.claimed.length, 1);
  assert.equal(state.claimed[0].version, 'legacy:123');
  assert.equal(state.shown, 1);
});

test('keeping separate preserves source without binding or uploading it', () => {
  const { page, state } = setup();
  page.reviewLocalData();
  page.reviewSelectedSource();
  state.modal.success({ cancel: true });
  assert.deepEqual(state.kept, ['accountA']);
  assert.equal(state.claimed.length, 0);
});

test('dismissing confirmation performs no data operation', () => {
  const { page, state } = setup();
  page.reviewLocalData();
  page.reviewSelectedSource();
  state.modal.success({});
  assert.equal(state.claimed.length, 0);
  assert.equal(state.kept.length, 0);
});

test('account switch while confirmation is open cannot claim or hide another account data', () => {
  const { page, state } = setup();
  page.reviewLocalData();
  page.reviewSelectedSource();
  state.owner = 'accountB';
  state.modal.success({ confirm: true });
  state.modal.success({ confirm: true });
  assert.equal(state.claimed.length, 0);
  assert.equal(state.kept.length, 0);
  assert.match(state.messages[0], /原数据未动/);
});

test('startup and restart keep old ledger isolated without a modal or automatic claiming', () => {
  let definition;
  const modals = [];
  const tabs = [];
  let pending = true;
  let claims = 0;
  const filename = path.join(__dirname, '../app.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    App(value) { definition = value; },
    require(name) { if (name.includes('startup-trace')) return { start() {}, mark() {} }; return name.includes('store') ? { ownershipPending() { return pending; }, claimLocal() { claims++; }, keepLocal() { claims++; } } : { installPages() {} }; },
    wx: { showModal(options) { modals.push(options); }, switchTab(options) { tabs.push(options.url); } }
  }, { filename });
  const app = Object.assign({}, definition);
  assert.equal(app._maybeLocalReview(), true);
  assert.equal(app._maybeLocalReview(), true);
  assert.equal(Object.assign({}, definition)._maybeLocalReview(), true);
  assert.equal(modals.length, 0);
  assert.equal(tabs.length, 0);
  assert.equal(claims, 0);
  pending = false;
  assert.equal(app._maybeLocalReview(), false);
});

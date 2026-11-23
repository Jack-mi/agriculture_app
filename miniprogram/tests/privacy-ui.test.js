const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture(authenticated = true) {
  let definition;
  const modals = [], toasts = [];
  let deletions = 0;
  let resolveDeletion;
  const session = { openid: 'one', generation: 1 };
  const auth = {
    isAuthenticated: () => authenticated,
    requireSession() { if (!authenticated) throw Object.assign(new Error('noauth'), { code: 'noauth' }); return { ...session }; },
    check(snapshot) { if (!authenticated || snapshot.openid !== session.openid || snapshot.generation !== session.generation) throw Object.assign(new Error('account_changed'), { code: 'account_changed' }); }
  };
  const activity = { deleteAll: () => { deletions += 1; return new Promise(resolve => { resolveDeletion = resolve; }); } };
  const filename = path.join(__dirname, '../pages/privacy/privacy.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: value => { definition = value; },
    require: name => name.endsWith('/auth.js') ? auth : activity,
    wx: { showModal: value => modals.push(value), showToast: value => toasts.push(value.title) }
  }, { filename });
  const page = Object.assign({}, definition, { data: { ...definition.data }, setData(value) { Object.assign(this.data, value); } });
  return { page, modals, toasts, auth, session, resolve: () => resolveDeletion(), deletions: () => deletions };
}

test('privacy page is registered and readable without pulling guests into login', () => {
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'));
  assert.ok(app.pages.includes('pages/privacy/privacy'));
  const auth = require('../utils/auth');
  assert.equal(auth.canBrowse('pages/privacy/privacy', 'onShow'), true);
  assert.equal(auth.canBrowse('pages/privacy/privacy', 'clearRecords'), false);
  const guest = fixture(false);
  guest.page.onShow();
  assert.equal(guest.page.data.canUse, false);
  assert.throws(() => guest.page.clearRecords(), /noauth/);
  assert.equal(guest.modals.length, 0);
  assert.equal(guest.deletions(), 0);
});

test('clearing usage records requires login and an explicit confirmation', async () => {
  const f = fixture();
  f.page.onShow();
  f.page.clearRecords();
  assert.equal(f.modals.length, 1);
  assert.match(f.modals[0].content, /不影响你的地块、账目、农事和参谋问答/);
  f.modals[0].success({ cancel: true });
  assert.equal(f.deletions(), 0);
  f.modals[0].success({ confirm: true });
  assert.equal(f.deletions(), 1);
  f.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.toasts, ['使用记录已清除']);
});

test('a late clear completion cannot report success into another account session', async () => {
  const f = fixture();
  f.page.clearRecords();
  f.modals[0].success({ confirm: true });
  f.session.generation += 1;
  f.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.toasts, []);
});

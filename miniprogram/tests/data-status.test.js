const test = require('node:test');
const assert = require('node:assert/strict');
const { describe } = require('../utils/data-status.js');

test('死信、未传附件、对话失败、拉取失败不能显示已同步', () => {
  const base = { enabled: true, online: true, syncedAt: 100 };
  assert.equal(describe(base).ok, true);
  for (const state of [{dead:1},{attachments:1},{pending:1},{chatPending:1},{chatError:true},{activityPending:1},{activityError:true},{pullError:true},{conflicts:1},{storageError:true},{subscriptionPending:1}]) assert.equal(describe({...base,...state}).ok, false);
});

test('unassigned local sources are separate from current-account sync completion', () => {
  const result = describe({ enabled: true, loggedIn: true, online: true, syncedAt: 100, ownershipPending: true });
  assert.equal(result.ok, true);
  assert.match(result.state, /旧副本待核对/);
  assert.equal(describe({ enabled: true, loggedIn: true, ownershipPending: true }).ok, false);
});

test('本机保存失败不能建议直接清缓存', () => {
  assert.match(describe({storageError:true}).state, /不要清缓存/);
});

test('退出登录后即使有旧同步时间也不能显示云端已同步', () => {
  const state = describe({ enabled: true, loggedIn: false, online: true, syncedAt: 100 });
  assert.equal(state.ok, false);
  assert.match(state.state, /尚未登录/);
});

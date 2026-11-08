function describe(state) {
  const details = state || {};
  if (details.storageError) return { ok: false, state: '本机保存失败，请先联网同步；不要清缓存' };
  if (!details.enabled) return { ok: false, state: '只存本机，尚未连接云端' };
  if (details.loggedIn === false) return { ok: false, state: '尚未登录，数据保留在本机；登录后再同步' };
  if (details.conflicts) return { ok: false, state: details.conflicts + ' 项修改冲突，原始版本已保留' };
  if (details.dead) return { ok: false, state: details.dead + ' 条上传失败，点这里重试' };
  if (details.pullError) return { ok: false, state: '云端数据未拉全，点这里重试' };
  const pending = (+details.pending || 0) + (+details.attachments || 0);
  if (details.online === false) return { ok: false, state: '当前离线' + (pending ? '，' + pending + ' 项已存本机待上传' : '，联网后自动同步') };
  if (pending) return { ok: false, state: pending + ' 项已存本机，等待上传' };
  if (details.chatPending || details.chatError) return { ok: false, state: '账本已同步，对话历史仍待上传' };
  if (details.activityPending || details.activityError) return { ok: false, state: '账本与对话已同步，使用记录仍待上传' };
  if (details.subscriptionPending) return { ok: false, state: '账本已同步，订阅授权仍待登记' };
  if (!details.syncedAt) return { ok: false, state: '已存本机，点一下同步到云端' };
  if (details.ownershipPending) return { ok: true, state: '当前账号数据已同步；本机旧副本待核对，不影响同步' };
  return { ok: true, state: '已同步到云端' };
}

module.exports = { describe };

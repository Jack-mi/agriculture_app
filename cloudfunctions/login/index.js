// 登录：openid 静默建档
// wx.login 后客户端调用本函数，getWXContext 拿到的 OPENID 即账号唯一标识，
// users 集合 upsert（更新 lastLoginAt）。全程无感、零注册。
// 可选传入 { nickName, avatarUrl } 更新资料（头像客户端先传云存储，这里只存 fileID）。
// 可选传入 { subInc: { weather|task|alert: 1..5 } }：订阅消息额度累加（一次性订阅，
// 用户点一次允许 = 1 次推送额度；weatherDaily 发送成功时扣减）。
// users._openid 有唯一索引：并发首登时 add 撞索引即重查更新，不会重复建档。
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const SUB_KINDS = ['weather', 'task', 'alert'];
const DELETION_GRACE_MS = 15 * 86400000;
function subIncOf(event) {
  const out = {};
  const raw = event && event.subInc;
  if (!raw || typeof raw !== 'object') return out;
  SUB_KINDS.forEach(k => {
    const n = Math.floor(+raw[k]);
    if (n > 0) out[k] = Math.min(n, 5); // 单次最多补 5 条，防客户端异常刷额度
  });
  return out;
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { ok: false, reason: 'noauth' };
  const now = Date.now();
  const col = db.collection('users');
  const action = event && event.action;
  if (['requestDeletion', 'cancelDeletion', 'reactivate'].includes(action)) {
    const current = await col.where({ _openid: OPENID }).limit(1).get();
    const user = current.data[0];
    if (!user) return { ok: false, reason: 'not_found' };
    if (action === 'requestDeletion') {
      const scheduled = now + DELETION_GRACE_MS;
      await col.doc(user._id).update({ data: { status: 'closing', deletionRequestedAt: now, deletionScheduledAt: scheduled, deletedAt: 0 } });
      return { ok: true, openid: OPENID, status: 'closing', deletionRequestedAt: now, deletionScheduledAt: scheduled };
    }
    if (action === 'cancelDeletion') {
      if (user.status !== 'closing') return { ok: false, reason: 'not_closing' };
      await col.doc(user._id).update({ data: { status: 'active', deletionRequestedAt: 0, deletionScheduledAt: 0, deletedAt: 0 } });
      return { ok: true, openid: OPENID, status: 'active', deletionScheduledAt: 0 };
    }
    if (user.status !== 'deleted') return { ok: false, reason: 'not_deleted' };
    await col.doc(user._id).update({ data: { status: 'active', nickName: '', avatarUrl: '', subs: { weather: 0, task: 0, alert: 0 }, createdAt: now, lastLoginAt: now, deletionRequestedAt: 0, deletionScheduledAt: 0, deletedAt: 0 } });
    return { ok: true, openid: OPENID, status: 'active', deletionScheduledAt: 0 };
  }
  const profile = {};
  if (event && typeof event.nickName === 'string' && event.nickName.trim()) profile.nickName = event.nickName.trim().slice(0, 32);
  if (event && typeof event.avatarUrl === 'string' && event.avatarUrl) profile.avatarUrl = event.avatarUrl;
  const inc = subIncOf(event);
  const incPatch = {};
  Object.keys(inc).forEach(k => { incPatch['subs.' + k] = _.inc(inc[k]); });

  const q = await col.where({ _openid: OPENID }).get();
  if (q.data.length) {
    // Preserve unexpected duplicates for a backed-up administrative merge.
    if (q.data.length > 1) return { ok: false, reason: 'storage' };
    const existing = q.data[0];
    if (existing.status === 'deleted') return { openid: OPENID, isNew: false, deleted: true, status: 'deleted', user: existing };
    const upd = Object.assign({ lastLoginAt: now }, profile, incPatch);
    await col.doc(q.data[0]._id).update({ data: upd });
    // 有额度变动时重读一次，把最新 subs 带回客户端（本地据此决定何时再请用户订阅）
    const fresh = Object.keys(inc).length
      ? await col.doc(q.data[0]._id).get().then(r => r.data).catch(() => q.data[0])
      : q.data[0];
    return { openid: OPENID, isNew: false, status: existing.status || 'active', deletionScheduledAt: existing.deletionScheduledAt || 0, user: Object.assign({}, fresh, profile) };
  }
  const subs = { weather: 0, task: 0, alert: 0 };
  Object.keys(inc).forEach(k => { subs[k] = inc[k]; });
  const user = Object.assign({ _openid: OPENID, nickName: '', avatarUrl: '', createdAt: now, lastLoginAt: now, subs, status: 'active', deletionRequestedAt: 0, deletionScheduledAt: 0, deletedAt: 0 }, profile);
  try {
    const r = await col.add({ data: user });
    return { openid: OPENID, isNew: true, status: 'active', deletionScheduledAt: 0, user: Object.assign({ _id: r._id }, user) };
  } catch (e) {
    // 并发首登：另一请求已先建档（撞 _openid 唯一索引），重查后走更新路径
    const q2 = await col.where({ _openid: OPENID }).limit(1).get();
    if (!q2.data.length) throw e;
    if (q2.data[0].status === 'deleted') return { openid: OPENID, isNew: false, deleted: true, status: 'deleted', user: q2.data[0] };
    await col.doc(q2.data[0]._id).update({ data: Object.assign({ lastLoginAt: now }, profile, incPatch) });
    const fresh = await col.doc(q2.data[0]._id).get();
    return { openid: OPENID, isNew: false, status: fresh.data.status || 'active', deletionScheduledAt: fresh.data.deletionScheduledAt || 0, user: fresh.data };
  }
};

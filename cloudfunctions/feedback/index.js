const cloud = require('wx-server-sdk');
const auth = require('./auth');
const { createService } = require('./service');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const service = createService(db);

exports.main = async (event) => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  if (!openid) return { ok: false, reason: 'noauth' };
  try {
    await auth.verify(db, openid, event || {});
    return await service.submit(openid, event || {});
  } catch (error) {
    // 反馈正文不进日志，只留结果码。
    console.error(JSON.stringify({ event: 'feedback.rejected', reason: error.code || 'storage', at: Date.now() }));
    return { ok: false, reason: error.code || 'storage' };
  }
};

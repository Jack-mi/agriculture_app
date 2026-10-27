const cloud = require('wx-server-sdk');
const { createService } = require('./service');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const service = createService(cloud.database());

exports.main = async (event) => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  if (!openid) return { ok: false, reason: 'noauth' };
  try {
    return await service.dispatch(openid, event || {});
  } catch (error) {
    return { ok: false, reason: error.code || 'storage' };
  }
};

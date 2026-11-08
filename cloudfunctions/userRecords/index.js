const cloud = require('wx-server-sdk');
const { createService } = require('./service');
const errorInfo = require('./error-info');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const storage = require('@cloudbase/node-sdk').init({ env: cloud.DYNAMIC_CURRENT_ENV });
const service = createService(cloud.database(), undefined, storage);

exports.main = async (event) => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  if (!openid) return { ok: false, reason: 'noauth' };
  try {
    return await service.dispatch(openid, event || {});
  } catch (error) {
    const diagnostic = errorInfo.build(error, 'records.write');
    console.error(JSON.stringify(Object.assign({ event: 'agriculture.error' }, diagnostic)));
    return { ok: false, reason: error.code || 'storage', diagnostic };
  }
};

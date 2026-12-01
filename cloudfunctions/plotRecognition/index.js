const cloud = require('wx-server-sdk');
const { createProvider, validateRequest } = require('./provider');
const quota = require('./quota');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async event => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  if (!openid) return { ok: false, reason: 'noauth' };
  try {
    const body = validateRequest(event || {});
    const provider = process.env.PLOT_RECOGNITION_PROVIDER || 'generic';
    const url = process.env.PLOT_RECOGNITION_URL || (provider === 'geovisearth' ? require('./geovis').DEFAULT_URL : '');
    if (!url || provider === 'geovisearth' && !process.env.PLOT_RECOGNITION_TOKEN) return { ok: false, reason: 'not_configured' };
    await quota.consume(cloud.database(), openid, event);
    const recognize = createProvider({
      provider, url,
      token: process.env.PLOT_RECOGNITION_TOKEN
    });
    return { ok: true, candidate: await recognize(body) };
  } catch (error) {
    return { ok: false, reason: error.code || error.message || 'upstream' };
  }
};

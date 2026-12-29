const cloud = require('wx-server-sdk');
const tcb = require('@cloudbase/node-sdk');
let tcbApiCaller = null;
try { tcbApiCaller = require('@cloudbase/node-sdk/dist/utils/tcbapirequester'); } catch (ignored) {}
const { createService } = require('./service');
const errorInfo = require('./error-info');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const rawStorage = tcb.init({ env: tcb.SYMBOL_CURRENT_ENV || cloud.DYNAMIC_CURRENT_ENV });
const storage = {
  getTempFileURL: args => rawStorage.getTempFileURL(args),
  downloadFile: args => rawStorage.downloadFile(args),
  // wx.uploadFile 走 multipart POST；@cloudbase/node-sdk 3.x 默认 getUploadMetadata 带 method:'put'，需显式发不带 put 的 POST 签名请求
  getUploadMetadata: ({ cloudPath }, opts) => (tcbApiCaller && typeof tcbApiCaller.request === 'function' && rawStorage.config
    ? tcbApiCaller.request({
        config: rawStorage.config,
        params: { action: 'storage.getUploadMetadata', path: cloudPath },
        method: 'post',
        opts,
        headers: { 'content-type': 'application/json' }
      })
    : rawStorage.getUploadMetadata({ cloudPath }, opts))
};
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

// 独立声纹与语音采集授权状态（按 openid 隔离，不跨账号共享）
const VERSION = 1;
const PREFIX = 'guyuji_voice_consent_v1_';

function storageKey(openid) {
  return openid ? PREFIX + encodeURIComponent(String(openid)) : '';
}

function read(openid) {
  const key = storageKey(openid);
  if (!key) return { agreed: false, agreedAt: 0, version: 0 };
  try {
    const raw = wx.getStorageSync(key);
    if (raw && raw.agreed === true && raw.version === VERSION && raw.openid === openid) {
      return { agreed: true, agreedAt: Number(raw.agreedAt) || 0, version: VERSION };
    }
  } catch (ignored) {}
  return { agreed: false, agreedAt: 0, version: 0 };
}

function hasConsented(openid) {
  return read(openid).agreed === true;
}

function grant(openid) {
  const key = storageKey(openid);
  if (!key) return { agreed: false, agreedAt: 0, version: 0 };
  const record = { version: VERSION, agreed: true, agreedAt: Date.now(), openid };
  wx.setStorageSync(key, record);
  return { agreed: true, agreedAt: record.agreedAt, version: VERSION };
}

function revoke(openid) {
  const key = storageKey(openid);
  if (!key) return;
  try {
    if (wx.removeStorageSync) wx.removeStorageSync(key);
    else wx.setStorageSync(key, '');
  } catch (ignored) {}
}

module.exports = { VERSION, hasConsented, read, grant, revoke };

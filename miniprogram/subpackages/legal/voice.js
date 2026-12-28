const auth = require('../../utils/auth.js');
const voiceConsent = require('../../utils/voice-consent.js');

Page({
  data: { canUse: false, agreed: false },
  onShow() {
    const canUse = auth.isAuthenticated();
    const openid = canUse ? (auth.state().openid || wx.getStorageSync('guyuji_openid') || '') : '';
    this.setData({ canUse, agreed: canUse && voiceConsent.hasConsented(openid) });
  },
  agreeConsent() {
    const session = auth.requireSession();
    voiceConsent.grant(session.openid);
    this.setData({ canUse: true, agreed: true });
    wx.showToast({ title: '已同意声纹授权', icon: 'success' });
  },
  revokeConsent() {
    const session = auth.requireSession();
    wx.showModal({
      title: '撤回声纹授权？',
      content: '撤回后不再采集语音输入，再次按住说话前需重新阅读并同意《声纹授权协议》，不影响文字输入与其他功能。',
      confirmText: '确认撤回',
      confirmColor: '#A9503B',
      success: response => {
        if (!response.confirm) return;
        try { auth.check(session); } catch (ignored) { return; }
        voiceConsent.revoke(session.openid);
        this.setData({ agreed: false });
        wx.showToast({ title: '已撤回语音授权', icon: 'success' });
      }
    });
  }
});

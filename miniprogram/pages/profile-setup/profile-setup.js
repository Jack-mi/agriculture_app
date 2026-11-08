// 首次登录引导：头像或昵称未完善时由 app.js 告知用途并引导设置，
// 引导用微信「头像昵称填写」能力一次性配好，保存进 users 文档（云端，跨设备）。
const sync = require('../../utils/sync.js');
const auth = require('../../utils/auth.js');

Page({
  data: { nickName: '', avatarUrl: '', avatarSrc: '', saving: false },

  async onLoad() {
    const snapshot = auth.requireSession();
    const profile = sync.profile();
    this.setData({ nickName: profile.nickName || '', avatarUrl: profile.avatarUrl || '', avatarSrc: profile.avatarUrl && !profile.avatarUrl.startsWith('cloud://') ? profile.avatarUrl : '' });
    if (profile.avatarUrl && profile.avatarUrl.startsWith('cloud://')) {
      try {
        const urls = await sync.fileURLs([profile.avatarUrl]);
        auth.check(snapshot);
        if (this.data.avatarUrl === profile.avatarUrl) this.setData({ avatarSrc: urls[profile.avatarUrl] || '' });
      } catch (error) { /* Keep the saved fileID if a signed preview is unavailable. */ }
    }
  },

  onChooseAvatar(e) { if (!this.data.saving) this.setData({ avatarUrl: e.detail.avatarUrl, avatarSrc: e.detail.avatarUrl }); },
  onNick(e) { if (!this.data.saving) this.setData({ nickName: e.detail.value }); },

  back() {
    wx.navigateBack({ success: () => auth.restoreRoute(), fail: () => wx.switchTab({ url: '/pages/index/index', success: () => auth.restoreRoute() }) });
  },

  async done(e) {
    if (this.data.saving) return;
    const snapshot = auth.requireSession();
    // Form submission includes WeChat's nickname autofill even when no input event fires.
    if (e && e.detail && e.detail.value) this.setData({ nickName: e.detail.value.nickName || '' });
    const { nickName, avatarUrl } = this.data;
    if (nickName.trim() || avatarUrl) {
      this.setData({ saving: true });
      wx.showLoading({ title: '保存中', mask: true });
      try { await sync.updateProfile({ nickName, avatarUrl }); auth.check(snapshot); }
      catch (error) { if (!['account_changed', 'noauth'].includes(error.code)) wx.showToast({ title: '保存未完成，请重试', icon: 'none' }); return; }
      finally { wx.hideLoading(); this.setData({ saving: false }); }
    }
    this.back();
  },

  skip() { if (!this.data.saving) this.back(); }
});

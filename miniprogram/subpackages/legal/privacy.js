const activity = require('../../utils/activity.js');
const auth = require('../../utils/auth.js');

Page({
  data: { canUse: false },
  onShow() { this.setData({ canUse: auth.isAuthenticated() }); },
  clearRecords() {
    const session = auth.requireSession();
    wx.showModal({
      title: '清除使用记录？',
      content: '只清除操作类型、状态和错误诊断，不影响你的地块、账目、农事和参谋问答。',
      confirmText: '确认清除',
      confirmColor: '#A9503B',
      success: response => {
        if (!response.confirm) return;
        activity.deleteAll().then(() => {
          auth.check(session);
          wx.showToast({ title: '使用记录已清除', icon: 'success' });
        }).catch(error => {
          if (!['account_changed', 'noauth'].includes(error.code)) wx.showToast({ title: '暂时无法清除，请稍后重试', icon: 'none' });
        });
      }
    });
  }
});

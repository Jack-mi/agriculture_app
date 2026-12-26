Component({
  properties: {
    title: { type: String, value: '田祖记：种粮大户的 AI 参谋' },
    showHistory: { type: Boolean, value: false }
  },
  data: { paddingTop: 20, height: 64, side: 24 },
  lifetimes: {
    attached() {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : { windowWidth: 375, statusBarHeight: 20 };
      const menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
      const paddingTop = info.statusBarHeight || 20;
      this.setData({
        paddingTop,
        height: menu ? menu.top + menu.height + 8 : paddingTop + 44,
        side: menu ? Math.max(16, info.windowWidth - menu.left + 8) : 24
      });
    }
  },
  methods: {
    onHistoryTap() { this.triggerEvent('history'); }
  }
});

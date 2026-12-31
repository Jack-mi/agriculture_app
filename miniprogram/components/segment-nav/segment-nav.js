const ROUTES = {
  chat: '/pages/index/index',
  plots: '/pages/plots/plots',
  ledger: '/pages/ledger/ledger',
  me: '/pages/mine/mine'
};

Component({
  properties: {
    active: { type: String, value: 'chat' }
  },
  data: {
    items: [
      { key: 'chat', label: '参谋' },
      { key: 'plots', label: '地块' },
      { key: 'ledger', label: '账本' },
      { key: 'me', label: '我的' }
    ]
  },
  methods: {
    switchView(e) {
      const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
      const key = ds.key;
      if (!key || key === this.properties.active) return;
      const url = ROUTES[key];
      if (!url || this._switching) return;
      this._switching = true;
      const unlockTimer = setTimeout(() => { this._switching = false; }, 800);
      if (unlockTimer && unlockTimer.unref) unlockTimer.unref();
      const done = () => {
        clearTimeout(unlockTimer);
        this._switching = false;
      };
      if (typeof wx !== 'undefined' && typeof wx.switchTab === 'function') {
        wx.switchTab({
          url,
          success: done,
          fail: err => {
            done();
            try { require('../../utils/diagnostics.js').report('nav.switchTab', err, { persist: false }); } catch (ignored) {}
            if (typeof wx.reLaunch === 'function') wx.reLaunch({ url, fail() {} });
          }
        });
      } else if (typeof wx !== 'undefined' && typeof wx.reLaunch === 'function') {
        wx.reLaunch({ url, success: done, fail: done });
      } else {
        done();
      }
    }
  }
});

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
      const key = e.currentTarget.dataset.key;
      if (!key || key === this.properties.active) return;
      const url = ROUTES[key];
      if (url && wx.switchTab) wx.switchTab({ url });
    }
  }
});

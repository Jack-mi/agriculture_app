const auth = require('../../utils/auth.js');
const chatlog = require('../../utils/chatlog.js');
const homeSessions = require('../../utils/home-sessions.js');

Component({
  properties: {
    open: { type: Boolean, value: false },
    activeKey: { type: String, value: '' }
  },
  data: {
    topInset: 24,
    groups: []
  },
  lifetimes: {
    attached() {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : { statusBarHeight: 20 };
      const menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
      const topInset = menu && menu.bottom ? menu.bottom + 8 : ((win && win.statusBarHeight) || 20) + 48;
      this.setData({ topInset });
    }
  },
  observers: {
    open(isOpen) {
      if (isOpen) this.loadHistory();
    }
  },
  methods: {
    async loadHistory() {
      if (!auth.isAuthenticated()) {
        const demoGroups = homeSessions.guestHistoryGroups();
        this._flat = demoGroups[0].items;
        this.setData({ groups: demoGroups });
        return;
      }
      const snapshotOpenid = auth.state() && auth.state().openid;
      const snapshotGen = auth.state() && auth.state().generation;
      const initial = homeSessions.mergeAndGroupThreads(chatlog.listLocalThreads(), []);
      this._flat = initial.flat;
      this.setData({ groups: initial.groups });
      try {
        const remote = [];
        let cursor;
        let pages = 0;
        do {
          if (!this.properties.open) return;
          const st = auth.state();
          if (!st || st.status !== 'authenticated' || st.openid !== snapshotOpenid || st.generation !== snapshotGen) return;
          const page = await chatlog.call('getThreads', { limit: 30, cursor });
          if (!this.properties.open) return;
          const after = auth.state();
          if (!after || after.status !== 'authenticated' || after.openid !== snapshotOpenid || after.generation !== snapshotGen) return;
          remote.push(...((page && page.items) || []));
          cursor = page && page.nextCursor;
          pages += 1;
        } while (cursor && pages < 10);
        const merged = homeSessions.mergeAndGroupThreads(chatlog.listLocalThreads(), remote);
        this._flat = merged.flat;
        this.setData({ groups: merged.groups });
      } catch (ignored) {}
    },
    close() { this.triggerEvent('close'); },
    noopTap() {},
    startNew() { this.triggerEvent('newsession'); },
    selectItem(e) {
      const key = e.currentTarget.dataset.key;
      const item = (this._flat || []).find(row => row.key === key) || { key };
      this.triggerEvent('select', { key, item });
    },
    goMemory() { this.triggerEvent('memory'); }
  }
});

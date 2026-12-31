const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const auth = require('../../utils/auth.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const _rawHub = require('../../utils/advisor-hub.js') || {};
const advisorHub = Object.assign({
  MAIN_THREAD_KEY: 'global_advisor_stream',
  activeThreadKey: () => 'global_advisor_stream',
  startNewThread: () => 'global_advisor_stream',
  openFullStream() {}, subscribe: () => () => {}
}, _rawHub);
const sample = require('../../utils/guest-sample.js');
const tutorial = require('../../utils/tutorial.js');
const { mapPositionForPlot, positionNeedsVerification } = require('../../utils/map-position.js');

function buildPlotsContext(extra) {
  const ctx = Object.assign({
    threadKey: advisorHub.activeThreadKey(),
    sourcePage: 'plots',
    originScene: 'plots',
    scopeType: 'allPlots'
  }, extra || {});
  if (ctx.plotId) delete ctx.scopeType;
  return ctx;
}

Page(tutorial.decorate({
  data: {
    list: [], groups: [], totalArea: 0, activePlots: 0, fallowPlots: 0, farmLocation: '', historyOpen: {},
    sample, tutorialModel: { visible: false },
    dockContext: buildPlotsContext(),
    historyOpenDrawer: false,
    activeSessionKey: advisorHub.MAIN_THREAD_KEY
  },

  onShow() {
    if (!this._hubUnsub) {
      this._hubUnsub = advisorHub.subscribe(event => {
        if (!event) return;
        if (event.type === 'data_changed') this.onShow();
        else if (event.type === 'thread_changed' && event.payload && event.payload.threadKey) {
          this.setData({ activeSessionKey: event.payload.threadKey, dockContext: buildPlotsContext({ threadKey: event.payload.threadKey }) });
        }
      });
    }
    let totalArea = 0;
    const list = store.plots.all().map(p => {
      const position = mapPositionForPlot(p);
      totalArea += +p.area || 0;
      const ss = store.seasons.byPlot(p.id);
      const cur = ss.find(s => s.status === 'growing');
      return {
        id: p.id, name: p.name, area: p.area, address: p.address || '',
        hasLoc: !!position, locationUnverified: positionNeedsVerification(p),
        lat: position ? position.latitude : null, lng: position ? position.longitude : null,
        cur: cur ? Object.assign({}, stats.seasonBrief(cur), { missing: stats.weatherSeries(cur).missing }) : null,
        history: ss.filter(s => s.status === 'done').map(s => {
          const b = stats.seasonBrief(s);
          return { id: s.id, icon: b.cropIcon, label: b.yearLabel + ' ' + b.cropFull, cost: b.costText, gdd: b.gdd, rain: b.rain, yieldJin: s.yieldJin };
        })
      };
    });
    const addresses = [...new Set(list.map(plot => plot.address.trim()).filter(Boolean))];
    const guest = !auth.isAuthenticated();
    const unverified = list.filter(plot => plot.locationUnverified).length;
    const locatedCount = list.filter(plot => plot.hasLoc).length;
    const locationSummary = addresses.length === 1 ? addresses[0] : addresses.length > 1 ? addresses[0] + ' 等 ' + addresses.length + ' 个位置' : locatedCount ? locatedCount + ' 块地已定位' : list.length ? '尚未填写地块位置' : '添加地块后显示田块位置';
    const farmLocation = guest ? '登录后显示你的田块位置' : locationSummary + (unverified ? ' · ' + unverified + ' 块地坐标基准待核验，请重新选择位置' : '');
    const groups = [{ key: 'planting', label: '种植中', plots: list.filter(plot => plot.cur) }, { key: 'fallow', label: '休耕', plots: list.filter(plot => !plot.cur) }].filter(group => group.plots.length).map(group => ({ ...group, area: Math.round(group.plots.reduce((sum, plot) => sum + (+plot.area || 0), 0) * 10) / 10 }));
    const activeKey = advisorHub.activeThreadKey();
    this.setData({
      list, groups,
      activePlots: list.filter(plot => plot.cur).length,
      fallowPlots: list.filter(plot => !plot.cur).length,
      farmLocation,
      totalArea: Math.round(totalArea * 10) / 10,
      guest,
      activeSessionKey: activeKey,
      dockContext: buildPlotsContext({ threadKey: activeKey })
    }, () => this.maybeStartTutorial());
  },

  onUnload() {
    if (this._hubUnsub) { this._hubUnsub(); this._hubUnsub = null; }
  },

  openGlobalHistory() { this.setData({ historyOpenDrawer: true }); },
  closeGlobalHistory() { this.setData({ historyOpenDrawer: false }); },
  selectGlobalHistory(e) {
    const key = e && e.detail && e.detail.key;
    this.setData({ historyOpenDrawer: false });
    if (!key) return;
    if (auth.isAuthenticated()) advisorHub.openFullStream({ threadKey: key });
    else if (wx.switchTab) wx.switchTab({ url: '/pages/index/index' });
  },
  startFreshSession() {
    this.setData({ historyOpenDrawer: false });
    if (auth.isAuthenticated()) {
      const key = advisorHub.startNewThread('ask');
      advisorHub.openFullStream({ threadKey: key });
    } else if (wx.switchTab) {
      wx.switchTab({ url: '/pages/index/index' });
    }
  },
  goAdvisorMemory() {
    this.setData({ historyOpenDrawer: false });
    if (!auth.isAuthenticated()) return auth.requestLogin('pages/advisor-settings/advisor-settings');
    wx.navigateTo({ url: '/pages/advisor-settings/advisor-settings' });
  },
  onProgressPillOpen(e) {
    const dock = this.selectComponent && this.selectComponent('#plots-dock');
    if (dock && typeof dock.openDockSheet === 'function') dock.openDockSheet();
    else advisorHub.openFullStream(e && e.detail || {});
  },
  onDockDataChanged() { this.onShow(); },

  addPlot() { wx.navigateTo({ url: '/subpackages/plot/boundary' }); },
  goStock() { wx.navigateTo({ url: '/subpackages/finance/stock/stock' }); },
  _openPlotDock(context) {
    const next = buildPlotsContext(context);
    this.setData({ dockContext: next });
    const dock = this.selectComponent && this.selectComponent('#plots-dock');
    if (dock && typeof dock.openDockSheet === 'function') {
      dock.openDockSheet({ contextOverride: next });
      return;
    }
    advisorEntry.open(next);
  },
  askAdvisor() {
    const plots = auth.isAuthenticated() ? this.data.list : [];
    if (!plots.length) return this._openPlotDock({ scopeType: 'allPlots' });
    const open = plot => this.askPlot({ currentTarget: { dataset: { id: plot.id } } });
    if (plots.length === 1) return open(plots[0]);
    const pick = offset => wx.showActionSheet({
      itemList: plots.slice(offset, offset + 5).map(plot => plot.name + ' · ' + plot.area + ' 亩').concat(offset + 5 < plots.length ? ['更多地块'] : []),
      success: result => result.tapIndex === 5 ? pick(offset + 5) : open(plots[offset + result.tapIndex])
    });
    pick(0);
  },
  openPlot(e) {
    const id = e.currentTarget.dataset.id;
    if (auth.isAuthenticated() && store.plots.get(id)) wx.navigateTo({ url: '/pages/plot-detail/plot-detail?plotId=' + encodeURIComponent(id) });
  },
  locatePlot(e) {
    const id = e.currentTarget.dataset.id;
    if (auth.isAuthenticated() && store.plots.get(id)) wx.navigateTo({ url: '/subpackages/plot/edit?id=' + encodeURIComponent(id) + '&focus=location' });
  },
  editPlot(e) { wx.navigateTo({ url: '/subpackages/plot/boundary?id=' + e.currentTarget.dataset.id }); },
  goSeason(e) { wx.navigateTo({ url: '/pages/season/season?id=' + e.currentTarget.dataset.id }); },
  newSeason(e) { wx.navigateTo({ url: '/pages/season-new/season-new?plotId=' + e.currentTarget.dataset.id }); },
  toggleHistory(e) { const id = e.currentTarget.dataset.id; this.setData({ ['historyOpen.' + id]: !this.data.historyOpen[id] }); },
  askPlot(e) {
    const plotId = e.currentTarget.dataset.id;
    const season = store.seasons.current(plotId);
    this._openPlotDock({ plotId, seasonId: season && season.id || '', scopeType: '' });
  }
}, 'pages/plots/plots', false));

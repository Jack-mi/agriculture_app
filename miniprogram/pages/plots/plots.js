const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const auth = require('../../utils/auth.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const sample = require('../../utils/guest-sample.js');
const tutorial = require('../../utils/tutorial.js');
const sync = require('../../utils/sync.js');

Page({
  data: { list: [], groups: [], markers: [], mapPoints: [], showMap: false, selectedPlot: '', mapLat: 0, mapLng: 0, totalArea: 0, activePlots: 0, fallowPlots: 0, farmLocation: '', historyOpen: {}, sample, tutorialModel: { visible: false } },

  onShow() {
    let totalArea = 0;
    const list = store.plots.all().map(p => {
      totalArea += +p.area || 0;
      const ss = store.seasons.byPlot(p.id);
      const cur = ss.find(s => s.status === 'growing');
      return {
        id: p.id, name: p.name, area: p.area, address: p.address || '',
        hasLoc: p.lat !== undefined && p.lat !== '' && p.lat !== null && p.lng !== undefined && p.lng !== '' && p.lng !== null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180,
        lat: Number(p.lat), lng: Number(p.lng),
        cur: cur ? Object.assign({}, stats.seasonBrief(cur), { missing: stats.weatherSeries(cur).missing }) : null,
        history: ss.filter(s => s.status === 'done').map(s => {
          const b = stats.seasonBrief(s);
          return { id: s.id, icon: b.cropIcon, label: b.yearLabel + ' ' + b.cropFull, cost: b.costText, gdd: b.gdd, rain: b.rain, yieldJin: s.yieldJin };
        })
      };
    });
    const located = list.filter(plot => plot.hasLoc);
    const center = located.find(plot => plot.id === this.data.selectedPlot) || located[0];
    const markers = located.map((plot, index) => ({ id: index + 1, plotId: plot.id, latitude: plot.lat, longitude: plot.lng, title: plot.name, iconPath: '/assets/icons/tab_plots_selected.png', width: 22, height: 22 }));
    const mapPoints = located.map(plot => ({ latitude: plot.lat, longitude: plot.lng }));
    const addresses = [...new Set(list.map(plot => plot.address.trim()).filter(Boolean))];
    const guest = !auth.isAuthenticated();
    const farmLocation = guest ? '登录后显示你的田块位置' : addresses.length === 1 ? addresses[0] : addresses.length > 1 ? addresses[0] + ' 等 ' + addresses.length + ' 个位置' : located.length ? located.length + ' 块地已定位' : list.length ? '尚未填写地块位置' : '添加地块后显示田块位置';
    const groups = [{ key: 'planting', label: '种植中', plots: list.filter(plot => plot.cur) }, { key: 'fallow', label: '休耕', plots: list.filter(plot => !plot.cur) }].filter(group => group.plots.length).map(group => ({ ...group, area: Math.round(group.plots.reduce((sum, plot) => sum + (+plot.area || 0), 0) * 10) / 10 }));
    this.setData({ list, markers, mapPoints, mapLat: center ? center.lat : 0, mapLng: center ? center.lng : 0, groups, activePlots: list.filter(plot => plot.cur).length, fallowPlots: list.filter(plot => !plot.cur).length, farmLocation, totalArea: Math.round(totalArea * 10) / 10, guest }, () => this.maybeStartTutorial());
  },

  addPlot() { wx.navigateTo({ url: '/pages/plot-edit/plot-edit' }); },
  goStock() { wx.navigateTo({ url: '/pages/stock/stock' }); },
  askAdvisor() {
    const plots = auth.isAuthenticated() ? this.data.list : [];
    if (!plots.length) return advisorEntry.open({ sourcePage: 'plots', scopeType: 'allPlots' });
    const open = plot => this.askPlot({ currentTarget: { dataset: { id: plot.id } } });
    if (plots.length === 1) return open(plots[0]);
    const pick = offset => wx.showActionSheet({
      itemList: plots.slice(offset, offset + 5).map(plot => plot.name + ' · ' + plot.area + ' 亩').concat(offset + 5 < plots.length ? ['更多地块'] : []),
      success: result => result.tapIndex === 5 ? pick(offset + 5) : open(plots[offset + result.tapIndex])
    });
    pick(0);
  },
  setView(e) { this.setData({ showMap: e.currentTarget.dataset.view === 'map' }); },
  mapError() { this.setData({ showMap: false }); if (wx.showToast) wx.showToast({ title: '地图暂不可用，可继续看清单', icon: 'none' }); },
  markPlot(e) {
    const marker = this.data.markers.find(item => item.id === Number(e.detail.markerId));
    if (marker) {
      this.setData({ selectedPlot: marker.plotId, mapLat: marker.latitude, mapLng: marker.longitude });
      this.openPlot({ currentTarget: { dataset: { id: marker.plotId } } });
    }
  },
  openPlot(e) {
    const id = e.currentTarget.dataset.id;
    if (auth.isAuthenticated() && store.plots.get(id)) wx.navigateTo({ url: '/pages/plot-detail/plot-detail?plotId=' + encodeURIComponent(id) });
  },
  locatePlot(e) {
    const id = e.currentTarget.dataset.id;
    if (auth.isAuthenticated() && store.plots.get(id)) wx.navigateTo({ url: '/pages/plot-edit/plot-edit?id=' + encodeURIComponent(id) + '&focus=location' });
  },
  editPlot(e) { wx.navigateTo({ url: '/pages/plot-edit/plot-edit?id=' + e.currentTarget.dataset.id }); },
  goSeason(e) { wx.navigateTo({ url: '/pages/season/season?id=' + e.currentTarget.dataset.id }); },
  newSeason(e) { wx.navigateTo({ url: '/pages/season-new/season-new?plotId=' + e.currentTarget.dataset.id }); },
  toggleHistory(e) { const id = e.currentTarget.dataset.id; this.setData({ ['historyOpen.' + id]: !this.data.historyOpen[id] }); },
  askPlot(e) {
    const plotId = e.currentTarget.dataset.id;
    const season = store.seasons.current(plotId);
    advisorEntry.open({ sourcePage: 'plots', plotId, seasonId: season && season.id || '' });
  },
  maybeStartTutorial() {
    const tour = getApp().globalData.tutorialTour;
    if (!tour || tour.index !== 1 || this.data.tutorialModel.visible || typeof this.createSelectorQuery !== 'function') return;
    this._tutorialTour = tour;
    this._tutorialRun = (this._tutorialRun || 0) + 1;
    const run = this._tutorialRun, step = tour.steps[1];
    this.createSelectorQuery().select(step.selector).boundingClientRect(rect => {
      if (run !== this._tutorialRun || !rect) return;
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const pad = 6, popoverHeight = 190, below = rect.bottom + 14;
      const popoverTop = below + popoverHeight <= info.windowHeight ? below : Math.max(16, rect.top - popoverHeight - 14);
      this.setData({ tutorialModel: {
        visible: true, title: step.title, desc: step.desc, index: 1, total: tour.steps.length,
        last: false, nextText: step.nextText, finalText: '', allowSkip: tour.replay,
        rectStyle: 'left:' + (rect.left - pad) + 'px;top:' + (rect.top - pad) + 'px;width:' + (rect.width + pad * 2) + 'px;height:' + (rect.height + pad * 2) + 'px;',
        popoverStyle: 'top:' + popoverTop + 'px;'
      } });
    }).exec();
  },
  onTutorialNext() {
    if (!this.data.tutorialModel.visible) return;
    this._tutorialTour.index = 2;
    this.closeTutorial();
    wx.switchTab({ url: '/pages/index/index' });
  },
  onTutorialSkip() {
    if (!this.data.tutorialModel.allowSkip) return;
    delete getApp().globalData.tutorialTour;
    tutorial.markSeen();
    if (auth.isAuthenticated()) sync.syncTutorial().catch(() => null);
    this.closeTutorial();
  },
  closeTutorial() {
    this._tutorialRun = (this._tutorialRun || 0) + 1;
    if (this.data.tutorialModel.visible) this.setData({ tutorialModel: { visible: false } });
  },
  onHide() { this.closeTutorial(); },
  onUnload() { this.closeTutorial(); }
});

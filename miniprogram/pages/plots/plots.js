const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const auth = require('../../utils/auth.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const sample = require('../../utils/guest-sample.js');
const tutorial = require('../../utils/tutorial.js');
const sync = require('../../utils/sync.js');

Page({
  data: { list: [], totalArea: 0, historyOpen: {}, sample, tutorialModel: { visible: false } },

  onShow() {
    let totalArea = 0;
    const list = store.plots.all().map(p => {
      totalArea += +p.area || 0;
      const ss = store.seasons.byPlot(p.id);
      const cur = ss.find(s => s.status === 'growing');
      return {
        id: p.id, name: p.name, area: p.area, address: p.address || '',
        hasLoc: p.lat !== undefined && p.lat !== '' && p.lat !== null,
        cur: cur ? Object.assign({}, stats.seasonBrief(cur), { missing: stats.weatherSeries(cur).missing }) : null,
        history: ss.filter(s => s.status === 'done').map(s => {
          const b = stats.seasonBrief(s);
          return { id: s.id, icon: b.cropIcon, label: b.yearLabel + ' ' + b.cropFull, cost: b.costText, gdd: b.gdd, rain: b.rain, yieldJin: s.yieldJin };
        })
      };
    });
    this.setData({ list, totalArea: Math.round(totalArea * 10) / 10, guest: !auth.isAuthenticated() }, () => this.maybeStartTutorial());
  },

  addPlot() { wx.navigateTo({ url: '/pages/plot-edit/plot-edit' }); },
  goStock() { wx.navigateTo({ url: '/pages/stock/stock' }); },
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

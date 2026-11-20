const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const auth = require('../../utils/auth.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const sample = require('../../utils/guest-sample.js');

Page({
  data: { list: [], totalArea: 0, historyOpen: {}, sample },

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
    this.setData({ list, totalArea: Math.round(totalArea * 10) / 10, guest: !auth.isAuthenticated() });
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
  }
});

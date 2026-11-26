const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const auth = require('../../utils/auth.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const sample = require('../../utils/guest-sample.js');
const tutorial = require('../../utils/tutorial.js');
const { DEFAULT_VIEWPORT, mapPositionForPlot, positionNeedsVerification } = require('../../utils/map-position.js');

Page(tutorial.decorate({
  data: { list: [], groups: [], markers: [], mapPoints: [], showMap: false, selectedPlot: '', mapLat: DEFAULT_VIEWPORT.latitude, mapLng: DEFAULT_VIEWPORT.longitude, totalArea: 0, activePlots: 0, fallowPlots: 0, farmLocation: '', historyOpen: {}, sample, tutorialModel: { visible: false } },

  onShow() {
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
    const located = list.filter(plot => plot.hasLoc);
    const center = located.find(plot => plot.id === this.data.selectedPlot) || located[0];
    const markers = located.map((plot, index) => ({ id: index + 1, plotId: plot.id, latitude: plot.lat, longitude: plot.lng, title: plot.name, iconPath: '/assets/icons/tab_plots_selected.png', width: 22, height: 22 }));
    const mapPoints = located.map(plot => ({ latitude: plot.lat, longitude: plot.lng }));
    const addresses = [...new Set(list.map(plot => plot.address.trim()).filter(Boolean))];
    const guest = !auth.isAuthenticated();
    const unverified = list.filter(plot => plot.locationUnverified).length;
    const locationSummary = addresses.length === 1 ? addresses[0] : addresses.length > 1 ? addresses[0] + ' 等 ' + addresses.length + ' 个位置' : located.length ? located.length + ' 块地已定位' : list.length ? '尚未填写地块位置' : '添加地块后显示田块位置';
    const farmLocation = guest ? '登录后显示你的田块位置' : locationSummary + (unverified ? ' · ' + unverified + ' 块地坐标基准待核验，请重新选择位置' : '');
    const groups = [{ key: 'planting', label: '种植中', plots: list.filter(plot => plot.cur) }, { key: 'fallow', label: '休耕', plots: list.filter(plot => !plot.cur) }].filter(group => group.plots.length).map(group => ({ ...group, area: Math.round(group.plots.reduce((sum, plot) => sum + (+plot.area || 0), 0) * 10) / 10 }));
    this.setData({ list, markers, mapPoints, mapLat: center ? center.lat : DEFAULT_VIEWPORT.latitude, mapLng: center ? center.lng : DEFAULT_VIEWPORT.longitude, groups, activePlots: list.filter(plot => plot.cur).length, fallowPlots: list.filter(plot => !plot.cur).length, farmLocation, totalArea: Math.round(totalArea * 10) / 10, guest }, () => this.maybeStartTutorial());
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
  setView(e) {
    const showMap = e.currentTarget.dataset.view === 'map';
    this.setData({ showMap });
    if (showMap && this.data.list.some(plot => plot.locationUnverified) && wx.showToast) {
      wx.showToast({ title: '部分地块坐标基准待核验，请重新选择位置；原记录未改动', icon: 'none' });
    }
  },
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
  }
}, 'pages/plots/plots', false));

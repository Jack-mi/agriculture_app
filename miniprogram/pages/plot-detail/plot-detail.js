const store = require('../../utils/store.js');
const auth = require('../../utils/auth.js');
const stats = require('../../utils/stats.js');
const U = require('../../utils/util.js');
const advisorEntry = require('../../utils/advisor-entry.js');

const links = [{ key: 'activity', title: '最近农事' }, { key: 'weather', title: '天气' }, { key: 'advisor', title: 'AI 参谋' }, { key: 'history', title: '往期记录' }, { key: 'ledger', title: '账本' }];
const titles = { detail: '地块详情', activity: '最近农事', weather: '地块天气', ledger: '本季账本', history: '往期记录' };
const coordinate = (value, limit) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= limit;

Page({
  data: { view: 'detail', plot: null, brief: null, markers: [], scale: 15, logs: [], history: [], hourly: [], forecastDays: [], wxError: '', hourIndex: 0, links, openLog: '' },
  onLoad(query) {
    const route = U.recordQuery(query);
    this.plotId = route.plotId;
    this.requestedSeasonId = route.seasonId || '';
    const view = Object.hasOwn(titles, route.view) ? route.view : 'detail';
    this.setData({ view });
    wx.setNavigationBarTitle({ title: titles[view] });
  },
  onShow() { if (this.render() && this.data.view === 'weather') return this.loadForecast(); },
  onHide() { this._request = (this._request || 0) + 1; },
  onUnload() { this.onHide(); },
  render() {
    const plot = auth.isAuthenticated() && store.plots.get(this.plotId);
    if (!plot || plot.deletedAt) { this.onHide(); this.setData({ plot: null, unavailable: '地块不可用', hourly: [], forecastDays: [], hour: null, current: null, forecastTime: '' }); return false; }
    const season = store.seasons.current(plot.id);
    if (this.requestedSeasonId && season?.id !== this.requestedSeasonId) {
      this.onHide();
      this.setData({ plot: null, unavailable: '种植季已变化，请返回重新进入', hourly: [], forecastDays: [], hour: null, current: null });
      return false;
    }
    this.seasonId = season && season.id || '';
    const hasLocation = coordinate(plot.lat, 90) && coordinate(plot.lng, 180);
    const latitude = hasLocation ? Number(plot.lat) : 0, longitude = hasLocation ? Number(plot.lng) : 0;
    const data = { plot: { id: plot.id, name: plot.name, area: plot.area, address: plot.address || '' }, brief: season ? stats.seasonBrief(season) : null, dateEnd: U.today(), hasLocation, latitude, longitude, markers: hasLocation ? [{ id: 1, latitude, longitude, title: plot.name, iconPath: '/assets/icons/tab_plots_selected.png', width: 22, height: 22 }] : [] };
    if (this.data.view === 'history') data.history = store.seasons.byPlot(plot.id).filter(item => item.status === 'done').sort((first, second) => String(second.harvestDate || second.sowDate).localeCompare(String(first.harvestDate || first.sowDate))).map(item => ({ ...stats.seasonBrief(item), id: item.id, yieldJin: item.yieldJin }));
    if (this.data.view === 'activity') {
      const byLog = new Map();
      if (season) store.costs.bySeason(season.id).forEach(cost => { if (cost.logId && cost.dir !== 'in') byLog.set(cost.logId, (byLog.get(cost.logId) || 0) + store.costs.amountFor(cost, season.id)); });
      data.logs = season ? store.logs.bySeason(season.id).map(log => ({ id: log.id, date: log.date, occurredAt: ['minute', 'second'].includes(log.timePrecision) ? log.occurredAt : '', title: log.text || (log.ops || []).join('、') || '农事记录', materials: store.logs.materialsOf(log).map(item => [item.name, item.rate, item.unit].filter(value => value !== '' && value !== undefined).join(' ')).join('；'), linked: byLog.has(log.id) ? U.money(byLog.get(log.id)) : '' })) : [];
    }
    this.setData(data);
    return true;
  },
  link(e) {
    const view = e.currentTarget.dataset.view;
    if (!this.render()) return;
    if (view === 'advisor') return advisorEntry.open({ sourcePage: 'plot-detail', plotId: this.plotId, seasonId: this.seasonId });
    if (view === 'ledger' && this.seasonId) return this.openSeason(this.seasonId, 'ledger');
    if (Object.hasOwn(titles, view) && view !== 'detail') wx.navigateTo({ url: '/pages/plot-detail/plot-detail?plotId=' + encodeURIComponent(this.plotId) + '&view=' + view + (this.seasonId && view !== 'history' ? '&seasonId=' + encodeURIComponent(this.seasonId) : '') });
  },
  openSeason(id, tab) {
    const season = store.seasons.get(id);
    if (!season || season.plotId !== this.plotId || !auth.isAuthenticated()) return U.toast('种植季已变化，请返回核对');
    wx.navigateTo({ url: '/pages/season/season?id=' + encodeURIComponent(id) + (tab ? '&tab=' + tab + '&single=1' : '') });
  },
  openPast(e) { this.openSeason(e.currentTarget.dataset.id); },
  openCurrent() { if (this.render() && this.seasonId) this.openSeason(this.seasonId, 'overview'); },
  historyWeather() { if (this.seasonId) this.openSeason(this.seasonId, 'weather'); },
  toggleLog(e) { const id = e.currentTarget.dataset.id; this.setData({ openLog: this.data.openLog === id ? '' : id }); },
  editLog(e) {
    const log = store.logs.get(e.currentTarget.dataset.id);
    if (!auth.isAuthenticated() || !log || log.deletedAt || log.seasonId !== this.seasonId || !this.seasonId) return U.toast('农事记录已变化');
    wx.navigateTo({ url: '/pages/log-edit/log-edit?id=' + encodeURIComponent(log.id) });
  },
  record(e) {
    if (!this.render() || !this.seasonId) return U.toast('这块地暂无当前种植季');
    this.openLogForm(e.currentTarget.dataset.mode === 'patrol' ? '&ops=' + encodeURIComponent('巡田') : '');
  },
  recordAt(e) {
    const date = e.detail.value;
    if (!this.render() || !this.seasonId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || U.fmtDate(U.parse(date)) !== date || date > U.today()) return U.toast('未找到有效种植季或日期');
    this.openLogForm('&date=' + encodeURIComponent(date));
  },
  openLogForm(query) { wx.navigateTo({ url: '/pages/log-edit/log-edit?seasonId=' + encodeURIComponent(this.seasonId) + query }); },
  editPlot() { if (this.render()) wx.navigateTo({ url: '/pages/plot-edit/plot-edit?id=' + encodeURIComponent(this.plotId) }); },
  newSeason() { if (this.render() && !this.seasonId) wx.navigateTo({ url: '/pages/season-new/season-new?plotId=' + encodeURIComponent(this.plotId) }); },
  mapError() { this.setData({ mapUnavailable: true }); },
  centerMap() {
    if (!this.data.hasLocation) return this.editPlot();
    if (wx.createMapContext) wx.createMapContext('plot-map').moveToLocation({ latitude: this.data.latitude, longitude: this.data.longitude });
  },
  zoom(e) { this.setData({ scale: Math.min(20, Math.max(3, this.data.scale + Number(e.currentTarget.dataset.delta))) }); },
  closeUnavailable() { wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/plots/plots' }) }); },
  selectHour(e) { const index = Number(e.currentTarget.dataset.index); if (this.data.hourly[index]) this.setData({ hourIndex: index, hour: this.data.hourly[index] }); },
  retryForecast() { if (this.render()) return this.loadForecast(true); },
  async loadForecast(force) {
    if (!this.data.hasLocation) {
      this._request = (this._request || 0) + 1;
      this._forecastKey = '';
      return this.setData({ wxError: '地块未定位；已保存的逐日记录仍可查看。', hourly: [], forecastDays: [], hour: null, current: null, forecastTime: '' });
    }
    const session = auth.requireSession();
    const key = [session.openid, session.generation, 'Open-Meteo', 'Asia/Shanghai', 'hourly', this.plotId, this.data.latitude, this.data.longitude].join(':');
    const pendingPosition = store.outbox().some(item => item.col === 'plots' && item.id === this.plotId) || store.business.pending().some(item => item.changes.some(change => change.collection === 'plots' && change.id === this.plotId && (!change.previous || Number(change.previous.lat) !== Number(change.next?.lat) || Number(change.previous.lng) !== Number(change.next?.lng))));
    if (pendingPosition) {
      this._request = (this._request || 0) + 1;
      this._forecastKey = '';
      return this.setData({ wxError: '地块位置待同步，暂不使用旧位置的云端预报。', hourly: [], forecastDays: [], hour: null, current: null, forecastTime: '' });
    }
    if (!force && this._forecastKey === key && Date.now() - this._forecastAt < 900000) return;
    if (this._forecastKey !== key) this.setData({ hourly: [], forecastDays: [], hour: null, current: null, forecastTime: '' });
    const request = this._request = (this._request || 0) + 1;
    this.setData({ wxError: '正在获取地块预报…' });
    try {
      const { result } = await auth.call({ name: 'weatherForecast', data: { plotId: this.plotId, includeHourly: true, includeCurrent: true } });
      auth.check(session);
      const plot = store.plots.get(this.plotId);
      if (this._request !== request || !plot || Number(plot.lat) !== this.data.latitude || Number(plot.lng) !== this.data.longitude) return;
      if (!result || !result.ok) throw Object.assign(new Error('天气不可用'), { code: result && result.reason });
      const hourly = (result.hourly || []).map(hour => ({ ...hour, label: hour.time.slice(11, 16) }));
      this._forecastKey = key;
      this._forecastAt = Date.now();
      this.setData({ hourly, hourIndex: 0, hour: hourly[0] || null, forecastDays: result.days.slice(0, 4), current: result.current || null, forecastTime: U.dt(result.fetchedAt), wxError: hourly.length ? '' : '逐时资料暂未返回，以下为已获取预报。' });
    } catch (error) {
      if (this._request !== request) return;
      this.setData({ wxError: ['plot_unavailable', 'nolocation'].includes(error.code) ? '云端未找到地块或定位，请先同步，已保存记录不受影响。' : '预报刷新失败，可重试；不影响已保存的逐日记录。' });
    }
  }
});

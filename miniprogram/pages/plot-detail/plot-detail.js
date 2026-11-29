const store = require('../../utils/store.js');
const auth = require('../../utils/auth.js');
const stats = require('../../utils/stats.js');
const ledgerRange = require('../../utils/ledger-range.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const weatherScene = require('../../utils/weather-scene.js');
const { coordinateSystemForPlot } = require('../../utils/weather-position.js');
const growth = require('../../utils/growth.js');
const advisor = require('../../utils/advisor.js');
const boundaryStore = require('../../utils/plot-boundary.js');
const { DEFAULT_VIEWPORT, mapPositionForPlot, mapPointsForBoundary, positionNeedsVerification } = require('../../utils/map-position.js');

const links = [
  { key: 'farm', title: '最近农事', icon: '/assets/icons/clipboard_list_green.svg' },
  { key: 'weather', title: '地块天气', icon: '/assets/icons/cloud_sun_green.svg' },
  { key: 'advisor', title: 'AI 参谋', icon: '/assets/icons/sparkles_wheat.svg' },
  { key: 'history', title: '往期记录', icon: '/assets/icons/history_green.svg' },
  { key: 'ledger', title: '本季账本', icon: '/assets/icons/receipt_text_green.svg' }
];
const deepLinks = { detail: 'overview', overview: 'overview', activity: 'farm', farm: 'farm', weather: 'weather', history: 'history', ledger: 'ledger' };
const coordinate = (value, limit) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= limit;
const available = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const shortDate = date => date ? date.slice(5) : '';
const weekday = date => date ? ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][U.parse(date).getDay()] : '';

Page({
  data: { segment: 'overview', plot: null, brief: null, markers: [], polygons: [], boundaryPoints: [], hasBoundary: false, mapAvailable: false, locationUnverified: false, boundaryNotice: '', mapPurposeHint: '', fitBoundary: false, boundaryError: false, latitude: DEFAULT_VIEWPORT.latitude, longitude: DEFAULT_VIEWPORT.longitude, scale: 18, logs: [], recentLogs: [], history: [], weatherDays: [], hourly: [], forecastDays: [], wxError: '', weatherMeta: '待获取', weatherMode: 'forecast', hourIndex: 0, links, openLog: '', ledger: null },

  onLoad(query) {
    const route = U.recordQuery(query);
    this.plotId = route.plotId;
    this.requestedSeasonId = route.seasonId || '';
    this.setData({ segment: deepLinks[route.view] || 'overview' });
    wx.setNavigationBarTitle({ title: '地块详情' });
  },
  onShow() {
    if (!this.render()) return;
    this.loadBoundary();
    return this.loadForecast();
  },
  onHide() { this._request = (this._request || 0) + 1; this._boundaryRequest = (this._boundaryRequest || 0) + 1; },
  onUnload() { this.onHide(); },

  render() {
    const plot = auth.isAuthenticated() && store.plots.get(this.plotId);
    if (!plot || plot.deletedAt) {
      this.onHide();
      this.setData({ plot: null, unavailable: '地块不可用', hourly: [], forecastDays: [], hour: null, current: null, forecastTime: '', weatherMeta: '不可用' });
      return false;
    }
    const season = store.seasons.current(plot.id);
    if (this.requestedSeasonId && season?.id !== this.requestedSeasonId) {
      this.onHide();
      this.setData({ plot: null, unavailable: '种植季已变化，请返回重新进入', hourly: [], forecastDays: [], hour: null, current: null });
      return false;
    }
    this.seasonId = season && season.id || '';
    const hasLocation = coordinate(plot.lat, 90) && coordinate(plot.lng, 180);
    const position = mapPositionForPlot(plot);
    const locationUnverified = positionNeedsVerification(plot);
    const latitude = position ? position.latitude : DEFAULT_VIEWPORT.latitude;
    const longitude = position ? position.longitude : DEFAULT_VIEWPORT.longitude;
    // Weather always uses the saved representative point and its original CRS,
    // never the display conversion or the boundary's browsing center.
    const weatherLatitude = hasLocation ? Number(plot.lat) : null;
    const weatherLongitude = hasLocation ? Number(plot.lng) : null;
    const brief = season ? stats.seasonBrief(season) : null;
    const stage = season ? growth.current(season, advisor.forecastOf(plot.id, plot)) : null;
    const seasonStage = stage ? {
      current: stage.stage.name,
      next: stage.next ? '下一阶段：' + stage.next.name : '已到当前生育模型末季',
      segments: stage.list.map((item, index) => ({ key: item.key, state: index < stage.idx ? 'done' : index === stage.idx ? 'current' : 'next' }))
    } : null;
    const range = season ? { filter: { seasonId: season.id } } : null;
    const seasonCosts = season ? ledgerRange.rows(range) : [];
    const ledgerSummary = season ? ledgerRange.summary(range, seasonCosts) : null;

    const byLog = new Map();
    if (season) store.costs.bySeason(season.id).forEach(cost => {
      if (!cost.logId || cost.dir === 'in') return;
      const current = byLog.get(cost.logId) || { amount: 0, count: 0 };
      current.amount += store.costs.amountFor(cost, season.id);
      current.count++;
      byLog.set(cost.logId, current);
    });
    const logs = season ? store.logs.bySeason(season.id).map(log => {
      const linked = byLog.get(log.id);
      const title = log.text || (log.ops || []).join('、') || '农事记录';
      return {
        id: log.id, date: log.date, dateLabel: shortDate(log.date), weekday: weekday(log.date),
        occurredAt: ['minute', 'second'].includes(log.timePrecision) ? log.occurredAt : '',
        category: (log.ops || [])[0] || '农事', title,
        materials: store.logs.materialsOf(log).map(item => ({ name: item.name, amount: [item.rate, item.unit].filter(value => value !== '' && value !== undefined).join(' ') })),
        materialText: store.logs.materialsOf(log).map(item => [item.name, item.rate, item.unit].filter(value => value !== '' && value !== undefined).join(' ')).join('，'),
        linked: linked ? U.money(linked.amount) : '', linkedCount: linked ? linked.count : 0,
        operator: log.operator || '未填写', note: log.text && log.text !== title ? log.text : log.note || ''
      };
    }) : [];

    const history = store.seasons.byPlot(plot.id).filter(item => item.status === 'done').sort((first, second) => String(second.harvestDate || second.sowDate).localeCompare(String(first.harvestDate || first.sowDate))).map(item => {
      const itemBrief = stats.seasonBrief(item);
      const hasYield = available(item.yieldJin);
      return { ...itemBrief, id: item.id, period: (item.sowDate || '未登记') + ' 至 ' + (item.harvestDate || '未登记'), yieldJin: item.yieldJin, yieldPerMuText: hasYield && +plot.area > 0 ? U.money(Math.round(+item.yieldJin / +plot.area)) : '', totalYieldText: hasYield ? U.money(+item.yieldJin) : '' };
    });
    const weatherDays = season ? stats.weatherSeries(season).rows.slice().reverse().slice(0, 7).map(row => ({ ...row, dateLabel: shortDate(row.date), weekday: weekday(row.date), high: available(row.tmax) ? row.tmax : null, low: available(row.tmin) ? row.tmin : null, dayGdd: available(row.t) ? row.t : null })) : [];
    const costStats = season ? stats.costSummary(season.id) : null;
    const ledger = season ? {
      range,
      summary: ledgerSummary,
      totalText: U.money(ledgerSummary.expense),
      incomeText: U.money(ledgerSummary.income),
      perMuText: +plot.area > 0 ? U.money(Math.round(ledgerSummary.expense / +plot.area)) : '缺测',
      expenseCount: seasonCosts.filter(cost => !store.isIncome(cost)).length,
      cats: costStats.cats.filter(cat => cat.total > 0).slice().sort((a, b) => b.total - a.total).map(cat => ({ ...cat, barStyle: 'width:' + cat.pct + '%;background:' + cat.color })),
      records: seasonCosts.map(cost => {
        const category = C.catOf(cost.cat);
        const linkedLog = cost.logId && store.logs.get(cost.logId);
        return { id: cost.id, title: cost.note || cost.sub || category.name, dateLabel: shortDate(cost.date), category: category.name + (cost.sub ? ' · ' + cost.sub : ''), linkedTitle: linkedLog ? linkedLog.text || (linkedLog.ops || []).join('、') : '', dir: store.dirOf(cost), amountText: U.money(ledgerRange.amountFor(cost, range)) };
      })
    } : null;
    const data = {
      plot: { id: plot.id, name: plot.name, area: plot.area, address: plot.address || '未填写地块地址' }, brief,
      seasonName: brief ? brief.yearLabel + ' ' + brief.cropFull : '', seasonStage, dateEnd: U.today(), hasLocation, locationUnverified,
      latitude: this.data.hasBoundary ? this.data.latitude : latitude, longitude: this.data.hasBoundary ? this.data.longitude : longitude, weatherLatitude, weatherLongitude,
      markers: position && !this.data.hasBoundary ? [{ id: 1, latitude, longitude, title: plot.name, iconPath: '/assets/icons/plot-vertex.png', width: 24, height: 24 }] : [],
      mapAvailable: !!position || this.data.hasBoundary,
      mapPurposeHint: this.data.hasBoundary ? this.boundaryPurposeHint(position) : '',
      locationHint: locationUnverified ? '地块坐标基准未核验，请重新选择位置；原记录未改动' : plot.locationSource === 'device_location' ? '手机定位' + (available(plot.locationAccuracy) && Number(plot.locationAccuracy) >= 0 ? '约±' + plot.locationAccuracy + '米' : '，精度未记录') + '，可在编辑地块中校正' : plot.address || (hasLocation ? '已选位置' : '未填写地块位置'),
      logs, recentLogs: logs.slice(0, 3), history, weatherDays, ledger
    };
    this.setData(data);
    return true;
  },

  goSegment(segment) {
    if (!Object.values(deepLinks).includes(segment) || !this.render()) return;
    this.setData({ segment }, () => { if (wx.pageScrollTo) wx.pageScrollTo({ selector: '#plot-segment', duration: 200 }); });
  },
  link(e) {
    const view = e.currentTarget.dataset.view;
    if (view === 'advisor') {
      if (this.render()) advisorEntry.open({ sourcePage: 'plot-detail', plotId: this.plotId, seasonId: this.seasonId });
      return;
    }
    this.goSegment(view);
  },
  openSeason(id, tab) {
    const season = store.seasons.get(id);
    if (!season || season.plotId !== this.plotId || !auth.isAuthenticated()) return U.toast('种植季已变化，请返回核对');
    wx.navigateTo({ url: '/pages/season/season?id=' + encodeURIComponent(id) + (tab ? '&tab=' + tab + '&single=1' : '') });
  },
  openPast(e) { this.openSeason(e.currentTarget.dataset.id); },
  openCurrent() { if (this.render() && this.seasonId) this.openSeason(this.seasonId, 'overview'); },
  historyWeather() { this.setData({ weatherMode: 'log' }); this.goSegment('weather'); },
  setWeatherMode(e) { this.setData({ weatherMode: e.currentTarget.dataset.mode === 'log' ? 'log' : 'forecast' }); },
  toggleLog(e) { const id = e.currentTarget.dataset.id; this.setData({ openLog: this.data.openLog === id ? '' : id }); },
  editLog(e) {
    const log = store.logs.get(e.currentTarget.dataset.id);
    if (!auth.isAuthenticated() || !log || log.deletedAt || log.seasonId !== this.seasonId || !this.seasonId) return U.toast('农事记录已变化');
    wx.navigateTo({ url: '/pages/log-edit/log-edit?id=' + encodeURIComponent(log.id) });
  },
  record() {
    if (!this.render() || !this.seasonId) return U.toast('这块地暂无当前种植季');
    this.openLogForm('');
  },
  recordAt(e) {
    const date = e.detail.value;
    if (!this.render() || !this.seasonId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || U.fmtDate(U.parse(date)) !== date || date > U.today()) return U.toast('未找到有效种植季或日期');
    this.openLogForm('&date=' + encodeURIComponent(date));
  },
  openLogForm(query) { wx.navigateTo({ url: '/pages/log-edit/log-edit?seasonId=' + encodeURIComponent(this.seasonId) + query }); },
  addCost() {
    if (!this.render() || !this.seasonId) return U.toast('这块地暂无当前种植季');
    wx.navigateTo({ url: '/pages/cost-edit/cost-edit?seasonId=' + encodeURIComponent(this.seasonId) + '&allocationMode=season' });
  },
  openCost(e) {
    if (!this.render() || !this.seasonId) return;
    wx.navigateTo({ url: '/pages/cost-detail/cost-detail?id=' + encodeURIComponent(e.currentTarget.dataset.id) + '&range=' + encodeURIComponent(JSON.stringify({ filter: { seasonId: this.seasonId } })) });
  },
  editPlot() { if (this.render()) wx.navigateTo({ url: '/pages/plot-edit/plot-edit?id=' + encodeURIComponent(this.plotId) }); },
  newSeason() { if (this.render() && !this.seasonId) wx.navigateTo({ url: '/pages/season-new/season-new?plotId=' + encodeURIComponent(this.plotId) }); },
  mapError() { this.setData({ mapUnavailable: true }); },
  retryMap() { this.setData({ mapUnavailable: false }); },
  centerMap() {
    if (!this.data.mapAvailable) return this.editPlot();
    // Boundary center is a browsing aid only, not a plot/weather location.
    const center = this.data.hasBoundary ? this._boundaryCenter : mapPositionForPlot(store.plots.get(this.plotId));
    if (center) this.setData({ ...center, scale: 18, fitBoundary: this.data.hasBoundary });
  },
  zoom(e) {
    const delta = Number(e.currentTarget.dataset.delta);
    const apply = scale => this.setData({ scale: Math.min(20, Math.max(3, Number(scale) + delta)), fitBoundary: false });
    if (typeof wx.createMapContext !== 'function') return apply(this.data.scale);
    try {
      const context = wx.createMapContext('plot-map', this);
      if (!context || !context.getScale) return apply(this.data.scale);
      // include-points may have fitted a different level than data.scale; zoom from what is on screen.
      context.getScale({ success: result => apply(result.scale), fail: () => apply(this.data.scale) });
    } catch (error) { apply(this.data.scale); }
  },

  boundaryPurposeHint(position) {
    return '地图按边界居中，仅用于边界展示；' + (position ? '天气使用独立保存的地块代表点' : '地块代表点尚未定位或坐标基准待核验，不能以边界中心获取天气') + '，不会自动改写地块定位。';
  },

  restorePointMap(boundaryNotice = '') {
    const current = store.plots.get(this.plotId);
    const position = mapPositionForPlot(current);
    this._boundaryCenter = null;
    this.setData({ hasBoundary: false, mapAvailable: !!position, polygons: [], boundaryPoints: [], fitBoundary: false, boundaryError: false,
      boundaryNotice, mapPurposeHint: '', locationUnverified: positionNeedsVerification(current),
      ...(position || DEFAULT_VIEWPORT), scale: position ? 18 : DEFAULT_VIEWPORT.scale,
      markers: position ? [{ id: 1, ...position, title: current.name, iconPath: '/assets/icons/plot-vertex.png', width: 24, height: 24 }] : [] });
  },

  async loadBoundary() {
    if (!this.plotId) return;
    const session = auth.requireSession();
    const request = this._boundaryRequest = (this._boundaryRequest || 0) + 1;
    try {
      const result = await boundaryStore.read(session, this.plotId);
      auth.check(session);
      if (request !== this._boundaryRequest || !this.data.plot || this.data.plot.id !== this.plotId) return;
      if (!result.boundary) return this.restorePointMap();
      if (!['wgs84', 'gcj02'].includes(result.boundary.crs)) {
        return this.restorePointMap('边界坐标基准未核验，未叠加地图；请重新核验或重绘边界，原记录未改动。');
      }
      const points = mapPointsForBoundary(result.boundary);
      if (!points) return this.restorePointMap('边界坐标无效，未绘制；请重新核验边界，原记录未改动。');
      const center = points.reduce((sum, point) => ({ latitude: sum.latitude + point.latitude / points.length, longitude: sum.longitude + point.longitude / points.length }), { latitude: 0, longitude: 0 });
      this._boundaryCenter = center;
      // Start close enough to read field edges; the ◎ control offers the whole-boundary fit.
      this.setData({ hasBoundary: true, mapAvailable: true, boundaryError: false, boundaryNotice: '', boundaryPoints: points, fitBoundary: false, scale: 18, markers: [],
        ...center, mapPurposeHint: this.boundaryPurposeHint(mapPositionForPlot(store.plots.get(this.plotId))),
        polygons: [{ points, strokeColor: '#FFF4BB', strokeWidth: 3, fillColor: '#48825255' }] });
    } catch (error) {
      if (request === this._boundaryRequest) this.setData({ boundaryError: true });
    }
  },
  closeUnavailable() { wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/plots/plots' }) }); },
  selectHour(e) { const index = Number(e.currentTarget.dataset.index); if (this.data.hourly[index]) this.setData({ hourIndex: index, hour: this.data.hourly[index] }); },
  retryForecast() { if (this.render()) return this.loadForecast(true); },

  async loadForecast(force) {
    if (!this.data.hasLocation) {
      this._request = (this._request || 0) + 1;
      this._forecastKey = '';
      return this.setData({ wxError: '地块未定位；已保存的逐日记录仍可查看。', weatherMeta: '未定位', hourly: [], forecastDays: [], hour: null, current: null, forecastTime: '' });
    }
    const plot = store.plots.get(this.plotId);
    const session = auth.requireSession();
    const key = [session.openid, session.generation, 'QWeather', 'Asia/Shanghai', 'hourly', this.plotId, this.data.weatherLatitude, this.data.weatherLongitude, coordinateSystemForPlot(plot)].join(':');
    const pendingPosition = store.outbox().some(item => item.col === 'plots' && item.id === this.plotId) || store.business.pending().some(item => item.changes.some(change => change.collection === 'plots' && change.id === this.plotId && (!change.previous || Number(change.previous.lat) !== Number(change.next?.lat) || Number(change.previous.lng) !== Number(change.next?.lng))));
    if (pendingPosition) {
      this._request = (this._request || 0) + 1;
      this._forecastKey = '';
      return this.setData({ wxError: '地块位置正在更新，暂不使用旧位置的天气预报。', weatherMeta: '更新中', hourly: [], forecastDays: [], hour: null, current: null, forecastTime: '' });
    }
    if (!force && this._forecastKey === key && Date.now() - this._forecastAt < 900000) return;
    if (this._forecastKey !== key) this.setData({ hourly: [], forecastDays: [], hour: null, current: null, forecastTime: '' });
    const request = this._request = (this._request || 0) + 1;
    this.setData({ wxError: '正在获取地块预报…', weatherMeta: '获取中' });
    try {
      const { result } = await auth.call({ name: 'weatherForecast', data: { plotId: this.plotId, includeHourly: true, includeCurrent: true } });
      auth.check(session);
      const plot = store.plots.get(this.plotId);
      if (this._request !== request || !plot || Number(plot.lat) !== this.data.weatherLatitude || Number(plot.lng) !== this.data.weatherLongitude) return;
      if (!result || !result.ok) throw Object.assign(new Error('天气不可用'), { code: result && result.reason });
      const hourly = (result.hourly || []).map(hour => ({ ...hour, label: hour.time.slice(11, 16) }));
      const forecastDays = (result.days || []).slice(0, 7).map((day, index) => {
        const scene = weatherScene.scene({ weatherCode: day.weatherCode, isDay: true, windKmh: available(day.wind) ? day.wind * 3.6 : null });
        return { ...day, label: index === 0 ? '今天' : weekday(day.date), dateLabel: shortDate(day.date), condition: weatherScene.label({ weatherCode: day.weatherCode, isDay: true }, scene), prob: available(day.precipProbabilityPct) ? day.precipProbabilityPct : available(day.prob) ? day.prob : null };
      });
      const current = result.current ? { ...result.current, conditionLabel: weatherScene.label(result.current, weatherScene.scene(result.current)) } : null;
      const weatherMeta = current && available(current.temperatureC) ? current.temperatureC + '℃' : forecastDays[0] && available(forecastDays[0].tmax) ? forecastDays[0].tmax + '℃' : '缺测';
      this._forecastKey = key;
      this._forecastAt = Date.now();
      this.setData({ hourly, hourIndex: 0, hour: hourly[0] || null, forecastDays, current, weatherMeta, forecastTime: U.dt(result.fetchedAt), wxError: hourly.length ? '' : '逐时资料暂未返回，以下为已获取预报。' });
    } catch (error) {
      if (this._request !== request) return;
      this.setData({ weatherMeta: '重试', wxError: error.code === 'coordinate_unverified' ? '地块坐标基准未核验，请重新选择地块位置；已保存记录不受影响。' : ['plot_unavailable', 'nolocation'].includes(error.code) ? '未找到地块或定位，请先保存地块位置，其他记录不受影响。' : '预报刷新失败，可重试；不影响已保存的逐日记录。' });
    }
  }
});

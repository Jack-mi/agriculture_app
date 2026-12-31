// 参谋主页（Option C 全域常驻 AI 底座版）：
// 顶部分段胶囊 + 农场脉搏 3 药丸 + 首屏直出的全局统一对话流 + 深绿指挥底座
const startupTrace = require('../../utils/startup-trace.js');
startupTrace.mark('index.module_start');
const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const weather = require('../../utils/weather.js');
const homeWeather = require('../../utils/home-weather.js');
const homeInsight = require('../../utils/home-insight.js');
const weatherScene = require('../../utils/weather-scene.js');
const advisor = require('../../utils/advisor.js');
const sync = require('../../utils/sync.js');
const submsg = require('../../utils/submsg.js');
const auth = require('../../utils/auth.js');
const LM = require('../../utils/lunar.js');
const U = require('../../utils/util.js');
const C = require('../../utils/const.js');
const sample = require('../../utils/guest-sample.js');
const tutorial = require('../../utils/tutorial.js');
const ledgerRange = require('../../utils/ledger-range.js');
const homeSessions = require('../../utils/home-sessions.js');
const _rawHub = require('../../utils/advisor-hub.js') || {};
const advisorHub = Object.assign({
  MAIN_THREAD_KEY: 'global_advisor_stream',
  activeThreadKey: () => 'global_advisor_stream',
  setActiveThread() {}, startNewThread: () => 'global_advisor_stream',
  consumeFocusTarget: () => null, setPendingLedgerFilter() {},
  subscribe: () => () => {}
}, _rawHub);
startupTrace.mark('index.module_ready');

function buildHomeContext(threadKey, overrides) {
  const key = threadKey || advisorHub.activeThreadKey();
  return Object.assign({
    sourcePage: 'index',
    originScene: 'home',
    scopeType: 'allPlots',
    homeConversation: true,
    threadKey: key
  }, overrides || {});
}

function shortPlaceName(place) {
  const raw = String(place || '').trim();
  if (!raw || raw === '选择天气位置' || raw === '定位未成功' || raw === '正在解析位置' || raw === '已定位 · 点击重试') return '定位天气';
  const cleaned = raw.replace(/^.*?(?:省|自治区|市)/, '').replace(/(?:市|区|县|镇)$/, '').trim();
  const display = cleaned || raw;
  return display.length > 5 ? display.slice(0, 5) : display;
}

Page(tutorial.decorate({
  data: {
    showAI: true,
    todayText: '', week: '', hasPlots: false, growing: 0, online: true, wxLine: '', month: '0',
    v: null, showLater: false, tpls: [], loading: false, nick: '', lm: null, guest: true,
    weatherScene: 'clear', weatherTemp: '—', weatherCondition: '天气', weatherRange: '', weatherPlace: '选择天气位置', weatherPlaceShort: '定位天气', weatherTime: '', weatherNotice: '',
    advisorContext: buildHomeContext(),
    activeSessionKey: advisorHub.MAIN_THREAD_KEY,
    activeHomeIntent: '',
    homeHistoryOpen: false,
    homeHistoryGroups: [],
    homeScrollTop: 0,
    recent: [], homeTaskRows: [], homeTaskCount: 0, homeTaskExpanded: false,
    unpaidPayable: 0, unpaidPayableText: '0',
    sample, sampleOpen: false,
    money: {}, stock: {}, dueCount: 0, showWeek: false, weekShow: [], weekRest: 0,
    tutorialModel: { visible: false },
    homeInsight: null, homeInsightEvidenceOpen: false
  },

  onShareAppMessage() {
    return { title: '田祖记 · 种粮大户的农田电子账本', path: '/pages/index/index' };
  },
  onShareTimeline() {
    return { title: '田祖记 · 种粮大户的农田电子账本', path: '/pages/index/index' };
  },

  onShow() {
    if (wx.setNavigationBarTitle) wx.setNavigationBarTitle({ title: '田祖记' });
    const currentKey = advisorHub.activeThreadKey();
    if (currentKey !== this.data.activeSessionKey || !this.data.advisorContext || this.data.advisorContext.threadKey !== currentKey) {
      this.setData({ advisorContext: buildHomeContext(currentKey), activeSessionKey: currentKey });
    }
    if (!this._hubUnsub) {
      this._hubUnsub = advisorHub.subscribe(event => {
        if (!event) return;
        if (event.type === 'data_changed') this.render();
        else if (event.type === 'thread_changed' && event.payload && event.payload.threadKey) {
          const key = event.payload.threadKey;
          this.setData({ advisorContext: buildHomeContext(key), activeSessionKey: key });
        }
      });
    }
    this.render();
    homeWeather.start();
    if (!this._weatherSubscription) this._weatherSubscription = homeWeather.subscribe(value => {
      const fallback = auth.isAuthenticated() && !value.current ? homeWeather.storedFallback(store.seasons.growing(), store.plots.all(), (plotId, date) => store.weather.get(plotId, date), U.today()) : null;
      const current = value.current || fallback && fallback.current;
      const scene = weatherScene.scene(current);
      const source = fallback || value;
      const place = value.position && (value.position.name || value.position.address || (value.position.placeFailed ? '已定位 · 点击重试' : value.position.mode === 'auto' ? '正在解析位置' : value.position.mode === 'manual' ? '所选位置' : '已定位')) || (value.status === 'locationFailed' ? '定位未成功' : '选择天气位置');
      this.setData({
        wxLine: fallback ? fallback.line : value.line,
        weatherScene: scene,
        weatherPlace: place,
        weatherPlaceShort: shortPlaceName(place),
        weatherTemp: current && Number.isFinite(current.temperatureC) ? Math.round(current.temperatureC) + '°' : '—',
        weatherCondition: fallback ? '日均温' : weatherScene.label(current, scene),
        weatherRange: source.range || '',
        weatherTime: fallback ? '今日已存天气' : current && current.time ? current.time.slice(11, 16) + ' 更新' : '',
        weatherNotice: fallback || value.status === 'ready' ? '' : '点击重新获取'
      });
    });

    const focus = advisorHub.consumeFocusTarget();
    if (focus && focus.focusMsgId) {
      const panel = this.selectComponent('#home-advisor');
      if (panel && typeof panel.scrollToMessage === 'function') {
        setTimeout(() => panel.scrollToMessage(focus.focusMsgId), 80);
      }
    }

    if (!auth.isAuthenticated()) return;
    this.setData({ loading: true });
    weather.fillAllGrowing()
      .then(() => advisor.refreshAll())
      .then(() => { this.setData({ loading: false }); this.render(); })
      .catch(() => this.setData({ loading: false }));
  },

  onPullDownRefresh() {
    if (!auth.isAuthenticated()) { this.render(); wx.stopPullDownRefresh(); return; }
    weather.fillAllGrowing().then(() => advisor.refreshAll(true)).then(() => { this.render(); wx.stopPullDownRefresh(); }).catch(() => wx.stopPullDownRefresh());
  },

  render() {
    const renderTiming = startupTrace.span('home.render_cpu');
    const t = U.today();
    const growing = store.seasons.growing();
    const v = startupTrace.measure('home.advisor', () => advisor.today());
    const homeTasks = v.now.concat(v.week, v.later).map(task => {
      const record = store.tasks.get(task.id) || {}, date = record.dueStart || record.dueEnd || '';
      const dateLabel = record.dueEnd && record.dueEnd < t ? '已过期' : date === t ? '今天' : date === U.addDays(t, 1) ? '明天' : date ? U.cnDate(date) : '未定日期';
      const sourceLabel = record.source === 'user' ? '你安排的' : record.source === 'stage' ? '阶段参考' : task.src;
      return Object.assign({}, task, { seasonId: record.seasonId, plotId: record.plotId, sourceLabel, dateLabel, isToday: date === t });
    });
    const lm = startupTrace.measure('home.lunar', () => LM.info(t));
    const nick = (sync.profile().nickName || '').trim();
    const wxLine = homeWeather.state().line;
    const isGuest = !auth.isAuthenticated();
    const summary = startupTrace.measure('home.statistics', () => {
      const tpls = store.tags.templates().slice(0, 6).map(x => ({ id: x.id, name: x.name, icon: C.iconOf(x.sub, x.cat), color: C.catOf(x.cat).color, desc: stats.tplDesc(x) }));
      const ms = stats.monthSpend(t.slice(0, 7));
      const money = { income: ms.incomeText, expense: ms.totalText, net: ms.netText, netPos: ms.net >= 0, hasIncome: ms.income > 0, hasAny: ms.income > 0 || ms.total > 0 };
      const ss = stats.stockSummary();
      const lowItem = ss.items.filter(x => x.low)[0];
      const stock = lowItem ? { warn: true, text: lowItem.name + '只剩 ' + lowItem.onHandText + lowItem.unit + '，低于预警' } : { warn: false, count: ss.count };
      const bAlerts = stats.budgetAlerts();
      const budget = bAlerts.length ? { n: bAlerts.length, plotName: bAlerts[0].plotName, pct: bAlerts[0].pct, over: bAlerts[0].over, remainText: bAlerts[0].remainText } : null;
      const range = ledgerRange.normalize({ currentGrowing: true });
      const ledgerSummary = isGuest ? { payable: 0 } : ledgerRange.summary(range, ledgerRange.rows(range));
      return { tpls, ms, money, stock, dueCount: stats.recurringDue(t).length, budget, unpaidPayable: ledgerSummary.payable || 0 };
    });
    const { tpls, ms, money, stock, dueCount, budget, unpaidPayable } = summary;
    const recent = startupTrace.measure('home.recent', () => store.db().costs.filter(record => !record.deletedAt).map(record => ({ kind: 'cost', key: 'cost_' + record.id, id: record.id, date: record.date, title: record.sub || C.catOf(record.cat).name, amount: (store.dirOf(record) === 'in' ? '＋' : '−') + '¥' + store.allocTotal(record), updatedAt: record.updatedAt || record.createdAt || 0 }))
      .concat(store.db().logs.filter(record => !record.deletedAt).map(record => ({ kind: 'log', key: 'log_' + record.id, id: record.id, date: record.date, title: record.text || (record.ops || []).join('、') || '农事记录', amount: '', updatedAt: record.updatedAt || record.createdAt || 0 })))
      .sort((first, second) => String(second.date).localeCompare(String(first.date)) || second.updatedAt - first.updatedAt).slice(0, 5)
    );
    const hasPlots = store.plots.all().length > 0;
    const briefing = homeInsight.build({
      guest: isGuest, sample, hasPlots, seasons: growing, plots: store.plots.all(), stages: v.stages, tasks: homeTasks, today: t,
      forecastOf: plotId => advisor.forecastOf(plotId, store.plots.get(plotId)), observedOf: (plotId, date) => store.weather.get(plotId, date)
    });
    startupTrace.mark('home.data_ready');
    this.setData({
      todayText: U.cnDate(t), week: U.weekday(t), hasPlots, growing: growing.length,
      online: (getApp() && getApp().globalData && getApp().globalData.online) !== false, wxLine, month: ms.totalText,
      nick, lm, guest: isGuest, v, tpls, money, stock, dueCount, budget, recent,
      homeTaskCount: homeTasks.length,
      homeTaskRows: this.data.homeTaskExpanded ? homeTasks : homeTasks.slice(0, 3),
      unpaidPayable,
      unpaidPayableText: U.money(unpaidPayable),
      subAsk: submsg.shouldShowBanner(store.plots.all().length > 0, t),
      weekShow: v.week.slice(0, this.data.showWeek ? 99 : 3), weekRest: Math.max(0, v.week.length - 3),
      nextText: v.nextTask ? v.nextTask.plot + ' ' + v.nextTask.title : '',
      nextDue: v.nextTask ? v.nextTask.due : '',
      homeInsight: briefing
    }, () => { startupTrace.mark('home.setData_callback'); this.maybeStartTutorial(); });
    renderTiming.end();
  },

  onPulseWeather() {
    if (this.data.weatherPlaceShort === '定位天气') return this.weatherPosition();
    const panel = this.selectComponent('#home-advisor');
    if (!auth.isAuthenticated()) {
      if (panel && typeof panel.tapDockIntent === 'function') panel.tapDockIntent({ currentTarget: { dataset: { t: '今天适合下地干啥' } } });
      return;
    }
    if (panel && typeof panel.send === 'function') panel.send('今天适合下地干啥', 'manual');
  },
  onPulseTodos() {
    if (wx.switchTab) wx.switchTab({ url: '/pages/plots/plots' });
  },
  onPulsePayable() {
    if (auth.isAuthenticated()) advisorHub.setPendingLedgerFilter({ onlyDebt: true });
    if (wx.switchTab) wx.switchTab({ url: '/pages/ledger/ledger' });
  },
  onProgressPillOpen(e) {
    const detail = (e && e.detail) || {};
    if (detail.threadKey) {
      advisorHub.setActiveThread(detail.threadKey);
      this.setData({ advisorContext: buildHomeContext(detail.threadKey), activeSessionKey: detail.threadKey });
    }
    const panel = this.selectComponent('#home-advisor');
    if (panel && detail.reqId && typeof panel.scrollToMessage === 'function') panel.scrollToMessage('ai:' + detail.reqId);
  },
  onDockDataChanged() { this.render(); },

  toggleLater() { this.setData({ showLater: !this.data.showLater }); },
  toggleHomeTasks() { this.setData({ homeTaskExpanded: !this.data.homeTaskExpanded }); this.render(); },
  askSubs() {
    const snapshot = auth.requireSession();
    submsg.ask(null, U.today()).then(r => {
      auth.check(snapshot);
      U.toast(submsg.feedback(r));
      this.render();
    }).catch(error => { if (error.code !== 'account_changed') U.toast('请先登录后开启提醒'); });
  },
  toggleWeek() {
    const open = !this.data.showWeek;
    this.setData({ showWeek: open, weekShow: open ? this.data.v.week : this.data.v.week.slice(0, 3) });
  },
  goTask(e) { wx.navigateTo({ url: '/pages/task/task?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  goAlert(e) { wx.navigateTo({ url: '/pages/alert/alert?key=' + encodeURIComponent(e.currentTarget.dataset.key) }); },
  goSeason(e) { wx.navigateTo({ url: '/pages/season/season?id=' + e.currentTarget.dataset.id + '&tab=advisor' }); },
  pickSeason(cb) {
    const g = store.seasons.growing();
    if (!g.length) return U.toast('先开一季');
    if (g.length === 1) return cb(g[0].id);
    const pick = offset => wx.showActionSheet({ itemList: g.slice(offset, offset + 5).map(s => (store.plots.get(s.plotId) || {}).name + ' · ' + C.cropOf(s.crop).name).concat(offset + 5 < g.length ? ['更多种植季'] : []), success: result => result.tapIndex === 5 ? pick(offset + 5) : cb(g[offset + result.tapIndex].id) });
    pick(0);
  },
  addCost() { this.pickSeason(id => wx.navigateTo({ url: '/pages/cost-edit/cost-edit?seasonId=' + id })); },
  addLog() { this.pickSeason(id => wx.navigateTo({ url: '/pages/log-edit/log-edit?seasonId=' + id })); },
  homeCapability(e) {
    const intent = e.currentTarget.dataset.intent;
    if (!['photo', 'log', 'cost', 'ask', 'plotAdd', 'advisor'].includes(intent)) return;
    if (!auth.isAuthenticated()) {
      if (intent === 'plotAdd' || intent === 'advisor') return auth.requestLogin('pages/index/index');
      this.setData({ activeHomeIntent: intent });
      const panel = this.selectComponent('#home-advisor');
      if (panel && typeof panel.openHomeIntent === 'function') panel.openHomeIntent(intent);
      return;
    }
    const sessionIntent = intent === 'plotAdd' ? 'plot' : intent === 'advisor' ? 'ask' : intent;
    const nextContext = buildHomeContext(advisorHub.activeThreadKey(), { sessionIntent });
    this.setData({ advisorContext: nextContext, activeSessionKey: nextContext.threadKey, activeHomeIntent: sessionIntent });
    const panel = this.selectComponent('#home-advisor');
    if (panel && typeof panel.switchAndOpenIntent === 'function') panel.switchAndOpenIntent(nextContext, intent);
    else if (panel) panel.openHomeIntent(intent);
  },
  onAdvisorScrollAnchor() {},
  onAdvisorSessionChange(e) {
    if (e && e.detail && e.detail.action === 'reset') this.startFreshHomeSession();
  },
  openHomeHistory() {
    if (!auth.isAuthenticated()) {
      this.setData({ homeHistoryOpen: true, homeHistoryGroups: homeSessions.guestHistoryGroups() });
      return;
    }
    this.setData({ homeHistoryOpen: true });
  },
  closeHomeHistory() { this.setData({ homeHistoryOpen: false }); },
  noopTap() {},
  selectHomeHistorySession(e) {
    const detail = (e && e.detail) || {};
    const key = detail.key || (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key);
    if (!key) return;
    if (!auth.isAuthenticated()) {
      this.setData({ homeHistoryOpen: false, activeSessionKey: key });
      const panel = this.selectComponent('#home-advisor');
      if (panel && typeof panel.showGuestPreview === 'function') panel.showGuestPreview(key);
      return;
    }
    const item = detail.item || {};
    advisorHub.setActiveThread(key);
    const nextContext = buildHomeContext(key, Object.assign({}, item.context || {}, { threadKey: key, sessionIntent: item.intent, sessionTitle: item.title }));
    this.setData({ homeHistoryOpen: false, advisorContext: nextContext, activeSessionKey: key, activeHomeIntent: '' });
  },
  startFreshHomeSession() {
    if (!auth.isAuthenticated()) {
      this.setData({ homeHistoryOpen: false, activeHomeIntent: '' });
      return;
    }
    const key = advisorHub.startNewThread('ask');
    const nextContext = buildHomeContext(key);
    this.setData({ homeHistoryOpen: false, advisorContext: nextContext, activeSessionKey: key, activeHomeIntent: '' });
  },
  goAdvisorMemory() {
    this.setData({ homeHistoryOpen: false });
    if (!auth.isAuthenticated()) return auth.requestLogin('pages/advisor-settings/advisor-settings');
    wx.navigateTo({ url: '/pages/advisor-settings/advisor-settings' });
  },
  toggleHomeInsight() { this.setData({ homeInsightEvidenceOpen: !this.data.homeInsightEvidenceOpen }); },
  homeInsightFollow() {
    const prompt = this.data.homeInsight && this.data.homeInsight.followUp;
    if (!prompt) return;
    if (!auth.isAuthenticated()) return auth.requestLogin('pages/index/index');
    const panel = this.selectComponent('#home-advisor');
    if (panel && typeof panel.openHomeIntent === 'function') panel.openHomeIntent('advisor', { prompt });
    else if (panel && typeof panel.send === 'function') panel.send(prompt, 'manual');
  },
  homeInsightPrimary() {
    const briefing = this.data.homeInsight;
    if (!briefing) return;
    if (briefing.primaryKind === 'task' && briefing.taskId) return wx.navigateTo({ url: '/pages/task/task?id=' + encodeURIComponent(briefing.taskId) });
    if (briefing.primaryKind === 'addPlot') return this.addPlot();
    if (briefing.primaryKind === 'newSeason') return this.newSeason();
    if (briefing.primaryKind === 'start') return this.startMine();
    return this.homeInsightFollow();
  },
  talk() {
    const context = Object.assign({}, this.data.advisorContext, { returnState: { scrollTop: this._homeScrollTop || 0 } });
    wx.navigateTo({
      url: '/pages/chat/chat?context=' + encodeURIComponent(JSON.stringify(context)),
      events: { advisorScope: context => this.setData({ advisorContext: context }) }
    });
  },
  onHomeScroll(e) { this._homeScrollTop = e.detail.scrollTop; },
  onHomeContextScroll(e) { this._homeScrollTop = e && e.detail ? e.detail.scrollTop : 0; },
  weatherPosition() { homeWeather.options(); },
  onUnload() {
    if (this._weatherSubscription) this._weatherSubscription();
    if (this._hubUnsub) { this._hubUnsub(); this._hubUnsub = null; }
  },
  onHide() { this.setData({ homeScrollTop: this._homeScrollTop || 0 }); },
  goRecent(e) { const kind = e.currentTarget.dataset.kind; const route = kind === 'cost' ? 'cost-edit' : 'log-edit'; wx.navigateTo({ url: '/pages/' + route + '/' + route + '?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  useTpl(e) {
    const g = store.seasons.growing();
    if (!g.length) return U.toast('先开一季再记账');
    wx.navigateTo({ url: '/pages/cost-edit/cost-edit?seasonId=' + g[0].id + '&tpl=' + e.currentTarget.dataset.id });
  },
  goStock() { wx.navigateTo({ url: '/subpackages/finance/stock/stock' }); },
  goReport() { wx.navigateTo({ url: '/subpackages/finance/report/report' }); },
  goBudget() { wx.navigateTo({ url: '/subpackages/finance/budget/budget' }); },
  goDue() { wx.navigateTo({ url: '/subpackages/finance/recurring/recurring?due=1' }); },
  openGuide() { wx.navigateTo({ url: '/subpackages/guide/guide' }); },
  addPlot() { wx.navigateTo({ url: '/subpackages/plot/boundary' }); },
  peekSample() { this.setData({ sampleOpen: !this.data.sampleOpen }); },
  startMine() { auth.requestLogin('subpackages/plot/boundary'); },
  newSeason() { wx.navigateTo({ url: '/pages/season-new/season-new' }); }
}, 'pages/index/index', true));

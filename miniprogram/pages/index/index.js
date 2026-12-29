// 今天：农历卷首（称呼问候 + 大农历日 + 节气/物候/农谚）· 节气轴 · 天气与预警 · 待办 · 生育期小卡 · 记录入口
// 有事是待办清单；没事写明「今天地里没有要紧的事」+ 下一件预告 + 最近记的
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
const chatlog = require('../../utils/chatlog.js');
const homeSessions = require('../../utils/home-sessions.js');
startupTrace.mark('index.module_ready');

function initialHomeContext() {
  return typeof homeSessions.createSessionContext === 'function'
    ? homeSessions.createSessionContext('ask', { blankHome: true })
    : { sourcePage: 'index', scopeType: 'allPlots', homeConversation: true, threadKey: 'home-advisor', blankHome: true };
}

Page(tutorial.decorate({
  // showAI：参谋入口前端总开关（true=正常展示首页参谋能力与语音底栏）
  data: { showAI: true, todayText: '', week: '', hasPlots: false, growing: 0, online: true, wxLine: '', month: '0', v: null, showLater: false, tpls: [], loading: false,
    nick: '', lm: null, advisorContext: initialHomeContext(), activeSessionKey: '', activeHomeIntent: '', activeBgTask: null, homeContextScrollTop: 0, homeHistoryOpen: false, homeHistoryGroups: [], historyTopInset: 24, homeScrollTop: 0, recent: [], homeTaskRows: [], homeTaskCount: 0, homeTaskExpanded: false, sample, sampleOpen: false,
    money: {}, stock: {}, dueCount: 0, showWeek: false, weekShow: [], weekRest: 0, tutorialModel: { visible: false }, homeInsight: null, homeInsightEvidenceOpen: false },

  onShareAppMessage() {
    return { title: '田祖记 · 种粮大户的农田电子账本', path: '/pages/index/index' };
  },
  onShareTimeline() {
    return { title: '田祖记 · 种粮大户的农田电子账本', path: '/pages/index/index' };
  },

  onShow() {
    if (wx.setNavigationBarTitle) wx.setNavigationBarTitle({ title: '田祖记' });
    const win = wx.getWindowInfo ? wx.getWindowInfo() : typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : { statusBarHeight: 20 };
    const menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
    const topInset = menu && menu.bottom ? menu.bottom + 8 : ((win && win.statusBarHeight) || 20) + 48;
    if (this.data.historyTopInset !== topInset) {
      this.setData({ historyTopInset: topInset });
    }
    this.render();
    homeWeather.start();
    if (!this._weatherSubscription) this._weatherSubscription = homeWeather.subscribe(value => {
      const fallback = auth.isAuthenticated() && !value.current ? homeWeather.storedFallback(store.seasons.growing(), store.plots.all(), (plotId, date) => store.weather.get(plotId, date), U.today()) : null;
      const current = value.current || fallback && fallback.current;
      const scene = weatherScene.scene(current);
      const source = fallback || value;
      // 定位和地名是两件事：坐标拿到了就是定位成功，只是没查出行政区名时显示「已定位」，不能说成定位失败
      const place = value.position && (value.position.name || value.position.address || (value.position.placeFailed ? '已定位 · 点击重试' : value.position.mode === 'auto' ? '正在解析位置' : value.position.mode === 'manual' ? '所选位置' : '已定位')) || (value.status === 'locationFailed' ? '定位未成功' : '选择天气位置');
      this.setData({ wxLine: fallback ? fallback.line : value.line, weatherScene: scene, weatherPlace: place, weatherTemp: current && Number.isFinite(current.temperatureC) ? Math.round(current.temperatureC) + '°' : '—', weatherCondition: fallback ? '日均温' : weatherScene.label(current, scene), weatherRange: source.range || '', weatherTime: fallback ? '今日已存天气' : current && current.time ? current.time.slice(11, 16) + ' 更新' : '', weatherNotice: fallback || value.status === 'ready' ? '' : '点击重新获取' });
    });
    if (!auth.isAuthenticated()) { this.setData({ activeBgTask: null }); this.stopBgTaskPoll(); return; }
    this.syncActiveBgTask();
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
    // 农历卷首：大农历日 + 节气倒计时/物候 + 农谚
    const lm = startupTrace.measure('home.lunar', () => LM.info(t));
    const nick = (sync.profile().nickName || '').trim();
    const wxLine = homeWeather.state().line;
    const summary = startupTrace.measure('home.statistics', () => {
      const tpls = store.tags.templates().slice(0, 6).map(x => ({ id: x.id, name: x.name, icon: C.iconOf(x.sub, x.cat), color: C.catOf(x.cat).color, desc: stats.tplDesc(x) }));
      const ms = stats.monthSpend(t.slice(0, 7));
      const money = { income: ms.incomeText, expense: ms.totalText, net: ms.netText, netPos: ms.net >= 0, hasIncome: ms.income > 0, hasAny: ms.income > 0 || ms.total > 0 };
      const ss = stats.stockSummary();
      const lowItem = ss.items.filter(x => x.low)[0];
      const stock = lowItem ? { warn: true, text: lowItem.name + '只剩 ' + lowItem.onHandText + lowItem.unit + '，低于预警' } : { warn: false, count: ss.count };
      const bAlerts = stats.budgetAlerts();
      const budget = bAlerts.length ? { n: bAlerts.length, plotName: bAlerts[0].plotName, pct: bAlerts[0].pct, over: bAlerts[0].over, remainText: bAlerts[0].remainText } : null;
      const briefs = growing.map(s => {
        const b = stats.seasonBrief(s);
        return { id: s.id, plotName: b.plotName, crop: b.crop, dayN: b.dayN, area: b.area, cost: b.costText, income: b.incomeText, net: b.netText, netPos: b.net >= 0, hasIncome: b.hasIncome, perMu: b.perMuText, cls: b.cropCls, icon: b.cropIcon };
      });
      return { tpls, ms, money, stock, dueCount: stats.recurringDue(t).length, budget, briefs };
    });
    const { tpls, ms, money, stock, dueCount, budget, briefs } = summary;
    const recent = startupTrace.measure('home.recent', () => store.db().costs.filter(record => !record.deletedAt).map(record => ({ kind: 'cost', key: 'cost_' + record.id, id: record.id, date: record.date, title: record.sub || C.catOf(record.cat).name, amount: (store.dirOf(record) === 'in' ? '＋' : '−') + '¥' + store.allocTotal(record), updatedAt: record.updatedAt || record.createdAt || 0 }))
      .concat(store.db().logs.filter(record => !record.deletedAt).map(record => ({ kind: 'log', key: 'log_' + record.id, id: record.id, date: record.date, title: record.text || (record.ops || []).join('、') || '农事记录', amount: '', updatedAt: record.updatedAt || record.createdAt || 0 })))
      .sort((first, second) => String(second.date).localeCompare(String(first.date)) || second.updatedAt - first.updatedAt).slice(0, 5)
      );
    const hasPlots = store.plots.all().length > 0;
    const briefing = homeInsight.build({
      guest: !auth.isAuthenticated(), sample, hasPlots, seasons: growing, plots: store.plots.all(), stages: v.stages, tasks: homeTasks, today: t,
      forecastOf: plotId => advisor.forecastOf(plotId, store.plots.get(plotId)), observedOf: (plotId, date) => store.weather.get(plotId, date)
    });
    startupTrace.mark('home.data_ready');
    this.setData({
      todayText: U.cnDate(t), week: U.weekday(t), hasPlots, growing: growing.length,
      online: getApp().globalData.online, wxLine, month: ms.totalText,
      nick, lm,
      guest: !auth.isAuthenticated(),
      v, tpls, money, stock, dueCount, briefs, budget, recent, homeTaskCount: homeTasks.length, homeTaskRows: this.data.homeTaskExpanded ? homeTasks : homeTasks.slice(0, 3),
      subAsk: submsg.shouldShowBanner(store.plots.all().length > 0, t),
      weekShow: v.week.slice(0, this.data.showWeek ? 99 : 3), weekRest: Math.max(0, v.week.length - 3),
      nextText: v.nextTask ? v.nextTask.plot + ' ' + v.nextTask.title : '',
      nextDue: v.nextTask ? v.nextTask.due : '',
      homeInsight: briefing
    }, () => { startupTrace.mark('home.setData_callback'); this.maybeStartTutorial(); });
    renderTiming.end();
    const tabBadge = v.count ? String(v.count) : '';
    if (this._tabBadge !== tabBadge) {
      this._tabBadge = tabBadge;
      if (wx.setTabBarBadge) tabBadge ? wx.setTabBarBadge({ index: 0, text: tabBadge }) : wx.removeTabBarBadge({ index: 0 });
    }
  },

  toggleLater() { this.setData({ showLater: !this.data.showLater }); },
  toggleHomeTasks() { this.setData({ homeTaskExpanded: !this.data.homeTaskExpanded }); this.render(); },
  // 开启订阅消息横幅：天气/灾害预警/任务提醒，一次面板补三类（用户点击触发，符合微信要求）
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
      // 游客先浏览体验首页 4 大能力卡片与示例预览，不强制跳转登录；仅「新增地块」等写操作引导登录
      if (intent === 'plotAdd' || intent === 'advisor') return auth.requestLogin('pages/index/index');
      this.setData({ activeHomeIntent: intent });
      const panel = this.selectComponent('#home-advisor');
      if (panel && typeof panel.openHomeIntent === 'function') panel.openHomeIntent(intent);
      this.onAdvisorScrollAnchor();
      return;
    }
    const sessionIntent = intent === 'plotAdd' ? 'plot' : intent === 'advisor' ? 'ask' : intent;
    const nextContext = homeSessions.createSessionContext(sessionIntent);
    this.setData({ advisorContext: nextContext, activeSessionKey: nextContext.threadKey, activeHomeIntent: sessionIntent });
    const panel = this.selectComponent('#home-advisor');
    if (panel && typeof panel.switchAndOpenIntent === 'function') panel.switchAndOpenIntent(nextContext, intent);
    else if (panel) panel.openHomeIntent(intent);
  },
  onHomeContextScroll(e) { this._homeContextScrollTop = (e && e.detail && e.detail.scrollTop) || 0; },
  onAdvisorScrollAnchor() {
    if (typeof wx.createSelectorQuery !== 'function') return;
    const scrollToWork = () => {
      const query = wx.createSelectorQuery().in(this);
      query.select('#home-context-scroll').boundingClientRect();
      query.select('#home-context-scroll').scrollOffset();
      query.select('#home-advisor').boundingClientRect();
      query.exec(res => {
        const container = res && res[0];
        const offset = res && res[1];
        const advisorRect = res && res[2];
        if (!container || !advisorRect) return;
        const currentTop = (offset && Number.isFinite(offset.scrollTop)) ? offset.scrollTop : (this._homeContextScrollTop || 0);
        const targetTop = Math.max(0, Math.round(currentTop + (advisorRect.top - container.top) - 16));
        this.setData({ homeContextScrollTop: targetTop });
      });
    };
    setTimeout(scrollToWork, 60);
  },
  onAdvisorSessionChange(e) {
    if (e && e.detail && e.detail.action === 'reset') this.startFreshHomeSession();
  },
  openHomeHistory() {
    if (!auth.isAuthenticated()) {
      const demoGroups = [{
        label: '示例记录（登录后保存你的记录）',
        items: [
          { key: 'guest-sample-ask', icon: '/assets/icons/message_green.svg', title: '示例 · 东地小麦浇水建议', timeLabel: '示例', badge: '预览' },
          { key: 'guest-sample-cost', icon: '/assets/icons/home_cost.svg', title: '示例 · 买种子 ¥1,280', timeLabel: '示例', badge: '预览' }
        ]
      }];
      this._homeHistoryList = demoGroups[0].items;
      this.setData({ homeHistoryOpen: true, homeHistoryGroups: demoGroups });
      return;
    }
    const local = chatlog.listLocalThreads();
    const initial = homeSessions.mergeAndGroupThreads(local, []);
    this.setData({ homeHistoryOpen: true, homeHistoryGroups: initial.groups });
    this._homeHistoryList = initial.flat;
    chatlog.call('getThreads', { limit: 30 }).then(page => {
      if (!this.data.homeHistoryOpen) return;
      const merged = homeSessions.mergeAndGroupThreads(chatlog.listLocalThreads(), (page && page.items) || []);
      this._homeHistoryList = merged.flat;
      this.setData({ homeHistoryGroups: merged.groups });
    }).catch(() => {});
  },
  closeHomeHistory() { this.setData({ homeHistoryOpen: false }); },
  noopTap() {},
  selectHomeHistorySession(e) {
    const key = e.currentTarget.dataset.key;
    if (!auth.isAuthenticated()) {
      this.setData({ homeHistoryOpen: false, activeSessionKey: key });
      const panel = this.selectComponent('#home-advisor');
      if (panel && typeof panel.showGuestPreview === 'function') panel.showGuestPreview(key);
      this.onAdvisorScrollAnchor();
      return;
    }
    const item = (this._homeHistoryList || []).find(row => row.key === key);
    if (!item) return;
    const nextContext = Object.assign({ sourcePage: 'index', scopeType: 'allPlots', homeConversation: true }, item.context || {}, { threadKey: item.key, sessionIntent: item.intent, sessionTitle: item.title });
    this.setData({ homeHistoryOpen: false, advisorContext: nextContext, activeSessionKey: item.key, activeHomeIntent: '' });
    this.onAdvisorScrollAnchor();
  },
  startFreshHomeSession() {
    if (!auth.isAuthenticated()) {
      this.setData({ homeHistoryOpen: false, activeHomeIntent: '', homeContextScrollTop: 0 });
      return;
    }
    const nextContext = initialHomeContext();
    this.setData({ homeHistoryOpen: false, advisorContext: nextContext, activeSessionKey: nextContext.threadKey, activeHomeIntent: '', homeContextScrollTop: 0 });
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
    const nextContext = homeSessions.createSessionContext('ask', { sessionTitle: homeSessions.cleanTitle(prompt, 'ask') });
    this.setData({ advisorContext: nextContext, activeSessionKey: nextContext.threadKey, activeHomeIntent: 'ask' });
    const panel = this.selectComponent('#home-advisor');
    if (panel && typeof panel.switchAndOpenIntent === 'function') panel.switchAndOpenIntent(nextContext, 'advisor', { prompt, sendNow: true });
    else if (panel) panel.openHomeIntent('advisor', { prompt, sendNow: true });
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
  weatherPosition() { homeWeather.options(); },
  stopBgTaskPoll() {
    if (this._bgTaskTimer) { clearInterval(this._bgTaskTimer); this._bgTaskTimer = null; }
  },
  syncActiveBgTask() {
    this.stopBgTaskPoll();
    if (!auth.isAuthenticated()) { if (this.data.activeBgTask) this.setData({ activeBgTask: null }); return; }
    const openid = wx.getStorageSync('guyuji_openid') || '';
    const task = typeof homeSessions.loadActiveTask === 'function' ? homeSessions.loadActiveTask(openid) : null;
    if (!task || task.threadKey === this.data.activeSessionKey) {
      if (this.data.activeBgTask) this.setData({ activeBgTask: null });
      return;
    }
    const refresh = () => {
      if (!auth.isAuthenticated() || wx.getStorageSync('guyuji_openid') !== openid) { this.stopBgTaskPoll(); return; }
      chatlog.call('getRequest', { reqId: task.reqId }).then(res => {
        if (wx.getStorageSync('guyuji_openid') !== openid) return;
        const req = res && res.request;
        if (!req) {
          this.stopBgTaskPoll();
          homeSessions.clearActiveTask(openid, task.reqId);
          this.setData({ activeBgTask: null });
          return;
        }
        if (req.status === 'succeeded') {
          this.stopBgTaskPoll();
          homeSessions.saveActiveTask(openid, { ...task, status: 'succeeded' });
          this.setData({ activeBgTask: { ...task, status: 'succeeded' } });
        } else if (req.status === 'running') {
          this.setData({ activeBgTask: { ...task, status: 'running' } });
        } else {
          this.stopBgTaskPoll();
          homeSessions.clearActiveTask(openid, task.reqId);
          this.setData({ activeBgTask: null });
        }
      }).catch(() => {});
    };
    this.setData({ activeBgTask: task });
    refresh();
    if (task.status === 'running') {
      this._bgTaskTimer = setInterval(refresh, 4000);
      if (this._bgTaskTimer && this._bgTaskTimer.unref) this._bgTaskTimer.unref();
    }
  },
  openActiveBgTask() {
    const task = this.data.activeBgTask;
    if (!task || !auth.isAuthenticated()) return;
    const openid = wx.getStorageSync('guyuji_openid') || '';
    this.stopBgTaskPoll();
    homeSessions.clearActiveTask(openid, task.reqId);
    const nextContext = { sourcePage: 'index', scopeType: 'allPlots', homeConversation: true, threadKey: task.threadKey, sessionIntent: task.intent || 'ask', sessionTitle: task.title || '' };
    this.setData({ activeBgTask: null, advisorContext: nextContext, activeSessionKey: task.threadKey, activeHomeIntent: '' });
    this.onAdvisorScrollAnchor();
  },
  dismissActiveBgTask() {
    const task = this.data.activeBgTask;
    this.stopBgTaskPoll();
    if (task && auth.isAuthenticated()) homeSessions.clearActiveTask(wx.getStorageSync('guyuji_openid') || '', task.reqId);
    this.setData({ activeBgTask: null });
  },
  onUnload() { this.stopBgTaskPoll(); if (this._weatherSubscription) this._weatherSubscription(); },
  onHide() { this.stopBgTaskPoll(); this.setData({ homeScrollTop: this._homeScrollTop || 0 }); },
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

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
startupTrace.mark('index.module_ready');

Page({
  // showAI：参谋入口前端总开关（true=正常展示跟参谋说卡片；曾按 2026-10-08 要求临时隐藏）
  data: { showAI: true, todayText: '', week: '', hasPlots: false, growing: 0, online: true, wxLine: '', month: '0', v: null, showLater: false, tpls: [], loading: false,
    nick: '', lm: null, advisorContext: { sourcePage: 'index', scopeType: 'allPlots', homeConversation: true, threadKey: 'home-advisor' }, homeScrollTop: 0, recent: [], homeTaskRows: [], homeTaskCount: 0, homeTaskExpanded: false, sample, sampleOpen: false, homeNav: { paddingTop: 20, height: 64, side: 24 },
    money: {}, stock: {}, dueCount: 0, showWeek: false, weekShow: [], weekRest: 0, tutorialPreview: false, tutorialModel: { visible: false }, homeInsight: null, homeInsightEvidenceOpen: false },

  onShareAppMessage() {
    return { title: '田祖记 · 种粮大户的农田电子账本', path: '/pages/index/index' };
  },
  onShareTimeline() {
    return { title: '田祖记 · 种粮大户的农田电子账本', path: '/pages/index/index' };
  },

  onShow() {
    if (wx.setNavigationBarTitle) wx.setNavigationBarTitle({ title: '田祖记：种粮大户的 AI 参谋' });
    if (!this._homeNavMeasured) {
      this._homeNavMeasured = true;
      const info = wx.getWindowInfo ? wx.getWindowInfo() : typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : { windowWidth: 375, statusBarHeight: 20 };
      const menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
      const paddingTop = info.statusBarHeight || 20;
      const height = menu ? menu.top + menu.height + 8 : paddingTop + 44;
      const side = menu ? Math.max(16, info.windowWidth - menu.left + 8) : 24;
      this.setData({ homeNav: { paddingTop, height, side } });
    }
    this.render();
    homeWeather.start();
    if (!this._weatherSubscription) this._weatherSubscription = homeWeather.subscribe(value => {
      const current = value.current;
      const scene = weatherScene.scene(current);
      const place = value.position && (value.position.name || value.position.address || (value.status === 'locationFailed' ? '定位未成功' : '当前位置')) || (value.status === 'locationFailed' ? '定位未成功' : '选择天气位置');
      this.setData({ wxLine: value.line, weatherScene: scene, weatherPlace: place, weatherTemp: current && Number.isFinite(current.temperatureC) ? Math.round(current.temperatureC) + '°' : '—', weatherCondition: weatherScene.label(current, scene), weatherRange: value.range || '', weatherTime: current && current.time ? current.time.slice(11, 16) + ' 更新' : '', weatherNotice: value.status === 'ready' ? '' : '点击重新获取' });
    });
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
    const pendingRecords = store.outbox();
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
    if (intent === 'plots') return wx.switchTab({ url: '/pages/plots/plots' });
    if (intent === 'cost') return wx.switchTab({ url: '/pages/ledger/ledger' });
    if (!['advisor', 'log'].includes(intent)) return;
    if (!auth.isAuthenticated()) return auth.requestLogin('pages/index/index');
    const panel = this.selectComponent('#home-advisor');
    if (panel) panel.openHomeIntent(intent);
  },
  toggleHomeInsight() { this.setData({ homeInsightEvidenceOpen: !this.data.homeInsightEvidenceOpen }); },
  homeInsightFollow() {
    const prompt = this.data.homeInsight && this.data.homeInsight.followUp;
    if (!prompt) return;
    if (!auth.isAuthenticated()) return auth.requestLogin('pages/index/index');
    const panel = this.selectComponent('#home-advisor');
    if (panel) panel.openHomeIntent('advisor', { prompt });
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
  onHomeKeyboard(e) { this.setData({ homeKeyboard: e.detail.height || 0 }); },
  talk() {
    const context = Object.assign({}, this.data.advisorContext, { returnState: { scrollTop: this._homeScrollTop || 0 } });
    wx.navigateTo({
      url: '/pages/chat/chat?context=' + encodeURIComponent(JSON.stringify(context)),
      events: { advisorScope: context => this.setData({ advisorContext: context }) }
    });
  },
  onHomeScroll(e) { this._homeScrollTop = e.detail.scrollTop; },
  weatherPosition() { homeWeather.options(); },
  onUnload() { this.closeTutorial(); if (this._weatherSubscription) this._weatherSubscription(); },
  onHide() { this.closeTutorial(); this.setData({ homeScrollTop: this._homeScrollTop || 0 }); },
  goRecent(e) { const kind = e.currentTarget.dataset.kind; const route = kind === 'cost' ? 'cost-detail' : 'log-edit'; wx.navigateTo({ url: '/pages/' + route + '/' + route + '?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  useTpl(e) {
    const g = store.seasons.growing();
    if (!g.length) return U.toast('先开一季再记账');
    wx.navigateTo({ url: '/pages/cost-edit/cost-edit?seasonId=' + g[0].id + '&tpl=' + e.currentTarget.dataset.id });
  },
  goTpl() { wx.navigateTo({ url: '/pages/tags/tags?tab=tpl' }); },
  goStock() { wx.navigateTo({ url: '/pages/stock/stock' }); },
  goReport() { wx.navigateTo({ url: '/pages/report/report' }); },
  goBudget() { wx.navigateTo({ url: '/pages/budget/budget' }); },
  goDue() { wx.navigateTo({ url: '/pages/recurring/recurring?due=1' }); },
  openGuide() { wx.navigateTo({ url: '/pages/guide/guide' }); },
  addPlot() { wx.navigateTo({ url: '/pages/plot-edit/plot-edit' }); },
  peekSample() { this.setData({ sampleOpen: !this.data.sampleOpen }); },
  startMine() { auth.requestLogin('pages/plot-edit/plot-edit'); },
  maybeStartTutorial() {
    const app = getApp() || {}, globalData = app.globalData || {};
    const tour = globalData.tutorialTour;
    const force = !!globalData.tutorialReplay || !!tour;
    if (globalData.tutorialReplay) delete globalData.tutorialReplay;
    if (this.data.tutorialModel.visible || this.data.tutorialPreview) return;
    if (!force && !tutorial.shouldShow()) return;
    if (!force && !auth.isAuthenticated() && auth.canRestore()) return;
    if (typeof this.createSelectorQuery !== 'function') return;
    this._tutorialReturnScroll = tour ? tour.returnScroll : this._homeScrollTop || 0;
    this._tutorialReplay = tour ? tour.replay : force;
    this._tutorialRun = (this._tutorialRun || 0) + 1;
    this._tutorialSteps = tour ? tour.steps : tutorial.steps().filter(step => step.selector !== '#tutorial-advisor' || this.data.showAI);
    this._homeScrollTop = 0;
    this.setData({ tutorialPreview: true, homeScrollTop: 0, sampleOpen: false }, () => this.measureTutorialStep(tour ? tour.index : 0, true));
  },
  measureTutorialStep(index, adjustScroll) {
    const run = this._tutorialRun, step = (this._tutorialSteps || [])[index];
    if (!step) return this.closeTutorial();
    this.createSelectorQuery().select(step.selector).boundingClientRect(rect => {
      if (run !== this._tutorialRun) return;
      if (!rect || !(rect.width > 0) || !(rect.height > 0)) return this.measureTutorialStep(index + 1, true);
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const windowHeight = info.windowHeight;
      if (adjustScroll && (rect.top < 12 || rect.bottom > windowHeight - 16)) {
        const current = this._homeScrollTop || 0;
        const next = Math.max(0, current + rect.top - Math.max(72, windowHeight * .16));
        if (next !== current) {
          this._homeScrollTop = next;
          this.setData({ homeScrollTop: next }, () => {
            this._tutorialTimer = setTimeout(() => this.measureTutorialStep(index, false), 80);
          });
          return;
        }
      }
      const pad = 6, popoverHeight = 202;
      const below = rect.bottom + 14;
      const popoverTop = below + popoverHeight <= windowHeight
        ? below
        : Math.max(16, Math.min(rect.top - popoverHeight - 14, windowHeight - popoverHeight - 16));
      this.setData({ tutorialModel: {
        visible: true, title: step.title, desc: step.selector === '#tutorial-manual' && auth.isAuthenticated() ? '账和农活分开记，之后可在本季和账本里查看。点完成即可返回。' : step.desc, index, total: this._tutorialSteps.length,
        last: index === this._tutorialSteps.length - 1, finalText: auth.isAuthenticated() ? '完成' : '微信登录并开始',
        allowSkip: this._tutorialReplay, nextText: step.nextText || '下一步',
        rectStyle: 'left:' + (rect.left - pad) + 'px;top:' + (rect.top - pad) + 'px;width:' + (rect.width + pad * 2) + 'px;height:' + (rect.height + pad * 2) + 'px;',
        popoverStyle: 'top:' + popoverTop + 'px;'
      } });
    }).exec();
  },
  onTutorialNext() {
    const model = this.data.tutorialModel;
    if (!model.visible) return;
    if (model.index === 0) {
      getApp().globalData.tutorialTour = { index: 1, replay: this._tutorialReplay, steps: this._tutorialSteps, returnScroll: this._tutorialReturnScroll };
      this.closeTutorial();
      return wx.switchTab({ url: '/pages/plots/plots' });
    }
    if (!model.last) return this.measureTutorialStep(model.index + 1, true);
    const login = !auth.isAuthenticated();
    delete getApp().globalData.tutorialTour;
    tutorial.markSeen();
    if (!login) sync.syncTutorial().catch(() => null);
    this.closeTutorial();
    if (login) this.startMine();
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
    clearTimeout(this._tutorialTimer);
    if (!this.data.tutorialPreview && !this.data.tutorialModel.visible) return;
    const scrollTop = this._tutorialReturnScroll || 0;
    this._homeScrollTop = scrollTop;
    this.setData({ tutorialPreview: false, tutorialModel: { visible: false }, homeScrollTop: scrollTop });
  },
  newSeason() { wx.navigateTo({ url: '/pages/season-new/season-new' }); }
});

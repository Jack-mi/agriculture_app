// 今天：农历卷首（称呼问候 + 大农历日 + 节气/物候/农谚）· 节气轴 · 天气与预警 · 待办 · 生育期小卡 · 记录入口
// 有事是待办清单；没事写明「今天地里没有要紧的事」+ 下一件预告 + 最近记的
const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const weather = require('../../utils/weather.js');
const homeWeather = require('../../utils/home-weather.js');
const advisor = require('../../utils/advisor.js');
const sync = require('../../utils/sync.js');
const submsg = require('../../utils/submsg.js');
const auth = require('../../utils/auth.js');
const LM = require('../../utils/lunar.js');
const U = require('../../utils/util.js');
const C = require('../../utils/const.js');

Page({
  // showAI：参谋入口前端总开关（true=正常展示跟参谋说卡片；曾按 2026-10-08 要求临时隐藏）
  data: { showAI: true, todayText: '', week: '', hasPlots: false, growing: 0, online: true, wxLine: '', month: '0', v: null, showLater: false, tpls: [], loading: false,
    nick: '', lm: null, advisorContext: { sourcePage: 'index', ledgerRange: { filter: { currentGrowing: true }, version: 1 } }, homeScrollTop: 0, recent: [], homeTaskRows: [], homeTaskCount: 0, homeTaskExpanded: false,
    money: {}, stock: {}, dueCount: 0, showWeek: false, weekShow: [], weekRest: 0 },

  onShareAppMessage() {
    return { title: '田祖记 · 种粮大户的农田电子账本', path: '/pages/index/index' };
  },
  onShareTimeline() {
    return { title: '田祖记 · 种粮大户的农田电子账本', path: '/pages/index/index' };
  },

  onShow() {
    if (wx.setNavigationBarTitle) wx.setNavigationBarTitle({ title: '田祖记' });
    this.render();
    if (!this._weatherSubscription) this._weatherSubscription = homeWeather.subscribe(value => this.setData({ wxLine: value.line }));
    homeWeather.start();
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
    const t = U.today();
    const growing = store.seasons.growing();
    const v = advisor.today();
    const homeTasks = v.now.concat(v.week, v.later).map(task => {
      const record = store.tasks.get(task.id) || {}, date = record.dueStart || record.dueEnd || '';
      const dateLabel = record.dueEnd && record.dueEnd < t ? '已过期' : date === t ? '今天' : date === U.addDays(t, 1) ? '明天' : date ? U.cnDate(date) : '未定日期';
      const sourceLabel = record.source === 'user' ? '你安排的' : record.source === 'stage' ? '阶段参考' : task.src;
      return Object.assign({}, task, { sourceLabel, dateLabel, isToday: date === t });
    });
    // 农历卷首：大农历日 + 节气倒计时/物候 + 农谚
    const lm = LM.info(t);
    const nick = (sync.profile().nickName || '').trim();
    const wxLine = homeWeather.state().line;
    const tpls = store.tags.templates().slice(0, 6).map(x => ({ id: x.id, name: x.name, icon: C.iconOf(x.sub, x.cat), color: C.catOf(x.cat).color, desc: stats.tplDesc(x) }));
    // 本月收支与净收
    const ms = stats.monthSpend(t.slice(0, 7));
    const money = {
      income: ms.incomeText, expense: ms.totalText, net: ms.netText, netPos: ms.net >= 0,
      hasIncome: ms.income > 0, hasAny: ms.income > 0 || ms.total > 0
    };
    // 库存预警（只提醒最低的一项）
    const ss = stats.stockSummary();
    const lowItem = ss.items.filter(x => x.low)[0];
    const stock = lowItem ? { warn: true, text: lowItem.name + '只剩 ' + lowItem.onHandText + lowItem.unit + '，低于预警' } : { warn: false, count: ss.count };
    const dueCount = stats.recurringDue(t).length;
    // 预算提醒（在种季里已超支 / 快超支的，只提醒最紧张的一季）
    const bAlerts = stats.budgetAlerts();
    const budget = bAlerts.length ? {
      n: bAlerts.length, plotName: bAlerts[0].plotName, pct: bAlerts[0].pct,
      over: bAlerts[0].over, remainText: bAlerts[0].remainText
    } : null;
    // 在种季卡：总投入 / 已收 / 净收益（一眼看到这一季怎么样）
    const briefs = growing.map(s => {
      const b = stats.seasonBrief(s);
      return {
        id: s.id, plotName: b.plotName, crop: b.crop, dayN: b.dayN, area: b.area,
        cost: b.costText, income: b.incomeText, net: b.netText, netPos: b.net >= 0, hasIncome: b.hasIncome,
        perMu: b.perMuText, cls: b.cropCls, icon: b.cropIcon
      };
    });
    const pendingRecords = store.outbox();
    const recent = store.db().costs.filter(record => !record.deletedAt).map(record => ({ kind: 'cost', key: 'cost_' + record.id, id: record.id, date: record.date, title: record.sub || C.catOf(record.cat).name, amount: (store.dirOf(record) === 'in' ? '＋' : '−') + '¥' + store.allocTotal(record), updatedAt: record.updatedAt || record.createdAt || 0 }))
      .concat(store.db().logs.filter(record => !record.deletedAt).map(record => ({ kind: 'log', key: 'log_' + record.id, id: record.id, date: record.date, title: record.text || (record.ops || []).join('、') || '农事记录', amount: '', updatedAt: record.updatedAt || record.createdAt || 0 })))
      .sort((first, second) => String(second.date).localeCompare(String(first.date)) || second.updatedAt - first.updatedAt).slice(0, 5)
      .map(record => Object.assign(record, { saveState: store.business.recordState(record.kind === 'cost' ? 'costs' : 'logs', record.id) }));
    this.setData({
      todayText: U.cnDate(t), week: U.weekday(t), hasPlots: store.plots.all().length > 0, growing: growing.length,
      online: getApp().globalData.online, wxLine, month: ms.totalText,
      nick, lm,
      guest: !auth.isAuthenticated(),
      v, tpls, money, stock, dueCount, briefs, budget, recent, homeTaskCount: homeTasks.length, homeTaskRows: this.data.homeTaskExpanded ? homeTasks : homeTasks.slice(0, 3),
      subAsk: submsg.shouldShowBanner(store.plots.all().length > 0, t),
      weekShow: v.week.slice(0, this.data.showWeek ? 99 : 3), weekRest: Math.max(0, v.week.length - 3),
      nextText: v.nextTask ? v.nextTask.plot + ' ' + v.nextTask.title : '',
      nextDue: v.nextTask ? v.nextTask.due : ''
    });
    wx.setTabBarBadge && (v.count ? wx.setTabBarBadge({ index: 0, text: String(v.count) }) : wx.removeTabBarBadge({ index: 0 }));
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
  talk() {
    const context = Object.assign({}, this.data.advisorContext, { returnState: { scrollTop: this._homeScrollTop || 0 } });
    wx.navigateTo({
      url: '/pages/chat/chat?context=' + encodeURIComponent(JSON.stringify(context)),
      events: { advisorScope: context => this.setData({ advisorContext: context }) }
    });
  },
  onHomeScroll(e) { this._homeScrollTop = e.detail.scrollTop; },
  weatherPosition() { homeWeather.options(); },
  onUnload() { if (this._weatherSubscription) this._weatherSubscription(); },
  onHide() { this.setData({ homeScrollTop: this._homeScrollTop || 0 }); },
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
  addPlot() { wx.navigateTo({ url: '/pages/plot-edit/plot-edit' }); },
  newSeason() { wx.navigateTo({ url: '/pages/season-new/season-new' }); }
});

const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const weather = require('../../utils/weather.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const advisor = require('../../utils/advisor.js');
const growth = require('../../utils/growth.js');
const ledgerRange = require('../../utils/ledger-range.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const auth = require('../../utils/auth.js');
const domain = require('../../utils/business-domain.js');

function captureSeason(id) {
  return { session: auth.requireSession(), id, version: domain.version(store.seasons.get(id)) };
}

function checkSeason(target, id) {
  auth.check(target.session);
  const season = store.seasons.get(target.id);
  if (id !== target.id || !season || domain.version(season) !== target.version) throw new Error('season_changed');
}

Page({
  data: {
    id: '', tab: 'advisor', adv: null, brief: {}, season: {}, plot: {},
    cost: { cats: [], total: 0 }, costList: [], openCat: '',
    // showAI：参谋入口前端总开关（true=正常展示；曾按 2026-10-08 要求临时隐藏）
    showAI: true,
    logGroups: [], costView: 'list', costDays: [], calYm: '', cal: null, daySheet: null, costFilter: '', logFilter: '', costSubs: [], logTags: [], met: {}, seasonInfo: {}, wxRows: [], wxLoading: false, wxMsg: '',
    wkStart: '', wk: null, nv: {}, sd: {},
    edit: null, resetFields: { t: true, p: true, wind: true }
  },

  onLoad(q) {
    q = U.recordQuery(q);
    const s = store.seasons.get(q.id);
    // 在种的季默认打开「参谋」；已收获的季默认「账本」
    this.setData({ id: q.id, singleMode: q.single === '1' && ['weather', 'ledger'].includes(q.tab), tab: q.tab === 'overview' || !q.tab ? 'advisor' : q.tab === 'weather' ? 'wx' : q.tab === 'ledger' ? 'cost' : q.tab });
  },
  onShow() { this._visible = true; if (!store.seasons.get(this.data.id)) return wx.navigateBack(); this.render(); const plot = store.plots.get(this.data.season.plotId) || {}; wx.setNavigationBarTitle({ title: this.data.singleMode ? this.data.tab === 'wx' ? '逐日天气' : '本季账本' : (plot.name || '地块') + ' · 种植季' }); if (!this.data.singleMode) this.loadWeather(); },
  onHide() { this._visible = false; this._weatherRequest = (this._weatherRequest || 0) + 1; },
  onUnload() { this._visible = false; this._weatherRequest = (this._weatherRequest || 0) + 1; },

  render() {
    const s = store.seasons.get(this.data.id);
    if (!s) { wx.navigateBack(); return; }
    const plot = store.plots.get(s.plotId) || {};
    if (!this.data.singleMode && s.status === 'growing') advisor.refreshSeason(s);
    this.setData({ adv: advisor.seasonPanel(s) });
    const brief = stats.seasonBrief(s);

    const cost = stats.costSummary(s.id);
    const cf = this.data.costFilter, lf = this.data.logFilter;
    const allCosts = store.costs.bySeason(s.id);
    const filter = { seasonId: s.id };
    if (cf) { const separator = cf.indexOf('|'); filter.cats = [cf.slice(0, separator)]; filter.subs = [cf.slice(separator + 1)]; }
    this._costRange = ledgerRange.normalize(filter);
    const filteredCosts = ledgerRange.rows(this._costRange);
    const filteredSummary = ledgerRange.summary(this._costRange);
    const today = U.today();
    const seasonEnd = store.seasons.endDate(s);
    const phaseLabel = date => date < s.sowDate ? '播前准备' : s.harvestDate && date > s.harvestDate ? '收后记录' : '第 ' + (U.diffDays(s.sowDate, date) + 1) + ' 天';
    const recordedDates = new Set(filteredCosts.map(record => record.date));
    const calendarDates = [s.sowDate, seasonEnd > today ? today : seasonEnd].concat(allCosts.map(record => record.date).filter(date => date <= today)).sort();
    const calendarOptions = { entries: filteredCosts.map(record => ({ date: record.date, amount: ledgerRange.amountFor(record, this._costRange), dir: store.dirOf(record) })), minYm: calendarDates[0].slice(0, 7), maxYm: calendarDates[calendarDates.length - 1].slice(0, 7) };
    // 筛选胶囊：本季出现过的细分类型
    const costSubs = []; allCosts.forEach(c => { const k = c.cat + '|' + c.sub; if (c.sub && !costSubs.some(x => x.k === k)) costSubs.push({ k, name: c.sub, color: C.catOf(c.cat).color }); });
    const costRow = c => ({
      id: c.id, date: c.date, dateText: U.cnDate(c.date), cat: c.cat, catName: C.catOf(c.cat).name,
      color: C.catOf(c.cat).color, sub: c.sub, icon: C.iconOf(c.sub, c.cat), note: c.note,
      calc: stats.calcText(c), people: c.people, amount: U.money(store.costs.amountFor(c, s.id)),
      shared: store.costs.allocOf(c).length > 1, linked: !!(c.logId && store.logs.get(c.logId)), inc: store.isIncome(c)
    });
    const costList = filteredCosts.map(costRow);
    // 按日分组（随手记式）：组头 = 日期 · 第几天 · 当天合计（本季分摊口径）
    const costDays = stats.costDays(s, c => !cf || (c.cat + '|' + c.sub) === cf).map(g => ({
      date: g.date, dateText: U.cnDate(g.date), week: U.weekday(g.date), dayN: g.dayN, phaseLabel: phaseLabel(g.date),
      totalText: U.money(g.total), incomeText: g.incomeText, expenseText: g.expenseText, items: g.items.map(costRow)
    }));
    // 流水日历：默认到季末所在月（在种 = 本月）
    let calYm = this.data.calYm;
    if (!calYm) { const e = store.seasons.endDate(s); calYm = (e > U.today() ? U.today() : e).slice(0, 7); }
    const cal = stats.costMonth(s, calYm, calendarOptions);
    cal.cells = cal.cells.map(cell => Object.assign(cell, { hasRecord: recordedDates.has(cell.date) }));
    this._costRow = costRow;

    // 全生育周期连续日历：播种日 → 收获日/今天，倒序；无记录日期显示「本日未记录」
    const allLogs = store.logs.bySeason(s.id);
    const logTags = []; allLogs.forEach(l => (l.ops || []).forEach(o => { if (!logTags.some(t => t.name === o)) logTags.push({ name: o, color: store.tags.colorOf(o) }); }));
    const matText = l => store.logs.materialsOf(l).map(m => (m.type !== '化肥' || !m.name ? m.type + (m.name ? '·' + m.name : '') : m.name) + (m.rate !== '' && m.rate !== undefined ? ' ' + m.rate + m.unit : '')).join('、');
    const logDays = stats.logCalendar(s);
    const logDates = new Set(logDays.map(day => day.date));
    allLogs.forEach(log => {
      if (log.date > today || logDates.has(log.date)) return;
      logDates.add(log.date);
      logDays.push({ date: log.date, dayN: U.diffDays(s.sowDate, log.date) + 1, weather: store.weather.get(s.plotId, log.date), logs: allLogs.filter(record => record.date === log.date) });
    });
    const logGroups = logDays.sort((first, second) => second.date.localeCompare(first.date)).map(day => {
      const items = day.logs.filter(l => !lf || (l.ops || []).indexOf(lf) >= 0).map(l => {
        const cost = store.db().costs.filter(c => !c.deletedAt && !store.isIncome(c) && c.logId === l.id).reduce((a, c) => a + store.costs.amountFor(c, s.id), 0);
        return {
          id: l.id, opTags: (l.ops || []).map(o => ({ name: o, color: store.tags.colorOf(o) })), text: l.text,
          growth: l.growth || '', pest: l.pest || '', machine: l.machine || '',
          areaMu: l.areaMu ? l.areaMu + ' 亩' : '',
          materials: matText(l),
          moisture: l.moisture,
          costText: cost ? U.money(cost) : ''
        };
      });
      const w = day.weather;
      return {
        date: day.date, dateText: U.cnDate(day.date), week: U.weekday(day.date), dayN: day.dayN, phaseLabel: phaseLabel(day.date),
        w: w ? (w.t === null || w.t === undefined || w.t === '' ? '气温缺测' : w.t + '℃') + ' · ' + (w.p === null || w.p === undefined || w.p === '' ? '雨量缺测' : w.p + 'mm') + (w.wind !== undefined && w.wind !== null && w.wind !== '' ? ' · 风' + w.wind + 'm/s' : '') + (w.src === 'manual' ? ' · 手工修正' : ' · 历史实况') : '',
        items, empty: !items.length
      };
    }).filter(g => !lf || !g.empty);

    const ws = stats.weatherSeries(s);
    const wxRows = ws.rows.slice().reverse().map(r => Object.assign(r, {
      dateText: U.cnDate(r.date), dayN: U.diffDays(s.sowDate, r.date) + 1,
      tText: r.t !== null ? r.t : '—', pText: r.p !== null ? r.p : '—', windText: r.wind !== null ? r.wind : '—',
      sources: ['t', 'p', 'wind'].map(field => { const source = store.weather.get(s.plotId, r.date) || {}; const manual = source.manualOverlay ? Object.prototype.hasOwnProperty.call(source.manualOverlay, field) : source.src === 'manual'; return ({ t: '温', p: '雨', wind: '风' }[field]) + (manual ? '手工' : '实况') + (r[field] === null ? '缺测' : ''); }).join(' · ')
    }));
    // 本季净收益 / 待收待付
    const ns = stats.netOf(s.id);
    const nv = {
      income: ns.incomeText, expense: ns.expenseText, net: ns.netText, netPos: ns.net >= 0,
      hasIncome: ns.hasIncome, inPct: ns.income + ns.expense ? Math.round(ns.income / (ns.income + ns.expense) * 100) : 0,
      catText: ns.hasIncome && plot.area ? (ns.net >= 0 ? '＋' : '−') + '¥' + Math.abs(Math.round(ns.net / plot.area)) + '/亩' : ''
    };
    const debtSummary = ledgerRange.summary({ filter: { seasonId: s.id } });
    const sd = {
      recv: U.money(debtSummary.receivable), pay: U.money(debtSummary.payable),
      has: debtSummary.receivable > 0 || debtSummary.payable > 0
    };
    const todayWx = store.weather.get(plot.id, U.today());
    const hasWx = value => value !== null && value !== undefined && value !== '' && Number.isFinite(+value);
    const todayPending = s.sowDate <= U.today() && store.seasons.endDate(s) >= U.today() && !(todayWx && hasWx(todayWx.t) && hasWx(todayWx.p));
    // 周历
    const wkStart = this.data.wkStart || stats.weekStartOf(calYm === U.today().slice(0, 7) ? U.today() : store.seasons.endDate(s));
    const wk = stats.costWeek(s, wkStart, calendarOptions);
    wk.cells = wk.cells.map(cell => Object.assign(cell, { hasRecord: recordedDates.has(cell.date) }));

    this._seasonVersion = domain.version(s);
    this.setData({
      season: s, plot, brief, cost, costList, costDays, calYm, cal, logGroups, costSubs, logTags, costTotalCount: allCosts.length, todayDate: U.today(),
      budget: (b => (b ? Object.assign(b, { barW: Math.min(100, b.pct), totalText2: U.money(b.total) }) : null))(stats.budgetProgress(s.id)),
      nv, sd, wkStart, wk,
      costFilterIncome: U.money(filteredSummary.income), costFilterExpense: U.money(filteredSummary.expense),
      met: { gdd: ws.gdd, gdd0: ws.gdd0, rain: ws.rain, days: ws.days, known: ws.known, missing: ws.missing, temperatureMissing: ws.temperatureMissing, rainMissing: ws.rainMissing, manual: ws.manual, maxWind: ws.maxWind, hasLoc: plot.lat !== undefined && plot.lat !== '', todayPending },
      wxRows,
      stageOptions: growth.stagesOf(s).list.map(stage => ({ key: stage.key, name: stage.name })),
      stageObserved: s.stageCalib ? (growth.stagesOf(s).list.find(stage => stage.key === s.stageCalib.stage) || {}).name || s.stageCalib.stage : '',
      seasonInfo: {
        sow: U.cnDate(s.sowDate, true), seed: s.seedRate ? s.seedRate + ' 斤/亩' : '未填',
        tillage: s.tillage || '未填',
        harvest: s.harvestDate ? U.cnDate(s.harvestDate, true) : '',
        yieldText: s.yieldJin ? U.money(s.yieldJin) + ' 斤' : '',
        perMuYield: s.yieldJin && plot.area ? U.money(Math.round(s.yieldJin / plot.area)) + ' 斤/亩' : '',
        costPerJin: s.yieldJin && cost.total ? (cost.total / s.yieldJin).toFixed(2) + ' 元/斤' : ''
      }
    });
  },

  loadWeather(force, restored) {
    const s = store.seasons.get(this.data.id);
    if (!s) return Promise.resolve({ ok: false, reason: 'missing_season' });
    const session = auth.requireSession();
    const version = domain.version(s);
    const request = this._weatherRequest = (this._weatherRequest || 0) + 1;
    const current = () => { try { auth.check(session); return this._visible && this.data.id === s.id && this._weatherRequest === request && domain.version(store.seasons.get(s.id)) === version; } catch (error) { return false; } };
    this.setData({ wxLoading: true, wxMsg: '' });
    return weather.fillSeason(s, { force }).then(r => {
      if (!current()) return r;
      let msg = '';
      if (!r.ok && r.reason === 'nolocation') msg = '地块未定位，无法自动获取天气';
      else if (!r.ok) msg = ({ upstream: '实况资料尚未完整返回，已知数据保留，可稍后重试', timeout: '获取超时，已知数据保留，可稍后重试', offline: '当前离线，显示已保存天气', noauth: '会话待验证，已保存天气保留', account_changed: '账号已变化，请返回核对', sync_required: '地块修改尚未生效，完成后再获取天气' }[r.reason] || '天气暂未获取，已知数据保留，可稍后重试');
      this.setData({ wxLoading: false, wxMsg: msg });
      const pending = r.ok && r.pendingToday;
      if (force) wx.showToast({ title: r.ok ? (pending ? '今日实况待明日回补' : '数据已刷新') : restored ? '已恢复自动来源，实况待获取' : '未完整获取，原数据保留', icon: r.ok && !pending ? 'success' : 'none' });
      this.render();
      return r;
    }).catch(() => {
      if (current()) this.setData({ wxLoading: false, wxMsg: restored ? '已恢复自动来源，最新实况暂未获取，可稍后重试' : '天气暂未获取，已知数据保留，可稍后重试' });
      return { ok: false, reason: 'network' };
    });
  },

  setCostView(e) { this.setData({ costView: e.currentTarget.dataset.v }); },
  calPrev() { if (this.data.cal.canPrev) { this.setData({ calYm: stats.shiftYm(this.data.calYm, -1) }); this.render(); } },
  calNext() { if (this.data.cal.canNext) { this.setData({ calYm: stats.shiftYm(this.data.calYm, 1) }); this.render(); } },
  weekPrev() { this.setData({ wkStart: U.addDays(this.data.wkStart, -7) }); this.render(); },
  weekNext() { this.setData({ wkStart: U.addDays(this.data.wkStart, 7) }); this.render(); },
  goCatchup() { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?batch=1&seasonId=' + this.data.id }); },
  goDebt() { wx.navigateTo({ url: '/subpackages/finance/report/report?view=debt&seasonId=' + encodeURIComponent(this.data.id) }); },
  goBudget() { wx.navigateTo({ url: '/subpackages/finance/budget/budget?seasonId=' + this.data.id }); },
  // 点日历某天：弹出当天记事 + 账目，可按该日期补记
  openDay(e) {
    const src = this.data.costView === 'week' ? this.data.wk : this.data.cal;
    const cell = src && src.cells[e.currentTarget.dataset.i];
    if (!cell || !cell.inSeason && !cell.hasRecord || cell.future) return;
    const s = this.data.season;
    const w = store.weather.get(s.plotId, cell.date);
    const records = ledgerRange.rows(this._costRange).filter(c => c.date === cell.date);
    const costs = records.map(this._costRow);
    const logs = store.logs.bySeason(s.id).filter(l => l.date === cell.date).map(l => ({
      id: l.id, text: l.text || '', opTags: (l.ops || []).map(o => ({ name: o, color: store.tags.colorOf(o) }))
    }));
    const summary = ledgerRange.summary(Object.assign({}, this._costRange.filter, { from: cell.date, to: cell.date }));
    this.setData({ daySheet: {
      date: cell.date, title: U.cnDate(cell.date) + ' ' + U.weekday(cell.date), dayN: U.diffDays(s.sowDate, cell.date) + 1, phaseLabel: cell.date < s.sowDate ? '播前准备' : s.harvestDate && cell.date > s.harvestDate ? '收后记录' : '第 ' + (U.diffDays(s.sowDate, cell.date) + 1) + ' 天',
      w: w ? (w.t === null || w.t === undefined || w.t === '' ? '气温缺测' : w.t + '℃') + ' · ' + (w.p === null || w.p === undefined || w.p === '' ? '雨量缺测' : w.p + 'mm') + (w.src === 'manual' ? ' · 手工修正' : ' · 历史实况') : '天气待补', costs, logs, totalText: U.money(summary.net), incomeText: U.money(summary.income), expenseText: U.money(summary.expense)
    } });
  },
  closeDay() { this.setData({ daySheet: null }); },
  addCostAt(e) { const d = e.currentTarget.dataset.date; this.setData({ daySheet: null }); wx.navigateTo({ url: '/pages/cost-edit/cost-edit?seasonId=' + this.data.id + '&date=' + d + (this.data.singleMode && this.data.tab === 'cost' ? '&allocationMode=season' : '') }); },
  addLogAtDay(e) { const d = e.currentTarget.dataset.date; this.setData({ daySheet: null }); wx.navigateTo({ url: '/pages/log-edit/log-edit?seasonId=' + this.data.id + '&date=' + d }); },
  editCostFromDay(e) { this.setData({ daySheet: null }); this.openCost(e); },
  editLogFromDay(e) { this.setData({ daySheet: null }); this.editLog(e); },
  setCostFilter(e) { const k = e.currentTarget.dataset.k || ''; this.setData({ costFilter: this.data.costFilter === k ? '' : k }); this.render(); },
  setLogFilter(e) { const k = e.currentTarget.dataset.k || ''; this.setData({ logFilter: this.data.logFilter === k ? '' : k }); this.render(); },
  goTags() { wx.navigateTo({ url: '/subpackages/finance/tags/tags?tab=log' }); },
  goTask(e) { wx.navigateTo({ url: '/pages/task/task?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  addTask() { wx.navigateTo({ url: '/pages/task/task?create=1&seasonId=' + encodeURIComponent(this.data.id) }); },
  goAlert() { const alert = this.data.adv && this.data.adv.alert; wx.navigateTo({ url: '/pages/alert/alert?seasonId=' + encodeURIComponent(this.data.id) + (alert ? '&key=' + encodeURIComponent(alert.type + alert.start) : '') }); },
  talkSeason() {
    const context = { sourcePage: 'season', seasonId: this.data.id, plotId: this.data.season.plotId };
    if (this.data.tab === 'cost') { context.ledgerRange = this._costRange; context.rangeSnapshot = ledgerRange.snapshot(this._costRange); }
    advisorEntry.open(context);
  },
  talkStage() { this.talkSeason(); },
  calibrateStage(e) {
    const target = captureSeason(this.data.id);
    const stage = this.data.stageOptions[Number(e.detail.value)];
    if (!stage) return;
    wx.showModal({ title: '确认现场观察', content: '将这一季阶段校准为「' + stage.name + '」。仅记录你的观察，不代表农技诊断或自动执行作业。', confirmText: '校准', success: result => {
      if (!result.confirm) return;
      try { checkSeason(target, this.data.id); const outcome = store.executeBusiness('stage.calibrate', { seasonId: target.id, observedStage: stage.key, date: U.today() }); if (!outcome.ok) return U.toast('校准未保存'); this.render(); U.toast('观察已保存'); }
      catch (error) { U.toast('校准未保存，原阶段保留'); }
    } });
  },
  goWx() { this.setData({ tab: 'wx' }); },
  setTab(e) { this.setData({ tab: e.currentTarget.dataset.t }); },
  toggleCat(e) { const k = e.currentTarget.dataset.k; this.setData({ openCat: this.data.openCat === k ? '' : k }); },

  addCost() { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?seasonId=' + this.data.id + (this.data.singleMode && this.data.tab === 'cost' ? '&allocationMode=season' : '') }); },
  openCost(e) { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?id=' + e.currentTarget.dataset.id + '&range=' + encodeURIComponent(JSON.stringify(this._costRange || { filter: { seasonId: this.data.id } })) }); },
  editCost(e) { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?id=' + e.currentTarget.dataset.id }); },
  addLog() { wx.navigateTo({ url: '/pages/log-edit/log-edit?seasonId=' + this.data.id }); },
  addLogAt(e) { wx.navigateTo({ url: '/pages/log-edit/log-edit?seasonId=' + this.data.id + '&date=' + e.currentTarget.dataset.date }); },
  editLog(e) { wx.navigateTo({ url: '/pages/log-edit/log-edit?id=' + e.currentTarget.dataset.id }); },
  harvest() { wx.navigateTo({ url: '/pages/harvest/harvest?id=' + this.data.id }); },
  goPlot() { wx.navigateTo({ url: '/subpackages/plot/edit?id=' + this.data.season.plotId + '&focus=location' }); },
  refreshWx() { this.loadWeather(true); },

  // 手工修正天气
  editWx(e) {
    const r = this.data.wxRows[e.currentTarget.dataset.i];
    if (!r) return;
    this.setData({ resetFields: { t: true, p: true, wind: true }, edit: { date: r.date, dateText: U.cnDate(r.date, true), t: r.t !== null ? String(r.t) : '', p: r.p !== null ? String(r.p) : '', wind: r.wind !== null ? String(r.wind) : '', src: r.src } });
  },
  onEditT(e) { this.setData({ 'edit.t': e.detail.value }); },
  onEditP(e) { this.setData({ 'edit.p': e.detail.value }); },
  onEditWind(e) { this.setData({ 'edit.wind': e.detail.value }); },
  closeEdit() { this.setData({ edit: null }); },
  noop() {},
  saveEdit() {
    const ed = this.data.edit;
    if (!ed) return;
    const t = parseFloat(ed.t), p = parseFloat(ed.p);
    if (ed.t !== '' && !Number.isFinite(t)) return U.toast('气温须为有效数字，可填负温度');
    if (ed.wind !== '' && (!Number.isFinite(+ed.wind) || +ed.wind < 0)) return U.toast('风速须为非负数');
    if (ed.p !== '' && !(p >= 0)) return U.toast('雨量不能为负数');
    try {
      if (store.executeBusiness) {
        const result = store.executeBusiness('weather.correct', { plotId: this.data.season.plotId, date: ed.date, fields: { t: ed.t === '' ? null : Number(ed.t), p: ed.p === '' ? null : Number(ed.p), wind: ed.wind === '' ? null : Number(ed.wind) } });
        if (!result.ok) return U.toast('修正未保存，请核对原天气');
      }
    } catch (error) { return U.toast('修正未保存，输入保留'); }
    this.setData({ edit: null });
    this.render();
    U.toast('已修正', 'success');
  },
  async resetEdit() {
    if (!this.data.edit || this._resettingWeather) return;
    const fields = Object.keys(this.data.resetFields).filter(field => this.data.resetFields[field]);
    if (!fields.length) return U.toast('请选择要恢复的字段');
    this._resettingWeather = true;
    try {
      if (store.executeBusiness) {
        const result = store.executeBusiness('weather.reset', { plotId: this.data.season.plotId, date: this.data.edit.date, resetFields: fields });
        if (!result.ok) return U.toast('恢复未完成，手工值保留');
      }
      this.setData({ edit: null });
      return await this.loadWeather(true, true);
    } catch (error) { return U.toast('恢复未完成，手工值保留'); }
    finally { this._resettingWeather = false; }
  },
  toggleResetField(e) { const field = e.currentTarget.dataset.k; this.setData({ ['resetFields.' + field]: !this.data.resetFields[field] }); },

  // 品种（选填）：随时补填 / 修改；快捷选项 = 用过的 + 常见品种
  editVariety() {
    const target = captureSeason(this.data.id);
    const s = this.data.season;
    // wx.showActionSheet 最多 6 项：已填品种时多一个「清空品种」，快捷选项就得少带一个，
    // 否则超上限整个弹层调不起来（点了没反应）
    const opts = store.seasons.varieties(s.crop).all.filter(v => v !== s.variety).slice(0, s.variety ? 4 : 5);
    const items = ['手动输入…'].concat(opts);
    if (s.variety) items.push('清空品种');
    wx.showActionSheet({
      itemList: items,
      fail: error => { if (!/cancel/i.test(error && error.errMsg || '')) U.toast('弹不出来，再点一次试试'); },
      success: r => {
        try { checkSeason(target, this.data.id); }
        catch (error) { return U.toast('品种未保存，原值保留'); }
        const pick = items[r.tapIndex];
        if (r.tapIndex === 0) {
          wx.showModal({
            title: C.cropOf(s.crop).name + '品种', editable: true, content: s.variety || '', placeholderText: s.crop === 'corn' ? '如：登海605' : '如：济麦22',
            success: m => { if (m.confirm) this.setVariety((m.content || '').trim(), target); }
          });
        } else if (pick === '清空品种') this.setVariety('', target);
        else this.setVariety(pick, target);
      }
    });
  },
  setVariety(v, target) {
    try { checkSeason(target, this.data.id); store.executeBusiness('season.update', { seasonId: target.id, patch: { variety: v } }); }
    catch (error) { return U.toast('品种未保存，原值保留'); }
    this.render();
    U.toast(v ? '已记录品种' : '已清空');
  },

  // 播种时间：改了以后按新日期口径重算第几天/积温，并补拉新区间的天气
  editSow(e) {
    const session = auth.requireSession(), id = this.data.id;
    const v = e.detail.value;
    if (!v || v === this.data.season.sowDate) return;
    if (v > U.today() || this.data.season.harvestDate && v > this.data.season.harvestDate) return U.toast('播种日不能晚于收获日或今天');
    try {
      auth.check(session);
      if (this.data.season.id !== id || domain.version(store.seasons.get(id)) !== this._seasonVersion) return U.toast('种植季已变化，请刷新后重新核对');
      store.executeBusiness('season.update', { seasonId: id, patch: { sowDate: v } });
    }
    catch (error) { return U.toast('日期未保存，请核对已有作业与收获'); }
    this.render();
    this.loadWeather();
    U.toast('已改播种时间', 'success');
  },

  // 播种量（斤/亩）
  editSeed() {
    const target = captureSeason(this.data.id);
    const s = this.data.season;
    wx.showModal({
      title: '播种量（斤/亩）', editable: true, content: s.seedRate || '', placeholderText: '如：100',
      success: m => {
        if (!m.confirm) return;
        const v = m.content === '' || m.content === undefined ? '' : parseFloat(m.content);
        if (v !== '' && !(v > 0)) return U.toast('填数字，比如 100');
        try { checkSeason(target, this.data.id); store.executeBusiness('season.update', { seasonId: target.id, patch: { seedRateDecimal: v === '' ? null : String(v) } }); }
        catch (error) { return U.toast('播量未保存，原值保留'); }
        this.render();
        U.toast(v === '' ? '已清空' : '已记录播种量', 'success');
      }
    });
  },

  // 整地情况：自由文本，多项用、隔开（清单管理在开季页）
  editTillage() {
    const target = captureSeason(this.data.id);
    const s = this.data.season;
    wx.showModal({
      title: '整地情况', editable: true, content: s.tillage || '', placeholderText: '如：免耕、深松',
      success: m => {
        if (!m.confirm) return;
        try { checkSeason(target, this.data.id); store.executeBusiness('season.update', { seasonId: target.id, patch: { tillage: (m.content || '').trim() } }); }
        catch (error) { return U.toast('整地情况未保存，原值保留'); }
        this.render();
        U.toast('已保存', 'success');
      }
    });
  },

  delSeason() {
    const target = captureSeason(this.data.id);
    let command;
    try {
      command = { contractVersion: 2, commandId: U.uid('command'), commandType: 'season.remove', payload: { seasonId: target.id } };
      command.expectedVersions = domain.execute(store.db(), command, { today: U.today() }).requiredReferences;
    } catch (error) { return U.toast('原季或关联记录已变化，请刷新核对'); }
    wx.showModal({
      title: '删除这一季', content: '移入回收站，30天内可恢复该季、农事和任务。共用账只移除本季份额，其他季不动；库存不表示实物回库。', confirmText: '移入回收', confirmColor: '#B3372B',
      success: r => { if (r.confirm) { try { checkSeason(target, this.data.id); store.executeBusiness(command); wx.navigateBack(); } catch (error) { U.toast('未删除，原季和关联记录保留'); } } }
    });
  },
  reopen() {
    const target = captureSeason(this.data.id);
    wx.showModal({
      title: '撤销收获', content: '仅撤回收获登记，真实销售和到账流水保留。已有新季时不会重开旧季。', success: r => {
        if (!r.confirm) return;
        try { checkSeason(target, this.data.id); store.executeBusiness('harvest.upsert', { mode: 'single', seasonId: target.id, withdraw: true }); }
        catch (error) { return U.toast('撤销未完成，原收获和真实粮款保留'); }
        this.render();
      }
    });
  },

  onShareAppMessage() {
    const b = this.data.brief;
    return { title: b.plotName + ' ' + b.crop + ' · 已投入¥' + b.costText, path: '/pages/index/index' };
  }
});

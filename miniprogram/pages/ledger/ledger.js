const tutorial = require('../../utils/tutorial.js');
// 账本（一级 tab）：看账、搜索、简单筛选和记账；复杂财务能力由独立页面与 AI 承接
// 数据全部本地派生（stats/store 纯函数），不新增云端集合
const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const auth = require('../../utils/auth.js');
const ledgerRange = require('../../utils/ledger-range.js');
const pref = require('../../utils/pref.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const _rawHub = require('../../utils/advisor-hub.js') || {};
const advisorHub = Object.assign({
  MAIN_THREAD_KEY: 'global_advisor_stream',
  activeThreadKey: () => 'global_advisor_stream',
  startNewThread: () => 'global_advisor_stream',
  openFullStream() {}, consumePendingLedgerFilter: () => null,
  subscribe: () => () => {}
}, _rawHub);

const VIEWS = [{ k: 'list', n: '列表' }, { k: 'cal', n: '月历' }, { k: 'week', n: '周历' }];
const TIMES = [{ k: 'month', n: '本月' }, { k: 'year', n: '今年' }, { k: 'all', n: '全部时间' }];
const AMT_PRESETS = [
  { n: '¥100 以下', min: '', max: '100' },
  { n: '¥100–1,000', min: '100', max: '1000' },
  { n: '¥1,000–1万', min: '1000', max: '10000' },
  { n: '¥1 万以上', min: '10000', max: '' }
];
const EMPTY = { dir: 'all', cats: [], subs: [], amtMin: '', amtMax: '', from: '', to: '', onlyDebt: false, onlyAttach: false, onlyLinked: false, plotId: '', account: '' };
const SIMPLE_CATS = [
  { key: 'agri', name: '农资', dir: 'out' }, { key: 'mach', name: '农机', dir: 'out' },
  { key: 'labor', name: '雇工', dir: 'out' }, { key: 'grain', name: '卖粮', dir: 'in' },
  { key: 'subsidy', name: '补贴', dir: 'in' }
];
function simpleCatsFor(dir) { return SIMPLE_CATS.filter(item => dir === 'all' || item.dir === dir); }

Page(tutorial.decorate({
  data: {
    q: '', searchText: '', f: Object.assign({}, EMPTY),
    views: VIEWS, view: 'list', times: TIMES, timeKey: 'all', amtPresets: AMT_PRESETS,
    filterCats: simpleCatsFor('all'), subList: [], plots: [], scopeName: '全部地块',
    days: [], total: {}, chips: [], itemCount: 0,
    cal: null, calYm: '', wk: null, wkStart: '',
    due: [], statusOpen: false, statusCount: 0, statusSummary: '',
    sheet: '', filterSection: 'dir', scrollTop: 0, day: null, dayRows: [], weekDays: [],
    dockContext: { threadKey: advisorHub.MAIN_THREAD_KEY, sourcePage: 'ledger', originScene: 'ledger' },
    historyOpenDrawer: false, activeSessionKey: advisorHub.MAIN_THREAD_KEY
  },

  onLoad(q) {
    if (q && q.seasonId) this.data.seasonId = U.recordQuery(q).seasonId;
    else {
      const saved = auth.isAuthenticated() ? wx.getStorageSync(pref.accountKey('tianzuji_ledger_view')) : null;
      if (saved && saved.f) this.setData({ f: Object.assign({}, EMPTY, saved.f), q: saved.q || '', searchText: saved.q || '', view: saved.view || 'list', calYm: saved.calYm || '', wkStart: saved.wkStart || '', timeKey: saved.timeKey || 'all' });
      else this.setData({ f: Object.assign({}, EMPTY, { currentGrowing: true }) });
    }
  },
  onHide() {
    this.rememberPosition();
    if (!this.data.seasonId && auth.isAuthenticated()) wx.setStorageSync(pref.accountKey('tianzuji_ledger_view'), { f: this.data.f, q: this.data.q, view: this.data.view, calYm: this.data.calYm, wkStart: this.data.wkStart, timeKey: this.data.timeKey });
  },
  onShow() {
    if (!this._hubUnsub) {
      this._hubUnsub = advisorHub.subscribe(event => {
        if (!event) return;
        if (event.type === 'data_changed') this.render();
        else if (event.type === 'thread_changed' && event.payload && event.payload.threadKey) {
          this.setData({ activeSessionKey: event.payload.threadKey });
          this._syncDockContext();
        }
      });
    }
    const pendingFilter = auth.isAuthenticated() ? advisorHub.consumePendingLedgerFilter() : null;
    if (pendingFilter && pendingFilter.onlyDebt) {
      const current = this.data.f || EMPTY;
      this.setData({ f: Object.assign({}, EMPTY, { plotId: current.plotId || '', seasonId: current.seasonId || '', currentGrowing: !!current.currentGrowing, onlyDebt: true }), q: '', searchText: '', view: 'list', day: null, dayRows: [] });
    }
    this.render();
  },
  onUnload() {
    if (this._hubUnsub) { this._hubUnsub(); this._hubUnsub = null; }
  },
  _syncDockContext() {
    const range = this.range();
    const activeKey = advisorHub.activeThreadKey();
    const dockContext = {
      threadKey: activeKey,
      sourcePage: 'ledger',
      originScene: 'ledger',
      ledgerRange: range,
      rangeSnapshot: auth.isAuthenticated() ? ledgerRange.snapshot(range) : null
    };
    this.setData({ dockContext, activeSessionKey: activeKey });
    return dockContext;
  },
  openGlobalHistory() { this.setData({ historyOpenDrawer: true }); },
  closeGlobalHistory() { this.setData({ historyOpenDrawer: false }); },
  selectGlobalHistory(e) {
    const key = e && e.detail && e.detail.key;
    this.setData({ historyOpenDrawer: false });
    if (!key) return;
    if (auth.isAuthenticated()) advisorHub.openFullStream({ threadKey: key });
    else if (wx.switchTab) wx.switchTab({ url: '/pages/index/index' });
  },
  startFreshSession() {
    this.setData({ historyOpenDrawer: false });
    if (auth.isAuthenticated()) {
      const key = advisorHub.startNewThread('ask');
      advisorHub.openFullStream({ threadKey: key });
    } else if (wx.switchTab) {
      wx.switchTab({ url: '/pages/index/index' });
    }
  },
  goAdvisorMemory() {
    this.setData({ historyOpenDrawer: false });
    if (!auth.isAuthenticated()) return auth.requestLogin('pages/advisor-settings/advisor-settings');
    wx.navigateTo({ url: '/pages/advisor-settings/advisor-settings' });
  },
  onProgressPillOpen(e) {
    const dock = this.selectComponent && this.selectComponent('#ledger-dock');
    if (dock && typeof dock.openDockSheet === 'function') dock.openDockSheet({ contextOverride: this._syncDockContext() });
    else advisorHub.openFullStream(e && e.detail || {});
  },
  onDockDataChanged() { this.render(); },
  onPullDownRefresh() { this.render(); wx.stopPullDownRefresh(); },

  // ---------- 取数 ----------
  predicate() {
    const range = this.range();
    return cost => ledgerRange.matches(cost, range);
  },

  range() {
    const filter = Object.assign({}, this.data.f);
    if (this.data.seasonId) filter.seasonId = this.data.seasonId;
    return ledgerRange.normalize(filter, this.data.q);
  },

  rangeRows(range) {
    const rows = ledgerRange.rows(range || this.range());
    return rows;
  },

  mondayCells(cells) {
    const result = [];
    for (let i = 0; i < cells.length; i += 7) result.push(...cells.slice(i + 1, i + 7), cells[i]);
    return result.filter(Boolean);
  },

  groupDays(list, range) {
    const map = {};
    list.forEach(c => {
      const g = map[c.date] || (map[c.date] = { date: c.date, items: [], income: 0, expense: 0 });
      if (store.isIncome(c)) g.income += ledgerRange.amountFor(c, range); else g.expense += ledgerRange.amountFor(c, range);
      g.items.push(this.row(c));
    });
    return Object.keys(map).sort().reverse().map(date => {
      const g = map[date];
      g.dateText = U.cnDate(date); g.week = U.weekday(date);
      g.incomeText = g.income ? U.money(g.income) : '';
      g.expenseText = g.expense ? U.money(g.expense) : '';
      g.bothText = !!(g.income && g.expense);
      return g;
    });
  },

  onScroll(e) { this._scrollTop = e.detail.scrollTop; },
  rememberPosition(position) {
    if (position === undefined) { this.setData({ scrollTop: this._scrollTop || 0 }); return; }
    const request = this._positionRequest = (this._positionRequest || 0) + 1;
    if (!this.createSelectorQuery) { this.setData({ scrollTop: position }); return; }
    this.createSelectorQuery().select('.ledger-scroll').boundingClientRect().select('.ledger-scroll > .ledger-scroll-body').boundingClientRect().exec(rectangles => {
      if (request !== this._positionRequest || !rectangles[0] || !rectangles[1]) return;
      const scrollTop = Math.min(position, Math.max(0, rectangles[1].height - rectangles[0].height));
      this._scrollTop = scrollTop;
      this.setData({ scrollTop });
    });
  },
  askLedger() {
    this.rememberPosition();
    const range = this.range();
    const context = {
      threadKey: advisorHub.activeThreadKey(),
      sourcePage: 'ledger',
      originScene: 'ledger',
      ledgerRange: range,
      rangeSnapshot: ledgerRange.snapshot(range),
      returnState: { view: this.data.view, calYm: this.data.calYm, wkStart: this.data.wkStart, scrollTop: this._scrollTop || 0 }
    };
    this.setData({ dockContext: context });
    const dock = this.selectComponent && this.selectComponent('#ledger-dock');
    if (dock && typeof dock.openDockSheet === 'function') {
      dock.openDockSheet({ contextOverride: context });
      return;
    }
    advisorEntry.open(context);
  },

  requestLogin() { auth.requestLogin('pages/ledger/ledger', this._authQuery || {}); },
  clearSearch() { this.setData({ q: '', searchText: '' }); this.render(); },
  toggleStatus() { this.setData({ statusOpen: !this.data.statusOpen }); },
  goMine() { wx.switchTab({ url: '/pages/mine/mine' }); },

  quickSettlement() {
    const current = this.data.f;
    const f = Object.assign({}, EMPTY, { plotId: current.plotId || '', seasonId: current.seasonId || '', currentGrowing: !!current.currentGrowing, onlyDebt: true });
    this.setData({ f, q: '', searchText: '', view: 'list', day: null, dayRows: [] });
    this.render();
  },

  // 行渲染
  row(c) {
    const inc = store.isIncome(c);
    const allocs = store.costs.allocOf(c);
    const plots = [];
    allocs.forEach(a => {
      const p = store.plots.get(store.costs.allocationPlotId(a));
      if (p && p.name && plots.indexOf(p.name) < 0) plots.push(p.name);
    });
    const d = c.debt || {};
    const settlement = store.businessDomain.settlementOf(c);
    const debtOpen = store.isDebtOpen(c);
    const badge = debtOpen ? { text: inc ? '待收' : '待付', kind: 'pending' }
      : d.party && d.settled ? { text: '已结', kind: 'settled' } : null;
    const acct = store.accounts.name(c.account);
    const bits = [];
    if (plots.length) bits.push(plots.join('、'));
    if (acct) bits.push(acct);
    const calcText = stats.calcText(c);
    if (calcText) bits.push(calcText);
    return {
      id: c.id, date: c.date, catName: C.catOf(c.cat).name, sub: c.sub || '', inc,
      subline: bits.join(' · '),
      note: c.note || '',
      icon: C.iconOf(c.sub, c.cat, 'w'),
      amountText: U.money(ledgerRange.amountFor(c, this.range())),
      originalText: U.money(store.allocTotal(c)),
      scoped: ledgerRange.amountFor(c, this.range()) !== store.allocTotal(c),
      calc: stats.calcText(c), note: c.note || '',
      plot: plots.join('、'), shared: allocs.length > 1,
      linked: !!(c.logId && store.logs.get(c.logId)),
      acct: store.accounts.name(c.account),
      debt: d.party ? { party: d.party, open: !d.settled, text: d.settled ? '已结' : '待' + (inc ? '收' : '付') } : null,
      badge,
      thumbs: (c.attachments || []).slice(0, 3)
    };
  },

  render() {
    const position = this._scrollTop || 0;
    const range = this.range();
    const list = this.rangeRows(range);
    const today = U.today();
    const summary = ledgerRange.summary(range, list);
    const total = {
      count: list.length, income: summary.income, expense: summary.expense, net: summary.net,
      incomeText: U.money(summary.income), expenseText: U.money(summary.expense), netText: U.money(Math.abs(summary.net))
    };
    const days = this.groupDays(list, range);
    // 日历/周历
    const opt = this.calOpt();
    const calYm = this.data.calYm || today.slice(0, 7);
    const cal = stats.costMonth({ sowDate: '1900-01-01' }, calYm, opt);
    cal.cells = this.mondayCells(cal.cells);
    cal.title = cal.title.replace(/\s/g, '');
    const wkStart = this.data.wkStart || stats.weekStartOf(today);
    const wk = stats.costWeek({ sowDate: '1900-01-01' }, U.addDays(wkStart, 1), opt);
    wk.cells = wk.cells.map((cell, index) => Object.assign(cell, { weekday: '一二三四五六日'[index] }));
    const shortDate = date => (+date.slice(5, 7)) + '月' + (+date.slice(8)) + '日';
    wk.title = shortDate(wk.start) + ' – ' + shortDate(wk.end);
    const weekDates = wk.cells.map(cell => cell.date);
    const weekDays = this.groupDays(list.filter(cost => weekDates.includes(cost.date)), range);
    const dayRows = this.data.day ? list.filter(cost => cost.date === this.data.day.date).map(cost => this.row(cost)) : [];
    // 周期账到期属于业务提醒，不展示后台保存状态。
    const due = stats.recurringDue(today);
    // 生效筛选 chip
    const chips = [];
    const f = this.data.f;
    if (f.dir !== 'all') chips.push({ k: 'dir', n: f.dir === 'in' ? '只看收入' : '只看支出' });
    f.cats.forEach(k => chips.push({ k: 'cat:' + k, n: C.catOf(k).name }));
    f.subs.forEach(n => chips.push({ k: 'sub:' + n, n }));
    if (f.amtMin !== '' || f.amtMax !== '') chips.push({ k: 'amt', n: '¥' + (f.amtMin || '0') + '–' + (f.amtMax || '不限') });
    if (f.from || f.to) chips.push({ k: 'time', n: (f.from || '') + ' 起' + (f.to ? ' 至 ' + f.to : '') });
    if (f.onlyDebt) chips.push({ k: 'onlyDebt', n: '只看赊账' });
    if (f.onlyAttach) chips.push({ k: 'onlyAttach', n: '只看带附件' });
    if (f.onlyLinked) chips.push({ k: 'onlyLinked', n: '只看关联记事' });
    if (f.account) chips.push({ k: 'account', n: '账户 · ' + store.accounts.name(f.account) });
    // 筛选用可选项
    const subs = [];
    store.costs.all().forEach(c => { if (c.sub && subs.indexOf(c.sub) < 0) subs.push(c.sub); });
    const plots = store.plots.all().map(p => ({ id: p.id, name: p.name }));
    const scopeName = ledgerRange.title(range);
    const statusParts = [];
    if (due.length) statusParts.push('周期账到期 ' + due.length);
    this.setData({
      days, total, due, chips, subList: subs, plots, scopeName, acctList: store.accounts.items(), filterCats: simpleCatsFor(f.dir),
      cal, calYm, wk, wkStart, weekDays, dayRows,
      statusCount: due.length, statusSummary: statusParts.join(' · '),
      itemCount: list.length, guest: !auth.isAuthenticated(),
      unsettled: Object.assign({}, summary, { receivableText: U.money(summary.receivable), payableText: U.money(summary.payable) }),
      noGrowing: !!range.filter.currentGrowing && !store.seasons.growing().length
    }, () => { this.rememberPosition(position); this._syncDockContext(); });
  },

  calOpt() {
    const range = this.range();
    const list = this.rangeRows(range);
    const entries = list.map(c => ({ date: c.date, amount: ledgerRange.amountFor(c, range), dir: store.dirOf(c) }));
    const logged = [];
    store.db().logs.forEach(l => { if (!l.deletedAt && logged.indexOf(l.date) < 0) logged.push(l.date); });
    let min = U.today();
    store.costs.all().forEach(c => { if (c.date < min) min = c.date; });
    store.db().logs.forEach(l => { if (l.date && l.date < min) min = l.date; });
    return { entries, loggedDates: logged, noSeasonLimit: true, noWeather: true, minYm: min.slice(0, 7), maxYm: U.today().slice(0, 7) };
  },

  // ---------- 搜索 / 导航 ----------
  onQ(e) { this.setData({ searchText: e.detail.value }); },
  onSearch() { this.setData({ q: this.data.searchText.trim() }); this.render(); },
  setView(e) { const position = this._scrollTop || 0; this.setData({ view: e.currentTarget.dataset.v, day: null, dayRows: [] }, () => this.rememberPosition(position)); },
  openCost(e) { this.rememberPosition(); wx.navigateTo({ url: '/pages/cost-edit/cost-edit?id=' + e.currentTarget.dataset.id + '&range=' + encodeURIComponent(JSON.stringify(this.range())) }); },
  addCost() { wx.navigateTo({ url: '/pages/cost-edit/cost-edit' }); },
  // 收支报表与欠款现在是同一页的两个分段；把账本当前范围完整带过去，金额才对得上
  goReport() { wx.navigateTo({ url: '/subpackages/finance/report/report?range=' + encodeURIComponent(JSON.stringify(this.range())) }); },
  goDebt() { wx.navigateTo({ url: '/subpackages/finance/report/report?view=debt&range=' + encodeURIComponent(JSON.stringify(this.range())) }); },
  goStock() { wx.navigateTo({ url: '/subpackages/finance/stock/stock' }); },
  goBudget() { wx.navigateTo({ url: '/subpackages/finance/budget/budget' }); },
  goFunds() { wx.navigateTo({ url: '/subpackages/finance/funds/funds' }); },
  goBalance() { wx.navigateTo({ url: '/subpackages/finance/balance/balance' }); },
  goRecurring() { wx.navigateTo({ url: '/subpackages/finance/recurring/recurring' }); },
  // 连续补账 = 记一笔的「补账模式」：同一套录入能力，日期跟着进度条走
  goCatchup() { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?batch=1' + (this.data.seasonId ? '&seasonId=' + encodeURIComponent(this.data.seasonId) : '') }); },
  goDue() { wx.navigateTo({ url: '/subpackages/finance/recurring/recurring?due=1' }); },
  goAll() { this.data.seasonId = ''; this.setData({ q: '', searchText: '', f: Object.assign({}, EMPTY), timeKey: 'all' }); this.render(); },

  pickScope() {
    const seasons = store.seasons.all();
    const options = [{ name: '全部历史', filter: {} }, { name: '当前在种季', filter: { currentGrowing: true } }]
      .concat(this.data.plots.map(plot => ({ name: plot.name + ' · 全部季', filter: { plotId: plot.id } })))
      .concat(seasons.map(season => ({ name: ((store.plots.get(season.plotId) || {}).name || '地块') + ' · ' + stats.seasonYearLabel(season) + (season.status === 'done' ? ' · 往季' : ''), filter: { seasonId: season.id } })));
    const pick = offset => wx.showActionSheet({
      itemList: options.slice(offset, offset + 5).map(option => option.name).concat(offset + 5 < options.length ? ['更多范围'] : []),
      success: result => {
        if (result.tapIndex === 5) return pick(offset + 5);
        const selected = options[offset + result.tapIndex];
        if (!selected) return;
        const f = Object.assign({}, this.data.f, { plotId: '', seasonId: '', currentGrowing: false }, selected.filter);
        delete f.seasonIds;
        this.data.seasonId = '';
        this.setData({ f }); this.render();
      }
    });
    pick(0);
  },

  // ---------- 日历翻页 ----------
  calPrev() { if (this.data.cal.canPrev) { this.setData({ calYm: stats.shiftYm(this.data.calYm, -1), day: null, dayRows: [] }); this.render(); } },
  calNext() { if (this.data.cal.canNext) { this.setData({ calYm: stats.shiftYm(this.data.calYm, 1), day: null, dayRows: [] }); this.render(); } },
  weekPrev() { this.setData({ wkStart: U.addDays(this.data.wkStart, -7), day: null, dayRows: [] }); this.render(); },
  weekNext() { this.setData({ wkStart: U.addDays(this.data.wkStart, 7), day: null, dayRows: [] }); this.render(); },
  openDay(e) {
    const i = e.currentTarget.dataset.i;
    const cell = (this.data.view === 'week' ? this.data.wk : this.data.cal).cells[i];
    if (!cell || !cell.inMonth || cell.future) return;
    if (this.data.day && this.data.day.date === cell.date) return this.closeDay();
    const rows = this.rangeRows().filter(cost => cost.date === cell.date).map(cost => this.row(cost));
    this.setData({ day: cell, dayRows: rows });
  },
  closeDay() { this.setData({ day: null, dayRows: [] }); },
  addAt(e) { this.setData({ day: null }); wx.navigateTo({ url: '/pages/cost-edit/cost-edit?date=' + e.currentTarget.dataset.date }); },
  editFromDay(e) { this.openCost(e); },

  // ---------- 筛选弹层 ----------
  openFilter() { this.rememberPosition(); this._filterBefore = JSON.parse(JSON.stringify(this.data.f)); this._timeBefore = this.data.timeKey; this.setData({ sheet: 'filter', filterSection: 'dir' }); },
  toggleFilterSection(e) {
    const section = e.currentTarget.dataset.k;
    this.setData({ filterSection: this.data.filterSection === section ? '' : section });
  },
  closeSheet() {
    const patch = { sheet: '' };
    if (this._filterBefore) Object.assign(patch, { f: this._filterBefore, timeKey: this._timeBefore });
    this._filterBefore = null;
    this.setData(patch);
  },
  noop() {},
  fPickDir(e) {
    const dir = e.currentTarget.dataset.k;
    this.setData({ f: Object.assign({}, this.data.f, { dir, cats: [] }), filterCats: simpleCatsFor(dir) });
  },
  fPickCat(e) {
    const key = e.currentTarget.dataset.k;
    this.setData({ f: Object.assign({}, this.data.f, { cats: this.data.f.cats[0] === key ? [] : [key] }) });
  },
  fSettlement(e) {
    const value = e.currentTarget.dataset.k;
    this.setData({ f: Object.assign({}, this.data.f, { onlyDebt: value === 'pending' }) });
  },
  fToggleCat(e) {
    const k = e.currentTarget.dataset.k;
    const cats = this.data.f.cats.slice();
    const i = cats.indexOf(k);
    if (i >= 0) cats.splice(i, 1); else cats.push(k);
    this.setData({ f: Object.assign({}, this.data.f, { cats }) });
  },
  fToggleSub(e) {
    const n = e.currentTarget.dataset.n;
    const subs = this.data.f.subs.slice();
    const i = subs.indexOf(n);
    if (i >= 0) subs.splice(i, 1); else subs.push(n);
    this.setData({ f: Object.assign({}, this.data.f, { subs }) });
  },
  fAmt(e) { const k = e.currentTarget.dataset.k; this.setData({ f: Object.assign({}, this.data.f, { [k]: e.detail.value }) }); },
  fAmtPreset(e) {
    const i = e.currentTarget.dataset.i, p = AMT_PRESETS[i];
    this.setData({ f: Object.assign({}, this.data.f, { amtMin: p.min, amtMax: p.max }) });
  },
  fTime(e) {
    const k = e.currentTarget.dataset.k, t = U.today();
    let from = '', to = '';
    if (k === 'month') from = t.slice(0, 7) + '-01';
    else if (k === 'year') from = t.slice(0, 4) + '-01-01';
    this.setData({ f: Object.assign({}, this.data.f, { from, to: k === 'all' ? '' : t }), timeKey: k });
  },
  fDate(e) { const k = e.currentTarget.dataset.k; this.setData({ f: Object.assign({}, this.data.f, { [k]: e.detail.value }) }); },
  fPlot(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ f: Object.assign({}, this.data.f, { plotId: this.data.f.plotId === id ? '' : id }) });
  },
  fFlag(e) {
    const k = e.currentTarget.dataset.k;
    this.setData({ f: Object.assign({}, this.data.f, { [k]: !this.data.f[k] }) });
  },
  fClear() {
    const current = this.data.f;
    this.setData({
      f: Object.assign({}, EMPTY, { plotId: current.plotId || '', seasonId: current.seasonId || '', currentGrowing: !!current.currentGrowing }),
      timeKey: 'all', filterCats: simpleCatsFor('all')
    });
  },
  pickAcct(e) { this.setData({ f: Object.assign({}, this.data.f, { account: e.currentTarget.dataset.k }) }); },
  fApply() {
    const filter = this.data.f;
    if (filter.from && filter.to && filter.from > filter.to) return U.toast('开始日期不能晚于结束日期');
    if (filter.amtMin !== '' && filter.amtMax !== '' && Number(filter.amtMin) > Number(filter.amtMax)) return U.toast('最低金额不能大于最高金额');
    this._filterBefore = null;
    this.setData({ sheet: '' }); this.render();
  },
  dropChip(e) {
    const k = e.currentTarget.dataset.k, f = Object.assign({}, this.data.f);
    if (k === 'dir') f.dir = 'all';
    else if (k.indexOf('cat:') === 0) f.cats = f.cats.filter(x => x !== k.slice(4));
    else if (k.indexOf('sub:') === 0) f.subs = f.subs.filter(x => x !== k.slice(4));
    else if (k === 'amt') { f.amtMin = ''; f.amtMax = ''; }
    else if (k === 'time') { f.from = ''; f.to = ''; this.data.timeKey = 'all'; }
    else if (k === 'account') f.account = '';
    else f[k] = false;
    this.setData({ f }); this.render();
  }
}, 'pages/ledger/ledger', false));

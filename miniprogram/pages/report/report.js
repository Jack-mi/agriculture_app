// 报表：收支总览 + 支出结构 + 月度趋势 + 按作物（时间口径可切）；欠款台账作为同一页的分段
// 全部由 stats 纯函数本地算，图表用 CSS 柱/占比条，不引图表库
const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const ledgerRange = require('../../utils/ledger-range.js');
const domain = require('../../utils/business-domain.js');
const auth = require('../../utils/auth.js');
const sample = require('../../utils/guest-sample.js');

const SCOPES = [{ k: 'year', n: '今年' }, { k: 'season', n: '指定季' }, { k: 'month', n: '本月' }, { k: 'all', n: '全部' }];
const METHODS = ['微信', '现金', '银行转账'];
const DEBT_TABS = [{ k: 'in', n: '还没收到' }, { k: 'out', n: '还没付' }];

// ---- 欠款分段的只读计算 ----
// 这几个是模块函数而不是 Page 方法：auth.installPages 会给页面对象上的每个方法（包括只被页内调用的辅助方法）
// 套一层游客拦截，游客只能调用白名单里的方法。原欠款页的 render 对游客开放，这里保持同样的可浏览性，
// 同时不让白名单随着辅助方法增多而变长。
// 范围优先用调用方带入的，否则沿用报表当前的范围选择
function debtScope(page) { return page.debtRange || page.reportRange || null; }
function remainingInScope(page, cost) {
  const range = debtScope(page);
  if (!range) return domain.remainingCents(cost) / 100;
  const filter = range.filter;
  if (cost.allocationKind === 'plot') return domain.remainingAllocations(cost).filter(allocation => allocation.attributionState !== 'unassigned' && (!filter.seasonId || allocation.seasonId === filter.seasonId) && (!filter.seasonIds || filter.seasonIds.includes(allocation.seasonId)) && (!filter.plotId || allocation.plotId === filter.plotId)).reduce((sum, allocation) => sum + allocation.amountCents, 0) / 100;
  return domain.remainingAllocations(cost).filter(allocation => allocation.attributionState === 'active' && (!filter.seasonId || allocation.seasonId === filter.seasonId) && (!filter.seasonIds || filter.seasonIds.includes(allocation.seasonId)) && (!filter.plotId || (store.seasons.get(allocation.seasonId) || {}).plotId === filter.plotId)).reduce((sum, allocation) => sum + allocation.amountCents, 0) / 100;
}
function loadDebt(page) {
  const range = debtScope(page);
  const ds = stats.debtSummary();
  const one = page.data.debtTab === 'in' ? ds.receivable : ds.payable;
  const scopedRows = one.rows.filter(row => !range || ledgerRange.matches(row, range));
  const rows = scopedRows.map(r => Object.assign({}, r, {
    remainText: U.money(remainingInScope(page, r)), paidText: r.debt.paidAmount ? U.money(r.debt.paidAmount) : '',
    amountText: U.money(range ? ledgerRange.amountFor(r, range) : store.allocTotal(r)),
    sub: r.sub || '', party: (r.debt && r.debt.party) || '未填对方',
    dateText: U.cnDate(r.date),
    kindText: r.kind
  }));
  // 同一个范围在同一页只叫一个名字：跟随报表范围时沿用报表的范围名，只有入口自带范围时才用账本那套叫法
  const own = !!page.debtRange;
  page.setData({
    today: U.today(), debtScopeName: own ? ledgerRange.title(range) : page.data.scopeName, debtScoped: !!range,
    debtSum: {
      total: U.money(scopedRows.reduce((sum, row) => sum + remainingInScope(page, row), 0)), count: rows.filter(row => !row.settled).length, overdue: rows.filter(row => row.overdue).length,
      dirName: page.data.debtTab === 'in' ? '应收' : '应付'
    },
    debtOpen: rows.filter(r => !r.settled),
    debtClosed: rows.filter(r => r.settled)
  });
}

Page({
  data: {
    view: 'report', scope: 'year', scopeName: '今年', ov: {}, rows: [], st: {}, trend: [], debt: {}, trendTitle: '', financeOpen: false, detailsOpen: false, definitionsOpen: false, breakdown: 'plot',
    debtTabs: DEBT_TABS, debtTab: 'in', debtSum: {}, debtOpen: [], debtClosed: [], debtScoped: false, sheet: '', detail: null, methods: METHODS, acctList: [], settle: { amount: '', date: '', method: '微信', account: '' },
    sample
  },

  onShow() { this.render(); },
  onLoad(query = {}) {
    query = U.recordQuery(query);
    let seasonId = query.seasonId;
    if (!seasonId && query.range) {
      try {
        let range;
        try { range = JSON.parse(query.range); } catch (error) { range = JSON.parse(decodeURIComponent(query.range)); }
        seasonId = range.filter && range.filter.seasonId;
      } catch (error) { U.toast('范围未能读取，显示今年'); }
    }
    if (seasonId && store.seasons.get(seasonId)) this.setData({ scope: 'season', selectedSeasonId: seasonId });
    // 欠款分段：调用方可指定范围与方向（还没收到 / 还没付）
    if (query.view === 'debt') this.setData({ view: 'debt' });
    if (['in', 'out'].includes(query.dir)) this.setData({ debtTab: query.dir });
    if (query.range) {
      try {
        const normalized = ledgerRange.normalize(JSON.parse(decodeURIComponent(query.range)));
        // 空范围（如这笔账详情带过来的 {}）等于不筛选：当作没带，跟随报表范围，避免同一页两个分段显示两个范围名
        const filter = normalized.filter || {};
        const substantive = Object.keys(filter).some(key => { const value = filter[key]; return Array.isArray(value) ? value.length > 0 : value && value !== 'all'; });
        this.debtRange = substantive ? normalized : null;
      }
      catch (error) { this.debtRange = null; U.toast('范围无效，显示当前范围的欠款'); }
    }
    if (query.seasonId && !query.range) this.debtRange = ledgerRange.normalize({ seasonId });
  },

  render() {
    const scope = this.data.scope, today = U.today();
    const g = store.seasons.growing()[0];
    const season = scope === 'season' ? (store.seasons.get(this.data.selectedSeasonId) || g || store.seasons.all()[0]) : null;
    const opt = { today, season };
    const filter = stats.scopeFilter(scope, opt);
    this.reportRange = filter.range;
    const ov = stats.overview(filter, opt);
    const st = stats.structureOf(filter);
    const trend = stats.monthlyTrend(6, filter, today);
    const rows = (this.data.breakdown === 'season' ? stats.bySeasonRows(filter) : stats.byPlotRows(filter)).map(r => Object.assign(r, {
      netText: (r.net >= 0 ? '＋¥' : '−¥') + U.money(Math.abs(r.net)),
      incomeText: '¥' + r.incomeText, expenseText: '¥' + r.expenseText,
      perMuText: r.area ? '¥' + r.perMuNet + '/亩' : ''
    }));
    const ds = ledgerRange.summary(this.reportRange);
    const bSeason = season || g;
    const bud = bSeason ? stats.budgetProgress(bSeason.id) : null;
    const acc = stats.accountRows();
    const bs = stats.balanceSheet();
    const scopeName = scope === 'season' ? ledgerRange.title(this.reportRange) : scope === 'year' ? today.slice(0, 4) + ' 年' : scope === 'month' ? today.slice(0, 7).replace('-', ' 年 ') + ' 月' : '全部历史';
    this.setData({
      ov: Object.assign(ov, { netText2: (ov.net >= 0 ? '＋¥' : '−¥') + U.money(Math.abs(ov.net)) }),
      st, trend, rows, scopeName,
      trendTitle: '月度趋势（近 6 个月）',
      debt: {
        payableText: U.money(ds.payable), receivableText: U.money(ds.receivable),
        payable: ds.payable, receivable: ds.receivable, count: ds.count
      },
      budget: bud ? Object.assign(bud, { barW: Math.min(100, bud.pct), totalText2: U.money(bud.total) }) : null,
      acc, bs, unassigned: stats.unassignedSeasonSummary(filter),
      guest: !auth.isAuthenticated()
    });
    loadDebt(this);
  },

  setView(e) {
    const view = e.currentTarget.dataset.view === 'debt' ? 'debt' : 'report';
    if (view === this.data.view) return;
    this.setData({ view, sheet: '', detail: null, categoryRows: null });
  },

  // ---- 欠款分段：应收（别人欠我）/ 应付（我欠别人），未结在上，支持部分销账 ----
  setDebtTab(e) { this.setData({ debtTab: e.currentTarget.dataset.k }); loadDebt(this); },
  addDebt() { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?debt=1' }); },
  goCost(e) { wx.navigateTo({ url: '/pages/cost-detail/cost-detail?id=' + e.currentTarget.dataset.id + '&range=' + encodeURIComponent(JSON.stringify(debtScope(this) || {})) }); },

  openDetail(e) {
    const id = e.currentTarget.dataset.id;
    const c = store.costs.get(id);
    if (!c) return;
    const d = c.debt || {};
    const amount = store.allocTotal(c);
    const remain = domain.remainingCents(c) === null ? null : domain.remainingCents(c) / 100;
    if (remain === null) return U.toast('结款状态未核对，请先核对原账');
    const allocs = store.costs.allocOf(c);
    const plots = [];
    allocs.forEach(a => { const s = store.seasons.get(a.seasonId); const p = s && store.plots.get(s.plotId); if (p && p.name && plots.indexOf(p.name) < 0) plots.push(p.name); });
    this.setData({
      sheet: 'detail',
      detail: {
        id, amountText: U.money(amount), remain, remainText: U.money(remain),
        scopeRemainText: U.money(remainingInScope(this, c)),
        paidText: d.paidAmount ? U.money(d.paidAmount) : '',
        party: d.party || '未填对方', dueText: d.dueDate ? U.cnDate(d.dueDate) : (d.dueTag || '不约定'),
        overdue: !!(d.dueDate && d.dueDate < U.today() && !d.settled),
        settled: d.settled === true, dateText: U.cnDate(c.date), note: c.note || '',
        kindText: C.catOf(c.cat).name + (c.sub ? ' · ' + c.sub : ''), plot: plots.join('、'),
        attachments: (c.attachments || []).length, paid: +d.paidAmount || 0
      },
      acctList: store.accounts.items(),
      settle: { amount: String(remain), date: U.today(), time: '', method: '微信', account: '', openingChoice: '' }
    });
  },
  closeSheet() { this.setData({ sheet: '', detail: null }); },
  noop() {},
  onSettleAmt(e) { this.setData({ 'settle.amount': e.detail.value }); },
  onSettleDate(e) { this.setData({ 'settle.date': e.detail.value }); },
  onSettleTime(e) { this.setData({ 'settle.time': e.detail.value }); },
  chooseOpening(e) { this.setData({ 'settle.openingChoice': e.currentTarget.dataset.k }); },
  pickMethod(e) { this.setData({ 'settle.method': e.currentTarget.dataset.m }); },
  pickAccount(e) { const account = store.accounts.get(e.currentTarget.dataset.k); this.setData({ 'settle.account': e.currentTarget.dataset.k, 'settle.openingChoice': '', paymentOpening: account && account.openingAsOfAt ? { date: account.openingAsOfAt.slice(0, 10), at: account.openingAsOfAt, revision: account.openingRevision } : null }); },
  doSettle() {
    const d = this.data.detail, s = this.data.settle;
    if (!d) return;
    const cost = store.costs.get(d.id);
    if (!cost || !store.isDebtOpen(cost)) return U.toast('这笔欠款已结清或已删除');
    const amount = Number(s.amount);
    if (!Number.isFinite(amount) || !(amount > 0)) return U.toast('填一下销账金额');
    const remain = domain.remainingCents(cost) / 100;
    if (amount > remain + 0.005) return U.toast('销账不能超过原账剩余款');
    try {
      if (store.executeBusiness) {
        this._paymentId = this._paymentId || U.uid('payment');
        const opening = this.data.paymentOpening;
        if (opening && opening.date === s.date && !s.time && !s.openingChoice) return U.toast('同日起点请核对已含还是之后发生，或填写时刻');
        const payment = { id: this._paymentId, amountCents: domain.moneyCents(s.amount), occurredOn: s.date, timePrecision: s.time ? 'minute' : 'date', method: s.method, ...(s.account ? { accountKey: s.account } : {}) };
        if (s.time) payment.occurredAt = s.date + 'T' + s.time + ':00+08:00';
        if (opening && opening.date === s.date && s.openingChoice) payment.openingInclusion = { openingRevision: opening.revision, included: s.openingChoice === 'included' };
        const outcome = store.executeBusiness('debt.settle', { costId: d.id, payment });
        if (!outcome.ok) return U.toast(outcome.message || '结款未完成，原记录保留');
      }
      this._paymentId = null;
    }
    catch (error) { return U.toast('销账失败，请核对原账剩余款'); }
    U.toast('结款已保存', 'success');
    this.setData({ sheet: '', detail: null });
    this.render();
  },
  urge() {
    const d = this.data.detail;
    const text = d.party + ' 您好，' + d.kindText + ' 的 ¥' + d.remainText + '（约定 ' + d.dueText + '）还没结，方便的时候结一下，谢谢。';
    wx.setClipboardData({ data: text, success: () => U.toast('催款文案已复制，粘到微信发过去') });
  },

  // ---- 收支分段 ----
  pickScope() {
    wx.showActionSheet({ itemList: SCOPES.map(item => item.n), success: result => {
      const option = SCOPES[result.tapIndex];
      if (option) this.setScope({ currentTarget: { dataset: { k: option.k } } });
    } });
  },

  setScope(e) {
    const scope = e.currentTarget.dataset.k;
    if (!SCOPES.some(item => item.k === scope)) return;
    // 范围选择器是页面上唯一的范围控制点：用户一改，欠款分段就跟随报表范围，不再沿用入口带来的固定范围
    this.debtRange = null;
    if (scope !== 'season') { this.setData({ scope }); this.render(); return; }
    const seasons = store.seasons.all();
    if (!seasons.length) return U.toast('还没有种植季');
    const groups = [];
    for (let index = 0; index < seasons.length; index += 5) groups.push(seasons.slice(index, index + 5));
    const pick = groupIndex => wx.showActionSheet({ itemList: groups[groupIndex].map(season => ((store.plots.get(season.plotId) || {}).name || '地块') + ' · ' + stats.seasonYearLabel(season)).concat(groupIndex + 1 < groups.length ? ['更多种植季'] : []), success: result => {
      if (result.tapIndex === groups[groupIndex].length && groups[groupIndex + 1]) return pick(groupIndex + 1);
      if (!groups[groupIndex][result.tapIndex]) return;
      this.setData({ scope, selectedSeasonId: groups[groupIndex][result.tapIndex].id }); this.render();
    } });
    pick(0);
  },
  setBreakdown(e) { this.setData({ breakdown: e.currentTarget.dataset.k === 'season' ? 'season' : 'plot' }); this.render(); },
  toggleDetails() { this.setData({ detailsOpen: !this.data.detailsOpen }); },
  toggleDefinitions() { this.setData({ definitionsOpen: !this.data.definitionsOpen }); },
  toggleFinance() { this.setData({ financeOpen: !this.data.financeOpen }); },
  openCategory(e) {
    const category = e.currentTarget.dataset.k;
    const rows = ledgerRange.rows(this.reportRange).filter(cost => !store.isIncome(cost) && cost.cat === category);
    this.setData({ categoryRows: rows.map(cost => ({ id: cost.id, date: cost.date, title: cost.sub || C.catOf(cost.cat).name, amount: U.money(ledgerRange.amountFor(cost, this.reportRange)) })), categoryName: C.catOf(category).name });
  },
  closeCategory() { this.setData({ categoryRows: null }); },
  openRecord(e) { wx.navigateTo({ url: '/pages/cost-detail/cost-detail?id=' + encodeURIComponent(e.currentTarget.dataset.id) + '&range=' + encodeURIComponent(JSON.stringify(this.reportRange)) }); },
  goLedger() { wx.switchTab({ url: '/pages/ledger/ledger' }); },
  // 待收 / 待付不再跳页：留在本页切到欠款分段的对应方向
  goDebt(e) {
    const dir = (e && e.currentTarget.dataset.dir) === 'out' ? 'out' : 'in';
    // 不另设 debtRange：待收 / 待付始终跟随报表当前范围，范围名也与报表一致
    this.debtRange = null;
    this.setData({ view: 'debt', debtTab: dir });
    loadDebt(this);
    if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  goBudget() {
    const g = store.seasons.get(this.reportRange && this.reportRange.filter.seasonId) || store.seasons.growing()[0] || store.seasons.all()[0];
    wx.navigateTo({ url: '/pages/budget/budget' + (g ? '?seasonId=' + g.id : '') });
  },
  goFunds() { wx.navigateTo({ url: '/pages/funds/funds' }); },
  goBalance() { wx.navigateTo({ url: '/pages/balance/balance' }); },
  goSeason(e) {
    if (e.currentTarget.dataset.id) return wx.navigateTo({ url: '/pages/season/season?id=' + e.currentTarget.dataset.id + '&tab=cost' });
    if (e.currentTarget.dataset.plot) return wx.navigateTo({ url: '/pages/plot-edit/plot-edit?id=' + e.currentTarget.dataset.plot });
    const g = store.seasons.growing()[0] || store.seasons.all()[0];
    if (!g) return U.toast('还没有种植季');
    wx.navigateTo({ url: '/pages/season/season?id=' + g.id + '&tab=cost' });
  }
});

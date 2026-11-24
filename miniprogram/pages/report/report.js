// 报表：收支总览 + 支出结构 + 月度趋势 + 按作物（时间口径可切）
// 全部由 stats 纯函数本地算，图表用 CSS 柱/占比条，不引图表库
const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const ledgerRange = require('../../utils/ledger-range.js');
const auth = require('../../utils/auth.js');
const sample = require('../../utils/guest-sample.js');

const SCOPES = [{ k: 'year', n: '今年' }, { k: 'season', n: '指定季' }, { k: 'month', n: '本月' }, { k: 'all', n: '全部' }];

Page({
  data: { scope: 'year', scopeName: '今年', ov: {}, rows: [], st: {}, trend: [], debt: {}, trendTitle: '', financeOpen: false, detailsOpen: false, definitionsOpen: false, breakdown: 'plot', sample },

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
  },

  pickScope() {
    wx.showActionSheet({ itemList: SCOPES.map(item => item.n), success: result => {
      const option = SCOPES[result.tapIndex];
      if (option) this.setScope({ currentTarget: { dataset: { k: option.k } } });
    } });
  },

  setScope(e) {
    const scope = e.currentTarget.dataset.k;
    if (!SCOPES.some(item => item.k === scope)) return;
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
  noop() {},
  toggleFinance() { this.setData({ financeOpen: !this.data.financeOpen }); },
  openCategory(e) {
    const category = e.currentTarget.dataset.k;
    const rows = ledgerRange.rows(this.reportRange).filter(cost => !store.isIncome(cost) && cost.cat === category);
    this.setData({ categoryRows: rows.map(cost => ({ id: cost.id, date: cost.date, title: cost.sub || C.catOf(cost.cat).name, amount: U.money(ledgerRange.amountFor(cost, this.reportRange)) })), categoryName: C.catOf(category).name });
  },
  closeCategory() { this.setData({ categoryRows: null }); },
  openRecord(e) { wx.navigateTo({ url: '/pages/cost-detail/cost-detail?id=' + encodeURIComponent(e.currentTarget.dataset.id) + '&range=' + encodeURIComponent(JSON.stringify(this.reportRange)) }); },
  goLedger() { wx.switchTab({ url: '/pages/ledger/ledger' }); },
  goDebt(e) { wx.navigateTo({ url: '/pages/debt/debt?range=' + encodeURIComponent(JSON.stringify(this.reportRange)) + '&dir=' + ((e && e.currentTarget.dataset.dir) || 'in') }); },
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

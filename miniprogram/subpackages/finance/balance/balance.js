// 资产负债总览：资产 = 账户余额 + 库存估值 + 应收；负债 = 应付
// 全部由 stats.balanceSheet 本地算，复用资金账户 / 库存 / 欠款三处现有数据
const store = require('../../../utils/store.js');
const stats = require('../../../utils/stats.js');
const U = require('../../../utils/util.js');

Page({
  data: { bs: {} },

  onShow() { this.render(); },

  render() {
    const bs = stats.balanceSheet();
    const coverage = require('../../../utils/business-domain.js').accountSummary(store.db(), U.today());
    bs.coverageKnown = coverage.every(account => account.complete) && store.stock.items().every(item => item.valuationQuality === 'complete');
    bs.cutoff = U.today();
    bs.netNeg = bs.net < 0;
    // 两处合计（资产合计 / 负债合计）和净资产、总资产、总负债是同一批数字，重复，已删。
    // 资金账户余额 / 库存估值的两行小字说明也删了——底部那条口径说明已经讲清楚。
    bs.assetRows = [
      { name: '资金账户余额', hint: '', value: bs.cash, text: bs.cashText, go: 'funds' },
      { name: '家里农资 · 按成本估值', hint: '缺价格的物品不补零估值', value: bs.stockValue, text: bs.stockValueText, go: 'stock' },
      { name: '还没收到的钱', hint: bs.receivableCount + ' 笔未结', value: bs.receivable, text: bs.receivableText, go: 'receivable' }
    ];
    bs.liabRows = [
      { name: '还没付的钱', hint: bs.payableCount + ' 笔未结', value: bs.payable, text: bs.payableText, go: 'payable' }
    ];
    this.setData({ bs });
  },

  go(e) {
    const k = e.currentTarget.dataset.go;
    if (k === 'funds') return wx.navigateTo({ url: '/subpackages/finance/funds/funds' });
    if (k === 'stock') return wx.navigateTo({ url: '/subpackages/finance/stock/stock' });
    if (k === 'receivable' || k === 'payable') return wx.navigateTo({ url: '/subpackages/finance/report/report?view=debt&dir=' + (k === 'payable' ? 'out' : 'in') });
  }
});

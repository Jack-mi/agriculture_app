// 欠款台账：应收（别人欠我）/ 应付（我欠别人），未结在上，支持部分销账
const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const ledgerRange = require('../../utils/ledger-range.js');
const domain = require('../../utils/business-domain.js');
const auth = require('../../utils/auth.js');
const sample = require('../../utils/guest-sample.js');

const METHODS = ['微信', '现金', '银行转账'];

Page({
  data: { tabs: [{ k: 'in', n: '还没收到' }, { k: 'out', n: '还没付' }], tab: 'in', sum: {}, open: [], closed: [], sheet: '', detail: null, methods: METHODS, acctList: [], settle: { amount: '', date: '', method: '微信', account: '' }, sample },

  onLoad(q) {
    if (q && ['in', 'out'].includes(q.dir)) this.setData({ tab: q.dir });
    if (q && q.seasonId) this.range = ledgerRange.normalize({ seasonId: U.recordQuery(q).seasonId });
    if (q && q.range) { try { this.range = ledgerRange.normalize(JSON.parse(decodeURIComponent(q.range))); } catch (error) { this.range = null; U.toast('范围无效，显示全局欠款'); } }
  },
  onShow() { this.render(); },
  remainingInScope(cost) {
    if (!this.range) return domain.remainingCents(cost) / 100;
    const filter = this.range.filter;
    if (cost.allocationKind === 'plot') return domain.remainingAllocations(cost).filter(allocation => allocation.attributionState !== 'unassigned' && (!filter.seasonId || allocation.seasonId === filter.seasonId) && (!filter.seasonIds || filter.seasonIds.includes(allocation.seasonId)) && (!filter.plotId || allocation.plotId === filter.plotId)).reduce((sum, allocation) => sum + allocation.amountCents, 0) / 100;
    return domain.remainingAllocations(cost).filter(allocation => allocation.attributionState === 'active' && (!filter.seasonId || allocation.seasonId === filter.seasonId) && (!filter.seasonIds || filter.seasonIds.includes(allocation.seasonId)) && (!filter.plotId || (store.seasons.get(allocation.seasonId) || {}).plotId === filter.plotId)).reduce((sum, allocation) => sum + allocation.amountCents, 0) / 100;
  },

  render() {
    const ds = stats.debtSummary();
    const one = this.data.tab === 'in' ? ds.receivable : ds.payable;
    const scopedRows = one.rows.filter(row => !this.range || ledgerRange.matches(row, this.range));
    const rows = scopedRows.map(r => Object.assign({}, r, {
      remainText: U.money(this.remainingInScope(r)), paidText: r.debt.paidAmount ? U.money(r.debt.paidAmount) : '',
      amountText: U.money(this.range ? ledgerRange.amountFor(r, this.range) : store.allocTotal(r)),
      sub: r.sub || '', party: (r.debt && r.debt.party) || '未填对方',
      dateText: U.cnDate(r.date),
      kindText: r.kind
    }));
    this.setData({
      today: U.today(), scopeName: ledgerRange.title(this.range), scoped: !!this.range,
      sum: {
        total: U.money(scopedRows.reduce((sum, row) => sum + this.remainingInScope(row), 0)), count: rows.filter(row => !row.settled).length, overdue: rows.filter(row => row.overdue).length,
        dirName: this.data.tab === 'in' ? '应收' : '应付'
      },
      open: rows.filter(r => !r.settled),
      closed: rows.filter(r => r.settled),
      guest: !auth.isAuthenticated()
    });
  },

  setTab(e) { this.setData({ tab: e.currentTarget.dataset.k }); this.render(); },
  addDebt() { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?debt=1' }); },
  goCost(e) { wx.navigateTo({ url: '/pages/cost-detail/cost-detail?id=' + e.currentTarget.dataset.id + '&range=' + encodeURIComponent(JSON.stringify(this.range || {})) }); },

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
        scopeRemainText: U.money(this.remainingInScope(c)),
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
    U.toast('结款已存本机', 'success');
    this.setData({ sheet: '', detail: null });
    this.render();
  },
  urge() {
    const d = this.data.detail;
    const text = d.party + ' 您好，' + d.kindText + ' 的 ¥' + d.remainText + '（约定 ' + d.dueText + '）还没结，方便的时候结一下，谢谢。';
    wx.setClipboardData({ data: text, success: () => U.toast('催款文案已复制，粘到微信发过去') });
  }
});

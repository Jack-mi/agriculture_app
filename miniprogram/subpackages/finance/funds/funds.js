// 资金账户：钱在哪个口袋（现金 / 微信 / 银行卡…）
// 账户列表挂在 tags 单文档；余额 = 期初 + Σ收入 − Σ支出（按分摊后金额，没挂账户的账不计入）
const store = require('../../../utils/store.js');
const stats = require('../../../utils/stats.js');
const U = require('../../../utils/util.js');
const domain = require('../../../utils/business-domain.js');

const SCOPES = [{ k: 'all', n: '全部' }, { k: 'year', n: '今年' }, { k: 'month', n: '本月' }];

Page({
  data: { scopes: SCOPES, scope: 'all', scopeName: '全部', sum: {}, rows: [], edit: [] },

  onShow() { this.render(); },

  render() {
    const scope = this.data.scope;
    const today = U.today();
    const filter = scope === 'year' ? (c => c.date.slice(0, 4) === today.slice(0, 4))
      : scope === 'month' ? (c => c.date.slice(0, 7) === today.slice(0, 7)) : null;
    const sum = stats.accountRows(filter);
    const authoritative = domain.accountSummary(store.db(), today);
    const edit = sum.rows.map(r => ({
      ...(store.accounts.get(r.key) || {}),
      key: r.key, name: r.name, initText: r.init ? String(r.init) : '',
      openingText: (store.accounts.get(r.key) || {}).openingCents === undefined ? (r.init ? String(r.init) : '') : String(store.accounts.get(r.key).openingCents / 100),
      openingDate: (store.accounts.get(r.key) || {}).openingDate || '',
      openingAsOfAt: (store.accounts.get(r.key) || {}).openingAsOfAt || '',
      openingKnown: (store.accounts.get(r.key) || {}).openingKnown === true,
      incomeText: r.incomeText, expenseText: r.expenseText,
      netText: (r.net >= 0 ? '＋' : '−') + U.money(Math.abs(r.net)),
      balanceText: r.balanceText, count: r.count, neg: r.balance < 0,
      coverage: authoritative.find(item => item.key === r.key) || null
    }));
    this.setData({ sum, edit, today, completeAccounts: authoritative.every(row => row.complete), scopeName: (SCOPES.find(s => s.k === scope) || {}).n });
  },

  setScope(e) { this.setData({ scope: e.currentTarget.dataset.k }); this.render(); },

  onIn(e) {
    const i = +e.currentTarget.dataset.i, k = e.currentTarget.dataset.k;
    const edit = this.data.edit.slice();
    edit[i][k === 'init' ? 'initText' : k] = e.detail.value;
    if (k === 'openingDate') edit[i].openingAsOfAt = '';
    this.setData({ edit });
  },
  toggleOpening(e) { const index = Number(e.currentTarget.dataset.i); const edit = this.data.edit.slice(); edit[index] = Object.assign({}, edit[index], { openingKnown: !edit[index].openingKnown }); this.setData({ edit }); },
  startNow(e) {
    const index = Number(e.currentTarget.dataset.i);
    const edit = this.data.edit.slice();
    const now = new Date();
    const pad = number => String(number).padStart(2, '0');
    edit[index] = Object.assign({}, edit[index], { openingKnown: true, openingDate: U.today(), openingAsOfAt: U.today() + 'T' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '+08:00' });
    this.setData({ edit });
  },

  add() {
    const edit = this.data.edit.concat([{ key: U.uid('account'), name: '', initText: '', openingText: '', openingKnown: false, openingDate: '', openingAsOfAt: '', incomeText: '0.00', expenseText: '0.00', netText: '＋0.00', balanceText: '0.00', count: 0, neg: false }]);
    this.setData({ edit });
  },

  move(e) {
    const index = Number(e.currentTarget.dataset.i), direction = Number(e.currentTarget.dataset.direction);
    const target = index + direction;
    if (!Number.isInteger(index) || index < 0 || index >= this.data.edit.length || ![-1, 1].includes(direction) || target < 0 || target >= this.data.edit.length) return;
    const edit = this.data.edit.slice();
    const row = edit.splice(index, 1)[0];
    edit.splice(target, 0, row);
    this.setData({ edit });
  },

  del(e) {
    const i = +e.currentTarget.dataset.i;
    const gone = this.data.edit[i];
    if (!gone) return;
    if (this.referenced(gone.key)) return U.toast('账户仍被账目或周期账引用，不能删除');
    if (this.data.edit.length <= 1) return U.toast('至少留一个账户');
    wx.showModal({
      title: '删掉这个账户',
      content: '确认删除未被引用的「' + (gone.name || '未命名') + '」？',
      success: r => {
        if (!r.confirm) return;
        if (this.referenced(gone.key)) return U.toast('账户已被引用，不能删除');
        this.setData({ edit: this.data.edit.filter(row => row !== gone) });
      }
    });
  },

  referenced(key) {
    return !!key && ((store.db().costs || []).some(cost => cost.account === key || cost.accountKey === key || (cost.settlements || []).some(payment => payment.accountKey === key || payment.account === key)) || store.recurring.items().some(rec => rec.account === key || rec.accountKey === key));
  },

  persist() {
    const previous = store.accounts.items();
    const listPatch = this.data.edit.flatMap(row => {
      const original = previous.find(item => item.key === row.key);
      const values = { name: row.name.trim() };
      if (!original || (original.openingKnown === true) !== row.openingKnown) values.openingKnown = row.openingKnown;
      if (row.openingKnown) Object.assign(values, { openingCents: domain.moneyCents(row.openingText, true), openingDate: row.openingDate, openingAsOfAt: row.openingAsOfAt || null });
      else if (!original) Object.assign(values, { openingCents: 0, openingDate: null, openingAsOfAt: null });
      if (original) for (const field of Object.keys(values)) if (JSON.stringify(values[field] ?? null) === JSON.stringify(original[field] ?? null)) delete values[field];
      return Object.keys(values).length ? [{ operation: original ? 'update' : 'create', accountKey: row.key, values }] : [];
    });
    previous.filter(item => !this.data.edit.some(row => row.key === item.key)).forEach(item => listPatch.push({ operation: 'remove', accountKey: item.key }));
    const order = this.data.edit.map(row => row.key);
    if (JSON.stringify(order) !== JSON.stringify(previous.map(row => row.key))) listPatch.push({ operation: 'reorder', accountKey: order[0], order });
    if (!listPatch.length) return;
    if (!store.executeBusiness) throw new Error('business_not_ready');
    const result = store.executeBusiness('accounts.update', { listPatch });
    if (!result.ok) throw new Error(result.message || 'account_conflict');
  },

  save() {
    if (!this.data.edit.length) return U.toast('至少留一个账户');
    if (this.data.edit.some(r => !(r.name || '').trim())) return U.toast('账户名不能空');
    if (this.data.edit.some(r => !Number.isFinite(Number(r.initText)))) return U.toast('期初余额无效');
    if (this.data.edit.some(row => row.openingKnown && (!row.openingText || !row.openingDate || row.openingDate > U.today()))) return U.toast('请明确起点余额和日期，可填负余额');
    if (store.accounts.items().some(account => !this.data.edit.some(row => row.key === account.key) && this.referenced(account.key))) return U.toast('账户仍被引用，不能删除');
    try { this.persist(); } catch (error) { return U.toast('保存失败，请核对账户引用'); }
    U.toast('账户已保存');
    this.render();
  }
});

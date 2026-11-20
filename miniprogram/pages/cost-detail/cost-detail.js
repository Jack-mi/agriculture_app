// 一笔账的详情（F8）：怎么算的 / 分摊到哪 / 结款 / 备注 / 附件，从这儿去编辑或删除
// 说明：操作留痕（costs[i].audit）仍在写数据（回收站/审计口径用），但按用户要求不在界面上展示
const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const attach = require('../../utils/attach.js');
const sync = require('../../utils/sync.js');
const auth = require('../../utils/auth.js');
const domain = require('../../utils/business-domain.js');

Page({
  data: { id: '', c: {}, allocs: [], allocText: '', atts: [], fileReadError: false, debt: null, pending: 0, log: null, noteOpen: false, noteDraft: '' },

  onLoad(q) { q = U.recordQuery(q); if (q.id) this.setData({ id: q.id }); if (q.range) { try { this.range = JSON.parse(decodeURIComponent(q.range)); } catch (error) {} } },
  onShow() { this.render(); },
  onUnload() { this._fileGeneration++; },

  render() {
    const generation = this._fileGeneration = (this._fileGeneration || 0) + 1;
    const c = store.costs.get(this.data.id);
    if (!c || c.deletedAt) { wx.navigateBack(); return; }
    const inc = store.isIncome(c);
    const plotMode = c.allocationKind === 'plot';
    const grouped = {};
    store.costs.allocOf(c).forEach(a => {
      if (inc || !plotMode) return;
      const id = store.costs.allocationPlotId(a);
      if (!id) return;
      if (!grouped[id]) grouped[id] = Object.assign({}, a, { amount: 0 });
      grouped[id].amount += a.amount;
    });
    const allocs = (inc || !plotMode ? store.costs.allocOf(c) : Object.keys(grouped).map(id => grouped[id])).map(a => {
      const s = store.seasons.get(a.seasonId);
      const p = inc || !plotMode ? s && store.plots.get(s.plotId) : store.plots.get(store.costs.allocationPlotId(a));
      return {
        key: inc || !plotMode ? a.seasonId : store.costs.allocationPlotId(a), seasonId: a.seasonId, amount: U.money(a.amount),
        name: p ? p.name : '（季已删除）', crop: s ? C.cropOf(s.crop).name : '', year: s ? stats.seasonYearLabel(s) : ''
      };
    });
    const debt = c.debt ? {
      party: c.debt.party, settled: c.debt.settled === true,
      dueText: c.debt.dueDate ? U.cnDate(c.debt.dueDate) : (c.debt.dueTag || '不约定'),
      paidText: c.debt.paidAmount ? U.money(c.debt.paidAmount) : '',
      open: !c.debt.settled
    } : null;
    const log = c.logId ? store.logs.get(c.logId) : null;
    const settlement = domain.settlementOf(c);
    const remaining = domain.remainingCents(c);
    const atts = (c.attachments || []).map(a => ({ name: a.name || '照片', fileID: a.fileID || '', src: a.localPath || '', uploaded: !!a.fileID, pending: !a.fileID && !!a.localPath, loading: !!a.fileID, error: false }));
    this.setData({
      c: {
        id: c.id, inc, plotMode, dateText: U.cnDate(c.date) + ' ' + U.weekday(c.date),
        catName: C.catOf(c.cat).name, sub: c.sub || '', note: c.note || '',
        icon: C.iconOf(c.sub, c.cat, 'w'),
        amount: U.money(store.allocTotal(c)), calc: stats.calcText(c),
        scopeAmount: this.range ? U.money(require('../../utils/ledger-range.js').amountFor(c, this.range)) : '',
        originalTotal: c.originalTotal ? U.money(c.originalTotal) : '',
        shared: allocs.length > 1, expr: c.expr || ''
      },
      allocs, allocText: allocs.length > 1 ? '按' + ((C.SPLIT_MODES.find(m => m.key === c.split) || {}).name || '手动') + '分摊' : '',
      debt, log: log ? { id: log.id, text: (log.ops || []).join('、') || log.text || '记事', date: U.cnDate(log.date) } : null,
      atts, fileReadError: false,
      pending: attach.pendingCount(c),
      settlementSummary: ({ unknown: '还没核对结款', unpaid: inc ? '还没收到' : '还没付', partial: '已结一部分', paid: '全部结清' }[settlement.state] || '') + ' · 已结 ¥' + U.money(domain.paidCents(c) / 100) + (remaining === null ? ' · 剩余未知' : ' · 剩余 ¥' + U.money(remaining / 100)),
      payments: (c.settlements || []).map(payment => ({ id: payment.id, date: payment.occurredOn || payment.date || '日期未明', amount: U.money(payment.amountCents === undefined ? payment.amount : payment.amountCents / 100), account: store.accounts.name(payment.accountKey || payment.account) || '未挂账户', time: payment.occurredAt || '' })),
      soldQtySummary: c.cat === 'grain' && inc ? allocs.map(allocation => { const quantity = domain.grainQuantity(c, allocation.seasonId); return allocation.name + ' ' + (quantity.known ? quantity.quantity + '斤' : '售出斤数待核对'); }).join(' · ') : '',
      saveState: store.business.recordState('costs', c.id)
    });
    if (atts.some(a => a.fileID)) this.loadAttachments(atts, generation);
  },

  async loadAttachments(atts, generation) {
    const snapshot = auth.requireSession();
    const fileIDs = [...new Set(atts.map(a => a.fileID).filter(Boolean))];
    const urls = {};
    try {
      for (let index = 0; index < fileIDs.length; index += 20) Object.assign(urls, await sync.fileURLs(fileIDs.slice(index, index + 20)));
    } catch (error) {}
    try { auth.check(snapshot); } catch (error) { return; }
    if (generation !== this._fileGeneration) return;
    const resolved = atts.map(a => a.fileID ? Object.assign({}, a, { src: urls[a.fileID] || a.src, loading: false, error: !urls[a.fileID] }) : a);
    this.setData({ atts: resolved, fileReadError: resolved.some(a => a.error) });
  },
  onAttachmentError(e) {
    const index = e.currentTarget.dataset.i;
    if (this.data.atts[index] && this.data.atts[index].src === e.currentTarget.dataset.src) this.setData({ ['atts[' + index + '].src']: '', ['atts[' + index + '].error']: true, fileReadError: true });
  },
  retryFileRead() { this.render(); },

  edit() { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?id=' + this.data.id }); },
  noop() {},
  // 备注就在这一页改：开弹层 → 保存回写（不跳「记一笔」）
  openNote() { this.setData({ noteOpen: true, noteDraft: this.data.c.note || '' }); },
  closeNote() { this.setData({ noteOpen: false }); },
  onNoteDraft(e) { this.setData({ noteDraft: e.detail.value }); },
  saveNote() {
    const c = store.costs.get(this.data.id);
    if (!c) { this.setData({ noteOpen: false }); return; }
    const note = (this.data.noteDraft || '').trim();
    // 传副本，store.costs.save 才拿得到"旧值"做留痕比对（留痕只在数据里，界面不展示）
    try { store.executeBusiness('cost.update', { id: c.id, patch: { note } }); }
    catch (error) { return U.toast('保存失败，原备注保留'); }
    this.setData({ noteOpen: false, noteDraft: note });
    U.toast('备注保存了');
    this.render();
  },
  async openAtt(e) {
    const snapshot = auth.requireSession(), generation = this._fileGeneration;
    const index = e.currentTarget.dataset.i;
    if (!this.data.atts[index]) return;
    if (this.data.atts[index].fileID) await this.loadAttachments(this.data.atts, generation);
    try { auth.check(snapshot); } catch (error) { return; }
    if (generation !== this._fileGeneration) return;
    const a = this.data.atts[index];
    if (!a || !a.src) return U.toast('附件加载未完成，请联网后重试');
    wx.previewImage({ urls: this.data.atts.map(x => x.src).filter(Boolean), current: a.src, fail: () => {
      try { auth.check(snapshot); } catch (error) { return; }
      U.toast('照片打开失败，请重试加载');
    } });
  },
  goLog() { wx.navigateTo({ url: '/pages/log-edit/log-edit?id=' + this.data.log.id }); },
  goDebt() { wx.navigateTo({ url: '/pages/debt/debt?dir=' + (this.data.c.inc ? 'in' : 'out') + '&range=' + encodeURIComponent(JSON.stringify(this.range || {})) }); },
  retryUpload() {
    attach.flush(this.data.id).then(n => { U.toast(n ? '传上去 ' + n + ' 张' : '还没传成功，联网后自动重试'); this.render(); });
  },
  del() {
    const session = auth.requireSession(), id = this.data.id, version = domain.version(store.costs.get(id));
    if (!version) return;
    wx.showModal({
      title: '删除这笔账', content: '移入回收站，可以恢复；不会改变结款和分摊历史。', confirmText: '移入回收', confirmColor: '#B3372B',
      success: result => {
        if (!result.confirm) return;
        try {
          auth.check(session);
          if (this.data.id !== id || domain.version(store.costs.get(id)) !== version) return U.toast('账目已变化，请重新确认');
          store.executeBusiness('cost.remove', { costId: id });
        } catch (error) { return U.toast('删除未完成，原账保留'); }
        U.toast('已删除，可在「我的 → 回收站」恢复');
        setTimeout(() => wx.navigateBack(), 450);
      }
    });
  }
});

// 收获：产量（一个总数 / 按地块分行，两种都留）+ 顺手把卖粮收入记了
const store = require('../../utils/store.js');
const stats = require('../../utils/stats.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const pref = require('../../utils/pref.js');
const domain = require('../../utils/business-domain.js');

const PARTY_KEY = 'guyuji_debt_parties';
const SETTLE = [{ k: 'unknown', n: '还没核对' }, { k: 'unpaid', n: '还没收到' }, { k: 'partial', n: '收到一部分' }, { k: 'paid', n: '全部收齐' }];

function parties() { try { return wx.getStorageSync(pref.accountKey(PARTY_KEY)) || []; } catch (e) { return []; } }
function pushParty(n) {
  n = (n || '').trim(); if (!n) return parties();
  const list = parties().filter(x => x !== n); list.unshift(n);
  const next = list.slice(0, 8);
  try { wx.setStorageSync(pref.accountKey(PARTY_KEY), next); } catch (e) {}
  return next;
}

// 原生 ActionSheet 最多 6 项，每页放 5 个地块和一个「更多」。
function pickPlot(items, onPick) {
  const pick = offset => {
    const page = items.slice(offset, offset + 5);
    wx.showActionSheet({
      itemList: page.map(item => item.name).concat(offset + 5 < items.length ? ['更多地块'] : []),
      success: result => {
        if (result.tapIndex === page.length && offset + 5 < items.length) return pick(offset + 5);
        const plot = items[offset + result.tapIndex];
        if (plot) onPick(plot);
      }
    });
  };
  pick(0);
}

Page({
  data: {
    id: '', date: '', today: '', sowDate: '', yieldJin: '', note: '', preview: {}, area: 0, perMu: '',
    rows: [], rowTotal: 0, rowTotalText: '0', plotName: '', cropName: '',
    // 收入
    withIncome: false, price: '', soldQty: '', saleAmount: '', paidAmount: '', saleDate: '', paymentDate: '', settle: 'unknown', party: '', partyList: [], settleOpts: SETTLE, saleSelection: '', sales: [], saving: false,
    incomeText: '', netText: '', netPos: true, plotOptions: [], account: '', acctList: [], saleCostId: '', legacyHarvest: false, confirmNewIncome: false
  },

  onLoad(q) {
    q = U.recordQuery(q);
    const s = store.seasons.get(q.id);
    if (!s) { wx.navigateBack(); return; }
    const plot = store.plots.get(s.plotId) || {};
    const crop = C.cropOf(s.crop);
    const rows = (s.harvestRows || []).map(r => {
      const p = store.plots.get(r.plotId) || {};
      return { seasonId: r.seasonId || (r.plotId === s.plotId ? s.id : ''), plotId: r.plotId, date: r.date || s.harvestDate || U.today(), name: p.name || '未命名地块', area: +p.area || 0, jin: String(r.yieldJinDecimal === undefined ? r.jin || '' : r.yieldJinDecimal), perMu: p.area && r.jin ? Math.round(r.jin / p.area) : '' };
    });
    const others = store.seasons.growing().filter(season => season.id !== s.id && season.crop === s.crop).map(season => ({ id: season.plotId, seasonId: season.id, name: (store.plots.get(season.plotId) || {}).name || '地块' }));
    const sale = s.saleCostId && store.costs.get(s.saleCostId);
    this.setData({
      id: s.id, sowDate: s.sowDate, today: U.today(), area: plot.area || 0, plotName: plot.name || '未命名地块',
      cropName: crop.name, date: s.harvestDate || U.today(), yieldJin: s.yieldJin ? String(s.yieldJin) : '',
      note: s.harvestNote || '', rows, partyList: parties(), dueTags: C.DUE_TAGS, plotOptions: others,
      saleCostId: s.saleCostId || '', legacyHarvest: !!s.harvestDate,
      withIncome: false, saleDate: U.today(), paymentDate: U.today(),
      sales: store.costs.bySeason(s.id).filter(cost => store.isIncome(cost) && cost.cat === 'grain').map(cost => ({ id: cost.id, date: cost.date, amountText: U.money(domain.totalCents(cost) / 100) })),
      price: sale && sale.calc ? String(sale.calc.unitPrice || '') : '',
      party: sale && sale.debt ? sale.debt.party || '' : '', settle: 'unknown',
      account: sale && sale.account || '', acctList: store.accounts.items()
    });
    this.calc();
  },

  calc() {
    const s = Object.assign({}, store.seasons.get(this.data.id), { status: 'done', harvestDate: this.data.date });
    const ws = stats.weatherSeries(s);
    const cs = stats.costSummary(s.id);
    // 分行填了就以分行为准（合计 = 各块之和），没填就用上面那个总数
    const rows = this.data.rows.map(r => Object.assign({}, r, {
      perMu: r.area && parseFloat(r.jin) > 0 ? Math.round(parseFloat(r.jin) / r.area) : ''
    }));
    const rowSum = Math.round(rows.reduce((a, r) => a + (parseFloat(r.jin) || 0), 0) * 100) / 100;
    const manual = parseFloat(this.data.yieldJin) || 0;
    const y = rows.length ? rowSum : manual;
    const price = parseFloat(this.data.price) || 0;
    const income = this.data.saleAmount ? Number(this.data.saleAmount) : Math.round(price * (Number(this.data.soldQty) || 0) * 100) / 100;
    const net = Math.round((income - cs.total) * 100) / 100;
    this.setData({
      rows,
      rowTotal: rowSum, rowTotalText: U.money(rowSum),
      incomeText: U.money(income), netText: U.money(Math.abs(net)), netPos: net >= 0,
      preview: {
        days: U.diffDays(s.sowDate, this.data.date) + 1, gdd: ws.gdd, rain: ws.rain, missing: ws.missing,
        cost: cs.totalText, costNum: cs.total,
        costPerJin: y > 0 && cs.total ? (cs.total / y).toFixed(2) : '',
        income, net, incomeText: U.money(income), netText: U.money(Math.abs(net)), netPos: net >= 0
      },
      perMu: y > 0 && this.data.area ? Math.round(y / this.data.area) : ''
    });
  },

  onDate(e) { this.setData({ date: e.detail.value }); this.calc(); },
  onYield(e) { this.setData({ yieldJin: e.detail.value }); this.calc(); },
  onNote(e) { this.setData({ note: e.detail.value }); },
  onPrice(e) { this.setData({ price: e.detail.value }); this.calc(); },
  onSaleField(e) { this.setData({ [e.currentTarget.dataset.k]: e.detail.value }); this.calc(); },
  sellAll() { if (this.data.rows.length) return U.toast('多季收获请分别核对销售'); this.setData({ soldQty: this.data.yieldJin }); this.calc(); },
  onRowDate(e) { const rows = this.data.rows.slice(); rows[e.currentTarget.dataset.i] = Object.assign({}, rows[e.currentTarget.dataset.i], { date: e.detail.value }); this.setData({ rows }); },
  newSale() { this.setData({ saleSelection: 'new', saleCostId: '', soldQty: '', price: '', saleAmount: '', paidAmount: '', party: '', account: '', settle: 'unknown' }); this.calc(); },
  onShow() {
    if (!this.data.id) return;
    this.setData({ sales: store.costs.bySeason(this.data.id).filter(cost => store.isIncome(cost) && cost.cat === 'grain').map(cost => ({ id: cost.id, date: cost.date, amountText: U.money(domain.totalCents(cost) / 100) })) });
  },
  openSale(e) { wx.navigateTo({ url: '/pages/cost-detail/cost-detail?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  onRowJin(e) {
    const i = e.currentTarget.dataset.i;
    const jin = e.detail.value;
    const rows = this.data.rows.slice();
    rows[i] = Object.assign({}, rows[i], { jin });
    this.setData({ rows });
    this.calc();
  },
  toggleIncome() { this.setData({ withIncome: !this.data.withIncome }); this.calc(); },
  pickSettle(e) { this.setData({ settle: e.currentTarget.dataset.k }); this.calc(); },
  onParty(e) { this.setData({ party: e.detail.value }); },
  pickParty(e) { this.setData({ party: e.currentTarget.dataset.n }); },
  // 按地块分行（选填）
  addRow(e) {
    const own = store.seasons.get(this.data.id).plotId;
    const add = id => {
      const p = store.plots.get(id);
      if (!p) return;
      let rows = this.data.rows.slice();
      if (!rows.some(r => r.plotId === own)) {
        const op = store.plots.get(own) || {};
        rows.unshift({ seasonId: this.data.id, plotId: op.id, date: this.data.date, name: op.name, area: +op.area || 0, jin: this.data.yieldJin || '', perMu: '' });
      }
      const target = this.data.plotOptions.find(option => option.id === id);
      if (!target) return U.toast('请明确该地块的种植季');
      rows = rows.concat([{ seasonId: target.seasonId, plotId: id, date: U.today(), name: p.name, area: +p.area || 0, jin: '', perMu: '' }])
        .filter((r, i, a) => a.findIndex(x => x.plotId === r.plotId) === i);
      this.setData({ rows });
      this.calc();
    };
    const pre = e.currentTarget.dataset.id;
    if (pre) return add(pre);
    const opts = this.data.plotOptions.filter(p => !this.data.rows.some(r => r.plotId === p.id));
    if (!opts.length) return U.toast(this.data.plotOptions.length ? '地块都加上了' : '只有一个地块，直接填上面的总数就行');
    pickPlot(opts, plot => add(plot.id));
  },
  delRow(e) {
    const i = e.currentTarget.dataset.i;
    this.setData({ rows: this.data.rows.filter((_, k) => k !== i) });
    this.calc();
  },
  useManual() { this.setData({ rows: [] }); this.calc(); },
  pickAccount(e) { this.setData({ account: e.currentTarget.dataset.key }); },
  reviewSale() {
    this.setData({ withIncome: true });
    const choices = store.costs.bySeason(this.data.id).filter(cost => store.isIncome(cost) && cost.cat === 'grain' && !cost.deletedAt);
    const actions = choices.slice(0, 4).map(cost => cost.date + ' · ¥' + U.money(store.allocTotal(cost)) + ' · ' + (cost.sub || '卖粮')).concat(['明确新增一笔粮款', '只更正产量，不改粮款']);
    wx.showActionSheet({ itemList: actions, success: result => {
      if (result.tapIndex < Math.min(choices.length, 4)) {
        const cost = choices[result.tapIndex];
        wx.navigateTo({ url: '/pages/cost-edit/cost-edit?id=' + encodeURIComponent(cost.id) });
        this.setData({ withIncome: false });
      } else if (result.tapIndex === Math.min(choices.length, 4)) this.newSale();
      else this.setData({ withIncome: false });
      this.calc();
    } });
  },

  save() {
    if (this.data.saving || this._committed) return;
    const d = this.data;
    const rowSum = d.rows.reduce((a, r) => a + (parseFloat(r.jin) || 0), 0);
    const y = d.rows.length ? Math.round(rowSum * 100) / 100 : parseFloat(d.yieldJin);
    if (!(y > 0) || !Number.isFinite(y) || !d.rows.length && !/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(d.yieldJin)) return U.toast('请填写有效产量，最多六位小数');
    if (d.date < d.sowDate || d.date > U.today()) return U.toast('收获日期须在播种日至今天之间');
    if (d.rows.some(row => !row.seasonId || !/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(row.jin) || !(+row.jin > 0))) return U.toast('每行须明确原种植季和有效产量');
    if (d.rows.some(row => { const season = store.seasons.get(row.seasonId); return !season || row.date < season.sowDate || row.date > U.today(); })) return U.toast('请核对每行收获日期');
    const price = parseFloat(d.price) || 0;
    if (d.withIncome && d.saleSelection !== 'new') return U.toast('请明确新增销售；更正原账请点销售记录');
    if (d.withIncome && d.rows.length > 1) return U.toast('多季收获先保存，再分别核对销售');
    if (d.withIncome && !d.saleAmount && (!(price > 0) || !(Number(d.soldQty) > 0))) return U.toast('填销售总额，或实际售出斤数与单价');
    if (d.withIncome && d.saleDate > U.today()) return U.toast('销售日期不能晚于今天');
    if (d.withIncome && d.soldQty !== '' && (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(d.soldQty) || !(Number(d.soldQty) > 0))) return U.toast('请填写有效售出斤数，或留空表示未知');
    const party = (d.party || '').trim();
    if (d.withIncome && ['unpaid', 'partial'].includes(d.settle) && !party) return U.toast('还没收齐，请填买方');

    try {
      const payload = d.rows.length ? { mode: 'batch', rows: d.rows.map(row => ({ seasonId: row.seasonId, plotId: row.plotId, date: row.date, yieldJinDecimal: String(row.jin), note: d.note.trim() })), note: d.note.trim() } : { mode: 'single', seasonId: d.id, date: d.date, yieldJinDecimal: String(d.yieldJin), note: d.note.trim() };
      if (d.withIncome) {
        if (!d.saleAmount) return U.toast('请核对销售总额后填写；不由产量推算收入');
        const totalCents = domain.moneyCents(d.saleAmount);
        const settlement = { state: d.settle };
        if (party) settlement.party = party;
        if (['partial', 'paid'].includes(d.settle)) {
          if (d.settle === 'partial' && !d.paidAmount) return U.toast('请填写实际到账金额');
          if (d.paymentDate > U.today()) return U.toast('到账日期不能晚于今天');
          settlement.initialPayments = [{ id: U.uid('payment'), amountCents: domain.moneyCents(d.paidAmount || d.saleAmount), occurredOn: d.paymentDate, timePrecision: 'date', ...(d.account ? { accountKey: d.account } : {}) }];
        }
        payload.saleIntent = { id: U.uid('cost'), dir: 'in', date: d.saleDate, category: 'grain', subtypeName: d.cropName, totalCents, splitMode: 'current', allocationLedger: [{ seasonId: d.id, originSeasonId: d.id, amountCents: totalCents, attributionState: 'active' }], soldQtyJinDecimal: d.soldQty || null, grainAllocations: d.soldQty ? [{ seasonId: d.id, quantityJinDecimal: d.soldQty }] : [], calc: d.soldQty && d.price ? { mode: 'perJin', unitPriceDecimal: d.price, quantityDecimal: d.soldQty } : { mode: 'fixed' }, settlement, note: d.note.trim() };
      }
      if (!store.executeBusiness) return U.toast('领域保存接口尚未就绪，输入已保留');
      this.setData({ saving: true });
      const result = store.executeBusiness('harvest.upsert', payload);
      if (!result.ok) return U.toast(result.message || '保存失败，请核对原记录与到账金额');
      this._committed = true;
      wx.showModal({ title: '已存本机', content: '收获写回对应原季。' + (d.withIncome ? '本次销售及到账分别保存。' : '原卖粮账和到账记录不变。') + '云端状态在我的查看。', showCancel: false, confirmText: '好的', success: () => wx.navigateBack() });
    } catch (error) { U.toast('保存失败，输入保留，请核对金额和原记录'); }
    finally { this.setData({ saving: false }); }
    return;
  }
});

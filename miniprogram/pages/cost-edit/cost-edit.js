// 记一笔：支出 / 收入 双态一屏录入
// 金额头 + 最近用过 + 分类 + chip 行（日期/分摊/备注/附件/周期/赊账/常用账）+ 自绘键盘
// 落账口径不变：allocations 为最终金额；calc / expr / split / debt / attachments 只记录"怎么来的"
const store = require('../../utils/store.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const K = require('../../utils/keypad.js');
const stats = require('../../utils/stats.js');
const pref = require('../../utils/pref.js');
const attach = require('../../utils/attach.js');
const R = require('../../utils/rec.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const auth = require('../../utils/auth.js');
const domain = require('../../utils/business-domain.js');
const sync = require('../../utils/sync.js');

const LAST_KEY = 'guyuji_last_cat';
const PARTY_KEY = 'guyuji_debt_parties';
const BATCH_DRAFT_KEY = 'tianzuji_batch_draft_v1';
const BATCH_FIELDS = ['dir', 'amountExpr', 'exprMemo', 'priceExpr', 'muExpr', 'peopleExpr', 'qtyExpr', 'note', 'attachments', 'debt', 'picked', 'split', 'manual', 'allocationMode', 'selectionDrafts', 'cat', 'sub', 'mode', 'field', 'account', 'acctName', 'party', 'dueTag', 'dueDate', 'unit', 'muTouched', 'saleQty', 'soldQty', 'logId', 'rec'];
// 三种计算方式对应的键盘字段
function fieldOf(mode) {
  if (mode === 'perMu') return 'price';
  if (mode === 'perDay') return 'price';
  if (mode === 'perJin') return 'price';
  if (mode === 'perMuPrice') return 'price';
  return 'amount';
}
function expenseSelection(allocations) {
  const picked = [], manual = {};
  allocations.forEach(allocation => {
    const id = store.costs.allocationPlotId(allocation);
    if (!id) return;
    if (picked.indexOf(id) < 0) picked.push(id);
    manual[id] = String(Number(manual[id] || 0) + allocation.amount);
  });
  return { picked, manual };
}
function selectedArea(data) {
  return data.dir === 'out' && data.allocationMode === 'plot' ? store.costs.plotAreaOf(data.picked) : store.costs.areaOf(data.picked);
}

function parties() {
  try { return wx.getStorageSync(pref.accountKey(PARTY_KEY)) || []; } catch (e) { return []; }
}
function pushParty(name) {
  name = (name || '').trim();
  if (!name) return parties();
  const list = parties().filter(x => x !== name);
  list.unshift(name);
  const next = list.slice(0, 8);
  try { wx.setStorageSync(pref.accountKey(PARTY_KEY), next); } catch (e) {}
  return next;
}

Page({
  data: {
    id: '', isEdit: false, logId: '', dir: 'out', dirs: [{ k: 'out', n: '支出' }, { k: 'in', n: '收入' }],
    cats: [], incList: [], cat: 'agri', catName: '', catColor: '', sub: '', subs: [],
    modes: C.CALC_MODES, mode: 'fixed', splitModes: C.SPLIT_MODES,
    field: 'amount', amountExpr: '', priceExpr: '', muExpr: '', peopleExpr: '', qtyExpr: '', muTouched: false,
    unit: '斤',
    total: 0, totalText: '0', exprShow: '', kpExpr: '',
    date: '', today: '', dateText: '', note: '', notePh: '选填',
    weekText: '',
    // 连续补账模式：日期由进度条驱动，其余录入能力和「记一笔」完全一样
    batch: false, batchFrom: '', batchTo: '', batchSeasonId: '', batchDays: [], batchIdx: 0, batchTotal: 0, batchScope: '',
    seasonOpts: [], plotOpts: [], picked: [], split: 'area', manual: {}, allocationMode: 'plot', selectionDrafts: {}, allocView: [], allocText: '', allocErr: '',
    headLabel: '', subIcon: '', iconOn: '',
    sheet: '', noteDraft: '', templates: [], templateDirs: {}, recents: [],
    attachments: [], attSheet: false,
    // 资金账户
    account: '', acctList: [], acctName: '',
    // 赊账
    debt: null, party: '', partyList: [], dueTag: '不约定', dueDate: '',
    // 周期
    rec: null, recFreqs: R.FREQS, weekDays: R.WEEK_DAYS, monthOpts: R.MONTH_OPTS, dayOpts: R.DAY_OPTS,
    recNeedMonth: false, recRule: '', recNext: '', recSaved: '', recLabel: '周期',
    dueTags: C.DUE_TAGS,
    kpPref: {}, settlementState: 'unknown', paidText: '0', remainingText: '0', progress: 0, payments: [], pendingPayments: [], unknownFlag: false,
    payment: { amount: '', date: '', account: '', method: '微信' }, payMethods: ['微信', '支付宝', '银行卡', '现金'], soldQty: '', saleQty: {},
    // 合并详情页后的只读展示：结款流水、范围份额、算式、附件预览
    payments: [], settlementSummary: '', settlementFigures: '', allocRows: [], scopeAmount: '', scopeTotal: '', originalTotal: '', calcText: '', log: null,
    atts: [], fileReadError: false
  },

  onLoad(q) {
    q = U.recordQuery(q);
    if (q.range) { try { this.range = JSON.parse(decodeURIComponent(q.range)); } catch (error) {} }
    const today = U.today();
    const seasonOpts = store.seasons.all().map(s => {
      const p = store.plots.get(s.plotId) || {};
      return { id: s.id, name: (p.name || '未命名地块') + ' · ' + C.cropOf(s.crop).name, sub: stats.seasonYearLabel(s) + (s.variety ? ' · ' + s.variety : '') + (s.status === 'done' ? ' · 已收获' : ''), area: +p.area || 0, cls: C.cropOf(s.crop).cls, icon: C.cropOf(s.crop).icon, growing: s.status === 'growing' };
    });
    const plotOpts = store.plots.all().map(p => {
      const current = store.seasons.current(p.id), crop = current ? C.cropOf(current.crop) : null;
      return { id: p.id, name: p.name, sub: current ? stats.seasonYearLabel(current) + (current.variety ? ' · ' + current.variety : '') : '未开季', area: +p.area || 0, cls: crop ? crop.cls : 'other', icon: crop ? crop.icon : '/assets/icons/sprout_green.svg' };
    });
    const kpPref = pref.all();
    this.setData({ seasonOpts, plotOpts, today, kpPref, acctList: store.accounts.items() });

    // 连续补账模式：算出这段里有哪几天没记，日期跟着进度条走
    if (q.batch) this.initBatch(q, today);

    if (q.id) {
      const c = store.costs.get(q.id);
      if (!c) { wx.navigateBack(); return; }
      this._originalCost = JSON.parse(JSON.stringify(c));
      const domain = require('../../utils/business-domain.js');
      const inactiveAllocations = domain.ledgerOf(c).filter(allocation => c.allocationKind === 'plot' ? allocation.attributionState === 'unassigned' : allocation.attributionState !== 'active');
      this._inactiveLedger = inactiveAllocations;
      this.setData({ inactiveAllocations: inactiveAllocations.map(allocation => ({ key: allocation.originSeasonId, name: allocation.attributionState === 'deletedSeason' ? '已删除种植季 ' + allocation.originSeasonId : '未归属（原季 ' + allocation.originSeasonId + '）', amountText: U.money(allocation.amountCents / 100) })) });
      const settlement = domain.settlementOf(c);
      const grain = c.soldQtyJinDecimal === undefined ? c.calc && c.calc.mode === 'perJin' ? c.calc.qty : null : c.soldQtyJinDecimal;
      this.setData({ settlementState: settlement.state, soldQty: grain === null || grain === undefined ? '' : String(grain) });
      const allocs = store.costs.allocOf(c);
      const saleQty = {}; (c.grainAllocations || c.saleQtyAllocations || []).forEach(allocation => { saleQty[allocation.seasonId] = String(allocation.quantityJinDecimal === undefined ? allocation.qty : allocation.quantityJinDecimal); });
      const calc = c.calc || (c.cat === 'labor' && c.people && c.unitPrice ? { mode: 'perDay', unitPrice: c.unitPrice, people: c.people } : null);
      const manual = {}; allocs.forEach(a => { manual[a.seasonId] = String(a.amount); });
      const dir = c.dir === 'in' ? 'in' : 'out';
      const allocationMode = dir === 'out' && c.allocationKind === 'plot' ? 'plot' : 'season';
      const selection = allocationMode === 'plot' ? expenseSelection(allocs) : { picked: allocs.map(a => a.seasonId), manual };
      if (dir === 'in') this._incomeIdentity = { cat: c.cat, sub: c.sub || C.catOf(c.cat).name };
      this.setData({
        id: c.id, isEdit: true, dir, logId: c.logId || '', cat: c.cat, sub: c.sub, date: c.date, note: c.note || '',
        mode: calc ? calc.mode : 'fixed',
        amountExpr: c.expr || K.fromNumber(domain.totalCents(c) / 100),
        priceExpr: calc ? K.fromNumber(calc.unitPriceDecimal === undefined ? calc.unitPrice : calc.unitPriceDecimal) : '',
        muExpr: calc && (calc.areaMuDecimal || calc.mu) ? K.fromNumber(calc.areaMuDecimal || calc.mu) : '',
        qtyExpr: calc && (calc.quantityDecimal || calc.qty) ? K.fromNumber(calc.quantityDecimal || calc.qty) : '',
        unit: calc && calc.unit ? calc.unit : '斤',
        peopleExpr: calc && (calc.people || calc.mode === 'perDay' && calc.quantityDecimal) ? K.fromNumber(calc.quantityDecimal || calc.people) : '',
        muTouched: !!(calc && calc.mu),
        field: fieldOf(calc ? calc.mode : 'fixed'),
        picked: selection.picked, allocationMode,
        split: allocs.length > 1 ? (c.split || 'manual') : 'area',
        attachments: (c.attachments || []).slice(),
        debt: c.debt || null, party: settlement.party || (c.debt && c.debt.party) || '', dueTag: (c.debt && c.debt.dueTag) || '不约定', dueDate: settlement.dueDate || (c.debt && c.debt.dueDate) || '',
        account: c.account || '', acctName: store.accounts.name(c.account),
        manual: selection.manual, saleQty
      });
      wx.setNavigationBarTitle({ title: '这笔账' });
    } else {
      const dir = q.dir === 'in' ? 'in' : 'out';
      const last = wx.getStorageSync(pref.accountKey(LAST_KEY)) || {};
      const sameDir = (last.dir || 'out') === dir;
      const cat = q.cat || (sameDir ? last.cat : '') || C.catsFor(dir)[0].key;
      const sub = q.sub ? decodeURIComponent(q.sub) : (q.cat ? '' : (sameDir && last.cat === cat ? last.sub : ''));
      const firstGrowing = store.seasons.growing()[0];
      const allocationMode = dir === 'out' && !(q.allocationMode === 'season' && q.seasonId) ? 'plot' : 'season';
      const picked = q.seasonId ? (allocationMode === 'plot' ? [(store.seasons.get(q.seasonId) || {}).plotId].filter(Boolean) : [q.seasonId]) : q.chooseSeason || q.recurring ? [] : (dir === 'out' && firstGrowing ? [firstGrowing.plotId] : firstGrowing ? [firstGrowing.id] : []);
      // 收入类型自带默认算法（卖粮=按斤×价）；支出：雇工默认按人天，带亩数则按亩
      const mode = C.catOf(cat).mode || (dir === 'out' && cat === 'labor' ? 'perDay' : (q.mu ? 'perMu' : 'fixed'));
      this.setData({
        dir, logId: q.logId || '', cat, sub: dir === 'in' ? (sub || store.tags.income()[0] || '卖粮') : sub,
        date: q.date || (this.data.batch ? this.data.date : today), note: q.note ? decodeURIComponent(q.note) : '',
        picked, allocationMode, mode, field: fieldOf(mode),
        muExpr: q.mu ? K.fromNumber(q.mu) : '', muTouched: !!q.mu,
        amountExpr: q.amount ? K.fromNumber(q.amount) : ''
      });
      if (q.tpl) this.applyTemplate(q.tpl);
      if (q.recurring) { this.setData({ recurringId: q.recurring, recurringDate: q.recurringDate || today }); this.applyRecurring(q.recurring); }
      if (q.debt) this.setData({ sheet: 'party' });
      if (q.debt) this.setData({ settlementState: 'unpaid' });
    }
    if (q.draftToken) {
      const draft = advisorEntry.takeDraft(decodeURIComponent(q.draftToken), 'cost');
      if (!draft) { U.toast('草稿已过期，回原对话重新核对'); wx.navigateBack(); return; }
      this._advisorDraft = draft;
      this.setData({ editingAdvisorDraft: true });
      let payload = draft.payload;
      if (payload.costId && payload.patch) {
        const original = store.costs.get(payload.costId);
        if (!original) { U.toast('原账已删除，请回对话核对'); wx.navigateBack(); return; }
        this._originalCost = JSON.parse(JSON.stringify(original));
        payload = Object.assign({}, original, payload.patch, { id: original.id, costId: original.id });
        if (payload.patch && payload.patch.allocations) payload.allocationLedger = payload.patch.allocationLedger;
      }
      if (payload.dir === 'in') this._incomeIdentity = { cat: payload.category || payload.cat, sub: payload.subtypeName || payload.sub || C.catOf(payload.cat).name };
      if (payload.dir === 'in') this._incomeIdentity = { cat: payload.cat, sub: payload.sub || C.catOf(payload.cat).name };
      const calc = payload.calc || {};
      const allocations = payload.allocationLedger ? require('../../utils/business-domain.js').activeAllocations(payload) : payload.allocations || (payload.dir === 'out' && payload.plotIds ? store.costs.allocPlotEven(payload.amount || 0, payload.plotIds) : store.costs.allocEven(payload.amount || 0, payload.seasonIds || []));
      const manual = {}; allocations.forEach(allocation => { manual[allocation.seasonId] = String(allocation.amount); });
      const allocationMode = payload.dir === 'out' && payload.allocationKind === 'plot' ? 'plot' : 'season';
      const selection = allocationMode === 'plot' ? expenseSelection(allocations) : { picked: allocations.map(allocation => allocation.seasonId), manual };
      this.setData({ id: payload.costId || '', isEdit: !!payload.costId, dir: payload.dir || 'out', cat: payload.cat || 'agri', sub: payload.sub || '', date: payload.date || today, note: payload.note || '', logId: payload.logId || '', account: payload.account || '', debt: payload.debt || null, party: payload.debt && payload.debt.party || '', dueDate: payload.debt && payload.debt.dueDate || '', attachments: payload.attachments || [], picked: selection.picked, manual: selection.manual, allocationMode, split: payload.split || 'manual', mode: calc.mode || 'fixed', amountExpr: K.fromNumber(payload.total || payload.amount || allocations.reduce((sum, allocation) => sum + allocation.amount, 0)), priceExpr: K.fromNumber(calc.unitPrice || 0), muExpr: K.fromNumber(calc.mu || 0), peopleExpr: K.fromNumber(calc.people || 0), qtyExpr: K.fromNumber(calc.qty || 0), unit: calc.unit || '斤', field: fieldOf(calc.mode || 'fixed') });
      const patch = {};
      if (payload.id) { patch.id = payload.id; patch.isEdit = !!store.costs.get(payload.id); }
      if (payload.category) patch.cat = payload.category;
      if (payload.subtypeName) patch.sub = payload.subtypeName;
      if (payload.totalCents !== undefined) patch.amountExpr = K.fromNumber(payload.totalCents / 100);
      if (payload.accountKey !== undefined) patch.account = payload.accountKey || '';
      if (payload.splitMode) patch.split = payload.splitMode;
      if (payload.settlement) { patch.settlementState = payload.settlement.state; patch.party = payload.settlement.party || ''; patch.dueDate = payload.settlement.dueDate || ''; }
      else if (payload.debt) patch.settlementState = payload.debt.settled ? 'paid' : payload.debt.paidAmount ? 'partial' : 'unpaid';
      if (payload.soldQtyJinDecimal !== undefined) patch.soldQty = payload.soldQtyJinDecimal || '';
      if (payload.grainAllocations) { patch.saleQty = {}; payload.grainAllocations.forEach(allocation => { patch.saleQty[allocation.seasonId] = allocation.quantityJinDecimal; }); }
      if (calc.unitPriceDecimal !== undefined) patch.priceExpr = calc.unitPriceDecimal;
      if (calc.areaMuDecimal !== undefined) patch.muExpr = calc.areaMuDecimal;
      if (calc.quantityDecimal !== undefined) patch[calc.mode === 'perDay' ? 'peopleExpr' : 'qtyExpr'] = calc.quantityDecimal;
      this.setData(patch);
    }
    this.syncCat();
    this.recalc();
    if (this.data.isEdit && !this._originalCost) this._originalCost = JSON.parse(JSON.stringify(store.costs.get(this.data.id)));
    if (this.data.isEdit) this.renderReadouts();
    this.setData({ partyList: parties() });
    if (this.data.batch && !this.data.isEdit && !this._advisorDraft) this.restoreBatchDraft();
  },

  // 详情页并进来后，只读信息在这里算：结款流水、范围份额、算式、分摊明细、附件预览
  renderReadouts() {
    const c = this.data.id && store.costs.get(this.data.id);
    if (!c) return;
    const inc = c.dir === 'in', plotMode = c.allocationKind === 'plot';
    const grouped = {};
    store.costs.allocOf(c).forEach(a => {
      if (inc || !plotMode) return;
      const id = store.costs.allocationPlotId(a);
      if (!id) return;
      if (!grouped[id]) grouped[id] = { key: id, seasonId: a.seasonId, amount: 0 };
      grouped[id].amount += a.amount;
    });
    const allocRows = (inc || !plotMode ? store.costs.allocOf(c) : Object.keys(grouped).map(id => grouped[id])).map(a => {
      const s = store.seasons.get(a.seasonId);
      const p = inc || !plotMode ? s && store.plots.get(s.plotId) : store.plots.get(store.costs.allocationPlotId(a));
      return { key: a.seasonId || a.key, name: (p ? p.name : '（季已删除）') + (s ? ' · ' + C.cropOf(s.crop).name : '') + (s ? ' · ' + stats.seasonYearLabel(s) : ''), amount: U.money(a.amount) };
    });
    const scopeAmount = this.range ? U.money(require('../../utils/ledger-range.js').amountFor(c, this.range)) : '';
    const scopeTotal = scopeAmount && scopeAmount !== U.money(store.allocTotal(c)) ? U.money(store.allocTotal(c)) : '';
    const log = c.logId ? store.logs.get(c.logId) : null;
    this.setData({
      allocRows, scopeAmount, scopeTotal,
      originalTotal: c.originalTotal ? U.money(c.originalTotal) : '',
      calcText: stats.calcText(c),
      log: log ? { id: log.id, date: U.cnDate(log.date), text: (log.ops || []).join('、') || log.text || '记事' } : null
    });
    this.syncAtts();
    this.refreshSettlement();
  },

  // ---------- 连续补账 ----------
  initBatch(q, today) {
    this._batchSession = auth.requireSession();
    this._batchStorageKey = pref.accountKey(BATCH_DRAFT_KEY) + '_' + (q.seasonId || 'all');
    const sid = q.seasonId || '';
    let from = today.slice(0, 7) + '-01';
    let to = today;
    let scope = '本月至今 · 全部地块';
    if (sid) {
      const s = store.seasons.get(sid);
      if (s) {
        from = s.sowDate > today ? today : s.sowDate;
        to = store.seasons.endDate(s) < today ? store.seasons.endDate(s) : today;
        scope = (store.plots.get(s.plotId) || {}).name + ' · ' + C.cropOf(s.crop).name;
      }
    }
    const days = stats.missingDays(from, to, sid);
    const date = days.length ? days[0] : to;
    this.setData({
      batch: true, batchFrom: from, batchTo: to, batchSeasonId: sid, batchScope: scope,
      batchDays: days, batchIdx: 0, batchTotal: days.length, date
    });
    if (sid) this.setData({ picked: this.data.dir === 'out' ? [(store.seasons.get(sid) || {}).plotId].filter(Boolean) : [sid] });
    wx.setNavigationBarTitle({ title: '连续补账' });
  },
  batchMissing() { return [...new Set(stats.missingDays(this.data.batchFrom, this.data.batchTo, this.data.batchSeasonId).concat(Object.keys(this._batchDrafts || {}).filter(date => date >= this.data.batchFrom && date <= this.data.batchTo)))].sort(); },
  // 补完一天 → 跳到下一个还没记的日子；一个都不剩就退出
  batchAdvance() {
    if (this._batchDrafts) delete this._batchDrafts[this.data.date];
    const days = this.batchMissing();
    if (!days.length) {
      this.clearBatchDraft();
      U.toast('这批都补完了', 'success');
      setTimeout(() => wx.navigateBack(), 600);
      return;
    }
    const cur = this.data.date;
    const next = days.filter(d => d > cur)[0] || days[0];
    this.setData({ batchDays: days, batchTotal: days.length, batchIdx: days.indexOf(next), date: next });
    if (this._batchDrafts && this._batchDrafts[next]) {
      const input = {}; BATCH_FIELDS.forEach(field => { if (Object.prototype.hasOwnProperty.call(this._batchDrafts[next], field)) input[field] = this._batchDrafts[next][field]; });
      this.setData(input); this.syncCat();
    }
    this.recalc();
    this.saveBatchDraft();
  },
  batchPrev() {
    if (this.data.batchIdx <= 0) return;
    const i = this.data.batchIdx - 1;
    this.switchBatchDay(i);
    this.recalcAlloc();
  },
  batchNext() {
    if (this.data.batchIdx + 1 >= this.data.batchTotal) { this.saveBatchDraft(); U.toast('已到最后一天，未保存输入仍保留'); return; }
    const i = this.data.batchIdx + 1;
    this.switchBatchDay(i);
    this.recalcAlloc();
  },
  switchBatchDay(index) {
    this._batchDrafts = this._batchDrafts || {};
    const current = {}; BATCH_FIELDS.forEach(field => { current[field] = JSON.parse(JSON.stringify(this.data[field] === undefined ? null : this.data[field])); });
    this._batchDrafts[this.data.date] = current;
    const date = this.data.batchDays[index];
    this.setData(Object.assign({ batchIdx: index, date, amountExpr: '', priceExpr: '', peopleExpr: '', qtyExpr: '', note: '', attachments: [], debt: null, party: '', dueTag: '不约定', dueDate: '', manual: {}, saleQty: {}, soldQty: '', settlementState: 'unknown' }, this._batchDrafts[date] || {}));
    this.recalc();
    this.saveBatchDraft();
  },

  restoreBatchDraft() {
    try {
      const saved = wx.getStorageSync(this._batchStorageKey);
      if (!saved || saved.owner !== this._batchSession.openid || saved.from !== this.data.batchFrom || saved.seasonId !== this.data.batchSeasonId || !saved.drafts || typeof saved.drafts !== 'object') return;
      const drafts = {};
      Object.keys(saved.drafts).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= this.data.batchFrom && date <= this.data.batchTo).forEach(date => {
        const input = saved.drafts[date];
        if (!input || typeof input !== 'object' || Array.isArray(input)) return;
        drafts[date] = {}; BATCH_FIELDS.forEach(field => { if (Object.prototype.hasOwnProperty.call(input, field)) drafts[date][field] = input[field]; });
      });
      this._batchDrafts = drafts;
      const days = this.batchMissing();
      this.setData({ batchDays: days, batchTotal: days.length });
      const index = days.indexOf(saved.date);
      if (index < 0) return;
      const input = drafts[saved.date] || {};
      const restored = {}; BATCH_FIELDS.forEach(field => { if (Object.prototype.hasOwnProperty.call(input, field)) restored[field] = input[field]; });
      this.setData(Object.assign({ date: saved.date, batchIdx: index }, restored));
      this.syncCat(); this.recalc();
    } catch (error) { U.toast('补账输入未能读取，请勿清缓存'); }
  },
  saveBatchDraft() {
    if (!this.data.batch || this.data.isEdit || this._advisorDraft || !this._batchStorageKey || this._batchComplete) return;
    try {
      auth.check(this._batchSession);
      const input = {}; BATCH_FIELDS.forEach(field => { input[field] = JSON.parse(JSON.stringify(this.data[field] === undefined ? null : this.data[field])); });
      const drafts = Object.assign({}, this._batchDrafts, { [this.data.date]: input });
      const saved = { owner: this._batchSession.openid, from: this.data.batchFrom, seasonId: this.data.batchSeasonId, date: this.data.date, drafts };
      if (JSON.stringify(saved).length > 200000) throw new Error('draft_capacity');
      wx.setStorageSync(this._batchStorageKey, saved);
      this._batchDrafts = drafts;
    } catch (error) { if (error.code !== 'account_changed' && error.code !== 'noauth') U.toast('补账输入未保存，请留在本页重试'); }
  },
  clearBatchDraft() {
    this._batchComplete = true;
    try { auth.check(this._batchSession); wx.removeStorageSync(this._batchStorageKey); }
    catch (error) { if (error.code !== 'account_changed' && error.code !== 'noauth') U.toast('记录已保存，补账进度清理失败，请核对'); }
  },
  onHide() { this.saveBatchDraft(); },
  onUnload() { this._fileGeneration = (this._fileGeneration || 0) + 1; this.saveBatchDraft(); },

  onShow() {
    if (!this.data.cat) return;
    this.syncCat();
    const kpPref = pref.all(), templateDirs = {};
    if (!this.data.isEdit && !this.data.batch && !this.data.recurringId && !this.data.editingAdvisorDraft) {
      store.tags.templates().forEach(t => { templateDirs[t.dir === 'in' ? 'in' : 'out'] = true; });
    }
    this.setData({ kpPref, templateDirs, recents: pref.recentFor(this.data.dir, kpPref.recentCount, kpPref.recentSub) });
  },

  // ---------- 方向 ----------
  pickDir(e) {
    const dir = e.currentTarget.dataset.k;
    if (dir === this.data.dir) return;
    const cat = dir === 'in' ? C.incomeKeyOf(store.tags.income()[0] || '卖粮') : C.COST_CATS[0].key;
    const current = store.seasons.current(this.data.picked[0]) || store.seasons.get(this.data.picked[0]) || store.seasons.growing()[0];
    const picked = current ? [dir === 'in' ? current.id : current.plotId] : [];
    this._allocationDirty = true;
    this.setData({
      dir, cat, picked, manual: {}, split: 'area', sub: dir === 'in' ? (store.tags.income()[0] || '卖粮') : '', mode: C.catOf(cat).mode || 'fixed', field: 'amount',
      amountExpr: this.data.amountExpr, priceExpr: '', peopleExpr: '', qtyExpr: '', modes: C.modesFor(dir)
    });
    this.setData({ recents: pref.recentFor(dir, this.data.kpPref.recentCount, this.data.kpPref.recentSub) });
    this.syncCat(); this.recalc();
  },

  // ---------- 分类 ----------
  syncCat() {
    const dir = this.data.dir, cat = this.data.cat;
    const c = C.catOf(cat);
    const notePh = dir === 'in' ? '选填，如：卖出小麦 12,600 斤'
      : cat === 'agri' ? '选填，如：复合肥 20 袋'
        : cat === 'mach' ? '选填，如：老王家的收割机' : '选填';
    let list, subs = [];
    if (dir === 'in') {
      const names = store.tags.income();
      const cur = this.data.sub || (this.data.recurringId ? c.name : names[0] || '卖粮');
      const options = names.includes(cur) ? names : names.concat([cur]);
      const key = this._incomeIdentity && this._incomeIdentity.sub === cur ? this._incomeIdentity.cat : C.incomeKeyOf(cur);
      this.setData({
        notePh, modes: C.modesFor('in'),
        incList: options.map(n => { const k = this._incomeIdentity && this._incomeIdentity.sub === n ? this._incomeIdentity.cat : C.incomeKeyOf(n); return { name: n, key: k, icon: C.iconOf('', k), iconOn: C.iconOf('', k, 'w') }; }),
        cat: key, catName: cur, sub: this.data.recurringId && !this.data.sub ? '' : cur, catColor: C.INCOME_COLOR,
        subIcon: C.iconOf('', key), iconOn: C.iconOf('', key, 'w'),
        cats: C.COST_CATS, subs: []
      });
      return;
    }
    list = store.tags.cost(cat).slice();
    let sub = this.data.sub;
    if (sub && list.indexOf(sub) < 0) list.push(sub);
    if (!sub && !this.data.recurringId) sub = list[0] || '';
    this.setData({
      notePh, modes: C.modesFor('out'),
      incList: [],
      sub, catName: c.name, catColor: c.color,
      subIcon: C.iconOf(sub, cat), iconOn: C.iconOf(sub, cat, 'w'),
      cats: C.COST_CATS,
      subs: list.map(n => ({ name: n, icon: C.iconOf(n, cat), iconOn: C.iconOf(n, cat, 'w') }))
    });
  },
  pickCat(e) {
    const k = e.currentTarget.dataset.k;
    if (this.data.dir === 'in') return;
    if (k === this.data.cat) return;
    const patch = { cat: k, sub: '' };
    if (k === 'labor' && this.data.mode !== 'perDay') Object.assign(patch, { mode: 'perDay', field: 'price' });
    else if (k !== 'labor' && this.data.mode === 'perDay') Object.assign(patch, { mode: 'fixed', field: 'amount' });
    this.setData(patch);
    this.syncCat(); this.recalc();
  },
  pickIncCat(e) {
    const name = e.currentTarget.dataset.n;
    const key = C.incomeKeyOf(name);
    const mode = (C.INCOME_CATS.find(x => x.key === key) || {}).mode || 'fixed';
    this.setData({ cat: key, sub: name, catName: name, mode, field: fieldOf(mode), subIcon: C.iconOf('', key), iconOn: C.iconOf('', key, 'w') });
    this.recalc();
  },
  pickSub(e) { this.setData({ sub: e.currentTarget.dataset.s, subIcon: C.iconOf(e.currentTarget.dataset.s, this.data.cat), iconOn: C.iconOf(e.currentTarget.dataset.s, this.data.cat, 'w') }); },
  pickRecent(e) {
    const i = e.currentTarget.dataset.i, r = this.data.recents[i];
    if (!r) return;
    if (r.dir === 'in') {
      const name = r.sub || '卖粮';
      const key = C.incomeKeyOf(name);
      const mode = (C.INCOME_CATS.find(x => x.key === key) || {}).mode || 'fixed';
      this.setData({ dir: 'in', cat: key, sub: name, catName: name, mode, field: fieldOf(mode) });
    } else this.setData({ cat: r.cat, sub: r.sub || '' });
    this.syncCat(); this.recalc();
  },

  // ---------- 计算方式 & 键盘 ----------
  pickMode(e) {
    const mode = e.currentTarget.dataset.m;
    if (mode === this.data.mode) return;
    const patch = { mode, field: fieldOf(mode) };
    if (mode === 'perMu' && !this.data.muTouched) patch.muExpr = K.fromNumber(selectedArea(this.data));
    if (mode === 'perMuPrice' && !this.data.muTouched) patch.muExpr = K.fromNumber(selectedArea(this.data));
    this.setData(patch); this.recalc();
  },
  pickField(e) { this.setData({ field: e.currentTarget.dataset.f }); this.recalc(); },
  fieldKey(f) { return f + 'Expr'; },
  onKey(e) {
    const f = this.data.field;
    const patch = { [this.fieldKey(f)]: e.detail.expr };
    if (f === 'mu') patch.muTouched = true;
    if (f === 'amount') patch.exprMemo = e.detail.evaluated ? e.detail.from : (K.hasOp(e.detail.expr) ? '' : this.data.exprMemo);
    if (f === 'qty' && this.data.cat === 'grain') patch.soldQty = String(K.evalExpr(e.detail.expr));
    if (this.data.dir === 'out') this._allocationDirty = true;
    this.setData(patch); this.recalc(); this.saveBatchDraft();
  },
  onKeyDone() { this.save(false); },
  onKeyAgain() { this.save(true); },
  // 兼容旧键盘偏好。
  onKeyFn(e) {
    const k = e.detail.key;
    if (k === 'today') { this.setData({ date: this.data.today }); this.recalcAlloc(); return; }
    if (k === 'tpl') return this.openTpl();
    if (k === 'attach') return this.openAtt();
  },

  recalc() {
    const d = this.data;
    const v = x => K.evalExpr(x);
    let total = 0, exprShow = '';
    if (d.mode === 'fixed') {
      total = v(d.amountExpr);
      exprShow = K.hasOp(d.amountExpr) ? d.amountExpr.replace(/\+/g, ' + ').replace(/-/g, ' − ') : '';
    } else if (d.mode === 'perMu') {
      total = Math.round(v(d.priceExpr) * v(d.muExpr) * 100) / 100;
    } else if (d.mode === 'perJin') {
      total = Math.round(v(d.priceExpr) * v(d.qtyExpr) * 100) / 100;
    } else if (d.mode === 'perMuPrice') {
      total = Math.round(v(d.priceExpr) * v(d.muExpr) * 100) / 100;
    } else {
      total = Math.round(v(d.priceExpr) * v(d.peopleExpr) * 100) / 100;
    }
    if (d.mode !== 'fixed') {
      try { total = require('../../utils/business-domain.js').calculatedCents({ mode: d.mode, unitPriceDecimal: String(v(d.priceExpr)), ...(d.mode === 'perMu' || d.mode === 'perMuPrice' ? { areaMuDecimal: String(v(d.muExpr)) } : { quantityDecimal: String(v(d.mode === 'perDay' ? d.peopleExpr : d.qtyExpr)) }) }) / 100; }
      catch (error) { total = 0; }
    }
    this.setData({
      total, totalText: U.money(total), exprShow,
      kpExpr: d[this.fieldKey(d.field)] || '',
      priceText: d.priceExpr || '0', muText: d.muExpr || '0', peopleText: d.peopleExpr || '0', qtyText: d.qtyExpr || '0'
    });
    this.recalcAlloc();
  },

  // ---------- 分摊 ----------
  recalcAlloc() {
    const d = this.data;
    const plotMode = d.dir === 'out' && d.allocationMode === 'plot';
    const opt = id => (plotMode ? d.plotOpts : d.seasonOpts).find(o => o.id === id) || { name: plotMode ? '未知地块' : '未知种植季', area: 0 };
    let allocs;
    const preserved = (this._inactiveLedger || []).reduce((sum, allocation) => sum + allocation.amountCents, 0) / 100;
    const allocatable = Math.max(0, Math.round((d.total - preserved) * 100) / 100);
    if (d.picked.length <= 1) allocs = d.picked.map(id => ({ [plotMode ? 'plotId' : 'seasonId']: id, amount: allocatable }));
    else if (d.split === 'area') allocs = plotMode ? store.costs.allocByPlotArea(allocatable, d.picked) : store.costs.allocByArea(allocatable, d.picked);
    else if (d.split === 'even') allocs = plotMode ? store.costs.allocPlotEven(allocatable, d.picked) : store.costs.allocEven(allocatable, d.picked);
    else allocs = d.picked.map(id => ({ [plotMode ? 'plotId' : 'seasonId']: id, amount: parseFloat(d.manual[id]) || 0 }));
    const sum = Math.round((allocs.reduce((a, x) => a + x.amount, 0) + preserved) * 100) / 100;
    const err = d.total < preserved ? '原被删或未归属份额超过新总额，须先核对归属' : (d.picked.length > 1 && d.split === 'manual' || preserved > 0) && d.total > 0 && Math.abs(sum - d.total) > 0.005
      ? (sum < d.total ? '还差 ¥' + U.money(d.total - sum) : '多了 ¥' + U.money(sum - d.total)) : '';
    const splitName = (C.SPLIT_MODES.find(m => m.key === d.split) || {}).name;
    const allocText = !d.picked.length ? (plotMode ? '选地块' : '选种植季') : d.picked.length === 1 ? opt(d.picked[0]).name.split(' · ')[0] : d.picked.length + (plotMode ? ' 块地 · ' : ' 季 · ') + splitName;
    this.setData({
      allocs, allocErr: err, allocText,
      allocView: (plotMode ? d.plotOpts : d.seasonOpts).map(o => {
        const a = allocs.find(x => plotMode ? x.plotId === o.id : x.seasonId === o.id);
        return Object.assign({}, o, { on: d.picked.indexOf(o.id) >= 0, amountText: a ? U.money(a.amount) : '', manual: d.manual[o.id] || '' });
      }),
      headLabel: d.picked.length === 1 ? opt(d.picked[0]).name : (d.picked.length ? d.picked.length + (plotMode ? ' 个地块' : ' 个种植季') : (plotMode ? '未选地块' : '未选种植季')),
      dateText: d.date === d.today ? '今天' : U.cnDate(d.date),
      weekText: U.weekday(d.date)
    });
    this.refreshSettlement();
  },
  openAlloc() { this.setData({ sheet: 'alloc' }); },
  switchAllocationMode(e) {
    const mode = e.currentTarget.dataset.k;
    if (!['plot', 'season'].includes(mode) || mode === this.data.allocationMode || this.data.dir !== 'out') return;
    const drafts = Object.assign({}, this.data.selectionDrafts);
    drafts[this.data.allocationMode] = { picked: this.data.picked.slice(), manual: Object.assign({}, this.data.manual) };
    let next = drafts[mode];
    if (!next || !next.picked.length) {
      const growing = store.seasons.growing();
      next = mode === 'plot'
        ? { picked: growing.map(season => season.plotId), manual: {} }
        : { picked: growing.map(season => season.id), manual: {} };
    }
    this._allocationDirty = true;
    this.setData({ allocationMode: mode, picked: next.picked.slice(), manual: Object.assign({}, next.manual), selectionDrafts: drafts });
    this.recalc();
  },
  toggleSeason(e) {
    const id = e.currentTarget.dataset.id;
    this._allocationDirty = true;
    const picked = this.data.picked.slice();
    const i = picked.indexOf(id);
    if (i >= 0) { if (picked.length === 1) return U.toast(this.data.dir === 'out' && this.data.allocationMode === 'plot' ? '至少选一块地' : '至少选一个种植季'); picked.splice(i, 1); }
    else picked.push(id);
    const patch = { picked };
    if (this.data.mode === 'perMu' && !this.data.muTouched) patch.muExpr = K.fromNumber(selectedArea(Object.assign({}, this.data, patch)));
    this.setData(patch); this.recalc();
  },
  pickSplit(e) {
    this._allocationDirty = true;
    const split = e.currentTarget.dataset.k;
    const patch = { split };
    if (split === 'manual') { const m = {}; this.data.allocs.forEach(a => { m[this.data.dir === 'out' && this.data.allocationMode === 'plot' ? a.plotId : a.seasonId] = String(a.amount); }); patch.manual = m; }
    this.setData(patch); this.recalcAlloc();
  },
  onManual(e) { this._allocationDirty = true; this.setData({ ['manual.' + e.currentTarget.dataset.id]: e.detail.value }); this.recalcAlloc(); },
  closeSheet() {
    // 关闭就是关闭：不再拦着校验（✕ / 取消 / 点遮罩 都必须能退出）
    const restore = this.data.sheet === 'party' && this._partyBefore ? this._partyBefore : {};
    this.setData(Object.assign({ sheet: '', debtPending: null }, restore));
    this._partyBefore = null;
  },
  noop() {},

  // ---------- 日期 / 备注 ----------
  // 连续补账里手选日期：不在缺记列表里也允许补（把它插进列表，进度条才对得上）
  onDate(e) {
    const date = e.detail.value;
    if (this.data.dir === 'out') this._allocationDirty = true;
    const patch = { date };
    if (this.data.batch) {
      const days = this.data.batchDays.slice();
      let idx = days.indexOf(date);
      if (idx < 0) { days.push(date); days.sort(); idx = days.indexOf(date); }
      Object.assign(patch, { batchDays: days, batchTotal: days.length, batchIdx: idx });
      this.setData({ batchDays: days, batchTotal: days.length });
      this.switchBatchDay(idx);
      return;
    }
    this.setData(patch);
    this.recalcAlloc();
  },
  onNote(e) { this.setData({ note: e.detail.value }); this.saveBatchDraft(); },

  // ---------- 附件 ----------
  // 附件就在页面里，键盘上的功能键直接进「拍照 / 选图」
  openAtt() { this.addAtt(); },
  addAtt() {
    if (this.data.attachments.length >= 9) return U.toast('最多9张附件');
    wx.chooseMedia({
      count: 9 - this.data.attachments.length, mediaType: ['image'], sourceType: ['camera', 'album'], sizeType: ['original'],
      success: r => {
        const list = this.data.attachments.concat((r.tempFiles || []).map(f => ({ name: '照片', localPath: f.tempFilePath, size: f.size })));
        this.setData({ attachments: list.slice(0, 9) });
        this.syncAtts();
      },
      fail: error => { if (!/cancel/i.test(error && (error.errMsg || error.message) || '')) U.toast('图片未选中，请重试'); }
    });
  },
  delAtt(e) {
    const i = e.currentTarget.dataset.i;
    const list = this.data.attachments.filter((_, k) => k !== i);
    this.setData({ attachments: list });
    this.syncAtts();
  },
  // 编辑中的附件和已保存的附件用同一组缩略图：本地路径直接显示，云端 fileID 先换临时链接
  syncAtts() {
    const atts = this.data.attachments.map((a, index) => ({ key: a.fileID || a.localPath || String(index), name: a.name || '照片', fileID: a.fileID || '', src: a.localPath || '', uploaded: !!a.fileID, pending: !a.fileID && !!a.localPath, loading: !!a.fileID, error: false }));
    this.setData({ atts, fileReadError: false });
    if (atts.some(a => a.fileID)) this.loadAttachments(atts, this._fileGeneration = (this._fileGeneration || 0) + 1);
  },
  // 已保存账的附件可能是云端 fileID，预览前换成临时链接；账号切换或页面卸载后丢弃迟到结果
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
  retryFileRead() { this.renderReadouts(); },
  async previewAtt(e) {
    const index = e.currentTarget.dataset.i, a = this.data.atts[index];
    if (!a) return;
    if (a.fileID) await this.loadAttachments(this.data.atts, this._fileGeneration || 0);
    const ready = this.data.atts[index];
    if (!ready || !ready.src) return U.toast('附件加载未完成，请联网后重试');
    wx.previewImage({ urls: this.data.atts.map(x => x.src).filter(Boolean), current: ready.src, fail: () => U.toast('照片打开失败，请重试加载') });
  },

  // ---------- 结款：只记付款，状态由付款自动算 ----------
  paidCents() {
    if (this.data.isEdit) {
      const c = store.costs.get(this.data.id);
      return c ? domain.paidCents(c) : 0;
    }
    return (this.data.pendingPayments || []).reduce((sum, payment) => sum + payment.amountCents, 0);
  },
  remainingCents() { return Math.max(0, Math.round(this.data.total * 100) - this.paidCents()); },
  openPayment() {
    if (!(this.data.total > 0)) return U.toast('先输入金额');
    if (!this.data.party.trim()) return U.toast('先填对方，再记付款');
    this.setData({ sheet: 'payment', acctList: store.accounts.items(), payment: { amount: String(this.remainingCents() / 100), date: U.today(), account: this.data.account || '', method: '微信' } });
  },
  onPayAmount(e) { this.setData({ 'payment.amount': e.detail.value }); },
  onPayDate(e) { this.setData({ 'payment.date': e.detail.value }); },
  pickPayAccount(e) { this.setData({ 'payment.account': e.currentTarget.dataset.k }); },
  pickPayMethod(e) { this.setData({ 'payment.method': e.currentTarget.dataset.m }); },
  savePayment() {
    const p = this.data.payment;
    let cents;
    try { cents = domain.moneyCents(String(p.amount)); } catch (error) { return U.toast('金额不对'); }
    if (!(cents > 0)) return U.toast('先输入这笔付了多少');
    if (cents > this.remainingCents()) return U.toast('超过剩余 ¥' + U.money(this.remainingCents() / 100));
    const payment = { id: U.uid('payment'), amountCents: cents, occurredOn: p.date, timePrecision: 'date', method: p.method, ...(p.account ? { accountKey: p.account } : {}) };
    if (this.data.isEdit) {
      try { store.executeBusiness('debt.settle', { costId: this.data.id, payment }); }
      catch (error) { return U.toast('这笔付款没记上，原结款保留'); }
    } else this.setData({ pendingPayments: (this.data.pendingPayments || []).concat(payment) });
    this.setData({ sheet: '' });
    U.toast('已记一笔付款', 'success');
    this.refreshSettlement();
  },
  markPaid() {
    if (!(this.data.total > 0)) return U.toast('先输入金额');
    if (!this.data.party.trim()) return U.toast('先填对方，再记付款');
    const cents = this.remainingCents();
    if (!(cents > 0)) return U.toast('这笔已经结清了');
    const payment = { id: U.uid('payment'), amountCents: cents, occurredOn: U.today(), timePrecision: 'date', method: '微信', ...(this.data.account ? { accountKey: this.data.account } : {}) };
    if (this.data.isEdit) {
      try { store.executeBusiness('debt.settle', { costId: this.data.id, payment }); }
      catch (error) { return U.toast('没记上，原结款保留'); }
    } else this.setData({ pendingPayments: (this.data.pendingPayments || []).concat(payment) });
    U.toast('已结清', 'success');
    this.refreshSettlement();
  },
  removePayment(e) {
    const id = e.currentTarget.dataset.id;
    if (!this.data.isEdit) {
      this.setData({ pendingPayments: (this.data.pendingPayments || []).filter(payment => payment.id !== id) });
      this.refreshSettlement();
      return;
    }
    this.revokePayment(e);
  },
  refreshSettlement() {
    const paid = this.paidCents(), totalCents = Math.round(this.data.total * 100), remaining = Math.max(0, totalCents - paid);
    let state = paid <= 0 ? 'unpaid' : paid >= totalCents ? 'paid' : 'partial';
    let payments = [];
    if (this.data.isEdit) {
      const c = store.costs.get(this.data.id);
      if (c) {
        state = domain.settlementOf(c).state;
        payments = (c.settlements || []).map(payment => ({ id: payment.id, date: payment.occurredOn || payment.date || '日期未明', amount: U.money(payment.amountCents === undefined ? payment.amount : payment.amountCents / 100), account: store.accounts.name(payment.accountKey || payment.account) || '未挂账户', time: payment.occurredAt || '', pending: false }));
      }
    } else {
      payments = (this.data.pendingPayments || []).map(payment => ({ id: payment.id, date: payment.occurredOn, amount: U.money(payment.amountCents / 100), account: payment.accountKey ? store.accounts.name(payment.accountKey) : '未挂账户', time: '', pending: true }));
    }
    this.setData({ settlementState: state, paidText: U.money(paid / 100), remainingText: U.money(remaining / 100), progress: totalCents ? Math.min(100, Math.round(paid / totalCents * 100)) : 0, payments, unknownFlag: state === 'unknown' });
  },
  openParty() { this._partyBefore = { party: this.data.party, dueTag: this.data.dueTag, dueDate: this.data.dueDate }; this.setData({ sheet: 'party', partyList: parties() }); },
  pickParty(e) { const n = e.currentTarget.dataset.n; this.setData({ party: this.data.party === n ? '' : n }); },
  onParty(e) { this.setData({ party: e.detail.value }); },
  pickDueTag(e) { this.setData({ dueTag: e.currentTarget.dataset.n }); },
  onDueDate(e) { this.setData({ dueDate: e.detail.value, dueTag: '不约定' }); },
  confirmParty() { pushParty(this.data.party.trim()); this.setData({ partyList: parties(), sheet: '' }); },
  onSoldQty(e) { this.setData({ soldQty: e.detail.value }); },

  // ---------- 资金账户 ----------
  openAcct() { this.setData({ sheet: 'acct', acctList: store.accounts.items() }); },
  pickAcct(e) { const k = e.currentTarget.dataset.k; this.setData({ account: k, acctName: store.accounts.name(k), sheet: '' }); },
  clearAcct() { this.setData({ account: '', acctName: '', sheet: '' }); },
  // 账户不是写死的 4 个：去资金账户页自己加/改名/删

  // ---------- 周期账 ----------
  openRec() {
    // 默认锚月 = 这笔账所在的月，用户一看就懂
    const rec = this.data.rec || { freq: 'month', day: 1, month: U.parse(this.data.date).getMonth() + 1, enabled: true };
    this.setData({ sheet: 'rec', rec });
    this.recView();
  },
  recView() {
    const rec = this.data.rec || {};
    this.setData({
      recNeedMonth: R.NEED_MONTH(rec.freq),
      recRule: R.ruleText(rec),
      recNext: R.nextText(Object.assign({}, rec, { startAt: this.data.date }))
    });
  },
  pickFreq(e) {
    const freq = e.currentTarget.dataset.k;
    const patch = { 'rec.freq': freq };
    // 季/年要锚月；从别的频率切过来时给个合理默认（就取起点那个月）
    if (R.NEED_MONTH(freq) && !R.NEED_MONTH(this.data.rec.freq)) patch['rec.month'] = U.parse(this.data.date).getMonth() + 1;
    this.setData(patch);
    this.recView();
  },
  pickDay(e) { this.setData({ 'rec.day': +e.currentTarget.dataset.d }); this.recView(); },
  pickDayIdx(e) { this.setData({ 'rec.day': (+e.detail.value || 0) + 1 }); this.recView(); },
  pickMonthIdx(e) { this.setData({ 'rec.month': (+e.detail.value || 0) + 1 }); this.recView(); },
  saveRec() {
    const d = this.data;
    if (d.recurringId || this._recurringTarget) {
      try { this.checkRecurring(); }
      catch (error) { return U.toast('原周期规则、账号或期次日期已变化，输入保留，请返回核对'); }
    }
    if (!(d.total > 0)) return U.toast('先输入金额');
    if (!d.date || d.date > U.today()) return U.toast('账目日期不能晚于今天');
    const name = d.sub || d.catName || C.catOf(d.cat).name;
    try { store.executeBusiness('recurring.create', { id: U.uid('rule'), name, dir: d.dir, category: d.cat, sub: d.sub, calc: d.mode === 'fixed' ? { mode: 'fixed', amount: d.total } : { mode: d.mode, unitPriceDecimal: String(K.evalExpr(d.priceExpr)) }, frequency: d.rec.freq, day: d.rec.day, ...(R.NEED_MONTH(d.rec.freq) ? { anchorMonth: d.rec.month || 1 } : {}), startAt: d.date, enabled: true }); }
    catch (error) { return U.toast('周期规则未保存，输入保留，请核对日期和金额'); }
    U.toast('存成周期账了，到日子会提醒');
    this.setData({ sheet: '', recSaved: name, recLabel: '已成周期账' });
  },
  applyRecurring(id) {
    const date = this.data.recurringDate || U.today();
    const original = store.recurring.get(id);
    this._recurringTarget = null;
    if (!original || original.deletedAt) return U.toast('原周期规则不存在，请返回核对');
    this._recurringTarget = { session: auth.requireSession(), id, date, version: store.businessDomain.version(original) };
    const r = store.recurring.get(id, date);
    const mode = r.mode || r.calc && r.calc.mode || 'fixed';
    const patch = { recurringId: id, recurringDate: date, date, dir: r.dir, cat: r.category || r.cat, sub: r.sub || '', mode, field: fieldOf(mode), allocationMode: r.dir === 'out' ? (r.allocationKind || 'plot') : 'season', note: this.data.note || '', recSaved: r.name || '周期账', recLabel: '已成周期账' };
    if (r.dir === 'in') this._incomeIdentity = { cat: patch.cat, sub: patch.sub || C.catOf(patch.cat).name };
    if (mode === 'fixed') patch.amountExpr = K.fromNumber(r.amount || r.calc && r.calc.amount || 0);
    else patch.priceExpr = K.fromNumber(r.unitPrice || r.calc && r.calc.unitPriceDecimal || 0);
    if (mode === 'perMu' || mode === 'perMuPrice') {
      const area = r.calc && r.calc.areaMuDecimal !== undefined ? r.calc.areaMuDecimal : r.calc && r.calc.mu !== undefined ? r.calc.mu : r.mu;
      if (area !== undefined && area !== null && area !== '') Object.assign(patch, { muExpr: K.fromNumber(area), muTouched: true });
    }
    if (r.calc && r.calc.quantityDecimal) patch[mode === 'perDay' ? 'peopleExpr' : 'qtyExpr'] = r.calc.quantityDecimal;
    if (r.accountKey || r.account) { patch.account = r.accountKey || r.account; patch.acctName = store.accounts.name(patch.account); }
    this.setData(patch);
  },

  checkRecurring() {
    const target = this._recurringTarget, d = this.data;
    if (!target || d.recurringId !== target.id || d.recurringDate !== target.date || d.date !== target.date) throw new Error('recurring_changed');
    auth.check(target.session);
    const rule = store.recurring.get(target.id);
    if (!rule || rule.deletedAt || store.businessDomain.version(rule) !== target.version) throw new Error('recurring_changed');
    return rule;
  },

  // ---------- 常用账 ----------
  openTpl() { this.setData({ sheet: 'tpl', templates: this.tplView() }); },
  tplView() {
    return store.tags.templates().filter(t => (t.dir === 'in' ? 'in' : 'out') === this.data.dir).map(t => Object.assign({}, t, {
      icon: C.iconOf(t.sub, t.cat), catName: C.catOf(t.cat).name, desc: stats.tplDesc(t)
    }));
  },
  useTpl(e) { this.applyTemplate(e.currentTarget.dataset.id); this.setData({ sheet: '' }); this.syncCat(); this.recalc(); },
  applyTemplate(id) {
    let t = store.tags.template(id);
    if (!t) return;
    t = Object.assign({}, t, { cat: t.category || t.cat, sub: t.subtypeName || t.sub, mode: t.calc && t.calc.mode || t.mode, split: t.splitMode || t.split });
    if (t.calc) t = Object.assign({}, t, { unitPrice: t.calc.unitPriceDecimal || t.unitPrice, qty: t.calc.quantityDecimal || t.qty, people: t.calc.peopleDecimal || (t.calc.mode === 'perDay' ? t.calc.quantityDecimal : '') || t.people, mu: t.calc.areaMuDecimal || t.mu });
    if (t.totalCents !== undefined) t.amount = t.totalCents / 100;
    const dir = t.dir === 'in' ? 'in' : 'out';
    const allocationMode = dir === 'out' ? (t.allocationKind || (t.allocationLedger ? 'season' : 'plot')) : 'season';
    const patch = { dir, cat: t.cat, sub: t.sub, mode: t.mode, field: fieldOf(t.mode), allocationMode, note: this.data.note || t.note || '' };
    if (t.mode === 'fixed') Object.assign(patch, { amountExpr: K.fromNumber(t.amount) });
    else Object.assign(patch, { priceExpr: K.fromNumber(t.unitPrice) });
    if (t.mode === 'perDay' && t.people) patch.peopleExpr = K.fromNumber(t.people);
    if (t.mode === 'perJin' && t.qty) patch.qtyExpr = K.fromNumber(t.qty);
    if (t.unit) patch.unit = t.unit;
    if (t.account) { patch.account = t.account; patch.acctName = store.accounts.name(t.account); }
    if (t.accountKey) { patch.account = t.accountKey; patch.acctName = store.accounts.name(t.accountKey); }
    if (t.allocationLedger) {
      const allocations = require('../../utils/business-domain.js').activeAllocations(t);
      if (allocationMode === 'plot') {
        const selection = expenseSelection(allocations);
        patch.picked = selection.picked;
        patch.manual = selection.manual;
      } else {
        const available = allocations.filter(allocation => store.seasons.get(allocation.seasonId));
        if (available.length !== allocations.length) return U.toast('模板中的原季不可用，请核对后选季');
        patch.picked = available.map(allocation => allocation.seasonId);
        patch.manual = {}; available.forEach(allocation => { patch.manual[allocation.seasonId] = String(allocation.amount); });
      }
    }
    if (t.split !== 'current') {
      const growing = allocationMode === 'plot' ? store.seasons.growing().map(s => s.plotId) : store.seasons.growing().map(s => s.id);
      if (growing.length > 1) { patch.picked = growing; patch.split = t.split; }
    }
    if ((t.mode === 'perMu' || t.mode === 'perMuPrice') && !this.data.muTouched) patch.muExpr = K.fromNumber(selectedArea(Object.assign({}, this.data, patch)));
    this.setData(patch);
  },
  setSaleQuantity(e) { this.setData({ ['saleQty.' + e.currentTarget.dataset.id]: e.detail.value }); },

  // ---------- 保存 ----------
  async save(again) {
    if (this._saving || this._leaving) return;
    const d = this.data;
    if (d.recurringId || this._recurringTarget) {
      try { this.checkRecurring(); }
      catch (error) { return U.toast('原周期规则、账号或期次日期已变化，输入保留，请返回核对'); }
    }
    if (!(d.total > 0)) return U.toast('先输入金额');
    if (!d.picked.length && !(this._inactiveLedger || []).length) return U.toast(d.dir === 'out' ? '请选择地块' : '请选择种植季');
    if (d.allocErr) { this.setData({ sheet: 'alloc' }); return U.toast('分摊合计要等于总额'); }
    const plotExpense = d.dir === 'out' && d.allocationMode === 'plot';
    const allocationKey = plotExpense ? 'plotId' : 'seasonId';
    const allocations = d.allocs.filter(a => d.picked.includes(a[allocationKey]));
    if ((!allocations.length || !allocations.some(allocation => allocation.amount > 0)) && !(this._inactiveLedger || []).some(allocation => allocation.amountCents > 0)) return U.toast('整笔金额要大于 0');
    const previous = d.id && store.costs.get(d.id);
    if (d.isEdit && this._originalCost && require('../../utils/business-domain.js').version(previous) !== require('../../utils/business-domain.js').version(this._originalCost)) return U.toast('原账已变化，输入保留，请返回核对新版本');
    if (previous && previous.debt && (+previous.debt.paidAmount || 0) > d.total + 0.005) return U.toast('新金额低于已结款，请先核对结款');
    const v = x => K.evalExpr(x);
    const calc = d.mode === 'perMu' ? { mode: 'perMu', unitPrice: v(d.priceExpr), mu: v(d.muExpr) }
      : d.mode === 'perDay' ? { mode: 'perDay', unitPrice: v(d.priceExpr), people: v(d.peopleExpr) }
        : d.mode === 'perJin' ? { mode: 'perJin', unitPrice: v(d.priceExpr), qty: v(d.qtyExpr), unit: d.unit }
          : d.mode === 'perMuPrice' ? { mode: 'perMuPrice', unitPrice: v(d.priceExpr), mu: v(d.muExpr) } : { mode: 'fixed' };
    let saleQtyAllocations;
    if (d.dir === 'in' && d.cat === 'grain' && calc && calc.mode === 'perJin' && !store.executeBusiness) {
      if (d.picked.length === 1) saleQtyAllocations = [{ seasonId: d.picked[0], qty: calc.qty }];
      else {
        saleQtyAllocations = d.picked.map(seasonId => ({ seasonId, qty: Number(d.saleQty && d.saleQty[seasonId]) }));
        if (saleQtyAllocations.some(allocation => !Number.isFinite(allocation.qty) || allocation.qty < 0) || Math.abs(saleQtyAllocations.reduce((sum, allocation) => sum + allocation.qty, 0) - calc.qty) > 0.005) return U.toast('请明确每季售出斤数，合计等于总斤数');
      }
    }
    store.setAuditSrc(d.batch ? 'catchup' : (d.attachments.length ? 'attach' : 'local'));
    const record = {
      id: d.id || undefined, dir: d.dir, seasonId: d.dir === 'in' ? d.picked[0] : undefined, logId: d.logId, date: d.date, cat: d.cat, sub: d.sub, allocations,
      recurringId: d.recurringId || undefined, recurringDate: d.recurringDate || undefined,
      saleQtyAllocations,
      calc,
      expr: d.mode !== 'fixed' ? null : K.hasOp(d.amountExpr) ? d.amountExpr : (d.exprMemo && K.evalExpr(d.exprMemo) === d.total ? d.exprMemo : null),
      split: d.picked.length > 1 ? d.split : undefined,
      debt: d.debt || undefined,
      account: d.account || undefined,
      attachments: d.attachments.length ? d.attachments : undefined,
      people: calc && calc.mode === 'perDay' ? calc.people : '', unitPrice: calc && calc.mode === 'perDay' ? calc.unitPrice : '',
      note: d.note.trim()
    };
    let saved;
    {
      this._saving = true;
      try {
        if (!store.executeBusiness) return U.toast('领域保存接口尚未就绪，输入已保留');
        const domain = require('../../utils/business-domain.js');
        const totalCents = domain.moneyCents(String(d.total));
        const paidCents = d.isEdit && previous ? domain.paidCents(previous) : (d.pendingPayments || []).reduce((sum, payment) => sum + payment.amountCents, 0);
        if (d.isEdit && totalCents < paidCents) return U.toast('新金额不能低于已结 ¥' + U.money(paidCents / 100));
        let state = d.settlementState;
        if (d.isEdit) state = paidCents <= 0 ? (d.party.trim() ? 'unpaid' : 'unknown') : paidCents >= totalCents ? 'paid' : 'partial';
        const settlement = { state };
        if (d.party.trim()) settlement.party = d.party.trim();
        if (d.dueDate) settlement.dueDate = d.dueDate;
        if (!d.isEdit) {
          const pendingPayments = d.pendingPayments || [];
          const pendingCents = pendingPayments.reduce((sum, payment) => sum + payment.amountCents, 0);
          if (pendingPayments.length && pendingCents < totalCents && !d.party.trim()) return U.toast('记了部分付款就要填对方');
          if (pendingPayments.length) settlement.initialPayments = pendingPayments.map(payment => ({ id: payment.id, amountCents: payment.amountCents, occurredOn: payment.occurredOn, timePrecision: 'date', ...(payment.accountKey ? { accountKey: payment.accountKey } : {}), ...(payment.method ? { method: payment.method } : {}) }));
          if (!pendingPayments.length && !d.party.trim()) settlement.state = 'unknown';
        }
        const canonicalCalc = { mode: d.mode };
        if (d.mode !== 'fixed') canonicalCalc.unitPriceDecimal = String(v(d.priceExpr));
        if (['perMu', 'perMuPrice'].includes(d.mode)) canonicalCalc.areaMuDecimal = String(v(d.muExpr));
        if (d.mode === 'perDay') { canonicalCalc.quantityDecimal = String(v(d.peopleExpr)); canonicalCalc.quantityBasis = 'personDays'; }
        if (d.mode === 'perJin') canonicalCalc.quantityDecimal = String(v(d.qtyExpr));
        // 金额变了就必须按当前分摊重算；只有金额和归属都没动时才沿用原份额（含已删季份额）
        const preserveOriginalAllocations = d.dir === 'out' && d.isEdit && this._originalCost && !this._allocationDirty && domain.totalCents(this._originalCost) === totalCents && (this._originalCost.allocationKind || 'season') === d.allocationMode;
        const allocationLedger = preserveOriginalAllocations ? domain.ledgerOf(this._originalCost) : plotExpense
          ? allocations.map(allocation => ({ plotId: allocation.plotId, originPlotId: allocation.plotId, amountCents: domain.moneyCents(String(allocation.amount)), attributionState: 'active' }))
          : allocations.map(allocation => ({ seasonId: allocation.seasonId, originSeasonId: allocation.seasonId, amountCents: domain.moneyCents(String(allocation.amount)), attributionState: 'active' }));
        const payload = { dir: d.dir, date: d.date, category: d.cat, subtypeName: d.sub, totalCents, allocationLedger, splitMode: d.picked.length > 1 ? d.split : 'current', calc: canonicalCalc, expr: record.expr, settlement, accountKey: d.account || null, note: d.note.trim(), logId: d.logId || null, attachments: d.attachments };
        if (d.dir === 'out') { payload.allocationKind = preserveOriginalAllocations ? this._originalCost.allocationKind : d.allocationMode; payload.plotId = preserveOriginalAllocations ? this._originalCost.plotId : plotExpense ? d.picked[0] : undefined; }
        if (!preserveOriginalAllocations) payload.allocationLedger = payload.allocationLedger.concat(this._inactiveLedger || []);
        if (d.cat === 'grain' && d.dir === 'in') {
          payload.soldQtyJinDecimal = d.soldQty || null;
          payload.grainAllocations = d.soldQty ? d.picked.length === 1 ? [{ seasonId: d.picked[0], quantityJinDecimal: d.soldQty }] : d.picked.map(seasonId => ({ seasonId, quantityJinDecimal: String(d.saleQty[seasonId] || '') })) : null;
        }
        let outcome;
        if (this._advisorDraft && this._advisorDraft.card) {
          const updated = await advisorEntry.updateDraft(this._advisorDraft, d.isEdit ? { costId: d.id, patch: payload } : payload);
          if (this.getOpenerEventChannel) this.getOpenerEventChannel().emit('advisorDraftUpdated', updated);
          U.toast('草稿已修改，返回参谋核对确认');
          wx.navigateBack();
          return;
        } else if (d.recurringId) {
          const rule = this.checkRecurring();
          outcome = store.executeBusiness('recurring.recordOccurrence', { ruleId: d.recurringId, occurrenceKey: domain.occurrenceKey(rule, d.recurringDate), date: d.recurringDate, costPayload: Object.assign({ id: U.uid('cost') }, payload) });
        }
        else outcome = store.executeBusiness(d.isEdit ? 'cost.update' : 'cost.create', d.isEdit ? { id: d.id, patch: payload } : Object.assign({ id: U.uid('cost') }, payload));
        if (!outcome.ok) return U.toast(outcome.message || '保存失败，输入保留，请核对原账');
        const reference = (outcome.changes || []).find(change => change.collection === 'costs');
        saved = outcome.costId ? store.costs.get(outcome.costId) : reference ? store.costs.get(reference.id) : (outcome.records || []).map(id => store.costs.get(id)).find(Boolean);
        if (!saved) { U.toast('保存结果待确认，请先到账本核对，避免重复记账'); return; }
        this._originalCost = JSON.parse(JSON.stringify(saved));
      } catch (error) { U.toast(error.code === 'INSTALLMENT_AMOUNT_MISMATCH' ? '金额与本期不符，输入保留，请先更正分期规则' : '保存失败，输入保留，请核对金额、结款或分摊'); return; }
      finally { this._saving = false; }
    }
    store.setAuditSrc('local');
    if (saved && d.recurringId) {
      if (this.getOpenerEventChannel) this.getOpenerEventChannel().emit('recurringSaved', { costId: saved.id });
    }
    // 附件联网后补传（不阻塞保存，传完回填 fileID）
    if (saved && d.attachments.length) attach.flush(saved.id).catch(() => null);
    wx.setStorageSync(pref.accountKey(LAST_KEY), { dir: d.dir, cat: d.cat, sub: d.sub });
    pref.pushRecent(d.cat, d.sub, d.dir);
    if (d.batch) {
      // 补账：清金额接着补下一天，分类/方向留着（连着几天记同一类账时少点几下）
      U.toast('记好了', 'success');
      this.setData({
        exprMemo: '', amountExpr: '', priceExpr: d.mode === 'fixed' ? '' : d.priceExpr,
        peopleExpr: '', qtyExpr: '', note: '', attachments: [], debt: null, field: fieldOf(d.mode),
        soldQty: '', saleQty: {}, settlementState: 'unknown', pendingPayments: [], party: '', dueDate: '', logId: ''
      });
      this.recalc();
      this.batchAdvance();
    } else if (again && !d.isEdit) {
      U.toast('记好了，接着记');
      this.setData({
        exprMemo: '', amountExpr: '', priceExpr: d.mode === 'fixed' ? '' : d.priceExpr, peopleExpr: '', qtyExpr: d.mode === 'perJin' ? '' : this.data.qtyExpr,
        note: '', logId: '', debt: null, attachments: [], field: fieldOf(d.mode),
        soldQty: '', saleQty: {}, settlementState: 'unknown', pendingPayments: [], party: '', dueDate: ''
      });
      this.recalc();
    } else {
      this._leaving = true;
      U.toast('记好了', 'success');
      setTimeout(() => wx.navigateBack(), 450);
    }
  },

  goLog() { if (this.data.log) wx.navigateTo({ url: '/pages/log-edit/log-edit?id=' + this.data.log.id }); },
  goDebt() { wx.navigateTo({ url: '/pages/report/report?view=debt&dir=' + (this.data.dir === 'in' ? 'in' : 'out') + '&range=' + encodeURIComponent(JSON.stringify(this.range || {})) }); },
  // 删除走确认 + 账号/版本校验，和原详情页一致；del 本身保留给直接调用
  askDelete() {
    if (!this.data.id) return;
    const session = auth.requireSession(), id = this.data.id, cost = store.costs.get(id), version = cost && domain.version(cost);
    if (!version) return;
    wx.showModal({
      title: '删除这笔账', content: '移入回收站，可以恢复；不会改变结款和分摊历史。', confirmText: '移入回收', confirmColor: '#B3372B',
      success: result => {
        if (!result.confirm) return;
        try {
          auth.check(session);
          if (this.data.id !== id || domain.version(store.costs.get(id)) !== version) return U.toast('账目已变化，请重新确认');
          this.del();
        } catch (error) { return U.toast('删除未完成，原账保留'); }
      }
    });
  },
  revokePayment(e) {
    const session = auth.requireSession(), id = this.data.id, paymentId = e.currentTarget.dataset.id;
    const cost = store.costs.get(id), version = cost && domain.version(cost);
    if (!version || !(cost.settlements || []).some(payment => payment.id === paymentId)) return;
    const payment = (this.data.payments || []).find(item => item.id === paymentId);
    wx.showModal({
      title: '撤销结款',
      content: '¥' + (payment ? payment.amount + '（' + payment.date + '）' : '这笔') + '会从原账移除，剩余款重新打开。',
      confirmText: '撤销', confirmColor: '#B3372B',
      success: result => {
        if (!result.confirm) return;
        try {
          auth.check(session);
          if (this.data.id !== id || domain.version(store.costs.get(id)) !== version) return U.toast('结款已变化，请重新确认');
          store.executeBusiness('debt.unsettle', { costId: id, paymentId });
        } catch (error) { return U.toast('撤销未完成，原结款保留'); }
        U.toast('已撤销结款', 'success');
        const latest = store.costs.get(id), state = domain.settlementOf(latest);
        this.setData({ settlementState: state.state, party: state.party || this.data.party, debt: latest.debt || null });
        this.renderReadouts();
      }
    });
  },
  del() {
    try { store.executeBusiness('cost.remove', { costId: this.data.id }); }
    catch (error) { return U.toast('删除未完成，原账保留'); }
    U.toast('已删除，可在「我的 → 回收站」恢复');
    setTimeout(() => wx.navigateBack(), 450);
  }
});

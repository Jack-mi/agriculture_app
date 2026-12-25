// 周期账 / 分期：到日子只生成待记，确认后才落账
const store = require('../../../utils/store.js');
const stats = require('../../../utils/stats.js');
const C = require('../../../utils/const.js');
const U = require('../../../utils/util.js');
const R = require('../../../utils/rec.js');
const auth = require('../../../utils/auth.js');
const domain = require('../../../utils/business-domain.js');

function captureRule(id) {
  return { session: auth.requireSession(), id, version: id ? domain.version(store.recurring.get(id)) : null };
}
function checkRule(target, id) {
  if (!target || target.id !== id) throw new Error('rule_changed');
  auth.check(target.session);
  const rule = id && store.recurring.get(id);
  if (id && (!rule || rule.deletedAt || domain.version(rule) !== target.version)) throw new Error('rule_changed');
  return rule;
}

// 原生 ActionSheet 最多 6 项，每页放 5 个期次和一个「更多」。
function pickPeriod(items, onPick) {
  const pick = offset => {
    const page = items.slice(offset, offset + 5);
    wx.showActionSheet({
      itemList: page.map(item => item.date + ' · ¥' + U.money(item.amountCents / 100)).concat(offset + 5 < items.length ? ['更多期次'] : []),
      success: selected => {
        if (selected.tapIndex === page.length && offset + 5 < items.length) return pick(offset + 5);
        const occurrence = items[offset + selected.tapIndex];
        if (occurrence) onPick(occurrence);
      }
    });
  };
  pick(0);
}

const FREQS = R.FREQS;
const DIRS = [{ k: 'out', n: '支出' }, { k: 'in', n: '收入' }];
const TAGS = C.DUE_TAGS;

Page({
  data: {
    freqs: FREQS, dirs: DIRS, dueTags: TAGS, today: '',
    list: [], due: [], empty: true, reviewChanges: [],
    weekDays: R.WEEK_DAYS, monthOpts: R.MONTH_OPTS, dayOpts: R.DAY_OPTS,
    editNeedMonth: false, editRule: '', editNext: '',
    sheet: '', edit: null, costCats: C.COST_CATS, incomeCats: C.INCOME_CATS, subList: [], advancedOpen: false
  },
  onLoad(query) { query = U.recordQuery(query); this._reviewToken = query.reviewToken || ''; this._reviewRelease = query.reviewRelease ? { ruleId: query.ruleId, occurrenceKey: query.occurrenceKey } : null; this.setData({ today: U.today() }); if (this._reviewToken) { try { this.setData({ reviewChanges: require('../../../utils/advisor-entry.js').reviewRows(this._reviewToken, 'recurring.releaseOccurrence') }); } catch (error) { this._reviewRelease = null; U.toast('核对凭证已变化，请返回原草稿'); } } },
  onShow() {
    this.recording = false; this.render();
    if (!this._reviewRelease) return;
    const review = this._reviewRelease;
    this._reviewRelease = null;
    const rule = store.recurring.get(review.ruleId);
    const occurrence = rule && (rule.occurrences || []).find(item => item.key === review.occurrenceKey && !item.releasedAt && !store.costs.get(item.costId));
    if (!occurrence) return U.toast('期次已变化，请重新核对');
    this.confirmRelease(rule, occurrence);
  },

  render() {
    const today = U.today();
    const list = store.recurring.items().filter(rule => !rule.deletedAt).map(r => {
      const cat = C.catOf(r.category || r.cat);
      const mode = r.mode || r.calc && r.calc.mode || 'fixed';
      const completed = !!(r.installment && r.installment.index > r.installment.periods);
      const amount = completed ? r.installment.total : r.amount === undefined ? r.calc && r.calc.amount : r.amount;
      const unitPrice = r.unitPrice === undefined ? r.calc && r.calc.unitPriceDecimal : r.unitPrice;
      return Object.assign({}, r, {
        catName: cat.name, color: cat.color,
        dirName: r.dir === 'in' ? '收入' : '支出',
        freqName: (FREQS.find(f => f.k === r.freq) || {}).n || '每月',
        completed, statusText: completed ? '已记完' : r.enabled === false ? '已暂停' : '',
        amountLabel: completed ? '分期总额' : mode === 'fixed' ? '本期金额' : '单价',
        amountText: mode === 'fixed' ? U.money(amount)
          : U.money(unitPrice) + (mode === 'perMu' ? '/亩' : mode === 'perJin' ? '/斤' : '/人·天'),
        dueText: r.lastFiredAt ? '最近已记 ' + r.lastFiredAt : '还未记账',
        dayText: R.dayText(r),
        installmentText: r.installment ? completed ? '已记完 · 共 ' + r.installment.periods + ' 期' : '第 ' + r.installment.index + ' / ' + r.installment.periods + ' 期' : r.installPeriods ? '分 ' + r.installPeriods + ' 期 · 总额 ¥' + U.money(r.installTotalCents / 100) : ''
      });
    });
    const due = stats.recurringDue(today);
    this.setData({ list, due, empty: !list.length });
  },

  openNew() {
    this._editTarget = captureRule('');
    const sub = (store.tags.cost('asset')[0] || '');
    this.setData({
      sheet: 'edit',
      edit: { id: '', name: '', dir: 'out', cat: 'asset', sub, mode: 'fixed', amount: '', unitPrice: '', freq: 'month', day: 1, month: U.parse(U.today()).getMonth() + 1, dueTag: '不约定', startAt: U.today(), endAt: '', enabled: true, installTotal: '', installPeriods: '' },
      subList: store.tags.cost('asset').slice()
    });
    this.editView();
  },
  openEdit(e) {
    const r = store.recurring.get(e.currentTarget.dataset.id);
    if (!r || r.deletedAt) return;
    this._editTarget = captureRule(r.id);
    this.setData({
      sheet: 'edit',
      edit: Object.assign({ amount: '', unitPrice: '', installTotal: '', installPeriods: '' }, r, { mode: r.mode || r.calc && r.calc.mode || 'fixed', cat: r.category || r.cat, freq: r.frequency || r.freq, amount: r.amount || r.calc && r.calc.amount || '', unitPrice: r.unitPrice || r.calc && r.calc.unitPriceDecimal || '', month: R.anchorMonth(r), installTotal: r.installment ? String(r.installment.total) : r.installTotalCents ? String(r.installTotalCents / 100) : '', installPeriods: r.installment ? String(r.installment.periods) : r.installPeriods ? String(r.installPeriods) : '' }),
      subList: r.dir === 'in' ? store.tags.income() : store.tags.cost(r.category || r.cat).slice()
    });
    this.editView();
  },
  closeSheet() { this._editTarget = null; this.setData({ sheet: '', edit: null }); },
  toggleAdvanced() { this.setData({ advancedOpen: !this.data.advancedOpen }); },
  noop() {},
  onField(e) { this.setData({ ['edit.' + e.currentTarget.dataset.k]: e.detail.value }); },
  // 「多久一次」下面那行要填什么，随频率变：周几 / 几号 / 哪个月 + 几号
  editView() {
    const e = this.data.edit || {};
    this.setData({
      editNeedMonth: R.NEED_MONTH(e.freq),
      editRule: R.ruleText(e),
      editNext: R.nextText(Object.assign({}, e, { startAt: e.startAt || this.data.today }))
    });
  },
  pickFreq(e) {
    const freq = e.currentTarget.dataset.k;
    const patch = { 'edit.freq': freq };
    if (R.NEED_MONTH(freq) && !R.NEED_MONTH(this.data.edit.freq)) {
      patch['edit.month'] = U.parse(this.data.edit.startAt || this.data.today).getMonth() + 1;
    }
    this.setData(patch);
    this.editView();
  },
  pickDay(e) { this.setData({ 'edit.day': +e.currentTarget.dataset.d }); this.editView(); },
  pickDayIdx(e) { this.setData({ 'edit.day': (+e.detail.value || 0) + 1 }); this.editView(); },
  pickMonthIdx(e) { this.setData({ 'edit.month': (+e.detail.value || 0) + 1 }); this.editView(); },
  pickDir(e) {
    const dir = e.currentTarget.dataset.k;
    const cat = dir === 'in' ? C.INCOME_CATS[0].key : 'asset';
    this.setData({
      'edit.dir': dir, 'edit.cat': cat,
      'edit.sub': dir === 'in' ? (store.tags.income()[0] || '') : (store.tags.cost(cat)[0] || ''),
      'edit.mode': dir === 'in' ? 'fixed' : 'fixed',
      subList: dir === 'in' ? store.tags.income().slice() : store.tags.cost(cat).slice()
    });
  },
  pickCat(e) {
    const cat = e.currentTarget.dataset.k;
    const list = this.data.edit.dir === 'in' ? store.tags.income() : store.tags.cost(cat);
    this.setData({ 'edit.cat': cat, 'edit.sub': list[0] || '', subList: list.slice() });
  },
  pickSub(e) { this.setData({ 'edit.sub': e.currentTarget.dataset.n }); },
  pickMode(e) { this.setData({ 'edit.mode': e.currentTarget.dataset.k }); },
  pickTag(e) { this.setData({ 'edit.dueTag': e.currentTarget.dataset.n }); },
  onDate(e) { this.setData({ ['edit.' + e.currentTarget.dataset.k]: e.detail.value }); this.editView(); },
  toggleEnabled() { this.setData({ 'edit.enabled': !this.data.edit.enabled }); },

  save() {
    const e = this.data.edit;
    let previous;
    try { previous = checkRule(this._editTarget, e && e.id); }
    catch (error) { return U.toast('规则或账号已变化，输入保留，请重新核对'); }
    if (!(e.name || '').trim()) return U.toast('起个名字，如「土地流转」');
    const periods = Number(e.installPeriods), total = Number(e.installTotal);
    const hasInstallment = e.installPeriods !== '' || e.installTotal !== '';
    if (hasInstallment && (!Number.isInteger(periods) || periods < 2 || !Number.isFinite(total) || total <= 0 || Math.round(total * 100) < periods)) return U.toast('分期总额和整数期数无效');
    if (hasInstallment && e.mode !== 'fixed') return U.toast('分期请使用固定金额');
    if (!hasInstallment && e.mode === 'fixed' && (!Number.isFinite(Number(e.amount)) || !(Number(e.amount) > 0))) return U.toast('填每期金额');
    if (e.mode !== 'fixed' && (!Number.isFinite(Number(e.unitPrice)) || !(Number(e.unitPrice) > 0))) return U.toast('填单价');
    if (e.endAt && e.endAt < e.startAt) return U.toast('结束日期不能早于开始日期');
    if (previous && ((previous.frequency || previous.freq) !== e.freq || R.NEED_MONTH(e.freq) && R.anchorMonth(previous) !== Number(e.month))) return U.toast('频率或锚月变化请新建规则，旧期次与账目保留');
    if (previous && previous.installment && previous.installment.index > 1 && (!hasInstallment || periods !== previous.installment.periods)) return U.toast('已开始分期的期数不改；修改总额只调整未来期次');
    if (previous && previous.installment && (previous.occurrences || []).length && total !== previous.installment.total && !this._installmentReviewed) {
      const target = this._editTarget, form = domain.fingerprint(e);
      U.confirmIrreversible({ title: '核对未来分期', content: '已记和当前已开始期次金额保留，剩余未开始期次按新总额重新分摊。总额低于已保留金额时不能保存。新总额 ¥' + U.money(total), confirmText: '确认调整', success: result => {
        if (!result.confirm) return;
        this._installmentReviewed = true;
        try { this.save(); } finally { this._installmentReviewed = false; }
      } }, () => {
        checkRule(target, this.data.edit && this.data.edit.id);
        if (this._editTarget !== target || !this.data.edit || domain.fingerprint(this.data.edit) !== form) throw new Error('form_changed');
      });
      return;
    }
    const rec = {
      id: e.id || undefined, name: e.name.trim(), dir: e.dir, cat: e.cat, sub: e.sub || '', mode: e.mode,
      amount: parseFloat(e.amount) || 0, unitPrice: parseFloat(e.unitPrice) || 0,
      freq: e.freq, day: e.freq === 'week' ? +e.day : +e.day || 1,
      // 季 / 年必须记住落在哪个月，否则等于每次都在 1 月提醒
      month: R.NEED_MONTH(e.freq) ? (e.month || 1) : undefined,
      dueTag: e.dueTag, startAt: e.startAt, endAt: e.endAt || '',
      enabled: e.enabled !== false
    };
    rec.installment = null;
    if (hasInstallment) {
      const index = previous && previous.installment ? previous.installment.index : 1;
      const cents = Math.round(total * 100), regular = Math.floor(cents / periods);
      rec.installment = { total: cents / 100, periods, index };
      rec.amount = (index === periods ? cents - regular * (periods - 1) : regular) / 100;
    }
    try {
      checkRule(this._editTarget, e.id);
      if (store.executeBusiness) {
        const domain = require('../../../utils/business-domain.js');
        const calc = { mode: e.mode };
        if (e.mode === 'fixed') calc.amount = Number(e.amount);
        else calc.unitPriceDecimal = String(e.unitPrice);
        const values = { name: e.name.trim(), dir: e.dir, category: e.cat, sub: e.sub || '', frequency: e.freq, startAt: e.startAt, ...(e.endAt ? { endAt: e.endAt } : {}), day: Number(e.day), ...(R.NEED_MONTH(e.freq) ? { anchorMonth: Number(e.month) } : {}), calc, enabled: e.enabled !== false };
        if (hasInstallment) { values.installTotalCents = domain.moneyCents(e.installTotal); values.installPeriods = Number(e.installPeriods); }
        else if (previous && (previous.installment || previous.installPeriods)) { values.installTotalCents = null; values.installPeriods = null; }
        const outcome = store.executeBusiness(e.id ? 'recurring.update' : 'recurring.create', e.id ? { ruleId: e.id, patch: values } : Object.assign({ id: U.uid('rec') }, values));
        if (!outcome.ok) return U.toast('周期规则未保存，输入保留');
      }
    } catch (error) { return U.toast('周期规则未保存，请核对金额与日期'); }
    U.toast(e.id ? '改好了' : '存好了', 'success');
    this._editTarget = null;
    this.setData({ sheet: '', edit: null });
    this.render();
  },
  remove(e) {
    const id = e.currentTarget.dataset.id;
    const target = captureRule(id);
    wx.showModal({
      title: '删掉这个周期账', content: '已生成的账目不受影响，只是以后不再提醒。',
      confirmText: '删掉', confirmColor: '#B3372B',
      success: r => { if (r.confirm) { try { checkRule(target, id); store.executeBusiness('recurring.remove', { ruleId: id }); this.render(); } catch (error) { U.toast('未删除，旧账和规则保留'); } } }
    });
  },
  // 到期 → 直接带参进记一笔（金额分类已填好），确认后标记本期已生成
  record(e) {
    const id = e.currentTarget.dataset.id;
    const r = store.recurring.get(id);
    if (!r || r.deletedAt || r.enabled === false || this.recording) return;
    const date = e.currentTarget.dataset.date || U.today();
      if ((r.occurrences || []).some(item => item.key === require('../../../utils/business-domain.js').occurrenceKey(r, date) && !item.releasedAt) || r.lastFiredAt === date) return U.toast('本期已经记过');
    this.recording = true;
    wx.navigateTo({ url: '/pages/cost-edit/cost-edit?recurring=' + encodeURIComponent(id) + '&recurringDate=' + date,
      events: { recurringSaved: result => {
        const cost = result && store.costs.get(result.costId);
        const current = store.recurring.get(id);
        if (!cost || !current || cost.recurringId !== id || cost.recurringDate !== date || current.lastFiredAt === date) return;
        this.render();
      } },
      fail: () => { this.recording = false; U.toast('打开失败，本期仍待记'); }
    });
  },
  recordNow(e) { this.record(e); },
  choosePeriod(e) {
    const ruleId = e.currentTarget.dataset.id;
    const target = captureRule(ruleId);
    wx.showModal({ title: '选择待补期次', editable: true, placeholderText: '输入该期日期，如 2026-10-01', confirmText: '选期次', success: result => {
      if (!result.confirm) return;
      let rule;
      try { rule = checkRule(target, ruleId); }
      catch (error) { return U.toast('规则或账号已变化，请重新选择期次'); }
      const date = (result.content || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > U.today()) return U.toast('请填写有效的过去期次日期');
      if (!rule || rule.deletedAt || rule.enabled === false || rule.startAt && date < rule.startAt || rule.endAt && date > rule.endAt) return U.toast('该日期不在有效规则范围内');
      const key = require('../../../utils/business-domain.js').occurrenceKey(rule, date);
      if ((rule.occurrences || []).some(item => item.key === key && !item.releasedAt)) return U.toast('该期已记，去原账核对');
      wx.navigateTo({ url: '/pages/cost-edit/cost-edit?recurring=' + encodeURIComponent(ruleId) + '&recurringDate=' + encodeURIComponent(date) });
    } });
  },
  reviewDeletedPeriod(e) {
    const rule = store.recurring.get(e.currentTarget.dataset.id);
    const missing = (rule && rule.occurrences || []).filter(item => !item.releasedAt && !store.costs.get(item.costId));
    if (!missing.length) return U.toast('没有永久删除的已记期次，请从原账核对');
    pickPeriod(missing, occurrence => this.confirmRelease(rule, occurrence));
  },
  confirmRelease(rule, occurrence) {
    let command = { contractVersion: 2, commandId: U.uid('command'), commandType: 'recurring.releaseOccurrence', payload: { ruleId: rule.id, occurrenceKey: occurrence.key, deletedCostRef: { costId: occurrence.costId, commandId: occurrence.commandId || '' }, reason: '用户核对永久删除原账后明确重新补记', explicitReRecord: true } };
    try {
      if (this._reviewToken) {
        command = require('../../../utils/advisor-entry.js').readReview(this._reviewToken, 'recurring.releaseOccurrence').command;
        if (command.payload.ruleId !== rule.id || command.payload.occurrenceKey !== occurrence.key) throw new Error('target_mismatch');
      } else command.expectedVersions = require('../../../utils/business-domain.js').execute(store.db(), command, { today: U.today() }).requiredReferences;
    }
    catch (error) { return U.toast('原期次已变化，请重新核对'); }
    U.confirmIrreversible({ title: '核对后重新补记', content: '原期账目已永久删除，无法恢复。释放该期后才可重新补记，旧操作证据仍保留。日期 ' + occurrence.date + '，原账 ' + occurrence.costId, confirmText: '允许补记', success: async result => {
      if (!result.confirm) return;
      try {
        const result = this._reviewToken ? await require('../../../utils/advisor-entry.js').executeReview(this._reviewToken, 'recurring.releaseOccurrence') : store.executeBusiness(command);
        if (!result.ok) return U.toast('未释放，原期次保留');
        this.render();
        wx.navigateTo({ url: '/pages/cost-edit/cost-edit?recurring=' + encodeURIComponent(rule.id) + '&recurringDate=' + occurrence.date });
      } catch (error) { U.toast('未释放，原期次保留，请稍后重试'); }
    } }, () => { require('../../../utils/business-domain.js').execute(store.db(), command, { today: U.today() }); });
  },
  goDebt() { wx.navigateTo({ url: '/subpackages/finance/report/report?view=debt' }); }
});

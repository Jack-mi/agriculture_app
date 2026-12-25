const store = require('../../utils/store.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const advisor = require('../../utils/advisor.js');
const pesticide = require('../../utils/pesticide.js');
const advisorEntry = require('../../utils/advisor-entry.js');
const auth = require('../../utils/auth.js');

// 原生 ActionSheet 最多 6 项，每页放 5 条扣量和一个「更多」。
function pickApplied(items, onPick) {
  const pick = offset => {
    const page = items.slice(offset, offset + 5);
    wx.showActionSheet({
      itemList: page.map(item => (item.name || item.itemId) + ' · ' + (item.consumedDecimal === undefined ? item.qty : item.consumedDecimal) + (item.baseUnit || item.unit || '')).concat(offset + 5 < items.length ? ['更多扣量'] : []),
      success: selected => {
        if (selected.tapIndex === page.length && offset + 5 < items.length) return pick(offset + 5);
        const index = offset + selected.tapIndex;
        if (items[index]) onPick(items[index], index);
      }
    });
  };
  pick(0);
}

Page({
  data: {
    id: '', seasonId: '', opsAll: [], ops: {}, text: '', date: '', today: '',
    dateStart: '', dateEnd: '',
    growth: '', pest: '', machine: '', areaMu: '',
    materials: [], materialTypes: C.MATERIAL_TYPES, materialUnits: C.MATERIAL_UNITS,
    moisture: '', moistQuick: C.MOISTURE, isEdit: false,
    w: null, seasonLabel: '', linkedCost: 0, plotId: '',
    show: {}, src: {}, ph: {}, hasOps: false,
    taskId: '', fromTask: '', matWarn: {}, crop: '', stockChoice: 'recordOnly', hiddenSummary: '', phase: 'inSeason'
  },

  onLoad(q) {
    q = U.recordQuery(q);
    let draft;
    if (q.draftToken) {
      draft = advisorEntry.takeDraft(decodeURIComponent(q.draftToken), 'log');
      if (!draft) { U.toast('草稿已过期，回原对话重新核对'); wx.navigateBack(); return; }
      this._advisorDraft = draft;
      this.setData({ editingAdvisorDraft: true });
      const payload = draft.payload;
      q = Object.assign({}, q, { id: payload.logId || '', seasonId: payload.seasonId || payload.seasonIds && payload.seasonIds[0] || draft.context.seasonId || '', taskId: payload.taskId || '' });
      if (payload.seasonIds && payload.seasonIds.length > 1) U.toast('多季草稿，保存时分别写入所选各季');
    }
    let s;
    if (q.id) {
      const l = store.logs.get(q.id);
      if (!l) return wx.navigateBack();
      s = store.seasons.get(l.seasonId);
      const ops = {}; (l.ops || []).forEach(o => { ops[o] = true; });
      this.setData({
        id: l.id, seasonId: l.seasonId, ops, text: l.text || '', date: l.date,
        growth: l.growth || '', pest: l.pest || '', machine: l.machine || '',
        areaMu: l.areaMu ? String(l.areaMu) : '',
        materials: store.logs.materialsOf(l).map(m => this.matRow(m)),
        moisture: l.moisture || '', isEdit: true,
        phase: l.phase || 'inSeason', stockChoice: l.stockChoice || 'recordOnly',
        linkedCost: store.db().costs.filter(c => c.logId === l.id).reduce((a, c) => a + store.costs.amountFor(c, l.seasonId), 0)
      });
      // 旧记录：没有被所选类型覆盖、但已有内容的项，编辑时仍显示，避免看不到历史数据
      this._legacy = { mat: store.logs.materialsOf(l).length > 0, machine: !!l.machine, area: !!l.areaMu, growth: !!l.growth, pest: !!l.pest, moisture: !!l.moisture };
      wx.setNavigationBarTitle({ title: '修改记事' });
    } else {
      s = store.seasons.get(q.seasonId);
      this.setData({ seasonId: q.seasonId, date: q.date || U.today() });
      if (q.date && q.date !== U.today()) wx.setNavigationBarTitle({ title: '补记农事' });
      // 来自任务 / 对话的预填：活的类型、农资、面积、文字
      const pre = {};
      if (q.ops) { const ops = {}; decodeURIComponent(q.ops).split(',').filter(Boolean).forEach(o => { ops[o] = true; }); pre.ops = ops; }
      if (q.mat) pre.materials = [this.matRow({ type: decodeURIComponent(q.mat), name: q.matName ? decodeURIComponent(q.matName) : '', unit: q.matUnit ? decodeURIComponent(q.matUnit) : (C.MATERIAL_UNIT_DEFAULT[decodeURIComponent(q.mat)] || '') })];
      if (q.mu) pre.areaMu = String(q.mu);
      if (q.text) pre.text = decodeURIComponent(q.text);
      if (q.taskId) {
        const tk = store.tasks.get(decodeURIComponent(q.taskId));
        if (tk) { pre.taskId = tk.id; pre.fromTask = tk.title; }
      }
      this.setData(pre);
    }
    // 日期限制在当前种植季起止范围内（已收获季节可补记到收获日）
    if (s) this.setData({ dateStart: '', dateEnd: U.today() });
    const plot = s && store.plots.get(s.plotId);
    this.setData({ today: U.today(), seasonLabel: plot ? plot.name + ' · ' + C.cropOf(s.crop).name : '', plotId: s ? s.plotId : '', crop: s ? s.crop : '' });
    if (draft) {
      const payload = draft.payload;
      const ops = {}; (payload.ops || []).forEach(operation => { ops[operation] = true; });
      const values = payload.patch || payload;
      this.setData({ ops: values.ops === undefined && payload.ops === undefined ? this.data.ops : Object.fromEntries((values.ops || payload.ops || []).map(operation => [operation, true])), text: values.text === undefined ? this.data.text : values.text, date: values.date || this.data.date, machine: values.machine === undefined ? this.data.machine : values.machine, areaMu: values.areaMuDecimal === undefined ? values.areaMu || this.data.areaMu : values.areaMuDecimal, growth: values.growth === undefined ? this.data.growth : values.growth, pest: values.pest === undefined ? this.data.pest : values.pest, moisture: values.moisture === undefined ? this.data.moisture : values.moisture, phase: values.phase || this.data.phase, stockChoice: values.stockChoice || this.data.stockChoice, materials: (values.materials === undefined ? this.data.materials : values.materials).map(material => this.matRow(material)) });
    }
    this.checkMats();
    this.showWx();
    this.syncFields();
  },

  matRow(m) {
    m = m || {};
    const ti = C.MATERIAL_TYPES.indexOf(m.type);
    const unit = m.unit || (m.baseUnit ? m.baseUnit + (m.quantityBasis === 'perMu' ? '/亩' : '') : '斤/亩');
    const ui = C.MATERIAL_UNITS.indexOf(unit);
    return {
      type: ti >= 0 ? m.type : '化肥', typeIndex: ti >= 0 ? ti : 2,
      name: m.name || '', rate: m.quantityDecimal !== undefined && m.quantityDecimal !== null ? String(m.quantityDecimal) : m.rate !== undefined && m.rate !== '' ? String(m.rate) : '',
      unit, unitIndex: ui >= 0 ? ui : 0,
      itemId: m.itemId || '', quantityBasis: m.quantityBasis || '', areaMuDecimal: m.areaMuDecimal || ''
    };
  },

  onShow() { this.loadTags(); this.syncFields(); },

  // 上下对应：只显示"已选的活"需要的填写项；编辑旧记录时有内容的项也保留显示
  syncFields() {
    const d = this.data;
    const sel = d.opsAll.map(t => t.name).filter(o => d.ops[o]);
    const show = {}, src = {};
    sel.forEach(o => {
      const tag = store.tags.logTag(o);
      ((tag && tag.fields) || []).forEach(f => { show[f] = true; (src[f] = src[f] || []).push(o); });
    });
    const keep = this._legacy || {};
    Object.keys(keep).forEach(f => { if (keep[f] && !show[f]) { show[f] = true; src[f] = src[f] || []; } });
    const existing = { machine: d.machine, area: d.areaMu, growth: d.growth, pest: d.pest, moisture: d.moisture };
    const hiddenSummary = Object.keys(existing).filter(field => existing[field] && !show[field]).map(field => ({ machine: '机械', area: '面积', growth: '长势', pest: '病虫害', moisture: '墒情' }[field] + '：' + existing[field]));
    if (!show.mat && d.materials.length) hiddenSummary.push('已有材料：' + d.materials.map(material => material.name + ' ' + material.rate + material.unit).join('、'));
    const ph = {};
    Object.keys(C.LOG_FIELD_PH).forEach(f => {
      const m = C.LOG_FIELD_PH[f]; const hit = (src[f] || []).find(o => m[o]);
      ph[f] = hit ? m[hit] : m._;
    });
    const srcText = {}; Object.keys(src).forEach(f => { srcText[f] = src[f].join(' · '); });
    this.setData({ show, src: srcText, ph, hasOps: sel.length > 0, hiddenSummary: hiddenSummary.join(' · ') });
  },

  // 记事类型 = 用户自定义；旧记录里已删除的类型临时补回
  loadTags() {
    const list = store.tags.log().map(t => ({ name: t.name, color: t.color }));
    Object.keys(this.data.ops).forEach(o => {
      if (this.data.ops[o] && !list.some(t => t.name === o)) list.push({ name: o, color: '#9A8F7A' });
    });
    this.setData({ opsAll: list });
  },

  showWx() {
    const w = this.data.plotId && store.weather.get(this.data.plotId, this.data.date);
    this.setData({ w: w || null });
  },

  toggleOp(e) {
    const o = e.currentTarget.dataset.o;
    const ops = Object.assign({}, this.data.ops);
    ops[o] = !ops[o];
    const patch = { ops };
    // 首次选中带农资的活（施肥/打药/播种…）：自动加一行对应品类，省一步
    const tag = store.tags.logTag(o);
    if (ops[o] && tag && (tag.fields || []).indexOf('mat') >= 0 && tag.matType && !this.data.materials.some(m => m.type === tag.matType)) {
      patch.materials = this.data.materials.concat([this.matRow({ type: tag.matType, unit: C.MATERIAL_UNIT_DEFAULT[tag.matType] })]);
    }
    this.setData(patch);
    this.syncFields();
  },
  addOp() {
    wx.showModal({
      title: '新增记事类型', editable: true, placeholderText: '如：镇压、中耕、测产',
      success: r => {
        if (!r.confirm) return;
        const name = (r.content || '').trim();
        if (!name) return U.toast('请输入类型名称');
        if (!store.tags.logTag(name)) {
          try { store.executeBusiness('configuration.apply', { kind: 'logType', operation: 'create', values: { name } }); }
          catch (error) { return U.toast('添加失败'); }
        }
        const ops = Object.assign({}, this.data.ops); ops[name] = true;
        this.setData({ ops });
        this.loadTags();
        this.syncFields();
        U.toast('可在「管理类型」里给它设置要填的项');
      }
    });
  },
  manageTags() { wx.navigateTo({ url: '/subpackages/finance/tags/tags?tab=log' }); },
  onText(e) { this.setData({ text: e.detail.value }); },
  pickStockChoice(e) { this.setData({ stockChoice: e.currentTarget.dataset.k }); },
  pickPhase(e) { this.setData({ phase: e.currentTarget.dataset.k }); },
  onDate(e) { this.setData({ date: e.detail.value }); this.showWx(); },
  onGrowth(e) { this.setData({ growth: e.detail.value }); },
  onPest(e) { this.setData({ pest: e.detail.value }); },
  onMachine(e) { this.setData({ machine: e.detail.value }); },
  onAreaMu(e) { this.setData({ areaMu: e.detail.value }); },
  onMoist(e) { this.setData({ moisture: e.detail.value }); },
  pickMoist(e) { this.setData({ moisture: e.currentTarget.dataset.m }); },

  addMat() { this.setData({ materials: this.data.materials.concat([this.matRow()]) }); },
  delMat(e) {
    const list = this.data.materials.slice();
    list.splice(e.currentTarget.dataset.i, 1);
    this.setData({ materials: list });
    this.syncFields();
  },
  onMatType(e) {
    const i = e.currentTarget.dataset.i, ti = +e.detail.value;
    const unit = C.MATERIAL_UNIT_DEFAULT[C.MATERIAL_TYPES[ti]] || this.data.materials[i].unit;
    this.setData({ ['materials[' + i + '].typeIndex']: ti, ['materials[' + i + '].type']: C.MATERIAL_TYPES[ti], ['materials[' + i + '].unit']: unit, ['materials[' + i + '].unitIndex']: Math.max(0, C.MATERIAL_UNITS.indexOf(unit)), ['materials[' + i + '].quantityBasis']: unit.includes('/亩') ? 'perMu' : 'total' });
  },
  onMatUnit(e) {
    const i = e.currentTarget.dataset.i, ui = +e.detail.value;
    const unit = C.MATERIAL_UNITS[ui];
    if (!unit) return;
    this.setData({ ['materials[' + i + '].unitIndex']: ui, ['materials[' + i + '].unit']: unit, ['materials[' + i + '].quantityBasis']: unit.includes('/亩') ? 'perMu' : 'total' });
    this.checkMats();
  },
  onMatName(e) { this.setData({ ['materials[' + e.currentTarget.dataset.i + '].name']: e.detail.value }); this.checkMats(); },
  onMatRate(e) { this.setData({ ['materials[' + e.currentTarget.dataset.i + '].rate']: e.detail.value }); this.checkMats(); },
  // 农药合规：记录时只提醒、不拦保存
  checkMats() {
    const w = {};
    (this.data.materials || []).forEach((m, i) => {
      if (m.type !== '农药' || !m.name) return;
      const r = pesticide.check(this.data.crop, m.name, m.rate, m.unit);
      if (r.level !== 'unknown') w[i] = r;
    });
    this.setData({ matWarn: w });
  },

  collect() {
    const d = this.data;
    if (!store.seasons.get(d.seasonId)) { U.toast('原种植季已删除，恢复后再修改'); return null; }
    const season = store.seasons.get(d.seasonId);
    if (!d.date || d.date > U.today()) { U.toast('农事日期不能晚于今天'); return null; }
    if (d.date < season.sowDate && d.phase !== 'preSowing' || season.harvestDate && d.date > season.harvestDate && d.phase !== 'postHarvest') { U.toast('季外作业请明确播前准备或收后整理'); return null; }
    const ops = d.opsAll.map(t => t.name).filter(o => d.ops[o]);
    const sh = d.show || {};
    const materials = d.materials
      .map(m => ({ type: m.type, name: (m.name || '').trim(), rate: m.rate !== '' ? parseFloat(m.rate) : '', unit: m.unit, quantityBasis: m.quantityBasis || (m.unit.includes('/亩') ? 'perMu' : 'total'), areaMuDecimal: m.areaMuDecimal || '' }))
      .filter(m => m.name || m.rate !== '');
    // 只保存当前显示的填写项（取消某项活后，它对应的内容不再落库）
    const v = (f, x) => x;
    const growth = v('growth', d.growth.trim()), pest = v('pest', d.pest.trim()), machine = v('machine', d.machine.trim());
    const areaMu = v('area', d.areaMu), moisture = v('moisture', d.moisture.trim());
    if (areaMu && (!Number.isFinite(+areaMu) || +areaMu <= 0)) { U.toast('作业面积须为正数'); return null; }
    if (materials.some(material => material.rate !== '' && (!Number.isFinite(material.rate) || material.rate < 0))) { U.toast('农资用量不能为负或无效'); return null; }
    const empty = !ops.length && !d.text.trim() && !moisture && !growth && !pest && !machine && !areaMu && !materials.length;
    if (empty || !ops.length) { U.toast('请选一项实际作业类型，可自定义'); return null; }
    const fert = materials.find(m => m.type === '化肥');
    return {
      id: d.id || undefined, seasonId: d.seasonId, date: d.date, phase: d.phase, ops, text: d.text.trim(), stockChoice: d.stockChoice,
      growth, pest, machine,
      areaMu: areaMu ? parseFloat(areaMu) : '',
      materials,
      // 旧字段同步写入首条化肥明细，兼容老版本读取
      fertName: fert ? fert.name : '', fertRate: fert && fert.rate !== '' ? fert.rate : '',
      moisture
    };
  },

  async save() {
    if (this._advisorDraft && this._advisorDraft.card) {
      const record = this.collect();
      if (!record) return;
      try {
        const payload = Object.assign({}, record, { seasonIds: this._advisorDraft.payload.seasonIds || [record.seasonId], ...(this._advisorDraft.payload.cost ? { cost: this._advisorDraft.payload.cost } : {}), ...(this.data.taskId ? { taskId: this.data.taskId } : {}) });
        const updated = await advisorEntry.updateDraft(this._advisorDraft, this.data.isEdit ? { logId: record.id, patch: payload } : payload);
        if (this.getOpenerEventChannel) this.getOpenerEventChannel().emit('advisorDraftUpdated', updated);
        U.toast('草稿已修改，返回参谋核对确认');
        wx.navigateBack();
      } catch (error) { U.toast('草稿未更新，输入保留，请核对日期和用量'); }
      return;
    }
    const saved = await this.persistDraft();
    if (!saved) return;
    if (!store.executeBusiness) advisor.onLogSaved(saved, this.data.isEdit ? '' : this.data.taskId);
    U.toast(this.data.taskId && !this.data.isEdit ? '记好了，任务完成' : '记好了', 'success');
    setTimeout(() => wx.navigateBack(), 450);
  },
  async persistDraft() {
    if (!this._advisorDraft || !this._advisorDraft.card) return this.persist();
    await this.save();
    return null;
  },

  // 农资用量 → 库存扣减（可在「类型管理 → 记事类型」关掉）
  // 编辑时先把上次扣的加回来，再按新值扣，避免重复扣
  applyStock(l, prevApplied) {
    return store.stock.applyLog(l, prevApplied);
  },

  // 统一落库（记事本身 + 库存扣减）
  persist() {
    const l = this.collect();
    if (!l) return null;
    if (store.executeBusiness) {
      try {
        const payload = { seasonId: l.seasonId, date: l.date, phase: l.phase, ops: l.ops, text: l.text, machine: l.machine, areaMuDecimal: l.areaMu ? String(l.areaMu) : null, growth: l.growth, pest: l.pest, moisture: l.moisture, stockChoice: l.stockChoice, materials: l.materials.map(material => ({ type: material.type, name: material.name, quantityBasis: material.quantityBasis, quantityDecimal: material.rate === '' ? null : String(material.rate), baseUnit: material.unit.replace('/亩', ''), ...(material.quantityBasis === 'perMu' && (material.areaMuDecimal || l.areaMu) ? { areaMuDecimal: String(material.areaMuDecimal || l.areaMu) } : {}) })), ...(this.data.taskId ? { taskId: this.data.taskId } : {}) };
        const outcome = store.executeBusiness(l.id ? 'log.update' : 'log.create', l.id ? { logId: l.id, patch: payload } : Object.assign({ id: U.uid('log') }, payload));
        if (!outcome.ok) { U.toast(outcome.message || '保存失败，原记录保留'); return null; }
        const reference = (outcome.changes || []).find(change => change.collection === 'logs');
        return reference ? store.logs.get(reference.id) : (outcome.records || []).map(id => store.logs.get(id)).find(Boolean) || null;
      } catch (error) { U.toast('保存失败，请核对材料、单位与库存'); return null; }
    }
    return null;
  },

  // 保存并关联一笔花费：按第一个设置了"默认记账类别"的记事类型带入
  async saveWithCost() {
    if (this._advisorDraft) return this.save();
    const saved = await this.persistDraft();
    if (!saved) return;
    const l = saved;
    if (!store.executeBusiness) advisor.onLogSaved(saved, this.data.isEdit ? '' : this.data.taskId);
    const tag = l.ops.map(o => store.tags.logTag(o)).find(t => t && t.costCat);
    const cat = tag ? tag.costCat : 'agri';
    const sub = (tag && tag.costSub) || store.tags.cost(cat)[0] || '';
    const matText = l.materials.map(m => m.name + (m.rate !== '' ? ' ' + m.rate + m.unit : '')).join('、');
    const note = encodeURIComponent([l.ops.join('、'), matText].filter(Boolean).join(' · '));
    wx.redirectTo({
      url: '/pages/cost-edit/cost-edit?seasonId=' + l.seasonId + '&logId=' + saved.id + '&date=' + l.date +
        '&cat=' + cat + '&sub=' + encodeURIComponent(sub) + '&note=' + note + (l.areaMu ? '&mu=' + l.areaMu : '')
    });
  },

  del() {
    const session = auth.requireSession(), id = this.data.id, version = store.businessDomain.version(store.logs.get(id));
    if (!version) return;
    wx.showModal({
      title: '删除这条记事', content: '关联账目和原扣库保留，不表示实物回库。', confirmText: '删除', confirmColor: '#B3372B',
      success: r => {
        if (!r.confirm) return;
        try {
          auth.check(session);
          if (this.data.id !== id || store.businessDomain.version(store.logs.get(id)) !== version) return U.toast('记事已变化，请重新确认');
          store.executeBusiness('log.remove', { logId: id }); wx.navigateBack();
        } catch (error) { U.toast('删除未完成，原记录保留'); }
      }
    });
  },
  correctApplied() {
    const session = auth.requireSession(), id = this.data.id, log = store.logs.get(id), version = store.businessDomain.version(log);
    const applied = log && (log.stockApplied || []).map(item => Object.assign({}, item));
    if (!applied.length) return U.toast('这条原记录没有已确认扣量');
    const oldAppliedRef = store.businessDomain.fingerprint(applied);
    const checkOriginal = () => {
      auth.check(session);
      const current = store.logs.get(id);
      if (this.data.id !== id || store.businessDomain.version(current) !== version || store.businessDomain.fingerprint(current && current.stockApplied || []) !== oldAppliedRef) throw new Error('log_changed');
    };
    pickApplied(applied, (current, selectedIndex) => {
      try { checkOriginal(); } catch (error) { return U.toast('原扣量已变化，请重新核对'); }
      wx.showModal({ title: '核对原实际用量', editable: true, content: String(current.consumedDecimal === undefined ? current.qty : current.consumedDecimal), confirmText: '更正', success: result => {
        if (!result.confirm) return;
        const value = String(result.content || '').trim();
        if (!/^\d+(?:\.\d{1,6})?$/.test(value)) return U.toast('请输入有效非负数量');
        const desiredApplied = applied.map((item, index) => Object.assign({}, item, { itemId: item.itemId || item.name, baseUnit: item.baseUnit || item.unit, consumedDecimal: index === selectedIndex ? value : String(item.consumedDecimal === undefined ? item.qty : item.consumedDecimal), qty: index === selectedIndex ? Number(value) : item.qty }));
        try {
          checkOriginal();
          store.executeBusiness('log.correctAppliedUsage', { logId: id, oldAppliedRef, desiredApplied, reason: '用户核对原实际用量' });
          U.toast('原扣量已更正'); setTimeout(() => wx.navigateBack(), 400);
        } catch (error) { U.toast('更正未完成，原扣量保留'); }
      } });
    });
  }
});

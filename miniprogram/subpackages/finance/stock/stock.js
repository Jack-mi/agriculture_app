// 库存：农资（手动入出库，可自动扣减）/ 粮食（由收获量与卖粮收入派生）
const store = require('../../../utils/store.js');
const stats = require('../../../utils/stats.js');
const C = require('../../../utils/const.js');
const U = require('../../../utils/util.js');
const domain = require('../../../utils/business-domain.js');
const auth = require('../../../utils/auth.js');
const sample = require('../../../utils/guest-sample.js');

const AGRI_UNITS = ['袋', '斤', '瓶', '件', '吨', '公斤', 'ml', 'g', '株'];

Page({
  data: {
    tabs: [{ k: 'agri', n: '农资' }, { k: 'grain', n: '粮食' }], tab: 'agri',
    inited: false, sum: {}, items: [], grain: [], units: AGRI_UNITS, sample,
    sheet: '', move: { dir: 'in', name: '', unit: '袋', qty: '', price: '', date: '', warnAt: '', makeCost: true },
    names: [], cats: C.COST_CATS, pickCat: 'agri', pickSub: '化肥', today: '', movements: [], movementEdit: null, itemDetail: null
  },
  onLoad() { this.setData({ today: U.today() }); },
  onShow() { this.render(); },

  render() {
    const s = stats.stockSummary();
    const agriNames = s.items.map(x => x.name);
    ['种子', '农药', '化肥'].forEach(n => { if (agriNames.indexOf(n) < 0) agriNames.push(n); });
    // 粮食：按季派生（收获量 − 已卖）
    const grain = store.seasons.all().map(se => {
      const p = store.plots.get(se.plotId) || {};
      const harvest = +se.yieldJin || 0;
      let sold = 0;
      let ambiguous = false;
      // 已卖斤数只认「按斤×价」记的卖粮（calc.qty）；只填金额的不猜
      store.costs.all(c => store.isIncome(c) && c.cat === 'grain' && store.costs.allocOf(c).some(a => a.seasonId === se.id))
        .forEach(c => {
          const result = domain.grainQuantity(c, se.id);
          if (!result.known) ambiguous = true;
          else sold += result.quantity;
        });
      return {
        id: se.id, name: (p.name || '未命名') + ' · ' + C.cropOf(se.crop).name,
        harvest: U.money(harvest), sold: U.money(sold), onHand: ambiguous ? '待核对' : U.money(harvest - sold),
        onHandNum: harvest - sold, ambiguous, oversold: sold > harvest, finished: se.status === 'done'
      };
    }).filter(g => g.harvest !== '0' || g.onHandNum < 0 || g.ambiguous);
    this.setData({
      inited: store.stock.inited(),
      sum: { total: s.totalValueText, count: s.count, low: s.lowCount },
      items: s.items, grain, names: agriNames,
      movements: auth.isAuthenticated() && store.stock.movements ? store.stock.movements().slice().reverse().map(movement => Object.assign({}, movement, { name: (store.stock.items().find(item => item.id === movement.itemId) || {}).name || '农资', quantityText: movement.quantityDeltaDecimal, priceText: movement.unitCostDecimal === null || movement.unitCostDecimal === undefined ? '价格未填' : '¥' + movement.unitCostDecimal, dateText: movement.occurredOn })) : [],
      guest: !auth.isAuthenticated()
    });
  },

  setTab(e) { this.setData({ tab: e.currentTarget.dataset.k }); },
  sellGrain(e) { wx.navigateTo({ url: '/pages/cost-edit/cost-edit?seasonId=' + encodeURIComponent(e.currentTarget.dataset.id) + '&dir=in&cat=grain' }); },
  openHarvest(e) { wx.navigateTo({ url: '/pages/harvest/harvest?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  initStock() { this.startMove('in'); this.setData({ 'move.initial': true, 'move.makeCost': false }); },
  initLogOnly() {
    try {
      const result = store.executeBusiness('configuration.apply', { kind: 'preference', operation: 'update', values: { stockInit: true, logStock: false } });
      if (!result.ok) return U.toast('设置未保存');
      U.toast('只记录不扣减'); this.render();
    } catch (error) { U.toast('设置未保存'); }
  },

  startMove(dir, name) {
    const it = name ? store.stock.find(name) : null;
    this._movementId = null;
    this.setData({
      sheet: 'move',
      'move.dir': dir || 'in', 'move.name': name || '', 'move.unit': it ? it.unit : '袋',
      'move.qty': '', 'move.price': it ? String(it.lastPrice || '') : '',
      'move.warnAt': it && it.warnAt ? String(it.warnAt) : '', 'move.date': U.today(), 'move.makeCost': false, 'move.initial': false, 'move.itemOnly': false, 'move.recordOnly': false, 'move.itemId': it && it.id || '', 'move.daySequence': ''
    });
  },
  openMove(e) {
    const d = e.currentTarget.dataset || {};
    this.startMove(d.dir || 'in', d.name || '');
  },
  // 页面上不再有独立的「新增品项」入口：它成为入库弹层里的一个开关，和入库共用同一张表单
  newItem() { this.startMove('in'); this.setData({ 'move.itemOnly': true }); },
  toggleItemOnly() {
    const next = !this.data.move.itemOnly;
    // 从「只建品项」切回入库时，沿用刚填的品名；反向切过去时清掉数量和日期，避免带出无效的入库数据
    this.setData({ 'move.itemOnly': next, ...(next ? { 'move.qty': '', 'move.price': '', 'move.makeCost': false, 'move.recordOnly': false } : {}) });
  },
  initializeItem() { const name = this.data.itemDetail.name; this.closeItem(); this.startMove('in', name); this.setData({ 'move.initial': true }); },
  closeSheet() { this.setData({ sheet: '' }); },
  noop() {},
  pickDir(e) { this.setData({ 'move.dir': e.currentTarget.dataset.k, 'move.makeCost': false }); },
  pickName(e) { this.setData({ 'move.name': e.currentTarget.dataset.n }); },
  pickUnit(e) { this.setData({ 'move.unit': e.currentTarget.dataset.u }); },
  onField(e) { this.setData({ ['move.' + e.currentTarget.dataset.k]: e.detail.value }); },
  onDate(e) { this.setData({ 'move.date': e.detail.value }); },
  toggleCost() { this.setData({ 'move.makeCost': !this.data.move.makeCost }); },
  toggleRecordOnly() { this.setData({ 'move.recordOnly': !this.data.move.recordOnly }); },
  editMovement(e) { const movement = this.data.movements.find(item => item.id === e.currentTarget.dataset.id); if (movement) this.setData({ movementEdit: { itemId: movement.itemId, eventId: movement.id, occurredOn: movement.occurredOn, unitCostDecimal: movement.unitCostDecimal || '', reason: '' } }); },
  onMovementField(e) { this.setData({ ['movementEdit.' + e.currentTarget.dataset.k]: e.detail.value }); },
  closeMovement() { this.setData({ movementEdit: null }); },
  saveMovement() {
    const edit = this.data.movementEdit;
    if (!edit || !edit.reason.trim()) return U.toast('请填写更正原因');
    try {
      const outcome = store.stock.updateMovement({ itemId: edit.itemId, eventId: edit.eventId, patch: { occurredOn: edit.occurredOn, unitCostDecimal: edit.unitCostDecimal || null }, reason: edit.reason.trim() });
      if (!outcome.ok) return U.toast('更正未完成，原流水保留');
      this.closeMovement(); this.render(); U.toast('流水更正已保存');
    } catch (error) { U.toast('更正未完成，请核对日期与单价'); }
  },
  pickMovementSequence(e) { this.setData({ 'move.daySequence': e.detail.value }); },
  addName() {
    wx.showModal({
      title: '新增品名', editable: true, placeholderText: '如：复合肥 40kg',
      success: r => { if (r.confirm && (r.content || '').trim()) this.setData({ 'move.name': r.content.trim() }); }
    });
  },
  pickCat(e) { const k = e.currentTarget.dataset.k; this.setData({ pickCat: k, pickSub: (store.tags.cost(k)[0] || '') }); },
  pickSub(e) { this.setData({ pickSub: e.currentTarget.dataset.s }); },

  save() {
    const m = this.data.move;
    if (!m.name) return U.toast('先选或新增品名');
    if (m.itemOnly) {
      try {
        const result = store.executeBusiness('stock.item.create', { id: U.uid('stock'), name: m.name.trim(), baseUnit: m.unit });
        if (!result.ok) return U.toast('品项未保存，输入保留');
        this.closeSheet(); this.render(); U.toast('品项已保存，未改变实物数量');
      } catch (error) { U.toast('品项未保存，请核对重名和单位'); }
      return;
    }
    const qty = parseFloat(m.qty);
    if (!Number.isFinite(qty) || (m.initial ? qty < 0 : !(qty > 0))) return U.toast('填一下数量，起点可明确填0');
    if (!/^\d+(?:\.\d{1,6})?$/.test(String(m.qty))) return U.toast('数量最多六位小数');
    if (m.daySequence && (!Number.isInteger(Number(m.daySequence)) || Number(m.daySequence) <= 0)) return U.toast('同日顺序须为正整数');
    if (m.makeCost && !m.initial && !(Number(m.price) > 0)) return U.toast('选记采购费用时请核对单价，或先只记库存');
    const existing = store.stock.find(m.name);
    if (m.warnAt !== '' && (!Number.isFinite(Number(m.warnAt)) || Number(m.warnAt) < 0)) return U.toast('预警阈值必须是有效非负数');
    if (existing && existing.unit !== m.unit) return U.toast('同名库存单位不同，请核对原单位，不自动换算');
    if (m.price !== '' && (!Number.isFinite(Number(m.price)) || Number(m.price) < 0)) return U.toast('单价不能为负数或无效值');
    if (m.date > U.today()) return U.toast('库存日期不能晚于今天');
    if (store.executeBusiness) {
      try {
        const item = existing || { id: U.uid('stock'), name: m.name, unit: m.unit, warnAt: Number(m.warnAt) || 0 };
        const operations = [];
        if (!existing) operations.push({ commandType: 'stock.item.create', payload: { id: item.id, name: item.name, baseUnit: m.unit, warnAt: item.warnAt } });
        this._movementId = this._movementId || U.uid('movement');
        operations.push({ commandType: m.initial ? 'stock.initialize' : 'stock.move', payload: m.initial ? { itemId: item.id, name: item.name, baseUnit: m.unit, openingQtyDecimal: m.qty, openingOn: m.date, unitCostDecimal: m.price || null, quantityOnly: !m.price, openingBasis: 'currentCount', includedMovementIds: store.stock.movements(item.id).filter(movement => !movement.deletedAt).map(movement => movement.id) } : { id: this._movementId, itemId: item.id, direction: m.dir, quantityDecimal: m.qty, baseUnit: m.unit, occurredOn: m.date, timePrecision: 'date', ...(m.daySequence ? { daySequence: Number(m.daySequence) } : {}), unitCostDecimal: m.price || null, recordOnly: !!m.recordOnly } });
        if (m.warnAt !== '' && Number(m.warnAt) !== Number(item.warnAt || 0)) operations.push({ commandType: 'stock.item.update', payload: { itemId: item.id, patch: { warnAt: Number(m.warnAt) } } });
        const outcome = store.executeBusiness({ contractVersion: 2, commandId: this._movementId, commandType: operations[0].commandType, payload: operations[0].payload, operations });
        if (!outcome.ok) return U.toast('库存未保存，输入保留');
        this._movementId = null;
        if (m.makeCost && !m.initial && m.dir === 'in') {
          if (!store.seasons.all().length) U.toast('库存已存；需有种植季才能归属采购');
          else wx.navigateTo({ url: '/pages/cost-edit/cost-edit?chooseSeason=1&date=' + m.date + '&cat=' + this.data.pickCat + '&amount=' + U.money(Number(m.qty) * Number(m.price)).replace(/,/g, '') + '&note=' + encodeURIComponent(m.name + ' ' + m.qty + m.unit) });
        }
        this.setData({ sheet: '' }); this.render(); U.toast('库存已保存');
      } catch (error) { U.toast('库存未保存，请核对起点、单位或可用量'); }
      return;
    }
  },
  removeItem(e) {
    const session = auth.requireSession(), name = e.currentTarget.dataset.n;
    const item = store.stock.find(name);
    if (!item) return U.toast('品项已变化，请刷新核对');
    const command = { contractVersion: 2, commandId: U.uid('command'), commandType: 'stock.item.remove', payload: { itemId: item.id } };
    try { command.expectedVersions = require('../../../utils/business-domain.js').execute(store.db(), command, { today: U.today() }).requiredReferences; }
    catch (error) { return U.toast('品项已变化，请刷新核对'); }
    wx.showModal({
      title: '移出库存', content: '「' + name + '」的余量记录会删掉，已记的账和记事不动。',
      success: r => {
        if (!r.confirm) return;
        try { auth.check(session); store.executeBusiness(command); this.closeItem(); this.render(); }
        catch (error) { U.toast('未移出，原品项和流水保留'); }
      }
    });
  },
  editItem(e) {
    const name = e.currentTarget.dataset.n;
    const item = store.stock.find(name);
    if (!item) return;
    const quality = item.valuationQuality === 'complete' ? '成本与顺序已明确' : item.valuationQuality === 'partial' ? '成本或顺序待核对' : '历史余量参考';
    this.setData({ itemDetail: { id: item.id, name: item.name, unit: item.unit, onHand: String(item.onHand), warnAt: item.warnAt === undefined ? '' : String(item.warnAt), openingOn: item.openingOn || '', openingQtyDecimal: item.openingQtyDecimal, price: item.lastPrice, quality } });
  },
  closeItem() { this.setData({ itemDetail: null }); },
  onItemThreshold(e) { this.setData({ 'itemDetail.warnAt': e.detail.value }); },
  saveItemThreshold() {
    const item = this.data.itemDetail;
    if (!item || item.warnAt === '' || !Number.isFinite(Number(item.warnAt)) || Number(item.warnAt) < 0) return U.toast('请明确阈值，0表示不设');
    try { store.executeBusiness('stock.item.update', { itemId: item.id, patch: { warnAt: Number(item.warnAt) } }); this.closeItem(); this.render(); U.toast('阈值已保存'); }
    catch (error) { U.toast('阈值未保存，原值保留'); }
  },
  moveFromItem(e) { const name = this.data.itemDetail.name; this.closeItem(); this.startMove(e.currentTarget.dataset.dir, name); },
  goLedger() { wx.switchTab({ url: '/pages/ledger/ledger' }); }
});

const store = require('../../utils/store.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');
const weather = require('../../utils/weather.js');

function applyConfiguration(payload) {
  try {
    const result = store.executeBusiness('configuration.apply', payload);
    if (!result.ok) throw new Error('save_failed');
    return true;
  } catch (error) { U.toast('设置未保存，请核对后重试'); return false; }
}

Page({
  data: {
    plots: [], plotId: '', crops: C.CROPS, crop: 'wheat', variety: '', varUsed: [], varList: [],
    sowDate: '', today: '', seedRate: '', tillage: '',
    tillageList: [],
    busyPlots: {}, fromCreate: false, lockedPlot: null
  },

  onLoad(q) {
    q = U.recordQuery(q);
    const plots = store.plots.all();
    const busy = {};
    plots.forEach(p => { if (store.seasons.current(p.id)) busy[p.id] = true; });
    const free = plots.find(p => !busy[p.id]);
    const fromCreate = q.from === 'create';
    const target = fromCreate && q.plotId ? store.plots.get(q.plotId) : null;
    // 按月份猜作物：8-12 月默认小麦（秋播），5-7 月默认玉米（夏播）
    const m = new Date().getMonth() + 1;
    this.setData({
      plots, busyPlots: busy,
      plotId: q.plotId || (free ? free.id : (plots[0] ? plots[0].id : '')),
      crop: (m >= 5 && m <= 7) ? 'corn' : 'wheat',
      sowDate: U.today(), today: U.today(),
      fromCreate,
      lockedPlot: target ? { id: target.id, name: target.name, area: target.area } : null
    });
    if (fromCreate) wx.setNavigationBarTitle({ title: '开一季' });
    this.loadVarieties();
    this.loadTillage();
    if (fromCreate && !target) {
      wx.showModal({ title: '地块不可用', content: '这块地可能已被删除，请回到地块列表重新进入。', showCancel: false, success: () => wx.redirectTo({ url: '/pages/plots/plots' }) });
      return;
    }
    if (!plots.length) {
      wx.showModal({ title: '还没有地块', content: '先添加一块地再开季', showCancel: false, success: () => wx.redirectTo({ url: '/subpackages/plot/boundary' }) });
    }
  },

  pickPlot(e) { if (!this.data.fromCreate) this.setData({ plotId: e.currentTarget.dataset.id }); },
  pickCrop(e) {
    const c = C.cropOf(e.currentTarget.dataset.key);
    if (!c.enabled) return U.toast(c.name + '后续开放');
    if (c.key === this.data.crop) return;
    this.setData({ crop: c.key, variety: '' });
    this.loadVarieties();
  },
  // 品种（二级类目）：选填；快捷选项 = 自己用过的 + 常见品种
  loadVarieties() {
    const v = store.seasons.varieties(this.data.crop);
    this.setData({ varUsed: v.used.slice(0, 4), varList: v.list });
  },
  onVariety(e) { this.setData({ variety: e.detail.value }); },
  pickVariety(e) {
    const v = e.currentTarget.dataset.v;
    this.setData({ variety: this.data.variety === v ? '' : v });
  },
  // 自己加一个品种：加进清单并直接选中（下次开季就能一键点）
  addVariety() {
    const crop = this.data.crop;
    wx.showModal({
      title: C.cropOf(crop).name + '品种', editable: true,
      placeholderText: crop === 'corn' ? '如：登海605、先玉335' : '如：济麦22、烟农1212',
      success: r => {
        if (!r.confirm) return;
        const name = (r.content || '').trim();
        if (!name) return U.toast('填个品种名');
        if (!applyConfiguration({ kind: 'variety', operation: 'create', values: { crop, name } })) return;
        this.setData({ variety: name.slice(0, 20) });
        this.loadVarieties();
      }
    });
  },
  delVariety(e) {
    const v = e.currentTarget.dataset.v;
    wx.showModal({
      title: '从清单里去掉', content: '「' + v + '」不再出现在品种快捷项里，已经开过的季不受影响。',
      success: r => { if (r.confirm && applyConfiguration({ kind: 'variety', operation: 'remove', targetId: v, values: { crop: this.data.crop } })) this.loadVarieties(); }
    });
  },
  onDate(e) { this.setData({ sowDate: e.detail.value }); },
  onSeed(e) { this.setData({ seedRate: e.detail.value }); },
  onTill(e) { this.setData({ tillage: e.detail.value }); },
  // 整地情况：快捷项也是用户自己的清单（可加可删）
  loadTillage() { this.setData({ tillageList: store.tillage.list() }); },
  appendTill(w) {
    const t = this.data.tillage;
    this.setData({ tillage: t ? (t.indexOf(w) >= 0 ? t : t + '、' + w) : w });
  },
  addTill(e) { this.appendTill(e.currentTarget.dataset.w); },
  addTillNew() {
    wx.showModal({
      title: '加一种整地方式', editable: true, placeholderText: '如：耙地、开沟、起垄',
      success: r => {
        if (!r.confirm) return;
        const name = (r.content || '').trim();
        if (!name) return U.toast('填个名称');
        if (!applyConfiguration({ kind: 'tillage', operation: 'create', values: { name } })) return;
        this.loadTillage();
        this.appendTill(name.slice(0, 12));
      }
    });
  },
  delTill(e) {
    const w = e.currentTarget.dataset.w;
    wx.showModal({
      title: '去掉这一项', content: '「' + w + '」不再出现在快捷项里。',
      success: r => { if (r.confirm && applyConfiguration({ kind: 'tillage', operation: 'remove', targetId: w })) this.loadTillage(); }
    });
  },

  save() {
    const d = this.data;
    if (!d.plotId) return U.toast('请选择地块');
    if (!store.plots.get(d.plotId)) return U.toast('原地块不存在，请重新选择');
    if (!d.sowDate || d.sowDate > U.today()) return U.toast('播种日期不能晚于今天');
    if (d.seedRate && (!Number.isFinite(+d.seedRate) || +d.seedRate <= 0)) return U.toast('播种量须为正数');
    if (store.seasons.current(d.plotId)) {
      return wx.showModal({ title: '这块地还有一季没收', content: '请先在那一季里登记收获，再开新一季。', showCancel: false });
    }
    let s;
    try {
      if (store.executeBusiness) {
        const id = U.uid('season');
        const outcome = store.executeBusiness('season.start', { id, plotId: d.plotId, crop: d.crop, variety: d.variety.trim(), sowDate: d.sowDate, ...(d.seedRate ? { seedRateDecimal: d.seedRate } : {}), tillage: d.tillage.trim() });
        if (!outcome.ok) return U.toast('开季未完成，输入保留');
        s = store.seasons.get(id);
      }
    } catch (error) { return U.toast('开季未完成，请核对同地在种季'); }
    weather.fillSeason(s).catch(() => null);
    U.toast('开季成功', 'success');
    const target = this.data.fromCreate
      ? '/pages/plot-detail/plot-detail?plotId=' + encodeURIComponent(this.data.plotId)
      : '/pages/season/season?id=' + s.id;
    setTimeout(() => wx.redirectTo({ url: target }), 500);
  },

  skipSeason() {
    if (!this.data.fromCreate || !this.data.plotId) return;
    wx.redirectTo({ url: '/pages/plot-detail/plot-detail?plotId=' + encodeURIComponent(this.data.plotId) });
  }
});

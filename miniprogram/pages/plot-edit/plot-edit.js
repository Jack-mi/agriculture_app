const store = require('../../utils/store.js');
const U = require('../../utils/util.js');
const domain = require('../../utils/business-domain.js');
const auth = require('../../utils/auth.js');

function selectionGuard(page) {
  const session = auth.requireSession(), id = page.data.id, version = page._plotVersion;
  const generation = page._locationGeneration = (page._locationGeneration || 0) + 1;
  return () => {
    try { auth.check(session); return page.data.id === id && page._locationGeneration === generation && domain.version(store.plots.get(id)) === version; }
    catch (error) { return false; }
  };
}

Page({
  data: { id: '', name: '', area: '', lat: '', lng: '', address: '', isEdit: false, startSeason: false, reviewChanges: [] },

  onLoad(q) {
    this._plotSession = auth.requireSession();
    q = U.recordQuery(q);
    this._reviewToken = q.reviewToken || '';
    if (this._reviewToken) { try { this.setData({ reviewChanges: require('../../utils/advisor-entry.js').reviewRows(this._reviewToken, 'plot.remove') }); } catch (error) { U.toast('核对凭证已变化，请返回原草稿'); } }
    if (q.id) {
      const p = store.plots.get(q.id);
      if (p) {
        this.setData({ id: p.id, name: p.name, area: String(p.area || ''), lat: p.lat, lng: p.lng, address: p.address || '', isEdit: true });
        wx.setNavigationBarTitle({ title: '编辑地块' });
      }
    }
    this._plotId = this.data.id;
    this._plotVersion = domain.version(store.plots.get(this._plotId));
  },

  onName(e) { this.setData({ name: e.detail.value }); },
  onArea(e) { this.setData({ area: e.detail.value }); },
  toggleStartSeason() { this.setData({ startSeason: !this.data.startSeason }); },

  // 地图选点（需真机/开发者工具授权位置）
  pickLoc() {
    const current = selectionGuard(this);
    const opts = {
      success: r => { if (!current()) return; this._selectionReceiptId = U.uid('selection'); this.setData({ lat: r.latitude, lng: r.longitude, address: r.name || r.address || '已定位' }); },
      fail: () => { if (current()) U.toast('未选定位置，可重选地图或主动使用当前位置'); }
    };
    if (this.data.lat !== '' && this.data.lat !== undefined) { opts.latitude = this.data.lat; opts.longitude = this.data.lng; }
    wx.chooseLocation(opts);
  },

  // 站在地头，只使用精确位置；失败时引导用户授权或改在地图选点。
  useCurrent() {
    const current = selectionGuard(this);
    const done = r => { if (!current()) return; this._selectionReceiptId = U.uid('selection'); this.setData({ lat: r.latitude, lng: r.longitude, address: '当前位置' }); };
    if (!wx.getLocation) return U.toast('当前微信版本不支持定位，请在地图上选位置');
    wx.getLocation({ type: 'gcj02', success: done, fail: () => { if (current()) U.toast('没拿到精确位置，请在设置里允许定位'); } });
  },

  save() {
    const d = this.data;
    if (!d.name.trim()) return U.toast('请填写地块名称');
    const area = Number(d.area);
    if (!Number.isFinite(area) || !(area > 0)) return U.toast('请填写有效亩数');
    let id = d.id || U.uid('plot');
    try {
      auth.check(this._plotSession);
      if (d.id !== this._plotId || domain.version(store.plots.get(this._plotId)) !== this._plotVersion) return U.toast('地块已变化，请返回重新核对');
      if (store.executeBusiness) {
        const values = { name: d.name.trim(), areaDecimal: String(d.area), address: d.address };
        const result = store.executeBusiness(d.isEdit ? 'plot.update' : 'plot.create', d.isEdit ? { id, patch: values } : Object.assign({ id }, values));
        if (!result.ok) return U.toast('地块未保存，输入保留');
        this._plotId = id;
        this._plotVersion = domain.version(store.plots.get(id));
        this.setData({ id, isEdit: true });
        if (this._selectionReceiptId) {
          auth.check(this._plotSession);
          if (this.data.id !== id || domain.version(store.plots.get(id)) !== this._plotVersion) return U.toast('地块已变化，位置未保存');
          const located = store.executeBusiness('plot.locate', { plotId: id, selectedPosition: { lat: d.lat, lng: d.lng, address: d.address }, selectionReceiptId: this._selectionReceiptId });
          if (!located.ok) return U.toast('地块已存，位置未保存，可重选');
          this._plotVersion = domain.version(store.plots.get(id));
          this._selectionReceiptId = '';
        }
      }
    } catch (error) { return U.toast('保存未完成，输入保留，请核对地块'); }
    U.toast('已保存', 'success');
    setTimeout(() => d.startSeason ? wx.redirectTo({ url: '/pages/season-new/season-new?plotId=' + encodeURIComponent(id) }) : wx.navigateBack(), 500);
  },

  del() {
    let impact, command;
    try {
      impact = domain.plotRemovalImpact(store.db(), this.data.id);
      command = { contractVersion: 2, commandId: U.uid('command'), commandType: 'plot.remove', expectedVersions: impact.references, payload: { plotId: this.data.id, impactReceiptId: U.uid('impact'), affectedRecordIds: impact.affectedRecordIds } };
      if (this._reviewToken) {
        command = require('../../utils/advisor-entry.js').readReview(this._reviewToken, 'plot.remove').command;
        if (command.payload.plotId !== this.data.id) throw new Error('target_mismatch');
      }
    } catch (error) { return U.toast('地块已变化，请返回核对'); }
    U.confirmIrreversible({
      title: '删除地块', content: '永久删除「' + this.data.name + '」及 ' + impact.counts.seasons + ' 个种植季、' + impact.counts.logs + ' 条农事、' + impact.counts.tasks + ' 条任务、' + impact.counts.weather + ' 天天气，不能恢复。' + impact.counts.costs + ' 笔真实交易保留，原地块份额转为未归属，其他地块不受影响。请先在账本核对。',
      confirmText: '删除', confirmColor: '#B3372B',
      success: async r => {
        if (!r.confirm) return;
        try { const result = this._reviewToken ? await require('../../utils/advisor-entry.js').executeReview(this._reviewToken, 'plot.remove') : store.executeBusiness(command); if (result.ok) { wx.navigateBack(); } else U.toast('未删除，原地块和记录保留'); }
        catch (error) { U.toast(['IMPACT_CHANGED', 'VERSION_CONFLICT'].includes(error.code) ? '影响记录已变化，请重新核对后删除' : '未删除，原地块和记录保留'); }
      }
    }, () => { domain.execute(store.db(), command, { today: U.today() }); });
  }
});

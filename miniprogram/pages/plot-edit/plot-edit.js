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

function estimateLabel(source) {
  if (source === 'phone_walk') return '手机绕地估算';
  return source === 'geojson_import' ? '导入边界估算' : '地图手绘估算';
}

Page({
  data: { id: '', name: '', area: '', lat: '', lng: '', address: '', isEdit: false, startSeason: false, reviewChanges: [], estimatedMu: '', estimateLabel: '', boundaryPending: false },

  onLoad(q) {
    this._plotSession = auth.requireSession();
    q = U.recordQuery(q);
    if (!q.reviewToken) {
      try {
        const boundaries = require('../../utils/plot-boundary.js');
        const pending = boundaries.draft(this._plotSession, boundaries.NEW);
        if (pending && pending.plotId && (!q.id || q.id === pending.plotId) && store.plots.get(pending.plotId)) {
          q.id = pending.plotId;
          this._newPlotId = pending.plotId;
        } else if (q.id) {
          const staged = boundaries.draft(this._plotSession, q.id);
          if (staged && staged.basePlotPending && staged.command && store.plots.get(q.id)) this._newPlotId = q.id;
        }
      } catch (ignored) {}
    }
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

  onShow() {
    if (this._reviewToken || !this._plotSession) return;
    const boundaries = require('../../utils/plot-boundary.js');
    try {
      const local = boundaries.draft(this._plotSession, this.data.id || boundaries.NEW);
      const metrics = local && require('../../utils/plot-geometry.js').measure(local.vertices);
      this.setData({
        estimatedMu: metrics && !metrics.error && (this.data.id || local.confirmed) ? (metrics.areaM2 * 0.0015).toFixed(2) : '',
        estimateLabel: estimateLabel(local && local.source),
        boundaryPending: !!(local && (local.command || !this.data.id && local.vertices && local.vertices.length))
      });
      if (!local && this.data.id) {
        const session = this._plotSession, plotId = this.data.id;
        boundaries.read(session, plotId).then(result => {
          auth.check(session);
          if (this.data.id === plotId && !boundaries.draft(session, plotId)) this.setData({
            estimatedMu: result.boundary ? (result.boundary.areaM2 * 0.0015).toFixed(2) : '',
            estimateLabel: estimateLabel(result.boundary && result.boundary.source)
          });
        }).catch(() => null);
      }
    } catch (error) { U.toast('暂时无法读取边界草稿'); }
  },

  openBoundary() {
    if (this._boundarySaving) return;
    const { id, lat, lng } = this.data;
    if (id && this._newPlotId === id) {
      try {
        const boundaries = require('../../utils/plot-boundary.js');
        const pending = boundaries.draft(this._plotSession, boundaries.NEW);
        if (pending && pending.plotId === id && pending.confirmed) this.stageNewBoundary(id, pending);
      } catch (error) { return U.toast('边界草稿还未关联，请重试'); }
    }
    const query = id ? 'id=' + encodeURIComponent(id) :
      Number.isFinite(lat) && Number.isFinite(lng) ? 'lat=' + lat + '&lng=' + lng : '';
    wx.navigateTo({ url: '/pages/plot-boundary/plot-boundary' + (query ? '?' + query : '') });
  },

  useEstimatedArea() {
    if (!this.data.isEdit && Number(this.data.estimatedMu) > 0) this.setData({ area: this.data.estimatedMu });
  },

  discardNewBoundary() {
    if (this.data.id || this._boundarySaving) return;
    wx.showModal({ title: '放弃新地块的边界草稿？', content: '填报亩数不受影响。', confirmText: '放弃',
      success: result => {
        if (!result.confirm || this.data.id || this._boundarySaving) return;
        try {
          const boundaries = require('../../utils/plot-boundary.js');
          boundaries.write(this._plotSession, boundaries.NEW, null);
          this.onShow();
        } catch (error) { U.toast('未能清除草稿'); }
      } });
  },

  onName(e) { this.setData({ name: e.detail.value }); },
  onArea(e) { this.setData({ area: e.detail.value }); },
  toggleStartSeason() { this.setData({ startSeason: !this.data.startSeason }); },

  // 地图选点（需真机/开发者工具授权位置）
  pickLoc() {
    const current = selectionGuard(this);
    const opts = {
      success: r => {
        if (!current()) return;
        this._selectionReceiptId = U.uid('selection');
        this._selectedPosition = { lat: r.latitude, lng: r.longitude, address: r.name || r.address || '已定位', source: 'user_selected', capturedAt: Date.now() };
        this.setData({ lat: r.latitude, lng: r.longitude, address: r.name || r.address || '已定位' });
      },
      fail: () => { if (current()) U.toast('未选定位置，可重选地图或主动使用当前位置'); }
    };
    if (this.data.lat !== '' && this.data.lat !== undefined) { opts.latitude = this.data.lat; opts.longitude = this.data.lng; }
    wx.chooseLocation(opts);
  },

  // 站在地头，只使用精确位置；失败时引导用户授权或改在地图选点。
  useCurrent() {
    const current = selectionGuard(this);
    const done = r => {
      if (!current()) return;
      const accuracy = Number.isFinite(Number(r.accuracy)) && Number(r.accuracy) >= 0 ? Number(r.accuracy) : null;
      const address = '手机定位，需校正' + (accuracy === null ? '' : '（约±' + accuracy + '米）');
      this._selectionReceiptId = U.uid('selection');
      this._selectedPosition = { lat: r.latitude, lng: r.longitude, address, source: 'device_location', accuracy, capturedAt: Date.now() };
      this.setData({ lat: r.latitude, lng: r.longitude, address });
    };
    if (!wx.getLocation) return U.toast('当前微信版本不支持定位，请在地图上选位置');
    wx.getLocation({ type: 'gcj02', success: done, fail: () => { if (current()) U.toast('没拿到精确位置，请在设置里允许定位'); } });
  },

  save() {
    const d = this.data;
    if (this._boundarySaving) return;
    if (!d.name.trim()) return U.toast('请填写地块名称');
    const area = Number(d.area);
    if (!Number.isFinite(area) || !(area > 0)) return U.toast('请填写有效亩数');
    let id = this._newPlotId || d.id || U.uid('plot');
    let newBoundary;
    try {
      auth.check(this._plotSession);
      if (d.id !== this._plotId || domain.version(store.plots.get(this._plotId)) !== this._plotVersion) return U.toast('地块已变化，请返回重新核对');
      if (!d.isEdit || this._newPlotId) {
        const boundaries = require('../../utils/plot-boundary.js');
        newBoundary = boundaries.draft(this._plotSession, boundaries.NEW);
        if (newBoundary && (newBoundary.confirmed !== true || d.isEdit && newBoundary.plotId !== d.id ||
          require('../../utils/plot-geometry.js').measure(newBoundary.vertices).error)) {
          newBoundary = null;
        }
        if (newBoundary) {
          id = newBoundary.plotId || id;
          boundaries.write(this._plotSession, boundaries.NEW, { ...newBoundary, plotId: id });
        }
      }
      if (store.executeBusiness) {
        const values = { name: d.name.trim(), areaDecimal: String(d.area), address: d.address };
        const result = store.executeBusiness(d.isEdit ? 'plot.update' : 'plot.create', d.isEdit ? { id, patch: values } : Object.assign({ id }, values));
        if (!result.ok) return U.toast('地块未保存，输入保留');
        if (!d.isEdit && newBoundary) this._newPlotId = id;
        this._plotId = id;
        this._plotVersion = domain.version(store.plots.get(id));
        this.setData({ id, isEdit: true });
        if (this._newPlotId && newBoundary) this.stageNewBoundary(id, newBoundary);
        if (this._selectionReceiptId) {
          auth.check(this._plotSession);
          if (this.data.id !== id || domain.version(store.plots.get(id)) !== this._plotVersion) return U.toast('地块已变化，位置未保存');
          const selectedPosition = this._selectedPosition || { lat: d.lat, lng: d.lng, address: d.address, source: 'user_selected' };
          const located = store.executeBusiness('plot.locate', { plotId: id, selectedPosition, selectionReceiptId: this._selectionReceiptId });
          if (!located.ok) return U.toast('地块已存，位置未保存，可重选');
          this._plotVersion = domain.version(store.plots.get(id));
          this._selectionReceiptId = '';
          this._selectedPosition = null;
        }
      }
    } catch (error) {
      if (this._newPlotId && this.data.id === this._newPlotId) {
        this.setData({ boundaryPending: true });
        return U.toast('地块已保存在本机，边界待关联或同步');
      }
      return U.toast('保存未完成，输入保留，请核对地块');
    }
    if (this._newPlotId) return this.linkNewBoundary(id);
    return this.finishSave();
  },

  stageNewBoundary(id, draft) {
    const boundaries = require('../../utils/plot-boundary.js');
    const session = this._plotSession;
    if (!boundaries.draft(session, id)) {
      boundaries.write(session, id, { ...draft, basePlotPending: true,
        command: boundaries.prepare(id, 0, draft.vertices, false, draft.source || 'manual') });
    }
    boundaries.write(session, boundaries.NEW, null);
  },

  async linkNewBoundary(id) {
    const boundaries = require('../../utils/plot-boundary.js');
    const session = this._plotSession;
    this._boundarySaving = true;
    try {
      await require('../../utils/sync.js').flush();
      const result = await boundaries.submit(session, id);
      const unstaged = !result && boundaries.draft(session, boundaries.NEW);
      if (unstaged && unstaged.plotId === id) throw auth.error('RESULT_UNKNOWN');
      auth.check(session);
      this._newPlotId = null;
      this.finishSave();
    } catch (error) {
      try {
        auth.check(session);
        this.onShow();
        U.toast('地块已在本机保存，边界待同步。可打开边界重试。');
      } catch (ignored) {}
    } finally { this._boundarySaving = false; }
  },

  finishSave() {
    U.toast('已保存', 'success');
    const { id, startSeason } = this.data;
    const session = this._plotSession;
    setTimeout(() => {
      try { auth.check(session); } catch (ignored) { return; }
      if (startSeason) wx.redirectTo({ url: '/pages/season-new/season-new?plotId=' + encodeURIComponent(id) });
      else wx.navigateBack();
    }, 500);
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
      title: '删除地块', content: '永久删除「' + this.data.name + '」、地块边界及 ' + impact.counts.seasons + ' 个种植季、' + impact.counts.logs + ' 条农事、' + impact.counts.tasks + ' 条任务、' + impact.counts.weather + ' 天天气，不能恢复。' + impact.counts.costs + ' 笔真实交易保留，原地块份额转为未归属，其他地块不受影响。请先在账本核对。',
      confirmText: '删除', confirmColor: '#B3372B',
      success: async r => {
        if (!r.confirm) return;
        try {
          const result = this._reviewToken ? await require('../../utils/advisor-entry.js').executeReview(this._reviewToken, 'plot.remove') : store.executeBusiness(command);
          if (!result.ok) return U.toast('未删除，原地块和记录保留');
          try {
            const boundaries = require('../../utils/plot-boundary.js');
            boundaries.write(this._plotSession, this.data.id, null);
            const pending = boundaries.draft(this._plotSession, boundaries.NEW);
            if (pending && pending.plotId === this.data.id) boundaries.write(this._plotSession, boundaries.NEW, null);
          } catch (ignored) {}
          wx.navigateBack();
        }
        catch (error) { U.toast(['IMPACT_CHANGED', 'VERSION_CONFLICT'].includes(error.code) ? '影响记录已变化，请重新核对后删除' : '未删除，原地块和记录保留'); }
      }
    }, () => { domain.execute(store.db(), command, { today: U.today() }); });
  }
});

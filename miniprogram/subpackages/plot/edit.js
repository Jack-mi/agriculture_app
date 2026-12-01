const store = require('../../utils/store.js');
const U = require('../../utils/util.js');
const domain = require('../../utils/business-domain.js');
const auth = require('../../utils/auth.js');
const boundaries = require('../../utils/plot-boundary.js');
const editor = require('../../utils/plot-boundary-editor.js');
const { mapPositionForPlot } = require('../../utils/map-position.js');

function selectionGuard(page) {
  const session = auth.requireSession(), id = page.data.id, version = page._plotVersion;
  const generation = page._locationGeneration = (page._locationGeneration || 0) + 1;
  return () => {
    try { auth.check(session); return !page._disposed && page.data.id === id && page._locationGeneration === generation && domain.version(store.plots.get(id)) === version; }
    catch (error) { return false; }
  };
}

Page({
  ...editor,
  data: { ...editor.data, id: '', name: '', area: '', lat: '', lng: '', address: '', isEdit: false, reviewChanges: [], reviewOnly: false, boundaryOpen: false, boundarySaving: false },

  onLoad(q) {
    this._plotSession = auth.requireSession();
    q = U.recordQuery(q);
    q.id = q.id || q.plotId || '';
    this._creating = !q.id && !q.reviewToken;
    if (!q.reviewToken) {
      try {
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
    this.setData({ reviewOnly: !!this._reviewToken });
    if (this._reviewToken) { try { this.setData({ reviewChanges: require('../../utils/advisor-entry.js').reviewRows(this._reviewToken, 'plot.remove') }); } catch (error) { U.toast('核对凭证已变化，请返回原草稿'); } }
    if (q.id) {
      const p = store.plots.get(q.id);
      if (p) {
        this.setData({ id: p.id, name: p.name, area: String(p.area || ''), lat: p.lat, lng: p.lng, address: p.address || '', isEdit: true });
        wx.setNavigationBarTitle({ title: '编辑地块' });
      } else {
        this.setData({ missingPlot: true });
        return;
      }
    } else {
      wx.setNavigationBarTitle({ title: '新建地块' });
    }
    this.setData({ boundaryOpen: !!q.id });
    this._plotId = this.data.id;
    this._plotVersion = domain.version(store.plots.get(this._plotId));
    if (!this._reviewToken) {
      if (this._newPlotId) {
        try {
          const pending = boundaries.draft(this._plotSession, boundaries.NEW);
          if (pending && pending.plotId === this._newPlotId && pending.confirmed) this.stageNewBoundary(this._newPlotId, pending);
        } catch (error) { U.toast('边界草稿仍保留，请重试保存'); }
      }
      return editor.onLoad.call(this, q);
    }
  },

  onReady() { if (!this._reviewToken && !this.data.missingPlot) editor.onReady.call(this); },
  toggleBoundary() {
    if (this.data.boundaryOpen) {
      if (this.data.walking || this.data.samples) return U.toast('请先生成边界或放弃采点');
      this.setData({ boundaryOpen: false });
      return;
    }
    this.setData({ boundaryOpen: true }, () => this.mountMap());
  },

  useEstimatedArea() {
    if (Number(this.data.boundaryArea) > 0) this.setData({ area: this.data.boundaryArea });
  },

  onName(e) { this.setData({ name: e.detail.value }); },
  onArea(e) { this.setData({ area: e.detail.value }); },
  // 自带地图选点页有明确的「定位」按钮，原生 chooseLocation 的小图标容易找不到。
  pickLoc() {
    if (this._boundarySaving || this.data.busy || this.data.walking || this.data.importing || this._finished) return;
    const current = selectionGuard(this);
    const initial = this._selectedPosition ? { latitude: this._selectedPosition.lat, longitude: this._selectedPosition.lng } : mapPositionForPlot(store.plots.get(this.data.id));
    wx.navigateTo({
      url: '/subpackages/plot/locate' + (initial ? '?lat=' + initial.latitude + '&lng=' + initial.longitude : ''),
      events: {
        picked: pos => {
          if (!current()) return;
          this._selectionReceiptId = U.uid('selection');
          this._selectedPosition = { lat: pos.lat, lng: pos.lng, address: pos.address, source: 'user_selected', capturedAt: Date.now() };
          this.setData({ lat: pos.lat, lng: pos.lng, latitude: pos.lat, longitude: pos.lng, scale: 18, address: pos.address });
        }
      }
    });
  },

  // 站在地头，只使用精确位置；失败时引导用户授权或改在地图选点。
  useCurrent() {
    if (this._boundarySaving || this.data.busy || this.data.walking || this.data.importing || this._finished) return;
    const current = selectionGuard(this);
    const done = r => {
      if (!current()) return;
      const accuracy = typeof r.accuracy === 'number' && Number.isFinite(r.accuracy) && r.accuracy >= 0 ? r.accuracy : null;
      const receipt = this._selectionReceiptId = U.uid('selection');
      const address = '已定位' + (accuracy === null ? '' : ' · ±' + accuracy + '米');
      this._selectedPosition = { lat: r.latitude, lng: r.longitude, address, source: 'device_location', accuracy, capturedAt: Date.now() };
      this.setData({ lat: r.latitude, lng: r.longitude, latitude: r.latitude, longitude: r.longitude, scale: 18, address });
      // getLocation 只有坐标；借用天气云函数的区县解析补一个看得懂的位置名，失败就保留“已定位”。
      if (typeof auth.publicPlace !== 'function') return;
      auth.publicPlace({ lat: r.latitude, lng: r.longitude, coordinateSystem: 'gcj02' }).then(res => {
        if (!current() || this._selectionReceiptId !== receipt) return;
        const place = res && res.result && res.result.place;
        const label = place && typeof place.label === 'string' ? place.label.trim() : '';
        if (!label) return;
        this._selectedPosition.address = label;
        this.setData({ address: label });
      }).catch(() => {});
    };
    if (!wx.getLocation) return U.toast('当前微信版本不支持定位，请在地图上选位置');
    wx.getLocation({ type: 'gcj02', success: done, fail: () => { if (current()) U.toast('没拿到精确位置，请在设置里允许定位'); } });
  },

  locateMap() { this.pickLoc(); },

  save() {
    const d = this.data;
    if (this._boundarySaving || this._finished || d.busy || d.reviewOnly || d.missingPlot || d.loading || d.importing || d.walking) return;
    if (!d.name.trim()) { if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 200 }); return U.toast('请填写地块名称'); }
    const area = Number(d.area);
    if (!Number.isFinite(area) || !(area > 0)) { if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 200 }); return U.toast('请填写有效亩数'); }
    if (d.samples) return U.toast('请先生成边界或放弃采点');
    if (d.dirty && !d.pending && !this._newPlotId) {
      if (this._conflict || !d.canEdit) return U.toast('请先处理边界草稿');
      if ((d.count || d.hasBoundary) && !d.boundaryArea) return U.toast('请补齐边界，或放弃边界草稿后保存');
    }
    let id = this._newPlotId || d.id || U.uid('plot');
    let newBoundary;
    try {
      auth.check(this._plotSession);
      if (d.id !== this._plotId || domain.version(store.plots.get(this._plotId)) !== this._plotVersion) return U.toast('地块已变化，请返回重新核对');
      if (!d.isEdit || this._newPlotId) {
        newBoundary = boundaries.draft(this._plotSession, boundaries.NEW);
        if (newBoundary && (d.isEdit && newBoundary.plotId !== d.id ||
          require('../../utils/plot-geometry.js').measure(newBoundary.vertices).error)) {
          newBoundary = null;
        }
        if (newBoundary) {
          id = newBoundary.plotId || id;
          boundaries.write(this._plotSession, boundaries.NEW, { ...newBoundary, confirmed: true, plotId: id });
        }
      }
      if (store.executeBusiness) {
        const values = { name: d.name.trim(), areaDecimal: String(d.area), address: d.address };
        const previous = store.plots.get(id);
        if (!d.isEdit || previous.name !== values.name || Number(previous.area) !== area || ((previous.address || '') !== values.address && !this._selectionReceiptId)) {
          const result = store.executeBusiness(d.isEdit ? 'plot.update' : 'plot.create', d.isEdit ? { id, patch: values } : Object.assign({ id }, values));
          if (!result.ok) return U.toast('地块未保存，输入保留');
        }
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
        this.setData({ pending: true, canEdit: false, notice: '地块已保存，边界草稿已保留，可重试' });
        return U.toast('边界草稿已保留');
      }
      return U.toast('保存未完成，输入保留，请核对地块');
    }
    if (this._newPlotId) return this.linkNewBoundary(id);
    if (d.pending || d.dirty && d.boundaryArea) return this.linkEditedBoundary(id);
    if (d.dirty && !d.count) {
      try { boundaries.write(this._plotSession, this._id, null); }
      catch (error) { return U.toast('草稿未清理，请重试保存'); }
    }
    return this.finishSave();
  },

  stageNewBoundary(id, draft) {
    const session = this._plotSession;
    if (!boundaries.draft(session, id)) {
      boundaries.write(session, id, { ...draft, basePlotPending: true,
        command: boundaries.prepare(id, 0, draft.vertices, false, draft.source || 'manual',
          { recognition: draft.recognition, quality: draft.quality }) });
    }
    boundaries.write(session, boundaries.NEW, null);
  },

  async linkNewBoundary(id) {
    const session = this._plotSession;
    this._boundarySaving = true;
    this.setData({ boundarySaving: true, pending: true, canEdit: false });
    try {
      await require('../../utils/sync.js').flush({ plotId: id });
      const result = await boundaries.submit(session, id);
      const unstaged = !result && boundaries.draft(session, boundaries.NEW);
      if (unstaged && unstaged.plotId === id) throw auth.error('RESULT_UNKNOWN');
      auth.check(session);
      if (this._disposed) return;
      this._newPlotId = null;
      this.setData({ pending: false });
      this.finishSave();
    } catch (error) {
      try {
        auth.check(session);
        this.setData({ notice: '地块已保存，边界草稿已保留，可重试' });
        U.toast('地块已保存，边界可重试');
      } catch (ignored) {}
    } finally {
      this._boundarySaving = false;
      if (this.active()) this.setData({ boundarySaving: false });
    }
  },

  async linkEditedBoundary(id) {
    this._boundarySaving = true;
    this.setData({ boundarySaving: true });
    try {
      if (store.business && store.business.pending().some(entry => entry.command.commandType === 'plot.create' && entry.command.payload.id === id)) {
        await require('../../utils/sync.js').flush({ plotId: id });
      }
      if (!this.active() || this.data.id !== id) return;
      if (await this.saveBoundary()) this.finishSave();
    } catch (error) {
      if (this.active()) this.setData({ notice: '资料已保存，边界草稿已保留，可重试' });
    } finally {
      this._boundarySaving = false;
      if (this.active()) this.setData({ boundarySaving: false });
    }
  },

  finishSave() {
    this._finished = true;
    U.toast('已保存', 'success');
    const { id } = this.data;
    const session = this._plotSession;
    setTimeout(() => {
      try { auth.check(session); if (this._disposed) return; } catch (ignored) { return; }
      if (!this._creating) return wx.navigateBack();
      const url = store.seasons.current(id)
        ? '/pages/plot-detail/plot-detail?plotId=' + encodeURIComponent(id)
        : '/pages/season-new/season-new?plotId=' + encodeURIComponent(id) + '&from=create';
      wx.redirectTo({ url });
    }, 500);
  },

  del() {
    if (this._boundarySaving || this.data.busy || this.data.walking || this.data.importing || this._finished) return;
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

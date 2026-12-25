const auth = require('../../../utils/auth.js');
const store = require('../../../utils/store.js');
const U = require('../../../utils/util.js');
const boundary = require('../../../utils/plot-boundary.js');
const geometry = require('./plot-geometry.js');
const geodesic = require('./plot-geodesic.js');
const walk = require('./plot-walk.js');
const track = require('./plot-track.js');
const imported = require('./plot-import.js');
const rtkFile = require('./plot-rtk-file.js');
const { DEFAULT_VIEWPORT, mapPosition, mapPositionForPlot, positionNeedsVerification } = require('../../../utils/map-position.js');

function point(latitude, longitude) {
  const value = [longitude, latitude];
  return geometry.validPoint(value) ? value : null;
}

const MIDPOINT_ID_BASE = 10000;

function markers(points, selected) {
  const list = points.map(({ longitude, latitude }, index) => ({
    id: index + 1, kind: 'vertex', latitude, longitude, iconPath: '/assets/icons/plot-vertex.png',
    width: selected === index ? 26 : 20, height: selected === index ? 26 : 20,
    anchor: { x: 0.5, y: 0.5 }, draggable: true, zIndex: 2
  }));
  const edges = points.length === 2 ? 1 : points.length >= 3 ? points.length : 0;
  for (let edge = 0; edge < edges; edge++) {
    const a = points[edge], b = points[(edge + 1) % points.length];
    list.push({
      id: MIDPOINT_ID_BASE + edge + 1, kind: 'midpoint', edgeIndex: edge,
      latitude: (a.latitude + b.latitude) / 2, longitude: (a.longitude + b.longitude) / 2,
      iconPath: '/assets/icons/plot-vertex.png', width: 14, height: 14, alpha: 0.7,
      anchor: { x: 0.5, y: 0.5 }, draggable: true, zIndex: 1
    });
  }
  return list;
}

const geometryErrors = {
  point_count_or_coordinate: '至少标出 3 个不同的角点',
  invalid_edge: '有重复、折返或相距过远的边界，请修点',
  self_intersection: '边界相交了，请调整角点',
  area_too_small: '围出的面积太小，请调整角点'
};

function modeForSource(source) {
  return ['geojson_import', 'rtk_file'].includes(source) ? 'import' : source === 'phone_walk' ? 'walk' : 'draw';
}

function measureSource(vertices, source) {
  return geodesic.measure(vertices, ['geojson_import', 'rtk_file', 'rtk_ble'].includes(source) ? 'wgs84' : 'gcj02');
}

module.exports = {
  data: {
    loading: true, busy: false, available: true, notice: '', canReload: false, canEdit: false, hasBoundary: false,
    pending: false, dirty: false, markers: [], polygons: [], polyline: [], count: 0, selected: -1, boundaryArea: '', perimeter: '', pathDistance: 0,
    problem: '', estimateLabel: '地图估算', sourceKey: 'manual', sourceLabel: '地图手绘', ...DEFAULT_VIEWPORT, satellite: true,
    walkAvailable: false, walking: false, samples: 0, trackLine: [], walkNotice: '',
    canImportFile: false, importing: false, filePreview: false, outline: [], importName: '', importError: '',
    mode: 'draw', walkAccuracy: '', walked: 0,
    confirmSheet: false, discardSheet: false
  },

  onLoad(options) {
    this._session = auth.requireSession();
    options = U.recordQuery(options);
    this._id = options.id || boundary.NEW;
    this._vertices = [];
    this._history = [];
    this._version = 0;
    this._source = 'manual';
    this._samples = [];
    if (this._freshBoundary && this._id === boundary.NEW) {
      try { boundary.write(this._session, boundary.NEW, null); }
      catch (error) {}
    }
    const plot = this._id === boundary.NEW ? null : store.plots.get(this._id);
    if (this._id !== boundary.NEW && !plot) {
      this.setData({ loading: false, available: false, notice: '地块不存在或已删除' });
      return;
    }
    const initialPlot = plot || { lat: options.lat, lng: options.lng, coordinateSystem: options.coordinateSystem, locationSource: options.locationSource };
    const initial = mapPositionForPlot(initialPlot);
    this._initialPosition = initial;
    this._positionNotice = positionNeedsVerification(initialPlot) ? '地块坐标基准未核验，请重新选择位置；当前仅显示浏览视野，不会改动已保存定位。' : '';
    // latitude/longitude are a display viewport; lat/lng and the saved plot stay untouched.
    this.setData(initial ? { ...initial, scale: 18 } : { ...DEFAULT_VIEWPORT });
    this.setData({ walkAvailable: !!(walk && walk.available()),
      canImportFile: typeof wx.chooseMessageFile === 'function' && typeof wx.getFileSystemManager === 'function' });
    this._unsubscribe = auth.subscribe(() => {
      if (this._disposed) return;
      try { auth.check(this._session); } catch (error) {
        this._disposed = true;
        this._vertices = [];
        this._history = [];
        this._samples = [];
        if (this._stopWalk) this._stopWalk();
        if (this._unsubscribe) this._unsubscribe();
        if (this.clearAccountView) this.clearAccountView();
        else this.setData({ markers: [], polygons: [], polyline: [], available: false });
      }
    });
    this.loadBoundary();
  },

  onReady() {
    this._mapReady = true;
    if (typeof wx.createMapContext !== 'function' || typeof wx.canIUse === 'function' &&
      (!wx.canIUse('map.polygons') || !wx.canIUse('map.enable-satellite'))) {
      this.setData({ available: false, notice: '当前微信不支持地图编辑，仍可手填亩数' });
      return;
    }
    this.mountMap();
  },

  mountMap() {
    if (!this.data.boundaryOpen) { this._map = null; return; }
    this._map = this.data.mode !== 'import' && !this.data.filePreview && this.data.available && typeof wx.createMapContext === 'function' ?
      wx.createMapContext('boundary-map', this) : null;
  },

  onUnload() {
    if (this._stopWalk) this.stopWalk();
    this._disposed = true;
    if (this._unsubscribe) this._unsubscribe();
  },

  onHide() { if (this._stopWalk) this.stopWalk('已暂停，回到上个有效点后可继续'); },

  active() {
    if (this._disposed) return false;
    try { auth.check(this._session); return true; } catch (error) { return false; }
  },

  async loadBoundary() {
    if (!this.active() || this.data.busy || this.data.importing) return;
    this.setData({ loading: true, canEdit: false, notice: '', canReload: false });
    try {
      const local = boundary.draft(this._session, this._id);
      this._local = local;
      this._samples = local && local.samples || [];
      if (local && (local.command || this._samples.length || local.vertices && local.vertices.length)) {
        this.setData({ boundaryOpen: true }, () => { if (this._mapReady) this.mountMap(); });
      }
      this.renderTrack();
      if (this._id === boundary.NEW || local && local.command) {
        this._version = local ? local.version : 0;
        this._source = local && local.source || 'manual';
        const vertices = local && local.vertices || [];
        this.setData({ pending: !!(local && local.command), dirty: !!local, hasBoundary: !!(local && local.hadBoundary), canEdit: !(local && local.command),
          notice: local && local.command ? '边界读取异常，可重试' : '', mode: modeForSource(this._source) });
        this.renderBoundary(vertices, -1, true);
        return;
      }
      const result = await boundary.read(this._session, this._id);
      if (!this.active()) return;
      this._version = result.version;
      this._source = local && local.source || result.boundary && result.boundary.source || 'manual';
      this._conflict = !!(local && local.version !== result.version);
      this._history = [];
      this.setData({ pending: false, dirty: !!local, hasBoundary: !!result.boundary, canEdit: !this._conflict, canReload: this._conflict,
        notice: this._conflict ? '另一台设备已修改边界。草稿仍保留，重新读取前需确认放弃草稿。' : '', mode: modeForSource(this._source) });
      this.renderBoundary(local ? local.vertices : result.boundary ? result.boundary.ring.slice(0, -1) : [], -1, true);
    } catch (error) {
      if (!this.active()) return;
      const local = this._local;
      if (local && Array.isArray(local.vertices)) {
        this._version = local.version;
        this._source = local.source || 'manual';
        this.renderBoundary(local.vertices, -1, true);
      }
      const canContinue = !!(local && !this._conflict && error.code === 'offline');
      this.setData({ canEdit: canContinue, dirty: !!local, hasBoundary: !!(local && local.hadBoundary), canReload: true,
        mode: local ? modeForSource(this._source) : this.data.mode,
        notice: error.code === 'PLOT_UNAVAILABLE' ? '地块不存在或已删除' :
          canContinue ? '当前离线，修改会先保留为草稿，联网后可继续保存' : '暂时读不到已保存的边界，当前草稿不会丢失' });
    } finally {
      if (this.active()) this.setData({ loading: false,
        notice: [!this._selectionReceiptId && this._positionNotice, this.data.notice].filter(Boolean).join(' ') },
      () => { if (this._mapReady) this.mountMap(); });
    }
  },

  reloadBoundary() {
    if (this.data.busy || this.data.loading || this._boundarySaving) return;
    if (!this._conflict) return this.loadBoundary();
    return this.discardDraft();
  },

  discardDraft() {
    if (!this.active() || this.data.loading || this.data.busy || this.data.pending || this.data.importing || this.data.walking) return;
    if (this._samples.length) return;
    this.setData({ discardSheet: true });
  },

  closeDiscard() { if (!this.data.busy) this.setData({ discardSheet: false }); },

  confirmDiscard() {
    if (!this.active() || this.data.loading || this.data.busy || this.data.pending || this.data.importing ||
      this.data.walking || this._samples.length) return;
    const local = this._local;
    try { boundary.write(this._session, this._id, null); }
    catch (error) { return U.toast('草稿未清理，请重试'); }
    if (this._local !== local) return;
    this._conflict = false;
    this.setData({ discardSheet: false });
    this.loadBoundary();
  },

  renderBoundary(vertices, selected, fit) {
    this._vertices = vertices;
    const crs = ['geojson_import', 'rtk_file', 'rtk_ble'].includes(this._source) ? 'wgs84' : 'gcj02';
    const display = vertices.map(value => Array.isArray(value) && value.length === 2 ? mapPosition(value[1], value[0], crs) : null);
    const path = display.every(Boolean) ? display : [];
    const result = measureSource(vertices, this._source);
    const pathDistance = vertices.length > 1
      ? vertices.slice(1).reduce((sum, value, index) => sum + geometry.distance(vertices[index], value), 0) : 0;
    const filePreview = this._source === 'geojson_import';
    const areaMu = result.error ? null : result.areaM2 * 0.0015;
    const position = !path.length && fit ? (this._id === boundary.NEW ? this._initialPosition : mapPositionForPlot(store.plots.get(this._id))) : null;
    const viewport = !filePreview && fit && !this._selectionReceiptId ?
      path.length ? { longitude: path[0].longitude, latitude: path[0].latitude, scale: 18 } :
        position ? { ...position, scale: 18 } : { ...DEFAULT_VIEWPORT } : {};
    this.setData({
      ...viewport, selected, count: vertices.length, markers: filePreview ? [] : markers(path, selected),
      filePreview, outline: filePreview && !result.error ? imported.outline(vertices) : [],
      estimateLabel: filePreview ? '文件面积' : this._source === 'phone_walk' ? '绕地估算' : ['rtk_file', 'rtk_ble'].includes(this._source) ? 'RTK 估算' : '地图估算',
      sourceKey: this._source, sourceLabel: this._source === 'smart_stroke' ? '智能画地' : this._source === 'rtk_file' ? 'RTK 文件' :
        this._source === 'rtk_ble' ? '蓝牙 RTK' : this._source === 'auto_select' ? '自动选地' : filePreview ? '导入 GeoJSON' : this._source === 'phone_walk' ? '手机绕地' : '地图手绘',
      polygons: result.error || filePreview ? [] : [{ points: path, strokeColor: '#FFF4BB', strokeWidth: 3, fillColor: '#48825255' }],
      polyline: !filePreview && result.error && path.length > 1 ? [{ points: path, color: '#FFF4BB', width: 3 }] : [],
      boundaryArea: result.error ? '' : (result.areaM2 * 0.0015).toFixed(2),
      perimeter: result.error ? '' : result.perimeterM.toFixed(1),
      pathDistance: pathDistance.toFixed(1),
      problem: vertices.length && result.error ? geometryErrors[result.error] : ''
    });
  },

  edit(vertices, selected, undo) {
    if (!this.active() || !this.data.available || !this.data.canEdit || this.data.busy || this._boundarySaving || this.data.importing ||
      this.data.filePreview || this.data.walking || this._samples.length) return;
    const local = { ...(this._local || {}), vertices, version: this._version, source: this._source, hadBoundary: this.data.hasBoundary };
    try { boundary.write(this._session, this._id, local); }
    catch (error) { return U.toast('存储空间不足，未更改草稿'); }
    this._local = local;
    this.setData({ dirty: true });
    if (undo) this._history.pop();
    else { this._history.push(this._vertices); if (this._history.length > 30) this._history.shift(); }
    this.renderBoundary(vertices, selected, false);
  },

  zoomIn() { if (!this.data.busy) this.setData({ scale: Math.min(20, this.data.scale + 1) }); },

  zoomOut() { if (!this.data.busy) this.setData({ scale: Math.max(3, this.data.scale - 1) }); },

  searchLocation() {
    if (this.data.busy || this.data.importing) return;
    if (!wx.chooseLocation) return U.toast('当前微信不支持搜索地点，请拖动地图找到田块');
    wx.chooseLocation({
      success: result => {
        const value = point(result.latitude, result.longitude);
        if (!value || !this.active()) return;
        this.setData({ longitude: value[0], latitude: value[1], scale: 18 });
      },
      fail: error => {
        if (this.active() && !/cancel/i.test(error && error.errMsg || '')) U.toast('没有打开地点搜索，请拖动地图找到田块');
      }
    });
  },

  toggleLayer() {
    if (this.data.busy || this.data.importing) return;
    this.setData({ satellite: !this.data.satellite });
  },

  switchMode(event) {
    const mode = event && event.currentTarget && event.currentTarget.dataset.mode;
    if (!['draw', 'walk', 'import', 'smart', 'rtkFile', 'rtkBle'].includes(mode) || mode === this.data.mode || this.data.busy || this._boundarySaving || this.data.importing) return;
    if (this.data.walking) this.stopWalk('已暂停，回到上个有效点后可继续');
    if (mode === 'draw' && this.data.filePreview) return this.switchToManual();
    this.setData({ mode, importError: mode === 'import' ? this.data.importError : '' }, () => this.mountMap());
  },

  noop() {},

  importFile() {
    if (!this.active() || !this.data.canImportFile || !this.data.canEdit || this.data.busy ||
      this.data.importing || this.data.walking || this._samples.length) return;
    const baseline = this._local;
    this.setData({ importing: true, importError: '', mode: 'import' });
    const finish = message => {
      if (!this.active()) return;
      this.setData({ importing: false, ...(message ? { importError: message } : {}) });
      if (message) U.toast(message);
    };
    wx.chooseMessageFile({ count: 1, type: 'file', extension: ['geojson', 'json'],
      success: result => {
        if (!this.active()) return;
        const file = result.tempFiles && result.tempFiles[0];
        if (!file || typeof file.path !== 'string' || !Number.isSafeInteger(file.size) ||
          file.size < 1 || file.size > rtkFile.MAX_FILE_BYTES) return finish('请选择不超过 2 MB 的 GeoJSON 文件');
        wx.getFileSystemManager().readFile({ filePath: file.path, encoding: 'utf8', length: file.size,
          success: read => {
            if (!this.active()) return;
            const polygon = imported.parse(read.data);
            const rtk = polygon.error ? rtkFile.read(read.data) : null;
            const parsed = rtk && !rtk.error ? rtk : polygon;
            if (parsed.error) return finish(rtk && rtk.error === 'quality' ? 'RTK 轨迹缺少逐点质量记录，只能联系厂商导出完整数据' : '无法导入：需要 WGS 84 单地块闭合边界，或带逐点质量记录的 RTK 轨迹');
            const source = parsed.source || 'geojson_import';
            wx.showModal({ title: '导入指定地块的边界？', content: source === 'rtk_file' ? '将读取文件中的 RTK 轨迹和设备质量记录。请核对边界，确认保存前仍可修点。' : '请确认文件是 WGS 84，且对应当前地块。仅预览和估算，不核定测量精度；确认保存前不替换已保存的边界。',
              confirmText: '预览边界', success: answer => {
                if (!answer.confirm || !this.active() || this._local !== baseline || !this.data.canEdit) return;
                const next = { vertices: parsed.vertices, version: this._version, source, hadBoundary: this.data.hasBoundary,
                  ...(parsed.quality ? { quality: parsed.quality } : {}) };
                try { boundary.write(this._session, this._id, next); }
                catch (error) { return U.toast('草稿空间不足，原边界不变'); }
                this._source = next.source;
                this._local = next;
                this._history = [];
                this.renderBoundary(next.vertices, -1, true);
                this.setData({ dirty: true, mode: 'import', importName: file.name || '已导入的 GeoJSON 文件', importError: '',
                  notice: source === 'rtk_file' ? '已读取 RTK 轨迹，请核对边界和估算面积后确认' : '已读取文件，请核对轮廓和估算面积后确认边界' });
              }, complete: () => finish() });
          }, fail: () => finish('读不到文件，请重新选择') });
      },
      fail: error => finish(/cancel/i.test(error && error.errMsg || '') ? '' : '当前微信未能打开文件，仍可手绘')
    });
  },

  switchToManual() {
    if (!this.active() || !this.data.filePreview || !this.data.available || !this.data.canEdit ||
      this.data.busy || this.data.importing) return;
    const current = this._vertices;
    wx.showModal({ title: '重新手绘边界？', content: '文件坐标不会带到卫星图。新边界确认保存前，原边界不变。', confirmText: '开始手绘',
      success: result => {
        if (!result.confirm || !this.active() || this._vertices !== current || !this.data.canEdit ||
          this.data.busy || this.data.importing) return;
        const next = { vertices: [], version: this._version, source: 'manual', hadBoundary: this.data.hasBoundary };
        try { boundary.write(this._session, this._id, next); } catch (error) { return U.toast('未能暂存，原边界不变'); }
        this._source = next.source;
        this._local = next;
        this._history = [];
        this.renderBoundary([], -1, false);
        this.setData({ dirty: true, mode: 'draw', importName: '', importError: '', notice: '请找到地块后重新打点' }, () => this.mountMap());
      } });
  },

  renderTrack() {
    const points = this._samples.map(({ point: [longitude, latitude] }) => ({ longitude, latitude }));
    let walked = 0;
    for (let index = 1; index < this._samples.length; index++) walked += geometry.distance(this._samples[index - 1].point, this._samples[index].point);
    const latest = this._samples[this._samples.length - 1];
    this.setData({ samples: points.length, walked: Math.round(walked), walkAccuracy: latest ? Math.ceil(latest.accuracy) : '',
      trackLine: points.length > 1 ? [{ points, color: '#FFF4BB', width: 4 }] : [] });
  },

  startWalk() {
    if (!walk || !this.data.walkAvailable) return U.toast('当前微信不支持前台连续定位，请先使用手绘');
    if (!walk || !this.data.available || !this.data.canEdit || this.data.busy || this.data.importing || this.data.filePreview || this._stopWalk) return;
    if (this._samples.length) return this.beginWalk();
    wx.showModal({ title: '开始手机绕地？', content: '仅在此页前台采集位置，用于估算边界；原始点只暂存，确认生成边界或放弃后清除。请沿田边步行，注意安全。', confirmText: '同意开始',
      success: result => { if (result.confirm && this.active() && !this._stopWalk) this.beginWalk(); } });
  },

  beginWalk() {
    if (!walk || !this.active() || !this.data.canEdit || this.data.busy || this._stopWalk) return;
    let rejoin = this._samples.length > 0, failed = false;
    this._walkAnchorAt = 0;
    this.setData({ walking: true, walkNotice: rejoin ? '回到上个有效点再继续走' : '正在等待有效定位…' });
    const stop = walk.start(location => {
      if (!this.active() || !this.data.walking) return;
      const previous = this._samples[this._samples.length - 1];
      const result = track.sample(previous && { ...previous, at: this._walkAnchorAt || previous.at }, location, Date.now(), rejoin);
      if (result.reason) {
        if (result.reason === 'anchor') {
          rejoin = false;
          this._walkAnchorAt = result.at;
          this.setData({ walkNotice: '已回到断点，可以继续走' });
          return;
        }
        const messages = { gap: '有定位缺口，请回到上个有效点再走', weak: '定位不稳，暂停计点', jump: '检测到定位跳点，未计入' };
        if (messages[result.reason] && this.data.walkNotice !== messages[result.reason]) this.setData({ walkNotice: messages[result.reason] });
        return;
      }
      if (this._samples.length >= track.MAX_SAMPLES) return this.stopWalk('本次采样已达上限，可检查边界或重走');
      rejoin = false;
      this._walkAnchorAt = 0;
      const samples = this._samples.concat([result]);
      const local = { ...(this._local || {}), version: this._version, vertices: this._vertices, source: this._source, samples };
      try { boundary.write(this._session, this._id, local); }
      catch (error) { return this.stopWalk('草稿空间不足，已暂停并保留已有点'); }
      this._samples = samples;
      this._local = local;
      if (samples.length === 1) this.setData({ longitude: result.point[0], latitude: result.point[1], scale: 18 });
      this.setData({ walkNotice: '正在采点 · 估计定位精度 ' + Math.ceil(result.accuracy) + ' 米' });
      this.renderTrack();
      clearTimeout(this._sampleTimer);
      this._sampleTimer = setTimeout(() => {
        if (this.active() && this.data.walking) this.setData({ walkNotice: '暂未收到新的有效点，请留意定位信号' });
      }, track.GAP_MS);
    }, error => {
      failed = true;
      this._stopWalk = null;
      clearTimeout(this._sampleTimer);
      if (this.active()) this.setData({ walking: false,
        walkNotice: /requiredPrivateInfos/.test(error && error.errMsg || '') ? '当前版本缺少连续定位声明，请先使用手绘。' : '未能开始定位。请检查定位权限，或返回手绘。' });
    });
    if (!failed) this._stopWalk = stop;
    if (!stop && !failed) this.setData({ walking: false, walkNotice: '定位正在切换或当前机型不支持，请稍后重试或改用手绘。' });
  },

  stopWalk(message) {
    if (this._stopWalk) this._stopWalk();
    this._stopWalk = null;
    clearTimeout(this._sampleTimer);
    if (this.active()) this.setData({ walking: false,
      walkNotice: typeof message === 'string' ? message : this._samples.length ? '已暂停，草稿已保留' : '已停止定位，尚未采集到有效点' });
  },

  finishWalk() {
    if (this.data.walking || !this._samples.length || !this.data.canEdit) return;
    const samples = this._samples;
    const result = track.finish(samples);
    if (!result.vertices) return this.setData({ walkNotice: result.error === 'too_many' ? '边界点过多，请分段重测或手绘' : '请沿边回到起点附近再结束' });
    wx.showModal({ title: '结束绕地并生成边界？', content: '将结束本次定位，用轨迹替换编辑中的边界，不会自动保存。可继续修点，结果仅作估算。', confirmText: '结束并生成',
      success: answer => {
        if (!answer.confirm || !this.active() || this.data.walking || !this.data.canEdit || this._samples !== samples) return;
        const local = { vertices: result.vertices, version: this._version, source: 'phone_walk', hadBoundary: this.data.hasBoundary };
        try { boundary.write(this._session, this._id, local); }
        catch (error) { return U.toast('未能写入草稿，原始点仍保留'); }
        this._local = local; this._samples = []; this._source = local.source; this._history = [];
        this.renderTrack();
        this.renderBoundary(local.vertices, -1, true);
        this.setData({ dirty: true, mode: 'walk', walkNotice: '本次绕地已结束，请检查边界、修点后再保存' });
      } });
  },

  discardWalk() {
    if (this.data.walking || !this._samples.length) return;
    const samples = this._samples;
    wx.showModal({ title: '放弃本次绕地？', content: '清除原始采样，不改变已保存的地块边界。', confirmText: '放弃',
      success: result => {
        if (!result.confirm || !this.active() || this.data.walking || this._samples !== samples || this.data.busy) return;
        const local = { ...this._local };
        delete local.samples;
        try { boundary.write(this._session, this._id, local); }
        catch (error) { return U.toast('草稿未清除，请重试'); }
        this._local = local; this._samples = [];
        this.renderTrack();
        this.setData({ walkNotice: '' });
      } });
  },

  tileError() {
    this.setData({ notice: '地图暂不可用，仍可填写资料并保存地块' });
  },

  mapTap(event) {
    if (this.data.mode !== 'draw') return;
    const detail = event.detail || {};
    const value = point(detail.latitude, detail.longitude) || point(event.latitude, event.longitude);
    if (!value || this.data.selected >= 0) return;
    this.addAt(this._rawPoint(value));
  },

  _rawPoint(value) {
    return ['geojson_import', 'rtk_file', 'rtk_ble'].includes(this._source) ?
      require('../../../utils/map-position.js').rawPosition(value[1], value[0], 'wgs84') : value;
  },

  addAt(value) {
    const vertices = this._vertices;
    if (vertices.length >= geometry.MAX_VERTICES) return U.toast('最多标 200 个边界点');
    const add = () => { if (this.active() && this._vertices === vertices && this.data.selected < 0) this.edit(vertices.concat([value]), -1); };
    const check = scale => {
      if (scale >= 15) add();
      else this.setData({ latitude: value[1], longitude: value[0], scale: 18 }, add);
    };
    if (this._map && this._map.getScale) this._map.getScale({ success: result => check(result.scale), fail: () => check(this.data.scale) });
    else check(this.data.scale);
  },

  selectVertex(event) {
    const id = Number((event.detail || {}).markerId || event.markerId);
    if (id >= MIDPOINT_ID_BASE) return this.insertEdgePoint(id - MIDPOINT_ID_BASE - 1);
    const index = id - 1;
    if (this.data.canEdit && this._vertices[index] && !this.data.walking && !this._samples.length) {
      this.renderBoundary(this._vertices, index, false);
    }
  },

  moveVertex(event) {
    const detail = event.detail || {};
    const id = Number(detail.markerId || event.markerId);
    const value = point(detail.latitude, detail.longitude);
    if (id >= MIDPOINT_ID_BASE) {
      if (value) this.insertEdgePoint(id - MIDPOINT_ID_BASE - 1, this._rawPoint(value));
      return;
    }
    const index = id - 1;
    if (!this.data.canEdit || index < 0 || !this._vertices[index] || !value) return;
    const next = this._vertices.slice();
    next[index] = this._rawPoint(value);
    this.edit(next, index);
  },

  insertEdgePoint(edgeIndex, value) {
    if (!this.data.canEdit || this.data.available === false || this.data.busy || this._boundarySaving ||
      this.data.importing || this.data.filePreview || this.data.walking || this._samples.length) return;
    const vertices = this._vertices;
    if (vertices.length < 2 || edgeIndex < 0 || edgeIndex >= vertices.length) return;
    if (vertices.length >= geometry.MAX_VERTICES) return U.toast('最多标 200 个边界点');
    const a = vertices[edgeIndex], b = vertices[(edgeIndex + 1) % vertices.length];
    const vertex = value || [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    this.edit(vertices.slice(0, edgeIndex + 1).concat([vertex], vertices.slice(edgeIndex + 1)), edgeIndex + 1);
  },

  openGuide(event) {
    if (this.data.walking || this._samples.length) return U.toast('请先生成边界或放弃采点');
    const params = [];
    if (this._id !== boundary.NEW) params.push('id=' + encodeURIComponent(this._id));
    const from = event && event.currentTarget && event.currentTarget.dataset.from;
    if (from) params.push('from=' + from);
    const url = '/subpackages/plot/guide' + (params.length ? '?' + params.join('&') : '');
    if (from === 'edit') wx.navigateTo({ url });
    else wx.redirectTo({ url });
  },

  cancelSelection() { this.renderBoundary(this._vertices, -1, false); },

  selectRelative(delta) {
    const count = this._vertices.length;
    if (!this.data.canEdit || !count || this.data.walking || this._samples.length) return;
    const next = this.data.selected < 0 ? (delta > 0 ? 0 : count - 1) : (this.data.selected + delta + count) % count;
    this.renderBoundary(this._vertices, next, false);
  },

  prevVertex() { this.selectRelative(-1); },

  nextVertex() { this.selectRelative(1); },

  addBetween() {
    const index = this.data.selected;
    if (index < 0 || this._vertices.length < 2) return U.toast('先选中一个角点');
    this.insertEdgePoint(index);
  },

  deleteVertex() {
    if (this.data.selected < 0) return;
    this.edit(this._vertices.filter((value, index) => index !== this.data.selected), -1);
  },

  undo() {
    if (this._history.length) this.edit(this._history[this._history.length - 1], -1, true);
    else if (this._vertices.length) this.edit(this._vertices.slice(0, -1), -1);
  },

  async saveBoundary() {
    if (!this.active() || this.data.busy ||
      this.data.importing || this.data.loading || this.data.walking || this._samples.length) return;
    if (this.data.pending) return this.sendPending();
    if (this._id === boundary.NEW || !this._local) return;
    if (!this.data.canEdit || measureSource(this._vertices, this._source).error) return U.toast('请先画出有效的边界');
    try {
      const command = boundary.prepare(this._id, this._version, this._vertices, false, this._source,
        { recognition: this._local && this._local.recognition, quality: this._local && this._local.quality });
      boundary.write(this._session, this._id, { ...this._local, vertices: this._vertices, version: this._version, source: this._source, command });
    } catch (error) { return U.toast('未能暂存边界，请重试'); }
    return this.sendPending();
  },

  removeBoundary() {
    if (!this.data.canEdit || !this.data.hasBoundary || this.data.pending || this.data.busy || this.data.importing || this.data.walking || this._samples.length) return;
    wx.showModal({ title: '删除地块边界？', content: '只删除边界，不改变亩数、地块或农事记录。', confirmText: '删除',
      success: result => {
        if (!result.confirm || !this.active() || this.data.busy || this.data.pending || !this.data.canEdit) return;
        try {
          boundary.write(this._session, this._id, { vertices: this._vertices, version: this._version, source: this._source,
            command: boundary.prepare(this._id, this._version, null, true) });
        } catch (error) { return U.toast('未能暂存删除操作'); }
        this.sendPending();
      } });
  },

  async sendPending() {
    if (!this.active() || this.data.busy) return;
    this.setData({ busy: true, pending: true, canEdit: false, notice: '正在保存边界…' });
    try {
      const pending = boundary.draft(this._session, this._id);
      if (pending && pending.basePlotPending) await require('../../../utils/sync.js').flush({ plotId: this._id });
      if (!this.active()) return;
      const result = await boundary.submit(this._session, this._id);
      if (!result || !this.active()) return;
      this._local = null;
      this._version = result.version;
      this._history = [];
      this._source = result.boundary ? result.boundary.source : 'manual';
      this.renderBoundary(result.boundary ? result.boundary.ring.slice(0, -1) : [], -1, !result.boundary);
      this.setData({ pending: false, dirty: false, hasBoundary: !!result.boundary, canEdit: true, mode: modeForSource(this._source),
        notice: result.duplicate && result.appliedVersion !== result.version ? '已显示较新的边界版本' : '边界已保存' }, () => this.mountMap());
      return result;
    } catch (error) {
      if (!this.active()) return;
      if (error.code === 'VERSION_CONFLICT') {
        this._conflict = true;
        this.setData({ pending: false, canReload: true, notice: '另一台设备已修改，未覆盖。草稿仍保留。' });
      } else {
        this.setData({ notice: '边界保存未完成，草稿已保留，可重试' });
      }
    } finally {
      if (this.active()) this.setData({ busy: false });
    }
  }
};

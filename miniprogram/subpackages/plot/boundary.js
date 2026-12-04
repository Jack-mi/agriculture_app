const U = require('../../utils/util.js');
const editor = require('../../utils/plot-boundary-editor.js');
const boundary = require('../../utils/plot-boundary.js');
const geometry = require('../../utils/plot-geometry.js');
const recognition = require('../../utils/plot-recognition.js');
const { StrokeController } = require('../../utils/plot-stroke.js');
const { BleRtkConnection } = require('../../utils/plot-rtk-ble.js');
const rtk = require('../../utils/plot-rtk.js');
const vector = require('./plot-vector.js');
const { rawPosition, mapPosition } = require('../../utils/map-position.js');

const CAPABILITIES = { smart: false, rtkBle: false };

Page({
  ...editor,
  data: { ...editor.data, boundaryOpen: true, choosing: true, smartStatus: 'preview', smartEnabled: CAPABILITIES.smart,
    rtkBleEnabled: CAPABILITIES.rtkBle, rtkConnecting: false, rtkPoints: 0, rtkNotice: '', rtkDevices: [], isExisting: false,
    vectorCandidates: [], vectorPolygons: [], vectorName: '', vectorNotice: '', smartErrorText: '' },

  onLoad(query) {
    query = U.recordQuery(query);
    query.id = query.id || query.plotId || '';
    this._creatingBoundary = !query.id;
    this._freshBoundary = !query.id;
    this.setData({ isExisting: !!query.id, choosing: !query.id && !query.mode });
    editor.onLoad.call(this, query);
    wx.setNavigationBarTitle({ title: query.id ? '编辑地块边界' : '绘制地块' });
    if (query.mode) this.chooseMethod({ currentTarget: { dataset: { mode: query.mode } } });
    if (!query.id) this.locateCurrent();
  },

  onReady() { editor.onReady.call(this); },

  locateMap() { this._locate(false); },

  locateCurrent() { this._locate(true); },

  _locate(auto) {
    if (this.data.busy || this.data.importing || typeof wx.getLocation !== 'function') return;
    wx.getLocation({ type: 'gcj02', isHighAccuracy: true, highAccuracyExpireTime: 5000, success: result => {
      // 自动定位只负责初始居中；用户已开始打点时不抢视野。
      if (this._disposed || auto && this._vertices.length) return;
      const accuracy = Number.isFinite(result.accuracy) ? Math.round(result.accuracy) : null;
      const poor = accuracy === null || accuracy > 50;
      // 这个精度只决定地图初始居中；边界顶点来自点击地图，不用 GPS 精度计算。
      this.setData({ latitude: result.latitude, longitude: result.longitude, scale: 18 });
      if (poor) U.toast('当前位置偏差较大，仅影响地图居中；边界按地图点击计算，请拖动地图找到田块');
      else U.toast(auto ? '已定位到当前位置，请拖动地图找到田块' : '已定位，请拖动地图找到田块');
    }, fail: error => {
      if (this._disposed) return;
      if (/auth|deny|denied/i.test((error && error.errMsg) || '')) {
        if (auto) return U.toast('未授权定位，可点地图右侧 ◎ 使用当前位置');
        wx.showModal({ title: '需要定位权限', content: '请在设置中允许使用位置信息后再定位。', confirmText: '去设置', success: result => {
          if (result.confirm && wx.openSetting) wx.openSetting();
        } });
      } else U.toast(auto ? '没拿到位置，可点地图右侧 ◎ 重试' : '没拿到位置，请检查定位权限后重试');
    } });
  },

  chooseMethod(event) {
    const mode = event.currentTarget.dataset.mode;
    if (mode === 'smart' && !CAPABILITIES.smart) return U.toast('当前版本暂未开放智能画地，请先使用手绘地块');
    if (mode === 'rtkBle' && !CAPABILITIES.rtkBle) return U.toast('当前版本暂未开放蓝牙连接，可导入 RTK 文件');
    this.setData({ choosing: false, mode: mode === 'rtkFile' ? 'import' : mode }, () => {
      this.mountMap();
      if (mode === 'smart') this.initSmart();
      if (mode === 'rtkFile') this.importFile();
      if (mode === 'rtkBle') this.startRtkBle();
      if (mode === 'autoSelect') this.importVector();
    });
  },

  showMethods() {
    if (this.data.walking || this.data.samples) return U.toast('请先生成边界或放弃采点');
    this.cancelSmart();
    this._vectorFeatures = [];
    this.setData({ choosing: true, vectorCandidates: [], vectorPolygons: [] });
  },

  vectorDisplayPoints(vertices) {
    return vertices.map(([longitude, latitude]) => {
      const point = mapPosition(latitude, longitude, 'wgs84');
      return [point.longitude, point.latitude];
    });
  },

  mapTap(event) {
    if (this.data.mode !== 'autoSelect') return editor.mapTap.call(this, event);
    const detail = event.detail || {};
    const latitude = Number(detail.latitude), longitude = Number(detail.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return this.setData({ vectorNotice: '没有读到地图位置，请重新点选' });
    const point = rawPosition(latitude, longitude, 'wgs84');
    const result = vector.select(this._vectorFeatures || [], point);
    if (result.error === 'overlap') return this.setData({ vectorNotice: '这里有多块重叠地块，请换用更精确的文件后再选' });
    if (!result.feature) return this.setData({ vectorNotice: '这里没有文件中的地块，请点选高亮区域内部' });
    const feature = result.feature;
    this._source = 'auto_select';
    this._local = { ...(this._local || {}), recognition: {
      candidateId: feature.id, provider: 'user_vector_file', modelVersion: 'geojson',
      algorithmVersion: 'geojson-point-in-polygon-v1', imageryAt: '', warnings: []
    } };
    this.edit(this.vectorDisplayPoints(feature.vertices), -1);
    this.setData({ vectorCandidates: [], vectorPolygons: [], vectorNotice: '' });
  },

  importVector() {
    if (!this.active() || !this.data.canImportFile || !this.data.canEdit || this.data.busy || this.data.importing || this.data.walking) return;
    const baseline = this._local;
    this.setData({ importing: true, vectorNotice: '' });
    const finish = message => {
      if (!this.active()) return;
      this.setData({ importing: false, ...(message ? { vectorNotice: message } : {}) });
      if (message) U.toast(message);
    };
    wx.chooseMessageFile({ count: 1, type: 'file', extension: ['geojson', 'json'], success: result => {
      if (!this.active()) return;
      const file = result.tempFiles && result.tempFiles[0];
      if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > vector.MAX_FILE_BYTES) return finish('请选择不超过 2 MB 的矢量地块文件');
      wx.getFileSystemManager().readFile({ filePath: file.path, encoding: 'utf8', length: file.size, success: read => {
        if (!this.active()) return;
        const parsed = vector.parse(read.data);
        if (parsed.error) return finish('无法读取：请使用 WGS 84 的 GeoJSON 地块面，最多 100 块、共 5000 个顶点');
        wx.showModal({ title: '读取这个矢量地块文件？', content: `文件包含 ${parsed.features.length} 块地。只在本次页面内显示，确认后在地图上点选一块；文件不会上传。`, confirmText: '显示地块',
          success: answer => {
            if (!answer.confirm || !this.active() || this._local !== baseline || !this.data.canEdit) return;
            const first = this.vectorDisplayPoints(parsed.features[0].vertices)[0];
            this._vectorFeatures = parsed.features;
            this.setData({ vectorCandidates: parsed.features, vectorName: file.name || '矢量地块文件', longitude: first[0], latitude: first[1], scale: 18,
              vectorPolygons: parsed.features.map(item => ({ points: this.vectorDisplayPoints(item.vertices).map(([longitude, latitude]) => ({ longitude, latitude })),
                strokeColor: '#F4AA0B', strokeWidth: 3, fillColor: '#F4AA0B22' })) });
          }, complete: () => finish() });
      }, fail: () => finish('读不到文件，请重新选择') });
    }, fail: error => finish(/cancel/i.test(error && error.errMsg || '') ? '' : '当前微信未能打开文件，仍可手绘') });
  },

  initSmart() {
    if (this._smart) return;
    this._smart = new StrokeController({
      onChange: state => {
        if (this._disposed) return;
        const errors = {
          ratelimit: '今天识别次数已用完，请明天再试或改用手绘。',
          provider_auth: '识别服务授权已失效，请联系管理员处理。',
          no_candidate: '没有找到对应地块，请放大后重画或改用手绘。',
          ambiguous_candidate: '识别到多个相似地块，请缩小范围后重画。'
        };
        const stroke = state.status === 'stroking' ? [{ points: state.points.map(([longitude, latitude]) => ({ longitude, latitude })), color: '#F4AA0B', width: 4 }] : [];
        this.setData({ smartStatus: state.status, smartError: state.error, smartErrorText: errors[state.error] || '识别未完成，请放大重画或改用手绘。', ...(stroke.length ? { polyline: stroke } : {}) });
        if (state.result && state.result.vertices) {
          this._source = 'smart_stroke';
          this._local = { ...(this._local || {}), recognition: state.result };
          this.edit(state.result.vertices, -1);
        }
      },
      requestId: () => U.uid('stroke'), zoom: () => this.data.scale, layerType: () => 'satellite',
      viewportCorners: () => this._viewportCorners || [],
      recognize: input => recognition.recognize(input)
    });
  },

  mapPoint(clientX, clientY) {
    return new Promise((resolve, reject) => {
      if (!this._map || !this._map.fromScreenLocation || !this.createSelectorQuery) return reject(new Error('unsupported'));
      const map = this._map;
      this.createSelectorQuery().select('#boundary-map').boundingClientRect(rect => {
        if (!rect) return reject(new Error('map_not_ready'));
        map.fromScreenLocation({ x: clientX - rect.left, y: clientY - rect.top,
          success: result => resolve([result.longitude, result.latitude]), fail: reject });
      }).exec();
    });
  },

  async smartStart(event) {
    if (!this._smart) this.initSmart();
    const touch = event.touches[0];
    try {
      const point = await this.mapPoint(touch.clientX, touch.clientY);
      if (this.data.mode === 'smart') this._smart.down({ x: touch.clientX, y: touch.clientY }, point);
    } catch (error) { U.toast('当前微信不支持屏幕描线，请改用手绘'); }
  },

  async smartMove(event) {
    if (!this._smart || this.data.smartStatus !== 'stroking') return;
    const touch = event.touches[0];
    try {
      const point = await this.mapPoint(touch.clientX, touch.clientY);
      if (this.data.smartStatus === 'stroking') this._smart.move({ x: touch.clientX, y: touch.clientY }, point);
    } catch (ignored) {}
  },

  async smartEnd() {
    if (!this._smart || this.data.smartStatus !== 'stroking') return;
    try {
      this._viewportCorners = await this.viewportCorners();
      await this._smart.up();
    } catch (error) { U.toast('识别未完成，请放大后重试或改用手绘'); }
  },

  viewportCorners() {
    return new Promise((resolve, reject) => {
      if (!this._map || !this._map.getRegion) return reject(new Error('unsupported'));
      this._map.getRegion({ success: result => {
        const south = result.southwest.latitude, north = result.northeast.latitude;
        const west = result.southwest.longitude, east = result.northeast.longitude;
        resolve([[west, north], [east, north], [east, south], [west, south]]);
      }, fail: reject });
    });
  },

  armSmart() { if (this._smart) this._smart.arm(); },
  cancelSmart() { if (this._smart) this._smart.cancel(); },
  resetSmart() {
    if (this._smart) this._smart.reset();
    if (this.data.count) this.edit([], -1);
    this.setData({ polyline: [] });
  },

  async startRtkBle() {
    if (!CAPABILITIES.rtkBle) return U.toast('当前版本暂未开放蓝牙连接，可导入 RTK 文件');
    if (this._rtkConnection || this.data.rtkConnecting) return;
    if (!wx.openBluetoothAdapter || !wx.startBluetoothDevicesDiscovery) return U.toast('当前微信不支持蓝牙采集，请导入 RTK 文件');
    this._rtkSamples = [];
    this.setData({ rtkConnecting: true, rtkNotice: '正在搜索 BLE-NMEA 参考设备…', rtkDevices: [] });
    const devices = new Map();
    this._rtkScanListener = result => {
      (result.devices || []).forEach(device => {
        if (device.deviceId && device.name) devices.set(device.deviceId, device);
      });
      this.setData({ rtkDevices: [...devices.values()] });
    };
    wx.onBluetoothDeviceFound(this._rtkScanListener);
    wx.openBluetoothAdapter({
      success: () => wx.startBluetoothDevicesDiscovery({ allowDuplicatesKey: false,
        fail: () => this.stopRtkBle()
      }),
      fail: () => {
        this.setData({ rtkConnecting: false, rtkNotice: '蓝牙不可用，请检查系统权限，或改用 RTK 文件' });
        this.stopRtkBle();
      }
    });
    this._rtkScanTimer = setTimeout(() => {
      if (!this.data.rtkDevices.length) this.setData({ rtkNotice: '未发现设备。请确认设备已开启，且固件支持 BLE-NMEA。' });
      if (wx.stopBluetoothDevicesDiscovery) wx.stopBluetoothDevicesDiscovery();
    }, 8000);
  },

  async selectRtkDevice(event) {
    const deviceId = event.currentTarget.dataset.id;
    if (!deviceId || this._rtkConnection) return;
    if (wx.stopBluetoothDevicesDiscovery) wx.stopBluetoothDevicesDiscovery();
    this.setData({ rtkConnecting: true, rtkNotice: '正在连接并等待 NMEA 数据…' });
    const connection = new BleRtkConnection({ deviceId, onPoint: sample => {
      if (this._disposed) return;
      this._rtkSamples = (this._rtkSamples || []).concat([sample]);
      this.setData({ rtkPoints: this._rtkSamples.length,
        rtkNotice: rtk.quality(sample) === 'rtk_fixed' ? '收到 RTK 固定解 · 继续沿田边采集' : '收到非固定解或质量不足点，该点不会进入合格轨迹',
        ...(this._rtkSamples.length === 1 ? { longitude: sample.point[0], latitude: sample.point[1], scale: 18 } : {}) });
    }, onError: () => this.setData({ rtkNotice: '连接失败，请确认设备协议与权限后重试' }) });
    this._rtkConnection = connection;
    try { await connection.start(); }
    catch (error) { this._rtkConnection = null; }
    this.setData({ rtkConnecting: false });
  },

  async stopRtkBle() {
    clearTimeout(this._rtkScanTimer);
    if (wx.stopBluetoothDevicesDiscovery) wx.stopBluetoothDevicesDiscovery();
    if (this._rtkScanListener && wx.offBluetoothDeviceFound) wx.offBluetoothDeviceFound(this._rtkScanListener);
    this._rtkScanListener = null;
    if (this._rtkConnection) await this._rtkConnection.stop();
    this._rtkConnection = null;
    this.setData({ rtkConnecting: false });
  },

  finishRtkBle() {
    const result = rtk.finish(this._rtkSamples || []);
    if (result.error) return U.toast('有效固定解轨迹不足或尚未闭合，请继续采集');
    this._source = 'rtk_ble';
    this._local = { ...(this._local || {}), quality: result.quality };
    this.edit(result.vertices, -1);
    this.stopRtkBle();
  },

  async saveOrContinue() {
    if (this.data.busy || this.data.loading || this.data.importing || this.data.walking || this.data.samples) return;
    if (geometry.measure(this._vertices).error) return U.toast('请先完成有效边界，或返回只填资料');
    if (this._creatingBoundary) {
      const local = boundary.draft(this._session, boundary.NEW) || this._local;
      try { boundary.write(this._session, boundary.NEW, { ...local, vertices: this._vertices, source: this._source, confirmed: true }); }
      catch (error) { return U.toast('草稿未保存，请重试'); }
      return wx.redirectTo({ url: '/subpackages/plot/edit?from=boundary' });
    }
    const result = await this.saveBoundary();
    if (result) wx.navigateBack();
  },

  skipBoundary() { wx.redirectTo({ url: '/subpackages/plot/edit' }); },

  onUnload() {
    this.cancelSmart();
    this.stopRtkBle();
    editor.onUnload.call(this);
  },

  onHide() {
    this.cancelSmart();
    this.stopRtkBle();
    editor.onHide.call(this);
  }
});

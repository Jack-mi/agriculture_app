const U = require('../../utils/util.js');
const auth = require('../../utils/auth.js');

// 只作为地图初始视野，不是可保存的位置；确认前必须定位成功或亲手移动地图。
const VIEWPORT = { latitude: 34.75, longitude: 113.62, scale: 5 };
const LOCATING = '正在获取当前位置…';
const FAILED = '定位失败：没有拿到当前位置。请点「定位」重试，或在设置中允许位置信息。';

Page({
  data: { ...VIEWPORT, satellite: true, address: LOCATING, locating: false, saving: false, canPick: false, locateFailed: false },

  // 不接收任何旧坐标或默认坐标：进来只按当前位置定位。
  onLoad() { this.locate(); },

  toggleLayer() { this.setData({ satellite: !this.data.satellite }); },

  // 定位失败也不锁死页面：地图仍可手动拖到地块上。
  locate() {
    if (this.data.locating) return;
    if (!wx.getLocation) return U.toast('当前微信版本不支持定位，请拖动地图选择');
    this.setData({ locating: true });
    wx.getLocation({
      type: 'gcj02',
      isHighAccuracy: true,
      highAccuracyExpireTime: 5000,
      success: r => {
        const accuracy = typeof r.accuracy === 'number' && Number.isFinite(r.accuracy) && r.accuracy >= 0 ? Math.round(r.accuracy) : null;
        // 精度不足时只把地图移过去，不把粗定位冒充成可选点；必须拖动校准后才允许确认。
        const poor = accuracy === null || accuracy > 50;
        const hint = accuracy === null ? '未返回定位精度，请拖动地图校准后再确认'
          : poor ? '定位精度约 ±' + accuracy + ' 米，请拖动地图校准后再确认'
            : '已定位 · 精度约 ±' + accuracy + ' 米，拖动地图把十字对准地块';
        // 坐标按地图原始 GCJ-02 精度使用，不做取整；定位精度只用于提示，不冒充选点精度。
        this._picked = true;
        this.setData({ latitude: r.latitude, longitude: r.longitude, scale: poor ? 16 : 17, locating: false, locateFailed: false, canPick: !poor, address: hint });
      },
      fail: () => { this.setData({ locating: false, locateFailed: true, canPick: false, address: FAILED }); U.toast('没拿到定位，请检查位置权限后重试'); }
    });
  },

  // 只有定位成功或用户亲手动过地图，才允许把十字中心当作选定位置。
  regionChange(event) {
    const phase = event && (event.type === 'end' || event.type === 'begin' ? event.type : event.detail && event.detail.type);
    const causedBy = event && (event.causedBy || event.detail && event.detail.causedBy);
    if (phase !== 'end' || !['drag', 'scale'].includes(causedBy)) return;
    this._picked = true;
    this.setData({ canPick: true, locateFailed: false, address: '已移动地图，点「用这个位置」按十字中心取点' });
  },

  confirm() {
    if (this.data.saving) return;
    if (!this._picked) return U.toast(this.data.locateFailed ? '定位失败，请重试定位或拖动地图到地块' : '还没有定位结果，请先定位或拖动地图');
    if (!wx.createMapContext) return U.toast('当前微信版本不支持地图选点');
    this.setData({ saving: true });
    wx.createMapContext('locate-map').getCenterLocation({
      success: center => this.finish(center),
      fail: () => { this.setData({ saving: false }); U.toast('没取到地图中心，请重试'); }
    });
  },

  async finish(center) {
    const lat = Number(center.latitude), lng = Number(center.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      this.setData({ saving: false });
      return U.toast('没取到地图中心，请重试');
    }
    let address = '地图选点';
    try {
      if (typeof auth.publicPlace === 'function') {
        const res = await auth.publicPlace({ lat, lng, coordinateSystem: 'gcj02' });
        const place = res && res.result && res.result.place;
        const label = place && typeof place.label === 'string' ? place.label.trim() : '';
        if (label) address = label;
      }
    } catch (ignored) {}
    const channel = this.getOpenerEventChannel && this.getOpenerEventChannel();
    if (channel && channel.emit) channel.emit('picked', { lat, lng, address });
    wx.navigateBack();
  }
});

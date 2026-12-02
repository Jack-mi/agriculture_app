const U = require('../../utils/util.js');
const auth = require('../../utils/auth.js');

const HINT = '拖动地图，把十字中心对准地块';
const FALLBACK = { latitude: 39.9042, longitude: 116.4074 };

Page({
  data: { latitude: FALLBACK.latitude, longitude: FALLBACK.longitude, scale: 16, address: HINT, locating: false, saving: false },

  onLoad(q) {
    q = U.recordQuery(q);
    const lat = Number(q.lat), lng = Number(q.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) {
      this.setData({ latitude: lat, longitude: lng, scale: 17, address: '已到选定位置，拖动地图可微调' });
      return;
    }
    this.locate();
  },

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
        const hint = accuracy === null ? '已定位，拖动地图把十字对准地块'
          : accuracy > 50 ? '定位精度约 ±' + accuracy + ' 米，请放大地图手动校准十字'
            : '已定位 · 精度约 ±' + accuracy + ' 米，拖动地图把十字对准地块';
        // 坐标按地图原始 GCJ-02 精度使用，不做取整；定位精度只用于提示，不冒充选点精度。
        this.setData({ latitude: r.latitude, longitude: r.longitude, scale: accuracy !== null && accuracy > 50 ? 18 : 17, locating: false, address: hint });
      },
      fail: () => { this.setData({ locating: false }); U.toast('没拿到定位，请检查位置权限或拖动地图选择'); }
    });
  },

  confirm() {
    if (this.data.saving) return;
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

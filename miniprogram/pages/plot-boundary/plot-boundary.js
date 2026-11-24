const U = require('../../utils/util.js');

Page({
  onLoad(query) {
    const { id, plotId, lat, lng } = U.recordQuery(query);
    const target = id || plotId;
    const params = target ? '?id=' + encodeURIComponent(target) :
      lat && lng ? '?lat=' + encodeURIComponent(lat) + '&lng=' + encodeURIComponent(lng) : '';
    wx.redirectTo({ url: '/pages/plot-edit/plot-edit' + params });
  }
});

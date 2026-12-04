Page({
  data: { fromEdit: false },

  onLoad(query) {
    this._id = query && (query.id || query.plotId) || '';
    this.setData({ fromEdit: !!(query && query.from === 'edit') });
  },

  start() {
    if (this.data.fromEdit) return wx.navigateBack();
    wx.redirectTo({ url: '/subpackages/plot/boundary?mode=draw' + (this._id ? '&id=' + encodeURIComponent(this._id) : '') });
  }
});

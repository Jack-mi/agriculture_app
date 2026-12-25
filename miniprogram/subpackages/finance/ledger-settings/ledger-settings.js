// 旧版记账设置路由保留回收站入口。
const store = require('../../../utils/store.js');

Page({
  data: { trash: 0 },

  onShow() { this.setData({ trash: store.trash.count() }); },

  goTrash() { wx.navigateTo({ url: '/subpackages/finance/trash/trash' }); }
});

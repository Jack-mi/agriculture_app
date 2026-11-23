const tutorial = require('../../utils/tutorial.js');
Page({
  data: {
    steps: tutorial.steps()
  },
  go(e) {
    const step = this.data.steps.find(item => item.id === Number(e.currentTarget.dataset.id));
    if (!step) return;
    wx[step.method]({ url: step.url });
  },
  back() { wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/index/index' }) }); }
});

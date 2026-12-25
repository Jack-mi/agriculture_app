const buildVersion = require('../../utils/build-version.js');

const CATEGORIES = [
  { key: 'bug', label: '功能异常' },
  { key: 'idea', label: '功能建议' },
  { key: 'data', label: '数据不对' },
  { key: 'other', label: '其他' }
];
const SOURCES = { index: 'pages/index/index', mine: 'pages/mine/mine' };
const REASONS = {
  too_fast: '刚刚已经提交过，稍等一会儿再发',
  too_many: '今天反馈得有点多，明天再来',
  badargs: '内容有点不合规，改一下再提交',
  noauth: '当前微信身份不可用，请稍后重试',
  storage: '没保存成功，请重试',
  upload: '图片没传上去，可以先去掉图片再提交'
};

function hex(n) {
  let out = '';
  while (out.length < n) out += Math.random().toString(16).slice(2);
  return out.slice(0, n);
}

function monthKey() {
  const now = new Date();
  return String(now.getFullYear()) + String(now.getMonth() + 1).padStart(2, '0');
}

Page({
  data: { categories: CATEGORIES, category: 'idea', content: '', count: 0, images: [], submitting: false, error: '', from: '', agreed: false },

  onLoad(query) {
    const from = query && typeof query.from === 'string' ? query.from : '';
    const stack = getCurrentPages();
    const previous = stack.length > 1 ? stack[stack.length - 2].route : '';
    const page = SOURCES[from] || (/^(?:pages|subpackages)\//.test(previous) && previous !== 'subpackages/feedback/feedback' ? previous : '');
    // submissionId 让重试复用同一条，不产生重复反馈。
    this._submissionId = Date.now().toString(16) + hex(8);
    this.setData({ from: page });
  },

  onUnload() { this._closed = true; },

  pickCategory(e) { this.setData({ category: e.currentTarget.dataset.key, error: '' }); },

  onContent(e) {
    const content = e.detail.value || '';
    this.setData({ content, count: content.length, error: '' });
  },

  toggleAgree() { this.setData({ agreed: !this.data.agreed, error: '' }); },

  chooseImages() {
    const remain = 3 - this.data.images.length;
    if (remain <= 0) return;
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: res => {
        const picked = (res.tempFiles || []).map(file => ({ path: file.tempFilePath }));
        this.setData({ images: this.data.images.concat(picked).slice(0, 3), error: '' });
      }
    });
  },

  previewImage(e) {
    const index = Number(e.currentTarget.dataset.i) || 0;
    const urls = this.data.images.map(image => image.path);
    wx.previewImage({ current: urls[index], urls });
  },

  removeImage(e) {
    const index = Number(e.currentTarget.dataset.i);
    const images = this.data.images.slice();
    if (index >= 0 && index < images.length) images.splice(index, 1);
    this.setData({ images });
  },

  device() {
    const out = { system: '', model: '', envVersion: '' };
    try {
      const info = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync();
      out.system = info.system || '';
      out.model = info.model || '';
    } catch (error) {}
    try { out.envVersion = wx.getAccountInfoSync().miniProgram.envVersion || ''; } catch (error) {}
    return out;
  },

  async uploadImages() {
    const images = this.data.images.slice();
    const fileIDs = [];
    for (let i = 0; i < images.length; i++) {
      if (images[i].fileID) { fileIDs.push(images[i].fileID); continue; }
      const ext = (/\.(?:jpe?g|png|webp)$/i.exec(images[i].path) || ['.jpg'])[0].toLowerCase();
      try {
        const uploaded = await wx.cloud.uploadFile({
          cloudPath: 'feedback/' + monthKey() + '/' + this._submissionId + '-' + i + ext,
          filePath: images[i].path
        });
        images[i].fileID = uploaded.fileID;
        fileIDs.push(uploaded.fileID);
      } catch (error) {
        throw Object.assign(new Error('upload'), { reason: 'upload' });
      }
    }
    if (images.some(image => image.fileID)) this.setData({ images });
    return fileIDs;
  },

  async submit() {
    if (this.data.submitting) return;
    const content = (this.data.content || '').trim();
    if (content.length < 5) return this.setData({ error: '再多写几个字，方便我们定位问题' });
    if (content.length > 500) return this.setData({ error: '最多 500 字，删减一下再提交' });
    if (!this.data.agreed) return this.setData({ error: '请先勾选同意《用户服务协议》和《隐私政策》' });
    if (!wx.cloud || !wx.cloud.callFunction) return this.setData({ error: '当前网络不可用，反馈没发出去' });
    this.setData({ submitting: true, error: '' });
    try {
      const images = await this.uploadImages();
      const info = this.device();
      const response = await wx.cloud.callFunction({
        name: 'feedback',
        data: {
          action: 'submit',
          submissionId: this._submissionId,
          category: this.data.category,
          content,
          images,
          page: this.data.from,
          appVersion: buildVersion,
          envVersion: info.envVersion,
          system: info.system,
          model: info.model
        }
      });
      const result = (response && response.result) || {};
      if (!result.ok) throw Object.assign(new Error(result.reason || 'storage'), { reason: result.reason });
      wx.showToast({ title: '收到了，谢谢', icon: 'none' });
      setTimeout(() => {
        wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/index/index', fail: () => {} }) });
      }, 900);
    } catch (error) {
      const reason = error && error.reason;
      if (!this._closed) this.setData({ error: REASONS[reason] || '网络不稳，反馈没发出去，请重试' });
    } finally {
      if (!this._closed) this.setData({ submitting: false });
    }
  }
});

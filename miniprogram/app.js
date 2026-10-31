// 田祖记 · 入口
// 云开发环境 ID：留空 = 纯本地模式（数据只存在手机里，天气自动获取不可用）；
// 填入云开发环境 ID 后：wx.login 静默建档（users 集合），数据分集合逐条同步（按 openid 隔离），
// 天气由云函数统一拉取。部署步骤见 docs/deploy.md。
const CLOUD_ENV = 'cloud1-d5gzevmwkdff99eb5';

const sync = require('./utils/sync.js');
const weather = require('./utils/weather.js');
const activity = require('./utils/activity.js');
const chatlog = require('./utils/chatlog.js');
const store = require('./utils/store.js');
const diagnostics = require('./utils/diagnostics.js');

App({
  // aiModel：配置后「跟参谋说」先走云开发 AI 大模型理解（结果仍经白名单 + 确认卡片）；留空 = 纯本地规则解析
  // 例：{ provider: 'hunyuan-exp', name: 'hunyuan-turbos-latest' }，需在云开发控制台开通 AI 能力，基础库 ≥ 3.7.1
  globalData: { cloudEnv: CLOUD_ENV, online: true, aiModel: null },

  onLaunch() {
    activity.install(store);
    sync.init(CLOUD_ENV);
    wx.getNetworkType({
      success: (r) => { this.globalData.online = r.networkType !== 'none'; }
    });
    // 弱网兜底：网络恢复时自动同步
    wx.onNetworkStatusChange((r) => {
      this.globalData.online = r.isConnected;
      if (r.isConnected) sync.pull().then(() => sync.flush()).then(() => this._syncRecords()).catch(() => null);
    });
    // 先静默登录建档，再增量拉取，最后把本地积压的变更推上去
    sync.login().then(() => { this._recordOpen(); this._newAccountNotice(); if (sync.manuallyLoggedOut() || this._deletedNotice()) return null; if (!this._maybeLocalReview()) this._maybeProfileSetup(); return sync.pull(); }).then(() => sync.flush()).then(() => this._syncRecords()).catch(() => null);
  },

  _newAccountNotice() {
    if (!wx.getStorageSync('guyuji_account_created_notice')) return;
    wx.removeStorageSync('guyuji_account_created_notice');
    wx.showToast({ title: '已创建微信专属账号', icon: 'none' });
  },

  _maybeLocalReview() {
    if (!store.ownershipPending()) return false;
    if (this._localReviewShown) return true;
    this._localReviewShown = true;
    wx.showModal({
      title: '旧账本还在',
      content: '本机旧账本已单独保留，没有删除。它的账号归属未确认，暂不显示在当前账号下，也不会自动上传。请到「我的 → 本机待认领数据」核对。',
      confirmText: '去核对',
      cancelText: '稍后',
      success: response => { if (response.confirm) wx.switchTab({ url: '/pages/mine/mine' }); }
    });
    return true;
  },

  // 新用户（头像昵称都为空）首次登录拉起资料设置页；设置/跳过后置标记，不再打扰。
  // 拉起失败（首页还没就绪等极端情况）不置标记，「我的」页的一次性引导兜底。
  _maybeProfileSetup() {
    const p = sync.profile();
    if (p.nickName || p.avatarUrl) return;
    if (wx.getStorageSync('guyuji_profile_guide')) return;
    wx.navigateTo({
      url: '/pages/profile-setup/profile-setup',
      success: () => wx.setStorageSync('guyuji_profile_guide', 1),
      fail: () => null
    });
  },

  onShow() {
    this._recordOpen();
    sync.flush().then(() => this._syncRecords()).catch(() => null);
    // 天气兜底：每天首次打开时补昨日/缺失天气（不依赖云函数定时触发器）
    sync.login().then(() => { if (sync.manuallyLoggedOut() || this._deletedNotice()) return null; if (!this._maybeLocalReview()) return weather.bootFill(); }).catch(() => null);
  },

  _deletedNotice() {
    if (sync.accountState().status !== 'deleted') return false;
    if (this._deletedShown) return true;
    this._deletedShown = true;
    wx.showModal({ title: '账号已注销', content: '云端账号已注销，旧本机数据不会自动上传。请到「我的」选择是否重新使用空白账号。', showCancel: false });
    return true;
  },

  _recordOpen() {
    const account = wx.getStorageSync('guyuji_openid') || '';
    if (this._openAccount === account && Date.now() - this._openedAt < 30000) return;
    this._openAccount = account;
    this._openedAt = Date.now();
    activity.record('app_open', { source: 'system' });
  },

  onError(error) { diagnostics.report('app.error', error); },
  onUnhandledRejection(event) { diagnostics.report('app.unhandled', event && event.reason); },

  // store 每次写入后调用，做节流同步
  onDataChanged() {
    clearTimeout(this._syncTimer);
    this._syncTimer = setTimeout(() => sync.flush().then(() => this._syncRecords()).catch(() => null), 3000);
  },

  _syncRecords() {
    const state = sync.status();
    const failed = !!(state.dead || state.failed || state.pullError || state.conflicts);
    if (failed && !this._syncFailed) activity.record('sync_failed', { source: 'system', status: state.conflicts ? 'conflict' : state.pullError ? 'pull_failed' : 'upload_failed' });
    if (!failed && this._syncFailed) activity.record('sync_recovered', { source: 'system', status: 'synced' });
    this._syncFailed = failed;
    const chatSync = typeof chatlog.flush === 'function' ? chatlog.flush() : Promise.resolve();
    return Promise.all([chatSync, activity.flush()]);
  }
});

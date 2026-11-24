// 田祖记 · 入口
// 云开发环境 ID：留空 = 纯本地模式（数据只存在手机里，天气自动获取不可用）；
// 填入云开发环境 ID 后：用户主动登录建档，数据分集合逐条同步（按 openid 隔离），
// 天气由云函数统一拉取。部署步骤见 docs/deploy.md。
const startupTrace = require('./utils/startup-trace.js');
startupTrace.start();
const CLOUD_ENV = 'cloud1-d5gzevmwkdff99eb5';

const sync = require('./utils/sync.js');
const weather = require('./utils/weather.js');
const homeWeather = require('./utils/home-weather.js');
const activity = require('./utils/activity.js');
const store = require('./utils/store.js');
const diagnostics = require('./utils/diagnostics.js');
const auth = require('./utils/auth.js');
const backgroundJobs = require('./utils/background-jobs.js');
auth.installPages();
startupTrace.mark('app.module_ready');

App({
  // aiModel：配置后「跟参谋说」先走云开发 AI 大模型理解（结果仍经白名单 + 确认卡片）；留空 = 纯本地规则解析
  // 例：{ provider: 'hunyuan-exp', name: 'hunyuan-turbos-latest' }，需在云开发控制台开通 AI 能力，基础库 ≥ 3.7.1
  globalData: { cloudEnv: CLOUD_ENV, online: true, aiModel: null },

  onLaunch() {
    const timing = startupTrace.span('app.on_launch');
    try {
      this._initUpdateManager();
      const restoreIntended = auth.canRestore();
      startupTrace.context({ restoreIntended });
      activity.install(store);
      sync.init(CLOUD_ENV);
      backgroundJobs.init();
      homeWeather.start();
      wx.getNetworkType({
        success: (r) => { this.globalData.online = r.networkType !== 'none'; auth.setOnline(this.globalData.online); startupTrace.context({ networkType: r.networkType }); }
      });
      // 弱网兜底：网络恢复时自动同步
      wx.onNetworkStatusChange((r) => {
        this.globalData.online = r.isConnected;
        auth.setOnline(r.isConnected);
        startupTrace.context({ networkType: r.networkType || '' });
        if (r.isConnected) auth.revocations().catch(() => null);
        if (r.isConnected && auth.canRestore()) sync.login().then(() => { if (auth.isAuthenticated()) return backgroundJobs.kick(0); }).catch(() => null);
      });
      auth.subscribe(state => {
        if (state.status === 'authenticated') {
          startupTrace.flushPending();
          const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
          const page = pages[pages.length - 1];
          if (page && page.route !== 'pages/mine/mine' && page._authSnapshot && page._authReloadGeneration !== state.generation && (!page._authSnapshot.token || page._authSnapshot.generation !== state.generation)) {
            page._authReloadGeneration = state.generation;
            if (page.clearAccountView) page.clearAccountView();
            startupTrace.relaunch();
            wx.reLaunch({ url: auth.pageURL(page.route, page._authQuery || {}) });
          }
        }
        if (state.status !== 'authenticated') {
          const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
          pages.forEach(page => { if (page.route !== 'pages/mine/mine' && page.clearAccountView) page.clearAccountView(); });
          const page = pages[pages.length - 1];
          if (page && page.route !== 'pages/mine/mine') {
            const route = auth.canBrowse(page.route, 'onShow') ? page.route : 'pages/index/index';
            startupTrace.relaunch();
            wx.reLaunch({ url: '/' + route });
          }
        }
      });
      if (!restoreIntended) return;
      sync.login().then(() => {
        if (!auth.isAuthenticated()) return;
        this._recordOpen();
        return backgroundJobs.kick(0);
      }).catch(() => null);
    } finally { timing.end(); }
  },

  _initUpdateManager() {
    if (this._updateManager || typeof wx.getUpdateManager !== 'function') return;
    const manager = this._updateManager = wx.getUpdateManager();
    manager.onUpdateReady(() => {
      this._updateReady = true;
      this._offerUpdate();
    });
    manager.onUpdateFailed(error => { diagnostics.report('app.update_download', error); });
  },

  _offerUpdate() {
    if (!this._updateReady || this._updatePromptVisible) return;
    this._updatePromptVisible = true;
    wx.showModal({
      title: '新版本已就绪',
      content: '已下载最新版本。请先保留未保存的输入，再立即更新；重启不会删除已保存的数据。',
      confirmText: '立即更新',
      cancelText: '稍后',
      success: result => {
        this._updatePromptVisible = false;
        if (result.confirm) this._updateManager.applyUpdate();
      },
      fail: () => { this._updatePromptVisible = false; }
    });
  },

  _newAccountNotice() {
    if (!wx.getStorageSync('guyuji_account_created_notice')) return;
    wx.removeStorageSync('guyuji_account_created_notice');
    wx.showToast({ title: '已创建微信专属账号', icon: 'none' });
  },

  // Login restores saved profile data; WeChat requires a user gesture for new avatar/nickname choices.
  _maybeProfileSetup() {
    if (!auth.isAuthenticated()) return false;
    if (this._profileNotice) {
      try { auth.check(this._profileNotice); return true; } catch (error) { this._profileNotice = null; }
    }
    const p = sync.profile();
    if (p.nickName && p.avatarUrl) return false;
    const snapshot = auth.requireSession();
    const guideKey = 'guyuji_profile_guide_v2_' + snapshot.openid;
    if (wx.getStorageSync(guideKey)) return false;
    this._profileNotice = snapshot;
    wx.showModal({
      title: '使用微信头像和昵称',
      content: '已登录你的微信账号，已保存的头像昵称会自动恢复。首次使用请点选微信头像、点击使用微信昵称，微信不允许静默读取。资料仅用于展示你的账号，可随时修改；不设置也能使用。',
      confirmText: '去设置',
      cancelText: '暂不设置',
      success: result => {
        if (this._profileNotice === snapshot) this._profileNotice = null;
        try { auth.check(snapshot); } catch (error) { return; }
        if (result.confirm) wx.navigateTo({
          url: '/pages/profile-setup/profile-setup',
          success: () => { try { auth.check(snapshot); wx.setStorageSync(guideKey, 1); } catch (error) {} },
          fail: () => auth.restoreRoute()
        });
        else if (result.cancel) { wx.setStorageSync(guideKey, 1); auth.restoreRoute(); }
      },
      fail: () => {
        if (this._profileNotice === snapshot) this._profileNotice = null;
        try { auth.check(snapshot); auth.restoreRoute(); } catch (error) {}
      }
    });
    return true;
  },

  onShow() {
    startupTrace.mark('app.onShow');
    this._initUpdateManager();
    this._offerUpdate();
    if (!auth.canRestore()) return;
    sync.login().then(async () => {
      if (!auth.isAuthenticated()) return;
      this._recordOpen();
      await backgroundJobs.kick(0);
      return weather.bootFill();
    }).catch(() => null);
  },

  _deletedNotice() {
    if (sync.accountState().status !== 'deleted') return false;
    if (this._deletedShown) return true;
    this._deletedShown = true;
    wx.showModal({ title: '账号已注销', content: '云端账号已注销，旧本机数据不会自动上传。请到「我的」选择是否重新使用空白账号。', showCancel: false });
    return true;
  },

  _recordOpen() {
    if (!auth.isAuthenticated()) return;
    const account = wx.getStorageSync('guyuji_openid') || '';
    if (this._openAccount === account && Date.now() - this._openedAt < 30000) return;
    this._openAccount = account;
    this._openedAt = Date.now();
    activity.record('app_open', { source: 'system' });
  },

  onError(error) { diagnostics.report('app.error', error); },
  onUnhandledRejection(event) { diagnostics.report('app.unhandled', event && event.reason); },
  onHide() { require('./utils/tutorial.js').background(); startupTrace.finish('background', true); backgroundJobs.kick(0); },

  // store 每次写入后调用，做节流同步
  onDataChanged() { backgroundJobs.kick(2500); }
});

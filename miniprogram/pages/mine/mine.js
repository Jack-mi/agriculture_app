// 我的：只放「账号 / 记录设置 / 分享 / 关于」。
// 报表/欠款在「账本」，库存在「地块」；预算、账户等复杂能力留在独立页面与 AI。
const U = require('../../utils/util.js');
const sync = require('../../utils/sync.js');
const submsg = require('../../utils/submsg.js');
const auth = require('../../utils/auth.js');
const backgroundJobs = require('../../utils/background-jobs.js');
const tutorial = require('../../utils/tutorial.js');
const _rawHub = require('../../utils/advisor-hub.js') || {};
const advisorHub = Object.assign({
  MAIN_THREAD_KEY: 'global_advisor_stream',
  activeThreadKey: () => 'global_advisor_stream',
  startNewThread: () => 'global_advisor_stream',
  openFullStream() {}, subscribe: () => () => {}
}, _rawHub);

Page({
  data: { profile: { nickName: '', avatarUrl: '' }, profileSaving: false, profileFocus: false, profileInitial: '田', avatarSrc: '', avatarState: '', login: { state: '', ok: false }, accountLifecycle: { status: 'active' }, isGuest: true, sessionChecking: false, subState: '', subHint: '', deletionHint: '', dockContext: { threadKey: advisorHub.MAIN_THREAD_KEY, sourcePage: 'mine', originScene: 'mine', scopeType: 'allPlots', homeConversation: true }, historyOpenDrawer: false, activeSessionKey: advisorHub.MAIN_THREAD_KEY },

  onShow() {
    this._profileClosed = false;
    this._profileVisible = true;
    if (this._profileTarget) {
      try { auth.check(this._profileTarget.session); }
      catch (error) { this._profileTarget = null; this._profileDraft = null; this._profileSave = null; this._profileSaving = false; }
    }
    if (!this._unsubscribeAuth) this._unsubscribeAuth = auth.subscribe(() => this.onShow());
    const gd = (getApp() || {}).globalData || {};
    const online = gd.online !== false;
    const session = auth.state();
    const subscriptions = sync.subscriptionStatus();
    if (session.status === 'logged_out') this._loggingIn = false;
    const accountLifecycle = ['closing', 'deleted'].includes(session.status) ? sync.accountState() : { status: 'active' };
    const login = !gd.cloudEnv ? { state: '账号服务不可用', ok: false }
      : session.status === 'checking' ? { state: '正在验证微信会话', ok: false }
      : sync.manuallyLoggedOut() ? { state: '游客浏览 · 点此登录', ok: false }
      : accountLifecycle.status === 'deleted' ? { state: '账号已注销', ok: false }
      : accountLifecycle.status === 'closing' ? { state: '注销处理中，可撤销', ok: true }
      : auth.isAuthenticated() ? { state: online ? '微信已登录' : '有效会话，可离线记账', ok: true }
      : { state: '游客浏览 · 点此登录', ok: false };
    const sb = submsg.credits();
    const subState = '剩 ' + (sb.weather || 0) + ' 条天气 · ' + (sb.alert || 0) + ' 条预警 · ' + (sb.task || 0) + ' 条任务提醒；自动推送暂未开启' + (sync.subscriptionStatus().pending ? '；授权待登记' : '');
    const subHint = '天气 ' + (sb.weather || 0) + ' · 预警 ' + (sb.alert || 0) + ' · 任务 ' + (sb.task || 0) + (subscriptions.pending ? ' · 待登记' : '');
    const canUse = auth.isAuthenticated();
    const profile = Object.assign({}, sync.profile(), this._profileDraft && this._profileDraft.nickname !== undefined ? { nickName: this._profileDraft.nickname } : {});
    const deletionHint = accountLifecycle.deletionScheduledAt ? U.dt(accountLifecycle.deletionScheduledAt) + ' 到期；在此之前可撤销' : '处理期内可撤销，到期后账号数据将永久删除';
    this.setData({
      login, accountLifecycle, profile, profileInitial: (profile.nickName || '').trim().slice(0, 1) || '田', profileSaving: !!this._profileSaving, subState, subHint, canUse,
      isGuest: !login.ok && accountLifecycle.status === 'active' && session.status !== 'checking', sessionChecking: session.status === 'checking',
      deletionHint,
      activeSessionKey: advisorHub.activeThreadKey(),
      dockContext: { threadKey: advisorHub.activeThreadKey(), sourcePage: 'mine', originScene: 'mine', scopeType: 'allPlots', homeConversation: true }
    });
    const avatarGeneration = this._avatarGeneration = (this._avatarGeneration || 0) + 1;
    const avatar = this._profileDraft && this._profileDraft.avatarUrl || this.data.profile.avatarUrl;
    this.setData({ avatarSrc: avatar && !avatar.startsWith('cloud://') ? avatar : '', avatarState: this._profileDraft && this._profileDraft.avatarUrl && !this._profileSaving ? '头像未保存，点此重试' : avatar && avatar.startsWith('cloud://') ? '头像加载中' : '' });
    if (avatar && avatar.startsWith('cloud://') && auth.isAuthenticated()) this.loadAvatar(avatar, avatarGeneration);
    if (!login.ok && auth.consumeLoginRequest()) this.relogin();
  },

  onHide() { this._profileVisible = false; this._avatarGeneration++; },
  onUnload() { this._profileClosed = true; this._profileVisible = false; this._profileSave = null; this._profileSaving = false; this._profileTarget = null; this._profileDraft = null; this._avatarGeneration++; if (this._unsubscribeAuth) this._unsubscribeAuth(); },

  openGlobalHistory() { this.setData({ historyOpenDrawer: true }); },
  closeGlobalHistory() { this.setData({ historyOpenDrawer: false }); },
  selectGlobalHistory(e) {
    const key = e && e.detail && e.detail.key;
    this.setData({ historyOpenDrawer: false });
    if (!key) return;
    if (auth.isAuthenticated()) advisorHub.openFullStream({ threadKey: key });
    else if (wx.switchTab) wx.switchTab({ url: '/pages/index/index' });
  },
  startFreshSession() {
    this.setData({ historyOpenDrawer: false });
    if (auth.isAuthenticated()) {
      const key = advisorHub.startNewThread('ask');
      advisorHub.openFullStream({ threadKey: key });
    } else if (wx.switchTab) {
      wx.switchTab({ url: '/pages/index/index' });
    }
  },
  goAdvisorMemory() {
    this.setData({ historyOpenDrawer: false });
    if (!auth.isAuthenticated()) return auth.requestLogin('pages/advisor-settings/advisor-settings');
    wx.navigateTo({ url: '/pages/advisor-settings/advisor-settings' });
  },
  onProgressPillOpen(e) {
    const dock = this.selectComponent && this.selectComponent('#mine-dock');
    if (dock && typeof dock.openDockSheet === 'function') dock.openDockSheet();
    else advisorHub.openFullStream(e && e.detail || {});
  },
  onDockDataChanged() { this.onShow(); },

  async loadAvatar(fileID, generation) {
    const snapshot = auth.requireSession();
    try {
      const urls = await sync.fileURLs([fileID]);
      auth.check(snapshot);
      if (this._profileClosed || generation !== this._avatarGeneration) return;
      if (!urls[fileID]) throw auth.error('storage');
      this.setData({ avatarSrc: urls[fileID], avatarState: '' });
    } catch (error) {
      try { auth.check(snapshot); } catch (ignored) { return; }
      if (!this._profileClosed && generation === this._avatarGeneration) this.setData({ avatarSrc: '', avatarState: '头像加载失败，点此重试' });
    }
  },
  onAvatarError(e) { if (e.currentTarget.dataset.src === this.data.avatarSrc) this.setData({ avatarSrc: '', avatarState: '头像加载失败，点此重试' }); },
  retryAvatar() { if (this._profileDraft && this._profileDraft.avatarUrl && this._profileTarget) return this.saveProfile(this._profileDraft, '头像'); this.onShow(); },
  goProfile() { wx.navigateTo({ url: '/pages/profile-setup/profile-setup' }); },
  goTrash() { wx.navigateTo({ url: '/subpackages/finance/trash/trash' }); },
  goGuide() { wx.navigateTo({ url: '/subpackages/guide/guide' }); },
  showTutorial() {
    tutorial.replay();
  },
  relogin() {
    if (this.data.login.ok || this._loggingIn) return;
    this._loggingIn = true;
    wx.showModal({
      title: '微信登录',
      content: '登录后自动加载当前微信账号已保存的头像和昵称，并恢复你的账本。首次设置需点选微信头像、点击使用微信昵称，不能静默读取；资料仅用于展示账号，可随时修改。',
      confirmText: '同意登录',
      cancelText: '暂不登录',
      success: result => {
        if (!result.confirm) { this._loggingIn = false; auth.cancelLogin(); return; }
        U.toast('正在登录…');
        sync.login({ reconnect: true }).then((openid) => {
          if (openid && auth.isAuthenticated()) {
            U.toast('已登录', 'success');
            const app = getApp();
            if (!app._maybeProfileSetup()) auth.restoreRoute();
            backgroundJobs.kick(0);
          }
          else if (openid) U.toast('已连接，请先处理账号状态');
          else U.toast('登录失败，检查网络后重试');
          this.onShow();
        }).catch(() => { U.toast('登录未完成，请重试'); this.onShow(); })
          .finally(() => { this._loggingIn = false; });
      },
      fail: error => {
        this._loggingIn = false;
        auth.cancelLogin();
        if (error && /cancel/i.test(error.errMsg || '')) return;
        U.toast('登录确认未打开，请重试');
      }
    });
  },

  continueBrowsing() {
    if (this._loggingIn) return;
    auth.cancelLogin();
    wx.switchTab({ url: '/pages/index/index' });
  },

  // Logout revokes this device session without deleting its queued data.
  logout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后隐藏这个账号的账本和头像昵称，原数据不会删除；重新登录原账号即可继续。',
      confirmText: '退出',
      confirmColor: '#c04848',
      success: (r) => {
        if (!r.confirm) return;
        sync.logout();
        this.onShow();
      }
    });
  },

  beginProfileEdit() {
    if (this._profileSaving || this._profileClosed) return;
    this._profileTarget = { session: auth.requireSession(), profileVersion: auth.userCache().version };
  },
  editProfile() {
    if (!this.data.canUse || this._profileSaving) return;
    this.goProfile();
  },
  onNickInput(e) {
    if (this._profileSaving || this._profileClosed || !this._profileTarget) return;
    try { auth.check(this._profileTarget.session); }
    catch (error) { return; }
    this._profileDraft = { nickname: e.detail.value || '' };
    this.setData({ profile: Object.assign({}, this.data.profile, { nickName: this._profileDraft.nickname }), profileInitial: this._profileDraft.nickname.trim().slice(0, 1) || '田' });
  },
  onChooseAvatar(e) {
    if (this._profileSaving || this._profileClosed || !this._profileTarget) return;
    const avatarUrl = e.detail.avatarUrl;
    if (!avatarUrl) return;
    this._avatarGeneration = (this._avatarGeneration || 0) + 1;
    return this.saveProfile({ avatarUrl }, '头像');
  },

  onNickBlur(e) {
    this.setData({ profileFocus: false });
    const nickName = (e.detail.value || '').trim();
    if (this._profileSaving || this._profileClosed || !this._profileTarget) return;
    if (nickName === sync.profile().nickName) return;
    return this.saveProfile({ nickname: nickName }, '昵称');
  },
  async saveProfile(patch, label) {
    if (this._profileSaving || this._profileClosed) return;
    const target = this._profileTarget;
    try {
      auth.check(target.session);
      if (!Number.isSafeInteger(target.profileVersion) || target.profileVersion < 1 || auth.userCache().version !== target.profileVersion) throw Object.assign(new Error('PROFILE_VERSION_CONFLICT'), { code: 'PROFILE_VERSION_CONFLICT' });
    } catch (error) {
      if (error.code === 'PROFILE_VERSION_CONFLICT') U.toast('资料已变化，输入保留，请刷新后核对');
      return;
    }
    this._profileDraft = Object.assign({}, patch);
    if (patch.nickname !== undefined) this.setData({ profile: Object.assign({}, this.data.profile, { nickName: patch.nickname }), profileInitial: patch.nickname.trim().slice(0, 1) || '田' });
    if (patch.avatarUrl) this.setData({ avatarSrc: patch.avatarUrl, avatarState: '' });
    const saving = this._profileSave = { target };
    this._profileSaving = true;
    this.setData({ profileSaving: true });
    try {
      const result = await sync.updateProfile(Object.assign({}, patch, { profileVersion: target.profileVersion }));
      auth.check(target.session);
      if (this._profileClosed || this._profileSave !== saving) return;
      this._profileDraft = null; this._profileTarget = null;
      if (this._profileVisible !== false) { this.onShow(); U.toast(result.cloudStatus === 'unchanged' ? label + '未变更' : label + '已保存', 'success'); }
    } catch (error) {
      try { auth.check(target.session); } catch (changed) { return; }
      if (this._profileClosed || this._profileSave !== saving || this._profileVisible === false) return;
      if (patch.avatarUrl) this.setData({ avatarState: '头像未保存，点此重试' });
      if (error.code === 'PROFILE_VERSION_CONFLICT') U.toast('资料已变化，输入保留，请刷新后核对');
      else if (error.cloudStatus === 'saved') U.toast(label + '已保存，显示失败，请重试加载');
      else U.toast(label + '保存未完成，输入与旧资料保留，请重试');
    } finally {
      if (this._profileSave === saving) { this._profileSave = null; this._profileSaving = false; if (!this._profileClosed) this.setData({ profileSaving: false }); }
    }
  },

  requestDeletion() {
    wx.showModal({
      title: '注销当前账号？',
      content: '申请后进入 15 天处理期，期间可撤销。到期删除账号里的账本、AI 记录、配置和附件；其他设备上已保存的副本需另行清理。',
      confirmText: '申请注销',
      confirmColor: '#c04848',
      success: response => {
        if (!response.confirm) return;
        sync.requestDeletion().then(() => { this.onShow(); U.toast('已进入 15 天处理期'); })
          .catch(error => U.toast(error.message === 'sync_required' ? '还有内容正在保存，请稍后重试' : '申请未完成，请重试'));
      }
    });
  },

  cancelDeletion() {
    sync.cancelDeletion().then(() => { this.onShow(); U.toast('已撤销注销', 'success'); })
      .catch(() => U.toast('撤销未完成，请重试'));
  },

  reactivateAccount() {
    const owner = wx.getStorageSync('guyuji_openid') || '';
    if (!owner) return U.toast('请先连接当前微信');
    wx.showModal({
      title: '重新使用空白账号？',
      content: '将清空这台设备上的旧账号副本，再创建空白账号。此操作不会恢复已删除的账号数据。',
      confirmText: '重新开始',
      confirmColor: '#c04848',
      success: response => {
        if (!response.confirm) return;
        sync.reactivate().then(() => {
          try {
            this.onShow();
            U.toast('已创建空白账号', 'success');
          } catch (error) {
            sync.logout();
            U.toast('旧内容清理失败，请重试');
          }
        }).catch(() => U.toast('创建未完成，请重试'));
      }
    });
  },

  // 消息提醒：一次性订阅，点一次补一类一条额度（天气/灾害预警/任务）
  askSubs() {
    const snapshot = auth.requireSession();
    submsg.ask(null, U.today()).then(r => {
      auth.check(snapshot);
      U.toast(submsg.feedback(r));
      this.onShow();
    }).catch(error => { if (error.code !== 'account_changed') U.toast('请先登录后开启提醒'); });
  },

  about() {
    wx.showModal({
      title: '关于田祖记',
      content: '田祖是古人敬的农神。记下地里每一场雨、每一天活、每一笔钱。\n天气数据来自公开气象服务。\n账本与对话按微信账号保存；网络异常时内容仍会保留。',
      confirmText: '隐私政策',
      cancelText: '关闭',
      success: response => { if (response.confirm) wx.navigateTo({ url: '/subpackages/legal/privacy' }); }
    });
  },
  onShareAppMessage() { return { title: '田祖记 · 种地记账本，比纸本好用', path: '/pages/index/index' }; }
});

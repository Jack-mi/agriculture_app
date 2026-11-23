// 我的：只放「账号 / 数据同步 / 分享 / 关于」。
// 报表/欠款在「账本」，库存在「地块」；预算、账户等复杂能力留在独立页面与 AI。
const store = require('../../utils/store.js');
const U = require('../../utils/util.js');
const sync = require('../../utils/sync.js');
const submsg = require('../../utils/submsg.js');
const dataStatus = require('../../utils/data-status.js');
const chatlog = require('../../utils/chatlog.js');
const activity = require('../../utils/activity.js');
const auth = require('../../utils/auth.js');

// 上次同步距今多久（给人看的粗粒度，够用就行）
function ago(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  return U.dt(ts);
}

// 原生 ActionSheet 最多 6 项，每页放 5 份数据和一个「更多」。
function pickSource(items, onPick) {
  const pick = offset => {
    const page = items.slice(offset, offset + 5);
    wx.showActionSheet({
      itemList: page.map(source => source.key + '：' + source.plots + ' 个地块、' + source.costs + ' 笔账').concat(offset + 5 < items.length ? ['更多本机数据'] : []),
      success: result => {
        if (result.tapIndex === page.length && offset + 5 < items.length) return pick(offset + 5);
        const source = items[offset + result.tapIndex];
        if (source) onPick(source);
      }
    });
  };
  pick(0);
}

Page({
  data: { sync: { state: '', ok: false }, profile: { nickName: '', avatarUrl: '' }, profileSaving: false, profileFocus: false, profileInitial: '田', avatarSrc: '', avatarState: '', login: { state: '', ok: false }, accountLifecycle: { status: 'active' }, isGuest: true, sessionChecking: false, subState: '', subHint: '', claimHint: '无', claimBadge: '', deletionHint: '', localPreview: null, localSources: [], syncing: false },

  onShow() {
    this._profileClosed = false;
    this._profileVisible = true;
    if (this._profileTarget) {
      try { auth.check(this._profileTarget.session); }
      catch (error) { this._profileTarget = null; this._profileDraft = null; this._profileSave = null; this._profileSaving = false; }
    }
    if (!this._unsubscribeAuth) this._unsubscribeAuth = auth.subscribe(() => this.onShow());
    const gd = (getApp() || {}).globalData || {};
    const details = sync.status();
    const syncedAt = details.syncedAt || 0;
    const online = gd.online !== false;
    // 说人话：数据本来就在云上，这里报的是「同步状态」，不是一个要打开的开关
    const conversation = typeof chatlog.status === 'function' ? chatlog.status() : {};
    const events = activity.status();
    const session = auth.state();
    if (!auth.isAuthenticated()) this.setData({ localPreview: null, memoryRows: [], memoryOpen: false, commandConflictRows: [] });
    const storageError = details.storageError || !!wx.getStorageSync('guyuji_storage_err');
    const subscriptions = sync.subscriptionStatus();
    const display = dataStatus.describe({ ...details, enabled: details.enabled, loggedIn: auth.isAuthenticated(), online: session.online, storageError, chatPending: conversation.pending, chatError: conversation.error, activityPending: events.pending, activityError: events.error, subscriptionPending: subscriptions.pending });
    const ok = display.ok && !details.commandConflicts;
    const state = details.commandConflicts ? details.commandConflicts + ' 项操作冲突，原记录与回执保留' : display.state + (ok && syncedAt ? ' · ' + ago(syncedAt) : '');
    if (session.status === 'logged_out') this._loggingIn = false;
    const accountLifecycle = ['closing', 'deleted'].includes(session.status) ? sync.accountState() : { status: 'active' };
    const login = !gd.cloudEnv ? { state: '未连接云端', ok: false }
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
    const localSources = canUse ? store.localSources() : [];
    const localPendingCount = localSources.reduce((total, source) => total + ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory'].reduce((count, key) => count + (Number(source[key]) || 0), 0), 0);
    const profile = Object.assign({}, sync.profile(), this._profileDraft && this._profileDraft.nickname !== undefined ? { nickName: this._profileDraft.nickname } : {});
    const deletionHint = accountLifecycle.deletionScheduledAt ? U.dt(accountLifecycle.deletionScheduledAt) + ' 到期；在此之前可撤销' : '处理期内可撤销，到期后云端数据将永久删除';
    this.setData({
      sync: { state, ok }, login, accountLifecycle, profile, profileInitial: (profile.nickName || '').trim().slice(0, 1) || '田', profileSaving: !!this._profileSaving, subState, subHint, canUse,
      isGuest: !login.ok && accountLifecycle.status === 'active' && session.status !== 'checking', sessionChecking: session.status === 'checking',
      claimHint: canUse ? '无' : '登录后核对', claimBadge: canUse && localPendingCount ? localPendingCount + ' 条待认领' : '', deletionHint, localSources
    });
    const avatarGeneration = this._avatarGeneration = (this._avatarGeneration || 0) + 1;
    const avatar = this._profileDraft && this._profileDraft.avatarUrl || this.data.profile.avatarUrl;
    this.setData({ avatarSrc: avatar && !avatar.startsWith('cloud://') ? avatar : '', avatarState: this._profileDraft && this._profileDraft.avatarUrl && !this._profileSaving ? '头像未保存，点此重试' : avatar && avatar.startsWith('cloud://') ? '头像加载中' : '' });
    if (avatar && avatar.startsWith('cloud://') && auth.isAuthenticated()) this.loadAvatar(avatar, avatarGeneration);
    if (!login.ok && auth.consumeLoginRequest()) this.relogin();
  },

  onHide() { this._profileVisible = false; this._avatarGeneration++; },
  onUnload() { this._profileClosed = true; this._profileVisible = false; this._profileSave = null; this._profileSaving = false; this._profileTarget = null; this._profileDraft = null; this._avatarGeneration++; if (this._unsubscribeAuth) this._unsubscribeAuth(); },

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
  goAdvisorSettings() { wx.navigateTo({ url: '/pages/advisor-settings/advisor-settings' }); },
  goProfile() { wx.navigateTo({ url: '/pages/profile-setup/profile-setup' }); },
  goTrash() { wx.navigateTo({ url: '/pages/trash/trash' }); },
  goGuide() { wx.navigateTo({ url: '/pages/guide/guide' }); },
  showTutorial() {
    getApp().globalData.tutorialReplay = true;
    wx.switchTab({ url: '/pages/index/index' });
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
            sync.syncAll().catch(() => U.toast('同步未完成，数据已保留'));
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
      content: '退出后隐藏这个账号的本机账本和头像昵称，原数据与待上传记录不会删除；重新登录原账号即可继续。',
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
      if (this._profileVisible !== false) { this.onShow(); U.toast(result.cloudStatus === 'unchanged' ? label + '未变更' : label + '已存云端和本机', 'success'); }
    } catch (error) {
      try { auth.check(target.session); } catch (changed) { return; }
      if (this._profileClosed || this._profileSave !== saving || this._profileVisible === false) return;
      if (patch.avatarUrl) this.setData({ avatarState: '头像未保存，点此重试' });
      if (error.code === 'PROFILE_VERSION_CONFLICT') U.toast('资料已变化，输入保留，请刷新后核对');
      else if (error.cloudStatus === 'saved') U.toast('云端已保存，本机回读失败，请重试加载');
      else U.toast(label + '保存未完成，输入与旧资料保留，请重试');
    } finally {
      if (this._profileSave === saving) { this._profileSave = null; this._profileSaving = false; if (!this._profileClosed) this.setData({ profileSaving: false }); }
    }
  },

  syncNow() {
    if (this.data.syncing) return;
    const snapshot = auth.requireSession();
    if (!sync.status().enabled) return wx.showModal({ title: '没连云端', content: '数据现在只存在这台手机上。', showCancel: false });
    if (!auth.state().online) return U.toast('当前没网，联网后会自动同步');
    U.toast('正在同步…');
    if (sync.status().commandConflicts) return this.reviewCommandConflicts();
    if (sync.status().conflicts && typeof sync.conflicts === 'function') return this.resolveSyncConflict();
    this.setData({ syncing: true });
    sync.retryDead();
    sync.syncAll()
      .then(() => {
        auth.check(snapshot);
        this.onShow();
        if (this.data.sync.ok) U.toast('同步完成', 'success');
        else U.toast('还有数据未同步，请查看状态');
      })
      .catch(error => { if (['account_changed', 'noauth'].includes(error.code)) return; U.toast('同步失败，数据已保留，请查看状态'); })
      .finally(() => { this.setData({ syncing: false }); });
  },
  reviewCommandConflicts() {
    const pending = store.business.pending().filter(entry => entry.status === 'conflict');
    this.setData({ commandConflictRows: pending.map(entry => ({ id: entry.command.commandId })) });
    U.toast('冲突原件保留；先核对记录，不自动重放');
    return sync.pull().then(() => this.resolveSyncConflict()).catch(() => U.toast('最新云记录未拉全，原版本保留，请重试'));
  },

  reviewLocalData(e) {
    if (this.data.canUse === false) return U.toast(this.data.isGuest ? '请先登录，再确认数据归属' : this.data.login.state);
    const owner = wx.getStorageSync('guyuji_openid') || '';
    if (!owner) return U.toast('请先登录，再确认数据归属');
    const sources = store.localSources();
    if (!sources.length) return U.toast('没有待认领的本机数据');
    const key = e && e.currentTarget && e.currentTarget.dataset.key;
    if (key) return this.openSource(sources.find(source => source.key === key));
    if (sources.length > 1) return pickSource(sources, source => this.openSource(source));
    this.openSource(sources[0]);
  },

  openSource(source) {
    if (!source) return;
    const original = store.readLocalSource(source.key);
    const labels = { plots: '地块', seasons: '种植季', costs: '账目', logs: '农事', tasks: '任务', memory: '参谋记忆' };
    const rows = [];
    Object.keys(labels).forEach(col => (original[col] || []).forEach(record => rows.push({
      key: col + ':' + record.id, label: labels[col], id: record.id,
      title: record.name || record.title || record.note || record.text || record.crop || record.id,
      detail: (record.date || record.sowDate || '') + (record.amount !== undefined ? ' · ¥' + U.money(record.amount) : '') + (record.plotId ? ' · 地块 ' + record.plotId : '') + (record.seasonId ? ' · 种植季 ' + record.seasonId : ''),
      attachment: (record.attachments || []).map(item => item.localPath ? '本机附件待验证' : item.fileID ? '旧云附件需确认归属' : '附件缺失').join('、'),
      deleted: !!record.deletedAt
    })));
    this.setData({ localPreview: { source, rows } });
  },
  closeSource() { this.setData({ localPreview: null }); },
  reviewSelectedSource() { if (this.data.localPreview) this.reviewSource(this.data.localPreview.source); },

  reviewSource(source) {
    const owner = auth.requireSession().openid;
    wx.showModal({
      title: '如何处理本机旧数据',
      content: '发现 ' + source.plots + ' 个地块、' + source.costs + ' 笔账、' + source.logs + ' 条农事记录。默认仅保留在本机、不上传；确认属于当前微信后可安全合并，同名编号冲突逐项核对。',
      confirmText: '核对归属',
      confirmColor: '#c04848',
      cancelText: '本机保留',
      success: response => {
        if (!response.confirm && !response.cancel) return;
        if (response.cancel) {
          try { store.keepLocal(owner, source.key); this.closeSource(); this.onShow(); U.toast('旧数据已在本机保留'); }
          catch (error) { U.toast('处理未完成，原数据未动'); }
          return;
        }
        wx.showModal({
          title: '确认并入当前微信？',
          content: '核对后选中的旧数据将并入当前微信账号。若数据不属于你，请返回并保留本机副本。',
          confirmText: '确认并入',
          confirmColor: '#c04848',
          cancelText: '再想想',
          success: second => {
            if (!second.confirm) return;
        try {
          this.mergeSource(source.key, owner);
        } catch (error) {
          if (error.message === 'local_import_conflict') wx.showModal({ title: '两份数据都已保留', content: '当前账号已有本机数据，不能直接覆盖。请先分开存并分别核对；旧数据不会删除，也不会自动上传。', showCancel: false });
          else U.toast('确认未完成，原数据未动，请重试');
        }
          }
        });
      }
    });
  },

  async mergeSource(key, owner) {
    const snapshot = auth.requireSession();
    try {
      const result = await sync.syncAll();
      auth.check(snapshot);
      if (!result.ok) return U.toast('请先完成当前账号同步，再核对合并');
      const preview = store.previewLocalSource(key, owner), choices = {};
      for (const conflict of preview.conflicts) {
        const choice = await new Promise(resolve => wx.showActionSheet({
          alertText: (conflict.reason === 'duplicate' ? '疑似重复' : '版本差异') + ' ' + conflict.col + ' / ' + conflict.id + '\n当前：' + JSON.stringify(conflict.current).slice(0, 160) + '\n旧数据：' + JSON.stringify(conflict.source).slice(0, 160),
          itemList: conflict.reason === 'duplicate' ? ['保留当前，不重复新增', '确认新增旧记录'] : ['保留当前账号版本', '使用旧数据版本'], success: value => resolve(value.tapIndex === 0 ? 'current' : 'source'), fail: () => resolve(null)
        }));
        auth.check(snapshot);
        if (!choice) return U.toast('已取消，原数据未动');
        choices[conflict.key] = choice;
      }
      const confirmed = await new Promise(resolve => wx.showModal({ title: '确认安全合并', content: preview.rows.length + ' 项差异，' + preview.conflicts.length + ' 项冲突已核对。合并后等待上传，旧副本和合并前账号副本保留。', success: value => resolve(value.confirm), fail: () => resolve(false) }));
      auth.check(snapshot);
      if (!confirmed) return;
      store.mergeLocalSource(preview, choices);
      this.closeSource(); this.onShow();
      const synced = await sync.syncAll(); auth.check(snapshot);
      this.onShow(); U.toast(synced.ok ? '已并入并同步，原副本保留' : '已存当前账号，仍有数据待同步');
    } catch (error) {
      if (['account_changed', 'noauth'].includes(error.code)) return;
      const messages = { local_source_changed: '数据已变化，请重新核对', local_import_reference: '记录关联不完整，请核对地块、种植季和农事', local_attachment_unavailable: '旧云附件没有本机原件，暂不能安全并入' };
      U.toast(messages[error.message] || '处理未完成，请查看账号及同步状态；原副本保留');
    }
  },

  requestDeletion() {
    wx.showModal({
      title: '注销当前账号？',
      content: '申请后进入 15 天处理期，期间可撤销。到期删除云端账本、AI 记录、配置和附件；各手机本机缓存不会自动消失。',
      confirmText: '申请注销',
      confirmColor: '#c04848',
      success: response => {
        if (!response.confirm) return;
        sync.requestDeletion().then(() => { this.onShow(); U.toast('已进入 15 天处理期'); })
          .catch(error => U.toast(error.message === 'sync_required' ? '请先完成数据同步再注销' : '申请未完成，请重试'));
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
      content: '将清空本机旧账号副本，再创建空白账号。此操作不会恢复已删除的云端数据。',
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
            U.toast('本机清理失败，已暂停同步，请重试');
          }
        }).catch(() => U.toast('创建未完成，请重试'));
      }
    });
  },

  resolveSyncConflict() {
    const item = sync.conflicts().find(conflict => !conflict.resolvedAt);
    if (!item) return;
    function summary(record) {
      if (!record) return '已删除';
      if (record.name || record.title) return String(record.name || record.title).slice(0, 80);
      if (record.amount !== undefined) return '金额 ¥' + U.money(record.amount) + (record.note ? ' · ' + String(record.note).slice(0, 40) : '');
      if (item.col === 'tags') return '账户、库存及记账设置';
      return String(record.text || record.date || '保存的数据').slice(0, 80);
    }
    wx.showActionSheet({
      alertText: '本机：' + summary(item.local) + '\n云端：' + summary(item.remote) + '\n两份原始版本已保留',
      itemList: ['保留本机版本', '使用云端版本'],
      success: response => {
        if (response.tapIndex !== 0 && response.tapIndex !== 1) return;
        try { sync.resolveConflict(item.key, response.tapIndex === 0 ? 'local' : 'remote'); }
        catch (error) { return U.toast(error.message || '核对未完成，原版本保留'); }
        this.onShow();
        this.syncNow();
      }
    });
  },

  // 记账设置：压成一行，点进去才是 类型管理 / 记账键盘 / 回收站（用户要求）
  goLedgerSettings() { wx.navigateTo({ url: '/pages/ledger-settings/ledger-settings' }); },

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
      content: '田祖是古人敬的农神。记下地里每一场雨、每一天活、每一笔钱。\n天气数据来自公开气象服务。\n账本与对话按微信账号保存；同步失败时先留在本机。',
      showCancel: false
    });
  },
  dataPrivacy() {
    wx.showModal({ title: '数据与隐私', content: '账本、地块、农事和参谋问答按微信账号隔离保存，用于跨设备恢复。参谋记录不保存原始语音或内部推理全文。使用记录包括操作类型、记录编号、状态和时间；错误诊断另记错误码、出错环节、代码位置和版本，不收集问答、账目、录音或密钥原文。诊断按14天窗口查询并在后续上传时清理过期项，长期不活跃账号由管理员清理。微信实时日志按平台规则保留。\n对话页可删除会话。加密备份按保留期清除，同步未完成时不要清缓存。', confirmText: '知道了', cancelText: '删除记录', success: response => {
      if (response.cancel) this.deleteActivity();
    } });
  },
  deleteActivity() {
    wx.showModal({ title: '删除使用记录', content: '删除此账号截至现在的操作类型、时间与错误诊断，不影响账本或参谋问答。微信实时日志按平台规则保留，无法通过此按钮删除；加密备份在保留期到期后清除。', confirmText: '删除', confirmColor: '#c04848', success: response => {
      if (!response.confirm) return;
      activity.deleteAll().then(() => { this.onShow(); U.toast('使用记录已删除', 'success'); }).catch(() => U.toast('删除失败，请联网后重试'));
    } });
  },
  onShareAppMessage() { return { title: '田祖记 · 种地记账本，比纸本好用', path: '/pages/index/index' }; }
});

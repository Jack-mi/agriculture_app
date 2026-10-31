// 我的：只放「账号 / 数据同步 / 分享 / 关于」。
// 记账相关的入口（报表/欠款/库存/预算/账户/资产负债/类型/周期账/键盘/回收站）都在「账本」页。
const store = require('../../utils/store.js');
const U = require('../../utils/util.js');
const sync = require('../../utils/sync.js');
const submsg = require('../../utils/submsg.js');
const dataStatus = require('../../utils/data-status.js');
const chatlog = require('../../utils/chatlog.js');
const activity = require('../../utils/activity.js');

// 上次同步距今多久（给人看的粗粒度，够用就行）
function ago(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  return U.dt(ts);
}

Page({
  data: { sync: { state: '', ok: false }, profile: { nickName: '', avatarUrl: '' }, login: { state: '', ok: false }, accountLifecycle: { status: 'active' }, subState: '' },

  onShow() {
    const gd = (getApp() || {}).globalData || {};
    const details = sync.status();
    const syncedAt = details.syncedAt || 0;
    const online = gd.online !== false;
    // 说人话：数据本来就在云上，这里报的是「同步状态」，不是一个要打开的开关
    const conversation = typeof chatlog.status === 'function' ? chatlog.status() : {};
    const events = activity.status();
    const display = dataStatus.describe({ ...details, pending: details.pending === undefined ? store.outbox().length : details.pending, enabled: !!gd.cloudEnv, loggedIn: !!wx.getStorageSync('guyuji_openid'), online, storageError: !!wx.getStorageSync('guyuji_storage_err'), chatPending: conversation.pending, chatError: conversation.error, activityPending: events.pending, activityError: events.error });
    const ok = display.ok;
    const state = display.state + (ok && syncedAt ? ' · ' + ago(syncedAt) : '');
    const openid = wx.getStorageSync('guyuji_openid');
    const accountLifecycle = sync.accountState();
    const login = !gd.cloudEnv ? { state: '未连接云端', ok: false }
      : sync.manuallyLoggedOut() ? { state: '本机已退出，点我重新连接', ok: false }
      : accountLifecycle.status === 'deleted' ? { state: '账号已注销', ok: false }
      : accountLifecycle.status === 'closing' ? { state: '注销处理中，可撤销', ok: true }
      : openid ? { state: '微信已登录', ok: true }
      : { state: '未登录，点我重新登录', ok: false };
    const sb = submsg.credits();
    const subState = '剩 ' + (sb.weather || 0) + ' 条天气 · ' + (sb.alert || 0) + ' 条预警 · ' + (sb.task || 0) + ' 条任务提醒';
    this.setData({
      sync: { state, ok }, login, accountLifecycle, profile: sync.profile(), subState, localSources: store.localSources()
    });
    // 首次进「我的」且还没设过头像昵称：一次性引导（各点一下就用微信的）
    const p = this.data.profile;
    if (!p.nickName && !p.avatarUrl && !wx.getStorageSync('guyuji_profile_guide')) {
      wx.setStorageSync('guyuji_profile_guide', 1);
      wx.showModal({
        title: '设置头像昵称',
        content: '点上面的头像选微信头像，点昵称用微信昵称，各点一下就好。',
        showCancel: false,
        confirmText: '知道了'
      });
    }
  },

  relogin() {
    if (this.data.login.ok) return;
    U.toast('正在登录…');
    sync.login({ reconnect: true }).then((openid) => {
      if (openid) { U.toast('已登录', 'success'); sync.pull().then(() => sync.flush()).catch(() => U.toast('同步未完成，数据已保留')); }
      else U.toast('登录失败，检查网络后重试');
      this.onShow();
    }).catch(() => { U.toast('登录未完成，请重试'); this.onShow(); });
  },

  // 退出登录：微信不允许真的登出 openid，这里清掉本机头像昵称和登录态缓存，
  // 回到「未登录」展示态；账本数据仍在云端 users 账号下，下次启动自动重新登录。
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

  onChooseAvatar(e) {
    const avatarUrl = e.detail.avatarUrl;
    const owner = wx.getStorageSync('guyuji_openid') || '';
    sync.updateProfile({ avatarUrl }).then(() => { if (wx.getStorageSync('guyuji_openid') === owner) { this.onShow(); U.toast('头像已保存', 'success'); } })
      .catch(() => { if (wx.getStorageSync('guyuji_openid') === owner) U.toast('头像保存未完成，请重试'); });
  },

  onNickBlur(e) {
    const nickName = (e.detail.value || '').trim();
    if (nickName === this.data.profile.nickName) return;
    const owner = wx.getStorageSync('guyuji_openid') || '';
    sync.updateProfile({ nickName }).then(() => { if (wx.getStorageSync('guyuji_openid') === owner) { this.onShow(); U.toast('昵称已保存', 'success'); } })
      .catch(() => { if (wx.getStorageSync('guyuji_openid') === owner) U.toast('昵称保存未完成，请重试'); });
  },

  syncNow() {
    const gd = (getApp() || {}).globalData || {};
    if (!gd.cloudEnv) return wx.showModal({ title: '没连云端', content: '数据现在只存在这台手机上。', showCancel: false });
    if (gd.online === false) return U.toast('当前没网，联网后会自动同步');
    if (sync.status().ownershipPending) return this.reviewLocalData();
    U.toast('正在同步…');
    if (sync.status().conflicts && typeof sync.conflicts === 'function') return this.resolveSyncConflict();
    sync.retryDead();
    sync.login().then(openid => {
      if (!openid) throw new Error('login_failed');
      if (sync.status().ownershipPending) throw new Error('local_owner_required');
      return sync.pull();
    }).then(() => sync.flush()).then(() => Promise.all([typeof chatlog.flush === 'function' ? chatlog.flush() : Promise.resolve(), activity.flush()]))
      .then(() => {
        this.onShow();
        if (this.data.sync.ok) U.toast('同步完成', 'success');
        else U.toast('还有数据未同步，请查看状态');
      })
      .catch(error => { if (error.message === 'local_owner_required') this.reviewLocalData(); else U.toast('同步失败，联网后会自动重试'); });
  },

  reviewLocalData() {
    const owner = wx.getStorageSync('guyuji_openid') || '';
    if (!owner) return U.toast('请先登录，再确认数据归属');
    const source = store.localSources()[0];
    if (!source) return this.onShow();
    wx.showModal({
      title: '如何处理本机旧数据',
      content: '发现 ' + source.plots + ' 个地块、' + source.costs + ' 笔账、' + source.logs + ' 条农事记录。默认创建独立空间，不上传；只有明确核对属于当前微信后才并入。',
      confirmText: '并入当前微信',
      confirmColor: '#c04848',
      cancelText: '创建独立空间',
      success: response => {
        if (!response.confirm && !response.cancel) return;
        if (response.cancel) {
          try { store.keepLocal(owner); this.onShow(); U.toast('旧数据已单独保留'); }
          catch (error) { U.toast('处理未完成，原数据未动'); }
          return;
        }
        wx.showModal({
          title: '确认并入当前微信？',
          content: '这些旧数据将上传到当前微信账号。若数据不属于你，请返回并选择独立空间。',
          confirmText: '确认并入',
          confirmColor: '#c04848',
          cancelText: '再想想',
          success: second => {
            if (!second.confirm) return;
        try {
          store.claimLocal(source.key, owner, source.version);
          this.onShow();
          U.toast('归属已确认，原副本保留');
        } catch (error) {
          if (error.message === 'local_import_conflict') wx.showModal({ title: '两份数据都已保留', content: '当前账号已有本机数据，不能直接覆盖。请先分开存并分别核对；旧数据不会删除，也不会自动上传。', showCancel: false });
          else U.toast('确认未完成，原数据未动，请重试');
        }
          }
        });
      }
    });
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
      confirmText: '清空并重新开始',
      confirmColor: '#c04848',
      success: response => {
        if (!response.confirm) return;
        sync.reactivate().then(() => {
          try {
            store.discardAccount(owner);
            ['guyuji_chat_v2_' + owner, 'guyuji_activity_pending_v2_' + owner, 'guyuji_activity_status_v2_' + owner, 'guyuji_profile', 'guyuji_subs'].forEach(key => wx.removeStorageSync(key));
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
        sync.resolveConflict(item.key, response.tapIndex === 0 ? 'local' : 'remote');
        this.onShow();
        this.syncNow();
      }
    });
  },

  // 记账设置：压成一行，点进去才是 类型管理 / 记账键盘 / 回收站（用户要求）
  goLedgerSettings() { wx.navigateTo({ url: '/pages/ledger-settings/ledger-settings' }); },

  // 消息提醒：一次性订阅，点一次补一类一条额度（天气/灾害预警/任务）
  askSubs() {
    submsg.ask(null, U.today()).then(r => {
      if (r.accepted.length) U.toast('已开启，到点会推微信通知');
      else U.toast('没开也没关系，首页随时能再开');
      this.onShow();
    });
  },

  about() {
    wx.showModal({
      title: '关于田祖记',
      content: '田祖是古人敬的农神。记下地里每一场雨、每一天活、每一笔钱。\n天气数据来自 Open-Meteo 开源天气。\n账本与对话按微信账号保存；同步失败时先留在本机。',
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

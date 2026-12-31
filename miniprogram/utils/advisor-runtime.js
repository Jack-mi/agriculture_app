// 跟参谋说：农户与参谋的日常沟通（LUI）
// 对象：任务（新建 / 调整 / 删除 / 完成）+ 地块（问建议→转任务、语音记事、语音记账、校准、查询）+ 记住 / 忘掉
// 进入时可带上下文：?taskId=…（带上这条任务）或 ?seasonId=…（带上这块地）
// 语音：微信同声传译插件（WechatSI）。未在 app.json 配置插件时自动降级为打字输入
const chat = require('./chat.js');
const store = require('./store.js');
const advisor = require('./advisor.js');
const C = require('./const.js');
const md = require('./md.js');
const chatlog = require('./chatlog.js');
const { parseTrace } = require('./trace.js');
const voiceCorrect = require('./voice-correct.js');
const voiceConsent = require('./voice-consent.js');
const homeSessions = require('./home-sessions.js');
const _rawHub = require('./advisor-hub.js') || {};
const advisorHub = Object.assign({
  MAIN_THREAD_KEY: 'global_advisor_stream',
  activeThreadKey: () => 'global_advisor_stream',
  setActiveThread() {}, startNewThread: () => 'global_advisor_stream',
  getRunningTask: () => null, startTask() {}, updateTaskProgress() {},
  finishTask() {}, markTaskSeen() {}, dismissTask() {},
  openFullStream() {}, consumeFocusTarget: () => null,
  notifyDataChanged() {}, subscribe: () => () => {},
  normalizeScene: (s, p) => s || (p === 'ledger' ? 'ledger' : p === 'plots' ? 'plots' : p === 'mine' ? 'mine' : 'home'),
  originSceneLabel: s => ({ home: '在参谋说的', plots: '在地块说的', ledger: '在账本说的', mine: '在我的说的' }[s] || '在参谋说的')
}, _rawHub);
const _rawWidgets = require('./advisor-widgets.js') || {};
const advisorWidgets = Object.assign({ buildSettlementCard: () => null, settlementItemView: () => ({}) }, _rawWidgets);
const activity = require('./activity.js');
const auth = require('./auth.js');
const entry = require('./advisor-entry.js');
const sync = require('./sync.js');
const sample = require('./guest-sample.js');
const U = require('./util.js');

let si = null;
try { si = requirePlugin('WechatSI'); } catch (e) { si = null; }
let guestDrafts = {};
let guestGeneration;

const COLLECT_COPY = {
  plot: { from: '新增地块', title: '先给我这几样', desc: '名称和亩数就够了，位置和边界可以稍后补。', cta: '让参谋拟好' },
  log: { from: '记农活', title: '今天干了啥？', desc: '选地块、点农事；只有施肥打药才要填用量。', cta: '记下今天农活' },
  cost: { from: '记账', title: '说清这一笔', desc: '填好金额和花在哪了就行。', cta: '记上这笔账' },
  photo: { from: '拍照识别', title: '你想拍什么？点一下就行', desc: '', cta: '' },
  ask: { from: '问参谋', title: '想问点啥？点一下就行', desc: '', cta: '' }
};
const COLLECT_ACTS = ['施肥', '打药', '浇水', '除草', '巡田', '机械作业', '其他'];
const COLLECT_SHORT = { agri: '农资', mach: '机械', trans: '运输', labor: '雇工', asset: '固定资产', grain: '卖粮', subsidy: '补贴', rent: '租金', service: '农机', insure: '保险', inother: '其他' };

const definition = {
  data: { head: null, msgs: [], typing: false, text: '', recording: false, voiceCanceling: false, hasVoice: !!si, scrollTo: '', chips: [], sending: false, hasMore: false, keyboardHeight: 0, voiceReview: false, voiceConsentOpen: false, voiceConsentChecked: false, attachMenuOpen: false, pendingAttachment: null, expanded: false, historyOpen: false, threadList: [], guest: false, scopeOpen: false, scopeOptions: [], homeCollect: '', collect: null, collectError: '', collectTitle: '', collectDesc: '', collectFrom: '', collectCta: '', collectPlots: [], collectPlotIndex: 0, collectActs: [], collectCats: [], collectNeedMaterial: false, collectToday: '', collectDateLabel: '', collectPulse: false, homeWorkspaceActive: false, homeSessionTitle: '', photoScenes: [], askOptions: [], mode: '', page: 'chat', sheetOpen: false, dockSheetSnap: 'closed', dockSheetState: { open: false, snap: 'closed', winH: 812, seq: 0 }, dockBodyAtTop: true, dockMoreOpen: false, dockIntents: [], dockSheetTitle: '参谋回答', dockMsgs: [], pendingSettle: null, homeInsight: null },

  _dockWindowHeight() {
    try {
      if (typeof wx !== 'undefined' && typeof wx.getWindowInfo === 'function') {
        const info = wx.getWindowInfo();
        if (info && info.windowHeight > 320) return info.windowHeight;
      }
      if (typeof wx !== 'undefined' && typeof wx.getSystemInfoSync === 'function') {
        const sys = wx.getSystemInfoSync();
        if (sys && sys.windowHeight > 320) return sys.windowHeight;
      }
    } catch (ignored) {}
    return 812;
  },
  _setDockSheet(open, snap, opts) {
    const isOpen = !!open;
    const targetSnap = isOpen ? (snap === 'tall' ? 'tall' : 'half') : 'closed';
    const seq = ((this.data.dockSheetState && this.data.dockSheetState.seq) || 0) + 1;
    const patch = {
      sheetOpen: isOpen,
      dockSheetSnap: targetSnap,
      dockBodyAtTop: true,
      dockSheetState: {
        open: isOpen,
        snap: targetSnap,
        winH: this._dockWindowHeight(),
        seq
      }
    };
    if (opts && opts.dockMoreOpen !== undefined) patch.dockMoreOpen = opts.dockMoreOpen;
    if (opts && opts.extra && typeof opts.extra === 'object') Object.assign(patch, opts.extra);
    this.setData(patch);
    if (isOpen) this._syncDockView(this.data.msgs);
  },
  onDockSheetGestureEnd(detail) {
    const isOpen = !!(detail && detail.open);
    const snap = isOpen ? (detail && detail.snap === 'tall' ? 'tall' : 'half') : 'closed';
    const prevSeq = (this.data.dockSheetState && this.data.dockSheetState.seq) || 0;
    this.setData({
      sheetOpen: isOpen,
      dockSheetSnap: snap,
      dockBodyAtTop: true,
      dockMoreOpen: false,
      dockSheetState: {
        open: isOpen,
        snap,
        winH: this._dockWindowHeight(),
        seq: prevSeq,
        fromGesture: true
      }
    });
    if (isOpen) this._syncDockView(this.data.msgs);
  },
  onDockBodyScroll(e) {
    const atTop = !(e && e.detail && e.detail.scrollTop > 4);
    if (atTop !== this.data.dockBodyAtTop) {
      this.setData({ dockBodyAtTop: atTop });
    }
  },
  _responseCtxFor(reqId, record) {
    const base = this.ctx || {};
    if (!base.homeConversation) return base;
    const msgs = Array.isArray(this.data && this.data.msgs) ? this.data.msgs : [];
    const userMsg = reqId ? msgs.find(m => m && m.role === 'me' && m.reqId === reqId) : null;
    const running = typeof advisorHub.getRunningTask === 'function' ? advisorHub.getRunningTask() : null;
    const taskScene = (running && (!reqId || running.reqId === reqId)) ? running.originScene : '';
    const recordScene = (record && (record.originScene || (record.context && record.context.originScene))) || '';
    const scene = (userMsg && userMsg.originScene) || recordScene || taskScene || '';
    if (['plots', 'ledger', 'mine'].includes(scene)) {
      return Object.assign({}, base, { homeConversation: false });
    }
    return base;
  },

  _formatMsgTime(ts) {
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const d = new Date(ts);
    const pad = n => (n < 10 ? '0' + n : '' + n);
    const today = U.today();
    const day = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (day === today) return '今天 ' + hm;
    if (day === U.addDays(today, -1)) return '昨天 ' + hm;
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
  },
  _buildDockIntents(page) {
    const p = page || this.data.page || 'chat';
    if (p === 'ledger') return ['全部在种季哪些记录的结款情况需要核对', '算算每亩花了多少钱'];
    if (p === 'mine') return ['这一季一共花了多少钱', '还有谁没结清'];
    if (p === 'plots') {
      const plots = auth.isAuthenticated() ? store.plots.all().filter(item => !item.deletedAt) : [];
      const first = (plots[0] && plots[0].name) || '东地';
      return [first + '今天打了药帮我记一下', first + '现在该怎么管', '最近需不需要浇水'];
    }
    return ['核对本季未结款', '今天适合下地干啥', '算算每亩花多少'];
  },
  _syncDockView(msgs) {
    const list = Array.isArray(msgs) ? msgs : (this.data.msgs || []);
    if (this.data.mode !== 'dock') return;
    let lastMeIdx = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].role === 'me') { lastMeIdx = i; break; }
    }
    const dockMsgs = lastMeIdx >= 0 ? list.slice(lastMeIdx) : list.slice(-2);
    const lastQ = lastMeIdx >= 0 ? list[lastMeIdx].text : '';
    const dockSheetTitle = homeSessions.cleanTitle(lastQ || '参谋回答', this.ctx && this.ctx.sessionIntent || 'ask');
    this.setData({ dockMsgs, dockSheetTitle });
  },
  _decorateMessages(list) {
    const settledIds = this._settledViaCard ? Array.from(this._settledViaCard) : [];
    const userByReq = new Map();
    (list || []).forEach(m => {
      if (m && m.role === 'me' && m.reqId) userByReq.set(m.reqId, m.text || '');
    });
    return (list || []).map((m, idx) => {
      if (!m) return m;
      const originScene = m.originScene || (m.role === 'me' ? advisorHub.normalizeScene(this.ctx && this.ctx.originScene, this.ctx && this.ctx.sourcePage) : '');
      const originLabel = originScene ? advisorHub.originSceneLabel(originScene) : '';
      const timeText = this._formatMsgTime(m.at);
      const showSceneDivider = m.role === 'me' && !m.sample && (this.data.mode === 'stream' || this.embedded) && !!originLabel;
      const settlementCard = (!this.data.guest && m.role === 'ai' && m.status === 'succeeded')
        ? advisorWidgets.buildSettlementCard(m, store, { userQuestion: userByReq.get(m.reqId) || '', settledIds, plotId: this.ctx && this.ctx.plotId || '' })
        : null;
      return Object.assign({}, m, {
        originScene,
        originLabel,
        timeText,
        showSceneDivider,
        settlementCard
      });
    });
  },
  refreshWidgets() {
    if (!this.data || !Array.isArray(this.data.msgs)) return;
    const msgs = this._decorateMessages(this.data.msgs);
    this.setData({ msgs });
    this._syncDockView(msgs);
  },
  openDockSheet(opts) {
    opts = opts || {};
    if (opts.contextOverride && typeof opts.contextOverride === 'object') {
      this.ctx = entry.normalizeContext(Object.assign({}, this.ctx || {}, opts.contextOverride));
      this.setData({ contextLabel: entry.contextLabel(this.ctx) });
    }
    this._setDockSheet(true, opts.snap || 'half', { dockMoreOpen: false });
    if (opts.prompt && opts.sendNow) {
      this.send(opts.prompt, 'manual');
    } else if (opts.prompt) {
      this.setData({ text: opts.prompt, typing: true, homeFocus: true });
    }
  },
  closeDockSheet() {
    this._setDockSheet(false, 'closed', { dockMoreOpen: false });
  },
  expandToFullStream() {
    this.saveDraft();
    this._setDockSheet(false, 'closed', { dockMoreOpen: false });
    const last = (this.data.msgs || []).slice(-1)[0];
    advisorHub.openFullStream({
      threadKey: chatlog.threadKey(this.ctx),
      focusMsgId: last && last.id || '',
      reqId: last && last.reqId || ''
    });
  },
  toggleDockMore() {
    this.setData({ dockMoreOpen: !this.data.dockMoreOpen });
  },
  tapDockIntent(e) {
    const q = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.t;
    if (!q) return;
    if (this.data.sending) {
      if (wx.showToast) wx.showToast({ title: '参谋正在查上一条，请稍等', icon: 'none' });
      return;
    }
    if (!auth.isAuthenticated()) {
      const ts = Date.now();
      const qId = 'sample-q-' + ts;
      const aId = 'sample-a-' + ts;
      const sampleReply = '【示例预览】登录并记入你的地块和账本后，参谋会根据真实数据实时回答「' + q + '」。你可以先在「我的」页微信一键登录。';
      const msgs = [
        { id: qId, role: 'me', text: q, sample: true, at: ts },
        { id: aId, role: 'ai', text: sampleReply, nodes: md.mdNodes(sampleReply), sample: true, at: ts + 1 }
      ];
      this.setData({ msgs, scrollTo: aId, dockMoreOpen: false, homeWorkspaceActive: true });
      if (this.data.mode === 'dock') this._setDockSheet(true, 'half', { dockMoreOpen: false });
      else this._syncDockView(msgs);
      return;
    }
    if (this.data.mode === 'dock') this._setDockSheet(true, 'half', { dockMoreOpen: false });
    else this.setData({ dockMoreOpen: false });
    this.send(q, 'manual');
  },
  tapDockQuickAction(e) {
    const kind = e.currentTarget.dataset.kind;
    this.setData({ dockMoreOpen: false });
    if (kind === 'camera') return this.pickAttachCamera();
    if (kind === 'album') return this.pickAttachAlbum();
    if (kind === 'file') return this.pickAttachFile();
    if (kind === 'log' || kind === 'cost') {
      if (this.data.mode === 'dock') this._setDockSheet(true, 'tall', { dockMoreOpen: false });
      this.openCollect(kind);
      return;
    }
    if (kind === 'photo') {
      if (this.data.mode === 'dock') this._setDockSheet(true, 'half', { dockMoreOpen: false });
      this.openHomeIntent('photo');
    }
  },
  requestSettleItem(e) {
    const costId = e.currentTarget.dataset.costId;
    const msgId = e.currentTarget.dataset.msgId || '';
    if (!costId) return;
    if (!this.requireLogin()) return;
    const cost = store.costs.get(costId);
    if (!cost || !store.isDebtOpen(cost)) return wx.showToast({ title: '这笔已经结清了', icon: 'none' });
    const view = advisorWidgets.settlementItemView(cost, store, false);
    this.setData({ pendingSettle: { msgId, costId, paymentId: U.uid('payment'), title: view.title, amountText: view.amountText, remainingCents: view.remainingCents, dir: view.dir } });
  },
  cancelSettleItem() {
    this.setData({ pendingSettle: null });
  },
  confirmSettleItem() {
    const pending = this.data.pendingSettle;
    if (!pending || !pending.costId) return;
    if (this._settlingCostId === pending.costId) return;
    if (!this.requireLogin()) return;
    const cost = store.costs.get(pending.costId);
    if (!cost || !store.isDebtOpen(cost)) {
      this.setData({ pendingSettle: null });
      this.refreshWidgets();
      return;
    }
    const today = U.today();
    const acctKey = cost.accountKey || (cost.settlement && cost.settlement.accountKey) || '';
    const opening = acctKey && store.accounts && typeof store.accounts.opening === 'function' ? store.accounts.opening(acctKey) : null;
    if (opening && opening.date === today) {
      this.setData({ pendingSettle: null });
      wx.showToast({ title: '请到欠款页确认期初含项后结清', icon: 'none' });
      if (wx.navigateTo) wx.navigateTo({ url: '/subpackages/finance/report/report?view=debt' });
      return;
    }
    const liveRemaining = store.businessDomain && typeof store.businessDomain.remainingCents === 'function'
      ? store.businessDomain.remainingCents(cost)
      : advisorWidgets.settlementItemView(cost, store, false).remainingCents;
    if (!Number.isSafeInteger(liveRemaining) || liveRemaining <= 0) {
      this.setData({ pendingSettle: null });
      this.refreshWidgets();
      return;
    }
    if (typeof store.executeBusiness !== 'function') {
      this.setData({ pendingSettle: null });
      wx.showToast({ title: '请在欠款页核对结清', icon: 'none' });
      return;
    }
    this._settlingCostId = pending.costId;
    try {
      const payment = {
        id: pending.paymentId || U.uid('payment'),
        amountCents: liveRemaining,
        occurredOn: today,
        timePrecision: 'date',
        method: 'other'
      };
      const outcome = store.executeBusiness('debt.settle', { costId: cost.id, payment });
      if (!outcome || !outcome.ok) {
        this.setData({ pendingSettle: null });
        wx.showToast({ title: (outcome && outcome.message) || '请在欠款页核对结清', icon: 'none' });
        return;
      }
      if (!this._settledViaCard) this._settledViaCard = new Set();
      this._settledViaCard.add(cost.id);
      this.setData({ pendingSettle: null });
      this.refreshWidgets();
      wx.showToast({ title: '已标为已结清', icon: 'success' });
      advisorHub.notifyDataChanged('settle');
      if (this.triggerEvent) this.triggerEvent('datachanged', { kind: 'settle', costId: cost.id });
    } catch (error) {
      this.setData({ pendingSettle: null });
      wx.showToast({ title: '结清失败，请去账本核对', icon: 'none' });
    } finally {
      this._settlingCostId = '';
    }
  },
  tapHomeInsightPrimary() { if (this.triggerEvent) this.triggerEvent('insightprimary'); },
  tapHomeInsightFollow() { if (this.triggerEvent) this.triggerEvent('insightfollow'); },

  onLoad(q) {
    this._sessionGeneration = (this._sessionGeneration || 0) + 1;
    this.ctx = entry.normalizeContext(q);
    const mode = this.data.mode || (this.embedded ? 'stream' : 'standalone');
    const page = this.data.page || (this.ctx.sourcePage === 'ledger' ? 'ledger' : this.ctx.sourcePage === 'plots' ? 'plots' : this.ctx.sourcePage === 'mine' ? 'mine' : 'chat');
    if (this.ctx.homeConversation && !this.embedded && mode === 'standalone') this.setData({ typing: true });
    this._activeReqId = '';
    if (!this._scopeOrigin) this._scopeOrigin = this.ctx;
    this.setData({ mode, page, dockIntents: this._buildDockIntents(page), contextLabel: entry.contextLabel(this.ctx), conversationScope: this.ctx.homeConversation === true, scopeOpen: false, scopeOptions: [] });
    this._closed = false;
    this._account = wx.getStorageSync('guyuji_openid') || '';
    this._authGeneration = auth.state().generation;
    this._sessionGuest = !auth.isAuthenticated();
    this.pending = null;
    this.cards = {};
    this._following = true;
    this.history = []; // 多轮对话上下文（只存文本轮，最多 12 条）
    this._sent = false;
    if (!auth.isAuthenticated()) {
      const generation = auth.state().generation;
      if (guestGeneration !== generation) { guestDrafts = {}; guestGeneration = generation; }
      this._guestGeneration = generation;
      this.setHello();
      const text = guestDrafts[chatlog.threadKey(this.ctx)] || '';
      const sampleMsgs = [{ id: 'sample-q', role: 'me', text: sample.ask, sample: true }, { id: 'sample-a', role: 'ai', text: sample.answer, sample: true }];
      this.setData({
        guest: true, text, typing: !!text, chips: chat.chipsFor(this.ctx),
        homeWorkspaceActive: true,
        homeSessionTitle: sample.badge,
        msgs: sampleMsgs
      });
      this._syncDockView(sampleMsgs);
      return;
    }
    activity.record('ai_chat_opened', { source: 'manual', status: 'opened', entityType: 'request', entityId: String(this.ctx.sourcePage || 'standalone').replace(/[^a-zA-Z0-9_@#.:/-]/g, '_').slice(0, 80) });
    const rc = chat.resolveCtx(this.ctx);
    let head = null;
    if (rc.task) head = { kind: 'task', lv: advisor.bucketOf(rc.task), title: rc.task.title, sub: (rc.plot || {}).name || '' };
    else if (rc.season) head = { kind: 'season', title: (rc.plot || {}).name + ' · ' + C.cropOf(rc.season.crop).name + (rc.season.variety ? ' ' + rc.season.variety : ''), icon: C.cropOf(rc.season.crop).icon, cls: C.cropOf(rc.season.crop).cls };
    let local;
    try { local = chatlog.load(this.ctx); } catch (error) { this.setData({ syncError: '暂时无法保存，请保留当前页面并重试' }); }
    if (local && local.msgs && local.msgs.length) this.applyPack(local);
    else this.setHello(rc);
    this.setData({ head, chips: chat.chipsFor(this.ctx), contextLabel: entry.contextLabel(this.ctx) });
    if (chatlog.legacyStatus().quarantined) this.reviewLegacyOwnership();
    if (this.ctx.sourcePage === 'plot-detail') this.setData({ plotExamples: chat.chipsFor(this.ctx) });
    try { const text = chatlog.loadDraft(this.ctx); this.setData({ text, typing: this.data.typing || !!text }); }
    catch (error) { this.setData({ syncError: '输入读取失败，请勿清缓存' }); }
    this.restoreRecords();
    if (q.history) this.openHistory();
    if (si) {
      try { this.initVoice(); }
      catch (error) { this.setData({ hasVoice: false, typing: true }); }
      if (wx.getSetting) {
        try {
          wx.getSetting({
            success: res => {
              if (!this._closed) this._recordAuthGranted = !!(res && res.authSetting && res.authSetting['scope.record']);
            }
          });
        } catch (ignored) {}
      }
    }
  },

  onUnload() {
    this.onAdvisorTouchCancel();
    this._closed = true;
    this.clearVoiceStartGuard();
    if (this.rec && this._voiceState === 'recording') { try { this.rec.stop(); } catch (ignored) {} }
    this._voiceState = 'idle';
    this.saveDraft();
    this.stopThinkTimer();
    this.stopProgressPoll();
    this.stopPendingPoll();
    if (!this.data.guest && (this.data.msgs || []).some(m => m.role === 'me' && !m.sample)) this.persist();
  },

  onShow() {
    if (this.ctx && (wx.getStorageSync('guyuji_openid') !== this._account || this._authGeneration !== auth.state().generation)) {
      const context = this.ctx.homeConversation ? { ...this.ctx, plotId: '', scopeType: 'allPlots', scopeDigest: '' } : this.ctx;
      this.onUnload();
      this.setData(JSON.parse(JSON.stringify(definition.data)));
      this.onLoad(context);
    }
    if (this.ctx && auth.isAuthenticated()) {
      this.updateSync();
      this.reconcileCards().catch(() => {});
      if (!this.data.sending && this._sent) this.recoverRequests().catch(() => {});
    }
  },
  onHide() { this.onAdvisorTouchCancel(); this.holdEnd(); this.saveDraft(); this.onKeyboardHeight({ detail: { height: 0 } }); },
  setHello(rc) {
    this.history = [];
    this.cards = {};
    const prompts = chat.chipsFor(this.ctx);
    if (this.embedded && this.ctx.homeConversation) {
      this.setData({ msgs: [], homeWorkspaceActive: !!this.data.homeCollect, homeSessionTitle: this.ctx.sessionTitle || '', homeSuggestions: [], latestHomeRequest: '' });
      return;
    }
    const scopeLabel = entry.contextLabel(this.ctx) === '全部地块' ? '全部地块和账本' : entry.contextLabel(this.ctx);
    const greeting = this.ctx.homeConversation ? '我是你的AI参谋，已接入' + scopeLabel + '。可以问怎么管地，也可以直接说一笔账或农活，我先生成草稿给你确认。' : '';
    this.setData({ msgs: [{ id: 'm0', role: 'ai', text: greeting, nodes: greeting ? md.mdNodes(greeting) : null, prompts: this.ctx.homeConversation ? [] : prompts }], ...(this.ctx.homeConversation ? { homeSuggestions: prompts, latestHomeRequest: '' } : {}) });
  },
  applyPack(pack) {
    const persisted = (pack.msgs || []).filter(message => message.id !== 'm0');
    if (!persisted.length) { this.setHello(); return; }
    if (this.ctx.homeConversation) this.applyHomeTranscript(persisted);
    else this.history = persisted.filter(message => message.text && !message.thinking && (message.role === 'me' || !message.reqId || message.status === 'succeeded')).map(message => ({ role: message.role === 'me' ? 'user' : 'assistant', content: message.text })).slice(-12);
    this.cards = pack.cards || {};
    const msgs = persisted.map(m => {
      const isCrossScene = !!(m.originScene && m.originScene !== 'home');
      if (this.ctx.homeConversation && !isCrossScene && m.role === 'ai' && m.reqId && m.status === 'succeeded' && !m.effectiveScope?.scopeDigest) {
        const text = '这条旧回答的地块范围无法核对，请重新提问。';
        return { id: m.id, reqId: m.reqId, at: m.at, role: 'ai', status: 'failed', text, nodes: md.mdNodes(text) };
      }
      return Object.assign({}, m, {
        nodes: m.role === 'ai' && m.text ? md.mdNodes(m.text) : null,
        reasonOpen: false,
        stepsOpen: false,
        evidenceOpen: false,
        trace: m.toolNames ? parseTrace(m.toolNames) : null,
        ...(this.ctx.homeConversation ? { scopeLabel: m.scopeLabel || m.effectiveScope?.label || '', ...(m.reqId !== this._latestHomeRequest ? { prompts: [], interaction: null } : {}) } : {}),
        cards: (m.cards || []).map(card => this.viewCard(Object.assign({}, card, { state: card.state })))
      });
    });
    const runningReqIds = [];
    Object.values(pack.requests || {}).forEach(request => {
      if (request.status === 'running' && msgs.some(message => message.role === 'me' && message.reqId === request.reqId) && !msgs.some(message => message.role === 'ai' && message.reqId === request.reqId)) {
        const elapsedSec = Math.max(0, Math.floor((Date.now() - (request.at || Date.now())) / 1000));
        msgs.push({ id: 'pending:' + request.reqId, role: 'ai', reqId: request.reqId, status: 'running', thinking: true, thinkOpen: true, thinkSec: elapsedSec, liveSteps: parseTrace(request.toolNames || []), at: request.at, text: '' });
        runningReqIds.push(request.reqId);
      }
    });
    const decorated = this._decorateMessages(msgs);
    this.setData({ msgs: decorated, hasMore: !!pack.hasMore, ...(this.embedded && this.ctx.homeConversation ? { homeWorkspaceActive: true, homeSessionTitle: (pack.meta && pack.meta.title) || this.ctx.sessionTitle || homeSessions.cleanTitle((persisted.find(m => m.role === 'me') || {}).text, this.ctx.sessionIntent) } : {}), scrollTo: this._following === false ? '' : decorated.length ? decorated[decorated.length - 1].id : '' });
    this._syncDockView(decorated);
    if (runningReqIds.length && !this.data.sending && !this._closed) {
      const latestRunning = runningReqIds[runningReqIds.length - 1];
      this.startThinkTimer('pending:' + latestRunning);
      this.startPendingPoll(latestRunning);
    }
    if (this.ctx.homeConversation) {
      const latest = decorated.find(message => message.role === 'ai' && message.reqId === this._latestHomeRequest);
      this.setData({ homeSuggestions: latest?.prompts?.length ? latest.prompts : chat.chipsFor(this.ctx) });
    }
  },
  applyHomeTranscript(messages) {
    const { effectiveScope, history, latestRequest, latestReply } = require('./home-advisor-history.js').transcript(messages);
    this.history = history;
    this._latestHomeRequest = latestRequest;
    this.setData({ latestHomeRequest: latestRequest });
    if (effectiveScope) {
      this.ctx = { ...this.ctx, ...effectiveScope };
      this.setData({ contextLabel: effectiveScope.label });
    }
    this.pending = latestReply?.interaction?.kind === 'clarify' ? latestReply.interaction : null;
  },
  persist() {
    if (this.data.guest || !auth.isAuthenticated()) return false;
    if (wx.getStorageSync('guyuji_openid') !== this._account) return false;
    try {
      chatlog.save(this.ctx, { msgs: this.data.msgs, history: this.history, cards: this.cards });
      this.updateSync();
      return true;
    } catch (error) { this.setData({ syncError: '暂时无法保存，请保留当前页面并重试' }); return false; }
  },
  updateSync() {
    try { const state = chatlog.status(); this.setData({ syncPending: state.pending, syncError: state.error ? '暂时无法读取全部会话，稍后会自动重试' : '' }); }
    catch (error) { this.setData({ syncError: '暂时无法保存，请保留当前页面并重试' }); }
    this.setData({ msgs: this.data.msgs.map(message => message.cards ? Object.assign({}, message, { cards: message.cards.map(card => Object.assign({}, card, { saveState: card.state === 'done' ? this.cardSaveState(this.cards[card.id]) : '' })) }) : message) });
  },
  async retrySync() {
    try { if (!this.persist()) return; await chatlog.retry(); this.updateSync(); await activity.flush(); }
    catch (error) { this.setData({ syncError: '保存未完成，输入和回答仍保留，请稍后重试' }); }
  },
  reviewLegacyOwnership() {
    const snapshot = auth.requireSession();
    wx.showModal({
      title: '带入之前的对话？',
      content: '发现之前在这台手机上的参谋对话。带入当前账号前会保留副本，不会删除现有对话。',
      confirmText: '带入',
      cancelText: '暂不带入',
      success: async result => {
        try {
          auth.check(snapshot);
          if (result.confirm) {
            await chatlog.confirmLegacyOwnership();
            auth.check(snapshot);
            const pack = chatlog.load(this.ctx);
            if (pack) this.applyPack(pack);
            this.updateSync();
          } else if (result.cancel) chatlog.keepLegacySeparate();
        } catch (error) {
          if (!['account_changed', 'noauth'].includes(error.code)) wx.showToast({ title: '旧对话暂未恢复，请稍后重试', icon: 'none' });
        }
      }
    });
  },
  async restoreRecords() {
    const generation = this._sessionGeneration;
    try {
      await chatlog.flush();
      if (this._closed || generation !== this._sessionGeneration) return;
      const remote = await chatlog.pull(this.ctx);
      if (this._closed || generation !== this._sessionGeneration) return;
      if (!this._sent && !this._closed && this._following !== false && remote && remote.msgs.length) this.applyPack(remote);
      await this.recoverRequests();
      await this.reconcileCards();
      this.updateSync();
    } catch (error) { this.setData({ syncError: '暂时无法读取全部会话，稍后会自动重试' }); }
  },
  async loadOlder() {
    const generation = this._sessionGeneration;
    try {
      const pack = await chatlog.pull(this.ctx, true);
      if (this._closed || generation !== this._sessionGeneration) return;
      if (pack && !this._closed) this.applyPack(pack);
      await this.reconcileCards();
    } catch (error) { wx.showToast({ title: '没读出来，稍后重试', icon: 'none' }); }
  },
  async openHistory() {
    if (!this.requireLogin()) return;
    this.setData({ historyOpen: true });
    const threads = [];
    let cursor;
    try {
      do {
        const page = await chatlog.call('getThreads', { limit: 30, cursor });
        threads.push(...(page.items || [])); cursor = page.nextCursor;
      } while (cursor);
      const merged = homeSessions.mergeAndGroupThreads(chatlog.listLocalThreads(), threads);
      this.setData({ historyOpen: true, threadList: merged.flat.map(thread => ({ key: thread.key, title: thread.title, count: thread.badge || thread.count || '' })) });
    } catch (error) { wx.showToast({ title: '历史读取失败，可重试', icon: 'none' }); }
  },
  closeHistory() { this.setData({ historyOpen: false }); },
  goAdvisorMemory() { wx.navigateTo({ url: '/pages/advisor-settings/advisor-settings' }); },
  chooseHistory(e) {
    const thread = this.data.threadList.find(item => item.key === e.currentTarget.dataset.key);
    if (!thread) return;
    const expanded = this.data.expanded, typing = this.data.typing;
    this.saveDraft(); this.onUnload();
    const pack = chatlog.load({ threadKey: thread.key });
    const context = Object.assign({ sourcePage: this.ctx.sourcePage, returnState: this.ctx.returnState }, pack && pack.context || {}, { threadKey: thread.key });
    if (thread.key.startsWith('v3_') && !context.ledgerRange && !context.plotId && !context.seasonId) context.historyOnly = true;
    if (thread.key.startsWith('s_')) context.seasonId = thread.key.slice(2);
    if (thread.key.startsWith('t_')) context.taskId = thread.key.slice(2);
    this.setData(Object.assign(JSON.parse(JSON.stringify(definition.data)), { expanded, typing })); this.onLoad(context);
    if (!this.triggerEvent && this.getOpenerEventChannel) {
      const channel = this.getOpenerEventChannel();
      if (channel && channel.emit) channel.emit('advisorScope', context);
    }
  },
  async recoverRequests() {
    const generation = this._sessionGeneration;
    let cursor;
    do {
    const result = await chatlog.recover(this.ctx, cursor);
    for (const record of result.items || []) {
      if (this._closed || generation !== this._sessionGeneration || wx.getStorageSync('guyuji_openid') !== this._account) return;
      if (record.status === 'succeeded' && record.result) {
        this.reply(chat.responseResult(record.result, this._responseCtxFor(record.reqId, record)), null, record.reqId, record.finishedAt);
      } else if (record.status === 'running') {
        const liveSteps = Array.isArray(record.toolNames) && record.toolNames.length ? parseTrace(record.toolNames) : [];
        const elapsedSec = Math.max(0, Math.floor((Date.now() - (record.startedAt || Date.now())) / 1000));
        const existingIdx = (this.data.msgs || []).findIndex(message => message.reqId === record.reqId && message.role === 'ai');
        if (existingIdx < 0) {
          this.push({ id: 'pending:' + record.reqId, role: 'ai', reqId: record.reqId, status: 'running', thinking: true, thinkOpen: true, thinkSec: elapsedSec, liveSteps, text: '' });
        } else {
          const existing = this.data.msgs[existingIdx];
          if (existing.status !== 'succeeded') {
            const nextMsgs = this.data.msgs.map((m, i) => i === existingIdx ? Object.assign({}, m, { thinking: true, thinkOpen: true, status: 'running', thinkSec: elapsedSec, liveSteps: liveSteps.length ? liveSteps : (m.liveSteps || []), text: '' }) : m);
            this.setData({ msgs: nextMsgs });
            this._syncDockView(nextMsgs);
          }
        }
        advisorHub.updateTaskProgress(record.reqId, record.toolNames || []);
        if (!this.data.sending) {
          this.startThinkTimer('pending:' + record.reqId);
          this.startPendingPoll(record.reqId);
        }
      } else if (['failed', 'timed_out'].includes(record.status) && !(this.data.msgs || []).some(message => message.reqId === record.reqId && message.role === 'ai')) {
        this.reply({ reply: record.status === 'timed_out' ? record.mas && record.mas.readOnly ? '这次等待超时，可以续跑原任务。' : '这次等待超时，问题已保留。' : '这次没完成，问题已保留。', status: record.status === 'timed_out' && record.mas && record.mas.readOnly ? 'retryable' : record.status, cards: [] }, null, record.reqId, record.finishedAt || record.deadlineAt);
      }
    }
    cursor = result.nextCursor;
    } while (cursor && !this._closed && generation === this._sessionGeneration);
  },
  async queryResult(e) {
    const reqId = e.currentTarget.dataset.req;
    const generation = this._sessionGeneration;
    if (this.data.sending || this._closed || wx.getStorageSync('guyuji_openid') !== this._account) return;
    try {
      const result = await chatlog.call('getRequest', { reqId });
      if (this._closed || generation !== this._sessionGeneration || this.data.sending || wx.getStorageSync('guyuji_openid') !== this._account) return;
      const record = result.request;
      if (!record) {
        const local = chatlog.load(this.ctx);
        if (!local) return;
        const request = local.requests && local.requests[reqId];
        const input = chatlog.requestInput(this.ctx, reqId);
        return this.reply({ reply: input ? '服务器没收到这条问题，原问题已保留，可以重试。' : request && request.kind === 'image' ? '服务器没收到图片，请重新选择照片后发送。' : '服务器没收到这条问题，请重新发送。', cards: [], status: input ? 'retryable' : request && request.kind === 'image' ? 'needs_image' : 'input_missing' }, null, reqId);
      }
      if (record.status === 'running') {
        const liveSteps = Array.isArray(record.toolNames) && record.toolNames.length ? parseTrace(record.toolNames) : [];
        const elapsedSec = Math.max(0, Math.floor((Date.now() - (record.startedAt || Date.now())) / 1000));
        const nextMsgs = (this.data.msgs || []).map(m => (m.reqId === reqId && m.role === 'ai' && m.status !== 'succeeded')
          ? Object.assign({}, m, { thinking: true, thinkOpen: true, status: 'running', thinkSec: elapsedSec, liveSteps: liveSteps.length ? liveSteps : (m.liveSteps || []), text: '' })
          : m);
        this.setData({ msgs: nextMsgs });
        this._syncDockView(nextMsgs);
        advisorHub.updateTaskProgress(reqId, record.toolNames || []);
        this.startThinkTimer('pending:' + reqId);
        this.startPendingPoll(reqId);
        return;
      }
      if (record.status === 'timed_out' && record.mas && record.mas.readOnly) return this.reply({ reply: '这次等待超时，可以续跑原任务。', cards: [], status: 'retryable' }, null, reqId, record.finishedAt || record.deadlineAt);
      this.reply(record.result ? chat.responseResult(record.result, this._responseCtxFor(reqId, record)) : { reply: '这次等待超时，问题已保留。', cards: [], status: record.status }, null, reqId, record.finishedAt || record.deadlineAt);
    } catch (error) { wx.showToast({ title: '查询失败，稍后重试', icon: 'none' }); }
  },
  async retryOriginal(e) {
    const reqId = e.currentTarget.dataset.req;
    const generation = this._sessionGeneration;
    const context = this.ctx;
    if (this.data.sending || this._closed || wx.getStorageSync('guyuji_openid') !== this._account) return;
    this.setData({ sending: true });
    this._sent = true;
    try {
      const observed = await chatlog.call('getRequest', { reqId });
      if (generation !== this._sessionGeneration || this._closed) return;
      const result = observed.request && observed.request.status === 'timed_out' && observed.request.mas && observed.request.mas.readOnly ? await chat.resumeRequest(reqId, context) : await chat.retryRequest(reqId, context);
      if (generation !== this._sessionGeneration || this._closed) return;
      this.reply(result, null, reqId);
      if (result.status === 'succeeded' && !this._closed) this.applyPack(chatlog.load(this.ctx));
    } catch (error) {
      if (!this._closed && wx.getStorageSync('guyuji_openid') === this._account) wx.showToast({ title: error.message === 'original_image_required' ? '请重新选择原照片' : '重试未完成，请稍后再试', icon: 'none' });
    } finally { if (!this._closed && generation === this._sessionGeneration) this.setData({ sending: false }); }
  },
  async reconcileCards() {
    const account = this._account;
    const generation = this._sessionGeneration;
    for (const card of Object.values(this.cards)) {
      const local = chatlog.actionReceipt(card);
      if (local && local.dedicatedReview && local.commandId) {
        const entry = store.business.entry(local.commandId);
        if (entry) { this.setCardState(card.id, entry.status === 'cloudApplied' || entry.status === 'localSavedAwaitingSync' ? 'done' : 'uncertain'); continue; }
      }
      const result = await chatlog.call('getAction', { actionId: chatlog.actionKey(card) });
      if (this._closed || account !== this._account || account !== wx.getStorageSync('guyuji_openid') || generation !== this._sessionGeneration) return;
      if (this.cards[card.id] !== card || this._busy === card.id) continue;
      if (result.action) {
        const state = ['completed', 'cloudApplied'].includes(result.action.status) || result.action.status === 'localSavedAwaitingSync' && chatlog.actionReceipt(card) && store.business.entry(chatlog.actionReceipt(card).commandId) ? 'done' : ['rejected', 'cancelled'].includes(result.action.status) ? 'no' : this.isUnexecutedDraft(card, result.action) ? 'open' : 'uncertain';
        if (state !== 'open' || !this.data.msgs.some(message => (message.cards || []).some(view => view.id === card.id && view.state === 'closed'))) this.setCardState(card.id, state);
      }
    }
  },
  isUnexecutedDraft(card, action) {
    const local = chatlog.actionReceipt(card);
    if (!action || !['draft', 'new', 'not_executed', 'claimed'].includes(action.status) || action.confirmedCommand || local && (!['new', 'not_executed', 'claimed'].includes(local.status) || local.command || local.commandId)) return false;
    if (action.draftVersion !== undefined && action.draftVersion !== (card.draftVersion || 1)) return false;
    const hash = card.draftHash || card.metadata && card.metadata.payloadHash;
    if (action.draftHash && action.draftHash !== hash) return false;
    if (action.scopeDigest && card.scopeDigest && action.scopeDigest !== card.scopeDigest) return false;
    return true;
  },
  async reconcileCard(e) {
    const card = this.cards[e.currentTarget.dataset.id];
    if (!card) return;
    const account = this._account;
    const generation = this._sessionGeneration;
    const current = () => !this._closed && account === this._account && account === wx.getStorageSync('guyuji_openid') && generation === this._sessionGeneration && this.cards[card.id] === card && this._busy !== card.id;
    try {
      const result = await chatlog.reconcileAction(card);
      if (!current()) return;
      if (result.action && ['completed', 'cloudApplied'].includes(result.action.status)) return this.setCardState(card.id, 'done');
      if (this.isUnexecutedDraft(card, result.action)) {
        this.setCardState(card.id, 'open');
        return wx.showToast({ title: '草稿尚未执行，请核对确认', icon: 'none' });
      }
      const local = chatlog.actionReceipt(card);
      if (result.action && result.action.confirmedCommand || local && local.claimToken && ['completed', 'executing', 'cloudClaimed', 'localSaving', 'localSavedAwaitingSync'].includes(local.status)) {
        const originalCommand = result.action && result.action.confirmedCommand || local && local.command;
        const completion = chat.dedicatedRoute(card) && originalCommand ? await chat.executeReviewed(card, originalCommand) : await chat.executeConfirmed(card);
        if (!current()) return;
        if (completion.ok) return this.setCardState(card.id, 'done');
      }
      if (local && local.claimToken && local.before && local.before === chat.businessSnapshot() && local.status !== 'uncertain') {
        this.setCardState(card.id, 'open');
        return wx.showToast({ title: '已核对尚未执行，可重试本卡', icon: 'none' });
      }
      const ids = (result.action && result.action.targets || []).map(target => target.entityId).join('、');
      wx.showModal({ title: '确认执行结果', content: '目标记录：' + (ids || '尚未准备') + '。请先打开原设备联网，再查看结果。找不到原记录时不要再次记账。', showCancel: false });
    } catch (error) { if (current()) wx.showToast({ title: '核对失败，稍后再试', icon: 'none' }); }
  },
  deleteHistory() {
    wx.showModal({ title: '删除本段对话？', content: '只删除这段问答，不影响你的账本。', success: async result => {
      if (!result.confirm) return;
      const oldContext = JSON.parse(JSON.stringify(this.ctx));
      this._sessionGeneration = (this._sessionGeneration || 0) + 1;
      this.stopThinkTimer();
      this.stopProgressPoll();
      this.setData({ sending: false });
      this.ctx = Object.assign({}, oldContext, { threadKey: 'g_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) });
      this.setHello();
      try {
        await chatlog.deleteThread(oldContext);
        this.updateSync();
      } catch (error) { this.setData({ syncError: '删除未完成，请稍后重试' }); }
    } });
  },

  // ---------- 语音 ----------
  clearVoiceStartGuard() {
    if (this._voiceStartTimer) {
      if (typeof clearTimeout === 'function') clearTimeout(this._voiceStartTimer);
      this._voiceStartTimer = null;
    }
  },
  initVoice() {
    try { this.rec = si.getRecordRecognitionManager(); }
    catch (error) {
      this.rec = null;
      this._voiceState = 'idle';
      this.setData({ hasVoice: false, recording: false, voiceCanceling: false, typing: true });
      require('./diagnostics.js').report('voice.recognize', error);
      return false;
    }
    const generation = this._sessionGeneration, thread = chatlog.threadKey(this.ctx);
    const active = () => generation === this._sessionGeneration && chatlog.threadKey(this.ctx) === thread && !this._closed && auth.isAuthenticated() && wx.getStorageSync('guyuji_openid') === this._account;
    this.rec.onStart = () => {
      this.clearVoiceStartGuard();
      if (!active()) { try { this.rec.stop(); } catch (ignored) {} this._voiceState = 'idle'; return; }
      this._voiceState = 'recording';
      this._voiceStartAt = Date.now();
      this._voicePartial = '';
      if (this._voicePendingStop || !this._voiceHeld) {
        this._voicePendingStop = false;
        this._voiceState = 'stopping';
        this.setData({ recording: false, voiceCanceling: false });
        try { this.rec.stop(); } catch (ignored) { this._voiceState = 'idle'; }
        return;
      }
      this.setData({ recording: true, voiceCanceling: false });
    };
    this.rec.onRecognize = r => {
      if (!active()) return;
      if (r && typeof r.result === 'string' && r.result.trim()) this._voicePartial = r.result;
    };
    this.rec.onStop = r => {
      this.clearVoiceStartGuard();
      const canceled = !!this._voiceCanceled;
      const partial = this._voicePartial || '';
      this._voiceState = 'idle';
      this._voicePendingStop = false;
      this._voiceCanceled = false;
      this._voicePartial = '';
      if (!active()) return;
      this.setData({ recording: false, voiceCanceling: false });
      if (canceled) return;
      const rawText = (r && r.result) || partial;
      if (rawText && String(rawText).trim()) {
        const raw = String(rawText).replace(/[。]$/, '');
        const fixed = voiceCorrect.correctVoiceText(raw);
        this.setData({ text: fixed.text, typing: true, voiceReview: true, homeFocus: false });
        this.saveDraft();
      } else {
        wx.showToast({ title: '没听清，请按住重新说', icon: 'none' });
      }
    };
    this.rec.onError = r => {
      this.clearVoiceStartGuard();
      const canceled = !!this._voiceCanceled;
      this._voiceState = 'idle';
      this._voicePendingStop = false;
      this._voiceCanceled = false;
      this._voicePartial = '';
      if (this._closed || !auth.isAuthenticated() || wx.getStorageSync('guyuji_openid') !== this._account) return;
      require('./diagnostics.js').report('voice.recognize', r);
      this.setData({ recording: false, voiceCanceling: false });
      if (canceled) return;
      const code = Number(r && (r.retcode !== undefined ? r.retcode : r.errCode));
      if (code === -30011) {
        try { this.rec.stop(); } catch (ignored) {}
        wx.showToast({ title: '语音正在收尾，请稍后再试', icon: 'none' });
        return;
      }
      if (code === -30012) return;
      if (code === -30001 && !this._recordAuthGranted && wx.showModal && wx.openSetting) {
        wx.showModal({
          title: '需要麦克风权限',
          content: '开启麦克风后才能按住说话转文字。',
          confirmText: '去开启',
          cancelText: '用文字',
          success: res => {
            if (res && res.confirm) wx.openSetting({});
            else this.setData({ typing: true, homeFocus: false });
          }
        });
        return;
      }
      const msg = code === -30004 ? '没听清，请靠近麦克风重试'
        : code === -30006 ? '识别超时了，请说短一点重试'
        : (code === -30008 || code === -30010) ? '网络不稳，请稍后再试'
        : code === -40001 ? '说话太频繁，请稍后再试'
        : '语音识别未成功，请再试一次';
      wx.showToast({ title: msg, icon: 'none' });
    };
    return true;
  },
  holdStart(e) {
    if (!auth.isAuthenticated()) {
      if (this.embedded) {
        this._voiceHeld = false;
        this.setData({ voiceConsentOpen: true, voiceConsentChecked: false, recording: false });
        return;
      }
      if (!this.requireLogin()) return this.setData({ typing: true });
    }
    if (this.data.sending || !auth.isAuthenticated()) return this.setData({ typing: true });
    if (!voiceConsent.hasConsented(this._account)) {
      this._voiceHeld = false;
      this.setData({ voiceConsentOpen: true, voiceConsentChecked: false, recording: false });
      return;
    }
    if (!this.rec) return this.setData({ typing: true });
    if (this._voiceState === 'starting' || this._voiceState === 'recording') return;
    if (this._voiceState === 'stopping') {
      wx.showToast({ title: '上一句还在整理，请稍等', icon: 'none' });
      return;
    }
    const touch = e && e.touches && e.touches[0];
    this._voiceStartY = touch && Number.isFinite(touch.clientY) ? touch.clientY : null;
    this._voiceCanceled = false;
    this._voicePendingStop = false;
    this._voicePartial = '';
    if (this.data.homeCollect) this.setData({ homeCollect: '', collect: null, collectError: '' });
    const start = () => {
      if (this._closed || !this._voiceHeld || !auth.isAuthenticated() || wx.getStorageSync('guyuji_openid') !== this._account) return;
      if (!this.initVoice()) { this._voiceHeld = false; return wx.showToast({ title: '语音不可用，请用文字', icon: 'none' }); }
      this._voiceState = 'starting';
      this.clearVoiceStartGuard();
      if (typeof setTimeout === 'function') {
        this._voiceStartTimer = setTimeout(() => {
          if (this._voiceState === 'starting') {
            this._voiceState = 'idle';
            this._voicePendingStop = false;
            this.setData({ recording: false, voiceCanceling: false });
          }
        }, 1500);
        if (this._voiceStartTimer && this._voiceStartTimer.unref) this._voiceStartTimer.unref();
      }
      this.setData({ recording: true, voiceCanceling: false });
      try { this.rec.start({ lang: 'zh_CN', duration: 30000 }); }
      catch (error) {
        this.clearVoiceStartGuard();
        this._voiceState = 'idle';
        this.setData({ recording: false, voiceCanceling: false, typing: true, homeFocus: false });
      }
    };
    this._voiceHeld = true;
    if (this._recordAuthGranted === true || !wx.authorize) return start();
    wx.authorize({
      scope: 'scope.record',
      success: () => { this._recordAuthGranted = true; start(); },
      fail: () => {
        this._recordAuthGranted = false;
        this._voiceHeld = false;
        this.setData({ recording: false, voiceCanceling: false, typing: true, homeFocus: false });
        wx.showToast({ title: '未开启麦克风，请用文字输入', icon: 'none' });
      }
    });
  },
  onVoiceTouchMove(e) {
    if (!this._voiceHeld || this._voiceStartY === null || this._voiceStartY === undefined) return;
    const touch = e && e.touches && e.touches[0];
    if (!touch || !Number.isFinite(touch.clientY)) return;
    const canceling = (this._voiceStartY - touch.clientY) > 60;
    if (canceling !== this.data.voiceCanceling) {
      this._voiceCanceled = canceling;
      this.setData({ voiceCanceling: canceling });
    }
  },
  toggleVoiceConsentCheck() {
    this.setData({ voiceConsentChecked: !this.data.voiceConsentChecked });
  },
  openVoiceAgreement() {
    wx.navigateTo({ url: '/subpackages/legal/voice' });
  },
  declineVoiceConsent() {
    this._voiceHeld = false;
    this.setData({ voiceConsentOpen: false, voiceConsentChecked: false, recording: false, voiceCanceling: false, typing: true, homeFocus: false });
    if (wx.showToast) wx.showToast({ title: '已切到文字输入', icon: 'none' });
  },
  acceptVoiceConsent() {
    if (!this.data.voiceConsentChecked) {
      if (wx.showToast) wx.showToast({ title: '请先勾选同意《声纹授权协议》', icon: 'none' });
      return;
    }
    this.setData({ voiceConsentOpen: false, voiceConsentChecked: false });
    if (!auth.isAuthenticated()) {
      this.requireLogin();
      return;
    }
    voiceConsent.grant(this._account);
    if (wx.authorize) {
      wx.authorize({
        scope: 'scope.record',
        success: () => { this._recordAuthGranted = true; if (wx.showToast) wx.showToast({ title: '已授权，可按住说话', icon: 'none' }); },
        fail: () => {
          this._recordAuthGranted = false;
          this.setData({ typing: true, homeFocus: false });
          if (wx.showToast) wx.showToast({ title: '未开启麦克风，请用文字输入', icon: 'none' });
        }
      });
    } else if (wx.showToast) {
      wx.showToast({ title: '已同意，可按住说话', icon: 'none' });
    }
  },
  holdEnd() {
    this._voiceHeld = false;
    if (this._voiceState === 'starting') {
      this._voicePendingStop = true;
      this._voiceCanceled = true;
      this.setData({ recording: false, voiceCanceling: false });
      return;
    }
    if (this._voiceState === 'recording' && this.rec) {
      const elapsed = Date.now() - (this._voiceStartAt || 0);
      if (!this._voiceCanceled && elapsed < 350) {
        this._voiceCanceled = true;
        wx.showToast({ title: '请按住说完再松手', icon: 'none' });
      }
      this._voiceState = 'stopping';
      this.setData({ recording: false, voiceCanceling: false });
      try { this.rec.stop(); } catch (ignored) { this._voiceState = 'idle'; }
      return;
    }
    if (this.rec && this.data.recording) {
      this.setData({ recording: false, voiceCanceling: false });
      try { this.rec.stop(); } catch (ignored) {}
    }
  },
  holdCancel() {
    this._voiceCanceled = true;
    this.holdEnd();
  },
  toggleType() {
    const next = !this.data.typing;
    this.setData(next ? { typing: true, homeFocus: true } : { typing: false, homeFocus: false, keyboardHeight: 0 });
  },
  onInputBlur() {
    if (this.data.homeFocus) this.setData({ homeFocus: false });
  },
  onInput(e) { this.setData({ text: e.detail.value }); this.saveDraft(); },
  saveDraft() {
    if (!auth.isAuthenticated()) {
      if (this.data.guest && this._guestGeneration === auth.state().generation && guestGeneration === this._guestGeneration) guestDrafts[chatlog.threadKey(this.ctx)] = String(this.data.text || '').slice(0, 2000);
      return;
    }
    if (this._sessionGuest || this._authGeneration !== undefined && this._authGeneration !== auth.state().generation) return;
    if (!this._account || wx.getStorageSync('guyuji_openid') !== this._account) return;
    try { chatlog.saveDraft(this.ctx, this.data.text || ''); }
    catch (error) { this.setData({ syncError: '输入暂未保存，请保留当前页面并重试' }); }
  },
  adjustedKeyboardHeight(rawHeight) {
    return Math.max(0, Number(rawHeight) || 0);
  },
  onKeyboardHeight(e) {
    const raw = Math.max(0, (e && e.detail && e.detail.height) || 0);
    this.setData({ keyboardHeight: this.adjustedKeyboardHeight(raw) });
    if (this.triggerEvent) this.triggerEvent('keyboard', { height: this.data.keyboardHeight });
  },
  toggleExpanded() {
    this.onAdvisorTouchCancel();
    this.setData({ expanded: !this.data.expanded });
    if (this.triggerEvent) this.triggerEvent('expand', { expanded: this.data.expanded });
  },
  onAdvisorTouchStart(e) {
    this.onAdvisorTouchCancel();
    if (!this.embedded || !e.touches || e.touches.length !== 1) return;
    const surface = e.currentTarget.dataset.advisorSurface;
    if (surface !== 'header' && (surface !== 'messages' || this.data.expanded)) return;
    const touch = e.touches[0];
    if (!Number.isFinite(touch.clientX) || !Number.isFinite(touch.clientY)) return;
    this._advisorGesture = { startX: touch.clientX, startY: touch.clientY, identifier: touch.identifier, expanded: this.data.expanded, surface };
  },
  onAdvisorTouchMove(e) {
    if (!e.touches || e.touches.length !== 1) this.onAdvisorTouchCancel();
  },
  onAdvisorTouchEnd(e) {
    const gesture = this._advisorGesture;
    this.onAdvisorTouchCancel();
    if (!gesture || gesture.expanded !== this.data.expanded || !e.changedTouches || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0];
    if (touch.identifier !== gesture.identifier || !Number.isFinite(touch.clientX) || !Number.isFinite(touch.clientY)) return;
    const vertical = touch.clientY - gesture.startY;
    const horizontal = touch.clientX - gesture.startX;
    if (Math.abs(vertical) < 48 || Math.abs(vertical) < Math.abs(horizontal) * 1.5) return;
    if ((!gesture.expanded && vertical < 0) || (gesture.expanded && gesture.surface === 'header' && vertical > 0)) this.toggleExpanded();
  },
  onAdvisorTouchCancel() { this._advisorGesture = null; },
  onMessageScroll(e) {
    if (!this.createSelectorQuery) { this._following = e.detail.scrollHeight - e.detail.scrollTop <= (this._messageHeight || 400) + 60; return; }
    this.createSelectorQuery().select('.body').boundingClientRect(rectangle => {
      if (rectangle) { this._messageHeight = rectangle.height; this._following = e.detail.scrollHeight - e.detail.scrollTop <= rectangle.height + 60; }
    }).exec();
  },
  chooseScope() {
    const base = { sourcePage: this.ctx.sourcePage, returnState: this.ctx.returnState };
    const currentKey = chatlog.threadKey(this.ctx);
    const options = [];
    const group = header => options.push({ header });
    const add = (title, context, subtitle, refreshSnapshot) => options.push({ title, subtitle: subtitle || '', context: Object.assign({}, base, context), refreshSnapshot: !!refreshSnapshot, selected: chatlog.threadKey(Object.assign({}, base, context)) === currentKey });
    const origin = this._scopeOrigin || this.ctx;
    if (origin.taskId || origin.ledgerRange && !origin.ledgerRange.filter.currentGrowing) {
      group('进入时范围');
      add(origin.taskId ? '当前任务' : entry.contextLabel(origin), {
        taskId: origin.taskId || '', seasonId: origin.seasonId || '', plotId: origin.plotId || '',
        ledgerRange: origin.ledgerRange || null, rangeSnapshot: null
      }, origin.ledgerRange ? '保留账本的全部筛选条件' : '', !!origin.ledgerRange);
    }
    group('全局');
    add('全部地块和账本', {}, '所有地块、种植季和账本');
    add('整个账本', { scopeType: 'ledger' }, '全部时间和全部地块的账目');
    add('全部在种季', { ledgerRange: { filter: { currentGrowing: true }, q: '', version: 1 } }, '只包含当前仍在种的地块和种植季');
    group('地块');
    store.plots.all().forEach(plot => {
      const current = store.seasons.current(plot.id);
      if (current) add(plot.name + ' · 当前种植季', { plotId: plot.id, seasonId: current.id }, current.crop ? require('./const.js').cropOf(current.crop).name + (current.variety ? ' ' + current.variety : '') : '');
      add(plot.name + ' · 全部种植季', { plotId: plot.id }, current ? '包含当前季和往季' : '暂无在种季，仅查看历史范围');
    });
    const past = store.seasons.all().filter(season => season.status === 'done');
    if (past.length) {
      group('往季');
      past.forEach(season => add(((store.plots.get(season.plotId) || {}).name || '地块') + ' · ' + season.sowDate, { plotId: season.plotId, seasonId: season.id }, require('./const.js').cropOf(season.crop).name + ' · 往季'));
    }
    this.setData({ scopeOpen: true, scopeOptions: options });
  },
  closeScope() { this.setData({ scopeOpen: false }); },
  stopTap() {},
  selectScope(e) {
    const choice = this.data.scopeOptions[Number(e.currentTarget.dataset.index)];
    if (!choice || !choice.context) return;
    this.saveDraft();
    const context = JSON.parse(JSON.stringify(choice.context));
    if (choice.refreshSnapshot && context.ledgerRange) context.rangeSnapshot = require('./ledger-range.js').snapshot(context.ledgerRange);
    const expanded = this.data.expanded, typing = this.data.typing;
    this.onUnload();
    this.setData(Object.assign(JSON.parse(JSON.stringify(definition.data)), { expanded, typing }));
    this.onLoad(context);
    if (this.triggerEvent) this.triggerEvent('scope', { context });
    else if (this.getOpenerEventChannel) {
      const channel = this.getOpenerEventChannel();
      if (channel && channel.emit) channel.emit('advisorScope', context);
    }
    wx.showToast({ title: '已切换范围，输入分别保留', icon: 'none' });
  },
  closePanel() {
    this.saveDraft();
    if (this.triggerEvent) this.triggerEvent('close', { returnState: this.ctx.returnState });
    else wx.navigateBack();
  },
  returnToday() { this.saveDraft(); wx.switchTab({ url: '/pages/index/index' }); },
  stopWaiting() {
    if (!this.data.sending) return;
    this.stopThinkTimer();
    this.stopProgressPoll();
    const msgs = this.data.msgs.map(message => message.thinking ? Object.assign({}, message, { thinking: false, status: 'running', reqId: this._activeReqId, text: '已停止等待，服务器处理可能仍在继续，点查询结果或稍后切回查看。' }) : message);
    this.setData({ msgs, sending: false });
    this._syncDockView(msgs);
    this.persist();
  },
  sendText() {
    const att = this.data.pendingAttachment;
    const t = this.data.text.trim();
    if (att) {
      if (this.data.sending) return;
      this.setData({ pendingAttachment: null });
      if (att.kind === 'image') this._sendImageFile(att.path, att.size, { promptOverride: t });
      else this._sendDocumentFile(att, t);
      return;
    }
    if (t) this.send(t);
    else this.setData({ typing: true, homeFocus: true });
  },
  emitScrollAnchor(target) {
    if (this.triggerEvent) this.triggerEvent('scrollanchor', { target: target || 'work' });
  },
  collapseHomeWorkspace() {
    this.setData({ homeCollect: '', collect: null, collectError: '', collectNeedMaterial: false, collectPulse: false, homeWorkspaceActive: false, homeSessionTitle: '' });
    if (this.triggerEvent) this.triggerEvent('sessionchange', { action: 'reset' });
  },
  showGuestPreview(key) {
    if (auth.isAuthenticated()) return;
    const isCost = key === 'guest-sample-cost';
    const q = isCost ? '买种子花了 1,280 元，帮我记在东地' : sample.ask;
    const a = isCost
      ? '【示例预览】已按东地（12亩小麦）示范拟好「农资投入 · 种子 ¥1,280.00」。需要记你自己的真实账本时，可在「我的」页自行登录。'
      : sample.answer;
    this.setData({
      homeCollect: '',
      collectPulse: false,
      homeWorkspaceActive: true,
      homeSessionTitle: sample.badge,
      msgs: [{ id: 'sample-q', role: 'me', text: q, sample: true }, { id: 'sample-a', role: 'ai', text: a, sample: true }]
    });
    this.emitScrollAnchor('work');
  },
  openHomeIntent(intent, options) {
    if (this.data.sending) return;
    const isGuest = !auth.isAuthenticated();
    if (intent === 'photo') {
      const copy = COLLECT_COPY.photo;
      this.pending = null;
      this.setData({
        homeCollect: 'photo',
        collect: null,
        collectError: '',
        collectTitle: copy.title,
        collectDesc: isGuest ? '示例预览：选一项可先看识别效果，登录后再拍你的真实票据或叶片。' : copy.desc,
        collectFrom: copy.from,
        collectCta: '',
        collectPulse: true,
        photoScenes: homeSessions.PHOTO_SCENES,
        homeWorkspaceActive: true,
        homeSessionTitle: isGuest ? copy.from + '（示例）' : copy.from,
        typing: false,
        homeFocus: false
      });
      this.emitScrollAnchor('collect');
      return;
    }
    if (intent === 'ask') {
      const copy = COLLECT_COPY.ask;
      const plots = isGuest ? [{ id: 'sample-plot', name: sample.plot }] : store.plots.all().filter(plot => !plot.deletedAt);
      const growing = isGuest ? [{ id: 'sample-season', plotId: 'sample-plot', crop: 'wheat' }] : store.seasons.growing();
      this.pending = null;
      this.setData({
        homeCollect: 'ask',
        collect: null,
        collectError: '',
        collectTitle: copy.title,
        collectDesc: isGuest ? '示例预览：点一条可直接看参谋怎么回答，不强制登录。' : copy.desc,
        collectFrom: copy.from,
        collectCta: '',
        collectPulse: true,
        askOptions: homeSessions.buildAskSuggestions(plots, growing, crop => C.cropOf(crop).name),
        homeWorkspaceActive: true,
        homeSessionTitle: isGuest ? copy.from + '（示例）' : copy.from,
        typing: false,
        homeFocus: false
      });
      this.emitScrollAnchor('collect');
      return;
    }
    if (['plotAdd', 'log', 'cost'].includes(intent)) {
      if (intent === 'plotAdd' && !this.requireLogin()) return;
      this.openCollect(intent === 'plotAdd' ? 'plot' : intent);
      this.emitScrollAnchor('collect');
      return;
    }
    if (!this.requireLogin()) return;
    const prompt = options && typeof options.prompt === 'string' ? options.prompt.trim() : '';
    if (prompt && options && options.sendNow) {
      this.pending = null;
      this.setData({ homeCollect: '', collect: null, homeWorkspaceActive: true, homeSessionTitle: homeSessions.cleanTitle(prompt, 'ask') });
      this.send(prompt, 'manual');
      this.emitScrollAnchor('work');
      return;
    }
    const apply = () => {
      this.pending = null;
      this.setData({ text: prompt || this.data.text, typing: true, homeFocus: true, homeManualKind: '', homePrompt: '输入你想问或想记的事' });
    };
    if (prompt && this.data.text.trim() && this.data.text.trim() !== prompt) {
      if (!wx.showModal) return wx.showToast({ title: '请先发送或清空当前草稿', icon: 'none' });
      return wx.showModal({ title: '替换未发送内容？', content: '当前输入框已有草稿，保留原内容或替换为这条追问。', confirmText: '替换', cancelText: '保留', success: result => { if (result.confirm) apply(); } });
    }
    apply();
  },
  tapPhotoScene(e) {
    const id = e.currentTarget.dataset.id;
    const scene = (this.data.photoScenes || homeSessions.PHOTO_SCENES).find(item => item.id === id);
    if (!scene) return;
    if (!auth.isAuthenticated()) {
      const replyMap = {
        receipt: '【示例预览】拍农资小票后，参谋会自动识别品名、斤数和总额，生成待确认记账卡（如：种子 ¥1,280.00），核对点头后才保存。需要拍你自己的单据时再登录即可。',
        disease: '【示例预览】拍作物病叶后，参谋会结合症状特征给出可能病害和常规防治建议，并提醒按药瓶说明书施药。需要识别你地里的照片时再登录即可。',
        bottle: '【示例预览】拍药瓶或化肥袋后，参谋会帮你整理适用作物、常见亩用量和注意事项。需要识别实物包装时再登录即可。'
      };
      this.setData({
        homeCollect: '',
        collectPulse: false,
        homeWorkspaceActive: true,
        homeSessionTitle: sample.badge,
        msgs: [{ id: 'sample-q', role: 'me', text: scene.title, sample: true }, { id: 'sample-a', role: 'ai', text: replyMap[scene.id] || sample.answer, sample: true }]
      });
      this.emitScrollAnchor('work');
      return;
    }
    this.setData({ homeCollect: '', collectPulse: false, homeSessionTitle: scene.title });
    this.photo({ promptOverride: scene.prompt, titleOverride: scene.title });
  },
  tapAskOption(e) {
    const id = e.currentTarget.dataset.id;
    const item = (this.data.askOptions || []).find(opt => opt.id === id);
    if (!item || !item.prompt) return;
    if (!auth.isAuthenticated()) {
      const replyMap = {
        cost: '【示例预览】示例地块「东地（12亩小麦）」本季已记种子 ¥1,280.00，折合 ¥106.7/亩。登录并记入你自己的账本后，这里会按真实地块统计花销和欠款。',
        weather: '【示例预览】按本地天气窗口：无雨、风力较小时上午 10 点后适合下地打药；大风或降雨前建议错开。登录后可结合你地块位置自动查询逐日预报。',
        crop: '【示例预览】小麦苗发黄常见原因包括缺氮、低温冻害或田间积水，建议先巡田看叶片有没有斑点或霉层，再决定追肥或喷防。登录后可拍照直接帮你诊断。'
      };
      this.setData({
        homeCollect: '',
        collectPulse: false,
        homeWorkspaceActive: true,
        homeSessionTitle: sample.badge,
        msgs: [{ id: 'sample-q', role: 'me', text: item.title, sample: true }, { id: 'sample-a', role: 'ai', text: replyMap[item.id] || sample.answer, sample: true }]
      });
      this.emitScrollAnchor('work');
      return;
    }
    this.setData({ homeCollect: '', collectPulse: false, homeSessionTitle: homeSessions.cleanTitle(item.title, 'ask') });
    this.send(item.prompt, 'manual');
  },
  collectDateLabel(date, today) { return date === today ? '今天 · ' + String(today).slice(5).replace('-', '/') : date; },
  openCollect(kind) {
    let mode = ['plot', 'log', 'cost'].includes(kind) ? kind : 'plot';
    const isGuest = !auth.isAuthenticated();
    const today = U.today();
    const plots = isGuest ? [{ id: 'sample-plot', name: sample.plot + '（示例）' }] : store.plots.all().filter(plot => !plot.deletedAt);
    if (!isGuest && !plots.length && mode !== 'plot') {
      wx.showToast({ title: '先添加一块地', icon: 'none' });
      mode = 'plot';
    }
    const growing = isGuest ? [] : store.seasons.growing();
    const defaultPlot = (growing[0] && growing[0].plotId) || (plots[0] && plots[0].id) || '';
    const rows = plots.map(plot => ({ id: plot.id, name: plot.name, on: false }));
    if (mode === 'cost') rows.push({ id: 'none', name: '不归地块', on: false });
    const selected = mode === 'cost' ? (defaultPlot || 'none') : defaultPlot;
    const cats = C.catsFor('out').map((cat, index) => ({ key: cat.key, name: cat.name, short: COLLECT_SHORT[cat.key] || cat.name, on: index === 0 }));
    const copy = COLLECT_COPY[mode];
    this.pending = null;
    this.setData({
      homeCollect: mode,
      collect: { name: '', area: '', address: '', plotId: mode === 'log' ? selected : '', acts: [], material: '', rate: '', dir: 'out', amount: '', cat: cats[0] ? cats[0].key : '', scopePlotId: mode === 'cost' ? selected : '', note: '', date: today },
      collectError: '',
      collectTitle: copy.title,
      collectDesc: copy.desc,
      collectFrom: copy.from,
      collectCta: copy.cta,
      collectPlots: rows,
      collectPlotIndex: Math.max(0, rows.findIndex(row => row.id === selected)),
      collectActs: COLLECT_ACTS.map(name => ({ name, on: false })),
      collectCats: cats,
      collectNeedMaterial: false,
      collectToday: today,
      collectDateLabel: this.collectDateLabel(today, today),
      collectPulse: true,
      homeWorkspaceActive: true,
      homeSessionTitle: copy.from,
      typing: false,
      homeFocus: false,
      homePrompt: '',
      homeManualKind: mode === 'plot' ? '' : mode
    });
  },
  onCollectInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!this.data.homeCollect || !field) return;
    this.setData({ collect: Object.assign({}, this.data.collect, { [field]: e.detail.value }), collectError: '' });
  },
  pickCollectPlot(e) {
    if (!this.data.homeCollect) return;
    const index = Number(e.detail.value) || 0;
    const row = this.data.collectPlots[index];
    if (!row) return;
    const key = this.data.homeCollect === 'log' ? 'plotId' : 'scopePlotId';
    this.setData({
      collect: Object.assign({}, this.data.collect, { [key]: row.id }),
      collectPlotIndex: index,
      collectError: ''
    });
  },
  tapCollectAct(e) {
    if (this.data.homeCollect !== 'log') return;
    const name = e.currentTarget.dataset.name;
    const acts = this.data.collectActs.map(act => act.name === name ? Object.assign({}, act, { on: !act.on }) : act);
    const picked = acts.filter(act => act.on).map(act => act.name);
    this.setData({ collectActs: acts, collect: Object.assign({}, this.data.collect, { acts: picked }), collectNeedMaterial: picked.includes('施肥') || picked.includes('打药'), collectError: '' });
  },
  tapCollectDir(e) {
    if (this.data.homeCollect !== 'cost') return;
    const dir = e.currentTarget.dataset.dir;
    if (dir !== 'out' && dir !== 'in') return;
    const cats = C.catsFor(dir).map((cat, index) => ({ key: cat.key, name: cat.name, short: COLLECT_SHORT[cat.key] || cat.name, on: index === 0 }));
    this.setData({ collectCats: cats, collect: Object.assign({}, this.data.collect, { dir, cat: cats[0] ? cats[0].key : '' }), collectError: '' });
  },
  tapCollectCat(e) {
    if (this.data.homeCollect !== 'cost') return;
    const key = e.currentTarget.dataset.key;
    this.setData({
      collect: Object.assign({}, this.data.collect, { cat: key }),
      collectCats: this.data.collectCats.map(cat => Object.assign({}, cat, { on: cat.key === key })),
      collectError: ''
    });
  },
  pickCollectDate(e) {
    if (!this.data.homeCollect) return;
    const date = e.detail.value;
    this.setData({ collect: Object.assign({}, this.data.collect, { date }), collectDateLabel: this.collectDateLabel(date, this.data.collectToday) });
  },
  dismissCollect() {
    const kind = this.data.homeCollect;
    if (!kind) return;
    const prompts = { plot: '说说地块名称和亩数', log: '说说哪块地、做了什么', cost: '说说收支、金额和归属' };
    this.setData({ homeCollect: '', collect: null, collectError: '', collectNeedMaterial: false, typing: true, homeFocus: true, homePrompt: prompts[kind] || '问参谋，需要时可说地块名' });
  },
  pickCollectLocation() {
    if (this.data.homeCollect !== 'plot') return;
    wx.navigateTo({
      url: '/subpackages/plot/locate',
      events: {
        picked: pos => {
          if (!pos || this._closed || this.data.homeCollect !== 'plot') return;
          this.setData({ collect: Object.assign({}, this.data.collect, { address: pos.address || '已选位置' }) });
        }
      }
    });
  },
  submitCollect() {
    const kind = this.data.homeCollect;
    const form = this.data.collect;
    if (!kind || !form || this.data.sending) return;
    let text = '';
    if (kind === 'plot') {
      const name = String(form.name || '').trim();
      const area = Number(form.area);
      if (!name) return this.setData({ collectError: '先填一下地块名称' });
      if (!Number.isFinite(area) || !(area > 0)) return this.setData({ collectError: '亩数要填一个大于 0 的数字' });
      text = '新增地块：名称「' + name + '」，经营面积 ' + area + ' 亩' + (form.address ? '，位置：' + form.address : '') + '。请先拟一份地块草稿，保存前给我核对。';
    } else if (kind === 'log') {
      const plot = this.data.collectPlots.find(item => item.id === form.plotId && item.id !== 'none');
      if (!plot) return this.setData({ collectError: '先选一块地' });
      const acts = (form.acts || []).filter(Boolean);
      if (!acts.length) return this.setData({ collectError: '至少选一样今天干的活' });
      const dateText = form.date === this.data.collectToday ? '今天' : form.date;
      const material = String(form.material || '').trim();
      const rate = String(form.rate || '').trim();
      text = dateText + '在「' + plot.name + '」' + acts.join('、') + (material ? '，用了 ' + material + (rate ? ' ' + rate + ' 斤/亩' : '') : '') + (form.note ? '，备注：' + String(form.note).trim() : '') + '。请拟成农事记录草稿，保存前给我核对。';
    } else {
      const amount = Number(String(form.amount || '').replace(/,/g, ''));
      if (!Number.isFinite(amount) || !(amount > 0)) return this.setData({ collectError: '金额要填一个大于 0 的数字' });
      const cat = this.data.collectCats.find(item => item.key === form.cat);
      if (!cat) return this.setData({ collectError: '选一个类目' });
      const dateText = form.date === this.data.collectToday ? '今天' : form.date;
      const scope = form.scopePlotId && form.scopePlotId !== 'none' ? this.data.collectPlots.find(item => item.id === form.scopePlotId) : null;
      text = dateText + (form.dir === 'out' ? '支出 ' : '收入 ') + amount + ' 元，类目「' + cat.name + '」，' + (scope ? '记在「' + scope.name + '」' : '不归地块') + (form.note ? '，备注：' + String(form.note).trim() : '') + '。请拟成账目草稿，保存前给我核对。';
    }
    if (!this.requireLogin() || !this._account || !auth.isAuthenticated()) return;
    const draft = this.data.text;
    this.setData({ homeCollect: '', collect: null, collectError: '', collectNeedMaterial: false });
    this.send(text, 'manual', null);
    if (draft.trim()) {
      this.setData({ text: draft, typing: true });
      this.saveDraft();
    }
  },
  openHomeWeather(e) {
    if (this.data.sending || e.currentTarget.dataset.req !== this._latestHomeRequest) return;
    const plot = this.ctx.plotId && store.plots.get(this.ctx.plotId);
    if (!plot || plot.deletedAt) {
      this.setData({ typing: true, homeFocus: true, homePrompt: '先说想看哪块地的天气' });
      return wx.showToast({ title: '请先在对话中说出地块名', icon: 'none' });
    }
    wx.navigateTo({ url: '/pages/plot-detail/plot-detail?view=weather&plotId=' + encodeURIComponent(plot.id) });
  },
  startHomeTask(e) {
    if (this.data.sending || e.currentTarget.dataset.req !== this._latestHomeRequest) return;
    this.send('转为待办', 'manual', { kind: 'clarify', intent: 'task_create' });
  },
  // 开场提示集 / 常驻快捷条：点一下直接发送
  tapPrompt(e) {
    const t = e.currentTarget.dataset.t;
    if (!t || this.data.sending || this.ctx.homeConversation && e.currentTarget.dataset.req && e.currentTarget.dataset.req !== this._latestHomeRequest) return;
    if (this.ctx.sourcePage === 'plot-detail' && !e.currentTarget.dataset.req) {
      this.setData({ text: t, typing: true, homeFocus: true });
      this.saveDraft();
      return;
    }
    if (this.ctx.homeConversation) this.setData({ homeSuggestions: [] });
    const msgs = this.data.msgs.map(m => (m.prompts ? Object.assign({}, m, { prompts: null }) : m));
    this.setData({ msgs });
    this.send(t);
  },
  tapChip(e) { const t = e.currentTarget.dataset.t; if (t) this.send(t); },
  tapInteraction(e) {
    const label = e.currentTarget.dataset.label;
    const value = e.currentTarget.dataset.value;
    if (!label || !value || this.data.sending || this.ctx.homeConversation && e.currentTarget.dataset.req !== this._latestHomeRequest) return;
    const pending = Object.assign({}, this.pending || {}, { selectedOption: value });
    this.send(label, 'ai', pending);
  },
  openAttachMenu() {
    if (!this.requireLogin()) return;
    if (this.data.sending) return;
    this.setData({ attachMenuOpen: true, homeFocus: false });
  },
  closeAttachMenu() {
    this.setData({ attachMenuOpen: false });
  },
  clearPendingAttachment() {
    this.setData({ pendingAttachment: null });
  },
  _formatFileSize(size) {
    const n = Number(size) || 0;
    if (!n) return '';
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  },
  _pickImageFrom(sourceType) {
    this.setData({ attachMenuOpen: false });
    if (!this.requireLogin() || this.data.sending) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType,
      success: r => {
        const file = (r.tempFiles || [])[0];
        if (!file || !file.tempFilePath || !(file.size > 0) || file.size > 5 * 1024 * 1024 || !/\.(jpe?g|png|webp)$/i.test(file.tempFilePath)) {
          return wx.showToast({ title: '请选择5MB以内的JPG、PNG或WebP图片', icon: 'none' });
        }
        if (this._closed || !this._account || this.data.sending || wx.getStorageSync('guyuji_openid') !== this._account) return;
        this.setData({
          pendingAttachment: { kind: 'image', path: file.tempFilePath, size: file.size, name: sourceType[0] === 'camera' ? '拍摄的照片' : '相册图片', sizeLabel: this._formatFileSize(file.size) },
          typing: true,
          homeFocus: false
        });
      },
      fail: error => {
        if (/cancel/i.test(error && (error.errMsg || error.message) || '')) return;
        wx.showToast({ title: '图片未打开，请重试', icon: 'none' });
      }
    });
  },
  pickAttachCamera() { this._pickImageFrom(['camera']); },
  pickAttachAlbum() { this._pickImageFrom(['album']); },
  pickAttachFile() {
    this.setData({ attachMenuOpen: false });
    if (!this.requireLogin() || this.data.sending) return;
    if (typeof wx.chooseMessageFile !== 'function') {
      return wx.showToast({ title: '当前环境不支持选文件', icon: 'none' });
    }
    wx.chooseMessageFile({
      count: 1,
      type: 'all',
      extension: ['txt', 'csv', 'tsv', 'md', 'json', 'log', 'docx', 'xlsx', 'pdf', 'jpg', 'jpeg', 'png', 'webp'],
      success: r => {
        const file = (r.tempFiles || [])[0];
        if (!file || !file.path) return;
        const name = String(file.name || '附件').trim();
        const extMatch = name.toLowerCase().match(/\.([a-z0-9]+)$/);
        const ext = extMatch ? extMatch[1] : '';
        if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
          if (!(file.size > 0) || file.size > 5 * 1024 * 1024) return wx.showToast({ title: '请选择5MB以内的JPG、PNG或WebP图片', icon: 'none' });
          this.setData({ pendingAttachment: { kind: 'image', path: file.path, size: file.size, name, sizeLabel: this._formatFileSize(file.size) }, typing: true, homeFocus: false });
          return;
        }
        const supported = ['txt', 'csv', 'tsv', 'md', 'json', 'log', 'docx', 'xlsx', 'pdf'];
        if (!supported.includes(ext)) return wx.showToast({ title: '暂支持图片或 TXT/CSV/Word/Excel/PDF', icon: 'none' });
        if (!(file.size > 0) || file.size > 2 * 1024 * 1024) return wx.showToast({ title: '文件请控制在 2MB 以内', icon: 'none' });
        this.setData({ pendingAttachment: { kind: 'file', path: file.path, size: file.size, name, ext, sizeLabel: this._formatFileSize(file.size) }, typing: true, homeFocus: false });
      },
      fail: error => {
        if (/cancel/i.test(error && (error.errMsg || error.message) || '')) return;
        wx.showToast({ title: '未选择文件，请重试', icon: 'none' });
      }
    });
  },
  _sendDocumentFile(att, caption) {
    if (!this.requireLogin() || this.data.sending || !att || !att.path) return;
    if (this._closed || !this._account || wx.getStorageSync('guyuji_openid') !== this._account) return;
    const textExts = ['txt', 'csv', 'tsv', 'md', 'json', 'log'];
    const encoding = textExts.includes(att.ext) ? 'utf8' : 'base64';
    const promptText = String(caption || '').trim() || ('查看文件：' + att.name);
    const sessionTitle = homeSessions.cleanTitle(caption || att.name, 'ask');
    this.ctx.sessionIntent = 'ask';
    this.ctx.sessionTitle = sessionTitle;
    try { chatlog.saveSessionMeta(this.ctx, { title: sessionTitle, intent: 'ask', createdAt: Date.now() }); } catch (e) {}
    this.setData({ sending: true, homeCollect: '', collectPulse: false, ...(this.embedded && this.ctx.homeConversation ? { homeWorkspaceActive: true, homeSessionTitle: sessionTitle } : {}) });
    this.emitScrollAnchor('work');
    this._sent = true;
    const reqId = this.newRequest();
    this._activeReqId = reqId;
    const originScene = advisorHub.normalizeScene(this.ctx.originScene, this.ctx.sourcePage);
    if (this.ctx.homeConversation) {
      this._latestHomeRequest = reqId;
      this.setData({ latestHomeRequest: reqId, homeSuggestions: [] });
      homeSessions.saveActiveTask(this._account, { reqId, threadKey: chatlog.threadKey(this.ctx), title: sessionTitle, intent: 'ask', status: 'running' });
    }
    advisorHub.startTask({ reqId, threadKey: chatlog.threadKey(this.ctx), title: sessionTitle, intent: 'ask', originScene, scopeLabel: entry.contextLabel(this.ctx), context: this.ctx });
    this.push({ id: 'user:' + reqId, role: 'me', kind: 'file', fileName: att.name, text: promptText, reqId, source: 'ai', originScene, scopeLabel: entry.contextLabel(this.ctx) });
    const thinking = this.push({ id: 'pending:' + reqId, role: 'ai', reqId, thinking: true, thinkOpen: true });
    this.startThinkTimer(thinking);
    const prior = this.history.slice();
    if (!this.ctx.homeConversation) this.history.push({ role: 'user', content: promptText });
    if (this.history.length > 12) this.history = this.history.slice(-12);
    if (!this.persist()) { this.stopThinkTimer(); this.setData({ sending: false }); return; }
    try { chatlog.trackRequest(this.ctx, reqId, 'ai'); } catch (error) { this.stopThinkTimer(); this.setData({ sending: false, syncError: '暂时无法保存，请保留当前页面并重试' }); return; }
    this.setData({ text: '', voiceReview: false, homeFocus: false });
    this.saveDraft();
    let content = '';
    try { content = wx.getFileSystemManager().readFileSync(att.path, encoding); } catch (e) {}
    if (!content) return this.reply({ reply: '文件读取失败，请重新选择后再发。', cards: [], status: 'failed' }, thinking, reqId);
    const requestThread = chatlog.threadKey(this.ctx), generation = this._sessionGeneration;
    this.startProgressPoll(thinking, reqId);
    activity.record('ai_requested', { source: 'ai', reqId, status: 'requested' });
    chat.askFile(caption || '', { name: att.name, ext: att.ext, encoding, content }, this.ctx, reqId, prior).then(res => {
      if (generation !== this._sessionGeneration || chatlog.threadKey(this.ctx) !== requestThread) return;
      if (!this.ctx.homeConversation && !this._closed && res && res.reply && res.status === 'succeeded') {
        this.history.push({ role: 'assistant', content: res.reply });
        if (this.history.length > 12) this.history = this.history.slice(-12);
      }
      this.reply(res, thinking, reqId);
    }).catch(() => { if (generation === this._sessionGeneration && chatlog.threadKey(this.ctx) === requestThread) this.reply({ reply: '参谋正在云端处理，切页或退出也不影响，完成后自动显示。', cards: [], status: 'running' }, thinking, reqId); });
  },
  _sendImageFile(path, size, opts) {
    opts = opts || {};
    if (this._closed || !this._account || this.data.sending || wx.getStorageSync('guyuji_openid') !== this._account) return;
    const caption = String(opts.promptOverride !== undefined ? opts.promptOverride : (this.data.text || '')).trim();
    const promptText = caption || '查看图片';
    const sessionTitle = opts.titleOverride || (caption && caption !== '查看图片' ? homeSessions.cleanTitle(caption, 'photo') : '拍照识别');
    this.ctx.sessionIntent = 'photo';
    this.ctx.sessionTitle = sessionTitle;
    try { chatlog.saveSessionMeta(this.ctx, { title: sessionTitle, intent: 'photo', createdAt: Date.now() }); } catch (e) {}
    this.setData({ sending: true, homeCollect: '', collectPulse: false, ...(this.embedded && this.ctx.homeConversation ? { homeWorkspaceActive: true, homeSessionTitle: sessionTitle } : {}) });
    this.emitScrollAnchor('work');
    this._sent = true;
    const reqId = this.newRequest();
    this._activeReqId = reqId;
    const originScene = advisorHub.normalizeScene(this.ctx.originScene, this.ctx.sourcePage);
    if (this.ctx.homeConversation) {
      this._latestHomeRequest = reqId;
      this.setData({ latestHomeRequest: reqId, homeSuggestions: [] });
      homeSessions.saveActiveTask(this._account, { reqId, threadKey: chatlog.threadKey(this.ctx), title: sessionTitle, intent: 'photo', status: 'running' });
    }
    advisorHub.startTask({ reqId, threadKey: chatlog.threadKey(this.ctx), title: sessionTitle, intent: 'photo', originScene, scopeLabel: entry.contextLabel(this.ctx), context: this.ctx });
    this.push({ id: 'user:' + reqId, role: 'me', img: path, kind: 'image', text: promptText, reqId, source: 'ai', originScene, scopeLabel: entry.contextLabel(this.ctx) });
    const thinking = this.push({ id: 'pending:' + reqId, role: 'ai', reqId, thinking: true, thinkOpen: true });
    this.startThinkTimer(thinking);
    const prior = this.history.slice();
    if (!this.ctx.homeConversation) this.history.push({ role: 'user', content: promptText });
    if (this.history.length > 12) this.history = this.history.slice(-12);
    if (!this.persist()) { this.stopThinkTimer(); this.setData({ sending: false }); return; }
    try { chatlog.trackRequest(this.ctx, reqId, 'ai'); } catch (error) { this.stopThinkTimer(); this.setData({ sending: false, syncError: '暂时无法保存，请保留当前页面并重试' }); return; }
    if (caption) {
      this.setData({ text: '', voiceReview: false, homeFocus: false });
      this.saveDraft();
    }
    const requestThread = chatlog.threadKey(this.ctx), generation = this._sessionGeneration;
    const sendWithPath = finalPath => {
      if (this._closed || generation !== this._sessionGeneration || chatlog.threadKey(this.ctx) !== requestThread || wx.getStorageSync('guyuji_openid') !== this._account) return;
      let b64 = '';
      try { b64 = wx.getFileSystemManager().readFileSync(finalPath, 'base64'); } catch (e) {}
      if (!b64 && finalPath !== path) {
        try { b64 = wx.getFileSystemManager().readFileSync(path, 'base64'); } catch (e) {}
      }
      if (!b64) return this.reply({ reply: '照片读不出来，再拍一次？', cards: [], status: 'failed' }, thinking, reqId);
      this.startProgressPoll(thinking, reqId);
      activity.record('ai_requested', { source: 'ai', reqId, status: 'requested' });
      chat.askImage(promptText, b64, this.ctx, reqId, prior).then(res => {
        if (generation !== this._sessionGeneration || chatlog.threadKey(this.ctx) !== requestThread) return;
        if (!this.ctx.homeConversation && !this._closed && res && res.reply && res.status === 'succeeded') {
          this.history.push({ role: 'assistant', content: res.reply });
          if (this.history.length > 12) this.history = this.history.slice(-12);
        }
        this.reply(res, thinking, reqId);
      }).catch(() => { if (generation === this._sessionGeneration && chatlog.threadKey(this.ctx) === requestThread) this.reply({ reply: '参谋正在云端处理，切页或退出也不影响，完成后自动显示。', cards: [], status: 'running' }, thinking, reqId); });
    };
    if (size > 500 * 1024 && typeof wx.compressImage === 'function') {
      let settled = false;
      const done = target => { if (settled) return; settled = true; sendWithPath(target || path); };
      try {
        wx.compressImage({
          src: path,
          quality: 72,
          success: res => done(res && res.tempFilePath),
          fail: () => done(path)
        });
      } catch (e) { done(path); }
    } else {
      sendWithPath(path);
    }
  },
  photo(options) {
    if (!this.requireLogin()) return;
    if (this.data.sending) return;
    const opts = options && typeof options === 'object' && !options.currentTarget ? options : {};
    wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['camera', 'album'], success: r => {
      const file = (r.tempFiles || [])[0];
      if (!file || !file.tempFilePath || !(file.size > 0) || file.size > 5 * 1024 * 1024 || !/\.(jpe?g|png|webp)$/i.test(file.tempFilePath)) return wx.showToast({ title: '请选择5MB以内的JPG、PNG或WebP图片', icon: 'none' });
      this._sendImageFile(file.tempFilePath, file.size, opts);
    }, fail: error => {
      if (/cancel/i.test(error && (error.errMsg || error.message) || '')) return;
      this.setData({ typing: true });
      wx.showToast({ title: '图片未打开，请改用文字或重试', icon: 'none' });
    } });
  },

  // ---------- 对话 ----------
  push(m) {
    m.id = m.id || 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    m.at = m.at || Date.now();
    const msgs = this._decorateMessages(this.data.msgs.concat([m]));
    this.setData({ msgs, scrollTo: this._following === false ? '' : m.id });
    this._syncDockView(msgs);
    return m.id;
  },
  // 「思考中…」气泡：点一下展开/收起；展开时能看到已经等了几秒
  toggleThink(e) {
    const id = e.currentTarget.dataset.id;
    const msgs = this.data.msgs.map(m => m.id === id ? Object.assign({}, m, { thinkOpen: !m.thinkOpen }) : m);
    this.setData({ msgs });
  },
  startThinkTimer(id) {
    this.stopThinkTimer();
    const t0 = Date.now();
    this._thinkTimer = setInterval(() => {
      if (this._closed || !auth.isAuthenticated() || wx.getStorageSync('guyuji_openid') !== this._account) { this.stopThinkTimer(); return; }
      const msgs = this.data.msgs.map(m => (m.id === id && m.thinking) ? Object.assign({}, m, { thinkSec: Math.floor((Date.now() - t0) / 1000) }) : m);
      this.setData({ msgs });
    }, 1000);
    if (this._thinkTimer && this._thinkTimer.unref) this._thinkTimer.unref();
  },
  stopThinkTimer() { if (this._thinkTimer) { clearInterval(this._thinkTimer); this._thinkTimer = null; } },
  // 干活实况轮询：思考期间每 2s 问一次 advisorChat{action:'progress'}，把 toolTrace 实时渲染成步骤
  newRequest() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); },
  startProgressPoll(thinkingId, reqId) {
    this.stopProgressPoll();
    reqId = reqId || this.newRequest();
    const cf = wx.cloud && wx.cloud.callFunction;
    if (!cf) return reqId;
    const generation = this._sessionGeneration;
    this._pollTimer = setInterval(() => {
      chatlog.call('getRequest', { reqId }).then(r => {
        if (this._closed || generation !== this._sessionGeneration || wx.getStorageSync('guyuji_openid') !== this._account) return;
        const d = r && r.request;
        if (!d) return;
        if (d.status === 'succeeded' && d.result) {
          this.stopProgressPoll();
          this.reply(chat.responseResult(d.result, this._responseCtxFor(reqId, d)), thinkingId, reqId, d.finishedAt);
          return;
        }
        if (d.status === 'failed' || d.status === 'timed_out') {
          this.stopProgressPoll();
          this.reply(d.result ? chat.responseResult(d.result, this._responseCtxFor(reqId, d)) : { reply: d.status === 'timed_out' ? (d.mas && d.mas.readOnly ? '这次等待超时，可以续跑原任务。' : '这次等待超时，问题已保留。') : '这次没完成，问题已保留。', cards: [], status: d.status === 'timed_out' && d.mas && d.mas.readOnly ? 'retryable' : d.status }, thinkingId, reqId, d.finishedAt || d.deadlineAt);
          return;
        }
        if (!Array.isArray(d.toolNames) || !d.toolNames.length) return;
        advisorHub.updateTaskProgress(reqId, d.toolNames);
        const liveSteps = parseTrace(d.toolNames).slice(-3);
        if (!liveSteps.length) return;
        const msgs = this.data.msgs.map(m => (m.id === thinkingId && m.thinking) ? Object.assign({}, m, { liveSteps }) : m);
        this.setData({ msgs, scrollTo: this._following === false ? '' : thinkingId });
        this._syncDockView(msgs);
      }).catch(() => {});
    }, 2500);
    if (this._pollTimer && this._pollTimer.unref) this._pollTimer.unref();
    return reqId;
  },
  stopProgressPoll() { if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; } },
  startPendingPoll(reqId) {
    if (!reqId) return;
    const cf = wx.cloud && wx.cloud.callFunction;
    if (!cf) return;
    if (this._pendingPollReqId === reqId && this._pendingPollTimer) return;
    this.stopPendingPoll();
    this._pendingPollReqId = reqId;
    const generation = this._sessionGeneration;
    let tries = 0;
    let misses = 0;
    this._pendingPollTimer = setInterval(() => {
      if (this._closed || generation !== this._sessionGeneration || wx.getStorageSync('guyuji_openid') !== this._account) {
        this.stopPendingPoll();
        return;
      }
      tries += 1;
      if (tries > 48) { this.stopPendingPoll(); return; }
      chatlog.call('getRequest', { reqId }).then(r => {
        if (this._closed || generation !== this._sessionGeneration || wx.getStorageSync('guyuji_openid') !== this._account) return;
        const d = r && r.request;
        if (!d) {
          misses += 1;
          if (misses >= 3) this.stopPendingPoll();
          return;
        }
        misses = 0;
        if (Array.isArray(d.toolNames) && d.toolNames.length) {
          advisorHub.updateTaskProgress(reqId, d.toolNames);
          const liveSteps = parseTrace(d.toolNames).slice(-3);
          const nextMsgs = this.data.msgs.map(m => (m.reqId === reqId && m.role === 'ai' && m.status !== 'succeeded') ? Object.assign({}, m, { thinking: true, thinkOpen: true, liveSteps }) : m);
          this.setData({ msgs: nextMsgs });
          this._syncDockView(nextMsgs);
        }
        if (d.status === 'succeeded' && d.result) {
          this.stopPendingPoll();
          this.reply(chat.responseResult(d.result, this._responseCtxFor(reqId, d)), null, reqId, d.finishedAt);
        } else if (d.status === 'failed' || d.status === 'timed_out') {
          this.stopPendingPoll();
          this.reply(d.result ? chat.responseResult(d.result, this._responseCtxFor(reqId, d)) : { reply: d.status === 'timed_out' ? (d.mas && d.mas.readOnly ? '这次等待超时，可以续跑原任务。' : '这次等待超时，问题已保留。') : '这次没完成，问题已保留。', cards: [], status: d.status === 'timed_out' && d.mas && d.mas.readOnly ? 'retryable' : d.status }, null, reqId, d.finishedAt || d.deadlineAt);
        }
      }).catch(() => {});
    }, 2500);
    if (this._pendingPollTimer && this._pendingPollTimer.unref) this._pendingPollTimer.unref();
  },
  stopPendingPoll() {
    if (this._pendingPollTimer) { clearInterval(this._pendingPollTimer); this._pendingPollTimer = null; }
    this._pendingPollReqId = '';
  },
  send(text, source, pendingOverride) {
    if (!this.requireLogin()) return;
    if (!this._account && auth.isAuthenticated()) {
      this._account = wx.getStorageSync('guyuji_openid') || (auth.state() && auth.state().openid) || '';
    }
    if (this.ctx.historyOnly) return wx.showToast({ title: '旧会话范围无法恢复，请重新选择范围', icon: 'none' });
    if (this.data.sending || !this._account || !auth.isAuthenticated()) return;
    if (this.ctx.ledgerRange) {
      const range = require('./ledger-range.js').normalize(this.ctx.ledgerRange);
      if (range.filter.currentGrowing) {
        const current = require('./ledger-range.js').normalize(this.ctx.ledgerRange);
        if (chatlog.threadKey({ ledgerRange: current }) !== chatlog.threadKey(this.ctx)) {
          const draft = this.data.text;
          this.onUnload();
          this.onLoad(Object.assign({}, this.ctx, { ledgerRange: current, rangeSnapshot: null }));
          this.setData({ text: draft });
        }
        this.ctx.ledgerRange = current;
      }
      this.ctx.rangeSnapshot = require('./ledger-range.js').snapshot(range);
    }
    if (this.embedded && this.ctx.homeConversation) {
      const intent = this.ctx.sessionIntent || (this.data.voiceReview ? 'voice' : 'ask');
      const title = this.ctx.sessionTitle && !['拍照识别', '记农活', '记账', '问参谋', '新增地块'].includes(this.ctx.sessionTitle)
        ? this.ctx.sessionTitle
        : homeSessions.cleanTitle(text, intent);
      this.ctx.sessionIntent = intent;
      this.ctx.sessionTitle = title;
      try { chatlog.saveSessionMeta(this.ctx, { title, intent, createdAt: Date.now() }); } catch (e) {}
      this.setData({ homeWorkspaceActive: true, homeSessionTitle: title });
      this.emitScrollAnchor('work');
    }
    this.setData({ sending: true });
    if (this.data.mode === 'dock' && !this.data.sheetOpen) this._setDockSheet(true, 'half');
    const reqId = this.newRequest();
    this._activeReqId = reqId;
    const originScene = advisorHub.normalizeScene(this.ctx.originScene, this.ctx.sourcePage);
    const titleForTask = this.ctx.sessionTitle || homeSessions.cleanTitle(text, this.ctx.sessionIntent || 'ask');
    if (this.ctx.homeConversation) {
      this._latestHomeRequest = reqId;
      this.setData({ latestHomeRequest: reqId, homeSuggestions: [] });
      homeSessions.saveActiveTask(this._account, { reqId, threadKey: chatlog.threadKey(this.ctx), title: titleForTask, intent: this.ctx.sessionIntent || 'ask', status: 'running' });
    }
    advisorHub.startTask({ reqId, threadKey: chatlog.threadKey(this.ctx), title: titleForTask, intent: this.ctx.sessionIntent || 'ask', originScene, scopeLabel: entry.contextLabel(this.ctx), context: this.ctx });
    this._sent = true;
    if (this.data.chips.length) this.setData({ chips: [] });
    this.push({ id: 'user:' + reqId, role: 'me', text, reqId, source: source || 'manual', originScene, scopeLabel: entry.contextLabel(this.ctx) });
    const thinking = this.push({ id: 'pending:' + reqId, role: 'ai', reqId, thinking: true, thinkOpen: true });
    this.startThinkTimer(thinking);
    const prior = this.history.slice();
    if (!this.ctx.homeConversation) this.history.push({ role: 'user', content: text });
    if (this.history.length > 12) this.history = this.history.slice(-12);
    if (!this.persist()) { this.stopThinkTimer(); this.setData({ sending: false }); return; }
    try { chatlog.trackRequest(this.ctx, reqId, source); } catch (error) { this.stopThinkTimer(); this.setData({ sending: false, syncError: '暂时无法保存，请保留当前页面并重试' }); return; }
    this.setData({ text: '', voiceReview: false, homeFocus: false });
    this.saveDraft();
    this.startProgressPoll(thinking, reqId);
    activity.record('ai_requested', { source: source || 'manual', reqId, status: 'requested' });
    const requestThread = chatlog.threadKey(this.ctx), generation = this._sessionGeneration;
    chat.ask(text, this.ctx, pendingOverride || this.pending, prior, reqId, source).then(r => {
      if (generation !== this._sessionGeneration || chatlog.threadKey(this.ctx) !== requestThread) return;
      if (!this.ctx.homeConversation && !this._closed && r.reply && r.status === 'succeeded') this.history.push({ role: 'assistant', content: r.reply });
      if (this.history.length > 12) this.history = this.history.slice(-12);
      this.reply(r, thinking, reqId);
    }).catch(() => { if (generation === this._sessionGeneration && chatlog.threadKey(this.ctx) === requestThread) this.reply({ reply: '连接中断，请查询结果。', cards: [], status: 'running' }, thinking, reqId); });
  },
  reply(r, replaceId, reqId, timestamp) {
    if (wx.getStorageSync('guyuji_openid') !== this._account || this._authGeneration !== undefined && auth.state().generation !== this._authGeneration) return;
    reqId = reqId || r.reqId;
    if (this._closed) {
      const local = chatlog.load(this.ctx) || { msgs: [], cards: {} };
      if (!chatlog.load(this.ctx)) return;
      if (r.status === 'succeeded') {
        const fullCards = Object.assign({}, local.cards);
        (r.cards || []).forEach(card => { fullCards[card.id] = card; });
        const originScene = advisorHub.normalizeScene(this.ctx.originScene, this.ctx.sourcePage);
        chatlog.save(this.ctx, { msgs: local.msgs.concat([{ id: 'ai:' + reqId, role: 'ai', text: r.reply || '', reqId, at: timestamp || Date.now(), cards: r.cards || [], toolNames: r.toolNames || [], status: r.status, model: r.model, references: r.references || [], effectiveScope: r.effectiveScope, interaction: r.interaction || null, evidenceRefs: r.evidenceRefs || [], prompts: r.suggestions || [], originScene, scopeLabel: (r.effectiveScope && r.effectiveScope.label) || entry.contextLabel(this.ctx), homeScopeRequired: this.ctx.homeConversation === true }]), cards: fullCards });
        chatlog.flush().catch(() => {});
        if (this.ctx.homeConversation) {
          const prev = homeSessions.loadActiveTask(this._account);
          if (prev && prev.reqId === reqId) homeSessions.saveActiveTask(this._account, { ...prev, status: 'succeeded' });
        }
        advisorHub.finishTask(reqId, 'succeeded');
      }
      return;
    }
    if (this._activeReqId === reqId || !this._activeReqId) {
      this.stopThinkTimer();
      this.stopProgressPoll();
      this.setData({ sending: false });
    }
    if (r.status === 'succeeded' || r.status === 'failed' || r.status === 'timed_out') {
      if (this._pendingPollReqId === reqId) this.stopPendingPoll();
      if (this.ctx.homeConversation) homeSessions.clearActiveTask(this._account, reqId);
      advisorHub.finishTask(reqId, r.status);
      if (r.status === 'succeeded' && (this.data.mode === 'stream' || this.data.sheetOpen || this.data.mode === 'standalone')) {
        advisorHub.markTaskSeen(reqId);
      }
    }
    const already = this.data.msgs.find(message => message.id === 'ai:' + reqId && message.status === 'succeeded');
    if (already) {
      let repaired = false;
      if (this.ctx.homeConversation && r.status === 'succeeded' && r.effectiveScope && !already.effectiveScope) {
        const latest = this._latestHomeRequest === reqId;
        Object.assign(already, { effectiveScope: r.effectiveScope, scopeLabel: r.effectiveScope.label, ...(latest ? { interaction: r.interaction, prompts: r.suggestions || [] } : {}) });
        if (latest) {
          this.applyHomeTranscript(this.data.msgs);
        this.setData({ homeSuggestions: r.suggestions?.length ? r.suggestions : chat.chipsFor(this.ctx) });
        }
        this.setData({ msgs: this.data.msgs.slice() });
        repaired = true;
      }
      for (const card of r.cards || []) {
        const previous = this.cards[card.id], receipt = chatlog.actionReceipt(card);
        if (previous && card.canonicalCommand === true && !previous.canonicalCommand && !(receipt && receipt.command) && (previous.draftVersion || 1) === (card.draftVersion || 1)) {
          this.cards[card.id] = Object.assign({}, card, { state: previous.state || 'open' });
          repaired = true;
        }
      }
      if (repaired) { this.persist(); this.reconcileCards().catch(() => {}); }
      if (r.status === 'succeeded' && (r.cards || []).length && !(already.cards || []).length) {
        (r.cards || []).forEach(card => { this.cards[card.id] = card; });
        already.cards = r.cards.map(card => this.viewCard(card));
        this.setData({ msgs: this.data.msgs.slice() });
        this.persist();
      }
      return;
    }
    const latest = !this.ctx.homeConversation || this.data.msgs.filter(message => message.role === 'me' && message.reqId).slice(-1)[0]?.reqId === reqId;
    const msgs = this.data.msgs.filter(m => m.id !== replaceId && m.id !== 'pending:' + reqId && m.id !== 'ai:' + reqId && !(m.thinking && (!m.reqId || m.reqId === reqId))).map(m => latest && m.prompts ? Object.assign({}, m, { prompts: null }) : m);
    this.setData({ msgs });
    // 补槽位：改写已有卡片
    if (r.fill) {
      const card = this.cards[r.fill.cardId];
      if (card) { const nc = chat.fillCard(card, r.fill); this.cards[nc.id] = nc; this.replaceCard(nc); }
    }
    const cards = (r.cards || []).map(c => { this.cards[c.id] = c; return this.viewCard(c); });
    const text = r.reply || '';
    const originScene = advisorHub.normalizeScene(this.ctx.originScene, this.ctx.sourcePage);
    this.push({ id: ['running', 'retryable', 'needs_image'].includes(r.status) ? 'pending:' + reqId : reqId ? 'ai:' + reqId : undefined, role: 'ai', reqId, status: r.status || 'succeeded', thinking: r.status === 'running', thinkOpen: r.status === 'running', model: r.model || '', at: timestamp || Date.now(), text, nodes: md.mdNodes(text), toolNames: r.toolNames || [], trace: r.trace || null, stepsOpen: false, list: r.list || null, references: r.references || [], interaction: latest ? r.interaction || null : null, evidenceRefs: r.evidenceRefs || [], prompts: latest ? r.suggestions || [] : [], effectiveScope: r.effectiveScope || null, scopeLabel: (r.effectiveScope && r.effectiveScope.label) || entry.contextLabel(this.ctx), originScene, homeScopeRequired: this.ctx.homeConversation === true, cards });
    if (r.status === 'running' && reqId && !this._closed) {
      this.startThinkTimer('pending:' + reqId);
      this.startPendingPoll(reqId);
    }
    if (r.ask) this.push({ role: 'ai', text: r.ask, nodes: md.mdNodes(r.ask) });
    if (this.ctx.homeConversation && latest && r.status === 'succeeded') {
      this.applyHomeTranscript(this.data.msgs);
      this.setData({ homeSuggestions: r.suggestions?.length ? r.suggestions : chat.chipsFor(this.ctx) });
    }
    if (!this.ctx.homeConversation) {
      if (r.interaction) this.pending = r.interaction.kind === 'clarify' ? r.interaction : null;
      else this.pending = r.pending || (r.fill ? null : this.pending && r.cards && r.cards.length ? null : this.pending);
      if (r.pending) this.pending = r.pending;
    }
    if (r.interaction && r.interaction.kind === 'clarify') activity.record('ai_clarification_shown', { source: 'ai', reqId: reqId || '', status: 'pending', entityType: 'request', entityId: r.interaction.slot || 'unknown' });
    cards.forEach(card => activity.record('ai_draft_created', { source: 'ai', reqId: card.reqId || reqId || '', status: 'created', entityType: 'action', entityId: card.type }));
    this.persist();
    chatlog.flush().then(() => this.updateSync()).catch(() => this.setData({ syncError: '保存未完成，请保留当前页面并重试' }));
    if (!r.status || ['succeeded', 'failed', 'timed_out'].includes(r.status)) activity.record(r.status === 'succeeded' ? 'ai_succeeded' : 'ai_failed', { source: 'ai', reqId: reqId || '', status: r.status || 'succeeded' });
  },
  toggleReason(e) {
    const id = e.currentTarget.dataset.id;
    const msgs = this.data.msgs.map(m => (m.id === id ? Object.assign({}, m, { reasonOpen: !m.reasonOpen }) : m));
    this.setData({ msgs });
  },
  toggleSteps(e) {
    const id = e.currentTarget.dataset.id;
    const msgs = this.data.msgs.map(m => (m.id === id ? Object.assign({}, m, { stepsOpen: !m.stepsOpen }) : m));
    this.setData({ msgs });
  },
  toggleEvidence(e) {
    const id = e.currentTarget.dataset.id;
    const msgs = this.data.msgs.map(m => (m.id === id ? Object.assign({}, m, { evidenceOpen: !m.evidenceOpen }) : m));
    this.setData({ msgs });
  },
  // 卡片视图：rows 里 {old, now} 显示为「改前 → 改后」
  viewCard(c) {
    const card = this.cards[c.id] || c;
    const receipt = chatlog.actionReceipt(card);
    const target = receipt?.targets?.[0];
    const type = card.type || '';
    const aliases = { stage: 'season', harvest: 'season', debt: 'cost', grainSale: 'cost' };
    const kind = aliases[type.split('.')[0]] || type.split('.')[0];
    const targetKind = aliases[target?.entityType] || target?.entityType;
    const hasOriginal = !!(target && ['cost', 'log', 'task', 'season', 'plot'].includes(targetKind) && target.entityId && (!type.endsWith('.create') || ['completed', 'cloudApplied', 'localSavedAwaitingSync'].includes(receipt.status)) || !type.endsWith('.create') && ['cost', 'log', 'task', 'season', 'plot'].includes(kind) && card.payload?.[kind + 'Id']);
    return { editable: /^(cost|log)\.(create|update)$/.test(c.type), taskPreview: this.ctx.homeConversation && c.type === 'task.create', id: c.id, tag: c.tag, tagCls: c.tagCls, title: c.title, ok: this.ctx.homeConversation && c.type === 'task.create' ? '确认加入' : c.ok, warn: c.warn || '', state: c.state || 'open', draftVersion: c.draftVersion || 1,
      moreOpen: !!c.moreOpen, hasOriginal,
      rows: (c.rows || []).map(r => (typeof r === 'string' ? { text: r } : r.text !== undefined ? r : { old: r.old, now: r.now })) };
  },
  toggleCardMore(e) {
    const id = e.currentTarget.dataset.id;
    const msgs = this.data.msgs.map(message => message.cards ? Object.assign({}, message, { cards: message.cards.map(card => card.id === id ? Object.assign({}, card, { moreOpen: !card.moreOpen, hasOriginal: this.viewCard(this.cards[id] || card).hasOriginal }) : card) }) : message);
    this.setData({ msgs });
  },
  replaceCard(nc) {
    const v = this.viewCard(nc);
    const msgs = this.data.msgs.map(m => (m.cards ? Object.assign({}, m, { cards: m.cards.map(x => (x.id === nc.id ? v : x)) }) : m));
    this.setData({ msgs });
  },
  cardOpen(id) {
    let open = false;
    (this.data.msgs || []).forEach(m => (m.cards || []).forEach(c => { if (c.id === id && c.state === 'open') open = true; }));
    return open;
  },
  noteCard(card, verb) {
    if (this.ctx.homeConversation && !this.data.msgs.some(message => message.reqId === card.reqId && message.effectiveScope?.scopeDigest === this.ctx.scopeDigest)) return;
    const line = (verb + '：' + (card.tag || '') + ' ' + (card.title || card.type || '')).slice(0, 80);
    this.history.push({ role: 'assistant', content: line });
    if (this.history.length > 12) this.history = this.history.slice(-12);
  },
  closeTaskPreview(e) { if (this.cardOpen(e.currentTarget.dataset.id)) this.setCardState(e.currentTarget.dataset.id, 'closed'); },
  reopenTaskPreview(e) {
    const id = e.currentTarget.dataset.id;
    if (this.cards[id]?.type === 'task.create' && this.data.msgs.some(message => (message.cards || []).some(card => card.id === id && card.state === 'closed'))) this.setCardState(id, 'open');
  },
  setCardState(id, state) {
    const msgs = this.data.msgs.map(m => (m.cards ? Object.assign({}, m, { cards: m.cards.map(x => (x.id === id ? Object.assign({}, x, { state, saveState: state === 'done' ? this.cardSaveState(this.cards[id]) : '' }) : x)) }) : m));
    this.setData({ msgs });
    this._syncDockView(msgs);
    this.persist();
  },
  async confirm(e) {
    const id = e.currentTarget.dataset.id;
    const card = this.cards[id];
    if (!card || !this.cardOpen(id) || this._busy === id) return;
    const dedicated = chat.dedicatedRoute(card);
    if (dedicated) {
      let token;
      this._busy = id;
      try { token = await require('./advisor-entry.js').prepareReview(card); }
      catch (error) { return wx.showToast({ title: '目标已变化，请重新核对草稿', icon: 'none' }); }
      finally { this._busy = ''; }
      return wx.navigateTo({ url: dedicated.url + '&reviewToken=' + encodeURIComponent(token), fail: () => wx.showToast({ title: '核对页未打开，请从原页面进入', icon: 'none' }) });
    }
    this.setCardState(id, 'confirming');
    if (card.type === 'plot.locate') {
      this._busy = id;
      const generation = this._sessionGeneration, account = this._account, authGeneration = auth.state().generation;
      const plotId = card.payload.plotId, plotBefore = JSON.stringify(store.plots.get(plotId));
      const selection = this._locationSelection = (this._locationSelection || 0) + 1;
      let settled = false;
      const current = () => !this._closed && generation === this._sessionGeneration && account === this._account && account === wx.getStorageSync('guyuji_openid') && authGeneration === auth.state().generation && selection === this._locationSelection && this.cards[id] === card && card.payload.plotId === plotId && this._busy === id;
      wx.chooseLocation({
        success: async (loc) => {
          if (settled || !current()) return;
          settled = true;
          const plot = store.plots.get(plotId);
          if (!plot || JSON.stringify(plot) !== plotBefore) {
            this._busy = ''; this.setCardState(id, 'open');
            return wx.showToast({ title: plot ? '这块地已变化，请重新核对位置' : '找不到这块地', icon: 'none' });
          }
          const capturedAt = Date.now();
          let result;
          try { result = await chat.executeConfirmed(card, undefined, { selectedPosition: { lat: loc.latitude, lng: loc.longitude, address: loc.name || loc.address || '', source: 'user_selected', accuracy: loc.accuracy, capturedAt }, selectionReceiptId: 'selected:' + capturedAt }); }
          catch (error) { if (current()) { this._busy = ''; this.setCardState(id, 'uncertain'); } return; }
          if (!current()) return;
          this._busy = '';
          if (!result.ok) return this.setCardState(id, 'uncertain');
          this.noteCard(card, '农户已选位置');
          this.setCardState(id, 'done');
          this.trackActionCompletion(card);
        },
        fail: () => {
          if (settled || !current()) return;
          settled = true;
          this._busy = ''; this.setCardState(id, 'open'); wx.showToast({ title: '没选成位置，尚未保存，可重选', icon: 'none' });
        }
      });
      return;
    }
    this._busy = id;
    let r;
    try { r = await chat.executeConfirmed(card); }
    catch (error) {
      this._busy = '';
      const recovery = chat.confirmationError(error);
      this.setCardState(id, recovery.retryable ? 'open' : 'uncertain');
      return wx.showToast({ title: recovery.message, icon: 'none' });
    }
    this._busy = '';
    if (!r.ok) { this.setCardState(id, r.uncertain ? 'uncertain' : 'open'); return wx.showToast({ title: r.uncertain ? '需先核对执行结果' : '没改成，可核对后重试', icon: 'none' }); }
    this.noteCard(card, '农户已确认');
    this.setCardState(id, 'done');
    try { chatlog.saveSessionMeta(this.ctx, { badge: homeSessions.badgeForActionType(card.type) }); } catch (e) {}
    this.trackActionCompletion(card);
    advisorHub.notifyDataChanged(card.type);
    if (this.triggerEvent) this.triggerEvent('datachanged', { kind: card.type, cardId: card.id });
    wx.vibrateShort && wx.vibrateShort({ type: 'light' });
    // 新建 / 调整任务后，刷新一下相关季
    const sid = (card.payload && (card.payload.seasonId || (card.payload.seasonIds || [])[0])) || (store.tasks.get((card.payload || {}).taskId || '') || {}).seasonId;
      if (sid && card.type !== 'log.create' && card.type !== 'plot.create') advisor.onSeasonChanged(sid);
  },
  trackActionCompletion(card) {
    const receipt = chatlog.actionReceipt(card);
    let status = 'completed';
    if (receipt && receipt.commandId) {
      const command = store.business.entry(receipt.commandId);
      status = command && command.status === 'cloudApplied' ? 'synced' : 'pending';
    } else if (receipt) {
      const current = sync.status();
      status = receipt.status === 'completed' && current.enabled && current.syncedAt && !current.dirty ? 'synced' : 'pending';
    }
    const target = receipt && receipt.targets && receipt.targets[0] || {};
    activity.record('ai_action_completed', { source: 'ai', reqId: card.reqId || '', status, entityType: target.entityType || card.type.split('.')[0], entityId: target.entityId || card.id });
  },
  feedback(e) {
    const reqId = e.currentTarget.dataset.req;
    const value = e.currentTarget.dataset.value;
    if (!reqId || !['helpful', 'unhelpful'].includes(value)) return;
    let changed = false;
    const msgs = this.data.msgs.map(message => {
      if (message.reqId !== reqId || message.feedback) return message;
      changed = true;
      return Object.assign({}, message, { feedback: value });
    });
    if (!changed) return;
    activity.record('ai_answer_feedback', { source: 'ai', reqId, status: value, entityType: 'request', entityId: reqId });
    this.setData({ msgs });
    this.persist();
  },
  async syncAndRetry(e) {
    if (!this.requireLogin() || this.data.sending) return;
    const reqId = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.req;
    if (wx.showToast) wx.showToast({ title: '正在同步…', icon: 'none' });
    try {
      const result = await sync.syncAll();
      this.updateSync();
      if (!result || !result.ok) {
        const msg = result && result.conflicts ? '仍有记录冲突，请稍后重试' : '同步未完成，请检查网络后再试';
        if (wx.showToast) wx.showToast({ title: msg, icon: 'none' });
        return;
      }
      if (wx.showToast) wx.showToast({ title: '已同步，可继续提问', icon: 'none' });
      const userMsg = reqId && (this.data.msgs || []).find(m => m.role === 'me' && m.reqId === reqId && m.text);
      if (userMsg && !userMsg.img && userMsg.kind !== 'file') this.send(userMsg.text, userMsg.source || 'manual');
    } catch (error) {
      if (wx.showToast) wx.showToast({ title: '同步失败，请检查网络', icon: 'none' });
    }
  },
  openManual(e) {
    const kind = e.currentTarget.dataset.kind;
    if (!['log', 'cost'].includes(kind) || !this.requireLogin()) return;
    const seasonId = e.currentTarget.dataset.season || this.pending && this.pending.draft && this.pending.draft.seasonId || this.ctx.seasonId || '';
    const open = id => wx.navigateTo({ url: '/pages/' + kind + '-edit/' + kind + '-edit' + (id ? '?seasonId=' + encodeURIComponent(id) : '?chooseSeason=1') });
    const season = seasonId && store.seasons.get(seasonId);
    if (season && !season.deletedAt && (!this.ctx.plotId || this.ctx.plotId === season.plotId)) return open(season.id);
    if (kind === 'cost') return open('');
    const seasons = store.seasons.growing().filter(item => !this.ctx.plotId || item.plotId === this.ctx.plotId);
    if (!seasons.length) return wx.showToast({ title: '暂无可记农事的在种季', icon: 'none' });
    const pick = offset => {
      const page = seasons.slice(offset, offset + 5);
      wx.showActionSheet({ itemList: page.map(item => (store.plots.get(item.plotId) || {}).name + ' · ' + C.cropOf(item.crop).name).concat(offset + 5 < seasons.length ? ['更多种植季'] : []), success: ({ tapIndex }) => {
        if (tapIndex === 5) return pick(offset + 5);
        if (page[tapIndex] && store.seasons.current(page[tapIndex].plotId)?.id === page[tapIndex].id) open(page[tapIndex].id);
      } });
    };
    pick(0);
  },
  async reject(e) {
    const id = e.currentTarget.dataset.id;
    const card = this.cards[id];
    if (!this.cardOpen(id)) return;
    try {
      const result = await chat.cancelConfirmed(card);
      if (result.action && result.action.status !== 'rejected' && result.action.status !== 'cancelled') { this.setCardState(id, 'uncertain'); return; }
    } catch (error) { return wx.showToast({ title: error.code === 'CANCEL_NOT_ALLOWED' ? '已经开始保存，请先核对原记录' : '未保存拒绝，稍后重试', icon: 'none' }); }
    activity.record('ai_action_rejected', { source: 'ai', reqId: card.reqId || '', status: 'rejected' });
    if (card) this.noteCard(card, '农户没同意');
    this.setCardState(id, 'no');
    this.push({ role: 'ai', text: '哪里不对？再说一下。', nodes: md.mdNodes('哪里不对？再说一下。') });
    this.persist();
  },
  cardSaveState(card) {
    if (!card) return '';
    const receipt = chatlog.actionReceipt(card);
    if (receipt && receipt.commandId) {
      const command = store.business.entry(receipt.commandId);
      if (command && command.status === 'cloudApplied') return '已保存';
      if (command && command.status === 'conflict') return '已保存';
      if (command) return '已保存';
      return receipt.status === 'cloudApplied' ? '已保存' : '待确认';
    }
    const targets = receipt && receipt.targets || [];
    const pending = store.outbox();
    if (!targets.length) return '已确认';
    if (targets.some(target => pending.some(item => item.id === target.entityId))) return '已保存';
    const status = sync.status();
    return '已保存';
  },
  requireLogin() {
    if (auth.isAuthenticated()) return true;
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    const page = pages[pages.length - 1];
    auth.requestLogin(page && page.route || 'pages/index/index', page && page.options || {});
    return false;
  },
  checkCard(e) {
    const card = this.cards[e.currentTarget.dataset.id];
    if (!card) return;
    wx.showModal({ title: '核对后再确认', content: (card.rows || []).map(row => typeof row === 'string' ? row : row.text !== undefined ? row.text : row.old + ' → ' + row.now).join('\n') + (card.warn ? '\n' + card.warn : ''), showCancel: false });
  },
  originalRecord(e) {
    const card = this.cards[e.currentTarget.dataset.id];
    if (!card) return;
    const receipt = chatlog.actionReceipt(card);
    const target = receipt && receipt.targets && receipt.targets[0];
    const payload = card.payload || {};
    const targetKind = target && target.entityType || card.type.split('.')[0];
    const kind = { stage: 'season', harvest: 'season', debt: 'cost', grainSale: 'cost' }[targetKind] || targetKind;
    const id = target && target.entityId || payload.costId || payload.logId || payload.taskId || payload.seasonId || payload.plotId;
    const routes = { cost: 'cost-edit', log: 'log-edit', task: 'task', season: 'season' };
    if (!id || kind !== 'plot' && !routes[kind]) return wx.showToast({ title: '尚无原记录，请先核对', icon: 'none' });
    if (kind === 'plot') return wx.navigateTo({ url: '/subpackages/plot/edit?id=' + encodeURIComponent(id) });
    wx.navigateTo({ url: '/pages/' + routes[kind] + '/' + routes[kind] + '?id=' + encodeURIComponent(id) });
  },
  openReference(e) {
    const reference = (this.data.msgs || []).flatMap(message => message.references || []).find(item => item.id === e.currentTarget.dataset.id);
    if (!reference || !store.costs.get(reference.id)) return wx.showToast({ title: '原记录暂不可见，请先查看原设备', icon: 'none' });
    wx.navigateTo({ url: '/pages/cost-edit/cost-edit?id=' + encodeURIComponent(reference.id) });
  },
  edit(e) {
    const card = this.cards[e.currentTarget.dataset.id];
    if (!card || !this.cardOpen(card.id) || !/^(cost|log)\.(create|update)$/.test(card.type)) return;
    const kind = card.type.split('.')[0];
    try {
      const draftToken = entry.putDraft({ kind, payload: card.payload, card, cardId: card.id, context: this.ctx });
      wx.navigateTo({ url: '/pages/' + kind + '-edit/' + kind + '-edit?draftToken=' + encodeURIComponent(draftToken), events: { advisorDraftUpdated: updated => {
        if (this._closed || wx.getStorageSync('guyuji_openid') !== this._account || !this.cardOpen(card.id) || !updated || updated.id !== card.id) return;
        this.cards[card.id] = updated;
        this.replaceCard(updated);
        this.persist();
      } }, fail: () => entry.removeDraft(draftToken) });
    } catch (error) { wx.showToast({ title: '草稿未保存，请留在本页重试', icon: 'none' }); }
  },
  goTaskHead() { this.originalContext(); },
  originalContext() {
    const context = this.ctx;
    const kind = context.taskId ? 'task' : context.seasonId ? 'season' : context.plotId ? 'plot' : '';
    const id = context.taskId || context.seasonId || context.plotId;
    if (kind === 'plot') return wx.navigateTo({ url: '/subpackages/plot/edit?id=' + encodeURIComponent(id) });
    const route = context.taskId ? 'task' : context.seasonId ? 'season' : '';
    if (route) wx.navigateTo({ url: '/pages/' + route + '/' + route + '?id=' + encodeURIComponent(id) });
  }
};

module.exports = definition;

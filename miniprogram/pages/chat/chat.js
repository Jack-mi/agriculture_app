// 跟参谋说：农户与参谋的日常沟通（LUI）
// 对象：任务（新建 / 调整 / 删除 / 完成）+ 地块（问建议→转任务、语音记事、语音记账、校准、查询）+ 记住 / 忘掉
// 进入时可带上下文：?taskId=…（带上这条任务）或 ?seasonId=…（带上这块地）
// 语音：微信同声传译插件（WechatSI）。未在 app.json 配置插件时自动降级为打字输入
const chat = require('../../utils/chat.js');
const store = require('../../utils/store.js');
const advisor = require('../../utils/advisor.js');
const C = require('../../utils/const.js');
const md = require('../../utils/md.js');
const chatlog = require('../../utils/chatlog.js');
const { parseTrace } = require('../../utils/trace.js');
const activity = require('../../utils/activity.js');

let si = null;
try { si = requirePlugin('WechatSI'); } catch (e) { si = null; }

Page({
  data: { head: null, msgs: [], typing: false, text: '', recording: false, hasVoice: !!si, scrollTo: '', chips: [], sending: false, syncPending: 0, syncError: '', hasMore: false, legacyQuarantined: false },

  onLoad(q) {
    this.ctx = { taskId: q.taskId ? decodeURIComponent(q.taskId) : '', seasonId: q.seasonId || '', threadKey: q.threadKey || '' };
    this._account = wx.getStorageSync('guyuji_openid') || '';
    this.pending = null;
    this.cards = {};
    this.history = []; // 多轮对话上下文（只存文本轮，最多 12 条）
    this._sent = false;
    const rc = chat.resolveCtx(this.ctx);
    let head = null;
    if (rc.task) head = { kind: 'task', lv: advisor.bucketOf(rc.task), title: rc.task.title, sub: (rc.plot || {}).name || '' };
    else if (rc.season) head = { kind: 'season', title: (rc.plot || {}).name + ' · ' + C.cropOf(rc.season.crop).name + (rc.season.variety ? ' ' + rc.season.variety : ''), icon: C.cropOf(rc.season.crop).icon, cls: C.cropOf(rc.season.crop).cls };
    let local;
    try { local = chatlog.load(this.ctx); this.setData({ legacyQuarantined: chatlog.legacyStatus().quarantined }); } catch (error) { this.setData({ syncError: '本机保存失败，请勿退出或清缓存' }); }
    if (local && local.msgs && local.msgs.length) this.applyPack(local);
    else this.setHello(rc);
    this.setData({ head, chips: chat.chipsFor(this.ctx) });
    this.restoreRecords();
    if (si) this.initVoice();
  },

  onUnload() {
    this._closed = true;
    this.stopThinkTimer();
    this.stopProgressPoll();
    if ((this.data.msgs || []).some(m => m.role === 'me')) this.persist();
  },

  setHello(rc) {
    rc = rc || chat.resolveCtx(this.ctx);
    const hello = rc.task ? '这条任务有啥要改的？直接说地里的实际情况。' : rc.season ? '想问这块地什么，或者记点什么，直接说。' : '想记点啥、问点啥，直接说。比如「后天提醒我去河边地打药」。';
    // 开场提示集（仅空会话出现一次，点一下直接发送；历史会话拉回时不出现）
    const prompts = rc.task ? ['这条任务往后推两天', '已经干完了', '这条不做了，以后也别推']
      : rc.season ? ['这块地接下来该干啥', '这季花了多少', '上回打药是哪天', '帮我记一笔今天的活']
      : ['接下来地里该干啥', '今天干了活，帮我记一笔', '这季到现在花了多少钱', '提醒我后天去河边地打药'];
    this.history = [];
    this.cards = {};
    this.setData({ msgs: [{ id: 'm0', role: 'ai', text: hello, nodes: md.mdNodes(hello), prompts }] });
  },
  applyPack(pack) {
    this.history = (pack.msgs || []).filter(message => message.text && !message.thinking && (message.role === 'me' || !message.reqId || message.status === 'succeeded')).map(message => ({ role: message.role === 'me' ? 'user' : 'assistant', content: message.text })).slice(-12);
    this.cards = pack.cards || {};
    const msgs = (pack.msgs || []).map(m => Object.assign({}, m, {
      nodes: m.role === 'ai' && m.text ? md.mdNodes(m.text) : null,
      reasonOpen: false,
      stepsOpen: false,
      trace: m.toolNames ? parseTrace(m.toolNames) : null,
      cards: (m.cards || []).map(card => this.viewCard(Object.assign({}, card, { state: card.state })))
    }));
    Object.values(pack.requests || {}).forEach(request => {
      if (request.status === 'running' && msgs.some(message => message.role === 'me' && message.reqId === request.reqId) && !msgs.some(message => message.role === 'ai' && message.reqId === request.reqId)) msgs.push({ id: 'pending:' + request.reqId, role: 'ai', reqId: request.reqId, status: 'running', at: request.at, text: '问题已保留，点查询结果查看。' });
    });
    this.setData({ msgs, hasMore: !!pack.hasMore, scrollTo: msgs.length ? msgs[msgs.length - 1].id : '' });
  },
  persist() {
    if (wx.getStorageSync('guyuji_openid') !== this._account) return false;
    try {
      chatlog.save(this.ctx, { msgs: this.data.msgs, history: this.history, cards: this.cards });
      this.updateSync();
      return true;
    } catch (error) { this.setData({ syncError: '本机保存失败，请勿退出或清缓存' }); return false; }
  },
  updateSync() {
    try { const state = chatlog.status(); this.setData({ syncPending: state.pending, syncError: state.error ? state.error === 'local_storage' ? '本机保存失败，请勿退出或清缓存' : '历史待上传，可只重试保存' : '' }); }
    catch (error) { this.setData({ syncError: '本机保存失败，请勿退出或清缓存' }); }
  },
  async retrySync() {
    try { if (!this.persist()) return; await chatlog.retry(); this.updateSync(); await activity.flush(); }
    catch (error) { this.setData({ syncError: '保存失败，输入和回答仍留在页面，请勿清缓存' }); }
  },
  restoreLegacy() {
    wx.showModal({
      title: '如何处理旧对话',
      content: '旧对话没有可信账号归属，默认继续隔离且不上传。只有确认属于当前微信后才并入。',
      confirmText: '并入当前微信',
      confirmColor: '#c04848',
      cancelText: '继续隔离',
      success: result => {
        if (!result.confirm) return;
        wx.showModal({
          title: '确认并入当前微信？',
          content: '旧对话将上传到当前微信账号；若不属于你，请返回并选择继续隔离。',
          confirmText: '确认并入',
          confirmColor: '#c04848',
          success: async second => {
            if (!second.confirm) return;
            try { await chatlog.confirmLegacyOwnership(); this.setData({ legacyQuarantined: false }); const pack = chatlog.load(this.ctx); if (pack) this.applyPack(pack); this.updateSync(); }
            catch (error) { this.setData({ syncError: '旧对话恢复待同步，请勿清缓存' }); }
          }
        });
      }
    });
  },
  async restoreRecords() {
    try {
      await chatlog.flush();
      const remote = await chatlog.pull(this.ctx);
      if (!this._sent && !this._closed && remote && remote.msgs.length) this.applyPack(remote);
      await this.recoverRequests();
      await this.reconcileCards();
      this.updateSync();
    } catch (error) { this.setData({ syncError: '历史待上传或读取失败，可重试保存' }); }
  },
  async loadOlder() {
    try {
      const pack = await chatlog.pull(this.ctx, true);
      if (pack && !this._closed) this.applyPack(pack);
      await this.reconcileCards();
    } catch (error) { wx.showToast({ title: '没读出来，稍后重试', icon: 'none' }); }
  },
  async recoverRequests() {
    let cursor;
    do {
    const result = await chatlog.recover(this.ctx, cursor);
    for (const record of result.items || []) {
      if (this._closed || wx.getStorageSync('guyuji_openid') !== this._account) return;
      if (record.status === 'succeeded' && record.result) this.reply(chat.responseResult(record.result, this.ctx), null, record.reqId, record.finishedAt);
      else if (record.status === 'running' && !(this.data.msgs || []).some(message => message.reqId === record.reqId && message.role === 'ai')) this.push({ id: 'pending:' + record.reqId, role: 'ai', reqId: record.reqId, status: 'running', text: '参谋仍在处理，点查询结果查看。' });
      else if (['failed', 'timed_out'].includes(record.status) && !(this.data.msgs || []).some(message => message.reqId === record.reqId && message.role === 'ai')) this.reply({ reply: record.status === 'timed_out' ? '这次等待超时，问题已保留。' : '这次没完成，问题已保留。', status: record.status, cards: [] }, null, record.reqId, record.finishedAt || record.deadlineAt);
    }
    cursor = result.nextCursor;
    } while (cursor && !this._closed);
  },
  async queryResult(e) {
    const reqId = e.currentTarget.dataset.req;
    if (this.data.sending || this._closed || wx.getStorageSync('guyuji_openid') !== this._account) return;
    try {
      const result = await chatlog.call('getRequest', { reqId });
      if (this._closed || this.data.sending || wx.getStorageSync('guyuji_openid') !== this._account) return;
      const record = result.request;
      if (!record) {
        const local = chatlog.load(this.ctx);
        if (!local) return;
        const request = local.requests && local.requests[reqId];
        const input = chatlog.requestInput(this.ctx, reqId);
        return this.reply({ reply: input ? '服务器没收到这条问题，原问题已保留，可以重试。' : request && request.kind === 'image' ? '服务器没收到图片，请重新选择照片后发送。' : '服务器没收到这条问题，请重新发送。', cards: [], status: input ? 'retryable' : request && request.kind === 'image' ? 'needs_image' : 'input_missing' }, null, reqId);
      }
      if (record.status === 'running') return wx.showToast({ title: '还在处理，请稍后查看', icon: 'none' });
      this.reply(record.result ? chat.responseResult(record.result, this.ctx) : { reply: '这次等待超时，问题已保留。', cards: [], status: record.status }, null, reqId, record.finishedAt || record.deadlineAt);
    } catch (error) { wx.showToast({ title: '查询失败，稍后重试', icon: 'none' }); }
  },
  async retryOriginal(e) {
    const reqId = e.currentTarget.dataset.req;
    if (this.data.sending || this._closed || wx.getStorageSync('guyuji_openid') !== this._account) return;
    this.setData({ sending: true });
    this._sent = true;
    try {
      const result = await chat.retryRequest(reqId, this.ctx);
      this.reply(result, null, reqId);
      if (result.status === 'succeeded' && !this._closed) this.applyPack(chatlog.load(this.ctx));
    } catch (error) {
      if (!this._closed && wx.getStorageSync('guyuji_openid') === this._account) wx.showToast({ title: error.message === 'original_image_required' ? '请重新选择原照片' : '重试未完成，请稍后再试', icon: 'none' });
    } finally { if (!this._closed) this.setData({ sending: false }); }
  },
  async reconcileCards() {
    for (const card of Object.values(this.cards)) {
      const result = await chatlog.call('getAction', { actionId: chatlog.actionKey(card) });
      if (result.action) this.setCardState(card.id, result.action.status === 'completed' ? 'done' : result.action.status === 'rejected' ? 'no' : 'uncertain');
    }
  },
  async reconcileCard(e) {
    const card = this.cards[e.currentTarget.dataset.id];
    if (!card) return;
    try {
      const result = await chatlog.reconcileAction(card);
      if (result.action && result.action.status === 'completed') return this.setCardState(card.id, 'done');
      const local = chatlog.actionReceipt(card);
      if (local && local.claimToken && ['completed', 'executing'].includes(local.status)) {
        const completion = await chat.executeConfirmed(card);
        if (completion.ok) return this.setCardState(card.id, 'done');
      }
      if (local && local.claimToken && local.before && local.before === chat.businessSnapshot() && local.status !== 'uncertain') {
        this.setCardState(card.id, 'open');
        return wx.showToast({ title: '已核对尚未执行，可重试本卡', icon: 'none' });
      }
      const ids = (result.action && result.action.targets || []).map(target => target.entityId).join('、');
      wx.showModal({ title: '核对执行结果', content: '目标记录：' + (ids || '尚未准备') + '。请先在原设备联网同步，再核对。不能因云端未找到就再次记账。若原设备尚未执行，可返回原设备重试本卡。', showCancel: false });
    } catch (error) { wx.showToast({ title: '核对失败，稍后再试', icon: 'none' }); }
  },
  deleteHistory() {
    wx.showModal({ title: '删除本段对话？', content: '删除云端及本机问答，不删除账本；保留最少确认回执防止重复记账。备份按保留期限清除。', success: async result => {
      if (!result.confirm) return;
      try {
        await chatlog.deleteThread(this.ctx);
        this.ctx.threadKey = 'g_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        this.setHello();
        this.updateSync();
      } catch (error) { this.setData({ syncError: '删除待同步，可重试保存' }); }
    } });
  },

  // ---------- 语音 ----------
  initVoice() {
    this.rec = si.getRecordRecognitionManager();
    this.rec.onStop = r => { this.setData({ recording: false }); if (r && r.result) this.send(r.result.replace(/[。]$/, ''), 'ai'); };
    this.rec.onError = r => { require('../../utils/diagnostics.js').report('voice.recognize', r); this.setData({ recording: false }); wx.showToast({ title: '没听清，再说一次', icon: 'none' }); };
  },
  holdStart() {
    if (!this.rec) return this.setData({ typing: true });
    this.setData({ recording: true });
    this.rec.start({ lang: 'zh_CN', duration: 30000 });
  },
  holdEnd() { if (this.rec && this.data.recording) this.rec.stop(); },
  toggleType() { this.setData({ typing: !this.data.typing }); },
  onInput(e) { this.setData({ text: e.detail.value }); },
  sendText() { const t = this.data.text.trim(); if (t) this.send(t); },
  // 开场提示集 / 常驻快捷条：点一下直接发送
  tapPrompt(e) {
    const t = e.currentTarget.dataset.t;
    if (!t) return;
    const msgs = this.data.msgs.map(m => (m.prompts ? Object.assign({}, m, { prompts: null }) : m));
    this.setData({ msgs });
    this.send(t);
  },
  tapChip(e) { const t = e.currentTarget.dataset.t; if (t) this.send(t); },
  photo() {
    if (this.data.sending) return;
    wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['camera', 'album'], success: r => {
      const path = r.tempFiles[0].tempFilePath;
      if (!this._account || this.data.sending) return;
      this.setData({ sending: true });
      this._sent = true;
      const reqId = this.newRequest();
      this.push({ id: 'user:' + reqId, role: 'me', img: path, kind: 'image', text: '查看图片', reqId, source: 'ai' });
      const thinking = this.push({ role: 'ai', thinking: true });
      this.startThinkTimer(thinking);
      if (!this.persist()) { this.setData({ sending: false }); return; }
      try { chatlog.trackRequest(this.ctx, reqId, 'ai'); } catch (error) { this.setData({ sending: false, syncError: '本机保存失败，请勿退出' }); return; }
      let b64 = '';
      try { b64 = wx.getFileSystemManager().readFileSync(path, 'base64'); } catch (e) {}
      if (!b64) return this.reply({ reply: '照片读不出来，再拍一次？', cards: [], status: 'failed' }, thinking, reqId);
      this.startProgressPoll(thinking, reqId);
      activity.record('ai_requested', { source: 'ai', reqId, status: 'requested' });
      chat.askImage('查看图片', b64, this.ctx, reqId).then(res => this.reply(res, thinking, reqId))
        .catch(() => this.reply({ reply: '连接中断，请查询结果。', cards: [], status: 'running' }, thinking, reqId));
    } });
  },

  // ---------- 对话 ----------
  push(m) {
    m.id = m.id || 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    m.at = m.at || Date.now();
    const msgs = this.data.msgs.concat([m]);
    this.setData({ msgs, scrollTo: m.id });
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
      const msgs = this.data.msgs.map(m => (m.id === id && m.thinking) ? Object.assign({}, m, { thinkSec: Math.floor((Date.now() - t0) / 1000) }) : m);
      this.setData({ msgs });
    }, 1000);
  },
  stopThinkTimer() { if (this._thinkTimer) { clearInterval(this._thinkTimer); this._thinkTimer = null; } },
  // 干活实况轮询：思考期间每 2s 问一次 advisorChat{action:'progress'}，把 toolTrace 实时渲染成步骤
  newRequest() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); },
  startProgressPoll(thinkingId, reqId) {
    this.stopProgressPoll();
    reqId = reqId || this.newRequest();
    const cf = wx.cloud && wx.cloud.callFunction;
    if (!cf) return reqId;
    this._pollTimer = setInterval(() => {
      chatlog.call('getRequest', { reqId }).then(r => {
        const d = r.request;
        if (!d || !Array.isArray(d.toolNames) || !d.toolNames.length) return;
        const liveSteps = parseTrace(d.toolNames);
        if (!liveSteps.length) return;
        const msgs = this.data.msgs.map(m => (m.id === thinkingId && m.thinking) ? Object.assign({}, m, { liveSteps }) : m);
        this.setData({ msgs, scrollTo: thinkingId });
      }).catch(() => {});
    }, 2000);
    return reqId;
  },
  stopProgressPoll() { if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; } },
  send(text, source) {
    if (this.data.sending || !this._account) return;
    this.setData({ sending: true });
    const reqId = this.newRequest();
    this._sent = true;
    if (this.data.chips.length) this.setData({ chips: [] });
    this.push({ id: 'user:' + reqId, role: 'me', text, reqId, source: source || 'manual' });
    const thinking = this.push({ role: 'ai', thinking: true });
    this.startThinkTimer(thinking);
    const prior = this.history.slice();
    this.history.push({ role: 'user', content: text });
    if (this.history.length > 12) this.history = this.history.slice(-12);
    if (!this.persist()) { this.stopThinkTimer(); this.setData({ sending: false }); return; }
    try { chatlog.trackRequest(this.ctx, reqId, source); } catch (error) { this.stopThinkTimer(); this.setData({ sending: false, syncError: '本机保存失败，请勿退出' }); return; }
    this.setData({ text: '' });
    this.startProgressPoll(thinking, reqId);
    activity.record('ai_requested', { source: source || 'manual', reqId, status: 'requested' });
    chat.ask(text, this.ctx, this.pending, prior, reqId, source).then(r => {
      if (r.reply && r.status === 'succeeded') this.history.push({ role: 'assistant', content: r.reply });
      if (this.history.length > 12) this.history = this.history.slice(-12);
      this.reply(r, thinking, reqId);
    }).catch(() => this.reply({ reply: '连接中断，请查询结果。', cards: [], status: 'running' }, thinking, reqId));
  },
  reply(r, replaceId, reqId, timestamp) {
    if (wx.getStorageSync('guyuji_openid') !== this._account) return;
    reqId = reqId || r.reqId;
    if (this._closed) {
      const local = chatlog.load(this.ctx) || { msgs: [], cards: {} };
      if (!chatlog.load(this.ctx)) return;
      if (r.status === 'succeeded') {
        const fullCards = Object.assign({}, local.cards);
        (r.cards || []).forEach(card => { fullCards[card.id] = card; });
        chatlog.save(this.ctx, { msgs: local.msgs.concat([{ id: 'ai:' + reqId, role: 'ai', text: r.reply || '', reqId, at: timestamp || Date.now(), cards: r.cards || [], toolNames: r.toolNames || [], status: r.status, model: r.model }]), cards: fullCards });
        chatlog.flush().catch(() => {});
      }
      return;
    }
    this.stopThinkTimer();
    this.stopProgressPoll();
    this.setData({ sending: false });
    const already = this.data.msgs.find(message => message.id === 'ai:' + reqId && message.status === 'succeeded');
    if (already) {
      if (r.status === 'succeeded' && (r.cards || []).length && !(already.cards || []).length) {
        (r.cards || []).forEach(card => { this.cards[card.id] = card; });
        already.cards = r.cards.map(card => this.viewCard(card));
        this.setData({ msgs: this.data.msgs.slice() });
        this.persist();
      }
      return;
    }
    const msgs = this.data.msgs.filter(m => m.id !== replaceId && m.id !== 'pending:' + reqId && m.id !== 'ai:' + reqId);
    this.setData({ msgs });
    // 补槽位：改写已有卡片
    if (r.fill) {
      const card = this.cards[r.fill.cardId];
      if (card) { const nc = chat.fillCard(card, r.fill); this.cards[nc.id] = nc; this.replaceCard(nc); }
    }
    const cards = (r.cards || []).map(c => { this.cards[c.id] = c; return this.viewCard(c); });
    const text = r.reply || '';
    this.push({ id: ['running', 'retryable', 'needs_image'].includes(r.status) ? 'pending:' + reqId : reqId ? 'ai:' + reqId : undefined, role: 'ai', reqId, status: r.status || 'succeeded', model: r.model || '', at: timestamp || Date.now(), text, nodes: md.mdNodes(text), toolNames: r.toolNames || [], trace: r.trace || null, stepsOpen: false, list: r.list || null, cards });
    if (r.ask) this.push({ role: 'ai', text: r.ask, nodes: md.mdNodes(r.ask) });
    this.pending = r.pending || (r.fill ? null : this.pending && r.cards && r.cards.length ? null : this.pending);
    if (r.pending) this.pending = r.pending;
    this.persist();
    chatlog.flush().then(() => this.updateSync()).catch(() => this.setData({ syncError: '保存失败，请勿退出或清缓存' }));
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
  // 卡片视图：rows 里 {old, now} 显示为「改前 → 改后」
  viewCard(c) {
    return { id: c.id, tag: c.tag, tagCls: c.tagCls, title: c.title, ok: c.ok, warn: c.warn || '', state: c.state || 'open',
      rows: (c.rows || []).map(r => (typeof r === 'string' ? { text: r } : r.text !== undefined ? r : { old: r.old, now: r.now })) };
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
    const line = (verb + '：' + (card.tag || '') + ' ' + (card.title || card.type || '')).slice(0, 80);
    this.history.push({ role: 'assistant', content: line });
    if (this.history.length > 12) this.history = this.history.slice(-12);
  },
  setCardState(id, state) {
    const msgs = this.data.msgs.map(m => (m.cards ? Object.assign({}, m, { cards: m.cards.map(x => (x.id === id ? Object.assign({}, x, { state }) : x)) }) : m));
    this.setData({ msgs });
    this.persist();
  },
  async confirm(e) {
    const id = e.currentTarget.dataset.id;
    const card = this.cards[id];
    if (!card || !this.cardOpen(id) || this._busy === id) return;
    if (card.type === 'plot.locate') {
      this._busy = id;
      wx.chooseLocation({
        success: async (loc) => {
          const plot = store.plots.get(card.payload.plotId);
          if (!plot) return wx.showToast({ title: '找不到这块地', icon: 'none' });
          let result;
          try { result = await chat.executeConfirmed(card, () => { store.plots.save({
            id: plot.id, name: plot.name, area: plot.area,
            lat: Math.round(loc.latitude * 1000) / 1000,
            lng: Math.round(loc.longitude * 1000) / 1000,
            address: loc.name || loc.address || plot.address || '已定位'
          }); return { ok: true }; }); }
          catch (error) { this._busy = ''; this.setCardState(id, 'uncertain'); return; }
          this._busy = '';
          if (!result.ok) return this.setCardState(id, 'uncertain');
          this.noteCard(card, '农户已选位置');
          this.setCardState(id, 'done');
        },
        fail: () => { this._busy = ''; wx.showToast({ title: '没选成位置', icon: 'none' }); }
      });
      return;
    }
    this._busy = id;
    let r;
    try { r = await chat.executeConfirmed(card); }
    catch (error) { this._busy = ''; this.setCardState(id, 'uncertain'); return wx.showToast({ title: '未确认完成，请核对结果', icon: 'none' }); }
    this._busy = '';
    if (!r.ok) { if (r.uncertain) this.setCardState(id, 'uncertain'); return wx.showToast({ title: r.uncertain ? '需先核对执行结果' : '没改成，可原设备重试', icon: 'none' }); }
    this.noteCard(card, '农户已确认');
    this.setCardState(id, 'done');
    wx.vibrateShort && wx.vibrateShort({ type: 'light' });
    // 新建 / 调整任务后，刷新一下相关季
    const sid = (card.payload && (card.payload.seasonId || (card.payload.seasonIds || [])[0])) || (store.tasks.get((card.payload || {}).taskId || '') || {}).seasonId;
    if (sid && card.type !== 'log.create' && card.type !== 'plot.create') advisor.onSeasonChanged(sid);
  },
  async reject(e) {
    const id = e.currentTarget.dataset.id;
    const card = this.cards[id];
    if (!this.cardOpen(id)) return;
    try {
      const result = await chatlog.rejectAction(card);
      if (result.action && result.action.status !== 'rejected') { this.setCardState(id, 'uncertain'); return; }
    } catch (error) { return wx.showToast({ title: '未保存拒绝，稍后重试', icon: 'none' }); }
    activity.record('ai_action_rejected', { source: 'ai', reqId: card.reqId || '', status: 'rejected' });
    if (card) this.noteCard(card, '农户没同意');
    this.setCardState(id, 'no');
    this.push({ role: 'ai', text: '哪里不对？再说一下。', nodes: md.mdNodes('哪里不对？再说一下。') });
    this.persist();
  },
  // 改一改：打开已有的记事页 / 记一笔页细改
  edit(e) {
    const card = this.cards[e.currentTarget.dataset.id];
    if (!card) return;
    const p = card.payload;
    if (card.type === 'log.create') {
      const m = (p.materials || [])[0] || {};
      wx.navigateTo({ url: '/pages/log-edit/log-edit?seasonId=' + p.seasonIds[0] + '&date=' + p.date + '&ops=' + encodeURIComponent((p.ops || []).join(',')) +
        '&mat=' + encodeURIComponent(m.type || '') + '&matName=' + encodeURIComponent(m.name || '') + '&matUnit=' + encodeURIComponent(m.unit || '') +
        '&text=' + encodeURIComponent(p.text || '') + (p.taskId ? '&taskId=' + encodeURIComponent(p.taskId) : '') });
    } else if (card.type === 'cost.create') {
      wx.navigateTo({ url: '/pages/cost-edit/cost-edit?seasonId=' + p.allocations[0].seasonId + '&date=' + p.date + '&cat=' + p.cat + '&sub=' + encodeURIComponent(p.sub) + '&note=' + encodeURIComponent(p.note || '') });
    }
    this.setCardState(card.id, 'edit');
  },
  goTaskHead() { if (this.ctx.taskId) wx.navigateBack(); }
});

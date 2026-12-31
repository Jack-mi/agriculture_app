// 全局 AI 参谋状态总线：统一会话线程、跨 Tab 异步运行态与灵动进度条、A2UI 数据变更广播
// 严格遵守 openid + auth.state().generation 账号隔离（PF-010）
const auth = require('./auth.js');
const chatlog = require('./chatlog.js');
const homeSessions = require('./home-sessions.js');
const { parseTrace } = require('./trace.js');

const MAIN_THREAD_KEY = 'global_advisor_stream';
const ACTIVE_THREAD_PREFIX = 'guyuji_active_thread_v1_';
const ACTIVE_TASK_PREFIX = 'guyuji_active_hub_task_v1_';
const TASK_TTL_MS = 15 * 60 * 1000;
const POLL_INTERVAL_MS = 2500;
const MAX_POLL_TICKS = 48;

const SCENE_LABELS = {
  home: '在参谋说的',
  chat: '在参谋说的',
  plots: '在地块说的',
  ledger: '在账本说的',
  mine: '在我的说的',
  me: '在我的说的'
};

let listeners = [];
let runningTask = null;
let pollTimer = null;
let pollTicks = 0;
let pollGeneration = 0;
let pollAccount = '';
let pendingFocus = null;
let pendingLedgerFilter = null;
let pendingSheetEvent = null;

function currentOwner() {
  if (!auth.isAuthenticated()) return '';
  try {
    return auth.requireSession().openid || '';
  } catch (e) {
    return '';
  }
}

function currentGeneration() {
  return (auth.state() && auth.state().generation) || 0;
}

function originSceneLabel(scene) {
  return SCENE_LABELS[scene] || SCENE_LABELS.home;
}

function normalizeScene(scene, sourcePage) {
  const raw = String(scene || sourcePage || '').trim();
  if (raw === 'ledger') return 'ledger';
  if (raw === 'plots' || raw === 'plot-detail' || raw === 'season') return 'plots';
  if (raw === 'mine' || raw === 'me') return 'mine';
  return 'home';
}

function emit(type, payload) {
  const snapshot = listeners.slice();
  snapshot.forEach(fn => {
    try { fn({ type, payload }); } catch (ignored) {}
  });
}

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  pollTicks = 0;
}

function clearRuntimeState() {
  stopPoll();
  runningTask = null;
  pendingFocus = null;
  pendingLedgerFilter = null;
  pendingSheetEvent = null;
  pollAccount = '';
  emit('state', { task: null });
}

if (typeof auth.subscribe === 'function') {
  auth.subscribe(state => {
    if (!state || state.status !== 'authenticated' || (pollAccount && state.openid !== pollAccount)) {
      clearRuntimeState();
    }
  });
}

function storageRead(key) {
  try { return wx.getStorageSync(key); } catch (e) { return null; }
}

function storageWrite(key, value) {
  try { wx.setStorageSync(key, value); } catch (e) {}
}

function storageRemove(key) {
  try { wx.removeStorageSync(key); } catch (e) {}
}

function activeThreadKey() {
  const openid = currentOwner();
  if (!openid) return MAIN_THREAD_KEY;
  const saved = storageRead(ACTIVE_THREAD_PREFIX + openid);
  if (typeof saved === 'string' && saved.trim()) return saved.trim();
  try {
    const mainPack = chatlog.load({ threadKey: MAIN_THREAD_KEY });
    if (mainPack && Array.isArray(mainPack.msgs) && mainPack.msgs.length) return MAIN_THREAD_KEY;
    const localThreads = typeof chatlog.listLocalThreads === 'function' ? chatlog.listLocalThreads() : [];
    const legacyHome = (localThreads || [])
      .filter(t => t && t.threadKey && (t.threadKey === 'home-advisor' || t.threadKey.startsWith('hs_')) && Number(t.count) > 0)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    if (legacyHome.length) return legacyHome[0].threadKey;
  } catch (ignored) {}
  return MAIN_THREAD_KEY;
}

function setActiveThread(threadKey, meta) {
  const openid = currentOwner();
  const key = String(threadKey || '').trim() || MAIN_THREAD_KEY;
  if (openid) {
    storageWrite(ACTIVE_THREAD_PREFIX + openid, key);
    if (meta && typeof meta === 'object') {
      try { chatlog.saveSessionMeta({ threadKey: key }, meta); } catch (e) {}
    }
  }
  emit('thread_changed', { threadKey: key, meta: meta || null });
  emit('state', { threadKey: key, task: getRunningTask() });
  return key;
}

function startNewThread(intent) {
  const ctx = homeSessions.createSessionContext(intent || 'ask');
  setActiveThread(ctx.threadKey);
  return ctx.threadKey;
}

function persistTask(openid, task) {
  if (!openid) return;
  if (!task) {
    storageRemove(ACTIVE_TASK_PREFIX + openid);
    return;
  }
  storageWrite(ACTIVE_TASK_PREFIX + openid, task);
}

function loadStoredTask(openid) {
  if (!openid) return null;
  const raw = storageRead(ACTIVE_TASK_PREFIX + openid);
  if (raw && raw.reqId && raw.threadKey) {
    if (Date.now() - Number(raw.updatedAt || raw.startedAt || 0) > TASK_TTL_MS) {
      storageRemove(ACTIVE_TASK_PREFIX + openid);
    } else {
      return raw;
    }
  }
  try {
    const legacy = homeSessions.loadActiveTask(openid);
    if (legacy && legacy.reqId && legacy.threadKey) {
      return {
        reqId: String(legacy.reqId),
        threadKey: String(legacy.threadKey),
        title: legacy.title || '参谋回答',
        originScene: 'home',
        originLabel: originSceneLabel('home'),
        scopeLabel: '',
        context: { threadKey: String(legacy.threadKey), sourcePage: 'index', homeConversation: true },
        status: legacy.status || 'running',
        toolNames: [],
        liveSteps: [],
        startedAt: Number(legacy.startedAt) || Date.now(),
        updatedAt: Number(legacy.updatedAt || legacy.startedAt) || Date.now(),
        seen: false
      };
    }
  } catch (ignored) {}
  return null;
}

function getRunningTask() {
  const openid = currentOwner();
  if (!openid) return null;
  if (!runningTask || runningTask._openid !== openid) {
    const stored = loadStoredTask(openid);
    if (stored) {
      runningTask = Object.assign({ _openid: openid }, stored);
      if (runningTask.status === 'running' && !pollTimer) ensurePoller();
    } else {
      runningTask = null;
    }
  }
  if (!runningTask) return null;
  if (Date.now() - Number(runningTask.updatedAt || runningTask.startedAt || 0) > TASK_TTL_MS) {
    dismissTask(runningTask.reqId);
    return null;
  }
  return Object.assign({}, runningTask);
}

function writeFinishedReplyIntoChatlog(task, record) {
  if (!task || !record || record.status !== 'succeeded' || !record.result) return;
  try {
    const chat = require('./chat.js');
    const ctx = Object.assign({}, task.context || {}, { threadKey: task.threadKey });
    const parsed = chat.responseResult(record.result, ctx);
    const local = chatlog.load(ctx) || { msgs: [], cards: {} };
    if ((local.msgs || []).some(m => m.id === 'ai:' + task.reqId && m.status === 'succeeded')) return;
    const fullCards = Object.assign({}, local.cards || {});
    (parsed.cards || []).forEach(card => { fullCards[card.id] = card; });
    const aiMsg = {
      id: 'ai:' + task.reqId,
      role: 'ai',
      text: parsed.reply || '',
      reqId: task.reqId,
      at: record.finishedAt || Date.now(),
      cards: parsed.cards || [],
      toolNames: parsed.toolNames || [],
      status: parsed.status || 'succeeded',
      model: parsed.model || '',
      references: parsed.references || [],
      effectiveScope: parsed.effectiveScope || null,
      interaction: parsed.interaction || null,
      evidenceRefs: parsed.evidenceRefs || [],
      prompts: parsed.suggestions || [],
      originScene: task.originScene || 'home',
      scopeLabel: (parsed.effectiveScope && parsed.effectiveScope.label) || task.scopeLabel || '',
      homeScopeRequired: !!(task.context && task.context.homeConversation)
    };
    const nextMsgs = (local.msgs || []).filter(m => m.id !== 'pending:' + task.reqId && m.id !== 'ai:' + task.reqId).concat([aiMsg]);
    const mergedCtx = Object.assign({}, local.context || {}, ctx);
    chatlog.save(mergedCtx, { msgs: nextMsgs, cards: fullCards, meta: local.meta || {} });
    chatlog.flush().catch(() => {});
  } catch (ignored) {}
}

function ensurePoller() {
  if (pollTimer) return;
  const openid = currentOwner();
  const generation = currentGeneration();
  if (!openid || !runningTask || runningTask.status !== 'running') return;
  pollAccount = openid;
  pollGeneration = generation;
  pollTicks = 0;
  const tick = () => {
    if (!runningTask || runningTask.status !== 'running') { stopPoll(); return; }
    if (currentOwner() !== openid || currentGeneration() !== generation) { clearRuntimeState(); return; }
    pollTicks += 1;
    if (pollTicks > MAX_POLL_TICKS) { stopPoll(); return; }
    const reqId = runningTask.reqId;
    chatlog.call('getRequest', { reqId }).then(res => {
      if (!runningTask || runningTask.reqId !== reqId) return;
      if (currentOwner() !== openid || currentGeneration() !== generation) { clearRuntimeState(); return; }
      const d = res && res.request;
      if (!d) return;
      if (Array.isArray(d.toolNames) && d.toolNames.length) {
        updateTaskProgress(reqId, d.toolNames);
      }
      if (d.status === 'succeeded' && d.result) {
        writeFinishedReplyIntoChatlog(runningTask, d);
        finishTask(reqId, 'succeeded');
      } else if (d.status === 'failed' || d.status === 'timed_out') {
        finishTask(reqId, d.status);
      }
    }).catch(() => {});
  };
  pollTimer = setInterval(tick, POLL_INTERVAL_MS);
  if (pollTimer && pollTimer.unref) pollTimer.unref();
}

function startTask(task) {
  const openid = currentOwner();
  if (!openid || !task || !task.reqId) return null;
  const threadKey = String(task.threadKey || activeThreadKey() || MAIN_THREAD_KEY);
  const originScene = normalizeScene(task.originScene, task.sourcePage);
  const now = Date.now();
  const toolNames = Array.isArray(task.toolNames) ? task.toolNames.slice() : [];
  const record = {
    _openid: openid,
    reqId: String(task.reqId),
    threadKey,
    title: homeSessions.cleanTitle(task.title || '', task.intent || 'ask'),
    originScene,
    originLabel: originSceneLabel(originScene),
    scopeLabel: String(task.scopeLabel || ''),
    context: task.context ? JSON.parse(JSON.stringify(task.context)) : { threadKey },
    status: 'running',
    toolNames,
    liveSteps: parseTrace(toolNames),
    startedAt: Number(task.startedAt) || now,
    updatedAt: now,
    seen: false
  };
  runningTask = record;
  persistTask(openid, record);
  stopPoll();
  ensurePoller();
  emit('state', { task: getRunningTask(), threadKey });
  return Object.assign({}, record);
}

function updateTaskProgress(reqId, toolNames) {
  const openid = currentOwner();
  if (!openid || !runningTask || runningTask._openid !== openid || runningTask.reqId !== reqId) return null;
  const names = Array.isArray(toolNames) ? toolNames.slice() : [];
  const liveSteps = parseTrace(names);
  const prevLen = (runningTask.toolNames || []).length;
  const changed = names.length !== prevLen || JSON.stringify(names) !== JSON.stringify(runningTask.toolNames || []);
  runningTask = Object.assign({}, runningTask, {
    toolNames: names,
    liveSteps,
    updatedAt: Date.now()
  });
  persistTask(openid, runningTask);
  if (changed) emit('state', { task: getRunningTask() });
  return Object.assign({}, runningTask);
}

function finishTask(reqId, status, extra) {
  const openid = currentOwner();
  if (!openid || !runningTask || runningTask._openid !== openid || (reqId && runningTask.reqId !== reqId)) return null;
  stopPoll();
  const finalStatus = status || 'succeeded';
  if (finalStatus === 'succeeded') {
    runningTask = Object.assign({}, runningTask, extra || {}, {
      status: 'succeeded',
      updatedAt: Date.now()
    });
    persistTask(openid, runningTask);
    emit('task_finished', { task: getRunningTask() });
    emit('state', { task: getRunningTask() });
    return Object.assign({}, runningTask);
  }
  const finished = Object.assign({}, runningTask, extra || {}, { status: finalStatus, updatedAt: Date.now() });
  runningTask = null;
  persistTask(openid, null);
  emit('task_finished', { task: finished });
  emit('state', { task: null });
  return finished;
}

function markTaskSeen(reqId) {
  const openid = currentOwner();
  if (!openid || !runningTask || runningTask._openid !== openid) return;
  if (reqId && runningTask.reqId !== reqId) return;
  if (runningTask.status === 'succeeded') {
    runningTask = null;
    persistTask(openid, null);
    emit('state', { task: null });
    return;
  }
  runningTask = Object.assign({}, runningTask, { seen: true, updatedAt: Date.now() });
  persistTask(openid, runningTask);
  emit('state', { task: getRunningTask() });
}

function dismissTask(reqId) {
  const openid = currentOwner();
  if (!openid) return;
  if (runningTask && (!reqId || runningTask.reqId === reqId)) {
    stopPoll();
    runningTask = null;
  }
  persistTask(openid, null);
  emit('state', { task: null });
}

function requestOpenSheet(scene, payload) {
  pendingSheetEvent = { scene: normalizeScene(scene), payload: payload || {}, at: Date.now() };
  emit('open_sheet', pendingSheetEvent);
}

function consumePendingSheet(scene) {
  if (!pendingSheetEvent) return null;
  if (Date.now() - pendingSheetEvent.at > 10000) { pendingSheetEvent = null; return null; }
  if (scene && pendingSheetEvent.scene !== normalizeScene(scene)) return null;
  const result = pendingSheetEvent;
  pendingSheetEvent = null;
  return result;
}

function openFullStream(options) {
  const opts = options || {};
  if (opts.threadKey) setActiveThread(opts.threadKey);
  if (opts.focusMsgId || opts.reqId) {
    pendingFocus = {
      threadKey: opts.threadKey || activeThreadKey(),
      focusMsgId: opts.focusMsgId || (opts.reqId ? 'ai:' + opts.reqId : ''),
      at: Date.now()
    };
  }
  if (opts.reqId) markTaskSeen(opts.reqId);
  if (wx.switchTab) wx.switchTab({ url: '/pages/index/index' });
}

function consumeFocusTarget() {
  if (!pendingFocus) return null;
  if (Date.now() - pendingFocus.at > 15000) { pendingFocus = null; return null; }
  const out = pendingFocus;
  pendingFocus = null;
  return out;
}

function setPendingLedgerFilter(filter) {
  pendingLedgerFilter = filter ? Object.assign({}, filter, { at: Date.now() }) : null;
}

function consumePendingLedgerFilter() {
  if (!pendingLedgerFilter) return null;
  if (Date.now() - pendingLedgerFilter.at > 15000) { pendingLedgerFilter = null; return null; }
  const out = Object.assign({}, pendingLedgerFilter);
  delete out.at;
  pendingLedgerFilter = null;
  return out;
}

function notifyDataChanged(source) {
  emit('data_changed', { source: source || 'unknown', at: Date.now() });
}

function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.push(fn);
  return () => { listeners = listeners.filter(item => item !== fn); };
}

module.exports = {
  MAIN_THREAD_KEY,
  SCENE_LABELS,
  originSceneLabel,
  normalizeScene,
  activeThreadKey,
  setActiveThread,
  startNewThread,
  getRunningTask,
  startTask,
  updateTaskProgress,
  finishTask,
  markTaskSeen,
  dismissTask,
  requestOpenSheet,
  consumePendingSheet,
  openFullStream,
  consumeFocusTarget,
  setPendingLedgerFilter,
  consumePendingLedgerFilter,
  notifyDataChanged,
  subscribe,
  _resetForTest: clearRuntimeState
};

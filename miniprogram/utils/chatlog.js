const OPENID_KEY = 'guyuji_openid';
const LEGACY_KEY = 'guyuji_chat_threads';
const OWNER_KEY = 'guyuji_chat_legacy_owner';
const REVIEW_KEY = 'guyuji_chat_legacy_reviews';
const PREFIX = 'guyuji_chat_v2_';
const flushing = {};
const localErrors = {};
const diagnostics = require('./diagnostics.js');
const auth = require('./auth.js');

function owner() { try { return auth.requireSession().openid; } catch (e) { return ''; } }
function storageKey(account) { return PREFIX + account; }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function threadKey(ctx) {
  ctx = ctx || {};
  if (!ctx.threadKey && ctx.scopeType === 'ledger' && !ctx.taskId && !ctx.seasonId && !ctx.plotId && !ctx.ledgerRange) return 'v3_' + encodeScope({ scopeType: 'ledger' });
  if (!ctx.threadKey && (ctx.ledgerRange || ctx.plotId && !ctx.seasonId && !ctx.taskId)) {
    const scope = ctx.ledgerRange ? { plotId: ctx.plotId || '', seasonId: ctx.seasonId || '', taskId: ctx.taskId || '', ledgerRange: ctx.ledgerRange } : { plotId: ctx.plotId };
    return 'v3_' + encodeScope(scope);
  }
  const raw = ctx.threadKey || (ctx.taskId ? 't_' + ctx.taskId : ctx.seasonId ? 's_' + ctx.seasonId : 'g');
  return String(raw).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
}
function encodeScope(value) {
  function stable(input) {
    if (Array.isArray(input)) return input.map(stable);
    if (!input || typeof input !== 'object') return input;
    const result = {};
    Object.keys(input).sort().forEach(key => { result[key] = stable(input[key]); });
    return result;
  }
  const input = JSON.stringify(stable(value));
  let first = 2166136261;
  let second = 5381;
  for (let index = 0; index < input.length; index += 1) {
    first = Math.imul(first ^ input.charCodeAt(index), 16777619);
    second = Math.imul(second, 33) ^ input.charCodeAt(index);
  }
  return (first >>> 0).toString(36) + '_' + (second >>> 0).toString(36);
}
function saveDraft(ctx, text) {
  const account = owner();
  const value = migrate(account);
  if (!value.drafts) value.drafts = {};
  value.drafts[threadKey(ctx)] = String(text || '').slice(0, 2000);
  write(account, value);
}
function loadDraft(ctx) {
  const account = owner();
  if (!account) return '';
  const value = migrate(account);
  return value.drafts && value.drafts[threadKey(ctx)] || '';
}
function state(account) {
  if (auth.requireSession().openid !== account) throw auth.error('account_changed');
  if (!account) { const error = new Error('请先登录后保存对话'); error.code = 'noauth'; throw error; }
  const saved = wx.getStorageSync(storageKey(account));
  return saved ? clone(saved) : { threads: {}, outbox: [], actions: {}, migrated: false, error: '', version: '1' };
}
function write(account, value) {
  if (auth.requireSession().openid !== account) throw auth.error('account_changed');
  try { wx.setStorageSync(storageKey(account), clone(value)); delete localErrors[account]; }
  catch (error) { localErrors[account] = 'local_storage'; error.code = 'local_storage'; diagnostics.report('chat.storage', error, { owner: account }); throw error; }
}
function slimMessage(message, cards, timestamp) {
  const result = { id: message.id, role: ['me', 'user'].includes(message.role) ? 'me' : 'ai', text: String(message.text || message.content || ''), at: message.at || timestamp, reqId: message.reqId || '', source: message.source || (['me', 'user'].includes(message.role) ? 'manual' : 'ai'), status: message.status || '' };
  if (message.kind === 'image' || message.img) { result.kind = 'image'; if (!result.text) result.text = '查看图片'; }
  if (message.kind === 'file' || message.fileName) { result.kind = 'file'; if (message.fileName) result.fileName = String(message.fileName).slice(0, 120); if (!result.text) result.text = '查看文件：' + (result.fileName || '附件'); }
  if (message.model) result.model = message.model;
  if (message.toolNames) result.toolNames = message.toolNames;
  if (message.references) result.references = message.references;
  if (message.interaction) result.interaction = clone(message.interaction);
  if (message.effectiveScope) result.effectiveScope = clone(message.effectiveScope);
  if (message.evidenceRefs) result.evidenceRefs = clone(message.evidenceRefs);
  if (message.originScene) result.originScene = String(message.originScene).slice(0, 24);
  if (message.scopeLabel) result.scopeLabel = String(message.scopeLabel).slice(0, 60);
  if (message.homeScopeRequired === true) result.homeScopeRequired = true;
  if (Array.isArray(message.prompts)) result.prompts = message.prompts.map(value => String(value || '').slice(0, 40)).filter(Boolean).slice(0, 3);
  if (message.feedback) result.feedback = message.feedback;
  if (message.cards) result.cards = message.cards.map(view => {
    const full = cards && cards[view.id] || view;
    if (!full.type) return null;
    return { id: full.id, type: full.type, canonicalCommand: full.canonicalCommand === true, tag: full.tag || '', tagCls: full.tagCls || '', title: full.title || '', rows: full.rows || [], warn: full.warn || '', ok: full.ok === undefined ? '' : full.ok, state: view.state || full.state || 'open', payload: full.payload || {}, reqId: full.reqId || '', actionId: full.actionId || '', draftVersion: full.draftVersion || 1, draftHash: full.draftHash || '', ...(full.scopeDigest ? { scopeDigest: full.scopeDigest } : {}), ...(full.metadata ? { metadata: clone(full.metadata) } : {}) };
  }).filter(Boolean);
  return result;
}
function queue(value, operation) {
  const index = value.outbox.findIndex(item => item.id === operation.id);
  if (index < 0) value.outbox.push(operation);
  else value.outbox[index] = operation;
}
function mergeMessages(previous, incoming) {
  const all = {};
  (previous || []).forEach(message => { all[message.id] = message; });
  (incoming || []).forEach(message => {
    const prior = all[message.id];
    if (prior && prior.reqId && prior.role === 'ai' && prior.status === 'succeeded' && message.status !== 'succeeded') return;
    all[message.id] = message;
  });
  const completed = new Set(Object.values(all).filter(message => message.role === 'ai' && message.reqId && message.status === 'succeeded').map(message => message.reqId));
  return Object.values(all).filter(message => !(message.role === 'ai' && message.reqId && message.status !== 'succeeded' && completed.has(message.reqId))).sort((first, second) => first.at - second.at || first.id.localeCompare(second.id));
}
function putLocal(value, key, pack, upload) {
  const existing = value.threads[key] || {};
  const timestamp = pack.updatedAt || Date.now();
  const messages = (pack.msgs || []).filter(message => message && !message.thinking && !(message.id === 'm0' && message.prompts)).map((message, index) => {
    const previous = (existing.msgs || []).find(item => item.id === message.id);
    return slimMessage(message, pack.cards, message.at || previous && previous.at || timestamp + index);
  });
  const merged = mergeMessages(existing.msgs, messages);
  const cards = Object.assign({}, existing.cards || {});
  messages.forEach(message => (message.cards || []).forEach(full => { cards[full.id] = full; }));
  const meta = Object.assign({}, existing.meta || {}, pack.meta || {});
  value.threads[key] = { threadKey: key, msgs: merged, cards, context: pack.context || existing.context || {}, meta, requests: existing.requests || {}, updatedAt: Math.max(timestamp, existing.updatedAt || 0), cursor: existing.cursor || null, hasMore: !!existing.hasMore };
  const sessionMeta = {};
  if (meta.title) sessionMeta.title = String(meta.title).slice(0, 60);
  if (meta.intent) sessionMeta.intent = String(meta.intent);
  if (meta.badge) sessionMeta.badge = String(meta.badge).slice(0, 24);
  if (upload) messages.forEach(message => {
    if (message.role === 'ai' && message.reqId && message.status !== 'succeeded') return;
    const prior = (existing.msgs || []).find(item => item.id === message.id);
    if (!prior || prior.text !== message.text || prior.status !== message.status || JSON.stringify(prior.cards || []) !== JSON.stringify(message.cards || [])) {
      const op = { id: 'message:' + key + ':' + message.id, action: 'putMessages', threadKey: key, messages: [message] };
      if (Object.keys(sessionMeta).length) op.sessionMeta = sessionMeta;
      queue(value, op);
    }
  });
  return value.threads[key];
}
function migrate(account) {
  const value = state(account);
  if (value.migrated) return value;
  const legacyOwner = wx.getStorageSync(OWNER_KEY);
  if (legacyOwner === account) {
    const legacy = wx.getStorageSync(LEGACY_KEY) || {};
    Object.keys(legacy).forEach(key => { if (!value.threads[key] || !value.threads[key].deleted) putLocal(value, key, legacy[key], true); });
  }
  value.migrated = true;
  write(account, value);
  return value;
}
function legacyVersion(legacy) {
  return JSON.stringify(Object.keys(legacy || {}).sort().map(key => [key, legacy[key] && legacy[key].updatedAt || 0, !!(legacy[key] && legacy[key].deleted)]));
}
function legacyStatus() {
  const account = owner();
  const legacy = wx.getStorageSync(LEGACY_KEY) || {};
  const legacyOwner = wx.getStorageSync(OWNER_KEY);
  const reviews = wx.getStorageSync(REVIEW_KEY) || {};
  return { quarantined: !!Object.keys(legacy).length && !legacyOwner && reviews[account] !== legacyVersion(legacy), belongsToCurrent: !!account && legacyOwner === account };
}
function keepLegacySeparate() {
  const account = owner();
  if (!account) throw new Error('noauth');
  const legacy = wx.getStorageSync(LEGACY_KEY) || {};
  const reviews = wx.getStorageSync(REVIEW_KEY) || {};
  reviews[account] = legacyVersion(legacy);
  wx.setStorageSync(REVIEW_KEY, reviews);
}
function confirmLegacyOwnership() {
  const account = owner();
  if (!account) throw new Error('noauth');
  const previous = wx.getStorageSync(OWNER_KEY);
  if (previous && previous !== account) throw new Error('account_changed');
  wx.setStorageSync(OWNER_KEY, account);
  const value = state(account);
  value.migrated = false;
  write(account, value);
  migrate(account);
  return flush();
}
function clearLegacy(account, thread) {
  if (wx.getStorageSync(OWNER_KEY) !== account) return;
  const legacy = wx.getStorageSync(LEGACY_KEY) || {};
  if (thread) delete legacy[thread];
  else Object.keys(legacy).forEach(key => delete legacy[key]);
  wx.setStorageSync(LEGACY_KEY, legacy);
}
function load(ctx) {
  const account = owner();
  if (!account) return null;
  const pack = migrate(account).threads[threadKey(ctx)];
  return pack && !pack.deleted ? pack : null;
}
function save(ctx, pack) {
  const account = owner();
  const value = migrate(account);
  const key = threadKey(ctx);
  if (value.threads[key] && value.threads[key].deleted) { const error = new Error('对话已删除，请新建对话'); error.code = 'thread_deleted'; throw error; }
  const record = putLocal(value, key, pack, true);
  record.context = clone(ctx || {});
  write(account, value);
  return record;
}
function call(action, data) {
  let snapshot;
  try { snapshot = auth.requireSession(); } catch (e) { return Promise.reject(e); }
  const account = owner();
  if (!wx.cloud || !wx.cloud.callFunction) return Promise.reject(new Error('offline'));
  return wx.cloud.callFunction({ name: 'userRecords', data: Object.assign({}, data || {}, { action, expectedOpenid: owner() }) }).then(response => {
    const result = response && response.result;
    auth.check(snapshot);
    if (!result || !result.ok) { const error = new Error(result && result.reason || 'upload_failed'); error.code = result && result.reason || 'upload_failed'; throw error; }
    return result;
  }).catch(error => {
    diagnostics.report(/^get/.test(action) ? 'chat.request' : /Action$/.test(action) ? 'chat.action' : 'chat.storage', error, { owner: account, reqId: data && data.reqId || '' });
    throw error;
  });
}
function status() {
  const account = owner();
  if (!account) return { pending: 0, error: 'noauth' };
  const value = state(account);
  return { pending: value.outbox.length, error: localErrors[account] || value.error || '' };
}
function flush() {
  const account = owner();
  if (!account) return Promise.resolve({ pending: 0, error: 'noauth' });
  if (flushing[account]) return flushing[account];
  flushing[account] = (async () => {
    migrate(account);
    while (owner() === account) {
      const value = state(account);
      const operation = value.outbox[0];
      if (!operation) break;
      try {
        const result = await call(operation.action, operation);
        if (owner() !== account) break;
        if (operation.action === 'putMessages' && (!Array.isArray(result.acceptedIds) || !result.acceptedIds.includes(operation.messages[0].id))) throw new Error('not_accepted');
        const latest = state(account);
        latest.outbox = latest.outbox.filter(item => item.id !== operation.id || JSON.stringify(item) !== JSON.stringify(operation));
        latest.error = '';
        write(account, latest);
      } catch (error) {
        const latest = state(account);
        latest.error = error.code || 'upload_failed';
        write(account, latest);
        break;
      }
    }
    if (owner() === account && !state(account).outbox.length) clearLegacy(account);
    return owner() === account ? status() : { pending: state(account).outbox.length, error: 'account_changed' };
  })().finally(() => { delete flushing[account]; });
  return flushing[account];
}
async function pull(ctx, older) {
  const account = owner();
  if (!account) return null;
  migrate(account);
  const key = threadKey(ctx);
  const prior = state(account).threads[key] || {};
  if (prior.deleted) return null;
  const result = await call('getMessages', { threadKey: key, cursor: older ? prior.cursor : undefined, limit: 30 });
  if (owner() !== account) return null;
  const value = state(account);
  if (value.threads[key] && value.threads[key].deleted) return null;
  if (result.deleted) { value.threads[key] = { deleted: true }; value.outbox = value.outbox.filter(item => item.threadKey !== key); write(account, value); return null; }
  const repairedCards = new Map();
  for (const message of result.items || []) for (const card of message.cards || []) {
    const domain = require('./business-domain.js');
    if (!domain.AI_COMMAND_SCHEMAS[card.type] || card.canonicalCommand || !card.reqId || (card.draftVersion || 1) !== 1) continue;
    const record = await call('getRequest', { reqId: card.reqId });
    if (owner() !== account) return null;
    const original = record.request && record.request.status === 'succeeded' && (record.request.result.actions || []).find(action => action.actionId === card.actionId && action.type === card.type && action.payload);
    if (!original) continue;
    const restored = require('./chat.js').responseResult({ ...record.request.result, actions: [original] }, ctx).cards.find(value => value.actionId === card.actionId);
    if (restored && restored.canonicalCommand) repairedCards.set(card.id, Object.assign({}, restored, { state: card.state || 'open' }));
  }
  const messages = (result.items || []).map(message => Object.assign({}, message, { role: message.role === 'user' ? 'me' : 'ai', cards: (message.cards || []).map(card => {
    if (repairedCards.has(card.id)) return repairedCards.get(card.id);
    if (card.canonicalCommand || !require('./business-domain.js').AI_COMMAND_SCHEMAS[card.type]) return card;
    const local = prior.cards && prior.cards[card.id];
    return local && local.canonicalCommand ? Object.assign({}, local, { state: card.state || local.state }) : card;
  }) }));
  const pack = putLocal(value, key, { msgs: messages, updatedAt: prior.updatedAt || Date.now() }, false);
  pack.cursor = result.nextCursor;
  pack.hasMore = !!result.nextCursor;
  write(account, value);
  return pack;
}
function trackRequest(ctx, reqId, source, input) {
  const account = owner();
  const value = migrate(account);
  const key = threadKey(ctx);
  const pack = value.threads[key] || { threadKey: key, msgs: [], cards: {}, requests: {} };
  if (pack.deleted) throw new Error('thread_deleted');
  if (input && (input.expectedOpenid !== account || input.reqId !== reqId || input.ctxKey !== key)) throw new Error('account_changed');
  pack.requests = pack.requests || {};
  const prior = pack.requests[reqId] || {};
  const savedInput = input && !input.image && !input.attachment ? clone({ message: input.message, context: input.context, history: input.history, ...(input.pendingInteraction !== undefined ? { pendingInteraction: input.pendingInteraction } : {}), reqId: input.reqId, ctxKey: input.ctxKey, source: input.source, expectedOpenid: input.expectedOpenid }) : null;
  if (prior.input && savedInput && JSON.stringify(prior.input) !== JSON.stringify(savedInput)) throw new Error('id_conflict');
  pack.requests[reqId] = Object.assign({}, prior, { reqId, at: prior.at || Date.now(), status: prior.status || 'running', source: source || prior.source || 'manual', kind: input && input.attachment ? 'file' : input && input.image ? 'image' : prior.kind || 'text' });
  if (savedInput) pack.requests[reqId].input = savedInput;
  value.threads[key] = pack;
  write(account, value);
}
function requestInput(ctx, reqId) {
  const pack = load(ctx);
  const request = pack && pack.requests && pack.requests[reqId];
  if (!request || !request.input || request.input.expectedOpenid !== owner()) return null;
  return clone(request.input);
}
async function recover(ctx, cursor) {
  const account = owner();
  const result = await call('getRequests', { threadKey: threadKey(ctx), limit: 30, cursor });
  if (owner() !== account) return { items: [], nextCursor: null };
  const value = state(account);
  const pack = value.threads[threadKey(ctx)];
  if (pack && !pack.deleted) {
    pack.requests = pack.requests || {};
    (result.items || []).forEach(record => { pack.requests[record.reqId] = Object.assign({}, pack.requests[record.reqId] || {}, { reqId: record.reqId, status: record.status, at: record.startedAt }); });
    write(account, value);
  }
  return result;
}
function actionKey(card) { return card.actionId || 'legacy:' + card.id; }
function cardThread(card) {
  const value = state(owner());
  return Object.keys(value.threads).find(key => value.threads[key].cards && value.threads[key].cards[card.id]) || 'g';
}
async function claimAction(card) {
  const account = owner();
  await flush();
  const actionId = actionKey(card);
  const beforeCall = state(account).actions[actionId];
  const result = await call('claimAction', { actionId, reqId: card.reqId || '', cardId: card.id, threadKey: cardThread(card), claimToken: beforeCall && beforeCall.claimToken });
  if (owner() !== account) throw new Error('account_changed');
  const value = state(account);
  const local = value.actions[actionId];
  if (result.claimed) {
    value.actions[actionId] = Object.assign({}, local, { actionId, claimToken: result.claimToken, status: 'claimed' });
    write(account, value);
  } else if (local && local.status === 'completed') {
    queue(value, { id: 'finish:' + actionId, action: 'finishAction', actionId, claimToken: local.claimToken, status: 'completed', targets: local.targets || [] });
    write(account, value);
  }
  return result;
}
function finishAction(card, claimToken, status, targets) {
  const account = owner();
  const value = state(account);
  const actionId = actionKey(card);
  value.actions[actionId] = Object.assign({}, value.actions[actionId], { actionId, claimToken, status, targets: targets || [] });
  queue(value, { id: 'finish:' + actionId, action: 'finishAction', actionId, claimToken, status, targets: targets || [] });
  write(account, value);
  return flush();
}
function actionReceipt(card) { return state(owner()).actions[actionKey(card)] || null; }
function prepareLocal(card, receipt) {
  const account = owner();
  const value = state(account);
  value.actions[actionKey(card)] = Object.assign({}, value.actions[actionKey(card)], receipt);
  write(account, value);
}
function targetsPresent(card, readTarget) {
  const receipt = actionReceipt(card);
  return receipt && receipt.targets && receipt.targets.length && receipt.targets.every(target => readTarget(target, actionKey(card)));
}
async function reconcileAction(card) {
  await flush();
  return call('reconcileAction', { actionId: actionKey(card) });
}
async function rejectAction(card) {
  return call('rejectAction', { actionId: actionKey(card), reqId: card.reqId || '', cardId: card.id, threadKey: cardThread(card) });
}
function saveSessionMeta(ctx, meta) {
  const account = owner();
  if (!account || !meta || typeof meta !== 'object') return null;
  const value = migrate(account);
  const key = threadKey(ctx);
  const existing = value.threads[key];
  if (existing && existing.deleted) return null;
  const next = existing || { threadKey: key, msgs: [], cards: {}, context: clone(ctx || {}), meta: {}, requests: {}, updatedAt: Date.now(), cursor: null, hasMore: false };
  next.meta = Object.assign({}, next.meta || {}, meta);
  value.threads[key] = next;
  write(account, value);
  return next;
}
function listLocalThreads() {
  const account = owner();
  if (!account) return [];
  const value = migrate(account);
  return Object.values(value.threads || {}).filter(item => item && !item.deleted && Array.isArray(item.msgs) && item.msgs.length > 0).map(item => {
    const firstUser = item.msgs.find(m => m && (m.role === 'me' || m.role === 'user') && m.text);
    const lastMsg = item.msgs[item.msgs.length - 1];
    const meta = item.meta || {};
    return {
      threadKey: item.threadKey,
      title: meta.title || '',
      intent: meta.intent || (item.context && item.context.sessionIntent) || '',
      badge: meta.badge || '',
      preview: (lastMsg && lastMsg.text || firstUser && firstUser.text || '').slice(0, 120),
      firstUserText: firstUser && firstUser.text || '',
      count: item.msgs.length,
      createdAt: meta.createdAt || (item.msgs[0] && item.msgs[0].at) || item.updatedAt || 0,
      updatedAt: item.updatedAt || 0,
      context: item.context || {}
    };
  });
}
function deleteThread(ctx) {
  const account = owner();
  const value = migrate(account);
  const key = threadKey(ctx);
  value.threads[key] = { deleted: true, deletedAt: Date.now() };
  if (value.drafts) delete value.drafts[key];
  value.outbox = value.outbox.filter(item => item.threadKey !== key);
  queue(value, { id: 'delete:' + key, action: 'deleteThread', threadKey: key });
  write(account, value);
  clearLegacy(account, key);
  return flush();
}

module.exports = { threadKey, loadDraft, saveDraft, load, save, saveSessionMeta, listLocalThreads, pull, flush, retry: flush, status, call, trackRequest, requestInput, recover, claimAction, finishAction, rejectAction, reconcileAction, deleteThread, actionKey, actionReceipt, prepareLocal, targetsPresent, legacyStatus, keepLegacySeparate, confirmLegacyOwnership, LEGACY_KEY, PREFIX };

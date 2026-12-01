const auth = require('./auth.js');
const PREFIX = 'guyuji_advisor_drafts_v3_';
const TTL = 30 * 60 * 1000;

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function open(context) {
  wx.navigateTo({ url: '/pages/chat/chat?context=' + encodeURIComponent(JSON.stringify(normalizeContext(context || {}))) });
}
function normalizeContext(context) {
  const result = clone(context || {});
  ['sourcePage', 'plotId', 'seasonId', 'taskId', 'threadKey', 'scopeType'].forEach(key => { result[key] = String(result[key] || ''); });
  if (!result.seasonId && result.currentSeasonId) result.seasonId = String(result.currentSeasonId);
  if (result.ledgerRange) result.ledgerRange = require('./ledger-range.js').normalize(result.ledgerRange);
  return result;
}
function contextLabel(context) {
  const value = context || {};
  if (value.scopeType === 'allPlots') return '全部地块';
  if (value.scopeType === 'ledger') return '整个账本';
  if (value.rangeSnapshot) return value.rangeSnapshot.title || '当前账本筛选范围';
  if (value.ledgerRange) return require('./ledger-range.js').title(value.ledgerRange);
  if (value.taskId) return '当前任务';
  if (value.seasonId) {
    const season = require('./store.js').seasons.get(value.seasonId);
    const plot = season && require('./store.js').plots.get(season.plotId);
    return (plot && plot.name || '地块') + ' · ' + (season && season.status === 'done' ? '往季' : '当前种植季');
  }
  if (value.plotId) {
    const plot = require('./store.js').plots.get(value.plotId);
    return (plot && plot.name || '指定地块') + ' · 全部种植季';
  }
  return '全部地块和账本';
}
function draftState() {
  const owner = auth.requireSession().openid;
  const key = require('./pref.js').accountKey(PREFIX);
  const drafts = clone(wx.getStorageSync(key) || {});
  Object.keys(drafts).forEach(token => { if (drafts[token].expiresAt <= Date.now()) delete drafts[token]; });
  return { owner, key, drafts };
}
function putDraft(draft) {
  if (!draft || !['cost', 'log'].includes(draft.kind) || !draft.payload || typeof draft.payload !== 'object') throw new Error('invalid_draft');
  const state = draftState();
  const token = 'draft_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
  state.drafts[token] = Object.assign(clone(draft), { owner: state.owner, expiresAt: Date.now() + TTL });
  wx.setStorageSync(state.key, state.drafts);
  return token;
}
function takeDraft(token, kind) {
  const state = draftState();
  const draft = state.drafts[token];
  if (!draft || draft.owner !== state.owner || kind && draft.kind !== kind) return null;
  delete state.drafts[token];
  wx.setStorageSync(state.key, state.drafts);
  return clone(draft);
}
function removeDraft(token) {
  const state = draftState();
  delete state.drafts[token];
  wx.setStorageSync(state.key, state.drafts);
}

function putReview(card, binding) {
  const store = require('./store.js'), domain = require('./business-domain.js');
  const payload = clone(card.payload || {});
  if (!['plot.remove', 'season.purge', 'recycle.purge', 'recycle.empty', 'recurring.releaseOccurrence'].includes(card.type)) throw new Error('invalid_review');
  if (card.type === 'plot.remove') {
    const impact = domain.plotRemovalImpact(store.db(), payload.plotId);
    payload.affectedRecordIds = impact.affectedRecordIds;
    payload.impactReceiptId = require('./util.js').uid('impact');
  }
  const command = binding ? clone(binding.command) : { contractVersion: 2, commandId: 'review:' + (card.actionId || card.id), commandType: card.type, payload };
  if (binding && (command.actionId !== card.actionId || command.requestId !== card.reqId || command.commandType !== card.type || !binding.impactReviewId || command.impactReviewId !== binding.impactReviewId || command.impactHash !== binding.impactHash)) throw new Error('invalid_review');
  const result = binding ? null : domain.execute(store.db(), command, { today: require('./util.js').today() });
  if (!binding) command.expectedVersions = result.requiredReferences;
  const state = draftState(), token = require('./util.js').uid('review');
  state.drafts[token] = { owner: state.owner, expiresAt: Date.now() + TTL, kind: 'review', command, changes: clone(binding ? binding.changes : result.changes), card: clone(card), cardId: card.id, actionId: card.actionId || '', serverValidated: !!binding, impactHash: binding && binding.impactHash || '' };
  wx.setStorageSync(state.key, state.drafts);
  return token;
}

async function prepareReview(card) {
  const session = auth.requireSession(), chatlog = require('./chatlog.js');
  const claim = await chatlog.claimAction(card);
  auth.check(session);
  const action = claim.action;
  if (!action || !claim.claimToken || !card.reqId) throw new Error('REVIEW_REQUIRED');
  const binding = await chatlog.call('getBusinessReview', { actionId: card.actionId, claimToken: claim.claimToken, draftVersion: action.draftVersion, scopeDigest: action.scopeDigest });
  auth.check(session);
  return putReview(card, binding);
}

function reviewRows(token, type) {
  if (!token) return [];
  const review = readReview(token, type);
  return (review.changes || []).map(change => {
    const record = change.previous || change.next || {};
    return { key: change.collection + ':' + change.id, title: record.name || record.note || record.text || record.title || record.variety || change.id, id: change.id, collection: change.collection, effect: change.next ? '变更，保留原交易及结款' : '永久删除，无法恢复' };
  });
}

function readReview(token, type) {
  const state = draftState(), review = state.drafts[token];
  if (!review || review.kind !== 'review' || review.owner !== state.owner || review.command.commandType !== type) throw new Error('invalid_review');
  if (!review.serverValidated) require('./business-domain.js').execute(require('./store.js').db(), review.command, { today: require('./util.js').today() });
  else if (!Array.isArray(review.command.expectedVersions) || !/^[a-f0-9]{64}$/.test(review.impactHash || '')) throw new Error('invalid_review');
  return clone(review);
}

function recordReviewResult(token, result) {
  if (!token || !result || !result.ok) return;
  const state = draftState(), review = state.drafts[token];
  if (!review || review.kind !== 'review' || review.owner !== state.owner || !review.actionId) return;
  const command = result.command || require('./chatlog.js').actionReceipt({ actionId: review.actionId, id: review.cardId })?.command || review.command;
  const targets = (result.changes || []).map(change => ({ entityType: { plots: 'plot', seasons: 'season', costs: 'cost', logs: 'log', tasks: 'task', memory: 'memory', tags: 'tags', weather: 'weather' }[change.collection], entityId: change.id }));
  try { require('./chatlog.js').prepareLocal({ actionId: review.actionId, id: review.cardId }, { commandId: command.commandId, command, targets, status: result.status === 'cloudApplied' ? 'cloudApplied' : 'localSavedAwaitingSync', dedicatedReview: true }); }
  catch (error) { require('./util.js').toast('业务已保存，请核对结果'); }
}

async function executeReview(token, type) {
  const state = draftState(), saved = state.drafts[token];
  if (!saved || saved.kind !== 'review' || saved.owner !== state.owner || saved.command.commandType !== type) throw new Error('invalid_review');
  const receipt = require('./chatlog.js').actionReceipt({ actionId: saved.actionId, id: saved.cardId });
  const review = receipt && receipt.commandId === saved.command.commandId && receipt.command ? clone(saved) : readReview(token, type);
  if (!review.card || !review.card.reqId) throw new Error('LEGACY_REVIEW_REQUIRED');
  const result = await require('./chat.js').executeReviewed(review.card, review.command);
  if (result.ok) recordReviewResult(token, result);
  return result;
}

async function updateDraft(draft, payload) {
  if (!draft || !draft.card) throw new Error('invalid_draft');
  if (draft.owner && draft.owner !== auth.requireSession().openid) throw new Error('account_changed');
  const receipt = require('./chatlog.js').actionReceipt(draft.card);
  if (receipt && !['new', 'not_executed'].includes(receipt.status)) throw new Error('confirmation_started');
  const packBefore = require('./chatlog.js').load(draft.context || {});
  const originalCard = packBefore && packBefore.cards && packBefore.cards[draft.card.id];
  if (originalCard && (originalCard.draftVersion || 1) !== (draft.card.draftVersion || 1)) throw new Error('DRAFT_VERSION_CONFLICT');
  const card = clone(draft.card);
  card.payload = clone(payload);
  card.draftVersion = (card.draftVersion || 1) + 1;
  const operations = require('./chat.js').cardOperations(card);
  const domain = require('./business-domain.js');
  const command = { commandId: 'preview:' + card.id, commandType: operations[0].commandType, payload: operations[0].payload, ...(operations.length > 1 ? { operations } : {}) };
  domain.execute(require('./store.js').db(), command, { today: require('./util.js').today() });
  card.draftHash = domain.fingerprint(operations);
  card.metadata = domain.draftMetadata(card, require('./store.js').db(), require('./util.js').today(), originalCard || draft.card);
  if (card.actionId) {
    const result = await require('./chatlog.js').call('reviseBusinessDraft', { actionId: card.actionId, reqId: card.reqId, card, expectedDraftVersion: draft.card.draftVersion || 1 });
    if (draft.owner && draft.owner !== auth.requireSession().openid) throw new Error('account_changed');
    card.draftVersion = result.draftVersion;
    card.draftHash = result.draftHash;
    card.scopeDigest = result.scopeDigest;
    if (result.draftMetadata) card.metadata = result.draftMetadata;
  }
  card.rows = operations.flatMap(operation => {
    const value = operation.payload.patch || operation.payload;
    const rows = ['日期 ' + value.date];
    if (value.totalCents !== undefined) rows.push('核对金额 ¥' + require('./util.js').money(value.totalCents / 100));
    if (value.allocationLedger) rows.push('归属 ' + value.allocationLedger.map(item => item.originSeasonId + ' ¥' + require('./util.js').money(item.amountCents / 100)).join(' · '));
    if (value.ops) rows.push('作业 ' + value.ops.join('、'));
    if (value.text || value.note) rows.push(value.text || value.note);
    if (value.settlement) rows.push('结款 ' + ({ unknown: '还没记付款', unpaid: '还没结', partial: '结了一部分', paid: '全部结清' }[value.settlement.state] || '还没记付款'));
    if (value.stockChoice) rows.push(value.stockChoice === 'deduct' ? '确认后扣库存' : '只记录，不扣库存');
    rows.push('已修改草稿，尚未保存业务，请返回核对确认');
    return rows;
  });
  const chatlog = require('./chatlog.js');
  const pack = chatlog.load(draft.context || {});
  if (pack && pack.cards && pack.cards[card.id]) {
    pack.cards[card.id] = card;
    pack.msgs = pack.msgs.map(message => Object.assign({}, message, { ...(message.cards ? { cards: message.cards.map(value => value.id === card.id ? card : value) } : {}) }));
    chatlog.save(draft.context || {}, pack);
  }
  return card;
}

module.exports = { open, putDraft, takeDraft, removeDraft, putReview, prepareReview, reviewRows, readReview, recordReviewResult, executeReview, updateDraft, normalizeContext, contextLabel, TTL };

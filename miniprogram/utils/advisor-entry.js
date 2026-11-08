const auth = require('./auth.js');
const PREFIX = 'guyuji_advisor_drafts_v3_';
const TTL = 30 * 60 * 1000;

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function normalizeContext(context) {
  const result = clone(context || {});
  ['sourcePage', 'plotId', 'seasonId', 'taskId', 'threadKey'].forEach(key => { result[key] = String(result[key] || ''); });
  if (!result.seasonId && result.currentSeasonId) result.seasonId = String(result.currentSeasonId);
  if (result.ledgerRange) result.ledgerRange = require('./ledger-range.js').normalize(result.ledgerRange);
  return result;
}
function contextLabel(context) {
  const value = context || {};
  if (value.rangeSnapshot) return value.rangeSnapshot.title || '当前账本筛选范围';
  if (value.ledgerRange) return require('./ledger-range.js').title(value.ledgerRange);
  return value.taskId ? '当前任务' : value.seasonId ? '当前种植季' : value.plotId ? '当前地块（含历史种植季）' : '全部农田';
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
    if (value.settlement) rows.push('结款 ' + ({ unknown: '还没核对', unpaid: '还没结', partial: '结了一部分', paid: '全部结清' }[value.settlement.state] || '还没核对'));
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

module.exports = { putDraft, takeDraft, removeDraft, updateDraft, normalizeContext, contextLabel, TTL };

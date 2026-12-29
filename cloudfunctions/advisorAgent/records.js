const crypto = require('crypto');
const errorInfo = require('./error-info');

const TYPES = ['plot.create', 'plot.update', 'plot.remove', 'plot.locate', 'season.create', 'season.harvest', 'season.remove', 'season.variety', 'season.update', 'task.create', 'task.update', 'task.dismiss', 'task.complete', 'log.create', 'log.update', 'log.remove', 'cost.create', 'cost.remove', 'debt.settle', 'recurring.create', 'stock.adjust', 'tag.cost', 'tag.income', 'tag.log', 'weather.set', 'stage.calibrate', 'memory.add', 'memory.remove'];
TYPES.push('cost.update');
TYPES.push(...Object.keys(require('./business-domain').AI_COMMAND_SCHEMAS));
const FIELDS = new Set(['type', 'plotId', 'plotIds', 'seasonId', 'seasonIds', 'allocationMode', 'taskId', 'logId', 'costId', 'id', 'name', 'area', 'address', 'crop', 'sowDate', 'variety', 'seedRate', 'tillage', 'date', 'yieldJin', 'note', 'dir', 'cat', 'sub', 'cost', 'log', 'recurring', 'money', 'allocations', 'calc', 'split', 'account', 'debt', 'title', 'dueStart', 'dueEnd', 'ops', 'source', 'why', 'steps', 'ref', 'matType', 'target', 'key', 'reason', 'remember', 'text', 'machine', 'materials', 'areaMu', 'amount', 'freq', 'day', 'month', 'unit', 'qty', 'price', 't', 'p', 'wind', 'stage', 'mode', 'unitPrice', 'mu', 'people', 'rate', 'party', 'dueDate', 'settled', 'paidAmount']);
['patch', 'settlement', 'state', 'paidCents', 'totalCents', 'category', 'subtypeName', 'splitMode', 'allocationKind', 'allocationLedger', 'originSeasonId', 'originPlotId', 'attributionState', 'amountCents', 'accountKey', 'grainAllocations', 'quantityJinDecimal', 'soldQtyJinDecimal', 'unitPriceDecimal', 'areaMuDecimal', 'quantityDecimal', 'quantityBasis', 'initialPayments', 'occurredOn', 'timePrecision'].forEach(field => FIELDS.add(field));
const SOURCES = ['manual', 'ai', 'test', 'system'];
const SESSION_INTENTS = new Set(['photo', 'log', 'cost', 'ask', 'voice', 'plot']);
function cleanSessionTitle(raw, intent) {
  let s = String(raw || '').trim()
    .replace(/。请(?:先)?拟(?:一份|成)(?:地块|农事记录|账目)草稿，保存前给我核对。?/g, '')
    .replace(/。?保存前给我核对。?/g, '')
    .replace(/^请识别这张票据上的.*?帮我拟成记账草稿$/g, '拍小票记账')
    .replace(/^请帮我看看这张作物照片.*$/g, '拍照识病')
    .replace(/^请帮我看一下这个农资包装.*$/g, '拍药瓶看说明')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s === '查看图片') {
    return ({ photo: '拍照识别', log: '记农活', cost: '记账', ask: '问参谋', plot: '新增地块', voice: '语音提问' })[intent] || '新对话';
  }
  return s.length > 22 ? s.slice(0, 22) + '…' : s;
}
['phase', 'stockChoice', 'baseUnit'].forEach(field => FIELDS.add(field));
['method', 'occurredAt'].forEach(field => FIELDS.add(field));
['startAt', 'endAt', 'anchorMonth', 'enabled', 'installTotalCents', 'installPeriods'].forEach(field => FIELDS.add(field));
function key(openid, value) { return crypto.createHash('sha256').update(openid + '\0' + value).digest('hex'); }
function validId(value) { return typeof value === 'string' && /^[a-zA-Z0-9_@#.:/-]{1,160}$/.test(value); }
function writable(record) { const data = JSON.parse(JSON.stringify(record)); delete data._id; return data; }
function safeText(value, secrets) {
  let result = String(value || '');
  (secrets || []).filter(Boolean).forEach(secret => { result = result.split(secret).join('[redacted]'); });
  return result.replace(/data:[^;]+;base64,[A-Za-z0-9+/=]+/g, '[image omitted]').replace(/\bsk-[A-Za-z0-9_-]{16,}/g, '[redacted]');
}
function clean(value, secrets, depth) {
  if (depth > 5) return null;
  if (typeof value === 'string') return safeText(value, secrets).slice(0, 8000);
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.slice(0, 100).map(item => clean(item, secrets, depth + 1));
  if (!value || typeof value !== 'object') return null;
  const result = {};
  Object.keys(value).forEach(field => { if (FIELDS.has(field) || field === 'payload') result[field] = field === 'payload' ? JSON.parse(JSON.stringify(value[field])) : clean(value[field], secrets, depth + 1); });
  return result;
}
function observationValue(value, secrets, depth = 0) {
  if (depth > 6) return null;
  if (typeof value === 'string') return safeText(value, secrets).slice(0, 8000);
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.slice(0, 100).map(item => observationValue(item, secrets, depth + 1));
  if (!value || typeof value !== 'object') return null;
  const result = {};
  for (const [field, item] of Object.entries(value)) if (!['_openid', '__proto__', 'constructor', 'apiKey', 'token', 'secret'].includes(field)) result[field] = observationValue(item, secrets, depth + 1);
  return result;
}
function createRecords(db, clock, guard) {
  const now = clock || Date.now;
  async function transact(callback) {
    for (let attempt = 0; ; attempt++) {
      try { return await db.runTransaction(async txn => { if (guard) await guard(txn); return callback(txn); }); }
      catch (error) {
        const conflict = [error.code, error.errCode, error.message, error.errMsg].some(value => /DATABASE_TRANSACTION_CONFLICT|TransactionConflict|-501001/i.test(String(value || '')));
        if (!conflict || attempt >= 9) throw error;
        // SDK-wrapped commit conflicts can bypass its built-in retry.
        await new Promise(resolve => setTimeout(resolve, Math.min(80 * 2 ** attempt, 1000) + Math.floor(Math.random() * 80)));
      }
    }
  }
  async function read(collection, docId, database) {
    try { const result = await (database || db).collection(collection).doc(docId).get(); return Array.isArray(result.data) ? result.data[0] || null : result.data || null; }
    catch (error) { if (error.errCode === -502005 || error.code === 'DOCUMENT_NOT_FOUND' || /document.*(?:not exist|not found)/i.test(error.message || '')) return null; throw error; }
  }
  function order(timestamp, docId) { return String(timestamp).padStart(16, '0') + ':' + docId; }
  async function putMessage(txn, openid, threadKey, message, meta = {}) {
    const summary = await read('advisorThreads', key(openid, threadKey), txn);
    if (summary && summary.deletedAt) return false;
    const docId = key(openid, threadKey + '\0' + message.id);
    const prior = await read('advisorMessages', docId, txn);
    if (!prior) {
      await txn.collection('advisorMessages').doc(docId).set({ data: Object.assign({}, message, { _openid: openid, threadKey, orderKey: order(message.at, docId), version: '1' }) });
      const latest = !summary || message.at >= (summary.updatedAt || 0);
      const timestamp = Math.max(message.at, (summary && summary.updatedAt) || 0);
      const intent = (meta.intent && SESSION_INTENTS.has(meta.intent) ? meta.intent : '') || (summary && summary.intent) || '';
      const explicitTitle = meta.title ? String(meta.title).trim().slice(0, 40) : '';
      const derivedTitle = message.role === 'user' ? cleanSessionTitle(message.text, intent) : '';
      const title = explicitTitle || (summary && summary.title) || derivedTitle || '';
      const badge = meta.badge !== undefined ? String(meta.badge || '').slice(0, 20) : ((summary && summary.badge) || '');
      const createdAt = (summary && summary.createdAt) || message.at;
      const threadDoc = { _openid: openid, threadKey, count: ((summary && summary.count) || 0) + 1, preview: latest ? message.text.slice(0, 120) : summary.preview || '', updatedAt: timestamp, createdAt, orderKey: order(timestamp, key(openid, threadKey)), version: '1' };
      if (title) threadDoc.title = title;
      if (intent) threadDoc.intent = intent;
      if (badge) threadDoc.badge = badge;
      await txn.collection('advisorThreads').doc(key(openid, threadKey)).set({ data: threadDoc });
    }
    return true;
  }
  async function begin(openid, event, secrets, home) {
    const reqId = event.reqId || 'r_' + crypto.randomBytes(16).toString('hex');
    const threadKey = event.ctxKey || event.threadKey || 'g';
    if (!validId(reqId) || !validId(threadKey) || typeof event.message !== 'string' && event.message !== undefined || String(event.message || '').length > 64000) return { ok: false, reason: 'badargs' };
    if (!secrets) {
      const mine = await read('config', 'advisor_ai_' + openid);
      const legacy = await read('config', 'advisor_ai');
      secrets = [mine && mine.apiKey, legacy && legacy.apiKey].filter(Boolean);
    }
    const rawInput = String(event.message || '').trim();
    const input = safeText(rawInput, secrets);
    const hasAttachment = !!(event.attachment && typeof event.attachment === 'object');
    const safeFileName = hasAttachment ? safeText(event.attachment.name || '附件', secrets).slice(0, 120) : '';
    if (!input && !event.image && !hasAttachment) return { ok: false, reason: 'badargs' };
    const source = SOURCES.includes(event.source) ? event.source : (event.image || hasAttachment) ? 'ai' : 'manual';
    const inputHash = key(threadKey, JSON.stringify({ input: rawInput, image: event.image ? key('image', String(event.image)) : '', attachment: hasAttachment ? key('attachment', safeFileName + ':' + String(event.attachment.content || '')) : '', context: event.context || {}, history: event.history || [], pendingInteraction: event.pendingInteraction || null }));
    const frozenRange = home ? home.range : await require('./scope').freeze(db, openid, event.context || {});
    return transact(async txn => {
      const existing = await read('advisorRequests', key(openid, reqId), txn);
      if (existing) {
        if (existing.inputHash !== inputHash) return { ok: false, reason: 'id_conflict', reqId };
        if (existing.deletedAt) return { ok: false, reason: 'deleted', reqId };
        const status = existing.status === 'running' && existing.deadlineAt < now() ? 'timed_out' : existing.status;
        if (event.resume === true) {
          const mvp = require('./harness/mvp');
          const readOnly = existing.mas && existing.mas.readOnly === true || mvp.eligible({ message: existing.input }, 'orchestrator') || mvp.isImplicitReadOnly({ message: existing.input }, 'orchestrator');
          if (status !== 'timed_out' || !readOnly || existing.effectiveScope && (!home || existing.homeClarification !== home.clarification || existing.scopeDigest !== require('./business-domain').fingerprint(home.range)) || (existing.result && (existing.result.actions || []).length)) return { ok: false, reason: 'resume_not_allowed', reqId, status };
          const generation = (existing.executionGeneration || 1) + 1;
          if (generation > 4) return { ok: false, reason: 'resume_limit', reqId, status };
          const thread = await read('advisorThreads', key(openid, existing.threadKey), txn);
          if (!thread || thread.deletedAt) return { ok: false, reason: 'thread_deleted', reqId };
          existing.executionGeneration = generation;
          existing.status = 'running';
          existing.deadlineAt = now() + 110000;
          existing.resumedAt = now();
          existing.result = null;
          existing.mas = Object.assign({}, existing.mas || {}, { status: 'running', packets: [], updatedAt: now() });
          await txn.collection('advisorRequests').doc(key(openid, reqId)).set({ data: writable(existing) });
          return { ok: true, started: true, resumed: true, reqId, threadKey: existing.threadKey, record: existing };
        }
        return { ok: true, started: false, reqId, status, result: existing.result || null };
      }
      const timestamp = now();
      const configured = Number(process.env.ADVISOR_RECORD_DEADLINE_MS || (require('./harness/mvp').shouldOrchestrate(event) || require('./task-flow').route(event) === 'orchestrator' ? 110000 : 65000));
      const deadline = Number.isFinite(configured) && configured >= 10000 && configured <= 300000 ? configured : 65000;
      const record = { _openid: openid, reqId, threadKey, input, inputHash, source, kind: hasAttachment ? 'file' : event.image ? 'image' : 'text', status: 'running', startedAt: timestamp, deadlineAt: timestamp + deadline, elapsedMs: 0, model: '', toolNames: [], orderKey: order(timestamp, key(openid, reqId)), version: '1', executionGeneration: 1 };
      record.scopeRange = frozenRange;
      record.scopeDigest = require('./business-domain').fingerprint(record.scopeRange);
      if (home) {
        record.effectiveScope = { ...home.effectiveScope, scopeDigest: record.scopeDigest };
        record.homeClarification = home.clarification;
      }
      const ctxIntent = event.context && SESSION_INTENTS.has(event.context.sessionIntent) ? event.context.sessionIntent : (event.image ? 'photo' : hasAttachment ? 'ask' : '');
      const ctxTitle = event.context && typeof event.context.sessionTitle === 'string' ? safeText(event.context.sessionTitle, secrets).slice(0, 40) : '';
      const defaultMsgText = hasAttachment ? ('查看文件：' + safeFileName) : '查看图片';
      const userMessage = { id: 'user:' + reqId, role: 'user', text: input || defaultMsgText, kind: record.kind, reqId, at: timestamp, source, ...(hasAttachment && safeFileName ? { fileName: safeFileName } : {}) };
      if (!(await putMessage(txn, openid, threadKey, userMessage, { intent: ctxIntent, title: ctxTitle }))) return { ok: false, reason: 'thread_deleted' };
      await txn.collection('advisorRequests').doc(key(openid, reqId)).set({ data: writable(record) });
      return { ok: true, started: true, reqId, threadKey, record };
    });
  }
  async function progress(openid, reqId, model, toolTrace, executionGeneration) {
    return transact(async txn => {
      const record = await read('advisorRequests', key(openid, reqId), txn);
      if (!record || record.deletedAt || record.status !== 'running') return;
      if (executionGeneration !== undefined && record.executionGeneration !== executionGeneration) return { ok: false, reason: 'stale_execution' };
      const signature = JSON.stringify(toolTrace || []);
      if (record.progressSignature === signature && now() - (record.progressUpdatedAt || 0) < 2000) return;
      record.model = safeText(model).slice(0, 100);
      record.toolNames = (toolTrace || []).filter(name => typeof name === 'string' && /^[\w\u4e00-\u9fff:.-]{1,100}$/.test(name)).slice(0, 100);
      record.elapsedMs = Math.max(0, now() - record.startedAt);
      record.progressSignature = signature;
      record.progressUpdatedAt = now();
      await txn.collection('advisorRequests').doc(key(openid, reqId)).set({ data: writable(record) });
    });
  }
  async function checkpoint(openid, reqId, update, executionGeneration) {
    return transact(async txn => {
      const record = await read('advisorRequests', key(openid, reqId), txn);
      if (!record || record.deletedAt || record.status !== 'running') return { ok: false, reason: 'not_running' };
      if (executionGeneration !== undefined && record.executionGeneration !== executionGeneration) return { ok: false, reason: 'stale_execution' };
      if (!update || !['mas-harness-mvp/1', 'mas-harness-draft/1'].includes(update.version) || update.readOnly !== (update.version === 'mas-harness-mvp/1')) throw new Error('invalid_harness_checkpoint');
      const previous = record.mas || {};
      const packets = Array.isArray(previous.packets) ? previous.packets.slice() : [];
      if (update.packet) {
        const packet = update.packet;
        if (!/^\S{1,220}$/.test(packet.packetId || '') || !['prepared', 'running', 'succeeded', 'failed'].includes(packet.status)) throw new Error('invalid_packet_checkpoint');
        const index = packets.findIndex(item => item.packetId === packet.packetId);
        if (index >= 0) packets[index] = Object.assign({}, packets[index], packet);
        else packets.push(packet);
      }
      record.mas = {
        version: update.version,
        readOnly: update.readOnly,
        status: update.status || previous.status || 'running',
        maxParallel: update.maxParallel || previous.maxParallel || (update.readOnly ? 2 : 1),
        budget: update.budget || previous.budget || {},
        packets: packets.slice(-3),
        updatedAt: now()
      };
      await txn.collection('advisorRequests').doc(key(openid, reqId)).set({ data: writable(record) });
      return { ok: true };
    });
  }
  async function finish(openid, reqId, result, model, secrets, executionGeneration) {
    return transact(async txn => {
      const record = await read('advisorRequests', key(openid, reqId), txn);
      if (!record) throw new Error('request_missing');
      if (executionGeneration !== undefined && record.executionGeneration !== executionGeneration) return { ok: false, reason: 'stale_execution', reqId, status: 'superseded' };
      if (record.deletedAt || (await read('advisorThreads', key(openid, record.threadKey), txn) || {}).deletedAt) return { ok: false, reqId, reason: 'deleted', status: 'deleted' };
      if (record.status !== 'running') return record.result || { ok: false, reqId, reason: record.status };
      const toolTrace = (result.toolTrace || []).filter(name => typeof name === 'string' && /^[\w\u4e00-\u9fff:.-]{1,100}$/.test(name)).slice(0, 100);
      const actions = (result.actions || []).map((draft, index) => draft && TYPES.includes(draft.type) ? Object.assign(clean(draft, secrets, 0), { actionId: reqId + ':' + index, reqId }) : null).filter(Boolean).slice(0, 30);
      const status = result.ok ? 'succeeded' : result.reason === 'timeout' ? 'timed_out' : 'failed';
      const final = { ok: !!result.ok, reply: safeText(result.reply, secrets).slice(0, 64000), actions: result.ok ? actions : [], toolTrace, reqId, status, reason: result.ok ? '' : ['nokey', 'ratelimit', 'empty', 'badargs', 'timeout', 'model', 'storage', 'snapshot_invalid'].includes(result.reason) ? result.reason : 'model', model: safeText(model).slice(0, 100), elapsedMs: Math.max(0, now() - record.startedAt), source: record.source };
      if (record.effectiveScope) final.effectiveScope = record.effectiveScope;
      if (['model_timeout', 'draft_explanation_timeout', 'evidence_guard'].includes(result.recoveredFrom)) final.recoveredFrom = result.recoveredFrom;
      if (result.explanationComplete === false) final.explanationComplete = false;
      if (result.evidenceGuarded === true) final.evidenceGuarded = true;
      if (typeof result.route === 'string') final.route = safeText(result.route).slice(0, 50);
      if (typeof result.intent === 'string') final.intent = safeText(result.intent).slice(0, 50);
      if (result.stageDurations && typeof result.stageDurations === 'object') {
        final.stageDurations = {};
        ['admitMs', 'runMs', 'modelMs', 'toolMs'].forEach(field => { if (Number.isFinite(result.stageDurations[field]) && result.stageDurations[field] >= 0) final.stageDurations[field] = Math.round(result.stageDurations[field]); });
        ['modelCalls', 'toolCalls'].forEach(field => { if (Number.isSafeInteger(result.stageDurations[field]) && result.stageDurations[field] >= 0) final.stageDurations[field] = Math.min(1000, result.stageDurations[field]); });
        ['promptTokens', 'completionTokens', 'totalTokens'].forEach(field => { if (Number.isSafeInteger(result.stageDurations[field]) && result.stageDurations[field] >= 0) final.stageDurations[field] = Math.min(10000000, result.stageDurations[field]); });
      }
      const normalizedInteraction = require('./task-flow').interaction(result.interaction);
      if (normalizedInteraction) final.interaction = normalizedInteraction;
      if (Array.isArray(result.evidenceRefs)) final.evidenceRefs = result.evidenceRefs.filter(reference => reference && validId(reference.id) && ['plot', 'season', 'weather', 'kb', 'cost', 'log', 'task', 'memory', 'tags'].includes(reference.kind)).slice(0, 30).map(reference => ({ kind: reference.kind, id: reference.id, label: safeText(reference.label).slice(0, 120), fields: Array.isArray(reference.fields) ? reference.fields.map(field => safeText(field).slice(0, 40)).filter(Boolean).slice(0, 12) : [], source: ['local_snapshot', 'local_pending_upload', 'cloud'].includes(reference.source) ? reference.source : 'cloud', updatedAt: Number.isFinite(reference.updatedAt) ? reference.updatedAt : 0, ...(typeof reference.version === 'string' && /^[a-f0-9]{16}$/.test(reference.version) ? { version: reference.version } : {}) }));
      if (Array.isArray(result.queryEvidence)) final.queryEvidence = result.queryEvidence.slice(0, 20).map(observation => {
        const value = {};
        for (const field of ['tool', 'scope', 'source', 'complete', 'truncated', 'warnings', 'sourceRefs', 'observedVersions', 'summary', 'trend', 'trendScope', 'balance', 'balanceScope', 'accounts', 'stockValuation', 'totalCount', 'recordCount']) if (observation[field] !== undefined) value[field] = observationValue(observation[field], secrets);
        if ((observation.sourceRefs || []).length > 100 || (observation.observedVersions || []).length > 100) { value.truncated = true; value.warnings = [...(value.warnings || []), 'query_provenance_truncated']; }
        return value;
      });
      if (result.mas && ['mas-harness-mvp/1', 'mas-harness-draft/1'].includes(result.mas.version) && result.mas.readOnly === (result.mas.version === 'mas-harness-mvp/1') && (result.mas.readOnly === false || !final.actions.length)) {
        final.mas = {
          version: result.mas.version,
          readOnly: result.mas.readOnly === true,
          maxParallel: result.mas.readOnly ? 2 : 1,
          packetCount: Math.max(0, Math.min(3, Number(result.mas.packetCount) || 0)),
          succeeded: Math.max(0, Math.min(3, Number(result.mas.succeeded) || 0)),
          failed: Math.max(0, Math.min(3, Number(result.mas.failed) || 0)),
          skills: (Array.isArray(result.mas.skills) ? result.mas.skills : []).slice(0, 3).map(skill => ({ name: safeText(skill.name).slice(0, 60), version: safeText(skill.version).slice(0, 20), sha256: /^[a-f0-9]{64}$/.test(skill.sha256 || '') ? skill.sha256 : '' }))
        };
      }
      final.suggestions = Array.isArray(result.suggestions) ? result.suggestions.map(value => safeText(value, secrets).trim()).filter(value => value.length >= 4 && value.length <= 40).slice(0, 3) : [];
      if (Array.isArray(result.references)) final.references = result.references.filter(reference => reference && validId(reference.id) && reference.kind === 'cost').slice(0, 30).map(reference => ({ id: reference.id, kind: 'cost', updatedAt: Number.isFinite(reference.updatedAt) ? reference.updatedAt : 0, source: ['local_snapshot', 'local_pending_upload', 'cloud'].includes(reference.source) ? reference.source : 'cloud' }));
      if (!final.ok) final.diagnostic = errorInfo.valid(result.diagnostic) ? Object.assign({}, result.diagnostic) : errorInfo.build({ reason: final.reason }, 'ai.model');
      const diagnostics = [];
      for (const value of (Array.isArray(result.diagnostics) ? result.diagnostics : []).concat(final.diagnostic || []).slice(0, 10)) {
        if (errorInfo.valid(value) && diagnostics.length < 5 && !diagnostics.some(previous => JSON.stringify(previous) === JSON.stringify(value))) diagnostics.push(Object.assign({}, value));
      }
      if (diagnostics.length) { record.diagnostics = diagnostics; final.diagnostics = diagnostics; }
      Object.assign(record, { status, result: final, model: final.model, toolNames: toolTrace, elapsedMs: final.elapsedMs, finishedAt: now(), reason: final.reason, route: final.route || '', intent: final.intent || '', stageDurations: final.stageDurations || {}, interactionKind: final.interaction && final.interaction.kind || '', evidenceCount: (final.evidenceRefs || []).length, recoveredFrom: final.recoveredFrom || '', evidenceGuarded: final.evidenceGuarded === true });
      if (final.mas) record.mas = Object.assign({}, record.mas || {}, { status, summary: final.mas });
      if (final.diagnostic) record.diagnostic = final.diagnostic;
      await txn.collection('advisorRequests').doc(key(openid, reqId)).set({ data: writable(record) });
      if (final.ok) await putMessage(txn, openid, record.threadKey, { id: 'ai:' + reqId, role: 'assistant', text: final.reply, reqId, at: record.finishedAt, source: 'ai', status, model: final.model, toolNames: toolTrace, references: final.references || [], interaction: final.interaction, evidenceRefs: final.evidenceRefs, ...(final.effectiveScope ? { effectiveScope: final.effectiveScope } : {}), prompts: final.suggestions }, { badge: final.actions.length ? '待确认' : '已解答' });
      return final;
    });
  }
  return { begin, progress, checkpoint, finish };
}

module.exports = { createRecords, key, clean };

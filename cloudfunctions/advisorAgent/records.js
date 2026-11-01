const crypto = require('crypto');
const errorInfo = require('./error-info');

const TYPES = ['plot.create', 'plot.update', 'plot.remove', 'plot.locate', 'season.create', 'season.harvest', 'season.remove', 'season.variety', 'season.update', 'task.create', 'task.update', 'task.dismiss', 'task.complete', 'log.create', 'log.update', 'log.remove', 'cost.create', 'cost.remove', 'debt.settle', 'recurring.create', 'stock.adjust', 'tag.cost', 'tag.income', 'tag.log', 'weather.set', 'stage.calibrate', 'memory.add', 'memory.remove'];
const FIELDS = new Set(['type', 'plotId', 'seasonId', 'seasonIds', 'taskId', 'logId', 'costId', 'id', 'name', 'area', 'address', 'crop', 'sowDate', 'variety', 'seedRate', 'tillage', 'date', 'yieldJin', 'note', 'dir', 'cat', 'sub', 'cost', 'log', 'recurring', 'money', 'allocations', 'calc', 'split', 'account', 'debt', 'title', 'dueStart', 'dueEnd', 'ops', 'source', 'why', 'steps', 'ref', 'matType', 'target', 'key', 'reason', 'remember', 'text', 'machine', 'materials', 'areaMu', 'amount', 'freq', 'day', 'month', 'unit', 'qty', 'price', 't', 'p', 'wind', 'stage', 'mode', 'unitPrice', 'mu', 'people', 'rate', 'party', 'dueDate', 'settled', 'paidAmount']);
const SOURCES = ['manual', 'ai', 'test', 'system'];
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
  Object.keys(value).forEach(field => { if (FIELDS.has(field)) result[field] = clean(value[field], secrets, depth + 1); });
  return result;
}
function createRecords(db, clock) {
  const now = clock || Date.now;
  async function transact(callback) {
    for (let attempt = 0; ; attempt++) {
      try { return await db.runTransaction(callback); }
      catch (error) {
        const conflict = [error.code, error.errCode, error.message, error.errMsg].some(value => /DATABASE_TRANSACTION_CONFLICT|TransactionConflict/i.test(String(value || '')));
        if (!conflict || attempt >= 2) throw error;
        // SDK-wrapped commit conflicts can bypass its built-in retry.
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
  }
  async function read(collection, docId, database) {
    try { const result = await (database || db).collection(collection).doc(docId).get(); return Array.isArray(result.data) ? result.data[0] || null : result.data || null; }
    catch (error) { if (error.errCode === -502005 || error.code === 'DOCUMENT_NOT_FOUND' || /document.*(?:not exist|not found)/i.test(error.message || '')) return null; throw error; }
  }
  function order(timestamp, docId) { return String(timestamp).padStart(16, '0') + ':' + docId; }
  async function putMessage(txn, openid, threadKey, message) {
    const summary = await read('advisorThreads', key(openid, threadKey), txn);
    if (summary && summary.deletedAt) return false;
    const docId = key(openid, threadKey + '\0' + message.id);
    const prior = await read('advisorMessages', docId, txn);
    if (!prior) {
      await txn.collection('advisorMessages').doc(docId).set({ data: Object.assign({}, message, { _openid: openid, threadKey, orderKey: order(message.at, docId), version: '1' }) });
      const latest = !summary || message.at >= (summary.updatedAt || 0);
      const timestamp = Math.max(message.at, (summary && summary.updatedAt) || 0);
      await txn.collection('advisorThreads').doc(key(openid, threadKey)).set({ data: { _openid: openid, threadKey, count: ((summary && summary.count) || 0) + 1, preview: latest ? message.text.slice(0, 120) : summary.preview || '', updatedAt: timestamp, orderKey: order(timestamp, key(openid, threadKey)), version: '1' } });
    }
    return true;
  }
  async function begin(openid, event, secrets) {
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
    if (!input && !event.image) return { ok: false, reason: 'badargs' };
    const source = SOURCES.includes(event.source) ? event.source : event.image ? 'ai' : 'manual';
    const inputHash = key(threadKey, JSON.stringify({ input: rawInput, image: event.image ? key('image', String(event.image)) : '', context: event.context || {}, history: event.history || [] }));
    return transact(async txn => {
      const existing = await read('advisorRequests', key(openid, reqId), txn);
      if (existing) {
        if (existing.inputHash !== inputHash) return { ok: false, reason: 'id_conflict', reqId };
        if (existing.deletedAt) return { ok: false, reason: 'deleted', reqId };
        const status = existing.status === 'running' && existing.deadlineAt < now() ? 'timed_out' : existing.status;
        return { ok: true, started: false, reqId, status, result: existing.result || null };
      }
      const timestamp = now();
      const configured = Number(process.env.ADVISOR_RECORD_DEADLINE_MS || 65000);
      const deadline = Number.isFinite(configured) && configured >= 10000 && configured <= 300000 ? configured : 65000;
      const record = { _openid: openid, reqId, threadKey, input, inputHash, source, kind: event.image ? 'image' : 'text', status: 'running', startedAt: timestamp, deadlineAt: timestamp + deadline, elapsedMs: 0, model: '', toolNames: [], orderKey: order(timestamp, key(openid, reqId)), version: '1' };
      if (!(await putMessage(txn, openid, threadKey, { id: 'user:' + reqId, role: 'user', text: input || '查看图片', kind: record.kind, reqId, at: timestamp, source }))) return { ok: false, reason: 'thread_deleted' };
      await txn.collection('advisorRequests').doc(key(openid, reqId)).set({ data: writable(record) });
      return { ok: true, started: true, reqId, threadKey, record };
    });
  }
  async function progress(openid, reqId, model, toolTrace) {
    return transact(async txn => {
      const record = await read('advisorRequests', key(openid, reqId), txn);
      if (!record || record.deletedAt || record.status !== 'running') return;
      record.model = safeText(model).slice(0, 100);
      record.toolNames = (toolTrace || []).filter(name => typeof name === 'string' && /^[\w\u4e00-\u9fff:.-]{1,100}$/.test(name)).slice(0, 100);
      record.elapsedMs = Math.max(0, now() - record.startedAt);
      await txn.collection('advisorRequests').doc(key(openid, reqId)).set({ data: writable(record) });
    });
  }
  async function finish(openid, reqId, result, model, secrets) {
    return transact(async txn => {
      const record = await read('advisorRequests', key(openid, reqId), txn);
      if (!record) throw new Error('request_missing');
      if (record.deletedAt || (await read('advisorThreads', key(openid, record.threadKey), txn) || {}).deletedAt) return { ok: false, reqId, reason: 'deleted', status: 'deleted' };
      if (record.status !== 'running') return record.result || { ok: false, reqId, reason: record.status };
      const toolTrace = (result.toolTrace || []).filter(name => typeof name === 'string' && /^[\w\u4e00-\u9fff:.-]{1,100}$/.test(name)).slice(0, 100);
      const actions = (result.actions || []).map((draft, index) => draft && TYPES.includes(draft.type) ? Object.assign(clean(draft, secrets, 0), { actionId: reqId + ':' + index, reqId }) : null).filter(Boolean).slice(0, 30);
      const status = result.ok ? 'succeeded' : result.reason === 'timeout' ? 'timed_out' : 'failed';
      const final = { ok: !!result.ok, reply: safeText(result.reply, secrets).slice(0, 64000), actions: result.ok ? actions : [], toolTrace, reqId, status, reason: result.ok ? '' : ['nokey', 'ratelimit', 'empty', 'badargs', 'timeout', 'model', 'storage'].includes(result.reason) ? result.reason : 'model', model: safeText(model).slice(0, 100), elapsedMs: Math.max(0, now() - record.startedAt), source: record.source };
      if (!final.ok) final.diagnostic = errorInfo.valid(result.diagnostic) ? Object.assign({}, result.diagnostic) : errorInfo.build({ reason: final.reason }, 'ai.model');
      const diagnostics = [];
      for (const value of (Array.isArray(result.diagnostics) ? result.diagnostics : []).concat(final.diagnostic || []).slice(0, 10)) {
        if (errorInfo.valid(value) && diagnostics.length < 5 && !diagnostics.some(previous => JSON.stringify(previous) === JSON.stringify(value))) diagnostics.push(Object.assign({}, value));
      }
      if (diagnostics.length) { record.diagnostics = diagnostics; final.diagnostics = diagnostics; }
      Object.assign(record, { status, result: final, model: final.model, toolNames: toolTrace, elapsedMs: final.elapsedMs, finishedAt: now(), reason: final.reason });
      if (final.diagnostic) record.diagnostic = final.diagnostic;
      await txn.collection('advisorRequests').doc(key(openid, reqId)).set({ data: writable(record) });
      if (final.ok) await putMessage(txn, openid, record.threadKey, { id: 'ai:' + reqId, role: 'assistant', text: final.reply, reqId, at: record.finishedAt, source: 'ai', status, model: final.model, toolNames: toolTrace });
      return final;
    });
  }
  return { begin, progress, finish };
}

module.exports = { createRecords, key, clean };

const crypto = require('crypto');
const auth = require('./auth');
const { AsyncLocalStorage } = require('async_hooks');
const { createBusiness } = require('./business');
const { createCommands, operationTargets, runTransaction } = require('./business-command');
const { createBoundaries } = require('./plot-boundaries');
const errorInfo = require('./error-info');
const DIAGNOSTIC_RETENTION_MS = 14 * 86400000;
const STARTUP_RETENTION_MS = 30 * 86400000;

const EVENT_NAMES = ['app_open', 'plot_created', 'plot_updated', 'season_created', 'season_updated', 'cost_saved', 'cost_updated', 'cost_deleted', 'cost_restored', 'log_saved', 'log_updated', 'log_deleted', 'log_restored', 'sync_failed', 'sync_recovered', 'restore_completed', 'ai_requested', 'ai_succeeded', 'ai_failed', 'ai_action_confirmed', 'ai_action_rejected', 'ai_chat_opened', 'ai_clarification_shown', 'ai_draft_created', 'ai_action_completed', 'ai_answer_feedback', 'startup_perf'];
EVENT_NAMES.push('runtime_error');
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
function badgeForAction(actionType) {
  const type = String(actionType || '');
  if (/^(cost|grainSale|debt)\./.test(type)) return '已记账';
  if (/^log\./.test(type)) return '已记农活';
  if (/^plot\./.test(type)) return '已建地块';
  if (/^task\./.test(type)) return '已设待办';
  return '已保存';
}
function sanitizeSessionMeta(meta, secrets, redactFn) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
  const out = {};
  if (meta.title !== undefined && meta.title !== '') out.title = text(redactFn(String(meta.title), secrets), 60).trim();
  if (meta.intent !== undefined && meta.intent !== '') {
    const intent = String(meta.intent);
    if (!SESSION_INTENTS.has(intent)) fail('badargs');
    out.intent = intent;
  }
  if (meta.badge !== undefined && meta.badge !== '') out.badge = text(redactFn(String(meta.badge), secrets), 24).trim();
  return out;
}
const EVENT_STATUSES = ['', 'opened', 'created', 'updated', 'deleted', 'restored', 'saved_local', 'saved', 'synced', 'pending', 'failed', 'recovered', 'completed', 'requested', 'running', 'succeeded', 'timed_out', 'confirmed', 'rejected', 'uncertain', 'success', 'error', 'local_storage', 'upload_failed', 'offline', 'conflict', 'pull_failed', 'helpful', 'unhelpful', 'adopted', 'complete', 'partial_timeout', 'partial_background', 'unsupported'];
const EVENT_FIELDS = ['id', 'name', 'at', 'entityType', 'entityId', 'reqId', 'status', 'source', 'version', 'diagnostic', 'performance', 'envVersion', 'appVersion'];
const TYPES = ['', 'plot', 'plots', 'season', 'seasons', 'cost', 'costs', 'log', 'logs', 'task', 'tasks', 'memory', 'weather', 'tags', 'account', 'stock', 'recurring', 'thread', 'request', 'action'];
const ACTION_TYPES = ['plot.create', 'plot.update', 'plot.remove', 'plot.locate', 'season.create', 'season.harvest', 'season.remove', 'season.variety', 'season.update', 'task.create', 'task.update', 'task.dismiss', 'task.complete', 'log.create', 'log.update', 'log.remove', 'cost.create', 'cost.remove', 'debt.settle', 'recurring.create', 'stock.adjust', 'tag.cost', 'tag.income', 'tag.log', 'weather.set', 'stage.calibrate', 'memory.add', 'memory.remove'];
ACTION_TYPES.push('cost.update');
ACTION_TYPES.push(...Object.keys(require('./business-domain').AI_COMMAND_SCHEMAS));
const CARD_KEYS = ['id', 'type', 'canonicalCommand', 'tag', 'tagCls', 'title', 'rows', 'warn', 'ok', 'state', 'reqId', 'actionId', 'payload', 'draftVersion', 'draftHash', 'scopeDigest'];
const PAYLOAD_KEYS = ['plotId', 'plotIds', 'seasonId', 'seasonIds', 'allocationMode', 'taskId', 'logId', 'costId', 'id', 'name', 'area', 'address', 'crop', 'sowDate', 'variety', 'seedRate', 'tillage', 'date', 'yieldJin', 'note', 'dir', 'cat', 'sub', 'allocations', 'calc', 'split', 'account', 'debt', 'title', 'dueStart', 'dueEnd', 'ops', 'source', 'why', 'steps', 'ref', 'matType', 'target', 'key', 'reason', 'remember', 'text', 'machine', 'materials', 'areaMu', 'amount', 'freq', 'day', 'month', 'unit', 'qty', 'price', 't', 'p', 'wind', 'stage', 'actionId', 'reqId'];
const SAFE_NESTED_KEYS = new Set(PAYLOAD_KEYS.concat(['type', 'mode', 'unitPrice', 'mu', 'people', 'rate', 'party', 'dueDate', 'settled', 'paidAmount', 'old', 'now']));
['phase', 'stockChoice', 'baseUnit', 'cost', 'money'].forEach(field => SAFE_NESTED_KEYS.add(field));
['patch', 'settlement', 'state', 'paidCents', 'totalCents', 'category', 'subtypeName', 'splitMode', 'allocationKind', 'allocationLedger', 'originSeasonId', 'originPlotId', 'attributionState', 'amountCents', 'accountKey', 'grainAllocations', 'quantityJinDecimal', 'soldQtyJinDecimal', 'unitPriceDecimal', 'areaMuDecimal', 'quantityDecimal', 'quantityBasis', 'initialPayments', 'occurredOn', 'timePrecision'].forEach(field => SAFE_NESTED_KEYS.add(field));
['attachments', 'fileID', 'size', 'expr', 'occurredAt', 'method', 'openingInclusion', 'openingRevision', 'included'].forEach(field => SAFE_NESTED_KEYS.add(field));

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function id(value, fallback) {
  if (value === undefined || value === '') { if (fallback !== undefined) return fallback; fail('badargs'); }
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_@#.:/-]{1,160}$/.test(value)) fail('badargs');
  return value;
}
function key(openid, value) { return crypto.createHash('sha256').update(openid + '\0' + value).digest('hex'); }
function writable(record) { const data = JSON.parse(JSON.stringify(record)); delete data._id; return data; }
function expectedTargets(draft, actionId, snapshot, today) {
  if (draft.canonicalCommand === true) return operationTargets(require('./business-domain').actionOperations(draft, snapshot, today));
  const payload = draft.payload || draft;
  const type = draft.type;
  if (require('./business-domain').AI_COMMAND_SCHEMAS[type]) {
    if (type.startsWith('stock.') || type.startsWith('recurring.') || ['accounts.update', 'configuration.apply'].includes(type)) return [{ entityType: 'tags', entityId: 'tags' }];
    if (type === 'budget.set') return [{ entityType: 'season', entityId: payload.seasonId }];
    if (type === 'weather.reset' || type === 'weather.correct') return [{ entityType: 'plot', entityId: payload.plotId }];
    if (type === 'harvest.upsert') return [{ entityType: 'season', entityId: payload.seasonId || payload.rows && payload.rows[0] && payload.rows[0].seasonId }];
    if (type === 'grainSale.update') return [{ entityType: 'cost', entityId: payload.costId }];
    if (type === 'task.reopen') return [{ entityType: 'task', entityId: payload.taskId }];
    if (type === 'memory.update') return [{ entityType: 'memory', entityId: payload.memoryId }];
  }
  if (type === 'weather.set') return [{ entityType: 'plot', entityId: payload.plotId }, { entityType: 'tags', entityId: 'tags' }];
  const entityType = type.split('.')[0];
  if (type === 'log.create') return null;
  if (['plot.create', 'season.create', 'cost.create', 'task.create', 'recurring.create', 'memory.add'].includes(type)) return [{ entityType, entityId: 'ai_' + actionId + ':0' }];
  if (['stock', 'tag'].includes(entityType)) return [{ entityType: 'tags', entityId: 'tags' }];
  const targetType = entityType === 'stage' ? 'season' : entityType === 'debt' ? 'cost' : entityType;
  const entityId = payload[targetType + 'Id'] || payload.plotId || payload.id;
  const targets = entityId ? [{ entityType: targetType, entityId }] : [];
  if (['plot.remove', 'season.remove', 'memory.remove', 'weather.set', 'stage.calibrate', 'debt.settle'].includes(type)) targets.push({ entityType: 'tags', entityId: 'tags' });
  return targets;
}
function at(value) { if (!Number.isSafeInteger(value) || value < 0 || value > Date.now() + 86400000) fail('badargs'); return value; }
function text(value, max) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || /data:[^;]+;base64,|-----BEGIN .*PRIVATE KEY-----|\b(?:sk|AKIA)-[A-Za-z0-9]{16,}/.test(value)) fail('badargs');
  return value;
}
function safeNested(value, depth) {
  if (depth > 5) fail('badargs');
  if (typeof value === 'string') return text(value, 8000);
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) { if (value.length > 100) fail('badargs'); return value.map(item => safeNested(item, depth + 1)); }
  if (!value || typeof value !== 'object') fail('badargs');
  const result = {};
  Object.keys(value).forEach(field => { if (SAFE_NESTED_KEYS.has(field)) result[field] = safeNested(value[field], depth + 1); });
  return result;
}
function card(value) {
  if (!value || !ACTION_TYPES.includes(value.type)) fail('badargs');
  const result = {};
  CARD_KEYS.forEach(field => {
    if (value[field] === undefined) return;
    if (field === 'payload' && value.canonicalCommand === true && require('./business-domain').AI_COMMAND_SCHEMAS[value.type]) {
      const domain = require('./business-domain');
      if (!domain.schemaMatches(value.payload, { type: 'object', properties: domain.AI_COMMAND_SCHEMAS[value.type], required: domain.AI_COMMAND_REQUIRED[value.type], additionalProperties: false })) fail('badargs');
      result.payload = JSON.parse(JSON.stringify(value.payload));
    } else if (field === 'payload') result.payload = safeNested(value.payload, 0);
    else if (field === 'rows') result.rows = safeNested(value.rows, 0);
    else if (field === 'draftVersion') { if (!Number.isSafeInteger(value.draftVersion) || value.draftVersion < 1) fail('badargs'); result.draftVersion = value.draftVersion; }
    else if (['ok', 'canonicalCommand'].includes(field) && typeof value[field] === 'boolean') result[field] = value[field];
    else result[field] = text(value[field], field === 'title' || field === 'warn' ? 8000 : 200);
  });
  return result;
}
const PERFORMANCE_ENTRY = { entryType: 'string', name: 'string', path: 'string', navigationType: 'string', moduleName: 'string', packageName: 'string', startTime: 'number', duration: 'number', pageId: 'number', packageSize: 'number', fileCount: 'number', viewLayerReadyTime: 'number', initDataSendTime: 'number', initDataRecvTime: 'number', viewLayerRenderStartTime: 'number', viewLayerRenderEndTime: 'number' };
const PERFORMANCE_SCHEMA = {
  native: {
    appLaunch: 'entry', renders: ['entry'], scripts: ['entry'], packages: ['entry'], routes: ['entry'], paints: ['entry'],
    resources: { count: 'number', totalDuration: 'number', maxDuration: 'number' }
  },
  custom: {
    marks: [{ name: 'string', at: 'number' }],
    spans: [{ name: 'string', start: 'number', duration: 'number', status: 'string' }],
    firstReady: { route: 'string', at: 'number', authenticated: 'boolean' },
    usableReady: { route: 'string', at: 'number', authenticated: 'boolean' }
  },
  context: {
    platform: 'string', model: 'string', system: 'string', SDKVersion: 'string', wechatVersion: 'string', deviceLevel: 'string', deviceScore: 'number',
    entryPath: 'string', scene: 'number', networkType: 'string', authStatus: 'string', restoreIntended: 'boolean', relaunched: 'boolean', performanceSupported: 'boolean',
    counts: { plots: 'number', seasons: 'number', costs: 'number', logs: 'number', tasks: 'number' }
  }
};
function performanceValue(value, schema) {
  if (schema === 'string') return text(value, 160);
  if (schema === 'number') { if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e15) fail('badargs'); return value; }
  if (schema === 'boolean') { if (typeof value !== 'boolean') fail('badargs'); return value; }
  if (schema === 'entry') return performanceObject(value, PERFORMANCE_ENTRY);
  if (Array.isArray(schema)) {
    if (!Array.isArray(value) || value.length > 64) fail('badargs');
    return value.map(item => performanceValue(item, schema[0]));
  }
  return performanceObject(value, schema);
}
function performanceObject(value, schema) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('badargs');
  const result = {};
  Object.keys(value).forEach(key => {
    if (!Object.prototype.hasOwnProperty.call(schema, key) || value[key] === undefined) fail('badargs');
    result[key] = performanceValue(value[key], schema[key]);
  });
  return result;
}
function performanceRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('badargs');
  if (JSON.stringify(value).length > 30000) fail('badargs');
  const result = performanceObject(value, PERFORMANCE_SCHEMA);
  if (!result.native || !result.custom || !result.context) fail('badargs');
  return result;
}
function eventRecord(value) {
  if (!value || Object.keys(value).some(field => !EVENT_FIELDS.includes(field)) || !EVENT_NAMES.includes(value.name) || !SOURCES.includes(value.source) || !TYPES.includes(value.entityType || '') || !EVENT_STATUSES.includes(value.status || '') || value.version !== '1') fail('badargs');
  const result = { id: id(value.id), name: value.name, at: at(value.at), entityType: value.entityType || '', entityId: id(value.entityId, ''), reqId: id(value.reqId, ''), status: id(value.status, ''), source: value.source, version: '1' };
  if (value.name === 'runtime_error') {
    if (!errorInfo.valid(value.diagnostic)) fail('badargs');
    result.diagnostic = Object.assign({}, value.diagnostic);
  } else if (value.diagnostic !== undefined) fail('badargs');
  if (value.name === 'startup_perf') result.performance = performanceRecord(value.performance);
  else if (value.performance !== undefined) fail('badargs');
  if (value.envVersion !== undefined) {
    if (!['develop', 'trial', 'release'].includes(value.envVersion)) fail('badargs');
    result.envVersion = value.envVersion;
  }
  if (value.appVersion !== undefined) {
    if (typeof value.appVersion !== 'string' || !/^[0-9]{1,3}(?:\.[0-9]{1,3}){1,3}$/.test(value.appVersion)) fail('badargs');
    result.appVersion = value.appVersion;
  }
  return result;
}
function messageRecord(value) {
  if (!value || !['me', 'ai', 'user', 'assistant'].includes(value.role)) fail('badargs');
  const result = { id: id(value.id), role: ['me', 'user'].includes(value.role) ? 'user' : 'assistant', text: text(value.text || value.content || '', 64000), at: at(value.at), source: SOURCES.includes(value.source) ? value.source : 'manual', reqId: id(value.reqId, ''), version: '1' };
  if (value.kind === 'image' || value.kind === 'file') result.kind = value.kind;
  if (typeof value.fileName === 'string' && value.fileName.trim()) result.fileName = text(value.fileName, 120);
  if (Array.isArray(value.cards)) { if (value.cards.length > 30) fail('badargs'); result.cards = value.cards.map(card); }
  if (Array.isArray(value.toolNames)) result.toolNames = value.toolNames.slice(0, 100).map(name => { if (typeof name !== 'string' || !/^[\w\u4e00-\u9fff:.-]{1,120}$/.test(name)) fail('badargs'); return name; });
  if (Array.isArray(value.references)) result.references = value.references.slice(0, 30).map(reference => ({ id: id(reference.id), kind: reference.kind === 'cost' ? 'cost' : '', updatedAt: Number.isFinite(reference.updatedAt) ? reference.updatedAt : 0, source: ['local_snapshot', 'local_pending_upload', 'cloud'].includes(reference.source) ? reference.source : 'cloud' }));
  if (value.interaction && typeof value.interaction === 'object') {
    const input = value.interaction;
    const normalized = { kind: id(input.kind) };
    if (!['clarify', 'draft', 'answer', 'error'].includes(normalized.kind)) fail('badargs');
    if (input.intent) normalized.intent = text(input.intent, 50);
    if (input.slot) normalized.slot = text(input.slot, 30);
    if (input.selectedOption) normalized.selectedOption = text(input.selectedOption, 100);
    if (input.manualKind) normalized.manualKind = input.manualKind === 'log' ? 'log' : 'cost';
    if (input.reason === 'local_pending') normalized.reason = 'local_pending';
    if (input.seasonId) normalized.seasonId = id(input.seasonId);
    if (Number.isSafeInteger(input.attempt)) normalized.attempt = Math.max(0, Math.min(3, input.attempt));
    if (Array.isArray(input.options)) normalized.options = input.options.slice(0, 6).map(item => ({ label: text(item && item.label, 60), value: id(item && item.value) }));
    if (input.draft && typeof input.draft === 'object') normalized.draft = safeNested(input.draft, 0);
    result.interaction = normalized;
  }
  if (Array.isArray(value.evidenceRefs)) result.evidenceRefs = value.evidenceRefs.slice(0, 30).map(reference => {
    if (!reference || !['plot', 'season', 'weather', 'kb', 'cost', 'log', 'task', 'memory', 'tags'].includes(reference.kind)) fail('badargs');
    if (reference.version !== undefined && !/^[a-f0-9]{16}$/.test(reference.version)) fail('badargs');
    return { kind: reference.kind, id: id(reference.id), label: text(reference.label, 120), fields: Array.isArray(reference.fields) ? reference.fields.slice(0, 12).map(field => text(field, 40)) : [], updatedAt: Number.isFinite(reference.updatedAt) ? reference.updatedAt : 0, source: ['local_snapshot', 'local_pending_upload', 'cloud'].includes(reference.source) ? reference.source : 'cloud', ...(reference.version ? { version: reference.version } : {}) };
  });
  if (Array.isArray(value.prompts)) result.prompts = value.prompts.slice(0, 3).map(prompt => text(prompt, 40)).filter(Boolean);
  if (value.model) result.model = text(value.model, 100);
  if (value.status) result.status = id(value.status);
  return result;
}
function view(value) {
  if (!value) return null;
  const result = Object.assign({}, value);
  ['_openid', '_id', 'orderKey', 'claimToken', 'inputHash'].forEach(field => delete result[field]);
  return result;
}
function createService(db, clock, storage) {
  const now = clock || Date.now;
  const context = new AsyncLocalStorage();
  const raw = db;
  function guardedQuery(name, steps) {
    let query = raw.collection(name);
    steps.forEach(([method, args]) => { query = query[method](...args); });
    return new Proxy(query, { get(target, method) {
      if (['set', 'update', 'remove', 'add'].includes(method)) return async (...args) => {
        const session = context.getStore();
        if (!session) auth.fail('noauth');
        if (!steps.some(([step]) => step === 'doc')) {
          if (method !== 'remove') auth.fail('bad_action');
          let removed = 0;
          while (true) {
            const page = await target.limit(50).get();
            if (!page.data.length) break;
            for (const item of page.data) removed += await runTransaction(raw, async txn => {
              await auth.touch(txn, session.openid, session.event);
              const fresh = await auth.read(txn, name, item._id);
              if (fresh && fresh._openid === session.openid) { await txn.collection(name).doc(item._id).remove(); return 1; }
              return 0;
            });
          }
          return { stats: { removed } };
        }
        return runTransaction(raw, async txn => {
          await auth.touch(txn, session.openid, session.event);
          let destination = txn.collection(name);
          steps.forEach(([step, values]) => { destination = destination[step](...values); });
          return destination[method](...args);
        });
      };
      if (['doc', 'where', 'orderBy', 'limit', 'skip'].includes(method)) return (...args) => guardedQuery(name, steps.concat([[method, args]]));
      return typeof target[method] === 'function' ? target[method].bind(target) : target[method];
    } });
  }
  db = Object.create(raw);
  db.collection = name => guardedQuery(name, []);
  db.runTransaction = callback => raw.runTransaction(callback);
  const business = createBusiness(db, storage);
  const commands = createCommands(db);
  const boundaries = createBoundaries(raw, runTransaction);
  async function read(col, docId, database) {
    try { const result = await (database || db).collection(col).doc(docId).get(); return Array.isArray(result.data) ? result.data[0] || null : result.data || null; }
    catch (error) { if (error.errCode === -502005 || error.code === 'DOCUMENT_NOT_FOUND' || /document.*(?:not exist|not found)/i.test(error.message || '')) return null; throw error; }
  }
  async function transaction(callback) {
    return runTransaction(raw, async txn => {
      const session = context.getStore();
      if (session) await auth.touch(txn, session.openid, session.event);
      return callback(txn);
    });
  }
  function order(timestamp, docId) { return String(timestamp).padStart(16, '0') + ':' + docId; }
  async function page(col, openid, event, extra) {
    const limit = event.limit === undefined ? 30 : event.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail('badargs');
    const filter = Object.assign({ _openid: openid }, extra || {});
    if (event.cursor) { if (typeof event.cursor !== 'string' || !/^\d{16}:[a-f0-9]{64}$/.test(event.cursor)) fail('badargs'); filter.orderKey = db.command.lt(event.cursor); }
    const result = await db.collection(col).where(filter).orderBy('orderKey', 'desc').limit(limit + 1).get();
    const rows = (result.data || []).slice(0, limit);
    return { ok: true, items: rows.map(view), nextCursor: result.data.length > limit && rows.length ? rows[rows.length - 1].orderKey : null };
  }
  async function thread(openid, threadKey, database) { return read('advisorThreads', key(openid, threadKey), database); }
  async function secretsFor(openid) {
    const mine = await read('config', 'advisor_ai_' + openid);
    const legacy = await read('config', 'advisor_ai');
    return [mine && mine.apiKey, legacy && legacy.apiKey].filter(Boolean);
  }
  function redact(value, secrets) {
    if (typeof value === 'string') {
      let result = value;
      secrets.forEach(secret => { result = result.split(secret).join('[redacted]'); });
      return result;
    }
    if (Array.isArray(value)) return value.map(item => redact(item, secrets));
    if (value && typeof value === 'object') {
      const result = {};
      Object.keys(value).forEach(field => { result[field] = redact(value[field], secrets); });
      return result;
    }
    return value;
  }
  async function putMessages(openid, event) {
    const threadKey = id(event.threadKey, 'g');
    if (!Array.isArray(event.messages) || event.messages.length > 30) fail('badargs');
    const secrets = await secretsFor(openid);
    const messages = event.messages.map(message => messageRecord(redact(message, secrets)));
    const sessionMeta = sanitizeSessionMeta(event.sessionMeta, secrets, redact);
    const acceptedIds = [];
    for (const message of messages) {
      await transaction(async txn => {
        const summary = await thread(openid, threadKey, txn);
        if (summary && summary.deletedAt) fail('thread_deleted');
        const docId = key(openid, threadKey + '\0' + message.id);
        const previous = await read('advisorMessages', docId, txn);
        if (previous && (previous.text !== message.text || previous.role !== message.role)) fail('id_conflict');
        if (previous && message.cards && message.cards.length) {
          const enriched = Object.assign({}, previous);
          enriched.cards = message.cards;
          await txn.collection('advisorMessages').doc(docId).set({ data: writable(enriched) });
        }
        if (!previous) {
          const data = Object.assign({}, message, { _openid: openid, threadKey, orderKey: order(message.at, docId) });
          await txn.collection('advisorMessages').doc(docId).set({ data });
          const latest = !summary || message.at >= (summary.updatedAt || 0);
          const updatedAt = Math.max(message.at, (summary && summary.updatedAt) || 0);
          const intent = sessionMeta.intent || (summary && summary.intent) || '';
          const title = sessionMeta.title || (summary && summary.title) || (message.role === 'user' ? cleanSessionTitle(message.text, intent) : '');
          const badge = sessionMeta.badge || (summary && summary.badge) || '';
          const createdAt = (summary && summary.createdAt) || message.at;
          const threadDoc = { _openid: openid, threadKey, updatedAt, createdAt, preview: latest ? message.text.slice(0, 120) : summary.preview || '', count: ((summary && summary.count) || 0) + 1, orderKey: order(updatedAt, key(openid, threadKey)), version: '1' };
          if (title) threadDoc.title = title;
          if (intent) threadDoc.intent = intent;
          if (badge) threadDoc.badge = badge;
          await txn.collection('advisorThreads').doc(key(openid, threadKey)).set({ data: threadDoc });
        } else if (summary && (sessionMeta.title || sessionMeta.intent || sessionMeta.badge)) {
          const nextSummary = Object.assign({}, summary);
          if (sessionMeta.title && !nextSummary.title) nextSummary.title = sessionMeta.title;
          if (sessionMeta.intent && !nextSummary.intent) nextSummary.intent = sessionMeta.intent;
          if (sessionMeta.badge) nextSummary.badge = sessionMeta.badge;
          await txn.collection('advisorThreads').doc(key(openid, threadKey)).set({ data: writable(nextSummary) });
        }
      });
      acceptedIds.push(message.id);
    }
    return { ok: true, acceptedIds };
  }
  async function request(openid, reqId) {
    const record = await read('advisorRequests', key(openid, id(reqId)));
    if (!record) return null;
    if (record.deletedAt || (await thread(openid, record.threadKey) || {}).deletedAt) return null;
    if (record.status === 'running' && record.deadlineAt < now()) {
      record.status = 'timed_out';
      record.reason = 'deadline';
      record.elapsedMs = Math.max(0, record.deadlineAt - record.startedAt);
    }
    return view(record);
  }
  async function putEvents(openid, list) {
    if (!Array.isArray(list) || list.length > 100) fail('badargs');
    const values = list.map(eventRecord);
    const expiring = values.some(value => value.name === 'startup_perf') ? ['runtime_error', 'startup_perf'] : ['runtime_error'];
    for (const name of expiring) {
      try {
        const expired = await db.collection('userEvents').where({ _openid: openid, name, expiresAt: db.command.lte(now()) }).limit(100).get();
        for (const value of expired.data) await db.collection('userEvents').doc(value._id).remove();
      } catch (ignored) {}
    }
    const acceptedIds = [];
    for (const value of values) {
      if (value.name === 'runtime_error' && value.at < now() - DIAGNOSTIC_RETENTION_MS) { acceptedIds.push(value.id); continue; }
      if (value.name === 'startup_perf' && value.at < now() - STARTUP_RETENTION_MS) { acceptedIds.push(value.id); continue; }
      const docId = key(openid, value.id);
      await transaction(async txn => {
        const existing = await read('userEvents', docId, txn);
        const marker = await read('userEvents', key(openid, 'delete_marker'), txn);
        if (marker && value.at <= marker.cutoffAt) return;
        if (existing && EVENT_FIELDS.some(field => JSON.stringify(existing[field]) !== JSON.stringify(value[field]))) fail('id_conflict');
        if (!existing) {
          const record = Object.assign({}, value, { _openid: openid, orderKey: order(value.at, docId) });
          if (value.name === 'runtime_error') { record.receivedAt = now(); record.expiresAt = now() + DIAGNOSTIC_RETENTION_MS; }
          if (value.name === 'startup_perf') { record.receivedAt = now(); record.expiresAt = now() + STARTUP_RETENTION_MS; }
          await txn.collection('userEvents').doc(docId).set({ data: record });
        }
      });
      acceptedIds.push(value.id);
    }
    return { ok: true, acceptedIds };
  }
  async function action(openid, event, operation) {
    const actionId = id(event.actionId);
    const docId = key(openid, actionId);
    return transaction(async txn => {
      let record = await read('advisorActions', docId, txn);
      if (operation === 'getAction') return { ok: true, action: view(record) };
      if (operation === 'claimAction' || operation === 'rejectAction') {
        if (record && record.status === 'draft') {
          if ((await thread(openid, record.threadKey, txn) || {}).deletedAt) fail('thread_deleted');
          record.status = operation === 'rejectAction' ? 'rejected' : 'claimed';
          record.claimToken = event.claimToken || crypto.randomBytes(24).toString('hex');
          record.claimedAt = now();
          await txn.collection('advisorActions').doc(docId).set({ data: writable(record) });
          return { ok: true, claimed: operation === 'claimAction', claimToken: record.claimToken, action: view(record) };
        }
        if (record) return { ok: true, claimed: false, claimToken: event.claimToken && event.claimToken === record.claimToken ? record.claimToken : undefined, action: view(record) };
        const reqId = id(event.reqId, '');
        const cardId = id(event.cardId);
        let draft;
        let threadKey;
        let scopeRange;
        let scopeDigest;
        if (reqId) {
          const req = await read('advisorRequests', key(openid, reqId), txn);
          if (!req || req.deletedAt || req.status !== 'succeeded' || cardId !== actionId || !(req.result && req.result.actions || []).some(draft => draft.actionId === actionId && draft.reqId === reqId)) fail('unknown_action');
          if ((await thread(openid, req.threadKey, txn) || {}).deletedAt) fail('thread_deleted');
          draft = req.result.actions.find(value => value.actionId === actionId);
          threadKey = req.threadKey;
          scopeRange = req.scopeRange || { filter: {}, q: '', version: 1 };
          scopeDigest = req.scopeDigest || require('./business-domain').fingerprint(scopeRange);
        } else {
          if (actionId !== 'legacy:' + cardId) fail('badargs');
          threadKey = id(event.threadKey, 'g');
          if ((await thread(openid, threadKey, txn) || {}).deletedAt) fail('thread_deleted');
          let cursor = '';
          while (!draft) {
            const filter = { _openid: openid, threadKey };
            if (cursor) filter._id = db.command.gt(cursor);
            const messages = await db.collection('advisorMessages').where(filter).orderBy('_id', 'asc').limit(100).get();
            if (!messages.data.length) break;
            for (const message of messages.data) {
              draft = (message.cards || []).find(value => value.id === cardId);
              if (draft) break;
            }
            cursor = messages.data[messages.data.length - 1]._id;
          }
          if (!draft) fail('unknown_action');
          const sourceRequest = draft.reqId && await read('advisorRequests', key(openid, draft.reqId), txn);
          if (!sourceRequest || sourceRequest.deletedAt || sourceRequest.status !== 'succeeded' || !(sourceRequest.result && sourceRequest.result.actions || []).some(action => action.type === draft.type && action.actionId === draft.actionId)) fail('LEGACY_REVIEW_REQUIRED');
          draft = sourceRequest.result.actions.find(action => action.actionId === draft.actionId);
          scopeRange = sourceRequest.scopeRange || { filter: {}, q: '', version: 1 };
          scopeDigest = sourceRequest.scopeDigest || require('./business-domain').fingerprint(scopeRange);
        }
        const priorState = draft.state === 'done' ? 'completed' : draft.state === 'no' || draft.state === 'edit' ? 'rejected' : '';
        if (event.claimToken && (typeof event.claimToken !== 'string' || !/^[a-zA-Z0-9_-]{24,100}$/.test(event.claimToken))) fail('badargs');
        record = { _openid: openid, actionId, reqId, cardId, threadKey, actionType: draft.type, draft, status: priorState || (operation === 'rejectAction' ? 'rejected' : 'claimed'), claimedAt: now(), targets: [], claimToken: event.claimToken || crypto.randomBytes(24).toString('hex'), version: '1' };
        record.scopeRange = scopeRange || { filter: {}, q: '', version: 1 };
        record.scopeDigest = scopeDigest || require('./business-domain').fingerprint(record.scopeRange);
        const snapshot = (await require('./business-command').readSnapshot(txn, openid, db.command)).snapshot;
        const today = new Date(now() + 8 * 3600000).toISOString().slice(0, 10);
        record.canonicalDraft = require('./business-domain').actionCard(draft, snapshot, today);
        record.expectedTargets = expectedTargets(record.canonicalDraft.canonicalCommand ? record.canonicalDraft : draft, actionId, snapshot, today);
        record.draftVersion = 1;
        if (!['plot.locate', 'plot.remove'].includes(record.actionType)) record.draftHash = require('./business-domain').actionBinding(require('./business-domain').actionOperations(record.canonicalDraft, snapshot, today));
        if (!['plot.locate', 'plot.remove'].includes(record.actionType)) record.draftMetadata = require('./business-domain').draftMetadata(record.canonicalDraft, snapshot, today);
        await txn.collection('advisorActions').doc(docId).set({ data: writable(record) });
        return { ok: true, claimed: operation === 'claimAction' && !priorState, claimToken: operation === 'claimAction' && !priorState ? record.claimToken : undefined, action: view(record) };
      }
      if (!record) fail('unknown_action');
      if (record.confirmedCommand && ['cloudClaimed', 'localSaving', 'localSavedAwaitingSync', 'cloudApplied', 'cancelled'].includes(record.status)) {
        if (operation === 'reconcileAction') return { ok: true, action: view(record), needsReconciliation: record.status !== 'cloudApplied' };
        fail('action_used');
      }
      if (operation === 'reconcileAction') {
        if (record.status === 'completed' || record.status === 'rejected') return { ok: true, action: view(record) };
        const targets = record.targets || [];
        if (!targets.length) return { ok: true, action: view(record), needsReconciliation: true };
        const verified = [];
        for (const target of targets) {
          const collections = { plot: 'plots', season: 'seasons', cost: 'costs', log: 'logs', task: 'tasks', memory: 'memory' };
          const collection = collections[target.entityType];
          if (target.entityType === 'tags' || target.entityType === 'recurring') {
            const tags = await db.collection('tags').where({ _openid: openid }).limit(1).get();
            const root = tags.data[0] || {};
            const item = target.entityType === 'tags' ? root : (root.recurring || []).find(value => value.id === target.entityId);
            if (!item || !(item.aiActions && item.aiActions[actionId] || item.aiActionId === actionId)) return { ok: true, action: view(record), needsReconciliation: true };
            verified.push(target);
            continue;
          }
          if (record.actionType && ['plot.remove', 'season.remove', 'memory.remove'].includes(record.actionType) && target.entityType !== 'tags') continue;
          if (!collection) return { ok: true, action: view(record), needsReconciliation: true };
          const result = await db.collection(collection).where({ _openid: openid, id: target.entityId }).limit(1).get();
          if (!result.data.some(item => item.aiActionId === actionId || item.aiActions && item.aiActions[actionId])) return { ok: true, action: view(record), needsReconciliation: true };
          verified.push(target);
        }
        record.status = 'completed';
        record.finishedAt = now();
        await txn.collection('advisorActions').doc(docId).set({ data: writable(record) });
        return { ok: true, action: view(record), verifiedTargets: verified, needsReconciliation: false };
      }
      if (event.claimToken !== record.claimToken) fail('claim_mismatch');
      if (operation === 'prepareAction') {
        if (record.status !== 'claimed' && record.status !== 'prepared') fail('action_used');
        if (!Array.isArray(event.targets) || event.targets.length > 100 || !event.targets.length) fail('badargs');
        const targets = event.targets.map(target => {
          if (!TYPES.includes(target.entityType) || !target.entityType) fail('badargs');
          return { entityType: target.entityType, entityId: id(target.entityId) };
        });
        if (record.actionType === 'log.create') {
          if (targets.some((target, index) => target.entityType !== 'log' || target.entityId !== 'ai_' + actionId + ':' + index)) fail('target_mismatch');
        } else if (JSON.stringify(targets) !== JSON.stringify(record.expectedTargets)) fail('target_mismatch');
        if (record.status === 'prepared' && JSON.stringify(record.targets) !== JSON.stringify(targets)) fail('target_mismatch');
        record.targets = targets;
        record.status = 'prepared';
        await txn.collection('advisorActions').doc(docId).set({ data: writable(record) });
        return { ok: true, action: view(record) };
      }
      if (operation === 'resumeAction') {
        if (!event.verifiedUnchanged || !['claimed', 'prepared', 'not_executed'].includes(record.status)) fail('reconciliation_required');
        if (record.status === 'not_executed') record.status = 'prepared';
        await txn.collection('advisorActions').doc(docId).set({ data: writable(record) });
        return { ok: true, claimed: true, claimToken: record.claimToken, action: view(record) };
      }
      if (!['completed', 'uncertain', 'not_executed'].includes(event.status)) fail('badargs');
      if (record.status === 'completed' || record.status === 'rejected') return { ok: true, action: view(record) };
      const targets = event.targets || [];
      if (!Array.isArray(targets) || targets.length > 100) fail('badargs');
      const sanitized = targets.map(target => { if (!TYPES.includes(target.entityType) || !target.entityType) fail('badargs'); return { entityType: target.entityType, entityId: id(target.entityId) }; });
      if (JSON.stringify(sanitized) !== JSON.stringify(record.targets)) fail('target_mismatch');
      record.status = event.status;
      record.finishedAt = now();
      await txn.collection('advisorActions').doc(docId).set({ data: writable(record) });
      if (event.status === 'completed' && record.threadKey) {
        const summary = await thread(openid, record.threadKey, txn);
        if (summary && !summary.deletedAt) {
          const nextSummary = Object.assign({}, summary, { badge: badgeForAction(record.actionType) });
          await txn.collection('advisorThreads').doc(key(openid, record.threadKey)).set({ data: writable(nextSummary) });
        }
      }
      return { ok: true, action: view(record) };
    });
  }
  async function deleteThread(openid, event) {
    const threadKey = id(event.threadKey, 'g');
    const trimAction = receipt => transaction(async txn => {
      const fresh = await read('advisorActions', receipt._id, txn);
      if (!fresh || fresh._openid !== openid) return;
      const data = fresh.confirmedCommand && ['cloudClaimed', 'localSaving', 'localSavedAwaitingSync'].includes(fresh.status)
        ? Object.assign({}, fresh, { deletedAt: now(), draft: null, canonicalDraft: null })
        : { _openid: openid, actionId: fresh.actionId, reqId: fresh.reqId, cardId: fresh.cardId, threadKey, actionType: fresh.actionType, status: fresh.status, targets: fresh.targets || [], expectedTargets: fresh.expectedTargets || [], claimToken: fresh.claimToken, executionGeneration: fresh.executionGeneration, businessReceipt: fresh.businessReceipt, deletedAt: now(), version: '1' };
      await txn.collection('advisorActions').doc(receipt._id).set({ data: writable(data) });
    });
    await transaction(async txn => {
      const summary = await thread(openid, threadKey, txn);
      await txn.collection('advisorThreads').doc(key(openid, threadKey)).set({ data: { _openid: openid, threadKey, deletedAt: (summary && summary.deletedAt) || now(), updatedAt: now(), orderKey: order(now(), key(openid, threadKey)), version: '1' } });
    });
    await db.collection('advisorMessages').where({ _openid: openid, threadKey }).remove();
    let cursor = '';
    while (true) {
      const filter = { _openid: openid, threadKey };
      if (cursor) filter._id = db.command.gt(cursor);
      const requests = await db.collection('advisorRequests').where(filter).orderBy('_id', 'asc').limit(100).get();
      if (!requests.data.length) break;
      for (const record of requests.data) {
        await db.collection('advisorRequests').doc(record._id).set({ data: { _openid: openid, reqId: record.reqId, threadKey, deletedAt: now(), inputHash: record.inputHash, status: 'deleted', version: '1' } });
        const receipts = await db.collection('advisorActions').where({ _openid: openid, reqId: record.reqId }).limit(100).get();
        for (const receipt of receipts.data) {
          await trimAction(receipt);
        }
      }
      cursor = requests.data[requests.data.length - 1]._id;
    }
    let actionCursor = '';
    while (true) {
      const filter = { _openid: openid, threadKey };
      if (actionCursor) filter._id = db.command.gt(actionCursor);
      const receipts = await db.collection('advisorActions').where(filter).orderBy('_id', 'asc').limit(100).get();
      if (!receipts.data.length) break;
      for (const receipt of receipts.data) {
        await trimAction(receipt);
      }
      actionCursor = receipts.data[receipts.data.length - 1]._id;
    }
    return { ok: true, deleted: true, retention: 'user_controlled_no_automatic_deletion', backupDeletion: 'on_backup_expiry' };
  }
  async function dispatch(openid, event) {
    if (event.expectedOpenid && event.expectedOpenid !== openid) return { ok: false, reason: 'account_changed' };
    switch (event.action) {
      case 'putEvents': return putEvents(openid, event.events || event.list);
      case 'getEvents':
      case 'listEvents': {
        const result = await page('userEvents', openid, event);
        result.items = result.items.filter(value => EVENT_NAMES.includes(value.name) && (value.name !== 'runtime_error' || value.expiresAt > now()));
        return result;
      }
      case 'deleteUserEvents': {
        const cutoffAt = now();
        await db.collection('userEvents').doc(key(openid, 'delete_marker')).set({ data: { _openid: openid, cutoffAt, orderKey: order(cutoffAt, key(openid, 'delete_marker')), version: '1' } });
        await db.collection('userEvents').where({ _openid: openid, at: db.command.lte(cutoffAt) }).remove();
        return { ok: true, deleted: true };
      }
      case 'putMessages': return putMessages(openid, event);
      case 'getMessages': {
        const threadKey = id(event.threadKey, 'g');
        if ((await thread(openid, threadKey) || {}).deletedAt) return { ok: true, items: [], nextCursor: null, deleted: true };
        return page('advisorMessages', openid, event, { threadKey });
      }
      case 'getThreads': {
        const result = await page('advisorThreads', openid, event);
        result.items = result.items.filter(item => !item.deletedAt);
        return result;
      }
      case 'deleteThread': return deleteThread(openid, event);
      case 'getRequest': return { ok: true, request: await request(openid, event.reqId) };
      case 'getRequests': {
        const threadKey = id(event.threadKey, 'g');
        if ((await thread(openid, threadKey) || {}).deletedAt) return { ok: true, items: [], nextCursor: null, deleted: true };
        const result = await page('advisorRequests', openid, event, { threadKey });
        result.items = await Promise.all(result.items.map(item => request(openid, item.reqId)));
        result.items = result.items.filter(Boolean);
        return result;
      }
      case 'getAction':
      case 'claimAction':
      case 'prepareAction':
      case 'resumeAction':
      case 'finishAction':
      case 'rejectAction':
      case 'reconcileAction': return action(openid, event, event.action);
      default: fail('bad_action');
    }
  }
  async function authenticatedDispatch(openid, event) {
    await auth.verify(db, openid, event);
    if (['getPlotBoundary', 'savePlotBoundary', 'removePlotBoundary'].includes(event.action)) return boundaries(openid, event);
    if (['applyBusinessCommand', 'getBusinessCommand', 'getBusinessReview', 'prepareBusinessAction', 'reviseBusinessDraft', 'beginBusinessAction', 'markBusinessLocalSaved', 'cancelBusinessAction'].includes(event.action)) return commands.dispatch(openid, event);
    if (['readBusiness', 'writeBusiness', 'listBusiness', 'registerSubscriptions', 'prepareFile', 'commitFile', 'getFileURLs'].includes(event.action)) return business.dispatch(openid, event);
    return context.run({ openid, event }, async () => {
      const result = await dispatch(openid, event);
      await auth.verify(db, openid, event);
      return result;
    });
  }
  return { dispatch: authenticatedDispatch, request, putMessages, read };
}

module.exports = { createService, EVENT_NAMES, eventRecord, messageRecord, key };

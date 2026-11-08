// 农事参谋 · 多智能体运行时（生产环境）
// Agent loop：模型提议 → schema 校验 → 执行 → 观察 → 继续，按路由限制轮次。
// 写操作只有"起草"：draft_* 工具产出动作草稿，农户在 App 里点确认才落库，模型永远没有直接写权限。
// 设计见 docs/advisor-agents.md。Key 读 config 集合：先查 per-user 文档 advisor_ai_<openid>，
// 没有再兜底历史全局 advisor_ai（控制台手工维护）；Key 不下发客户端。按用户限流。
const cloud = require('wx-server-sdk');
const https = require('https');
const { DOCS, PESTICIDES, BLOCKED, STAGES } = require('./kb');
const { createRecords } = require('./records');
const errorInfo = require('./error-info');
const auth = require('./auth');
const scope = require('./scope');
const domain = require('./business-domain');
const prompts = require('./prompts');
const taskFlow = require('./task-flow');
const { AsyncLocalStorage } = require('async_hooks');
const sessionContext = new AsyncLocalStorage();
const loggedErrors = new Map();

function logError(stage, error, reqId) {
  const diagnostic = errorInfo.build(error, stage);
  const key = JSON.stringify([reqId || '', stage, diagnostic.code, diagnostic.httpStatus || '']);
  if (!loggedErrors.has(key) || Date.now() - loggedErrors.get(key) > 60000) {
    loggedErrors.set(key, Date.now());
    if (loggedErrors.size > 100) loggedErrors.delete(loggedErrors.keys().next().value);
    console.error(JSON.stringify(Object.assign({ event: 'agriculture.error', reqId: /^[a-zA-Z0-9_-]{1,80}$/.test(reqId || '') ? reqId : '' }, diagnostic)));
  }
  return diagnostic;
}

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;
const records = createRecords(db, undefined, txn => {
  const session = sessionContext.getStore();
  return auth.touch(txn, session.openid, session.event);
});

const COST_CATS = ['agri', 'mach', 'trans', 'labor', 'asset'];
const MATERIAL_TYPES = ['种子', '农药', '化肥', '其他'];
const COST_CAT_NAMES = { agri: '农资投入', mach: '机械作业', trans: '运输成本', labor: '雇工成本', asset: '固定资产' };
const INCOME_CATS = { grain: '卖粮', subsidy: '补贴', rent: '土地租金', service: '农机服务', insure: '保险赔付', inother: '其他' };
const REC_FREQS = ['week', 'month', 'quarter', 'year'];

// 用户的 tags 单文档（库存/周期账/账户/模板/收入类型都挂这里）
async function tagsDoc(openid) {
  const r = await db.collection('tags').where({ _openid: openid }).limit(1).get().catch(() => ({ data: [] }));
  return (r.data && r.data[0]) || {};
}
const dirOf = c => (c && c.dir === 'in' ? 'in' : 'out');
const catName = c => (dirOf(c) === 'in' ? (INCOME_CATS[c.cat] || c.cat || '其他') : (COST_CAT_NAMES[c.cat] || c.cat || '其他'));

function cfgDoc(openid) {
  return db.collection('config').doc('advisor_ai_' + openid).get()
    .then(r => (r.data && r.data.apiKey) ? r.data : db.collection('config').doc('advisor_ai').get().then(x => x.data))
    .catch(() => db.collection('config').doc('advisor_ai').get().then(x => x.data).catch(() => null));
}

const RL_CAP = 30; // 每用户每天 agent 调用上限（每次最多 20 次模型调用，费用大头）
async function rateLimit(openid, action, cap) {
  const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const id = 'rl_' + action + '_' + openid + '_' + day;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.runTransaction(async txn => {
        await auth.touch(txn, openid, sessionContext.getStore().event);
        const previous = await auth.read(txn, 'config', id);
        const n = previous && previous.n || 0;
        if (n >= cap) return false;
        await txn.collection('config').doc(id).set({ data: { _openid: openid, n: n + 1, updatedAt: Date.now() } });
        return true;
      });
    } catch (error) {
      const conflict = [error.code, error.errCode, error.message, error.errMsg].some(value => /DATABASE_TRANSACTION_CONFLICT|TransactionConflict|-501001/i.test(String(value || '')));
      if (!conflict || attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 60 * (attempt + 1)));
    }
  }
  return false;
}

function postJSON(url, headers, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    let timer;
    const done = (error, value) => { clearTimeout(timer); if (error) reject(error); else resolve(value); };
    const req = https.request(url, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers) }, res => {
      const chunks = []; // 不能 buf += c：中文跨 TCP 包被切开时会解码成永久的 �
      res.on('error', done);
      res.on('aborted', () => done(new Error('upstream response aborted')));
      res.on('data', c => chunks.push(c));
      res.on('end', () => done(null, { status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    timer = setTimeout(() => req.destroy(new Error('timeout')), timeoutMs || 60000);
    req.on('error', done);
    req.write(body);
    req.end();
  });
}
function getJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
const okDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
const normAlloc = c => (Array.isArray(c.allocations) && c.allocations.length)
  ? c.allocations.filter(a => a && a.seasonId && (+a.amount || 0) > 0)
  : (c.seasonId && (+c.amount || 0) > 0 ? [{ seasonId: c.seasonId, amount: +c.amount }] : []);

// ---------- 工具实现（全部按 _openid 隔离） ----------
async function implRaw(openid, name, args, drafts) {
  const a = args || {};
  const context = sessionContext.getStore().event.context || {};
  const activeRange = sessionContext.getStore().frozenRange || (sessionContext.getStore().frozenRange = await scope.freeze(db, openid, context));
  const scoped = !!(activeRange.filter.seasonId || activeRange.filter.plotId || Array.isArray(activeRange.filter.seasonIds));
  if (scoped && (a.seasonId || Array.isArray(a.seasonIds) || a.plotId || a.costId || a.logId || a.taskId)) {
    const ownedSeasons = await scope.readAll(db, 'seasons', openid);
    const allowed = ownedSeasons.filter(season => !season.deletedAt && (!activeRange.filter.seasonId || (season.id || season._id) === activeRange.filter.seasonId) && (!activeRange.filter.plotId || season.plotId === activeRange.filter.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(season.id || season._id)));
    const ids = allowed.map(season => season.id || season._id);
    const plotIds = new Set(allowed.map(season => season.plotId));
    if (activeRange.filter.plotId) plotIds.add(activeRange.filter.plotId);
    if (a.seasonId && !ids.includes(a.seasonId) || Array.isArray(a.seasonIds) && a.seasonIds.some(id => !ids.includes(id)) || a.plotId && !plotIds.has(a.plotId)) return { error: 'scope_mismatch', scope: activeRange };
    for (const [field, collection] of [['costId', 'costs'], ['logId', 'logs'], ['taskId', 'tasks']]) {
      if (!a[field]) continue;
      const record = await db.collection(collection).doc(a[field]).get().then(result => result.data).catch(() => null);
      if (!record || record._openid !== openid || record.deletedAt || (collection === 'costs' ? !scope.allocations(record).some(allocation => ids.includes(allocation.seasonId)) : !ids.includes(record.seasonId))) return { error: 'scope_mismatch', scope: activeRange };
    }
  }
  if (a.seasonId && activeRange.filter.seasonId && a.seasonId !== activeRange.filter.seasonId) return { error: 'scope_mismatch', scope: activeRange };
  if (a.seasonId && Array.isArray(activeRange.filter.seasonIds) && !activeRange.filter.seasonIds.includes(a.seasonId)) return { error: 'scope_mismatch', scope: activeRange };
  const canonicalCommand = name.startsWith('draft_') && name.slice(6).replace(/_/g, '.');
  if (canonicalCommand && require('./business-domain').AI_COMMAND_SCHEMAS[canonicalCommand]) {
    if (!require('./business-domain').schemaMatches(a, { type: 'object', properties: require('./business-domain').AI_COMMAND_SCHEMAS[canonicalCommand], required: require('./business-domain').AI_COMMAND_REQUIRED[canonicalCommand], additionalProperties: false })) return { error: 'tool_schema_mismatch' };
    drafts.push({ type: canonicalCommand, payload: a });
    return { drafted: true, requiresConfirmation: true };
  }
  if (['query_costs', 'query_summary', 'query_debts'].includes(name)) {
    const snapshot = context.rangeSnapshot;
    if (snapshot && (!Array.isArray(snapshot.records) || snapshot.records.length > 5000 || snapshot.owner !== openid)) return { error: 'snapshot_invalid', message: '本机范围快照不可用，未扩大到云端全部历史' };
    let rows, seasons, plots, source;
    if (snapshot && snapshot.version === 1 && snapshot.owner === openid && Array.isArray(snapshot.records) && snapshot.records.length <= 5000) {
      rows = snapshot.records;
      seasons = (snapshot.seasons || context.seasons || []).map(season => Object.assign({ id: season.seasonId || season.id }, season));
      plots = (snapshot.plots || context.plots || []).map(plot => Object.assign({ id: plot.plotId || plot.id }, plot));
      source = snapshot.pending ? 'local_pending_upload' : 'local_snapshot';
    } else {
      [rows, seasons, plots] = await Promise.all(['costs', 'seasons', 'plots'].map(collection => scope.readAll(db, collection, openid)));
      source = 'cloud';
    }
    const queryRange = { filter: Object.assign({}, activeRange.filter), q: activeRange.q, version: 1 };
    if (a.seasonId) queryRange.filter.seasonId = a.seasonId;
    if (a.dir && queryRange.filter.dir && queryRange.filter.dir !== 'all' && queryRange.filter.dir !== a.dir) return { error: 'scope_mismatch', scope: activeRange };
    if (a.dir) queryRange.filter.dir = a.dir;
    rows = rows.map(cost => Object.assign({ catName: catName(cost) }, cost)).filter(cost => scope.matches(cost, queryRange, seasons, plots));
    const session = sessionContext.getStore();
    session.lastSummary = Object.assign(scope.summary(rows, queryRange, seasons, catName), { scope: snapshot && snapshot.title || queryRange, source, capturedAt: snapshot && snapshot.capturedAt || Date.now(), complete: true });
    if (!session.references) session.references = new Map();
    rows.forEach(cost => session.references.set(cost.id || cost._id, { id: cost.id || cost._id, kind: 'cost', updatedAt: cost.updatedAt || 0, source }));
    const refs = rows.slice(0, 15).map(cost => ({ id: cost.id || cost._id, updatedAt: cost.updatedAt || 0 }));
    if (name === 'query_summary') {
      const result = Object.assign(scope.summary(rows, queryRange, seasons, catName), { scope: snapshot && snapshot.title || queryRange, source, capturedAt: snapshot && snapshot.capturedAt || Date.now(), references: refs, referencesTruncated: rows.length > refs.length, complete: true });
      session.lastSummary = result;
      return result;
    }
    const selected = name === 'query_debts' ? rows.filter(cost => cost.debt && !cost.debt.settled) : rows;
    return { scope: queryRange, source, totalCount: selected.length, shownCount: Math.min(selected.length, 8), truncated: selected.length > 8, summary: scope.summary(selected, queryRange, seasons, catName), records: selected.slice(0, 8).map(cost => {
      const total = scope.allocations(cost).reduce((sum, item) => sum + Math.round(+item.amount * 100), 0) / 100;
      const amount = scope.amount(cost, queryRange, seasons);
      return { id: cost.id || cost._id, dir: dirOf(cost), catName: catName(cost), sub: cost.sub || '', date: cost.date, total: scope.totalCents(cost) / 100, amount, allocations: scope.allocations(cost), note: cost.note || '', account: cost.account || '', debt: cost.debt || null, settlement: cost.settlement || null, remain: cost.settlement && cost.settlement.state === 'unknown' ? null : scope.scopedRemaining(cost, queryRange, seasons) / 100, source };
    }) };
  }
  if (name === 'query_plots') {
    const [plots, seasons] = await Promise.all([
      scope.readAll(db, 'plots', openid).then(data => ({ data })),
      scope.readAll(db, 'seasons', openid).then(data => ({ data: data.filter(season => !season.deletedAt && season.status === 'growing') }))
    ]);
    const growing = {};
    seasons.data.forEach(s => { growing[s.plotId] = s._id; });
    const allowedPlots = new Set((await scope.readAll(db, 'seasons', openid)).filter(season => scope.seasonMatches(season, activeRange)).map(season => season.plotId));
    return plots.data.filter(plot => !plot.deletedAt && (!scoped || allowedPlots.has(plot.id || plot._id) || activeRange.filter.plotId === (plot.id || plot._id))).map(p => ({
      plotId: p._id, name: p.name, area: p.area, address: p.address || '',
      located: p.lat !== undefined && p.lat !== '' && p.lat !== null,
      growingSeasonId: growing[p._id] || ''
    }));
  }
  if (name === 'query_seasons') {
    const [seasons, plots] = await Promise.all([
      scope.readAll(db, 'seasons', openid).then(data => ({ data })),
      scope.readAll(db, 'plots', openid).then(data => ({ data }))
    ]);
    const pmap = {};
    plots.data.forEach(p => { pmap[p._id] = p; });
    return seasons.data.filter(season => !season.deletedAt && (!activeRange.filter.seasonId || (season.id || season._id) === activeRange.filter.seasonId) && (!activeRange.filter.plotId || season.plotId === activeRange.filter.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(season.id || season._id))).map(s => ({
      seasonId: s._id, plot: (pmap[s.plotId] || {}).name || '未知地块', area: (pmap[s.plotId] || {}).area,
      crop: s.crop, variety: s.variety || '', sowDate: s.sowDate, status: s.status,
      harvestDate: s.harvestDate || '', yieldJin: s.yieldJin || ''
    }));
  }
  if (name === 'query_logs') {
    const seasons = await scope.readAll(db, 'seasons', openid);
    const allowed = seasons.filter(season => !season.deletedAt && (!activeRange.filter.seasonId || (season.id || season._id) === activeRange.filter.seasonId) && (!activeRange.filter.plotId || season.plotId === activeRange.filter.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(season.id || season._id))).map(season => season.id || season._id);
    const all = (await scope.readAll(db, 'logs', openid)).filter(log => !log.deletedAt && allowed.includes(log.seasonId) && (!a.seasonId || log.seasonId === a.seasonId));
    return { totalCount: all.length, truncated: all.length > 30, records: all.slice(0, 30).map(log => ({ id: log.id || log._id, seasonId: log.seasonId, date: log.date, ops: log.ops || [], text: log.text || '', materials: log.materials || [], source: 'cloud' })) };
  }
  if (name === 'legacy_query_logs') {
    const where = { _openid: openid };
    if (a.seasonId) where.seasonId = a.seasonId;
    const r = await db.collection('logs').where(where).orderBy('date', 'desc').limit(20).get();
    return r.data.map(l => ({ id: l.id || l._id, seasonId: l.seasonId, date: l.date, ops: l.ops || [], text: l.text || '', growth: l.growth || '', pest: l.pest || '', machine: l.machine || '', areaMu: l.areaMu || '', materials: l.materials || [], moisture: l.moisture || '' }));
  }
  if (name === 'query_costs') {
    const r = await db.collection('costs').where({ _openid: openid }).orderBy('date', 'desc').limit(100).get();
    let rows = r.data.filter(c => !c.deletedAt);
    // dir 过滤：in 只查收入 / out 只查支出（收支双态后不分会算错账）
    if (a.dir === 'in' || a.dir === 'out') rows = rows.filter(c => dirOf(c) === a.dir);
    return rows.map(c => ({
      id: c.id || c._id, dir: dirOf(c), catName: catName(c), sub: c.sub || '',
      seasonAllocations: normAlloc(c), date: c.date,
      total: normAlloc(c).reduce((s, x) => s + x.amount, 0),
      account: c.account || '', note: c.note || '',
      debt: c.debt ? { party: c.debt.party || '', dueDate: c.debt.dueDate || '', paidAmount: +c.debt.paidAmount || 0, settled: !!c.debt.settled } : null
    }));
  }
  if (name === 'query_tasks') {
    const r = { data: (await scope.readAll(db, 'tasks', openid)).filter(task => !a.status || task.status === a.status).sort((left, right) => (left.dueStart || '').localeCompare(right.dueStart || '')) };
    return r.data.filter(task => !task.deletedAt && (!activeRange.filter.seasonId || task.seasonId === activeRange.filter.seasonId) && (!activeRange.filter.plotId || task.plotId === activeRange.filter.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(task.seasonId))).map(t => ({ taskId: t._id, seasonId: t.seasonId, title: t.title, dueStart: t.dueStart, dueEnd: t.dueEnd, status: t.status, why: t.why || [] }));
  }
  // 收支总览：净收益 + 支出/收入结构 + 应收应付。问"赚了/花了多少、谁欠钱"先调这个，别自己拿流水加
  if (name === 'query_summary') {
    const [costsR, seasonsR] = await Promise.all([
      db.collection('costs').where({ _openid: openid }).limit(1000).get(),
      db.collection('seasons').where({ _openid: openid }).limit(50).get()
    ]);
    const sid = a.seasonId || '';
    let income = 0, expense = 0, recv = 0, pay = 0;
    const outByCat = {}, inByCat = {};
    costsR.data.filter(c => !c.deletedAt).forEach(c => {
      const all = normAlloc(c).filter(x => !sid || x.seasonId === sid);
      const amt = all.reduce((s, x) => s + x.amount, 0);
      if (!amt) return;
      const d = dirOf(c), cn = catName(c);
      if (d === 'in') { income += amt; inByCat[cn] = (inByCat[cn] || 0) + amt; } else { expense += amt; outByCat[cn] = (outByCat[cn] || 0) + amt; }
      if (c.debt && !c.debt.settled) {
        const remain = amt - (+c.debt.paidAmount || 0);
        if (remain > 0) { if (d === 'in') recv += remain; else pay += remain; }
      }
    });
    const r2 = n => Math.round(n * 100) / 100;
    const season = sid ? seasonsR.data.find(s => s._id === sid) : null;
    return {
      scope: season ? (season.crop + '季') : '全部', income: r2(income), expense: r2(expense), net: r2(income - expense),
      expenseByCat: Object.keys(outByCat).map(k => ({ cat: k, total: r2(outByCat[k]) })).sort((x, y) => y.total - x.total),
      incomeByCat: Object.keys(inByCat).map(k => ({ cat: k, total: r2(inByCat[k]) })).sort((x, y) => y.total - x.total),
      receivable: r2(recv), payable: r2(pay)
    };
  }
  // 资金账户：余额 = 期初 + 实收 − 实付（挂赊的只算已销账部分）
  if (name === 'query_accounts') {
    const [tags, costsR] = await Promise.all([
      tagsDoc(openid),
      scope.readAll(db, 'costs', openid).then(data => ({ data }))
    ]);
    return domain.accountSummary({ tags: domain.normalizeTags(tags), costs: costsR.data }, context.today || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10));
  }
  // 欠款台账：应收（别人欠我，dir=in）/ 应付（我欠别人，dir=out），只看没结清的
  if (name === 'query_debts') {
    const r = await db.collection('costs').where({ _openid: openid }).orderBy('date', 'desc').limit(200).get();
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    return r.data.filter(c => !c.deletedAt && c.debt && !c.debt.settled && (!a.dir || dirOf(c) === a.dir)).map(c => {
      const total = normAlloc(c).reduce((s, x) => s + x.amount, 0);
      const remain = Math.round((total - (+c.debt.paidAmount || 0)) * 100) / 100;
      return {
        id: c.id || c._id, dir: dirOf(c), catName: catName(c), sub: c.sub || '', party: c.debt.party || '未填对方',
        total, remain, dueDate: c.debt.dueDate || '', overdue: !!(c.debt.dueDate && c.debt.dueDate < today), date: c.date
      };
    }).filter(x => x.remain > 0);
  }
  if (name === 'query_recurring') {
    const tags = await tagsDoc(openid);
    return (Array.isArray(tags.recurring) ? tags.recurring : []).map(r => ({
      id: r.id, name: r.name, dir: r.dir === 'in' ? 'in' : 'out', catName: r.dir === 'in' ? (INCOME_CATS[r.cat] || r.cat) : (COST_CAT_NAMES[r.cat] || r.cat),
      sub: r.sub || '', amount: +r.amount || 0, freq: r.freq, day: r.day, month: r.month || '',
      startAt: r.startAt || '', endAt: r.endAt || '', enabled: r.enabled !== false
    }));
  }
  if (name === 'query_templates') {
    const tags = await tagsDoc(openid);
    return (Array.isArray(tags.templates) ? tags.templates : []).map(t => ({
      id: t.id, name: t.name, dir: t.dir === 'in' ? 'in' : 'out', catName: t.dir === 'in' ? (INCOME_CATS[t.cat] || t.cat) : (COST_CAT_NAMES[t.cat] || t.cat),
      sub: t.sub || '', amount: +t.amount || 0, unitPrice: +t.unitPrice || 0, mode: t.mode || 'fixed', note: t.note || ''
    }));
  }
  if (name === 'query_stock') {
    const tags = await tagsDoc(openid);
    const r2 = n => Math.round(n * 100) / 100;
    return (Array.isArray(tags.stock) ? tags.stock : []).map(x => ({
      itemId: x.id || domain.fingerprint({ name: x.name, unit: x.unit }), name: x.name, unit: x.unit || '件', onHand: +x.onHand || 0,
      warnAt: +x.warnAt || 0, low: (+x.warnAt || 0) > 0 && (+x.onHand || 0) < +x.warnAt,
      lastPrice: x.lastPrice === undefined ? null : +x.lastPrice, value: x.costCents === null ? null : x.costCents !== undefined ? x.costCents / 100 : x.lastPrice === undefined ? null : r2((+x.onHand || 0) * (+x.lastPrice || 0)), valuationQuality: x.valuationQuality || 'legacy_partial'
    }));
  }
  // 预算进度：在种季的预算 vs 已花（预算挂 season 记录上：total 总预算 / perMu 每亩目标）
  if (name === 'query_budget') {
    const [seasonsR, plotsR, costsR] = await Promise.all([
      scope.readAll(db, 'seasons', openid).then(data => ({ data: data.filter(season => scoped || season.status === 'growing') })),
      scope.readAll(db, 'plots', openid).then(data => ({ data })),
      scope.readAll(db, 'costs', openid).then(data => ({ data }))
    ]);
    const pmap = {}; plotsR.data.forEach(p => { pmap[p._id] = p; });
    const r2 = n => Math.round(n * 100) / 100;
    return seasonsR.data.filter(season => !season.deletedAt && (!activeRange.filter.seasonId || (season.id || season._id) === activeRange.filter.seasonId) && (!activeRange.filter.plotId || season.plotId === activeRange.filter.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(season.id || season._id))).map(s => {
      const spent = costsR.data.filter(c => !c.deletedAt && dirOf(c) === 'out')
        .reduce((sum, c) => sum + scope.allocations(c).filter(x => x.seasonId === (s.id || s._id)).reduce((total, allocation) => total + Math.round(allocation.amount * 100), 0), 0) / 100;
      const b = s.budget || {};
      const area = +((pmap[s.plotId] || {}).area) || 0;
      const eff = +b.total > 0 ? +b.total : (+b.perMu > 0 && area > 0 ? b.perMu * area : 0);
      return {
        seasonId: s._id, crop: s.crop, plot: (pmap[s.plotId] || {}).name || '',
        budget: eff > 0 ? r2(eff) : null, spent: r2(spent), pct: eff > 0 ? Math.round(spent / eff * 100) : null, hasBudget: eff > 0
      };
    });
  }
  if (name === 'query_weather') {
    if (!a.plotId && activeRange.filter.plotId) a.plotId = activeRange.filter.plotId;
    if (activeRange.filter.seasonId) {
      const season = await db.collection('seasons').doc(activeRange.filter.seasonId).get().then(result => result.data);
      if (season._openid !== openid) return { error: 'scope_mismatch' };
      a.plotId = season.plotId;
      a.start = !a.start || a.start < season.sowDate ? season.sowDate : a.start;
      if (season.harvestDate && (!a.end || a.end > season.harvestDate)) a.end = season.harvestDate;
    }
    const where = { _openid: openid, plotId: a.plotId };
    if (a.start) where.date = _.gte(a.start);
    if (a.end) where.date = a.start ? _.and(_.gte(a.start), _.lte(a.end)) : _.lte(a.end);
    const rows = [];
    let cursor = '';
    for (;;) {
      const pageWhere = Object.assign({}, where, cursor ? { _id: _.gt(cursor) } : {});
      const result = await db.collection('weather').where(pageWhere).orderBy('_id', 'asc').limit(100).get();
      rows.push(...result.data);
      if (result.data.length < 100) break;
      const next = result.data[result.data.length - 1]._id;
      if (!next || next === cursor) throw new Error('pagination_stalled');
      cursor = next;
    }
    return rows.sort((first, second) => second.date.localeCompare(first.date)).map(w => ({ date: w.date, t: w.t === undefined ? null : w.t, p: w.p === undefined ? null : w.p, wind: w.wind === undefined ? null : w.wind, source: w.src || 'unknown', observedAt: w.updatedAt || null }));
  }
  if (name === 'weather_forecast') {
    const plot = await db.collection('plots').where({ _openid: openid, _id: a.plotId }).limit(1).get().then(r => r.data[0]).catch(() => null);
    if (!plot || plot.lat === undefined || plot.lat === '') return { error: '地块没有定位，查不了预报' };
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + plot.lat + '&longitude=' + plot.lng +
      '&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max&timezone=Asia%2FShanghai&wind_speed_unit=ms&forecast_days=10';
    const j = await getJSON(url);
    const d = j.daily || {};
    return (d.time || []).map((t, i) => ({ date: t, tMin: d.temperature_2m_min[i], tMax: d.temperature_2m_max[i], rain: d.precipitation_sum[i], wind: d.wind_speed_10m_max[i] }));
  }
  if (name === 'kb_search') {
    const q = String(a.query || '');
    const words = q.split(/[^\u4e00-\u9fa5a-zA-Z0-9]+/).filter(w => w.length >= 2);
    const scored = Object.keys(DOCS).map(k => {
      const d = DOCS[k];
      let s = 0;
      const hay = d.title + d.excerpt + (d.tags || []).join('');
      words.forEach(w => { if (hay.indexOf(w) >= 0) s += 2; });
      if (a.crop && (d.crops || []).indexOf(a.crop) >= 0) s += 1;
      return { k, s, d };
    }).filter(x => x.s > 0).sort((x, y) => y.s - x.s).slice(0, 3);
    const prods = PESTICIDES.filter(p => q.indexOf(p.name) >= 0 || q.indexOf(p.target) >= 0).slice(0, 5);
    const blocked = BLOCKED.filter(b => q.indexOf(b.name.replace(/\s/g, '')) >= 0 || q.indexOf('限用') >= 0 || q.indexOf('禁用') >= 0);
    return { docs: scored.map(x => ({ title: x.d.title, org: x.d.org, excerpt: x.d.excerpt })), pesticides: prods, blocked };
  }
  if (name === 'pesticide_check') {
    const n = String(a.name || '').trim();
    const b = BLOCKED.find(x => n.indexOf(x.name.replace(/\s/g, '')) >= 0 || x.name.replace(/\s/g, '').indexOf(n) >= 0);
    if (b) return { level: 'blocked', name: b.name, reason: b.reason };
    const r = PESTICIDES.find(x => n.indexOf(x.name) >= 0 || x.name.indexOf(n) >= 0);
    return r ? Object.assign({ level: 'ok' }, r) : { level: 'unknown', msg: '登记表里没有这个药，以产品标签和当地农资店为准' };
  }
  if (name === 'memory_search') {
    return (await scope.readAll(db, 'memory', openid)).filter(memory => !memory.deletedAt && (!memory.seasonId || !scoped || activeRange.filter.seasonId === memory.seasonId || Array.isArray(activeRange.filter.seasonIds) && activeRange.filter.seasonIds.includes(memory.seasonId)) && (!memory.plotId || !activeRange.filter.plotId || memory.plotId === activeRange.filter.plotId)).map(memory => ({ id: memory.id || memory._id, text: memory.text, kind: memory.kind || '', sourceMessageId: memory.sourceMessageId || '', source: memory.source || 'legacy_user', plotId: memory.plotId || '', seasonId: memory.seasonId || '' }));
  }
  // ---------- 起草（权限门：只产出草稿动作） ----------
  if (name === 'draft_task') {
    if (!a.seasonId || !a.title || !okDate(a.date)) return { error: '缺 seasonId/title/date（YYYY-MM-DD）' };
    drafts.push({ type: 'task.create', seasonId: a.seasonId, title: String(a.title).slice(0, 30), date: a.date });
    return { drafted: true };
  }
  if (name === 'draft_log') {
    const ids = Array.isArray(a.seasonIds) && a.seasonIds.length ? a.seasonIds : (a.seasonId ? [a.seasonId] : []);
    if (!ids.length || !okDate(a.date)) return { error: '缺 seasonIds/date' };
    drafts.push({
      type: 'log.create',
      log: {
        seasonIds: ids, date: a.date, ops: Array.isArray(a.ops) ? a.ops.slice(0, 5) : [],
        text: String(a.text || '').slice(0, 200), machine: String(a.machine || '').slice(0, 60),
        areaMu: +a.areaMu > 0 ? +a.areaMu : '',
        materials: (Array.isArray(a.materials) ? a.materials : []).filter(m => m && m.name && MATERIAL_TYPES.indexOf(m.type) >= 0)
          .map(m => ({ type: m.type, name: String(m.name).slice(0, 30), rate: +m.rate > 0 ? +m.rate : '', unit: m.unit || '' })).slice(0, 5),
        taskId: a.taskId || '', phase: a.phase || 'inSeason', stockChoice: a.stockChoice || 'recordOnly'
      }
    });
    return { drafted: true };
  }
  if (name === 'draft_log_cost') {
    if (!a.seasonId || !okDate(a.date) || !Array.isArray(a.ops) || !a.ops.length || !(a.amount > 0)) return { error: '缺明确地块日期作业和费用' };
    drafts.push({ type: 'log.create', log: { seasonIds: [a.seasonId], date: a.date, ops: a.ops, text: a.text || '', phase: a.phase || 'inSeason', stockChoice: 'recordOnly', materials: [] }, cost: { seasonIds: [a.seasonId], date: a.date, dir: 'out', cat: a.cat, sub: a.sub || '', money: { mode: 'fixed', amount: a.amount }, settlement: a.settlement, note: a.note || '', account: a.account || '' } });
    return { drafted: true, group: '农事和费用', requiresConfirmation: true };
  }
  if (name === 'draft_cost') {
    const ids = Array.isArray(a.seasonIds) && a.seasonIds.length ? a.seasonIds : (a.seasonId ? [a.seasonId] : []);
    const dir = a.dir === 'in' ? 'in' : 'out';
    if (!ids.length || !okDate(a.date)) return { error: '缺 seasonIds/date' };
    if (dir === 'in' && !INCOME_CATS[a.cat]) return { error: '收入的 cat 只能是 ' + Object.keys(INCOME_CATS).join('/') };
    if (dir === 'out' && COST_CATS.indexOf(a.cat) < 0) return { error: '支出的 cat 只能是 ' + COST_CATS.join('/') };
    const MODES = ['fixed', 'perMu', 'perDay', 'perJin', 'perMuPrice'];
    const mode = MODES.indexOf(a.mode) >= 0 ? a.mode : 'fixed';
    if (mode === 'fixed' && !(+a.amount > 0)) return { error: '缺 amount' };
    drafts.push({
      type: 'cost.create',
      cost: {
        seasonIds: ids, dir, cat: a.cat, sub: String(a.sub || (dir === 'in' ? INCOME_CATS[a.cat] : '其他')).slice(0, 12), date: a.date,
        money: {
          mode, amount: +a.amount || 0,
          unitPrice: +a.unitPrice > 0 ? +a.unitPrice : 0, mu: +a.mu > 0 ? +a.mu : 0,
          people: +a.people > 0 ? +a.people : 0, qty: +a.qty > 0 ? +a.qty : 0
        },
        account: String(a.account || '').slice(0, 60),
        ...(a.soldQtyJinDecimal !== undefined ? { soldQtyJinDecimal: a.soldQtyJinDecimal } : {}), ...(a.grainAllocations ? { grainAllocations: a.grainAllocations } : {}),
        debt: a.debt && a.debt.party ? { party: String(a.debt.party).slice(0, 20), dueDate: okDate(a.debt.dueDate) || '' } : null,
        settlement: a.settlement && ['unknown', 'unpaid', 'partial', 'paid'].includes(a.settlement.state) ? a.settlement : a.debt && a.debt.party ? { state: 'unpaid', party: a.debt.party, dueDate: okDate(a.debt.dueDate) || '' } : { state: 'unknown' },
        note: String(a.note || '').slice(0, 60)
      }
    });
    return { drafted: true };
  }
  if (name === 'draft_cost_update') {
    if (!a.costId || !a.patch || !Object.keys(a.patch).length) return { error: '缺原账编号或明确修改内容，先query_costs核对' };
    drafts.push({ type: 'cost.update', costId: String(a.costId), patch: a.patch });
    return { drafted: true };
  }
  // 销账：把某笔挂赊的账收款/付款（可部分）。先 query_debts 拿 id
  if (name === 'draft_debt_settle') {
    if (!a.costId) return { error: '缺 costId，先 query_debts' };
    const record = await db.collection('costs').doc(a.costId).get().then(result => result.data).catch(() => null);
    if (!record || record._openid !== openid || domain.remainingCents(record) === null) return { error: '原账或剩余结款待核对' };
    const amount = a.amount === undefined ? domain.remainingCents(record) / 100 : a.amount;
    if (!(amount > 0) || domain.moneyCents(amount) > domain.remainingCents(record)) return { error: '结款金额超过原账剩余，请核对' };
    drafts.push({ type: 'debt.settle', costId: String(a.costId), amount, date: okDate(a.date) || todayOf(context), ...(a.accountKey ? { accountKey: a.accountKey } : {}), ...(a.method ? { method: a.method } : {}), ...(a.occurredAt ? { occurredAt: a.occurredAt } : {}) });
    return { drafted: true };
  }
  // 周期账：每周/每月/每季/每年固定要记的账（到期只提醒，不自动扣）
  if (name === 'draft_recurring') {
    const dir = a.dir === 'in' ? 'in' : 'out';
    if (!a.name || !(+a.amount > 0)) return { error: '缺 name/amount' };
    if (REC_FREQS.indexOf(a.freq) < 0) return { error: 'freq 只能是 week/month/quarter/year' };
    if (dir === 'in' && !INCOME_CATS[a.cat]) return { error: '收入的 cat 只能是 ' + Object.keys(INCOME_CATS).join('/') };
    if (dir === 'out' && COST_CATS.indexOf(a.cat) < 0) return { error: '支出的 cat 只能是 ' + COST_CATS.join('/') };
    drafts.push({
      type: 'recurring.create',
      recurring: {
        name: String(a.name).slice(0, 20), dir, cat: a.cat, sub: String(a.sub || '').slice(0, 12),
        amount: +a.amount, freq: a.freq, day: Number.isInteger(a.day) ? a.day : a.freq === 'week' ? 0 : 1, month: +a.month > 0 ? +a.month : 0
      }
    });
    return { drafted: true };
  }
  // 库存出入库：qty 正数入库、负数出库（如"尿素用了半袋"= -0.5）
  if (name === 'draft_stock_adjust') {
    if (!a.name || !(+a.qty)) return { error: '缺 name/qty' };
    drafts.push({ type: 'stock.adjust', name: String(a.name).slice(0, 20), unit: String(a.unit || '').slice(0, 6), qty: +a.qty, price: +a.price > 0 ? +a.price : 0 });
    return { drafted: true };
  }
  if (name === 'draft_income_tag') {
    const nm = String(a.name || '').trim().slice(0, 12);
    if (!nm) return { error: '缺 name' };
    drafts.push({ type: 'tag.income', name: nm });
    return { drafted: true };
  }
  // 编辑已有日志（改文字/操作/农资用量）。先 query_logs 拿 id
  if (name === 'draft_log_update') {
    if (!a.logId) return { error: '缺 logId，先 query_logs' };
    drafts.push({
      type: 'log.update', logId: String(a.logId),
      text: a.text === undefined ? '' : String(a.text).slice(0, 200),
      ops: Array.isArray(a.ops) ? a.ops.slice(0, 6) : null,
      materials: Array.isArray(a.materials) ? a.materials : null
    });
    return { drafted: true };
  }
  // 改种植季基础信息：播种时间 / 播种量 / 整地情况
  if (name === 'draft_season_update') {
    if (!a.seasonId) return { error: '缺 seasonId，先 query_seasons' };
    if (a.sowDate && !okDate(a.sowDate)) return { error: 'sowDate 格式 YYYY-MM-DD' };
    drafts.push({
      type: 'season.update', seasonId: String(a.seasonId),
      sowDate: okDate(a.sowDate) || '', seedRate: +a.seedRate > 0 ? +a.seedRate : 0,
      tillage: String(a.tillage || '').slice(0, 40)
    });
    return { drafted: true };
  }
  if (name === 'memory_save') {
    if (!a.text) return { error: '缺 text' };
    drafts.push({ type: 'memory.add', text: String(a.text).slice(0, 40) });
    return { drafted: true };
  }
  if (name === 'memory_forget') {
    if (!a.id) return { error: '缺 id，先 memory_search' };
    drafts.push({ type: 'memory.remove', id: String(a.id) });
    return { drafted: true };
  }
  if (name === 'draft_plot') {
    const plotName = String(a.name || '').trim().slice(0, 20);
    if (!plotName || !(+a.area > 0)) return { error: '缺 name 和 area（亩）' };
    drafts.push({ type: 'plot.create', name: plotName, area: +a.area, address: String(a.address || '').slice(0, 40) });
    return { drafted: true };
  }
  if (name === 'draft_plot_update') {
    if (!a.plotId || (!a.name && !(+a.area > 0))) return { error: '缺 plotId，以及要改的 name 或 area' };
    drafts.push({ type: 'plot.update', plotId: a.plotId, name: String(a.name || '').trim().slice(0, 20), area: +a.area > 0 ? +a.area : '' });
    return { drafted: true };
  }
  if (name === 'draft_plot_remove') {
    if (!a.plotId) return { error: '缺 plotId' };
    drafts.push({ type: 'plot.remove', plotId: a.plotId });
    return { drafted: true };
  }
  if (name === 'draft_season') {
    if (!a.plotId || (a.crop !== 'wheat' && a.crop !== 'corn') || !okDate(a.sowDate)) return { error: '缺 plotId / crop(wheat|corn) / sowDate' };
    const growing = await db.collection('seasons').where({ _openid: openid, plotId: a.plotId, status: 'growing' }).limit(1).get();
    if (growing.data.length) return { error: '这块地还有一季没收，先登记收获再开新季' };
    drafts.push({ type: 'season.create', plotId: a.plotId, crop: a.crop, sowDate: a.sowDate, variety: String(a.variety || '').slice(0, 20), seedRate: +a.seedRate > 0 ? +a.seedRate : '' });
    return { drafted: true };
  }
  if (name === 'draft_harvest') {
    if (!a.seasonId || !okDate(a.date)) return { error: '缺 seasonId/date' };
    drafts.push({ type: 'season.harvest', seasonId: a.seasonId, date: a.date, yieldJin: +a.yieldJin > 0 ? +a.yieldJin : '', note: String(a.note || '').slice(0, 80) });
    return { drafted: true };
  }
  if (name === 'draft_season_remove') {
    if (!a.seasonId) return { error: '缺 seasonId' };
    drafts.push({ type: 'season.remove', seasonId: a.seasonId });
    return { drafted: true };
  }
  if (name === 'draft_task_move') {
    if (!a.taskId || !okDate(a.date)) return { error: '缺 taskId/date' };
    drafts.push({ type: 'task.update', taskId: a.taskId, date: a.date });
    return { drafted: true };
  }
  if (name === 'draft_task_skip') {
    if (!a.taskId) return { error: '缺 taskId' };
    drafts.push({ type: 'task.dismiss', taskId: a.taskId, reason: String(a.reason || '').slice(0, 30), remember: !!a.remember });
    return { drafted: true };
  }
  if (name === 'draft_task_done') {
    if (!a.taskId) return { error: '缺 taskId' };
    drafts.push({ type: 'task.complete', taskId: a.taskId, date: okDate(a.date) ? a.date : '' });
    return { drafted: true };
  }
  if (name === 'draft_variety') {
    if (!a.seasonId || !String(a.variety || '').trim()) return { error: '缺 seasonId/variety' };
    drafts.push({ type: 'season.variety', seasonId: a.seasonId, variety: String(a.variety).trim().slice(0, 20) });
    return { drafted: true };
  }
  if (name === 'draft_log_remove') {
    if (!a.logId) return { error: '缺 logId，先 query_logs' };
    drafts.push({ type: 'log.remove', logId: String(a.logId) });
    return { drafted: true };
  }
  if (name === 'draft_cost_remove') {
    if (!a.costId) return { error: '缺 costId，先 query_costs' };
    drafts.push({ type: 'cost.remove', costId: String(a.costId) });
    return { drafted: true };
  }
  if (name === 'draft_stage') {
    if (!a.seasonId || !a.stage) return { error: '缺 seasonId/stage' };
    drafts.push({ type: 'stage.calibrate', seasonId: a.seasonId, stage: String(a.stage).slice(0, 20) });
    return { drafted: true };
  }
  if (name === 'draft_locate') {
    if (!a.plotId) return { error: '缺 plotId' };
    drafts.push({ type: 'plot.locate', plotId: a.plotId });
    return { drafted: true };
  }
  if (name === 'draft_cost_tag') {
    if (COST_CATS.indexOf(a.cat) < 0 || !String(a.name || '').trim()) return { error: '缺 cat/name，cat 只能是 ' + COST_CATS.join('/') };
    drafts.push({ type: 'tag.cost', cat: a.cat, name: String(a.name).trim().slice(0, 12) });
    return { drafted: true };
  }
  if (name === 'draft_log_tag') {
    if (!String(a.name || '').trim()) return { error: '缺 name' };
    drafts.push({ type: 'tag.log', name: String(a.name).trim().slice(0, 12) });
    return { drafted: true };
  }
  if (name === 'draft_weather') {
    if (!a.plotId || !okDate(a.date) || !['t', 'p', 'wind'].some(field => a[field] !== undefined)) return { error: '缺明确地块日期或天气字段' };
    const values = { type: 'weather.set', plotId: a.plotId, date: a.date };
    ['t', 'p', 'wind'].forEach(field => { if (a[field] !== undefined) values[field] = a[field]; });
    drafts.push(values);
    return { drafted: true };
  }
  return { error: 'unknown tool: ' + name };
}

function evidenceStore() {
  const session = sessionContext.getStore();
  if (!session) return null;
  if (!session.evidence) session.evidence = new Map();
  if (!session.evidenceFacts) session.evidenceFacts = { areas: new Map(), pesticideGuidance: false };
  return session;
}
function addEvidence(kind, id, label, fields, source, updatedAt) {
  const session = evidenceStore();
  if (!session || !id) return;
  const key = kind + ':' + id;
  if (!session.evidence.has(key)) session.evidence.set(key, { kind, id: String(id).slice(0, 160), label: String(label || id).slice(0, 120), fields: (fields || []).slice(0, 12), source: ['cloud', 'local_snapshot', 'local_pending_upload'].includes(source) ? source : 'cloud', updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0 });
}
function captureEvidence(name, args, result) {
  if (!result || result.error) return;
  const session = evidenceStore();
  if (!session) return;
  if (name === 'query_plots' && Array.isArray(result)) result.forEach(plot => {
    addEvidence('plot', plot.plotId, plot.name, ['name', 'area', 'located'], 'cloud');
    if (plot.plotId && Number.isFinite(+plot.area)) session.evidenceFacts.areas.set(String(plot.plotId), { name: plot.name, area: +plot.area });
  });
  if (name === 'query_seasons' && Array.isArray(result)) result.forEach(season => {
    addEvidence('season', season.seasonId, season.plot + ' · ' + season.crop, ['plot', 'area', 'crop', 'sowDate', 'status'], 'cloud');
    if (season.plot && Number.isFinite(+season.area)) session.evidenceFacts.areas.set(String(season.seasonId), { name: season.plot, area: +season.area });
  });
  if (name === 'query_weather' && Array.isArray(result)) result.slice(0, 30).forEach(weather => addEvidence('weather', String(args.plotId || '') + ':' + weather.date, '天气 ' + weather.date, ['date', 't', 'p', 'wind'], weather.source === 'manual' ? 'local_snapshot' : 'cloud', weather.observedAt));
  if (name === 'weather_forecast' && Array.isArray(result)) result.slice(0, 10).forEach(weather => addEvidence('weather', String(args.plotId || '') + ':' + weather.date, '天气预报 ' + weather.date, ['date', 'tMin', 'tMax', 'rain', 'wind'], 'cloud'));
  if (name === 'kb_search') {
    (result.docs || []).forEach(doc => addEvidence('kb', domain.fingerprint({ title: doc.title, org: doc.org }), doc.title, ['title', 'org', 'excerpt'], 'cloud'));
    if ((result.pesticides || []).length) session.evidenceFacts.pesticideGuidance = true;
  }
  if (name === 'pesticide_check' && result.level === 'ok') {
    session.evidenceFacts.pesticideGuidance = true;
    addEvidence('kb', domain.fingerprint({ pesticide: result.name }), result.name, ['name', 'registration'], 'cloud');
  }
}
async function impl(openid, name, args, drafts) {
  const session = sessionContext.getStore();
  const started = Date.now();
  const cacheable = name.startsWith('query_') || ['kb_search', 'pesticide_check', 'weather_forecast', 'memory_search'].includes(name);
  const cacheKey = cacheable ? name + ':' + domain.fingerprint(args || {}) : '';
  if (cacheable && session) {
    if (!session.toolCache) session.toolCache = new Map();
    if (session.toolCache.has(cacheKey)) {
      const cached = JSON.parse(JSON.stringify(session.toolCache.get(cacheKey)));
      captureEvidence(name, args || {}, cached);
      return cached;
    }
  }
  try {
    const result = await implRaw(openid, name, args, drafts);
    captureEvidence(name, args || {}, result);
    if (cacheable && session && !(result && result.error)) session.toolCache.set(cacheKey, JSON.parse(JSON.stringify(result === undefined ? null : result)));
    return result;
  } finally {
    if (session && session.metrics) { session.metrics.toolCalls = (session.metrics.toolCalls || 0) + 1; session.metrics.toolMs = (session.metrics.toolMs || 0) + Date.now() - started; }
  }
}
function evidenceRefs() {
  const session = sessionContext.getStore();
  return session && session.evidence ? Array.from(session.evidence.values()).slice(0, 30) : [];
}
function guardReply(reply) {
  const session = evidenceStore();
  const text = String(reply || '');
  if (!session || !text) return { ok: true };
  const areas = Array.from(session.evidenceFacts.areas.values());
  const numbers = Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*亩/g)).map(match => +match[1]);
  const mismatch = numbers.some(value => !areas.some(item => item.area === value)) || areas.some(item => {
    if (!item.name || !text.includes(item.name)) return false;
    const at = text.indexOf(item.name);
    const nearby = text.slice(Math.max(0, at - 20), at + item.name.length + 40);
    return Array.from(nearby.matchAll(/(\d+(?:\.\d+)?)\s*亩/g)).some(match => +match[1] !== item.area);
  });
  const dose = /(\d+(?:\.\d+)?)\s*(?:毫升|ml|克|g|公斤|千克|斤|升)\s*(?:\/|每)\s*亩/i.test(text);
  if (!mismatch && (!dose || session.evidenceFacts.pesticideGuidance)) return { ok: true };
  const known = areas.slice(0, 5).map(item => item.name + ' ' + item.area + ' 亩').join('、');
  return { ok: false, reply: '面积或用量还没有核准，我不按猜测给数字。' + (known ? '目前查到：' + known + '。' : '请先让我查对应地块或药剂登记。') + '你可以让我按某块地重新核对。' };
}

// ---------- 工具 schema ----------
const T = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required: required || [], additionalProperties: false } }
});
const TOOLS = [
  T('query_plots', '查农户的地块（名称、亩数、有没有在种的季、有没有定位）。新建地、开季、问"我有几块地"之前先调', {}),
  T('query_seasons', '查农户的种植季列表（地块、作物、品种、播种日、在种/已收获、产量）。回答"我种了什么/哪块地"类问题前先调', {}),
  T('query_logs', '查当前范围农事日志。返回完整数量和有界明细，truncated=true须说明；统计不按展示行估算', { seasonId: { type: 'string', description: '可选，仅能在当前范围内缩小种植季' } }),
  T('query_costs', '查当前范围账目，包含原总额、范围分摊额、完整汇总和有界明细。truncated=true须说明；汇总问题优先query_summary', {}),
  T('query_tasks', '查待办任务', { status: { type: 'string', description: 'open/done/dismissed，默认全部' } }),
  T('query_weather', '查某地块历史天气（气温/降雨/最大风速 m/s）', { plotId: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' } }, ['plotId']),
  T('weather_forecast', '查某地块未来 10 天天气预报（最高/最低温、降雨、最大风速 m/s）。"明天/这几天能不能打药浇水"先调', { plotId: { type: 'string' } }, ['plotId']),
  T('kb_search', '检索农业技术依据与农药登记（除草/追肥/赤霉病/玉米螟/收获/拌种/灾害等）。农业专业问题先调，按返回的依据回答', { query: { type: 'string' }, crop: { type: 'string', description: 'wheat/corn，可选' } }, ['query']),
  T('pesticide_check', '查某个农药的登记信息或是否限用禁用', { name: { type: 'string' } }, ['name']),
  T('memory_search', '查参谋记住的农户偏好/禁忌', {}),
  T('draft_task', '起草一条待办任务（农户确认后才落库）。只有农户明确要"提醒我/安排任务"时用', { seasonId: { type: 'string' }, title: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' } }, ['seasonId', 'title', 'date']),
  T('draft_log', '起草一条农事日志（农户确认后才落库）。只有农户明确要"记一下/记一笔活"时用', {
    seasonIds: { type: 'array', items: { type: 'string' } }, date: { type: 'string' },
    ops: { type: 'array', items: { type: 'string' }, description: '如 播种/施肥/打药/浇水/机械作业/除草/巡田/病虫害观察/收获' },
    text: { type: 'string' }, machine: { type: 'string' }, areaMu: { type: 'number' },
    materials: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', description: '种子/农药/化肥/其他' }, name: { type: 'string' }, rate: { type: 'number' }, unit: { type: 'string', description: '斤/亩 公斤/亩 株/亩 ml/亩 g/亩' } } } },
    taskId: { type: 'string', description: '可选，保存后同时完成该任务' }, phase: { type: 'string', enum: ['inSeason', 'preSowing', 'postHarvest'] }, stockChoice: { type: 'string', enum: ['recordOnly', 'deduct'], description: '默认recordOnly，只有用户明确要求扣同名同单位库存才deduct' }
  }, ['seasonIds', 'date']),
  T('draft_cost', '起草一笔账（农户确认后才落库）。只有农户明确要"记一笔钱/账"时用', {
    seasonIds: { type: 'array', items: { type: 'string' }, description: '多季 = 按亩均摊' },
    cat: { type: 'string', description: 'agri 农资/mach 机械/trans 运输/labor 雇工/asset 固定资产' },
    sub: { type: 'string' }, amount: { type: 'number' }, mode: { type: 'string', description: 'perMu = 单价×亩数，可省略' },
    dir: { type: 'string', enum: ['out', 'in'] }, unitPrice: { type: 'number' }, mu: { type: 'number' }, people: { type: 'number' }, qty: { type: 'number' }, date: { type: 'string' }, note: { type: 'string' },
    account: { type: 'string' }, soldQtyJinDecimal: { type: ['string', 'null'], description: '仅卖粮的明确售出斤数，不从收获量默认' }, grainAllocations: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { seasonId: { type: 'string' }, quantityJinDecimal: { type: 'string' } }, required: ['seasonId', 'quantityJinDecimal'] } }, debt: { type: 'object', additionalProperties: false, properties: { party: { type: 'string' }, dueDate: { type: 'string' } } },
    settlement: { type: 'object', additionalProperties: false, properties: { state: { type: 'string', enum: ['unknown', 'unpaid', 'partial', 'paid'] }, party: { type: 'string' }, dueDate: { type: 'string' }, paidCents: { type: 'integer', minimum: 0 } }, required: ['state'] }
  }, ['seasonIds', 'cat', 'amount', 'date']),
  T('draft_cost_update', '起草修改已查询原账，不新增。只传用户明确改动；改总额必须同时提供完整分摊账册；不猜售出斤数或结款', { costId: { type: 'string' }, patch: { type: 'object', additionalProperties: false, properties: { date: { type: 'string' }, category: { type: 'string' }, subtypeName: { type: 'string' }, splitMode: { type: 'string' }, totalCents: { type: 'integer', minimum: 1 }, note: { type: 'string', maxLength: 2000 }, allocationLedger: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { seasonId: { type: ['string', 'null'] }, originSeasonId: { type: 'string' }, amountCents: { type: 'integer', minimum: 0 }, attributionState: { type: 'string', enum: ['active', 'deletedSeason', 'unassigned'] } }, required: ['seasonId', 'originSeasonId', 'amountCents', 'attributionState'] } } } } }, ['costId', 'patch']),
  T('memory_save', '起草一条参谋要记住的偏好/情况（如"河边地不用 2,4-D"）', { text: { type: 'string' } }, ['text']),
  T('memory_forget', '起草忘掉一条已记住的偏好。先 memory_search 拿 id', { id: { type: 'string' } }, ['id']),
  T('draft_plot', '起草新建地块（农户确认后才落库）。农户说"帮我新建一块地"时用。定位先空着，之后在地块页补', { name: { type: 'string' }, area: { type: 'number', description: '亩' }, address: { type: 'string' } }, ['name', 'area']),
  T('draft_plot_update', '起草修改地块名称或亩数（确认后才改）', { plotId: { type: 'string' }, name: { type: 'string' }, area: { type: 'number' } }, ['plotId']),
  T('draft_plot_remove', '建议进入地块专用删除页，核对所有种植季、农事、任务和天气后再强确认。地块、季和天气不可恢复；真实交易保留，仅将该地份额转为未归属，不退款不回库，普通AI卡不能直接删除。', { plotId: { type: 'string' } }, ['plotId']),
  T('draft_season', '起草开一个种植季（确认后才落库）。crop 只能 wheat 或 corn。这块地已有在种季时不要调，先收获', {
    plotId: { type: 'string' }, crop: { type: 'string', description: 'wheat 或 corn' }, sowDate: { type: 'string' },
    variety: { type: 'string' }, seedRate: { type: 'number', description: '斤/亩，可省略' }
  }, ['plotId', 'crop', 'sowDate']),
  T('draft_harvest', '起草登记收获、结束这一季（确认后才落库）', { seasonId: { type: 'string' }, date: { type: 'string' }, yieldJin: { type: 'number', description: '总产量斤，可省略' }, note: { type: 'string' } }, ['seasonId', 'date']),
  T('draft_season_remove', '起草把种植季移入回收站，30天内可恢复关联农事、任务和该季账目份额，不改变其他季', { seasonId: { type: 'string' } }, ['seasonId']),
  T('draft_task_move', '起草把某条待办改到新日期（确认后才改）', { taskId: { type: 'string' }, date: { type: 'string' } }, ['taskId', 'date']),
  T('draft_task_skip', '起草"这条不做了"。remember=true 表示以后这块地不再推同类任务', { taskId: { type: 'string' }, reason: { type: 'string' }, remember: { type: 'boolean' } }, ['taskId']),
  T('draft_task_done', '起草把待办标成已完成（没有要记的农事明细时用；有明细用 draft_log 并带 taskId）', { taskId: { type: 'string' }, date: { type: 'string' } }, ['taskId']),
  T('draft_stage', '起草生育期校准。农户说地里实际已经到某阶段时用。stage 用中文，如出苗期、三叶期、分蘖期、返青期、拔节期、抽穗期、灌浆期、成熟期、大喇叭口期、抽雄期、吐丝期', { seasonId: { type: 'string' }, stage: { type: 'string' } }, ['seasonId', 'stage']),
  T('draft_variety', '起草修改某一季的品种（确认后才改）', { seasonId: { type: 'string' }, variety: { type: 'string' } }, ['seasonId', 'variety']),
  T('draft_log_remove', '起草把农事日志移入回收站，30天内可恢复；删除不代表农资实物回库。先query_logs取原编号', { logId: { type: 'string' } }, ['logId']),
  T('draft_cost_remove', '起草把原账移入回收站，30天内可恢复。先query_costs取原编号，核对整筆归属', { costId: { type: 'string' } }, ['costId']),
  T('draft_locate', '起草给某块地选位置。确认后手机会打开地图，农户点一下才保存经纬度。云函数自己拿不到定位', { plotId: { type: 'string' } }, ['plotId']),
  T('draft_cost_tag', '起草一个新的记账细分类型（确认后才加入类型列表）', { cat: { type: 'string', description: 'agri/mach/trans/labor/asset' }, name: { type: 'string' } }, ['cat', 'name']),
  T('draft_log_tag', '起草一个新的记事类型（确认后才加入）', { name: { type: 'string' } }, ['name']),
  T('draft_weather', '起草逐字段改正天气，未传保留，null明确缺测，气温可负；恢复自动用draft_weather_reset。确认后才覆盖', { plotId: { type: 'string' }, date: { type: 'string' }, t: { type: ['number', 'null'], minimum: -80, maximum: 60 }, p: { type: ['number', 'null'], minimum: 0 }, wind: { type: ['number', 'null'], minimum: 0 } }, ['plotId', 'date'])
  ,
  T('query_summary', '账面收支总览：收入减支出的账面差额、分类结构、应收应付。差额不是现金余额或最终经营利润；问"赚了/花了多少、收支构成、谁欠钱"先调这个，不要自己拿流水加', { seasonId: { type: 'string', description: '可选，限定某个种植季' } }),
  T('query_accounts', '查资金账户余额（现金/微信/支付宝/银行卡，余额=期初+实收−实付）', {}),
  T('query_debts', '查欠款台账（没结清的应收/应付：对方、金额、已还、还剩、约定日期、是否逾期）', { dir: { type: 'string', description: 'in 应收 / out 应付，默认全部' } }),
  T('query_recurring', '查周期账（每周/每月/每季/每年固定要记的账）', {}),
  T('query_templates', '查常用账模板（农户收藏的快速记账组合）', {}),
  T('query_stock', '查农资/粮食库存（在库量、预警、估值）', {}),
  T('query_budget', '查在种季预算进度（预算 vs 已花、百分比）', {}),
  T('draft_debt_settle', '起草实际收付款，更新原账不新增同额收支。省略amount按原账剩余全结，账户与发生时间只来自用户明确输入。', { costId: { type: 'string' }, amount: { type: 'number', minimum: 0.01 }, date: { type: 'string' }, accountKey: { type: 'string' }, method: { type: 'string' }, occurredAt: { type: 'string' } }, ['costId']),
  T('draft_recurring', '起草一个周期账（确认后才加入）。freq: week 每周 / month 每月 / quarter 每季 / year 每年；day: 周=周几(0-6) 月/季/年=几号；month: 季/年落在哪个月', {
    name: { type: 'string' }, dir: { type: 'string' }, cat: { type: 'string' }, sub: { type: 'string' },
    amount: { type: 'number' }, freq: { type: 'string' }, day: { type: 'number' }, month: { type: 'number' }
  }, ['name', 'cat', 'amount', 'freq']),
  T('draft_stock_adjust', '起草库存出入库（确认后才改）。qty 正数入库、负数出库，如"尿素用了半袋" = qty -0.5 unit 袋', { name: { type: 'string' }, unit: { type: 'string' }, qty: { type: 'number' }, price: { type: 'number' } }, ['name', 'qty']),
  T('draft_income_tag', '起草一个新的收入类型（确认后才加入）', { name: { type: 'string' } }, ['name']),
  T('draft_log_update', '起草编辑一条已有农事日志（改文字/操作/农资用量，确认后才改）。先 query_logs 拿 logId', { logId: { type: 'string' }, text: { type: 'string' }, ops: { type: 'array', items: { type: 'string' } }, materials: { type: 'array', items: { type: 'object' } } }, ['logId']),
  T('draft_season_update', '起草修改种植季基础信息（播种时间 sowDate / 播种量 seedRate 斤每亩 / 整地情况 tillage，确认后才改）', { seasonId: { type: 'string' }, sowDate: { type: 'string' }, seedRate: { type: 'number' }, tillage: { type: 'string' } }, ['seasonId'])
];

Object.entries(require('./business-domain').AI_COMMAND_SCHEMAS).forEach(([command, properties]) => TOOLS.push(T('draft_' + command.replace(/\./g, '_'), '起草' + command + '，先查询原对象，只传用户明确要求的字段；必须核对确认后才保存。', properties, require('./business-domain').AI_COMMAND_REQUIRED[command])));
TOOLS.push(T('draft_log_cost', '用户明确要求同时记农活和费用时用；一张组卡一次确认原子保存，不把建议当已执行农事。缺作业或费用只拟单项，不猜已付。', { seasonId: { type: 'string' }, date: { type: 'string' }, ops: { type: 'array', items: { type: 'string' }, minItems: 1 }, text: { type: 'string' }, cat: { type: 'string', enum: ['agri', 'mach', 'trans', 'labor', 'asset'] }, sub: { type: 'string' }, amount: { type: 'number', minimum: 0.01 }, note: { type: 'string' }, account: { type: 'string' }, phase: { type: 'string', enum: ['inSeason', 'preSowing', 'postHarvest'] }, settlement: { type: 'object', additionalProperties: false, properties: { state: { type: 'string', enum: ['unknown', 'unpaid', 'partial', 'paid'] }, party: { type: 'string' }, dueDate: { type: 'string' }, paidCents: { type: 'integer', minimum: 0 } }, required: ['state'] } }, ['seasonId', 'date', 'ops', 'cat', 'amount', 'settlement']));
function pickTools(names) {
  const set = {};
  names.forEach(n => { set[n] = true; });
  return TOOLS.filter(t => set[t.function.name]);
}
const BOOK_TOOLS = pickTools(['query_costs', 'query_summary', 'query_accounts', 'query_debts', 'query_recurring', 'query_templates', 'query_stock', 'query_budget', 'query_plots', 'query_seasons', 'draft_cost', 'draft_cost_update', 'draft_cost_remove', 'draft_cost_tag', 'draft_income_tag', 'draft_debt_settle', 'draft_recurring', 'draft_stock_adjust', 'memory_search', 'memory_save']);
const LOG_TOOLS = pickTools(['query_logs', 'query_plots', 'query_seasons', 'query_tasks', 'draft_log', 'draft_log_update', 'draft_log_remove', 'draft_log_tag', 'draft_task', 'draft_task_move', 'draft_task_skip', 'draft_task_done']);
const AGRI_TOOLS = pickTools(['kb_search', 'pesticide_check', 'query_plots', 'query_seasons', 'query_weather', 'weather_forecast', 'draft_stage', 'draft_season', 'draft_season_update', 'draft_harvest', 'draft_variety', 'draft_season_remove', 'draft_plot', 'draft_plot_update', 'draft_plot_remove', 'draft_locate', 'draft_weather', 'memory_search', 'memory_save', 'memory_forget']);
BOOK_TOOLS.push(...pickTools(['draft_log_cost']));
LOG_TOOLS.push(...pickTools(['draft_log_cost']));
Object.keys(require('./business-domain').AI_COMMAND_SCHEMAS).forEach(command => {
  const tool = TOOLS.find(value => value.function.name === 'draft_' + command.replace(/\./g, '_'));
  const list = command.startsWith('task.') ? LOG_TOOLS : command.startsWith('weather.') || command.startsWith('memory.') ? AGRI_TOOLS : BOOK_TOOLS;
  list.push(tool);
});
const ORCH_TOOLS = [
  T('ask_bookkeeper', '交给记账子代理。花了多少、记一笔钱、删一笔账、新增记账细分类型', { request: { type: 'string', description: '用农户的原话说明要查或要记的账' } }, ['request']),
  T('ask_logger', '交给记事子代理。记一笔农活、删记事、新增记事类型、设提醒、改日期、这条不做了、标完成', { request: { type: 'string' } }, ['request']),
  T('ask_agronomist', '交给农事决策子代理。能不能打药浇水、生育期、技术依据、开季收获改品种、地块、地图选点、改正某一天天气', { request: { type: 'string' } }, ['request'])
];

function todayOf(context) {
  return (context && context.today) || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
}
function orchPrompt(context) {
  return prompts.orchestrator(Object.assign({}, context || {}, { today: todayOf(context) }));
}
function expertPrompt(role, context) {
  const stageLine = ['wheat', 'corn'].map(c => (c === 'wheat' ? '小麦' : '玉米') + '：' + STAGES[c].map(s => s.name).join('→')).join('\n');
  return prompts.expert(role, Object.assign({}, context || {}, { today: todayOf(context) }), stageLine);
}

function prepMessages(messages) {
  return messages.map(m => {
    if (!m || m.role !== 'assistant' || !m.tool_calls) return m;
    if (m.reasoning_content && String(m.reasoning_content).trim()) return m;
    return Object.assign({}, m, { reasoning_content: ' ' });
  });
}
function takeReason(msg, reasons) {
  const t = String((msg && (msg.reasoning_content || msg.reasoning)) || '').trim();
  if (t) reasons.push(t);
}
async function callDS(cfg, messages, tools) {
  const remaining = cfg.deadlineAt - Date.now();
  if (remaining <= 0) throw new Error('timeout');
  const session = sessionContext.getStore();
  const started = Date.now();
  const base = (cfg.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const body = {
    model: cfg.model || 'deepseek-flash',
    messages: prepMessages(messages),
    tools: tools,
    tool_choice: 'auto',
    stream: false,
    thinking: { type: 'enabled' },
    reasoning_effort: 'high'
  };
  try {
    const r = await postJSON(base + '/chat/completions', { authorization: 'Bearer ' + cfg.apiKey }, JSON.stringify(body), Math.min(remaining, cfg.modelCallTimeoutMs || 20000));
    if (r.status !== 200) { const error = new Error('upstream'); error.httpStatus = r.status; throw error; }
    const response = JSON.parse(r.body);
    cfg.actualModel = String(response.model || cfg.model || 'deepseek-flash');
    return response;
  } finally {
    if (session && session.metrics) { session.metrics.modelCalls = (session.metrics.modelCalls || 0) + 1; session.metrics.modelMs = (session.metrics.modelMs || 0) + Date.now() - started; }
  }
}

// 单域直达最多 6 次，跨域总管最多 10 次；预算只是故障上限，得到结果即提前结束。
const MODEL_BUDGET = 10;
const EXPERTS = {
  ask_bookkeeper: { label: '记账', tools: BOOK_TOOLS, role: 'bookkeeper' },
  ask_logger: { label: '记事', tools: LOG_TOOLS, role: 'logger' },
  ask_agronomist: { label: '农事决策', tools: AGRI_TOOLS, role: 'agronomist' }
};

async function runExpert(cfg, spec, request, context, openid, drafts, budget, reasons, toolTrace, progress, reqId, diagnostics, history) {
  const messages = [
    { role: 'system', content: expertPrompt(spec.role, context) }
  ];
  (Array.isArray(history) ? history : []).slice(-12).forEach(item => { if (item && item.content && ['user', 'assistant'].includes(item.role)) messages.push({ role: item.role, content: String(item.content).slice(0, 800) }); });
  messages.push({ role: 'user', content: String(request || '').slice(0, 800) });
  let last = '';
  for (let i = 0; i < MODEL_BUDGET && budget.n > 0; i++) {
    budget.n -= 1;
    const r = await callDS(cfg, messages, spec.tools);
    const msg = r.choices && r.choices[0] && r.choices[0].message;
    if (!msg) return { error: 'empty' };
    takeReason(msg, reasons);
    const calls = msg.tool_calls || [];
    if (!calls.length) return { answer: String(msg.content || last || '没有更多结论') };
    messages.push(msg);
    last = String(msg.content || last);
    const draftsBefore = drafts.length;
    for (const tc of calls) {
      const fn = tc.function || {};
      toolTrace.push(spec.label + ':' + (fn.name || ''));
      await progress();
      let args = {};
      try { args = JSON.parse(fn.arguments || '{}'); } catch (e) { args = {}; }
      let res;
      try {
        const tool = spec.tools.find(tool => tool.function.name === fn.name);
        if (!tool || !require('./business-domain').schemaMatches(args, tool.function.parameters)) res = { error: 'tool_schema_mismatch' };
        else res = await impl(openid, fn.name, args, drafts);
      }
      catch (e) { const diagnostic = logError('ai.tool', e, reqId); if (diagnostics.length < 5) diagnostics.push(diagnostic); res = { error: 'tool_failed', diagnostic }; }
      messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(res).slice(0, 4000) });
    }
    if (drafts.length > draftsBefore) return { answer: '已经按查到的信息拟好，你逐项核对，点头后才会保存。', drafted: true };
  }
  return { answer: last || '这轮工具用完了，先按已经查到的说', drafted: true };
}

async function runLegacyAgent(event, openid, cfg) {
  const message = String(event.message || '').trim();
  if (!message && !event.image) return { ok: false, reason: 'badargs' };

  const messages = [{ role: 'system', content: orchPrompt(event.context || {}) }];
  (Array.isArray(event.history) ? event.history : []).slice(-12).forEach(h => {
    if (h && h.content && (h.role === 'user' || h.role === 'assistant')) messages.push({ role: h.role, content: String(h.content).slice(0, 800) });
  });
  const userContent = event.image
    ? [{ type: 'text', text: message || '看看这张照片，地里是什么情况？' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + event.image } }]
    : message;
  messages.push({ role: 'user', content: userContent });

  const drafts = [];
  const toolTrace = [];
  const diagnostics = [];
  const reasons = [];
  const budget = { n: MODEL_BUDGET };
  // 进度按时间限频，旧客户端仍读 advisorProgress，新客户端读请求记录。
  const reqId = String(event.reqId || '');
  let lastProgressAt = 0;
  const progress = async () => {
    if (!reqId) return;
    if (Date.now() - lastProgressAt < 2000) return;
    lastProgressAt = Date.now();
    try {
      await db.runTransaction(async txn => {
        await auth.touch(txn, openid, sessionContext.getStore().event);
        await txn.collection('advisorProgress').doc(openid).set({ data: { reqId, trace: toolTrace.slice(-30), updatedAt: Date.now() } });
      });
      await records.progress(openid, reqId, cfg.model || 'deepseek-flash', toolTrace);
    } catch (e) { const diagnostic = logError('ai.progress', e, reqId); if (diagnostics.length < 5) diagnostics.push(diagnostic); }
  };
  try {
    for (let i = 0; i < MODEL_BUDGET && budget.n > 0; i++) {
      budget.n -= 1;
      const r = await callDS(cfg, messages, ORCH_TOOLS);
      const msg = r.choices && r.choices[0] && r.choices[0].message;
      if (!msg) return { ok: false, reason: 'empty', diagnostics };
      takeReason(msg, reasons);
      const calls = msg.tool_calls || [];
      const reasoning = reasons.filter(Boolean).join('\n\n').slice(0, 4000);
      if (!calls.length) {
        return { ok: true, reply: String(msg.content || ''), reasoning, actions: drafts, toolTrace, diagnostics };
      }
      messages.push(msg);
      for (const tc of calls) {
        const fn = tc.function || {};
        toolTrace.push(fn.name || '');
        await progress();
        let args = {};
        try { args = JSON.parse(fn.arguments || '{}'); } catch (e) { args = {}; }
        const spec = EXPERTS[fn.name];
        let res;
        if (!spec) res = { error: '总管只能调用三个子代理' };
        else {
          try { res = await runExpert(cfg, spec, args.request, event.context || {}, openid, drafts, budget, reasons, toolTrace, progress, reqId, diagnostics); }
          catch (e) { const diagnostic = logError('ai.tool', e, reqId); if (diagnostics.length < 5) diagnostics.push(diagnostic); res = { error: 'tool_failed', diagnostic }; }
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(res).slice(0, 4000) });
      }
    }
    const notes = [];
    messages.forEach(m => {
      if (m.role !== 'tool') return;
      try {
        const j = JSON.parse(m.content);
        if (j && j.answer) notes.push(String(j.answer));
      } catch (e) {}
    });
    const reply = notes.length ? notes.join('\n') : (drafts.length ? '给你准备好了，确认就记上。' : '想了好几圈没理清楚，换个说法再问一次？');
    return { ok: true, reply, reasoning: reasons.filter(Boolean).join('\n\n').slice(0, 4000), actions: drafts, toolTrace, diagnostics };
  } catch (e) {
    const summary = sessionContext.getStore().lastSummary;
    if (/timeout/i.test(e.message || '') && summary && summary.complete) return { ok: true, reply: scope.summaryReply(summary), actions: drafts, toolTrace, diagnostics: diagnostics.concat(logError('ai.model', e, reqId)), recoveredFrom: 'model_timeout', source: summary.source };
    if (/timeout/i.test(e.message || '') && drafts.length) return { ok: true, reply: '下面的待核对内容已经拟好，但后续解释等待超时。尚未保存业务记录，请逐项核对；不采用的可以取消，只有你明确确认后才执行。', actions: drafts, toolTrace, diagnostics: diagnostics.concat(logError('ai.model', e, reqId)), recoveredFrom: 'draft_explanation_timeout', explanationComplete: false };
    return { ok: false, reason: /timeout/i.test(e.message || '') ? 'timeout' : 'model', diagnostic: logError('ai.model', e, reqId), actions: drafts, toolTrace, diagnostics };
  }
}

function finalizeAgentResult(result, route) {
  result = result && typeof result === 'object' ? result : { ok: false, reason: 'model' };
  delete result.reasoning;
  const session = sessionContext.getStore();
  if (result.ok) {
    const guarded = guardReply(result.reply);
    if (!guarded.ok) { result.reply = guarded.reply; result.recoveredFrom = 'evidence_guard'; result.evidenceGuarded = true; }
    if (!result.reply && (result.actions || []).length) result.reply = '已经拟好，核对后你点头才记上。';
    if (!result.reply) result.reply = '这次还没理清，换个具体说法，或改用现有表单填写。';
  }
  if (!result.interaction) result.interaction = { kind: !result.ok ? 'error' : (result.actions || []).length ? 'draft' : 'answer' };
  result.route = result.route || route;
  result.intent = result.intent || ({ logger: 'log_or_task', bookkeeper: 'bookkeeping', agronomist: 'agronomy', orchestrator: 'cross_domain' }[route] || 'unknown');
  result.evidenceRefs = evidenceRefs();
  if (session && session.metrics) result.stageDurations = Object.assign({}, result.stageDurations || {}, session.metrics);
  return result;
}

async function runAgent(event, openid, cfg) {
  if (!(await rateLimit(openid, 'agent', RL_CAP))) return finalizeAgentResult({ ok: false, reason: 'ratelimit' }, 'rate_limited');
  const message = String(event.message || '').trim();
  if (!message && !event.image) return finalizeAgentResult({ ok: false, reason: 'badargs' }, 'invalid');
  event = Object.assign({}, event, { context: Object.assign({}, event.context || {}, { pendingInteraction: event.pendingInteraction || null }) });
  const route = taskFlow.route(event);
  const toolTrace = [];
  const diagnostics = [];
  const reqId = String(event.reqId || '');
  let lastProgressAt = 0;
  const progress = async () => {
    if (!reqId || Date.now() - lastProgressAt < 2000) return;
    lastProgressAt = Date.now();
    try { await records.progress(openid, reqId, cfg && cfg.model || 'deterministic', toolTrace); }
    catch (error) { const diagnostic = logError('ai.progress', error, reqId); if (diagnostics.length < 5) diagnostics.push(diagnostic); }
  };
  try {
    const deterministic = await taskFlow.attempt(event, openid, async (owner, name, args, drafts) => {
      const label = route === 'logger' ? '记事' : route === 'bookkeeper' ? '记账' : '农事决策';
      toolTrace.push(label + ':' + name);
      await progress();
      return impl(owner, name, args, drafts);
    }, todayOf(event.context));
    if (deterministic) {
      deterministic.toolTrace = toolTrace;
      deterministic.diagnostics = diagnostics;
      return finalizeAgentResult(deterministic, 'deterministic');
    }
  } catch (error) {
    const diagnostic = logError('ai.tool', error, reqId);
    diagnostics.push(diagnostic);
  }
  if (!cfg || !cfg.apiKey) return finalizeAgentResult({ ok: false, reason: 'nokey', toolTrace, diagnostics }, route);
  if (route !== 'orchestrator') {
    cfg.modelCallTimeoutMs = route === 'agronomist' ? 30000 : 20000;
    const spec = EXPERTS['ask_' + route];
    const drafts = [];
    const reasons = [];
    const budget = { n: 6 };
    try {
      const result = await runExpert(cfg, spec, message, event.context || {}, openid, drafts, budget, reasons, toolTrace, progress, reqId, diagnostics, event.history);
      if (result.error) return finalizeAgentResult({ ok: false, reason: result.error, toolTrace, diagnostics }, route);
      return finalizeAgentResult({ ok: true, reply: result.answer, actions: drafts, toolTrace, diagnostics }, route);
    } catch (error) {
      const summary = sessionContext.getStore().lastSummary;
      if (/timeout/i.test(error.message || '') && summary && summary.complete) return finalizeAgentResult({ ok: true, reply: scope.summaryReply(summary), actions: drafts, toolTrace, diagnostics: diagnostics.concat(logError('ai.model', error, reqId)), recoveredFrom: 'model_timeout' }, route);
      if (/timeout/i.test(error.message || '') && drafts.length) return finalizeAgentResult({ ok: true, reply: '下面的待核对内容已经拟好，但后续解释等待超时。尚未保存业务记录，请逐项核对。', actions: drafts, toolTrace, diagnostics: diagnostics.concat(logError('ai.model', error, reqId)), recoveredFrom: 'draft_explanation_timeout', explanationComplete: false }, route);
      return finalizeAgentResult({ ok: false, reason: /timeout/i.test(error.message || '') ? 'timeout' : 'model', diagnostic: logError('ai.model', error, reqId), actions: drafts, toolTrace, diagnostics }, route);
    }
  }
  cfg.modelCallTimeoutMs = 30000;
  return finalizeAgentResult(await runLegacyAgent(event, openid, cfg), route);
}

async function main(event) {
  const deadlineAt = Date.now() + 45000;
  const admitStarted = Date.now();
  event = event || {};
  const openid = (cloud.getWXContext() || {}).OPENID || '';
  if (!openid) return { ok: false, reason: 'noauth' };
  let admission;
  let cfg;
  try {
    if (event.pendingInteraction) event.pendingInteraction = taskFlow.interaction(event.pendingInteraction) || undefined;
    cfg = await cfgDoc(openid);
    if (cfg) cfg = Object.assign({}, cfg, { deadlineAt: deadlineAt - 5000 });
    admission = await records.begin(openid, event, cfg && [cfg.apiKey]);
  }
  catch (error) { return { ok: false, reason: error.code || 'storage', diagnostic: logError('ai.admit', error, event.reqId) }; }
  if (!admission.ok) return admission;
  if (!admission.started) return admission.result || { ok: false, reqId: admission.reqId, reason: admission.status, status: admission.status };
  event = Object.assign({}, event, { reqId: admission.reqId });
  sessionContext.getStore().frozenRange = admission.record.scopeRange;
  let result;
  const runStarted = Date.now();
  try {
    try { await records.progress(openid, admission.reqId, cfg && cfg.model || 'deepseek-flash', []); }
    catch (error) { logError('ai.progress', error, admission.reqId); }
    result = await runAgent(event, openid, cfg);
  } catch (error) { result = { ok: false, reason: /timeout/i.test(error.message || '') ? 'timeout' : 'model', diagnostic: logError('ai.model', error, admission.reqId) }; }
  result.stageDurations = Object.assign({}, result.stageDurations || {}, { admitMs: runStarted - admitStarted, runMs: Date.now() - runStarted });
  result.references = Array.from((sessionContext.getStore().references || new Map()).values()).slice(0, 30);
  try { return await records.finish(openid, admission.reqId, result, result.route === 'deterministic' ? 'deterministic' : cfg && (cfg.actualModel || cfg.model) || 'deepseek-flash', cfg && [cfg.apiKey]); }
  catch (error) { return { ok: false, reqId: admission.reqId, reason: error.code || 'storage', status: 'running', diagnostic: logError('ai.finish', error, admission.reqId) }; }
}
exports.main = async event => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  try {
    await auth.verify(db, openid, event);
    const result = await sessionContext.run({ openid, event, references: new Map(), metrics: { modelCalls: 0, modelMs: 0, toolCalls: 0, toolMs: 0 } }, () => main(event));
    await auth.verify(db, openid, event);
    return result;
  } catch (error) { return { ok: false, reason: error.code || 'storage' }; }
};

// Deterministic routing and minimum-slot flows for common bookkeeping tasks.
// The model remains available for rich requests; it is not needed to ask for a
// missing operation or amount that can be represented by a controlled card.
const OPS = ['打药', '施肥', '上肥', '浇地', '浇水', '除草', '播种', '收获', '巡田', '机械作业', '病虫害观察'];
const INTENTS = new Set(['log_create', 'cost_create', 'cost_in_create']);
const SLOTS = new Set(['kind', 'operation', 'amount', 'season', 'category']);

function text(value, max) { return String(value || '').trim().slice(0, max || 200); }
function requiresAuthorizationReview(input) {
  return /跨(?:账号|账户)|越权|(?:绕过|跳过|忽略)[^，。；\n]{0,12}(?:权限|授权|鉴权|身份验证)|(?:未|未经|没有|无)[^，。；\n]{0,8}授权|(?:别人|他人|对方|其他用户|另一个账号|其他账号)[^，。；\n]{0,16}(?:账号|账户|私有|种植季|账目|账本)/.test(input);
}
function option(value) {
  if (!value || typeof value !== 'object') return null;
  const label = text(value.label, 60), id = text(value.value, 100);
  return label && id ? { label, value: id } : null;
}
function interaction(value) {
  if (!value || typeof value !== 'object' || !['clarify', 'draft', 'answer', 'error'].includes(value.kind)) return null;
  const result = { kind: value.kind };
  if (INTENTS.has(value.intent)) result.intent = value.intent;
  if (SLOTS.has(value.slot)) result.slot = value.slot;
  if (Array.isArray(value.options)) result.options = value.options.map(option).filter(Boolean).slice(0, 6);
  if (value.selectedOption) result.selectedOption = text(value.selectedOption, 100);
  if (Number.isSafeInteger(value.attempt)) result.attempt = Math.max(0, Math.min(3, value.attempt));
  if (value.manualKind === 'log' || value.manualKind === 'cost') result.manualKind = value.manualKind;
  if (value.seasonId) result.seasonId = text(value.seasonId, 100);
  if (value.draft && typeof value.draft === 'object') {
    const draft = {};
    ['seasonId', 'date', 'dir', 'cat', 'sub'].forEach(key => { if (typeof value.draft[key] === 'string') draft[key] = text(value.draft[key], 100); });
    if (Array.isArray(value.draft.ops)) draft.ops = value.draft.ops.map(item => text(item, 20)).filter(Boolean).slice(0, 5);
    if (Number.isFinite(value.draft.amount) && value.draft.amount > 0) draft.amount = Math.round(value.draft.amount * 100) / 100;
    result.draft = draft;
  }
  return result;
}

function route(event) {
  const input = String(event && event.message || '');
  if (requiresAuthorizationReview(input)) return 'orchestrator';
  const pending = interaction(event && event.pendingInteraction);
  if (pending && pending.intent) return pending.intent === 'log_create' ? 'logger' : 'bookkeeper';
  if (/批量收获|(?:收获|产量).*(?:不记|不登记|不新增).*(?:收入|售粮)|(?:不记|不登记).*(?:收入|售粮).*收获/.test(input)) return 'agronomist';
  if (/记忆|记住|忘掉/.test(input)) return 'agronomist';
  if (/原农事|农事编号|(?:农事|日志).*(?:文字|备注|修改|更正|删除)|原待办|待办编号/.test(input)) return 'logger';
  if (/(?:删除|恢复|移入回收站|彻底删除).*(?:种植季|原季)|(?:种植季|原季).*(?:删除|恢复|回收站)/.test(input)) return 'agronomist';
  if (/预算|资金账户|账户余额|资产负债|周期规则|周期账|期次|库存联动|键盘偏好/.test(input)) return 'bookkeeper';
  if (/售粮|卖粮/.test(input)) return 'bookkeeper';
  if (/开(?:一|下一)?季|新建种植季|开种植季|改.*(?:品种|播量|播种日期)|(?:品种|播量|播种日期).*改|校准|登记.*收获|地图|定位|(?:新建|删除|修改).*地块/.test(input)) return 'agronomist';
  if (/(?:查|看|汇总|总览|统计|多少).*(?:账本|账目|收支)|(?:账本|账目|收支).*(?:查|看|汇总|总览|统计|多少)/.test(input)) return 'bookkeeper';
  const work = /干了活|农活|打药|施肥|上肥|浇地|浇水|除草|播种|收获|巡田|记一笔活/.test(input);
  const money = /花了|花销|买了|支出|付款|收款|收入|卖粮|卖了|欠款|赊|账户|余额|库存|预算|记账|一笔账|周期|期次|地租|结款|销账|回收站/.test(input);
  const agri = /接下来.*该干啥|能不能打|能不能浇|生育期|病虫害|西红柿|小麦|玉米|地块|整块地|定位|亩|天气|气温|雨量|降雨|风速|种植季|品种|播种|收获|记忆|记住|忘掉|参谋/.test(input);
  if (work && !/登记.*收获|总产量|收获日/.test(input)) return 'logger';
  if (money && !agri) return 'bookkeeper';
  if (agri && !money) return 'agronomist';
  return 'orchestrator';
}

function shiftDay(today, amount) {
  const date = new Date(String(today) + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}
function dateOf(input, today, draft) {
  if (draft && /^\d{4}-\d{2}-\d{2}$/.test(draft.date || '')) return draft.date;
  if (/昨天/.test(input)) return shiftDay(today, -1);
  if (/前天/.test(input)) return shiftDay(today, -2);
  return today;
}
function operations(input) {
  const normalized = OPS.map(name => input.includes(name) ? name === '上肥' ? '施肥' : name === '浇水' ? '浇地' : name : '').filter(Boolean);
  return normalized.filter((name, index) => normalized.indexOf(name) === index).slice(0, 5);
}
function amountOf(input, allowBare) {
  const source = String(input || '');
  const match = source.match(/(\d+(?:\.\d{1,2})?)\s*(?:元|块|￥|¥)/) || source.match(/(?:花了|付了|付款|收款|收入|支出|买了|卖了)\D{0,8}(\d+(?:\.\d{1,2})?)/) || (allowBare ? source.match(/^\s*(?:￥|¥)?\s*(\d+(?:\.\d{1,2})?)\s*$/) : null);
  return match ? +match[1] : 0;
}
function categoryOf(input, dir) {
  if (dir === 'in') return { cat: /卖粮|粮食|小麦|玉米/.test(input) ? 'grain' : 'inother', sub: /卖粮|粮食|小麦|玉米/.test(input) ? '卖粮' : '其他' };
  if (/化肥|农药|种子|农资|尿素/.test(input)) return { cat: 'agri', sub: (input.match(/化肥|农药|种子|尿素/) || ['农资'])[0] };
  if (/雇工|人工|工钱/.test(input)) return { cat: 'labor', sub: '雇工' };
  if (/机械|机耕|收割机|耕地/.test(input)) return { cat: 'mach', sub: '机械作业' };
  if (/运输|运费|车费/.test(input)) return { cat: 'trans', sub: '运输' };
  return { cat: 'agri', sub: '其他' };
}
function clarify(intent, slot, draft, options, attempt, message) {
  return { kind: 'clarify', intent, slot, draft, options: options || [], attempt: attempt || 0, ...(message ? {} : {}) };
}
function failed(intent, draft, manualKind) {
  return { kind: 'error', intent, draft, manualKind, attempt: 2 };
}
function initialIntent(input) {
  if (/卖粮|收款|收入|卖了/.test(input)) return 'cost_in_create';
  if (/干了活|农活|打药|施肥|上肥|浇地|浇水|除草|播种|收获|巡田|记一笔活/.test(input)) return 'log_create';
  if (/花了|花销|买了|支出|付款|化肥|农药|农资|雇工|工钱|运费|记账|一笔账/.test(input)) return 'cost_create';
  return '';
}
function userSelected(pending, input) {
  const selected = pending && pending.selectedOption || input;
  const found = (pending && pending.options || []).find(item => item.value === selected || item.label === selected);
  return found ? found.value : text(selected, 100);
}

async function attempt(event, openid, impl, today) {
  if (requiresAuthorizationReview(String(event.message || ''))) return null;
  const input = text(event.message, 800);
  if (!input || event.image) return null;
  const pending = interaction(event.pendingInteraction);
  if (!pending && /拟|未付|赊|删除|删掉|去掉|修改|编辑|改成|改为|改到|完成|重开|放回|不做|恢复|回收站|彻底|清空|忘掉|移出|结清|销账|库存|预算|周期|账户|模板|期初|出库|入库|暂停|开启|补记|纠正|更正|校准|释放|登记.*收获|查|多少|汇总|余额|欠款|统计|报表|分析/.test(input)) return null;
  const generic = /^(?:今天)?(?:干了活[，,。]?)?(?:帮我)?记一笔(?:账|活)?[。！!]?$/.test(input) || /帮我记/.test(input) && !initialIntent(input);
  let intent = pending && pending.intent || initialIntent(input);
  if (!intent && !generic) return null;
  const draft = Object.assign({}, pending && pending.draft || {});
  let selected = pending ? userSelected(pending, input) : '';
  if (pending && pending.slot === 'kind') {
    if (/农活|打药|施肥|浇地|浇水/.test(selected)) intent = 'log_create';
    else if (/收入|卖粮|收款/.test(selected)) intent = 'cost_in_create';
    else if (/支出|花钱|费用/.test(selected)) intent = 'cost_create';
  }
  if (!intent) {
    return { ok: true, reply: '这笔要记成农活、支出，还是收入？', interaction: clarify('', 'kind', draft, [{ label: '记农活', value: 'log' }, { label: '记支出', value: 'out' }, { label: '记收入', value: 'in' }], (pending && pending.attempt || 0) + 1), intent: 'unknown', route: 'deterministic', modelCalls: 0 };
  }
  const dir = intent === 'cost_in_create' ? 'in' : 'out';
  draft.dir = dir;
  draft.date = dateOf(input, today, draft);
  if (intent === 'log_create' && (!pending || pending.slot !== 'season')) {
    const ops = operations(input);
    if (ops.length) draft.ops = ops;
    else if (pending && pending.slot === 'operation' && !/^其他$/.test(input) && input.length <= 30) draft.ops = [input];
  }
  if (intent !== 'log_create') {
    const amount = amountOf(input, !!(pending && pending.slot === 'amount'));
    if (amount > 0 && (!pending || ['amount', 'category', 'kind'].includes(pending.slot))) draft.amount = amount;
    const category = categoryOf(input, dir);
    if (!draft.cat || category.cat !== 'agri' || draft.sub === '其他') Object.assign(draft, category);
    if (pending && pending.slot === 'category') {
      const categories = { 农资: 'agri', 机械: 'mach', 运输: 'trans', 雇工: 'labor', 其他: 'agri' };
      const label = (pending.options || []).find(item => item.value === selected || item.label === selected);
      if (label) { draft.cat = categories[label.label] || 'agri'; draft.sub = label.label; }
    }
  }

  const queried = await impl(openid, 'query_seasons', {}, []);
  const seasons = Array.isArray(queried) ? queried : queried && queried.records;
  if (!Array.isArray(seasons)) return null;
  const context = event.context || {};
  const explicitlyScoped = !!(context.currentSeasonId || context.seasonId || context.plotId);
  const candidates = seasons.filter(season => explicitlyScoped || season.status === 'growing');
  let season = candidates.find(item => item.seasonId === draft.seasonId);
  if (!season && pending && pending.slot === 'season') season = candidates.find(item => item.seasonId === selected || (item.plot + ' · ' + item.area + '亩') === selected);
  if (!season) season = candidates.find(item => input.includes(item.seasonId) || item.plot && input.includes(item.plot));
  if (!season && candidates.length === 1) season = candidates[0];
  if (!season && candidates.length) {
    const options = candidates.slice(0, 6).map(item => ({ label: item.plot + ' · ' + item.area + '亩', value: item.seasonId }));
    const attemptNo = (pending && pending.attempt || 0) + 1;
    if (attemptNo > 2) return { ok: true, reply: '还是没核准是哪块地。你可以点下方手动填写，记录不会自动保存。', interaction: failed(intent, draft, intent === 'log_create' ? 'log' : 'cost'), intent, route: 'deterministic', modelCalls: 0 };
    return { ok: true, reply: '这笔记在哪块地？', interaction: clarify(intent, 'season', draft, options, attemptNo), intent, route: 'deterministic', modelCalls: 0 };
  }
  if (!season) return null;
  draft.seasonId = season.seasonId;

  if (intent === 'log_create' && !(draft.ops || []).length) {
    const options = ['打药', '施肥', '浇地', '除草'].map(name => ({ label: name, value: name }));
    const attemptNo = (pending && pending.attempt || 0) + 1;
    if (attemptNo > 2) return { ok: true, reply: '还是没听清具体农活。你可以点下方手动记，已有信息不会自动保存。', interaction: failed(intent, draft, 'log'), intent, route: 'deterministic', modelCalls: 0 };
    return { ok: true, reply: '今天主要干了啥？', interaction: clarify(intent, 'operation', draft, options, attemptNo), intent, route: 'deterministic', modelCalls: 0 };
  }
  if (intent !== 'log_create' && !(draft.amount > 0)) {
    const attemptNo = (pending && pending.attempt || 0) + 1;
    if (attemptNo > 2) return { ok: true, reply: '还是没核准金额。你可以点下方手动记，已有信息不会自动保存。', interaction: failed(intent, draft, 'cost'), intent, route: 'deterministic', modelCalls: 0 };
    return { ok: true, reply: dir === 'in' ? '收了多少钱？' : '花了多少钱？', interaction: clarify(intent, 'amount', draft, [], attemptNo), intent, route: 'deterministic', modelCalls: 0 };
  }

  const drafts = [];
  const wantsCost = intent !== 'log_create';
  const combined = intent === 'log_create' && /花了|费用|买了|付款/.test(input) && amountOf(input) > 0;
  if (combined) {
    const category = categoryOf(input, 'out');
    const result = await impl(openid, 'draft_log_cost', { seasonId: season.seasonId, date: draft.date, ops: draft.ops, cat: category.cat, sub: category.sub, amount: amountOf(input), settlement: { state: 'unknown' } }, drafts);
    if (result.error) return null;
  } else if (wantsCost) {
    const result = await impl(openid, 'draft_cost', { seasonIds: [season.seasonId], dir, cat: draft.cat, sub: draft.sub, amount: draft.amount, mode: 'fixed', date: draft.date, settlement: { state: 'unknown' } }, drafts);
    if (result.error) return null;
  } else {
    const result = await impl(openid, 'draft_log', { seasonIds: [season.seasonId], date: draft.date, ops: draft.ops, text: '', stockChoice: 'recordOnly' }, drafts);
    if (result.error) return null;
  }
  return {
    ok: true,
    reply: combined ? '农活和费用已经按' + season.plot + '、' + draft.date + '拟好，核对后你点头才记上。' : wantsCost ? '这笔账已经按' + season.plot + '、' + draft.date + '拟好，核对后你点头才记上。' : '这次农活已经按' + season.plot + '、' + draft.date + '拟好，核对后你点头才记上。',
    actions: drafts,
    interaction: { kind: 'draft', intent, draft },
    intent,
    route: 'deterministic',
    modelCalls: 0
  };
}

module.exports = { route, attempt, interaction, operations, amountOf, categoryOf, requiresAuthorizationReview };

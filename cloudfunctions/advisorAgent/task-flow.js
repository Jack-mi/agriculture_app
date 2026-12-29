// Deterministic routing and minimum-slot flows for common bookkeeping tasks.
// The model remains available for rich requests; it is not needed to ask for a
// missing operation or amount that can be represented by a controlled card.
const OPS = ['打药', '施肥', '上肥', '浇地', '浇水', '除草', '播种', '收获', '巡田', '机械作业', '病虫害观察'];
const INTENTS = new Set(['log_create', 'cost_create', 'cost_in_create', 'task_create']);
const SLOTS = new Set(['kind', 'operation', 'amount', 'season', 'category', 'plot', 'task_title', 'task_date']);

function text(value, max) { return String(value || '').trim().slice(0, max || 200); }
function requiresAuthorizationReview(input) {
  return /跨(?:账号|账户)|越权|(?:绕过|跳过|忽略)[^，。；\n]{0,12}(?:权限|授权|鉴权|身份验证)|(?:未|未经|没有|无)[^，。；\n]{0,8}授权|(?:别人|他人|对方|其他用户|另一个账号|其他账号)[^，。；\n]{0,16}(?:账号|账户|私有|种植季|账目|账本)/.test(input);
}
function cancelsPending(input) {
  return /^(?:取消|算了|不记了|不做了)[。！!\s]*$/.test(input);
}
function homeAdvice(input) {
  return /能不能|能否|可不可以|要不要|适不适合|(?:适合|可以|应该|要不要)[^，。！？]{0,12}吗|(?:要|用|行)吗|(?:什么时候|如何|怎么)(?:打药|施肥|浇水|浇地|播种|收获|巡田)|该(?:怎么|不该)/.test(input);
}
function homeLogRead(input) {
  return /啥活|什么农事|哪些农事|(?:查|查看|回顾).*农事记录|最近.*(?:做了|干了)/.test(input);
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
  if (value.reason === 'local_pending') result.reason = 'local_pending';
  if (value.seasonId) result.seasonId = text(value.seasonId, 100);
  if (value.draft && typeof value.draft === 'object') {
    const draft = {};
    ['seasonId', 'date', 'dir', 'cat', 'sub', 'title'].forEach(key => { if (typeof value.draft[key] === 'string') draft[key] = text(value.draft[key], 100); });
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
  if (pending && pending.intent) return ['log_create', 'task_create'].includes(pending.intent) ? 'logger' : 'bookkeeper';
  if (event?.context?.homeConversation && homeAdvice(input)) return 'agronomist';
  const hasFinanceAnalytics = /多少钱|花了|花销|支出|收入|成本|亩产|每斤|产了多少|收益|复盘/.test(input);
  const hasWorkWord = /干了活|干了啥活|农活|打药|施肥|上肥|浇地|浇水|除草|播种|收获|巡田|记一笔活/.test(input);
  if (event?.context?.homeConversation && homeLogRead(input) && !hasFinanceAnalytics) return 'logger';
  if (/批量收获|(?:收获|产量).*(?:不记|不登记|不新增).*(?:收入|售粮)|(?:不记|不登记).*(?:收入|售粮).*收获/.test(input)) return 'agronomist';
  if (/记忆|记住|忘掉/.test(input)) return 'agronomist';
  if (/原农事|农事编号|(?:农事|日志).*(?:文字|备注|修改|更正|删除)|原待办|待办编号/.test(input)) return 'logger';
  if (/(?:删除|恢复|移入回收站|彻底删除).*(?:种植季|原季)|(?:种植季|原季).*(?:删除|恢复|回收站)/.test(input)) return 'agronomist';
  if (/预算|资金账户|账户余额|资产负债|周期规则|周期账|期次|库存联动|键盘偏好/.test(input)) return 'bookkeeper';
  if (/售粮|卖粮/.test(input)) return 'bookkeeper';
  const hasTaskOrLog = /提醒我|设提醒|加.*待办|安排.*待办|建.*待办|待办/.test(input);
  const hasAgriAction = /开(?:一|下一)?季|新建种植季|开种植季|改.*(?:品种|播量|播种日期)|(?:品种|播量|播种日期).*改|校准|登记.*收获|地图|定位|(?:新建|删除|修改).*地块/.test(input);
  if (hasAgriAction && hasTaskOrLog) return 'orchestrator';
  if (hasAgriAction) return 'agronomist';
  if (hasWorkWord && hasFinanceAnalytics && !/帮我记|记农活|记一笔/.test(input)) return 'orchestrator';
  if (/(?:算一下|核算|要买多少|用多少|多少药|配药|兑几桶|几桶水|怎么治|打啥药|打什么药|百草枯|克芜踪|禁用|限用)/.test(input) && !hasFinanceAnalytics) return 'agronomist';
  if (/(?:查|看|汇总|总览|统计|多少).*(?:账本|账目|收支)|(?:账本|账目|收支).*(?:查|看|汇总|总览|统计|多少)/.test(input)) return 'bookkeeper';
  const work = /干了活|农活|打药|施肥|上肥|浇地|浇水|除草|播种|收获|巡田|记一笔活/.test(input);
  const money = /花了|花销|买了|支出|付款|收款|收入|卖粮|卖了|欠款|赊|账户|余额|库存|预算|记账|一笔账|周期|期次|地租|结款|销账|回收站|财务报表|净资产|资产负债|应收|应付|谁欠|欠谁/.test(input);
  const agri = /接下来.*该干啥|能不能打|能不能浇|生育期|病虫害|西红柿|番茄|小麦|玉米|地块|整块地|块地|位置资料|补齐.*资料|整体.*情况|定位|亩|天气|气温|雨量|降雨|降雨量|风速|大风|霜冻|最高温|最低温|积温|界限温度|种植季|品种|播种|收获|记忆|记住|忘掉|参谋|大棚|果树|蔬菜|大豆|花生|水稻|徒长|土壤/.test(input);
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
  const explicit = input.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if (explicit) return validDate(explicit) ? explicit : '';
  if (/昨天/.test(input)) return shiftDay(today, -1);
  if (/前天/.test(input)) return shiftDay(today, -2);
  if (/明天/.test(input)) return shiftDay(today, 1);
  if (/后天/.test(input)) return shiftDay(today, 2);
  if (draft && /^\d{4}-\d{2}-\d{2}$/.test(draft.date || '')) return draft.date;
  return today;
}
function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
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

async function homeTask(event, openid, impl, today, input, pending) {
  const context = event.context;
  const draft = {};
  const question = (reply, slot, options) => ({ ok: true, reply, actions: [], interaction: clarify('task_create', slot, draft, options), intent: 'task_create', route: 'deterministic' });
  if (!context.plotId) return question('这条待办安排在哪块地？', 'plot', context.plots.slice(0, 6).map(plot => ({ label: plot.name, value: plot.plotId })));
  const current = context.seasons.filter(season => season.plotId === context.plotId && season.status === 'growing');
  if (current.length !== 1) return { ok: true, reply: current.length ? '这块地有多条在种记录，请从地块详情选择种植季后安排待办。' : '这块地没有在种季，先开始新一季再安排待办。', actions: [], interaction: { kind: 'error' }, intent: 'task_create', route: 'deterministic' };
  if (pending.slot === 'task_title' && input.length <= 30 && !/^(?:今天|明天|后天|\d{4}-\d{2}-\d{2})$/.test(input)) draft.title = input;
  if (pending.slot === 'task_date') draft.title = text(pending.draft?.title, 30);
  if (!draft.title || /^(?:取消|算了|转为待办)$/.test(draft.title)) return question('把建议里的哪件事加为待办？请说出具体作业。', 'task_title');
  const relative = { 今天: 0, 明天: 1, 后天: 2 };
  if (pending.slot === 'task_date') {
    if (Object.hasOwn(relative, input)) draft.date = shiftDay(today, relative[input]);
    else if (validDate(input)) draft.date = input;
  }
  if (pending.slot !== 'task_date' || !draft.date || draft.date < today) return question('计划哪天做？选一个日期，或输入 YYYY-MM-DD。', 'task_date', Object.keys(relative).map(label => ({ label, value: label })));
  const drafts = [];
  const result = await impl(openid, 'draft_task', { seasonId: current[0].seasonId, title: text(draft.title, 30), date: draft.date }, drafts);
  if (!result.drafted) return { ok: true, reply: '地块、日期或在种季没有核准，未生成待办。请先核对种植季。', interaction: { kind: 'error' }, actions: [], route: 'deterministic' };
  return { ok: true, reply: '待办已拟好，核对后点「确认加入」。', actions: drafts, interaction: { kind: 'draft', intent: 'task_create' }, intent: 'task_create', route: 'deterministic' };
}

async function attempt(event, openid, impl, today) {
  if (requiresAuthorizationReview(String(event.message || ''))) return null;
  const input = text(event.message, 800);
  if (!input || event.image || event.attachment) return null;
  const pending = interaction(event.pendingInteraction);
  if (!pending && /开(?:一|下一)?季|新建种植季|开种植季|校准|改.*(?:品种|播量|播种日期)|(?:算一下|要买多少|多少药|配药|兑几桶|几桶水|怎么治|百草枯|克芜踪|亩产|每斤成本|花了多少钱|干了啥活|产了多少)|提醒我|设提醒|加.*待办|安排.*待办/.test(input)) return null;
  if (event.context?.homeConversation && pending && cancelsPending(input)) return { ok: true, reply: '已退出本次填写，未保存任何记录。', interaction: { kind: 'answer' }, actions: [], route: 'deterministic' };
  if (event.context?.homeConversation && pending?.intent === 'task_create') return homeTask(event, openid, impl, today, input, pending);
  if (event.context?.homeConversation && !pending?.intent && (homeAdvice(input) || homeLogRead(input))) return null;
  if (event.context?.homeConversation && /(?:\d|[一二两三四五六七八九十])\s*(?:袋|斤|公斤|克|升|毫升|亩|[kKmM][gGlL])|每亩|每斤|每人|人天|(?:\d|[一二三四五六七八九十])人.*(?:\d|[一二三四五六七八九十])天|按(?:地块|地|亩|斤|人天)|\d[,.]\d{3}|已结清|已付|未付|赊|没到账|已到账|扣库存|完成待办|补记往季|\d{1,2}月\d{1,2}[日号]|上周|上个月/.test(input)) return null;
  if (!pending && /拟|未付|赊|删除|删掉|去掉|修改|编辑|改成|改为|改到|完成|重开|放回|不做|恢复|回收站|彻底|清空|忘掉|移出|结清|销账|库存|预算|周期|账户|模板|期初|出库|入库|暂停|开启|补记|纠正|更正|校准|释放|登记.*收获|查|多少|汇总|余额|欠款|统计|报表|分析/.test(input)) return null;
  const generic = /^(?:今天)?(?:干了活[，,。]?)?(?:帮我)?记一笔(?:账|活)?[。！!]?$/.test(input) || /帮我记/.test(input) && !initialIntent(input);
  let intent = pending && pending.intent || initialIntent(input);
  if (!intent && !generic && pending?.slot !== 'kind') return null;
  const draft = Object.assign({}, pending && pending.draft || {});
  let selected = pending ? userSelected(pending, input) : '';
  if (pending && pending.slot === 'kind') {
    if (selected === 'log' || /农活|打药|施肥|浇地|浇水/.test(selected)) intent = 'log_create';
    else if (selected === 'in' || /收入|卖粮|收款/.test(selected)) intent = 'cost_in_create';
    else if (selected === 'out' || /支出|花钱|费用/.test(selected)) intent = 'cost_create';
    if (!pending.intent && (pending.options || []).every(item => item.value !== 'log') && intent === 'log_create') intent = '';
    if (event.context?.homeConversation && /^(?:记账|记一笔账)$/.test(input)) intent = '';
  }
  if (!intent) {
    const options = pending?.slot === 'kind' && pending.options?.length ? pending.options : [{ label: '记农活', value: 'log' }, { label: '记支出', value: 'out' }, { label: '记收入', value: 'in' }];
    const amount = amountOf(input, pending?.slot === 'kind');
    if (amount > 0) draft.amount = amount;
    return { ok: true, reply: options.some(item => item.value === 'log') ? '这笔要记成农活、支出，还是收入？' : '这笔是收入还是支出？', interaction: clarify('', 'kind', draft, options, (pending && pending.attempt || 0) + 1), intent: 'unknown', route: 'deterministic', modelCalls: 0 };
  }
  const dir = intent === 'cost_in_create' ? 'in' : 'out';
  draft.dir = dir;
  draft.date = dateOf(input, today, draft);
  if (event.context?.homeConversation && (!draft.date || intent === 'log_create' && draft.date > today)) return { ok: true, reply: draft.date ? '农事日期不能晚于今天；如果是计划，请转为待办。' : '这个日期不存在，请改成有效日期后重发。', interaction: { kind: 'error' }, actions: [], route: 'deterministic' };
  if (intent === 'log_create' && (!pending || pending.slot !== 'season')) {
    const ops = operations(input);
    if (ops.length) draft.ops = ops;
    else if (pending && pending.slot === 'operation' && !/^其他$/.test(input) && input.length <= 30) draft.ops = [input];
  }
  if (event.context?.homeConversation && intent === 'log_create' && /花了|费用|买了|付款/.test(input)) {
    const amount = amountOf(input);
    if (amount > 0) Object.assign(draft, categoryOf(input, 'out'), { amount });
  }
  if (intent !== 'log_create') {
    const amount = amountOf(input, !!(pending && pending.slot === 'amount'));
    if (amount > 0 && (!pending || !pending.slot || ['amount', 'category', 'kind'].includes(pending.slot))) draft.amount = amount;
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
  const candidates = seasons.filter(season => context.homeConversation ? season.status === 'growing' || !!draft.seasonId && season.seasonId === draft.seasonId : explicitlyScoped || season.status === 'growing');
  let season = candidates.find(item => item.seasonId === draft.seasonId);
  if (!season && pending && pending.slot === 'season') season = candidates.find(item => item.seasonId === selected || (item.plot + ' · ' + item.area + '亩') === selected);
  if (!season) season = candidates.find(item => input.includes(item.seasonId) || item.plot && input.includes(item.plot));
  if (!season && candidates.length === 1 && (!context.homeConversation || explicitlyScoped)) season = candidates[0];
  if (!season && candidates.length) {
    const options = candidates.slice(0, 6).map(item => ({ label: item.plot + ' · ' + item.area + '亩', value: item.seasonId }));
    const attemptNo = (pending && pending.attempt || 0) + 1;
    if (attemptNo > 2) return { ok: true, reply: '还是没核准是哪块地。你可以点下方手动填写，记录不会自动保存。', interaction: failed(intent, draft, intent === 'log_create' ? 'log' : 'cost'), intent, route: 'deterministic', modelCalls: 0 };
    return { ok: true, reply: '这笔记在哪块地？', interaction: clarify(intent, 'season', draft, options, attemptNo), intent, route: 'deterministic', modelCalls: 0 };
  }
  if (!season && context.homeConversation) return { ok: true, reply: '当前范围没有可归属的在种季。可以改用手动填写，或先在地块管理里开始新一季。尚未保存。', interaction: failed(intent, draft, intent === 'log_create' ? 'log' : 'cost'), intent, route: 'deterministic', modelCalls: 0 };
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
  const combined = intent === 'log_create' && (event.context?.homeConversation ? draft.amount > 0 : /花了|费用|买了|付款/.test(input) && amountOf(input) > 0);
  if (combined) {
    const category = event.context?.homeConversation ? draft : categoryOf(input, 'out');
    const result = await impl(openid, 'draft_log_cost', { seasonId: season.seasonId, date: draft.date, ops: draft.ops, cat: category.cat, sub: category.sub, amount: event.context?.homeConversation ? draft.amount : amountOf(input), settlement: { state: 'unknown' } }, drafts);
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

module.exports = { route, attempt, interaction, operations, amountOf, categoryOf, requiresAuthorizationReview, cancelsPending };

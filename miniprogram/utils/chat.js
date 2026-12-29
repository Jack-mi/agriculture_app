// 跟参谋说 · 对话引擎（纯大模型，无本地规则）
// 链路：chat.ask → advisorAgent 云函数（DeepSeek tool-calling 多智能体）→ 动作草稿 → fromLLM 白名单转确认卡 → 农户确认 → execute 写数据
// AI 永远不直接改数据：所有写操作只发生在 execute(card)
const U = require('./util.js');
const C = require('./const.js');
const store = require('./store.js');
const growth = require('./growth.js');
const advisor = require('./advisor.js');
const pesticide = require('./pesticide.js');
const weather = require('./weather.js');
const { parseTrace } = require('./trace.js');
const offlineAdvisor = require('./offline-advisor.js');
const chatlog = require('./chatlog.js');
const activity = require('./activity.js');
const auth = require('./auth.js');
const domain = require('./business-domain.js');

const ACTIONS = ['plot.create', 'plot.update', 'plot.remove', 'plot.locate', 'season.create', 'season.harvest', 'season.remove', 'season.variety', 'season.update', 'task.create', 'task.update', 'task.dismiss', 'task.complete', 'log.create', 'log.update', 'log.remove', 'cost.create', 'cost.update', 'cost.remove', 'debt.settle', 'recurring.create', 'stock.adjust', 'tag.cost', 'tag.income', 'tag.log', 'weather.set', 'stage.calibrate', 'memory.add', 'memory.remove'];
ACTIONS.push(...Object.keys(domain.AI_COMMAND_SCHEMAS));

// ---------- 上下文 ----------
// ctx: { taskId?, seasonId? } → 解析出 task / season / plot
function resolveCtx(ctx) {
  ctx = ctx || {};
  const task = ctx.taskId ? store.tasks.get(ctx.taskId) : null;
  const seasonId = (task && task.seasonId) || ctx.seasonId || '';
  const season = seasonId ? store.seasons.get(seasonId) : null;
  const plot = season ? store.plots.get(season.plotId) : ctx.plotId ? store.plots.get(ctx.plotId) : null;
  return { task, season, plot };
}
function plotName(season) { const p = store.plots.get(season.plotId) || {}; return p.name || ''; }

let seq = 0;
function cid() { seq += 1; return 'card_' + Date.now().toString(36) + '_' + seq; }

// 操作类型识别（仅用于任务卡片展示与天气提醒，不参与理解）
const OP_WORDS = [
  ['打药', /打药|喷药|飞防|防治/],
  ['机械作业', /机械|无人机|机收|旋耕|犁地/],
  ['施肥', /施肥|追肥|撒肥/],
  ['浇水', /浇水|灌溉|浇地/],
  ['除草', /除草|打草|化除/],
  ['播种', /播种|下种|补种/],
  ['收获', /收获|收割|抢收/],
  ['巡田', /巡田|查苗/]
];
function matchOps(text) {
  const t = String(text || '');
  return OP_WORDS.filter(([, re]) => re.test(t)).map(([n]) => n);
}

// ---------- 卡片构造（确认卡全部走这里） ----------
function cardTaskCreate(season, title, date, opts) {
  opts = opts || {};
  const d = date || U.addDays(U.today(), 1);
  const ops = matchOps(title);
  const rows = ['日期 ' + advisor.md(d) + ' · 来源：' + (opts.source === 'advice' ? '参谋建议' : '你说的')];
  const fc = advisor.forecastOf(season.plotId).find(f => f.date === d);
  let warn = '';
  if (fc && fc.p >= 2 && ops.some(o => ['打药', '除草', '施肥'].indexOf(o) >= 0)) warn = advisor.md(d) + ' 预报有雨（' + fc.p + 'mm），打药后 6 小时内下雨要补喷，可以提前一天';
  const next = advisor.forecastOf(season.plotId).find(f => f.date === U.addDays(d, 1));
  if (!warn && next && next.p >= 2 && ops.some(o => ['打药', '除草'].indexOf(o) >= 0)) warn = advisor.md(next.date) + ' 预报有小雨，' + advisor.md(d) + ' 上午打比较稳妥';
  return { id: cid(), type: 'task.create', tag: opts.source === 'advice' ? '建议' : '新任务', tagCls: 'org', title: plotName(season) + ' · ' + title, rows: rows.concat(opts.rows || []), warn, ok: opts.source === 'advice' ? '加成任务' : '加上',
    payload: { seasonId: season.id, title, dueStart: d, dueEnd: opts.dueEnd || d, ops, source: opts.source || 'user', why: opts.why || [], steps: opts.steps || [], ref: opts.ref || '', matType: opts.matType || '', target: opts.target || '', key: opts.key || '' } };
}
function cardTaskUpdate(task, date, extra) {
  const oldTxt = advisor.dueText(task);
  return { id: cid(), type: 'task.update', tag: '改任务', tagCls: 'red', title: task.title,
    rows: [{ old: oldTxt, now: advisor.md(date) }].concat(extra || []), ok: '确认',
    payload: { taskId: task.id, dueStart: date, dueEnd: date } };
}
function cardTaskDismiss(task, reason, remember) {
  return { id: cid(), type: 'task.dismiss', tag: '不做了', tagCls: 'gry', title: task.title,
    rows: [reason ? '原因：' + reason : '从待办里去掉', remember ? '以后这块地不再推这类任务' : ''].filter(Boolean), ok: '确认去掉',
    payload: { taskId: task.id, reason: reason || '', remember: !!remember } };
}
function cardLog(seasons, draft, taskId) {
  const date = draft.date || U.today();
  const areaTxt = seasons.map(s => { const p = store.plots.get(s.plotId) || {}; return p.name + (p.area ? ' ' + p.area + '亩' : ''); }).join(' · ');
  const mats = (draft.materials || []).map(m => (m.type === '农药' ? '农药：' : m.type === '化肥' ? '肥料：' : '') + m.name + ' ' + (m.rate ? m.rate + ' ' + (m.unit || '') : '? ' + (m.unit || '/亩')));
  const rows = [areaTxt];
  const detail = [draft.machine ? '机械：' + draft.machine : '', mats.join('、')].filter(Boolean).join(' · ');
  if (detail) rows.push(detail);
  if (draft.text) rows.push('「' + draft.text.slice(0, 40) + '」');
  const warn = (draft.materials || []).map(m => m.type === '农药' ? pesticide.check(seasons[0].crop, m.name, m.rate, m.unit) : null).filter(c => c && c.level === 'warn').map(c => c.msg)[0] || '';
  if (taskId) { const t = store.tasks.get(taskId); if (t) rows.push('保存后「' + t.title + '」完成'); }
  return { id: cid(), type: 'log.create', tag: '记事', tagCls: 'blu', title: advisor.md(date) + ' · ' + ((draft.ops || []).join(' · ') || '记事'), rows, warn, ok: '记上',
    payload: { seasonIds: seasons.map(s => s.id), date, phase: draft.phase || 'inSeason', ops: draft.ops || [], text: draft.text || '', machine: draft.machine || '', materials: draft.materials || [], stockChoice: draft.stockChoice || 'recordOnly', areaMu: draft.areaMu || '', taskId: taskId || '' } };
}
function cardCost(seasons, money, draft) {
  const date = draft.date || U.today();
  const ids = seasons.map(s => s.id);
  const dir = draft.dir === 'in' ? 'in' : 'out';
  const plotExpense = dir === 'out' && draft.allocationMode !== 'season' && Array.isArray(draft.plotIds) && draft.plotIds.length > 0;
  const sub = draft.sub || (dir === 'in' ? C.catOf(draft.cat).name : '其他');
  let total = money.amount || 0, calc = null;
  let formula = '';
  if (money.mode === 'perMu' || money.mode === 'perMuPrice') {
    const mu = money.mu > 0 ? money.mu : plotExpense ? store.costs.plotAreaOf(draft.plotIds) : store.costs.areaOf(ids);
    total = Math.round(money.unitPrice * mu * 100) / 100;
    calc = { mode: money.mode, unitPrice: money.unitPrice, mu };
    formula = '¥' + U.money(calc.unitPrice) + '/亩 × ' + mu + '亩 = ¥' + U.money(total);
  } else if (money.mode === 'perDay') {
    total = Math.round(money.unitPrice * money.people * 100) / 100;
    calc = { mode: 'perDay', unitPrice: money.unitPrice, people: money.people };
    formula = money.people + '人 × ¥' + U.money(money.unitPrice) + ' = ¥' + U.money(total);
  } else if (money.mode === 'perJin') {
    total = Math.round(money.unitPrice * money.qty * 100) / 100;
    calc = { mode: 'perJin', unitPrice: money.unitPrice, qty: money.qty };
    formula = '¥' + U.money(money.unitPrice) + '/斤 × ' + money.qty + '斤 = ¥' + U.money(total);
  }
  if (calc) total = domain.calculatedCents(calc) / 100;
  const allocs = plotExpense ? store.costs.allocByPlotArea(total, draft.plotIds) : ids.length > 1 ? store.costs.allocByArea(total, ids) : [{ seasonId: ids[0], amount: total }];
  const rows = [(dir === 'in' ? '＋' : '') + (formula || '¥' + U.money(total))];
  if (allocs.length > 1) rows.push('按亩均摊：' + allocs.map(a => (plotExpense ? (store.plots.get(a.plotId) || {}).name : plotName(store.seasons.get(a.seasonId))).slice(0, 4) + ' ¥' + U.money(a.amount)).join(' · '));
  // 账户：模型可能给名称（微信/现金），也可能给 key，统一落到 key
  let account = '';
  if (draft.account) {
    const hit = store.accounts.items().find(a => a.key === draft.account || a.name === draft.account);
    account = hit ? hit.key : '';
    if (account) rows.push('进「' + store.accounts.name(account) + '」');
  }
  let debt = null;
  if (draft.debt && draft.debt.party) {
    debt = { party: draft.debt.party, dueDate: draft.debt.dueDate || '', settled: false, paidAmount: 0 };
    rows.push('挂' + (dir === 'in' ? '赊' : '欠') + '：' + debt.party + (debt.dueDate ? ' · 约定 ' + advisor.md(debt.dueDate) : ''));
  }
  const settlement = draft.settlement || (debt ? { state: 'unpaid', party: debt.party, dueDate: debt.dueDate || '' } : { state: 'unknown' });
  if (settlement.state === 'partial' && (!Number.isSafeInteger(settlement.paidCents) || settlement.paidCents <= 0 || settlement.paidCents >= Math.round(total * 100))) throw auth.error('VALIDATION');
  rows.push(settlement.state === 'unknown' ? '这笔还没记收付款，确认后按实际到账/付出记' : settlement.state === 'paid' ? '已给 / 已到账：按你确认的实际金额记录' : settlement.state === 'partial' ? '只记已给 / 已到部分，剩余仍待结' : '还没给 / 还没到账');
  return { id: cid(), type: 'cost.create', tag: dir === 'in' ? '记收入' : '记账', tagCls: dir === 'in' ? 'blu' : 'org',
    title: C.catOf(draft.cat).name + (sub && sub !== C.catOf(draft.cat).name ? ' · ' + sub : ''), rows, ok: '记上',
    payload: { date, dir, cat: draft.cat, sub, allocations: allocs, allocationKind: dir === 'out' ? (plotExpense ? 'plot' : 'season') : undefined, plotId: plotExpense ? draft.plotIds[0] : undefined, calc, split: allocs.length > 1 ? 'area' : '', note: draft.note || '', account, debt, settlement } };
}
function cardDebtSettle(cost, amount, date) {
  const total = store.allocTotal(cost);
  const remain = Math.round((total - (+cost.debt.paidAmount || 0)) * 100) / 100;
  const amt = amount > 0 ? Math.min(amount, remain) : remain;
  const dir = store.isIncome(cost) ? 'in' : 'out';
  return { id: cid(), type: 'debt.settle', tag: '销账', tagCls: 'blu',
    title: (cost.debt.party || '未填对方') + ' · ' + C.catOf(cost.cat).name,
    rows: [(dir === 'in' ? '收' : '付') + ' ¥' + U.money(amt) + (amt < remain ? '，还剩 ¥' + U.money(remain - amt) : '，全部结清'), '原账 ' + advisor.md(cost.date) + ' · ¥' + U.money(total)],
    ok: '确认' + (dir === 'in' ? '收款' : '付款'),
    payload: { costId: cost.id, amount: amt, date: valid(date) || U.today() } };
}
function cardRecurring(r) {
  const freqText = { week: '每周', month: '每月', quarter: '每季', year: '每年' }[r.freq] || r.freq;
  const dayText = r.freq === 'week' ? ('周' + '日一二三四五六'[r.day % 7]) : ((r.freq === 'quarter' || r.freq === 'year') && r.month ? r.month + ' 月的 ' : '') + r.day + ' 号';
  return { id: cid(), type: 'recurring.create', tag: '周期账', tagCls: 'org', title: r.name + ' · ¥' + U.money(r.amount),
    rows: [freqText + dayText + ' 记一次', '到期只提醒，点确认才落账'], ok: '加上',
    payload: { name: r.name, dir: r.dir, cat: r.cat, sub: r.sub || '', amount: r.amount, freq: r.freq, day: r.day, month: r.month || 0 } };
}
function cardStockAdjust(name, unit, qty, price) {
  const cur = store.stock.find(name);
  const rows = [{ old: cur ? (cur.onHand + ' ' + (cur.unit || unit || '件')) : '没有这品名', now: ((+((cur ? cur.onHand : 0)) + qty)).toString() + ' ' + (unit || (cur && cur.unit) || '件') }];
  if (price > 0) rows.push('单价 ¥' + U.money(price));
  return { id: cid(), type: 'stock.adjust', tag: qty > 0 ? '入库' : '出库', tagCls: qty > 0 ? 'blu' : 'org', title: name,
    rows, ok: '确认', payload: { name, unit, qty, price: price || 0 } };
}
function cardIncomeTag(name) {
  return { id: cid(), type: 'tag.income', tag: '收入类型', tagCls: 'blu', title: name,
    rows: ['加到收入类型里'], ok: '加上', payload: { name } };
}
function cardLogUpdate(log, patch) {
  const rows = [];
  if (patch.text) rows.push({ old: (log.text || '（无）').slice(0, 20), now: patch.text.slice(0, 20) });
  if (patch.ops) rows.push({ old: (log.ops || []).join('、') || '（无）', now: patch.ops.join('、') });
  if (patch.materials) rows.push('农资用量一起改（原扣减的库存会先加回再按新值扣）');
  return { id: cid(), type: 'log.update', tag: '改记事', tagCls: 'blu', title: advisor.md(log.date) + ' · ' + ((log.ops || []).join('·') || '记事'),
    rows: rows.length ? rows : ['没有实际改动'], ok: '改上', payload: Object.assign({ logId: log.id }, patch) };
}
function cardSeasonUpdate(season, patch) {
  const rows = [];
  if (patch.sowDate && patch.sowDate !== season.sowDate) rows.push({ old: '播种 ' + advisor.md(season.sowDate), now: advisor.md(patch.sowDate) });
  if (patch.seedRate && +patch.seedRate !== +season.seedRate) rows.push({ old: '播量 ' + (season.seedRate || '未填'), now: patch.seedRate + ' 斤/亩' });
  if (patch.tillage && patch.tillage !== (season.tillage || '')) rows.push({ old: '整地 ' + (season.tillage || '未填'), now: patch.tillage });
  return { id: cid(), type: 'season.update', tag: '改季', tagCls: 'org', title: plotName(season) + ' · ' + C.cropOf(season.crop).name,
    rows: rows.length ? rows : ['没有实际改动'], ok: '改上',
    payload: { seasonId: season.id, sowDate: patch.sowDate || '', seedRate: patch.seedRate || 0, tillage: patch.tillage || '' } };
}
function cardCalib(season, stageKey) {
  const cur = growth.current(season, advisor.forecastOf(season.plotId));
  const target = cur.list.find(s => s.key === stageKey);
  if (!target) return null;
  const perDay = growth.dayGdd(season.crop, (store.weather.get(season.plotId, U.addDays(U.today(), -1)) || {}).t || 12) || 8;
  const days = Math.round((target.gdd - cur.gdd) / perDay);
  const diff = days === 0 ? '和推算一致' : days > 0 ? '比推算早约 ' + days + ' 天' : '比推算晚约 ' + (-days) + ' 天';
  return { id: cid(), type: 'stage.calibrate', tag: '校准', tagCls: 'blu', title: '生育期 · ' + plotName(season),
    rows: [{ old: cur.stage.name, now: target.name }, diff + '，后面的阶段和任务一起调整'], ok: '按' + target.name + '校准',
    payload: { seasonId: season.id, stage: stageKey } };
}
function cardMemAdd(text, season, scope) {
  scope = scope || {};
  return { id: cid(), type: 'memory.add', tag: '记住', tagCls: 'blu', title: text, rows: ['以后出建议时会参考这条'], ok: '记住',
    payload: { text, plotId: scope.plotId === undefined ? season ? season.plotId : '' : scope.plotId, seasonId: scope.seasonId === undefined ? season ? season.id : '' : scope.seasonId } };
}
function cardMemRemove(m) {
  return { id: cid(), type: 'memory.remove', tag: '忘掉', tagCls: 'gry', title: m.text, rows: ['以后不再参考这条'], ok: '确认忘掉', payload: { id: m.id } };
}
function cardPlotCreate(name, area, address) {
  return { id: cid(), type: 'plot.create', tag: '新地块', tagCls: 'org', title: name + ' · ' + area + '亩',
    rows: [address ? '位置：' + address : '位置先空着，之后可以在地块页补定位'], ok: '建上',
    payload: { name, area: +area, address: address || '' } };
}
function cardPlotUpdate(plot, name, area) {
  const rows = [];
  if (name && name !== plot.name) rows.push({ old: plot.name, now: name });
  if (+area > 0 && +area !== +plot.area) rows.push({ old: (plot.area || '?') + '亩', now: area + '亩' });
  return { id: cid(), type: 'plot.update', tag: '改地块', tagCls: 'org', title: plot.name,
    rows: rows.length ? rows : ['没有要改的'], ok: '确认',
    payload: { plotId: plot.id, name: name || '', area: +area > 0 ? +area : '' } };
}
function cardPlotRemove(plot) {
  return { id: cid(), type: 'plot.remove', tag: '删地块', tagCls: 'red', title: plot.name,
    rows: ['到地块专用页面核对种植季、农事、任务和天气的删除范围。真实交易保留，原地块份额转为未归属。'], ok: '核对删除', warn: '地块、种植季和天气永久删除，不能恢复',
    payload: { plotId: plot.id } };
}
function cardSeasonCreate(plot, crop, sowDate, variety, seedRate) {
  const rows = ['播种 ' + advisor.md(sowDate), variety ? '品种 ' + variety : '', seedRate ? '播量 ' + seedRate + '斤/亩' : ''].filter(Boolean);
  return { id: cid(), type: 'season.create', tag: '开季', tagCls: 'org', title: plot.name + ' · ' + C.cropOf(crop).name,
    rows, ok: '开季',
    payload: { plotId: plot.id, crop, sowDate, variety: variety || '', seedRate: seedRate || '' } };
}
function cardHarvest(season, date, yieldJin, note) {
  const plot = store.plots.get(season.plotId) || {};
  const rows = ['收获日 ' + advisor.md(date), yieldJin ? '产量 ' + yieldJin + '斤' : '产量先不填', note || ''].filter(Boolean);
  return { id: cid(), type: 'season.harvest', tag: '收获', tagCls: 'org', title: (plot.name || '这块地') + ' · ' + C.cropOf(season.crop).name,
    rows, ok: '记上收获', payload: { seasonId: season.id, date, yieldJin: yieldJin || '', note: note || '' } };
}
function cardSeasonRemove(season) {
  const plot = store.plots.get(season.plotId) || {};
  return { id: cid(), type: 'season.remove', tag: '删季', tagCls: 'red', title: (plot.name || '') + ' · ' + C.cropOf(season.crop).name,
    rows: ['移入回收站，30天内可恢复该季及关联农事、任务', '共用账仅移除本季份额，其他季不动'], ok: '移入回收站', warn: '库存不会自动回库；永久删除另行确认',
    payload: { seasonId: season.id } };
}
function cardVariety(season, variety) {
  const plot = store.plots.get(season.plotId) || {};
  return { id: cid(), type: 'season.variety', tag: '改品种', tagCls: 'org', title: (plot.name || '这块地') + ' · ' + C.cropOf(season.crop).name,
    rows: [{ old: season.variety || '未填', now: variety }], ok: '改上',
    payload: { seasonId: season.id, variety } };
}
function cardLogRemove(log) {
  const s = store.seasons.get(log.seasonId);
  const plot = s ? (store.plots.get(s.plotId) || {}) : {};
  return { id: cid(), type: 'log.remove', tag: '删记事', tagCls: 'red', title: advisor.md(log.date) + ' · ' + ((log.ops || []).join('·') || '记事'),
    rows: [(plot.name || '记事') + (log.text ? ' 「' + String(log.text).slice(0, 24) + '」' : '')], ok: '移入回收站', warn: '30天内可恢复；删除不代表实物回库',
    payload: { logId: log.id } };
}
function cardCostRemove(cost) {
  return { id: cid(), type: 'cost.remove', tag: '删账', tagCls: 'red', title: C.catOf(cost.cat).name + ' · ' + (cost.sub || ''),
    rows: [advisor.md(cost.date) + ' · ¥' + U.money(store.allocTotal(cost))], ok: '移入回收站', warn: '30天内可恢复；不代表退款或重新收付',
    payload: { costId: cost.id } };
}
function cardLocate(plot) {
  return { id: cid(), type: 'plot.locate', tag: '选位置', tagCls: 'blu', title: plot.name,
    rows: ['确认后打开地图，点一下这块地的位置'], ok: '去选点', payload: { plotId: plot.id } };
}
function cardCostTag(cat, name) {
  return { id: cid(), type: 'tag.cost', tag: '记账类型', tagCls: 'org', title: C.catOf(cat).name + ' · ' + name,
    rows: ['加到记账细分类型里'], ok: '加上', payload: { cat, name } };
}
function cardLogTag(name) {
  return { id: cid(), type: 'tag.log', tag: '记事类型', tagCls: 'blu', title: name,
    rows: ['加到记事类型里'], ok: '加上', payload: { name } };
}
function cardWeather(plot, date, t, p, wind) {
  const rows = [advisor.md(date)];
  const payload = { plotId: plot.id, date };
  [['t', t, '气温', '℃'], ['p', p, '降雨', 'mm'], ['wind', wind, '风速', 'm/s']].forEach(([field, value, label, unit]) => { if (value !== '' && value !== undefined) { payload[field] = value; rows.push(label + (value === null ? '缺测' : value + unit)); } });
  return { id: cid(), type: 'weather.set', tag: '改天气', tagCls: 'blu', title: plot.name,
    rows, ok: '按这个改', payload };
}
function cardTaskDone(task) {
  return { id: cid(), type: 'task.complete', tag: '完成', tagCls: 'blu', title: task.title,
    rows: ['标成已完成'], ok: '确认完成', payload: { taskId: task.id, date: U.today() } };
}

// ---------- 动作 → 确认卡（白名单校验 + 结构化草稿） ----------
function fromLLM(json, ctx) {
  const rc = resolveCtx(ctx);
  const out = { reply: String(json.reply || '').slice(0, 1500), cards: [], chips: [] };
  (json.actions || []).forEach(a => {
    if (!a || ACTIONS.indexOf(a.type) < 0) return;
    try {
      if (a.payload !== undefined && domain.AI_COMMAND_SCHEMAS[a.type]) {
        if (!domain.schemaMatches(a.payload, { type: 'object', properties: domain.AI_COMMAND_SCHEMAS[a.type], required: domain.AI_COMMAND_REQUIRED[a.type], additionalProperties: false })) return;
        const labels = { 'cost.create': '记一笔账', 'cost.update': '修改原账', 'grainSale.create': '登记售粮', 'grainSale.update': '修改原售粮', 'harvest.upsert': '登记或更正收获', 'season.restore': '恢复种植季', 'season.purge': '彻底删除种植季', 'log.correctAppliedUsage': '更正实际农资用量', 'stock.item.create': '新建库存品项', 'stock.item.remove': '移出库存品项', 'recurring.create': '新建周期账', 'recurring.recordOccurrence': '补记周期账期次', 'recurring.releaseOccurrence': '释放已删除期次', 'configuration.apply': '修改记账设置', 'weather.correct': '改正天气', 'recycle.restore': '恢复回收站记录', 'recycle.purge': '彻底删除回收站记录', 'recycle.empty': '清空回收站', 'memory.create': '记住地块说明', 'budget.set': '设置本季预算', 'accounts.update': '修改资金账户', 'recurring.update': '修改周期规则', 'recurring.toggle': '启停周期规则', 'recurring.remove': '删除周期规则', 'task.reopen': '重新打开待办', 'stock.initialize': '核对库存期初', 'stock.move': '记录出入库', 'stock.item.update': '修改农资', 'stock.movement.update': '更正原库存流水', 'weather.reset': '恢复自动天气', 'memory.update': '修改明确记忆' };
        const fields = { seasonId: '种植季', ruleId: '原规则', taskId: '原任务', itemId: '原农资', eventId: '原流水', plotId: '地块', date: '日期', mode: '预算方式', totalCents: '总预算（分）', perMuPriceDecimal: '每亩预算', categories: '分类预算', listPatch: '账户更改', patch: '核对修改内容', openingQtyDecimal: '期初数量', openingOn: '期初日期', unitCostDecimal: '单价', quantityOnly: '只记录数量', direction: '出入库', quantityDecimal: '数量', baseUnit: '单位', occurredOn: '发生日期', recordOnly: '只记录', resetFields: '恢复字段', userText: '你确认的记忆', sourceMessageId: '来源消息', enabled: '是否启用', reason: '原因' };
        const dedicated = dedicatedRoute({ type: a.type, payload: a.payload });
        out.cards.push({ id: cid(), type: a.type, canonicalCommand: true, tag: dedicated ? '专用核对' : '核对操作', tagCls: dedicated ? 'red' : 'org', title: labels[a.type] || a.type, rows: Object.entries(a.payload).map(([field, value]) => (fields[field] || field) + '：' + (typeof value === 'object' ? JSON.stringify(value) : String(value))), ok: dedicated ? '去核对' : '确认保存', warn: dedicated ? '需在专用页再次核对影响范围，确认前不会执行' : '', payload: a.payload });
      } else if (a.type === 'plot.create') {
        const name = String(a.name || '').trim().slice(0, 20);
        if (!name || !(+a.area > 0)) return;
        out.cards.push(cardPlotCreate(name, +a.area, String(a.address || '').slice(0, 40)));
      } else if (a.type === 'plot.update') {
        const plot = store.plots.get(a.plotId); if (!plot) return;
        const name = String(a.name || '').trim().slice(0, 20);
        const area = +a.area > 0 ? +a.area : '';
        if ((!name || name === plot.name) && (!area || area === +plot.area)) return;
        out.cards.push(cardPlotUpdate(plot, name, area));
      } else if (a.type === 'plot.remove') {
        const plot = store.plots.get(a.plotId); if (!plot) return;
        out.cards.push(cardPlotRemove(plot));
      } else if (a.type === 'season.create') {
        const plot = store.plots.get(a.plotId); if (!plot || !valid(a.sowDate)) return;
        if (a.crop !== 'wheat' && a.crop !== 'corn') return;
        if (store.seasons.current(plot.id)) return;
        out.cards.push(cardSeasonCreate(plot, a.crop, a.sowDate, String(a.variety || '').slice(0, 20), +a.seedRate > 0 ? +a.seedRate : ''));
      } else if (a.type === 'season.harvest') {
        const s = store.seasons.get(a.seasonId) || rc.season; if (!s || s.status === 'done' || !valid(a.date)) return;
        out.cards.push(cardHarvest(s, a.date, +a.yieldJin > 0 ? +a.yieldJin : '', String(a.note || '').slice(0, 80)));
      } else if (a.type === 'season.remove') {
        const s = store.seasons.get(a.seasonId); if (!s) return;
        out.cards.push(cardSeasonRemove(s));
      } else if (a.type === 'season.variety') {
        const s = store.seasons.get(a.seasonId) || rc.season; if (!s) return;
        const variety = String(a.variety || '').trim().slice(0, 20);
        if (!variety || variety === (s.variety || '')) return;
        out.cards.push(cardVariety(s, variety));
      } else if (a.type === 'log.remove') {
        const log = store.logs.get(a.logId); if (!log) return;
        out.cards.push(cardLogRemove(log));
      } else if (a.type === 'cost.remove') {
        const cost = store.costs.get(a.costId); if (!cost) return;
        out.cards.push(cardCostRemove(cost));
      } else if (a.type === 'cost.update') {
        const cost = store.costs.get(a.costId || a.id);
        if (!cost || cost.deletedAt || !a.patch || !Object.keys(a.patch).length) return;
        const patch = JSON.parse(JSON.stringify(a.patch));
        const merged = domain.normalizeCost(Object.assign({}, cost, patch), store.db(), cost, U.today());
        out.cards.push({ id: cid(), type: 'cost.update', tag: '改原账', tagCls: 'org', title: '核对后修改这笔原账', rows: ['原账 ¥' + U.money(domain.totalCents(cost) / 100), '修改后 ¥' + U.money(domain.totalCents(merged) / 100), '不新增第二笔；原编号 ' + cost.id], ok: '确认修改', payload: { costId: cost.id, patch } });
      } else if (a.type === 'plot.locate') {
        const plot = store.plots.get(a.plotId); if (!plot) return;
        out.cards.push(cardLocate(plot));
      } else if (a.type === 'tag.cost') {
        const name = String(a.name || '').trim().slice(0, 12);
        if (!name || ['agri', 'mach', 'trans', 'labor', 'asset'].indexOf(a.cat) < 0) return;
        out.cards.push(cardCostTag(a.cat, name));
      } else if (a.type === 'tag.log') {
        const name = String(a.name || '').trim().slice(0, 12);
        if (!name) return;
        out.cards.push(cardLogTag(name));
      } else if (a.type === 'weather.set') {
        const plot = store.plots.get(a.plotId); if (!plot || !valid(a.date)) return;
        if (!['t', 'p', 'wind'].some(field => a[field] !== undefined) || ['t', 'p', 'wind'].some(field => a[field] !== null && a[field] !== undefined && (typeof a[field] !== 'number' || !Number.isFinite(a[field])))) return;
        out.cards.push(cardWeather(plot, a.date, a.t, a.p, a.wind));
      } else if (a.type === 'task.complete') {
        const task = store.tasks.get(a.taskId) || rc.task; if (!task || task.status === 'done') return;
        out.cards.push(cardTaskDone(task));
      } else if (a.type === 'task.create') {
        const s = store.seasons.get(a.seasonId) || rc.season; if (!s || !a.title) return;
        out.cards.push(cardTaskCreate(s, String(a.title).slice(0, 30), valid(a.date) || U.addDays(U.today(), 1)));
      } else if (a.type === 'task.update') {
        const task = store.tasks.get(a.taskId) || rc.task; if (!task || !valid(a.date)) return;
        out.cards.push(cardTaskUpdate(task, a.date));
      } else if (a.type === 'task.dismiss') {
        const task = store.tasks.get(a.taskId) || rc.task; if (!task) return;
        out.cards.push(cardTaskDismiss(task, String(a.reason || '').slice(0, 30), !!a.remember));
      } else if (a.type === 'stage.calibrate') {
        const s = store.seasons.get(a.seasonId) || rc.season; if (!s) return;
        const known = (growth.STAGES[s.crop] || []).some(x => x.key === a.stage);
        const stage = known ? a.stage : growth.stageByName(s.crop, a.stage);
        const c = cardCalib(s, stage); if (c) out.cards.push(c);
      } else if (a.type === 'memory.add') {
        if (a.text) out.cards.push(cardMemAdd(String(a.text), rc.season, a));
      } else if (a.type === 'memory.remove') {
        const m = store.memory.get(a.id); if (m) out.cards.push(cardMemRemove(m));
      } else if (a.type === 'log.create' && a.log) {
        // 结构化草稿（agent 产出），不再经本地解析复核
        const l = a.log;
        const ids = (l.seasonIds || []).length ? l.seasonIds : (rc.season ? [rc.season.id] : []);
        const seasons = ids.map(id => store.seasons.get(id)).filter(Boolean);
        if (!seasons.length || !valid(l.date)) return;
        const card = cardLog(seasons, l, l.taskId || '');
        if (a.cost) {
          const cost = cardCost(seasons, a.cost.money, a.cost);
          card.payload.cost = a.cost;
          card.tag = '农事和费用';
          card.title += ' · ' + cost.title;
          card.rows = card.rows.concat(cost.rows, '一次确认保存农事和关联费用');
        }
        out.cards.push(card);
      } else if (a.type === 'cost.create' && a.cost) {
        const cst = a.cost;
        const ids = (cst.seasonIds || []).length ? cst.seasonIds : (rc.season ? [rc.season.id] : []);
        const seasons = ids.map(id => store.seasons.get(id)).filter(Boolean);
        const plotExpense = cst.dir !== 'in' && cst.allocationMode !== 'season' && Array.isArray(cst.plotIds) && cst.plotIds.length > 0;
        const plots = plotExpense ? cst.plotIds.map(id => store.plots.get(id)).filter(Boolean) : [];
        if (plotExpense && plots.length !== cst.plotIds.length || !plotExpense && !seasons.length || !valid(cst.date)) return;
        const money = cst.money || { mode: 'fixed', amount: 0 };
        const modeOk = money.mode === 'fixed' ? +money.amount > 0
          : (money.mode === 'perMu' || money.mode === 'perMuPrice') ? +money.unitPrice > 0
          : money.mode === 'perDay' ? (+money.unitPrice > 0 && +money.people > 0)
          : money.mode === 'perJin' ? (+money.unitPrice > 0 && +money.qty > 0) : false;
        if (!modeOk) return;
        out.cards.push(cardCost(seasons, money, cst));
      } else if (a.type === 'debt.settle') {
        const cost = store.costs.get(a.costId);
        if (!cost || !cost.debt || cost.debt.settled) return;
        out.cards.push(cardDebtSettle(cost, +a.amount || 0, a.date));
      } else if (a.type === 'recurring.create' && a.recurring) {
        const r = a.recurring;
        if (!r.name || !(+r.amount > 0) || ['week', 'month', 'quarter', 'year'].indexOf(r.freq) < 0) return;
        out.cards.push(cardRecurring(r));
      } else if (a.type === 'stock.adjust') {
        const nm = String(a.name || '').trim();
        if (!nm || !(+a.qty)) return;
        out.cards.push(cardStockAdjust(nm, String(a.unit || ''), +a.qty, +a.price || 0));
      } else if (a.type === 'tag.income') {
        const nm = String(a.name || '').trim().slice(0, 12);
        if (!nm) return;
        out.cards.push(cardIncomeTag(nm));
      } else if (a.type === 'log.update') {
        const log = store.logs.get(a.logId); if (!log) return;
        const patch = {};
        if (a.text) patch.text = String(a.text).slice(0, 200);
        if (Array.isArray(a.ops)) patch.ops = a.ops.map(o => String(o).slice(0, 10)).slice(0, 6);
        if (Array.isArray(a.materials)) patch.materials = a.materials;
        out.cards.push(cardLogUpdate(log, patch));
      } else if (a.type === 'season.update') {
        const s = store.seasons.get(a.seasonId) || rc.season; if (!s) return;
        out.cards.push(cardSeasonUpdate(s, { sowDate: valid(a.sowDate), seedRate: +a.seedRate || 0, tillage: String(a.tillage || '').slice(0, 40) }));
      }
      if (a.actionId && out.cards.length) {
        const built = out.cards[out.cards.length - 1];
        built.id = a.actionId;
        built.actionId = a.actionId;
        built.reqId = a.reqId || json.reqId || '';
        built.payload = domain.actionCard(a, store.db(), U.today()).payload;
        built.draftVersion = 1;
        if (!['plot.locate', 'plot.remove'].includes(built.type)) built.metadata = domain.draftMetadata(built, store.db(), U.today());
      }
    } catch (e) { /* 丢弃不合法动作 */ }
  });
  return out;
}
function valid(d) { return /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : ''; }

// ---------- 模型选择（我的页可切；实际模型以云端 config 为准） ----------
const AI_MODELS = [
  { key: 'byok', label: 'DeepSeek V4.1 Flash（快）', model: 'deepseek-flash' },
  { key: 'byokpro', label: 'DeepSeek V4 Pro（强，更贵更慢）', model: 'deepseek-v4-pro' }
];
const AI_MODEL_KEY = 'guyuji_ai_model';
function modelChoice() {
  try {
    const k = wx.getStorageSync(AI_MODEL_KEY);
    const m = AI_MODELS.find(x => x.key === k);
    if (m) return m;
  } catch (e) {}
  return AI_MODELS[0];
}

// ---------- 问与答（唯一入口：advisorAgent 云函数，纯模型，无规则兜底） ----------
function isDerivedRuleTaskItem(item) {
  return !!(item && item.col === 'tasks' && typeof item.id === 'string' && item.id.includes('#') && item.data && ['stage', 'weather', 'record'].includes(item.data.source) && !item.data.userDue && !['done', 'dismissed'].includes(item.data.status));
}
function lightContext(ctx) {
  ctx = ctx || {};
  if (ctx.homeConversation === true) {
    const collections = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'weather'];
    const pending = store.outbox().some(item => collections.includes(item.col) && !isDerivedRuleTaskItem(item)) || store.business.pending().some(item => item.changes.some(change => collections.includes(change.collection)));
    let localPendingReason = '';
    if (pending) {
      try {
        const online = auth.state().online !== false;
        if (!online) localPendingReason = 'offline';
        else if (require('./sync.js').status().conflicts > 0) localPendingReason = 'conflict';
        else localPendingReason = 'pending';
      } catch (e) { localPendingReason = 'pending'; }
    }
    return { today: U.today(), sourcePage: 'index', homeConversation: true, plotId: ctx.plotId || '', scopeDigest: ctx.scopeDigest || '', localPending: pending, ...(pending ? { localPendingReason } : {}) };
  }
  const rc = resolveCtx(ctx);
  const filter = ctx.rangeSnapshot && ctx.rangeSnapshot.range && ctx.rangeSnapshot.range.filter || ctx.ledgerRange && ctx.ledgerRange.filter || {};
  const seasonId = filter.seasonId || ctx.seasonId || rc.season && rc.season.id || '';
  const plotId = filter.plotId || ctx.plotId || rc.plot && rc.plot.id || '';
  const seasonIds = Array.isArray(filter.seasonIds) ? new Set(filter.seasonIds) : null;
  const scoped = !!(seasonId || plotId || seasonIds || filter.currentGrowing);
  const allSeasons = store.seasons.all().map(s => ({ id: s.id, seasonId: s.id, plotId: s.plotId, status: s.status, sowDate: s.sowDate, harvestDate: s.harvestDate || '', plot: plotName(s), crop: C.cropOf(s.crop).name, variety: s.variety || '', stage: growth.current(s).stage.name }));
  const seasons = allSeasons.filter(season => {
    if (seasonId && season.id !== seasonId) return false;
    if (plotId && season.plotId !== plotId) return false;
    if (seasonIds && !seasonIds.has(season.id)) return false;
    return !filter.currentGrowing || season.status === 'growing';
  });
  const allowedPlots = new Set(seasons.map(season => season.plotId));
  if (plotId) allowedPlots.add(plotId);
  const plots = store.plots.all().map(p => ({ plotId: p.id, name: p.name, area: p.area, growingSeasonId: (store.seasons.current(p.id) || {}).id || '' }))
    .filter(plot => !scoped || allowedPlots.has(plot.plotId));
  const allowedSeasons = new Set(seasons.map(season => season.id));
  const memory = store.memory.all().filter(item => {
    if (!scoped || !item.plotId && !item.seasonId) return true;
    if (item.seasonId) return allowedSeasons.has(item.seasonId);
    return allowedPlots.has(item.plotId);
  }).map(m => ({ id: m.id, text: m.text }));
  const rangeSnapshot = ctx.rangeSnapshot ? Object.assign({}, ctx.rangeSnapshot,
    ctx.rangeSnapshot.seasons ? { seasons: ctx.rangeSnapshot.seasons.filter(season => allowedSeasons.has(season.id || season.seasonId)) } : {},
    ctx.rangeSnapshot.plots ? { plots: ctx.rangeSnapshot.plots.filter(plot => allowedPlots.has(plot.id || plot.plotId)) } : {}
  ) : null;
  return {
    today: U.today(),
    sourcePage: ctx.sourcePage || '',
    scopeType: ctx.scopeType || '',
    plotId: plotId,
    currentSeasonId: seasonId,
    ledgerRange: ctx.ledgerRange || null,
    rangeSnapshot,
    returnState: ctx.returnState || null,
    task: rc.task ? { id: rc.task.id, title: rc.task.title, due: rc.task.dueStart } : null,
    plots,
    seasons,
    memory
  };
}
function responseResult(res, ctx) {
  if (!res) return { reply: '连接中断，已保留问题，可查询回答。', cards: [], status: 'running' };
  if (ctx?.homeConversation && res.ok && !res.effectiveScope?.scopeDigest) return homeScopeUnavailable(res.reqId);
  if (!res.ok) return { reply: res.reason === 'nokey' ? '参谋的 Key 还没配好，请先完成设置。' : res.status === 'running' || res.reason === 'running' ? '参谋仍在处理，可稍后查询结果。' : '这次没完成，问题已保留，可查询结果或换个说法。', cards: [], reqId: res.reqId, status: res.status || 'failed', reason: res.reason, interaction: { kind: 'error' } };
  const out = fromLLM({ reply: res.reply, actions: res.actions || [], reqId: res.reqId }, ctx);
  out.reply = String(res.reply || out.reply || '嗯，我在。想问啥直接说。');
  out.trace = parseTrace(res.toolTrace);
  out.toolNames = res.toolTrace || [];
  out.reqId = res.reqId;
  out.status = res.status || 'succeeded';
  out.model = res.model || '';
  out.references = res.references || [];
  if (res.effectiveScope) out.effectiveScope = res.effectiveScope;
  out.interaction = res.interaction || { kind: (res.actions || []).length ? 'draft' : 'answer' };
  out.evidenceRefs = res.evidenceRefs || [];
  out.recoveredFrom = res.recoveredFrom || '';
  out.evidenceGuarded = res.evidenceGuarded === true;
  out.suggestions = Array.isArray(res.suggestions) ? res.suggestions.slice(0, 3) : [];
  return out;
}
const retryingRequests = {};
let homeScopeVerified;
function homeScopeUnavailable(reqId) {
  return { reply: '当前首页地块范围暂不可用，可先去地块详情或手动填写。', reqId, status: 'failed', reason: 'home_scope_unavailable', cards: [] };
}
async function checkHomeScope(cf) {
  const session = require('./auth.js').state();
  if (homeScopeVerified && homeScopeVerified.generation === session.generation && homeScopeVerified.owner === session.openid && Date.now() < homeScopeVerified.expiresAt) return true;
  const response = await cf({ name: 'advisorAgent', data: { action: 'capabilities' }, config: { timeout: 8000 } });
  const result = response && response.result;
  if (!result?.ok || result.homeScopeVersion !== 1) {
    homeScopeVerified = undefined;
    return false;
  }
  homeScopeVerified = { generation: session.generation, owner: session.openid, expiresAt: Date.now() + 60000 };
  return true;
}
function sendRequest(input, ctx) {
  const cf = typeof wx !== 'undefined' && wx.cloud && wx.cloud.callFunction;
  if (input.expectedOpenid !== (wx.getStorageSync('guyuji_openid') || '')) return Promise.reject(new Error('account_changed'));
  if (!cf) {
    const hint = offlineAdvisor.assist(input.message, ctx);
    const base = '暂时无法联网，问题已保留，可查询结果。';
    return Promise.resolve({ reply: hint ? base + '\n\n' + hint : base, offlineHint: hint || '', reqId: input.reqId, status: 'running', cards: [], chips: [] });
  }
  const auth = require('./auth.js');
  const generation = auth.state().generation;
  const ready = input.context?.homeConversation ? checkHomeScope(cf) : Promise.resolve(true);
  return ready.then(supported => {
    if (input.expectedOpenid !== (wx.getStorageSync('guyuji_openid') || '') || auth.state().generation !== generation) throw auth.error('account_changed');
    return supported ? cf({ name: 'advisorAgent', data: input, config: { timeout: 115000 } }) : null;
  }).then(response => {
    if (input.context?.homeConversation && !response) {
      const result = homeScopeUnavailable(input.reqId);
      return { ...result, status: input.image ? 'needs_image' : 'retryable' };
    }
    const result = response && response.result;
    if (input.context?.homeConversation && result?.ok && !result.effectiveScope?.scopeDigest) homeScopeVerified = undefined;
    if (!result || !result.ok && result.reason === 'storage') require('./diagnostics.js').report('ai.request', result || new Error('Invalid response'), { owner: input.expectedOpenid, reqId: input.reqId, diagnostic: result && result.diagnostic });
    return responseResult(result, ctx);
  }).catch(error => {
    require('./diagnostics.js').report('ai.request', error, { owner: input.expectedOpenid, reqId: input.reqId });
    const hint = offlineAdvisor.assist(input.message, ctx);
    const base = '网络连接中断，问题已保留，请先查询结果。';
    return { reply: hint ? base + '\n\n' + hint : base, offlineHint: hint || '', reqId: input.reqId, status: 'running', cards: [], chips: [] };
  });
}
async function askAgent(text, ctx, imageBase64, history, reqId, source, pendingInteraction, attachment) {
  let recordSource = source || (imageBase64 || attachment ? 'ai' : 'manual');
  try {
    const device = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync ? wx.getSystemInfoSync() : {};
    if (device.platform === 'devtools') recordSource = 'test';
  } catch (ignored) {}
  const owner = wx.getStorageSync('guyuji_openid') || '';
  const initialGen = auth.state().generation;
  let contextData = lightContext(ctx);
  if (ctx && ctx.homeConversation === true && contextData.localPending === true && auth.state().online !== false && typeof wx !== 'undefined' && wx.cloud && wx.cloud.callFunction) {
    try {
      await Promise.race([
        require('./sync.js').flush().catch(() => null),
        new Promise(resolve => { const t = setTimeout(resolve, 4000); if (t && t.unref) t.unref(); })
      ]);
      if (owner !== (wx.getStorageSync('guyuji_openid') || '') || auth.state().generation !== initialGen) throw auth.error('account_changed');
      contextData = lightContext(ctx);
    } catch (error) {
      if (error && error.code === 'account_changed') throw error;
    }
  }
  const input = JSON.parse(JSON.stringify({ message: text, image: imageBase64 || undefined, attachment: attachment || undefined, context: contextData, history: history || [], pendingInteraction: pendingInteraction || undefined, reqId: reqId || '', ctxKey: chatlog.threadKey(ctx), source: recordSource, expectedOpenid: owner }));
  try { if (reqId) chatlog.trackRequest(ctx, reqId, recordSource, input); }
  catch (error) { return { reply: '暂时无法保存，请保留当前内容并重试。', reqId, status: 'failed', reason: error.code || error.message, cards: [] }; }
  return sendRequest(input, ctx);
}
function retryRequest(reqId, ctx) {
  const account = wx.getStorageSync('guyuji_openid') || '';
  const key = account + ':' + chatlog.threadKey(ctx) + ':' + reqId;
  if (retryingRequests[key]) return retryingRequests[key];
  retryingRequests[key] = (async () => {
    if (!account) throw new Error('noauth');
    const input = chatlog.requestInput(ctx, reqId);
    const result = await chatlog.call('getRequest', { reqId });
    if (wx.getStorageSync('guyuji_openid') !== account) throw new Error('account_changed');
    const local = chatlog.load(ctx);
    if (!local) throw new Error('thread_deleted');
    const record = result.request;
    if (record) return responseResult(record.result || { ok: false, reqId, status: record.status }, ctx);
    if (!input) throw new Error(local.requests && local.requests[reqId] && local.requests[reqId].kind === 'image' ? 'original_image_required' : 'original_input_missing');
    return sendRequest(input, ctx);
  })().finally(() => { delete retryingRequests[key]; });
  return retryingRequests[key];
}
function resumeRequest(reqId, ctx) {
  const account = wx.getStorageSync('guyuji_openid') || '';
  const key = 'resume:' + account + ':' + chatlog.threadKey(ctx) + ':' + reqId;
  if (retryingRequests[key]) return retryingRequests[key];
  retryingRequests[key] = (async () => {
    if (!account) throw new Error('noauth');
    const result = await chatlog.call('getRequest', { reqId });
    if (wx.getStorageSync('guyuji_openid') !== account) throw new Error('account_changed');
    const record = result.request;
    if (record && record.status !== 'timed_out') return responseResult(record.result || { ok: false, reqId, status: record.status }, ctx);
    if (!record || !record.mas || record.mas.readOnly !== true) return { ok: false, reqId, status: record && record.status || 'failed', reason: 'resume_not_allowed', reply: '这条任务不能自动续跑，请查询原结果。', cards: [] };
    const input = chatlog.requestInput(ctx, reqId);
    if (!input) throw new Error('original_input_missing');
    input.resume = true;
    return sendRequest(input, ctx);
  })().finally(() => { delete retryingRequests[key]; });
  return retryingRequests[key];
}
function ask(text, ctx, pending, history, reqId, source) { return askAgent(text, ctx, null, history, reqId, source, pending); }
function askImage(text, imageBase64, ctx, reqId, history) { return askAgent(text || '', ctx, imageBase64, Array.isArray(history) ? history : [], reqId); }
function askFile(text, attachment, ctx, reqId, history) { return askAgent(text || '', ctx, null, Array.isArray(history) ? history : [], reqId, 'ai', undefined, attachment); }
function offlineAssist(text, ctx) { return offlineAdvisor.assist(text, ctx); }

// ---------- 执行（唯一的写入口） ----------
function dedicatedRoute(card) {
  const payload = card && card.payload || {};
  if (!card) return null;
  if (card.type === 'plot.remove' && payload.plotId) return { reason: 'PLOT_REMOVAL_DEDICATED_SERVICE', url: '/subpackages/plot/edit?id=' + encodeURIComponent(payload.plotId) };
  if (card.type === 'season.purge' && payload.seasonId) return { reason: 'SEASON_PURGE_DEDICATED_SERVICE', url: '/subpackages/finance/trash/trash?review=purge&col=seasons&id=' + encodeURIComponent(payload.seasonId) };
  if (card.type === 'recycle.purge' && ['costs', 'logs'].includes(payload.collection) && payload.id) return { reason: 'RECYCLE_PURGE_DEDICATED_SERVICE', url: '/subpackages/finance/trash/trash?review=purge&col=' + payload.collection + '&id=' + encodeURIComponent(payload.id) };
  if (card.type === 'recycle.empty') return { reason: 'RECYCLE_EMPTY_DEDICATED_SERVICE', url: '/subpackages/finance/trash/trash?review=empty' };
  if (card.type === 'recurring.releaseOccurrence' && payload.ruleId && payload.occurrenceKey && payload.deletedCostRef && payload.deletedCostRef.costId) return { reason: 'RECURRING_RELEASE_DEDICATED_SERVICE', url: '/subpackages/finance/recurring/recurring?reviewRelease=1&ruleId=' + encodeURIComponent(payload.ruleId) + '&occurrenceKey=' + encodeURIComponent(payload.occurrenceKey) };
  return null;
}
function executeRaw(card) {
  const dedicated = dedicatedRoute(card);
  if (dedicated) return { ok: false, reason: dedicated.reason };
  const p = card.payload || {};
  switch (card.type) {
    case 'plot.create': {
      if (!p.name || !(+p.area > 0)) return { ok: false };
      const plot = store.plots.save({ id: p.recordId, name: p.name, area: +p.area, lat: '', lng: '', address: p.address || '' });
      return { ok: true, plotId: plot.id };
    }
    case 'plot.update': {
      const cur = store.plots.get(p.plotId); if (!cur) return { ok: false };
      store.plots.save({ id: cur.id, name: p.name || cur.name, area: +p.area > 0 ? +p.area : cur.area, lat: cur.lat, lng: cur.lng, address: cur.address || '' });
      return { ok: true };
    }
    case 'plot.remove': {
      return { ok: false, reason: 'PLOT_REMOVAL_DEDICATED_SERVICE' };
    }
    case 'plot.locate': return { ok: false };
    case 'tag.cost': {
      const name = String(p.name || '').trim();
      if (!name) return { ok: false };
      store.tags.addCost(p.cat, name);
      return { ok: store.tags.cost(p.cat).indexOf(name) >= 0 };
    }
    case 'tag.log': {
      const name = String(p.name || '').trim();
      if (!name) return { ok: false };
      if (!store.tags.logTag(name)) store.tags.addLog({ name });
      return { ok: !!store.tags.logTag(name) };
    }
    case 'weather.set': {
      if (!store.plots.get(p.plotId) || !p.date) return { ok: false };
      store.weather.setManual(p.plotId, p.date, p.t, p.p, p.wind === '' ? undefined : p.wind);
      return { ok: true };
    }
    case 'season.create': {
      const plot = store.plots.get(p.plotId); if (!plot) return { ok: false };
      if (store.seasons.current(plot.id)) return { ok: false };
      if (p.crop !== 'wheat' && p.crop !== 'corn') return { ok: false };
      const s = store.seasons.save({ id: p.recordId, plotId: plot.id, crop: p.crop, variety: p.variety || '', sowDate: p.sowDate, seedRate: p.seedRate || '', tillage: '', status: 'growing' });
      weather.fillSeason(s).catch(() => null);
      advisor.onSeasonChanged(s.id);
      return { ok: true, seasonId: s.id };
    }
    case 'season.harvest': {
      const s = store.seasons.get(p.seasonId); if (!s || s.status === 'done') return { ok: false };
      store.seasons.save({ id: s.id, status: 'done', harvestDate: p.date, yieldJin: p.yieldJin || '', harvestNote: p.note || '' });
      advisor.onSeasonChanged(s.id);
      return { ok: true };
    }
    case 'season.remove': {
      if (!store.seasons.get(p.seasonId)) return { ok: false };
      store.seasons.remove(p.seasonId);
      return { ok: true };
    }
    case 'season.variety': {
      const s = store.seasons.get(p.seasonId); if (!s || !p.variety) return { ok: false };
      store.seasons.save({ id: s.id, variety: String(p.variety).slice(0, 20) });
      return { ok: true };
    }
    case 'log.remove': {
      if (!store.logs.get(p.logId)) return { ok: false };
      store.softRemove('logs', p.logId); // 软删进回收站，与手动删除同口径
      return { ok: true };
    }
    case 'cost.remove': {
      if (!store.costs.get(p.costId)) return { ok: false };
      store.softRemove('costs', p.costId); // 软删进回收站，与手动删除同口径
      return { ok: true };
    }
    case 'debt.settle': {
      const c = store.costs.get(p.costId);
      if (!c || !c.debt) return { ok: false };
      store.costs.settle(p.costId, { amount: p.amount, date: p.date });
      return { ok: true };
    }
    case 'recurring.create': {
      const recurring = store.recurring.save({ id: p.recordId, name: p.name, dir: p.dir === 'in' ? 'in' : 'out', cat: p.cat, sub: p.sub || '', mode: 'fixed', amount: p.amount, freq: p.freq, day: p.day, month: p.month || 0, startAt: U.today(), enabled: true });
      return { ok: true, recurringId: recurring.id };
    }
    case 'stock.adjust': {
      // 库存未初始化时先开（不然期初口径对不上）
      if (!store.stock.inited()) store.stock.init(true);
      store.stock.applyDelta(p.name, p.unit || '件', p.qty, { price: p.price });
      return { ok: true };
    }
    case 'tag.income': {
      const d = store.db();
      if (!Array.isArray(d.tags.income)) d.tags.income = [];
      if (d.tags.income.indexOf(p.name) >= 0) return { ok: true };
      d.tags.income.push(p.name);
      store.save();
      store.notify('tags', 'upsert', 'tags');
      return { ok: true };
    }
    case 'log.update': {
      const log = store.logs.get(p.logId);
      if (!log) return { ok: false };
      const patch = { id: log.id };
      if (p.text) patch.text = p.text;
      if (p.ops) patch.ops = p.ops;
      if (p.materials) {
        // 库存口径与手动编辑一致：先把上次扣的加回来，再按新值扣
        patch.materials = p.materials.map(m => ({ type: m.type || '其他', name: String(m.name || '').slice(0, 20), rate: +m.rate || '', unit: m.unit || '' }));
        patch.stockApplied = store.stock.applyLog(Object.assign({}, log, { materials: patch.materials }), log.stockApplied);
      }
      store.logs.save(patch);
      return { ok: true };
    }
    case 'season.update': {
      const s = store.seasons.get(p.seasonId);
      if (!s) return { ok: false };
      const patch = { id: s.id };
      if (p.sowDate) patch.sowDate = p.sowDate;
      if (p.seedRate) patch.seedRate = p.seedRate;
      if (p.tillage) patch.tillage = p.tillage;
      store.seasons.save(patch);
      if (patch.sowDate && s.status === 'growing') weather.fillSeason(store.seasons.get(s.id)).catch(() => null);
      advisor.onSeasonChanged(s.id);
      return { ok: true };
    }
    case 'task.complete': {
      const t = store.tasks.complete(p.taskId, '', p.date || U.today());
      return { ok: !!t };
    }
    case 'task.create': {
      const s = store.seasons.get(p.seasonId); if (!s) return { ok: false };
      const id = p.recordId || (p.key ? s.id + '#' + p.key : undefined);
      const t = store.tasks.save({ id, seasonId: s.id, plotId: s.plotId, key: p.key || '', source: p.source || 'user', title: p.title, dueStart: p.dueStart, dueEnd: p.dueEnd || p.dueStart, userDue: true,
        ops: p.ops || [], why: p.why && p.why.length ? p.why : [p.source === 'advice' ? '参谋建议' : '你说的'], steps: p.steps || [], ref: p.ref || '', matType: p.matType || '', target: p.target || '', level: 'week', status: 'open' });
      return { ok: true, taskId: t.id };
    }
    case 'task.update': { store.tasks.setDue(p.taskId, p.dueStart, p.dueEnd); return { ok: true }; }
    case 'task.dismiss': {
      const t = store.tasks.get(p.taskId); if (!t) return { ok: false };
      store.tasks.dismiss(p.taskId, p.reason);
      if (p.remember && t.key) store.memory.add({ text: plotName(store.seasons.get(t.seasonId) || {}) + '不用「' + t.title + '」', plotId: t.plotId, seasonId: t.seasonId, kind: 'suppress', ruleKey: t.key, source: '对话' });
      return { ok: true };
    }
    case 'log.create': {
      const ids = p.seasonIds || [];
      let first = null;
      ids.forEach(sid => {
        const s = store.seasons.get(sid); if (!s) return;
        const plot = store.plots.get(s.plotId) || {};
        const l = store.logs.save({ id: p.recordIds && p.recordIds[sid], seasonId: sid, date: p.date, ops: p.ops, text: p.text, machine: p.machine,
          areaMu: ids.length > 1 ? (plot.area || '') : (p.areaMu || ''), materials: (p.materials || []).map(m => ({ type: m.type, name: m.name, rate: m.rate || '', unit: m.unit || '' })),
          growth: '', pest: '', moisture: '' });
        const applied = store.stock.applyLog(l, l.stockApplied || null);
        store.logs.save({ id: l.id, stockApplied: applied });
        if (!first) first = l;
        advisor.onLogSaved(l, sid === (store.tasks.get(p.taskId) || {}).seasonId ? p.taskId : '');
      });
      return { ok: !!first, logId: first ? first.id : '' };
    }
    case 'cost.create': {
      if (p.allocationKind === 'plot') {
        const totalCents = p.allocations.reduce((sum, allocation) => sum + domain.moneyCents(String(allocation.amount)), 0);
        const recordId = p.recordId || U.uid('cost');
        store.executeBusiness('cost.create', {
          id: recordId, dir: 'out', date: p.date, category: p.cat, subtypeName: p.sub, totalCents,
          allocationKind: 'plot', plotId: p.plotId || p.allocations[0].plotId,
          allocationLedger: p.allocations.map(allocation => ({ plotId: allocation.plotId, originPlotId: allocation.plotId, amountCents: domain.moneyCents(String(allocation.amount)), attributionState: 'active' })),
          calc: p.calc || { mode: 'fixed' }, splitMode: p.split || 'current', note: p.note || '', accountKey: p.account || null,
          settlement: p.settlement || (p.debt ? { state: 'unpaid', party: p.debt.party, dueDate: p.debt.dueDate || '' } : { state: 'unknown' })
        });
        return { ok: true, costId: recordId };
      }
      const c = store.costs.save({
        id: p.recordId,
        seasonId: p.allocations[0].seasonId, date: p.date, cat: p.cat, sub: p.sub,
        allocations: p.allocations, calc: p.calc || undefined, split: p.split || undefined, note: p.note || '',
        dir: p.dir === 'in' ? 'in' : undefined, // 缺省=out，老数据零迁移
        account: p.account || undefined,
        saleQtyAllocations: p.cat === 'grain' && p.calc && p.calc.mode === 'perJin' && p.allocations.length === 1 ? [{ seasonId: p.allocations[0].seasonId, qty: p.calc.qty }] : undefined,
        debt: p.debt || undefined
      });
      return { ok: true, costId: c.id };
    }
    case 'stage.calibrate': {
      const s = store.seasons.get(p.seasonId); if (!s) return { ok: false };
      growth.calibrate(s, p.stage);
      store.memory.add({ text: plotName(s) + (s.variety ? s.variety : '') + '按实际校准为' + (growth.stagesOf(s).list.find(x => x.key === p.stage) || {}).name, plotId: s.plotId, seasonId: s.id, kind: 'note', source: '校准' });
      advisor.onSeasonChanged(s.id);
      return { ok: true };
    }
    case 'memory.add': {
      if (!p.recordId) { const memory = store.memory.add({ text: p.text, plotId: p.plotId, seasonId: p.seasonId, source: '对话' }); return { ok: !!memory }; }
      const data = store.db();
      if (!data.memory.some(item => item.id === p.recordId)) data.memory.push({ id: p.recordId, text: p.text, plotId: p.plotId || '', seasonId: p.seasonId || '', source: '对话', kind: 'note', createdAt: Date.now() });
      store.save();
      store.notify('memory', 'upsert', p.recordId);
      return { ok: true, memoryId: p.recordId };
    }
    case 'memory.remove': { store.memory.remove(p.id); return { ok: true }; }
  }
  return { ok: false };
}

function execute(card) { return activity.withSource('ai', () => executeRaw(card)); }
function businessSnapshot() {
  const data = store.db();
  function clean(value) {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== 'object') return value;
    const result = {};
    Object.keys(value).sort().filter(field => !['_sync', 'updatedAt', 'revision', 'createdAt', 'audit'].includes(field)).forEach(field => { result[field] = clean(value[field]); });
    return result;
  }
  return JSON.stringify(clean({ plots: data.plots, seasons: data.seasons, costs: data.costs, logs: data.logs, tasks: data.tasks, memory: data.memory, weather: data.weather, tags: data.tags }));
}
function prepareCard(card) {
  const prepared = Object.assign({}, card, { payload: Object.assign({}, card.payload) });
  const payload = prepared.payload;
  const actionId = chatlog.actionKey(card);
  const entityType = card.type.split('.')[0];
  const createTypes = ['plot.create', 'season.create', 'cost.create', 'task.create', 'recurring.create', 'memory.add'];
  let targets;
  if (card.type === 'log.create') {
    payload.recordIds = {};
    targets = (payload.seasonIds || []).map((seasonId, index) => {
      const entityId = 'ai_' + actionId + ':' + index;
      payload.recordIds[seasonId] = entityId;
      return { entityType: 'log', entityId };
    });
  } else if (createTypes.includes(card.type)) {
    payload.recordId = 'ai_' + actionId + ':0';
    targets = [{ entityType, entityId: payload.recordId }];
  } else if (['recurring', 'stock', 'tag'].includes(entityType)) targets = [{ entityType: 'tags', entityId: 'tags' }];
  else targets = [{ entityType: entityType === 'stage' ? 'season' : entityType === 'debt' ? 'cost' : entityType, entityId: payload[entityType + 'Id'] || payload.seasonId || payload.costId || payload.plotId || payload.id || 'tags' }];
  if (['plot.remove', 'season.remove', 'memory.remove', 'weather.set', 'stage.calibrate', 'debt.settle'].includes(card.type)) targets.push({ entityType: 'tags', entityId: 'tags' });
  return { card: prepared, targets, before: businessSnapshot() };
}
function markTargets(card, targets) {
  const data = store.db();
  const collections = { plot: 'plots', season: 'seasons', cost: 'costs', log: 'logs', task: 'tasks', memory: 'memory' };
  targets.forEach(target => {
    const collection = collections[target.entityType];
    const item = collection ? data[collection].find(record => record.id === target.entityId) : target.entityType === 'recurring' ? store.recurring.get(target.entityId) : null;
    if (item) {
      item.aiActionId = chatlog.actionKey(card);
      if (!item.aiActions) item.aiActions = {};
      item.aiActions[chatlog.actionKey(card)] = true;
      item.updatedAt = Date.now();
    }
    else if (target.entityType === 'tags') {
      if (!data.tags.aiActions) data.tags.aiActions = {};
      data.tags.aiActions[chatlog.actionKey(card)] = true;
    }
  });
  store.save();
  targets.forEach(target => { const collection = collections[target.entityType]; if (!collection || data[collection].some(item => item.id === target.entityId)) store.notify(collection || 'tags', 'upsert', collection ? target.entityId : 'tags'); });
}
const confirmations = new Map();
const actionGenerations = new Map();
function actionGenerationKey(card) { return auth.requireSession().openid + ':' + chatlog.actionKey(card); }
async function cancelConfirmed(card) {
  const session = auth.requireSession(), key = actionGenerationKey(card);
  actionGenerations.set(key, (actionGenerations.get(key) || 0) + 1);
  const receipt = chatlog.actionReceipt(card);
  if (!receipt || !receipt.claimToken || !receipt.command) return chatlog.rejectAction(card);
  const result = await chatlog.call('cancelBusinessAction', { actionId: chatlog.actionKey(card), claimToken: receipt.claimToken });
  auth.check(session);
  if (result.status === 'cancelled') chatlog.prepareLocal(card, { status: 'cancelled' });
  return result;
}
function executeConfirmed(card, operation, editedPayload) {
  const dedicated = dedicatedRoute(card);
  if (dedicated) return Promise.resolve({ ok: false, reason: dedicated.reason });
  const key = wx.getStorageSync('guyuji_openid') + ':' + chatlog.actionKey(card);
  if (confirmations.has(key)) return confirmations.get(key);
  const modern = ACTIONS.includes(card.type) && !operation;
  const result = (modern ? executeBusinessCard(card, editedPayload) : executeConfirmedInner(card, operation, editedPayload)).finally(() => { confirmations.delete(key); });
  confirmations.set(key, result);
  return result;
}
function cardOperations(card) { return domain.actionOperations(card, store.db(), U.today()); }
function confirmationError(error) {
  const code = error && (error.code || error.message) || '';
  const messages = {
    DRAFT_VERSION_CONFLICT: '草稿已变化，请刷新原对话核对新版后确认',
    VERSION_CONFLICT: '原记录已变化，请核对新版本；本次未覆盖',
    PAYLOAD_CHANGED: '确认内容与草稿不一致，请返回修改草稿后再确认',
    SCOPE_VIOLATION: '操作不在当前地块或种植季范围，请先核对范围',
    LEGACY_REVIEW_REQUIRED: '旧卡只有历史展示依据，请重新拟好并核对，未写入业务',
    ATTACHMENT_PENDING: '照片还没准备好，请稍等再确认',
    GROWING_SEASON_CONFLICT: '这块地已有在种季，请先核对，未开第二季',
    PAID_EXCEEDS_TOTAL: '新金额低于已结款，请先核对实际收付款',
    INSUFFICIENT_STOCK: '用量超过库存，请核对数量或选择只记录',
    STOCK_UNIT_MISMATCH: '农资名称或单位不一致，请核对，不自动换算',
    ACTION_CANCELLED: '这个操作已取消，未继续执行',
    CANCEL_NOT_ALLOWED: '记录已开始保存，不能取消，请查询原结果'
  };
  return { message: messages[code] || '确认未完成，输入保留，请查询原结果', retryable: Object.prototype.hasOwnProperty.call(messages, code) && !['ACTION_CANCELLED', 'CANCEL_NOT_ALLOWED'].includes(code) };
}
async function executeBusinessCard(card, editedPayload, reviewedCommand) {
  const session = auth.requireSession();
  const actionId = chatlog.actionKey(card), commandId = reviewedCommand ? reviewedCommand.commandId : 'ai_' + actionId + ':command';
  const generationKey = actionGenerationKey(card), localGeneration = actionGenerations.get(generationKey) || 0;
  const checkGeneration = () => { auth.check(session); if ((actionGenerations.get(generationKey) || 0) !== localGeneration) throw auth.error('ACTION_CANCELLED'); };
  let local = chatlog.actionReceipt(card);
  if (!local) {
    chatlog.prepareLocal(card, { status: 'new', claimToken: 'claim_' + Date.now().toString(36) + '_' + Array.from({ length: 5 }, () => Math.random().toString(36).slice(2, 12)).join('') });
    local = chatlog.actionReceipt(card);
  }
  const claim = await chatlog.claimAction(card);
  auth.check(session);
  if (card.type === 'plot.locate' && editedPayload && claim.action && !claim.action.confirmedCommand) {
    const revised = { ...card, payload: { ...card.payload, ...editedPayload } };
    const binding = await chatlog.call('reviseBusinessDraft', { actionId, reqId: card.reqId, card: revised, expectedDraftVersion: claim.action.draftVersion || 1 });
    auth.check(session);
    Object.assign(claim.action, binding);
    card = { ...revised, draftVersion: binding.draftVersion };
  }
  if (claim.action && ['cancelled', 'rejected'].includes(claim.action.status)) return { ok: false, cancelled: true };
  let command = claim.action && claim.action.confirmedCommand || local.command;
  const saved = store.business.entry(commandId);
  const targetsOf = value => value ? (value.operations || [{ commandType: value.commandType, payload: value.payload }]).map(operation => ({ entityType: operation.commandType === 'debt.settle' ? 'cost' : operation.commandType === 'harvest.upsert' || operation.commandType === 'stage.calibrate' ? 'season' : operation.commandType.startsWith('memory.') ? 'memory' : operation.commandType.split('.')[0], entityId: operation.payload.id || operation.payload.costId || operation.payload.logId || operation.payload.taskId || operation.payload.seasonId || operation.payload.plotId || operation.payload.memoryId || operation.payload.ruleId || 'tags' })) : [];
  const references = targetsOf(command);
  if (claim.action && ['completed', 'cloudApplied'].includes(claim.action.status)) {
    if (saved && claim.action.businessReceipt) store.business.acknowledge(commandId, claim.action.businessReceipt);
    if (!saved) { await require('./sync.js').pull(); auth.check(session); }
    chatlog.prepareLocal(card, { status: 'cloudApplied', command, commandId, targets: references.length ? references : claim.action.expectedTargets || claim.action.targets || [] });
    return { ok: true, duplicate: true, targets: chatlog.actionReceipt(card).targets };
  }
  if (command && !saved && !local.command && claim.action && ['localSaving', 'localSavedAwaitingSync'].includes(claim.action.status)) {
    const result = await chatlog.call('applyBusinessCommand', { command });
    auth.check(session);
    await require('./sync.js').pull();
    auth.check(session);
    chatlog.prepareLocal(card, { status: 'cloudApplied', commandId, targets: references });
    return { ok: true, recovered: true, status: 'cloudApplied', targets: references, receipt: result.receipt };
  }
  if (!command) {
    if (!claim.claimed && !claim.claimToken) return { ok: false, uncertain: true };
    const operations = reviewedCommand ? [{ commandType: reviewedCommand.commandType, payload: reviewedCommand.payload }] : cardOperations(editedPayload ? { ...card, payload: Object.assign({}, card.payload, editedPayload) } : card);
    const payload = operations[0].payload;
    if (card.actionId && card.draftVersion && claim.action && card.draftVersion !== claim.action.draftVersion) throw auth.error('DRAFT_VERSION_CONFLICT');
    command = reviewedCommand ? JSON.parse(JSON.stringify(reviewedCommand)) : { contractVersion: 2, commandId, actionId, requestId: card.reqId || '', draftVersion: claim.action && claim.action.draftVersion || 1, scopeDigest: claim.action && claim.action.scopeDigest, occurredAtMs: Date.now(), commandType: operations[0].commandType, payload, ...(operations.length > 1 ? { operations } : {}) };
    command.payloadHash = domain.fingerprint(command.operations || payload);
    const result = domain.execute(store.db(), command, { today: U.today() });
    command.expectedVersions = reviewedCommand ? reviewedCommand.expectedVersions : result.requiredReferences;
    if (reviewedCommand) domain.execute(store.db(), command, { today: U.today() });
  }
  const claimToken = claim.claimToken || local.claimToken;
  const targets = references.length ? references : targetsOf(command);
  chatlog.prepareLocal(card, { command, commandId, targets, claimToken, status: 'cloudClaimed' });
  let generation = claim.action && claim.action.executionGeneration || 1;
  if (!claim.action || !['localSaving', 'localSavedAwaitingSync'].includes(claim.action.status)) {
    const prepared = await chatlog.call('prepareBusinessAction', { actionId, claimToken, command });
    generation = prepared.generation;
    await chatlog.call('beginBusinessAction', { actionId, claimToken, executionGeneration: generation });
    checkGeneration();
  }
  let result;
  try {
    checkGeneration();
    result = activity.withSource('ai', () => store.executeBusiness(command));
    auth.check(session);
    chatlog.prepareLocal(card, { status: 'localSavedAwaitingSync', commandId, targets });
  } catch (error) {
    chatlog.prepareLocal(card, { status: 'localSaving', error: error.code || error.message });
    throw error;
  }
  try { await chatlog.call('markBusinessLocalSaved', { actionId, claimToken, executionGeneration: generation }); }
  catch (error) { auth.check(session); }
  try { await require('./sync.js').flush(); } catch (error) { auth.check(session); }
  auth.check(session);
  const entry = store.business.entry(command.commandId);
  const status = entry && entry.status === 'cloudApplied' ? 'cloudApplied' : 'localSavedAwaitingSync';
  chatlog.prepareLocal(card, { status, commandId, targets });
  return Object.assign({}, result, { ...(targets[0].entityType === 'cost' ? { costId: targets[0].entityId } : targets[0].entityType === 'log' ? { logId: targets[0].entityId } : {}), targets, status });
}
async function executeReviewed(card, command) {
  if (!dedicatedRoute(card) || command.commandType !== card.type || !Array.isArray(command.expectedVersions)) throw auth.error('invalid_review');
  const key = wx.getStorageSync('guyuji_openid') + ':' + chatlog.actionKey(card);
  if (confirmations.has(key)) return confirmations.get(key);
  const pending = (async () => {
    const session = auth.requireSession(), commandId = command.commandId;
    const existing = await chatlog.call('getBusinessCommand', { commandId });
    auth.check(session);
    if (existing && existing.ok && existing.receipt && existing.receipt.actionStatus === 'cloudApplied') return { ok: true, duplicate: true, status: 'cloudApplied', receipt: existing.receipt, command, changes: existing.changes || [], targets: [] };
    const claim = await chatlog.claimAction(card);
    auth.check(session);
    const prepared = await chatlog.call('prepareBusinessAction', { actionId: chatlog.actionKey(card), claimToken: claim.claimToken, command });
    auth.check(session);
    if (!prepared || !['localSaving', 'localSavedAwaitingSync'].includes(prepared.status)) await chatlog.call('beginBusinessAction', { actionId: chatlog.actionKey(card), claimToken: claim.claimToken, executionGeneration: prepared.generation });
    auth.check(session);
    const result = await chatlog.call('applyBusinessCommand', { command });
    auth.check(session);
    if (!result || !result.ok || !result.receipt || result.receipt.actionStatus !== 'cloudApplied') throw auth.error(result && result.reason || 'cloud_failed');
    await require('./sync.js').pull();
    auth.check(session);
    const changes = result.changes || [], targets = changes.map(change => ({ entityType: { plots: 'plot', seasons: 'season', costs: 'cost', logs: 'log', tasks: 'task', memory: 'memory', tags: 'tags', weather: 'weather' }[change.collection], entityId: change.id }));
    chatlog.prepareLocal(card, { status: 'cloudApplied', command, commandId, targets, dedicatedReview: true });
    return Object.assign({}, result, { ok: true, status: 'cloudApplied', command, targets });
  })().finally(() => confirmations.delete(key));
  confirmations.set(key, pending);
  return pending;
}
async function executeConfirmedInner(card, operation, editedPayload) {
  const account = wx.getStorageSync('guyuji_openid');
  let receipt = chatlog.actionReceipt(card);
  if (editedPayload && receipt && receipt.status === 'new') {
    const initial = prepareCard(card);
    initial.card.payload = Object.assign({}, initial.card.payload, editedPayload, { recordId: initial.card.payload.recordId, recordIds: initial.card.payload.recordIds });
    chatlog.prepareLocal(card, { preparedCard: initial.card, targets: initial.targets, before: initial.before });
    receipt = chatlog.actionReceipt(card);
  }
  if (!receipt) {
    const initial = prepareCard(card);
    if (editedPayload) initial.card.payload = Object.assign({}, initial.card.payload, editedPayload, { recordId: initial.card.payload.recordId, recordIds: initial.card.payload.recordIds });
    const token = 'claim_' + Date.now().toString(36) + '_' + Array.from({ length: 5 }, () => Math.random().toString(36).slice(2, 12)).join('');
    chatlog.prepareLocal(card, { claimToken: token, preparedCard: initial.card, targets: initial.targets, before: initial.before, status: 'new' });
    receipt = chatlog.actionReceipt(card);
  }
  const claim = await chatlog.claimAction(card);
  if (wx.getStorageSync('guyuji_openid') !== account) throw new Error('account_changed');
  receipt = chatlog.actionReceipt(card) || receipt;
  if (!claim.claimed) {
    if (claim.action && claim.action.status === 'completed' || receipt && receipt.status === 'completed') { await chatlog.flush(); return { ok: true, duplicate: true, targets: receipt && receipt.targets || claim.action.targets || [] }; }
    const data = store.db();
    const collections = { plot: 'plots', season: 'seasons', cost: 'costs', log: 'logs', task: 'tasks', memory: 'memory' };
    if (receipt && receipt.claimToken && chatlog.targetsPresent(card, (target, actionId) => {
      const collection = collections[target.entityType];
      const item = collection ? data[collection].find(record => record.id === target.entityId) : target.entityType === 'recurring' ? store.recurring.get(target.entityId) : target.entityType === 'tags' ? data.tags : null;
      return item && (item.aiActions && item.aiActions[actionId] || item.aiActionId === actionId);
    })) { await chatlog.finishAction(card, receipt.claimToken, 'completed', receipt.targets); return { ok: true, duplicate: true, targets: receipt.targets }; }
    if (!claim.claimToken || !receipt || !receipt.claimToken || !receipt.before || receipt.before !== businessSnapshot() || receipt.status === 'uncertain') return { ok: false, uncertain: true, targets: claim.action && claim.action.targets || [] };
    await chatlog.call('resumeAction', { actionId: chatlog.actionKey(card), claimToken: receipt.claimToken, verifiedUnchanged: true });
  }
  const plan = receipt && receipt.preparedCard ? { card: receipt.preparedCard, targets: receipt.targets, before: receipt.before } : prepareCard(card);
  const claimToken = claim.claimToken || receipt.claimToken;
  chatlog.prepareLocal(card, { claimToken, preparedCard: plan.card, targets: plan.targets, before: plan.before, status: 'prepared' });
  await chatlog.call('prepareAction', { actionId: chatlog.actionKey(card), claimToken, targets: plan.targets });
  if (wx.getStorageSync('guyuji_openid') !== account) throw new Error('account_changed');
  chatlog.prepareLocal(card, { status: 'executing' });
  let result;
  try {
    result = operation ? await activity.withSource('ai', () => operation(plan.card)) : execute(plan.card);
    if (result && result.ok) markTargets(card, plan.targets);
  } catch (error) {
    await chatlog.finishAction(card, claimToken, 'uncertain', plan.targets);
    return { ok: false, uncertain: true, targets: plan.targets };
  }
  const status = result && result.ok ? 'completed' : plan.before === businessSnapshot() ? 'not_executed' : 'uncertain';
  if (status === 'completed') {
    activity.record('ai_action_confirmed', { source: 'ai', reqId: card.reqId || '', status: 'saved_local', entityType: plan.targets[0] && plan.targets[0].entityType || '', entityId: plan.targets[0] && plan.targets[0].entityId || '' });
  }
  await chatlog.finishAction(card, claimToken, status, plan.targets);
  return Object.assign({}, result, { uncertain: status === 'uncertain', targets: plan.targets });
}

// 补槽位后改写卡片（用量）
function fillCard(card, fill) {
  if (!card || card.type !== 'log.create') return card;
  const mats = (card.payload.materials || []).slice();
  const i = mats.findIndex(m => !m.rate);
  if (i < 0) return card;
  mats[i] = Object.assign({}, mats[i], { rate: fill.rate, unit: fill.unit || mats[i].unit });
  const seasons = card.payload.seasonIds.map(id => store.seasons.get(id)).filter(Boolean);
  const nc = cardLog(seasons, Object.assign({}, card.payload, { materials: mats }), card.payload.taskId);
  nc.id = card.id;
  return nc;
}

// 输入框上方的常用说法（按上下文）
function chipsFor(ctx) {
  if (ctx?.homeConversation) {
    const plot = store.plots.all()[0];
    return ['这几块地怎么管', '记今天的活', plot ? plot.name + '这季花了多少' : '本月地块支出'];
  }
  ctx = ctx || {};
  const visible = record => record && !record.deletedAt && !record.hidden;
  const missing = ['如何确认当前所选地块和种植季', '当前范围缺少哪些地块资料', '如何补齐当前范围的第一条农事'];
  if (ctx.ledgerRange || ctx.rangeSnapshot || ctx.scopeType === 'ledger') {
    const ledger = require('./ledger-range.js');
    const range = ledger.normalize(ctx.ledgerRange || ctx.rangeSnapshot?.range || { filter: { plotId: ctx.plotId || '', seasonId: ctx.seasonId || ctx.currentSeasonId || '' } });
    const filter = range.filter;
    const season = filter.seasonId && store.seasons.get(filter.seasonId);
    const plot = (filter.plotId || season?.plotId) && store.plots.get(filter.plotId || season.plotId);
    if (filter.seasonId && !visible(season) || (filter.plotId || season?.plotId) && !visible(plot) || season && filter.plotId && season.plotId !== filter.plotId) return missing;
    if (Array.isArray(filter.seasonIds) && filter.seasonIds.some(id => {
      const selected = store.seasons.get(id);
      return !visible(selected) || !visible(store.plots.get(selected.plotId));
    })) return missing;
    const label = ledger.title(range);
    const rows = ledger.rows(range).filter(visible);
    return [label + '的投入主要花在哪些类型',
      label + (rows.some(store.isDebtOpen) ? '有哪些未结款记录需要先处理' : '哪些记录的结款情况需要核对'),
      label + (rows.length ? '有哪些日期或归属值得核对' : '第一笔账需要补齐哪些信息')];
  }
  const plots = store.plots.all().filter(visible);
  const growing = store.seasons.growing().filter(season => visible(season) && plots.some(plot => plot.id === season.plotId));
  const openTasks = store.tasks.open().filter(task => visible(task) && task.title && growing.some(season => season.id === task.seasonId && (!task.plotId || task.plotId === season.plotId)));
  if (ctx.scopeType === 'allPlots' || !ctx.plotId && !ctx.seasonId && !ctx.taskId) {
    if (!plots.length) return ['第一块地需要补齐哪些位置资料', '记录作物和播种日需要哪些信息', '第一条农事需要记哪些内容'];
    const task = openTasks[0];
    const taskPlot = task && plots.find(plot => plot.id === growing.find(season => season.id === task.seasonId).plotId);
    return [growing.length ? '比较在种地块的作物，下一步各应重点检查什么' : '各地块的作物和播种日还需要补齐什么',
      task ? '比较各地块待办，' + taskPlot.name + '的「' + task.title + '」是否该优先做' : '各地块最近的农事记录还需要补齐什么',
      '汇总全部地块本月投入，主要花在哪些类型'];
  }
  const rc = resolveCtx(ctx);
  if (ctx.taskId && (!visible(rc.task) || !visible(rc.season) || rc.task.plotId && rc.task.plotId !== rc.season.plotId) || ctx.seasonId && (!visible(rc.season) || rc.season.id !== ctx.seasonId) || ctx.plotId && (!visible(store.plots.get(ctx.plotId)) || rc.plot?.id !== ctx.plotId)) return missing;
  const plot = rc.plot;
  if (!visible(plot)) return missing;
  const season = rc.season || store.seasons.current(plot.id) || store.seasons.byPlot(plot.id).find(visible);
  if (season && (!visible(season) || season.plotId !== plot.id)) return missing;
  const name = plot.name;
  if (!season) return [name + '需要补齐什么作物和播种日', name + '的位置怎么补齐才能看天气', name + '第一条农事应该记哪些内容'];
  const crop = C.CROPS.some(record => record.key === season.crop) ? C.cropOf(season.crop).name : '作物（待补齐）';
  const scope = name + (season.status === 'done' ? '往季' : '本季') + crop;
  if (rc.task) return [name + '的「' + rc.task.title + '」执行前要准备什么', name + '的「' + rc.task.title + '」需要核对什么天气窗口', name + '的「' + rc.task.title + '」完成后应记录什么'];
  const log = store.logs.bySeason(season.id).find(record => visible(record) && record.date && record.date <= U.today() && (record.ops || []).length);
  const task = openTasks.find(record => record.seasonId === season.id);
  return [season.sowDate ? scope + '（' + season.sowDate + '播种）' + (season.status === 'done' ? '复盘时应重点检查什么' : '下一步应重点检查什么') : scope + '的播种日需要怎样补齐',
    log ? scope + '在' + log.date + '记录的「' + log.ops.join('、') + '」后应核对哪些观察记录' : scope + '最近的农事日期和内容需要补齐什么',
    task ? name + '的待办「' + task.title + '」执行前要准备什么' : scope + '投入主要花在哪些类型'];
}

module.exports = { confirmationError, dedicatedRoute, ask, askImage, askFile, offlineAssist, retryRequest, resumeRequest, execute, executeConfirmed, executeReviewed, cancelConfirmed, responseResult, businessSnapshot, prepareCard, cardOperations, fillCard, chipsFor, resolveCtx, fromLLM, ACTIONS, AI_MODELS, AI_MODEL_KEY, modelChoice };

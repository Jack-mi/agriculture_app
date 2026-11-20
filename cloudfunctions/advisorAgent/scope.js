function allocations(cost) {
  if (Array.isArray(cost.allocationLedger)) return cost.allocationLedger.filter(item => cost.allocationKind === 'plot' ? item.attributionState !== 'unassigned' && item.plotId : item.attributionState === 'active').map(item => ({ seasonId: item.seasonId, plotId: item.plotId, amount: item.amountCents / 100 }));
  return Array.isArray(cost.allocations) && cost.allocations.length ? cost.allocations.filter(item => item && item.seasonId && Number.isFinite(+item.amount)) : cost.seasonId ? [{ seasonId: cost.seasonId, amount: +cost.amount || 0 }] : [];
}
function allocationPlotId(item, seasons) {
  if (item && item.plotId) return item.plotId;
  const season = (seasons || []).find(record => (record.id || record._id) === item.seasonId);
  return season && season.plotId || '';
}
function totalCents(cost) {
  if (Number.isSafeInteger(cost.totalCents)) return cost.totalCents;
  if (Array.isArray(cost.allocationLedger)) return cost.allocationLedger.reduce((sum, item) => sum + item.amountCents, 0);
  return allocations(cost).reduce((sum, item) => sum + Math.round(item.amount * 100), 0);
}
function paidCents(cost) {
  if (Array.isArray(cost.settlements)) return cost.settlements.reduce((sum, item) => sum + item.amountCents, 0) + (cost.legacyPaidCents || 0);
  if (cost.settlement && ['unknown', 'unpaid'].includes(cost.settlement.state)) return 0;
  return cost.debt ? Math.round((cost.debt.paidAmount || (cost.debt.settled ? totalCents(cost) / 100 : 0)) * 100) : totalCents(cost);
}
function debtOpen(cost) {
  if (cost.settlement) return ['unpaid', 'partial'].includes(cost.settlement.state) && totalCents(cost) > paidCents(cost);
  return !!cost.debt && !cost.debt.settled;
}
function scopedRemaining(cost, range, seasons) {
  const total = totalCents(cost), remaining = Math.max(0, total - paidCents(cost));
  const selectedItems = allocations(cost).filter(item => {
    if (range.filter.seasonId && item.seasonId !== range.filter.seasonId) return false;
    if (Array.isArray(range.filter.seasonIds) && !range.filter.seasonIds.includes(item.seasonId)) return false;
    return !range.filter.plotId || allocationPlotId(item, seasons) === range.filter.plotId;
  });
  const selected = new Set(selectedItems.map(item => item.seasonId));
  const selectedPlots = new Set(selectedItems.map(item => allocationPlotId(item, seasons)));
  const ledger = cost.allocationLedger || allocations(cost).map(item => ({ seasonId: item.seasonId, originSeasonId: item.seasonId, amountCents: Math.round(item.amount * 100), attributionState: 'active' }));
  const plot = cost.allocationKind === 'plot';
  const keyOf = item => plot ? item.originPlotId || item.plotId : item.originSeasonId || item.seasonId;
  const parts = ledger.slice().sort((left, right) => keyOf(left).localeCompare(keyOf(right)));
  const last = parts.filter(item => item.amountCents > 0).at(-1);
  const unscoped = !range.filter.seasonId && !range.filter.plotId && !Array.isArray(range.filter.seasonIds);
  let assigned = 0, sum = 0;
  parts.forEach(item => {
    const cents = !item.amountCents ? 0 : item === last ? remaining - assigned : Math.floor(remaining * item.amountCents / total);
    assigned += cents;
    if (unscoped || (plot ? item.attributionState !== 'unassigned' && selectedPlots.has(item.plotId) : item.attributionState === 'active' && selected.has(item.seasonId))) sum += cents;
  });
  return sum;
}
function rangeSnapshot(context, owner) {
  const snapshot = context && context.rangeSnapshot;
  if (snapshot === undefined || snapshot === null) return null;
  if (!snapshot || typeof snapshot !== 'object' || snapshot.version !== 1 || snapshot.owner !== owner || typeof snapshot.pending !== 'boolean' || !snapshot.range || !snapshot.range.filter || !Array.isArray(snapshot.records) || snapshot.records.length > 5000 || !Array.isArray(snapshot.seasons) || !Array.isArray(snapshot.plots) || !Number.isFinite(snapshot.capturedAt)) return { error: 'snapshot_invalid', message: '当前本机范围快照无效，未回退到云端旧账' };
  const ids = new Set();
  for (const record of snapshot.records) {
    if (!record || typeof record.id !== 'string' || !record.id || ids.has(record.id) || record._openid && record._openid !== owner || !/^[a-f0-9]{16}$/.test(record.businessVersion || '')) return { error: 'snapshot_invalid', message: '本机原记录编号、账号或版本无效，未回退到云端旧账' };
    const date = new Date(record.date + 'T00:00:00Z');
    const ledger = record.allocationLedger;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(record.date || '') || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== record.date || !['in', 'out'].includes(record.dir) || !Number.isSafeInteger(record.totalCents) || record.totalCents < 0 || !Array.isArray(ledger) || !ledger.length) return { error: 'snapshot_invalid', message: '本机原记录日期或金额缺损，未回退到云端旧账' };
    if (ledger.some(part => !part || !Number.isSafeInteger(part.amountCents) || part.amountCents < 0 || !['active', 'deletedSeason', 'unassigned'].includes(part.attributionState) || part.attributionState === 'active' && (record.allocationKind === 'plot' ? typeof part.plotId !== 'string' : typeof part.seasonId !== 'string')) || ledger.reduce((sum, part) => sum + part.amountCents, 0) !== record.totalCents) return { error: 'snapshot_invalid', message: '本机原记录分摊与原金额不一致，未回退到云端旧账' };
    ids.add(record.id);
  }
  return snapshot;
}
function normalize(context) {
  const range = context.rangeSnapshot && context.rangeSnapshot.range || context.ledgerRange || {};
  const filter = Object.assign({}, range.filter || {});
  if (!filter.seasonId && context.currentSeasonId) filter.seasonId = context.currentSeasonId;
  if (!filter.plotId && context.plotId) filter.plotId = context.plotId;
  return { filter, q: range.q || '', version: 1 };
}
async function freeze(db, owner, context) {
  const range = normalize(context || {});
  if (range.filter.currentGrowing && !Array.isArray(range.filter.seasonIds)) {
    range.filter.seasonIds = (await readAll(db, 'seasons', owner)).filter(season => !season.deletedAt && season.status === 'growing').map(season => season.id || season._id).sort();
  }
  return range;
}
function seasonMatches(season, range) {
  const filter = range.filter;
  return !season.deletedAt && (!filter.seasonId || (season.id || season._id) === filter.seasonId) && (!filter.plotId || season.plotId === filter.plotId) && (!Array.isArray(filter.seasonIds) || filter.seasonIds.includes(season.id || season._id));
}
function amount(cost, range, seasons) {
  const filter = range.filter;
  if (!filter.seasonId && !filter.plotId && !Array.isArray(filter.seasonIds)) return totalCents(cost) / 100;
  return allocations(cost).filter(item => {
    if (filter.seasonId && item.seasonId !== filter.seasonId) return false;
    if (Array.isArray(filter.seasonIds) && !filter.seasonIds.includes(item.seasonId)) return false;
    return !filter.plotId || allocationPlotId(item, seasons) === filter.plotId;
  }).reduce((total, item) => total + Math.round(+item.amount * 100), 0) / 100;
}
function matches(cost, range, seasons, plots) {
  const filter = range.filter;
  const scoped = amount(cost, range, seasons);
  if (cost.deletedAt || cost.deletedWithSeason) return false;
  if ((filter.seasonId || filter.plotId || Array.isArray(filter.seasonIds)) && !allocations(cost).some(item => (!filter.seasonId || item.seasonId === filter.seasonId) && (!Array.isArray(filter.seasonIds) || filter.seasonIds.includes(item.seasonId)) && (!filter.plotId || allocationPlotId(item, seasons) === filter.plotId))) return false;
  const direction = cost.dir === 'in' ? 'in' : 'out';
  if (filter.dir && filter.dir !== 'all' && direction !== filter.dir) return false;
  if (filter.cats && filter.cats.length && !filter.cats.includes(cost.cat)) return false;
  if (filter.subs && filter.subs.length && !filter.subs.includes(cost.sub)) return false;
  if (filter.amtMin !== '' && filter.amtMin !== null && filter.amtMin !== undefined && scoped < +filter.amtMin) return false;
  if (filter.amtMax !== '' && filter.amtMax !== null && filter.amtMax !== undefined && scoped > +filter.amtMax) return false;
  if (filter.from && cost.date < filter.from || filter.to && cost.date > filter.to) return false;
  if (filter.account && cost.account !== filter.account) return false;
  if (filter.onlyDebt && !debtOpen(cost)) return false;
  if (filter.onlyAttach && !(cost.attachments || []).length) return false;
  if (filter.onlyLinked && !cost.logId) return false;
  if (range.q) {
    const names = allocations(cost).map(item => {
      const season = seasons.find(record => (record.id || record._id) === item.seasonId);
      const plot = season && plots.find(record => (record.id || record._id) === season.plotId);
      return plot && plot.name || (plots.find(record => (record.id || record._id) === item.plotId) || {}).name || '';
    });
    const text = [cost.cat, cost.catName, cost.sub, cost.note, cost.settlement && cost.settlement.party, cost.debt && cost.debt.party, cost.date].concat(names).join(' ').toLowerCase();
    if (!text.includes(String(range.q).toLowerCase())) return false;
  }
  return true;
}
function summary(rows, range, seasons, categoryName) {
  const result = { income: 0, expense: 0, receivable: 0, payable: 0, settlementUnknown: 0, settlementUnknownCount: 0, count: rows.length, expenseByCat: [], incomeByCat: [] };
  const categories = { in: {}, out: {} };
  rows.forEach(cost => {
    const cents = Math.round(amount(cost, range, seasons) * 100);
    const direction = cost.dir === 'in' ? 'in' : 'out';
    result[direction === 'in' ? 'income' : 'expense'] += cents;
    if (cost.settlement && cost.settlement.state === 'unknown') { result.settlementUnknown += cents; result.settlementUnknownCount++; }
    const name = categoryName(cost);
    categories[direction][name] = (categories[direction][name] || 0) + cents;
    if (debtOpen(cost)) result[direction === 'in' ? 'receivable' : 'payable'] += scopedRemaining(cost, range, seasons);
  });
  ['income', 'expense', 'receivable', 'payable', 'settlementUnknown'].forEach(field => { result[field] /= 100; });
  result.net = Math.round((result.income - result.expense) * 100) / 100;
  result.financialBasis = 'accounting_difference';
  result.cashBalanceIncluded = false;
  result.finalOperatingProfitKnown = false;
  result.expenseByCat = Object.keys(categories.out).map(cat => ({ cat, total: categories.out[cat] / 100 }));
  result.incomeByCat = Object.keys(categories.in).map(cat => ({ cat, total: categories.in[cat] / 100 }));
  return result;
}
async function readAll(db, collection, openid) {
  const result = [];
  let cursor = '';
  for (;;) {
    const filter = { _openid: openid };
    if (cursor) filter._id = db.command.gt(cursor);
    const page = await db.collection(collection).where(filter).orderBy('_id', 'asc').limit(100).get();
    result.push(...page.data);
    if (page.data.length < 100) return result;
    const next = page.data[page.data.length - 1]._id;
    if (!next || next === cursor) throw new Error('pagination_stalled');
    cursor = next;
  }
}
function summaryReply(result, recoveredFrom = 'model_timeout') {
  const label = result.scopeLabel || (typeof result.scope === 'string' ? result.scope : result.scope && result.scope.filter && result.scope.filter.seasonId ? '指定种植季' : '当前查询范围');
  const money = value => Number(value || 0).toFixed(2);
  const source = result.source === 'cloud' ? '云端已读取记录' : result.source === 'local_pending_upload' ? '发送时的本机快照，部分记录待上传' : '发送时的本机快照';
  const explanation = recoveredFrom === 'evidence_guard' ? '模型解释含未核准的面积或用量，已省略该解释。' : '参谋等待超时，';
  const dates = result.scope && result.scope.filter || {};
  const period = dates.from || dates.to ? '（' + (dates.from || '起始不限') + ' 至 ' + (dates.to || '结束不限') + '）' : '';
  return explanation + '以下是本请求已查询并核对的账本汇总，不包含未完成的推断。\n' + label + period + '：收入 ' + money(result.income) + ' 元，支出 ' + money(result.expense) + ' 元，账面差额 ' + money(result.net) + ' 元；待收 ' + money(result.receivable) + ' 元，待付 ' + money(result.payable) + ' 元。\n来源：' + source + '，共 ' + result.count + ' 笔。';
}
module.exports = { freeze, seasonMatches, normalize, rangeSnapshot, amount, matches, summary, summaryReply, allocations, readAll, totalCents, paidCents, debtOpen, scopedRemaining };

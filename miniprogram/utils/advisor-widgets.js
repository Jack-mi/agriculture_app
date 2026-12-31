// A2UI 结构化卡片构建器：从真实 store 记录与 AI references 构建「待核对结款清单」等交互卡片
// 严格遵守：零臆造数据，所有待核对记录均来自本机真实 store.costs；结清必须走显式用户确认 + 权威业务命令
const C = require('./const.js');
const U = require('./util.js');

const DEBT_KEYWORDS = /结款|结清|未结|没结|待付|待收|核对|欠款|赊账|两清/;
const DEBT_TOOLS = /(?:^|:)(?:query_debts|query_costs|query_summary|query_finance)$/;

function plotNamesOf(cost, store) {
  const names = [];
  const allocs = store.costs.allocOf(cost) || [];
  allocs.forEach(a => {
    const plotId = store.costs.allocationPlotId ? store.costs.allocationPlotId(a) : (a.plotId || '');
    const plot = plotId && store.plots.get(plotId);
    if (plot && plot.name && names.indexOf(plot.name) < 0) names.push(plot.name);
  });
  return names.join('、');
}

function remainingCentsOf(cost, store) {
  if (store.businessDomain && typeof store.businessDomain.remainingCents === 'function') {
    return store.businessDomain.remainingCents(cost);
  }
  const total = store.allocTotal(cost);
  const paid = +(cost.debt && cost.debt.paidAmount) || 0;
  return Math.max(0, Math.round((total - paid) * 100));
}

function settlementItemView(cost, store, settledViaCard) {
  const isIncome = store.isIncome(cost);
  const open = store.isDebtOpen(cost);
  const remainingCents = open ? remainingCentsOf(cost, store) : 0;
  const totalAmount = store.allocTotal(cost);
  const displayAmount = open && remainingCents > 0 ? remainingCents / 100 : totalAmount;
  const plotName = plotNamesOf(cost, store);
  const party = (cost.settlement && cost.settlement.party) || (cost.debt && cost.debt.party) || '';
  const dateParts = String(cost.date || '').split('-');
  const dateLabel = dateParts.length === 3 ? (+dateParts[1]) + '/' + (+dateParts[2]) : (cost.date || '');
  const metaBits = [dateLabel, plotName, party].filter(Boolean);
  return {
    costId: cost.id,
    title: cost.sub || C.catOf(cost.cat).name || '未分类',
    dateLabel,
    plotName,
    party,
    meta: metaBits.join(' · '),
    dir: isIncome ? 'in' : 'out',
    badgeText: open ? (isIncome ? '待收' : '待付') : '已结清',
    amountText: U.money(displayAmount),
    remainingCents,
    settled: !open,
    settledViaCard: !!settledViaCard
  };
}

function matchesDebtContext(message, userQuestion) {
  const tools = Array.isArray(message.toolNames) ? message.toolNames : [];
  if (tools.some(name => /(?:^|:)query_debts$/.test(String(name || '')))) return true;
  const text = String(message.text || '') + ' ' + String(userQuestion || '');
  if (DEBT_KEYWORDS.test(text)) {
    if (tools.length === 0 || tools.some(name => DEBT_TOOLS.test(String(name || '')))) return true;
  }
  return false;
}

function buildSettlementCard(message, store, options) {
  if (!message || message.role !== 'ai' || message.status !== 'succeeded') return null;
  if (!store || !store.costs || !store.db) return null;
  const opts = options || {};
  if (!matchesDebtContext(message, opts.userQuestion)) return null;

  const settledIds = new Set(Array.isArray(opts.settledIds) ? opts.settledIds : []);
  const refs = Array.isArray(message.references) ? message.references : [];
  const candidates = [];
  const seen = new Set();

  refs.forEach(ref => {
    if (!ref || !ref.id || seen.has(ref.id)) return;
    const cost = store.costs.get(ref.id);
    if (!cost || cost.deletedAt) return;
    if (store.isDebtOpen(cost) || settledIds.has(cost.id)) {
      seen.add(cost.id);
      candidates.push(cost);
    }
  });

  if (!candidates.length) {
    const plotFilter = (message.effectiveScope && message.effectiveScope.plotId) || opts.plotId || '';
    const allCosts = (store.db().costs || []).filter(c => !c.deletedAt && (store.isDebtOpen(c) || settledIds.has(c.id)));
    allCosts.forEach(cost => {
      if (seen.has(cost.id)) return;
      if (plotFilter) {
        const allocs = store.costs.allocOf(cost) || [];
        const hit = allocs.some(a => (store.costs.allocationPlotId ? store.costs.allocationPlotId(a) : a.plotId) === plotFilter);
        if (!hit) return;
      }
      seen.add(cost.id);
      candidates.push(cost);
    });
  }

  if (!candidates.length) return null;

  candidates.sort((a, b) => {
    const aOpen = store.isDebtOpen(a) ? 0 : 1;
    const bOpen = store.isDebtOpen(b) ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    return String(b.date || '').localeCompare(String(a.date || ''));
  });

  const items = candidates.slice(0, 8).map(cost => settlementItemView(cost, store, settledIds.has(cost.id)));
  const openCount = items.filter(item => !item.settled).length;
  return {
    kind: 'settlement_list',
    title: '待核对结款清单',
    openCount,
    totalCount: items.length,
    items
  };
}

module.exports = {
  buildSettlementCard,
  matchesDebtContext,
  settlementItemView
};

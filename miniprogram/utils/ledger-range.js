const store = require('./store.js');
const C = require('./const.js');

function normalize(filter, query) {
  const input = filter && filter.filter ? filter : { filter: filter || {}, q: query || '' };
  const result = { filter: JSON.parse(JSON.stringify(input.filter || {})), q: String(input.q || '').trim(), version: 1 };
  if (result.filter.currentGrowing) result.filter.seasonIds = store.seasons.growing().map(season => season.id).sort();
  if (Array.isArray(result.filter.seasonIds)) result.filter.seasonIds = [...new Set(result.filter.seasonIds)].sort();
  return result;
}

function selectedAllocations(cost, range) {
  const filter = normalize(range).filter;
  return store.costs.allocOf(cost).filter(allocation => {
    if (filter.seasonId && allocation.seasonId !== filter.seasonId) return false;
    if (Array.isArray(filter.seasonIds) && !filter.seasonIds.includes(allocation.seasonId)) return false;
    return !filter.plotId || store.costs.allocationPlotId(allocation) === filter.plotId;
  });
}

function amountFor(cost, range) {
  const filter = normalize(range).filter;
  if (!filter.seasonId && !filter.plotId && !Array.isArray(filter.seasonIds)) return store.allocTotal(cost);
  return selectedAllocations(cost, range).reduce((total, allocation) => total + Math.round(allocation.amount * 100), 0) / 100;
}

function matches(cost, range) {
  const normalized = normalize(range);
  const filter = normalized.filter;
  if (cost.deletedAt) return false;
  const amount = amountFor(cost, normalized);
  if ((filter.seasonId || filter.plotId || Array.isArray(filter.seasonIds)) && !selectedAllocations(cost, normalized).length) return false;
  if (filter.dir && filter.dir !== 'all' && store.dirOf(cost) !== filter.dir) return false;
  if (filter.cats && filter.cats.length && !filter.cats.includes(cost.cat)) return false;
  if (filter.subs && filter.subs.length && !filter.subs.includes(cost.sub)) return false;
  if (filter.amtMin !== '' && filter.amtMin !== undefined && filter.amtMin !== null && amount < +filter.amtMin) return false;
  if (filter.amtMax !== '' && filter.amtMax !== undefined && filter.amtMax !== null && amount > +filter.amtMax) return false;
  if (filter.from && cost.date < filter.from || filter.to && cost.date > filter.to) return false;
  if (filter.onlyDebt && !store.isDebtOpen(cost)) return false;
  if (filter.onlyAttach && !(cost.attachments || []).length) return false;
  if (filter.onlyLinked && !cost.logId) return false;
  if (filter.account && cost.account !== filter.account) return false;
  if (normalized.q) {
    const plots = store.costs.allocOf(cost).map(allocation => {
      const plot = store.plots.get(store.costs.allocationPlotId(allocation));
      return plot ? plot.name : '';
    });
    const text = [cost.cat, C.catOf(cost.cat).name, cost.sub, cost.note, cost.settlement && cost.settlement.party, cost.debt && cost.debt.party, cost.date].concat(plots).join(' ').toLowerCase();
    if (!text.includes(normalized.q.toLowerCase())) return false;
  }
  return true;
}

function rows(range) { return store.costs.all(cost => matches(cost, range)); }

function summary(range, records) {
  const result = { income: 0, expense: 0, receivable: 0, payable: 0, settlementUnknown: 0, settlementUnknownCount: 0, count: 0 };
  (records || rows(range)).forEach(cost => {
    const cents = Math.round(amountFor(cost, range) * 100);
    result[store.isIncome(cost) ? 'income' : 'expense'] += cents;
    result.count++;
    if (store.businessDomain.settlementOf(cost).state === 'unknown') { result.settlementUnknown += cents; result.settlementUnknownCount++; }
    if (store.isDebtOpen(cost)) {
      const total = store.allocTotal(cost);
      const paid = Math.min(total, Math.max(0, store.businessDomain.paidCents(cost) / 100));
      const selectedSeasons = new Set(selectedAllocations(cost, range).map(item => item.seasonId));
      const selectedPlots = new Set(selectedAllocations(cost, range).map(item => store.costs.allocationPlotId(item)));
      const filter = normalize(range).filter;
      const unscoped = !filter.seasonId && !filter.plotId && !Array.isArray(filter.seasonIds);
      const remaining = store.businessDomain.remainingAllocations(cost).filter(item => {
        if (unscoped) return true;
        if (item.attributionState === 'unassigned') return false;
        if (cost.allocationKind === 'plot') return selectedPlots.has(item.plotId);
        return item.attributionState === 'active' && selectedSeasons.has(item.seasonId);
      }).reduce((sum, item) => sum + item.amountCents, 0);
      result[store.isIncome(cost) ? 'receivable' : 'payable'] += remaining;
    }
  });
  ['income', 'expense', 'receivable', 'payable', 'settlementUnknown'].forEach(field => { result[field] /= 100; });
  result.net = Math.round((result.income - result.expense) * 100) / 100;
  return result;
}

function title(range) {
  const filter = normalize(range).filter;
  const season = filter.seasonId && store.seasons.get(filter.seasonId);
  const plot = store.plots.get(filter.plotId || season && season.plotId || '');
  let label = season ? (plot && plot.name || '地块') + ' · ' + (season.status === 'done' ? '往季' : '在种季') + ' · ' + season.sowDate : filter.currentGrowing ? '全部在种季' : filter.plotId ? (plot && plot.name || '指定地块') + ' · 全部季' : Array.isArray(filter.seasonIds) ? '所选种植季' : '全部历史';
  if (filter.from || filter.to) label += ' · ' + (filter.from || '起始') + '至' + (filter.to || '今天');
  if (filter.dir && filter.dir !== 'all') label += ' · ' + (filter.dir === 'in' ? '收入' : '支出');
  if (filter.cats && filter.cats.length) label += ' · ' + filter.cats.map(key => C.catOf(key).name).join('、');
  if (filter.subs && filter.subs.length) label += ' · ' + filter.subs.join('、');
  if (filter.account) label += ' · 账户 ' + (store.accounts.name(filter.account) || '指定账户');
  const hasAmount = value => value !== '' && value !== null && value !== undefined;
  if (hasAmount(filter.amtMin)) label += ' · 金额≥¥' + filter.amtMin;
  if (hasAmount(filter.amtMax)) label += ' · 金额≤¥' + filter.amtMax;
  if (filter.onlyDebt) label += ' · 未结款';
  if (filter.onlyAttach) label += ' · 有附件';
  if (filter.onlyLinked) label += ' · 关联农事';
  if (normalize(range).q) label += ' · 搜索“' + normalize(range).q + '”';
  return label;
}

function snapshot(range) {
  const normalized = normalize(range);
  const records = rows(normalized);
  const selected = new Set(records.map(cost => cost.id));
  const commands = store.business.pending().filter(entry => entry.changes.some(change => change.collection === 'costs' && (selected.has(change.id) || change.previous && matches(change.previous, normalized))));
  const legacy = store.outbox().filter(entry => entry.col === 'costs' && (selected.has(entry.id) || entry.base && matches(entry.base, normalized)));
  return {
    version: 1, range: normalized, title: title(normalized), capturedAt: Date.now(), owner: store.db()._owner,
    source: 'local', pending: commands.length > 0 || legacy.length > 0, summary: summary(normalized, records),
    pendingCommands: commands.map(entry => ({ commandId: entry.command.commandId, status: entry.status, error: entry.error || '' })).concat(legacy.map(entry => ({ col: entry.col, id: entry.id, op: entry.op, version: entry.version, status: 'local_pending_upload' }))),
    seasons: store.seasons.all().map(season => ({ id: season.id, plotId: season.plotId, status: season.status })),
    plots: store.plots.all().map(plot => ({ id: plot.id, name: plot.name })),
    records: records.map(cost => ({ id: cost.id, date: cost.date, dir: store.dirOf(cost), cat: cost.cat, catName: C.catOf(cost.cat).name, sub: cost.sub || '', note: cost.note || '', account: cost.account || '', debt: cost.debt || null, settlement: store.businessDomain.settlementOf(cost), settlements: cost.settlements, legacyPaidCents: cost.legacyPaidCents, totalCents: store.businessDomain.totalCents(cost), allocationKind: cost.allocationKind, allocationLedger: store.businessDomain.ledgerOf(cost), calc: cost.calc ? JSON.parse(JSON.stringify(cost.calc)) : null, businessVersion: store.businessDomain.version(cost), logId: cost.logId || '', attachments: (cost.attachments || []).map(attachment => ({ name: attachment.name || '', fileID: attachment.fileID || '' })), allocations: store.costs.allocOf(cost), total: store.allocTotal(cost), amount: amountFor(cost, normalized), updatedAt: cost.updatedAt || 0 }))
  };
}

module.exports = { normalize, selectedAllocations, amountFor, matches, rows, summary, title, snapshot };

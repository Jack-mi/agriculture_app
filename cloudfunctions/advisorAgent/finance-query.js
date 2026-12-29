const scope = require('./scope');
const domain = require('./business-domain');

function monthRange(period) {
  const year = Number(period.slice(0, 4)), month = Number(period.slice(5, 7));
  return { from: period + '-01', to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
}
function shiftMonth(period, offset) {
  const date = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}
function rounded(value) { return Math.round(value * 100) / 100; }

async function queryFinance(options) {
  const { db, openid, args, context, activeRange, catName } = options;
  const localSnapshot = scope.rangeSnapshot(context, openid);
  if (localSnapshot && localSnapshot.error) return localSnapshot;
  const kind = args.kind || 'all';
  if (!['month', 'year', 'season', 'all'].includes(kind)) return { error: 'badargs' };
  if (args.period && (kind === 'month' && !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(args.period) || kind === 'year' && !/^\d{4}$/.test(args.period))) return { error: 'badargs' };
  const today = context.today || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const [costs, seasons, plots, rawTags] = localSnapshot ? [localSnapshot.records, localSnapshot.seasons, localSnapshot.plots, null] : await Promise.all(['costs', 'seasons', 'plots'].map(collection => scope.readAll(db, collection, openid)).concat(db.collection('tags').where({ _openid: openid }).limit(1).get().then(result => result.data[0] || {})));
  const filter = Object.assign({}, activeRange.filter);
  const expandHistory = args.includeHistory === true && !localSnapshot;
  if (expandHistory) {
    delete filter.currentGrowing;
    delete filter.seasonIds;
    delete filter.seasonId;
  }
  const effectiveActiveRange = { filter, q: activeRange.q || '', version: 1 };
  let period = args.period || (kind === 'year' ? today.slice(0, 4) : today.slice(0, 7));
  if (kind === 'season') {
    const seasonId = args.seasonId || filter.seasonId;
    const season = seasons.find(record => (record.id || record._id) === seasonId);
    if (!season || !scope.seasonMatches(season, effectiveActiveRange)) return { error: 'scope_mismatch', scope: activeRange };
    filter.seasonId = seasonId;
    period = '';
  } else if (kind === 'month') Object.assign(filter, monthRange(period));
  else if (kind === 'year') Object.assign(filter, { from: period + '-01-01', to: period + '-12-31' });
  else { period = ''; }
  if (activeRange.filter.from && (!filter.from || filter.from < activeRange.filter.from)) filter.from = activeRange.filter.from;
  if (activeRange.filter.to && (!filter.to || filter.to > activeRange.filter.to)) filter.to = activeRange.filter.to;
  const range = { filter, q: activeRange.q || '', version: 1 };
  const rows = costs.filter(cost => scope.matches(cost, range, seasons, plots));
  const summary = scope.summary(rows, range, seasons, catName);
  const trend = [];
  const trendEnd = kind === 'year' ? period + '-12' : kind === 'month' ? period : today.slice(0, 7);
  const trendRange = { ...range, filter: { ...range.filter, from: monthRange(shiftMonth(trendEnd, -5)).from, to: monthRange(trendEnd).to } };
  if (activeRange.filter.from && trendRange.filter.from < activeRange.filter.from) trendRange.filter.from = activeRange.filter.from;
  if (activeRange.filter.to && trendRange.filter.to > activeRange.filter.to) trendRange.filter.to = activeRange.filter.to;
  for (let offset = -5; offset <= 0; offset++) {
    const ym = shiftMonth(trendEnd, offset), dates = monthRange(ym);
    const monthlyRange = { ...trendRange, filter: { ...trendRange.filter, from: dates.from < trendRange.filter.from ? trendRange.filter.from : dates.from, to: dates.to > trendRange.filter.to ? trendRange.filter.to : dates.to } };
    const monthly = costs.filter(cost => scope.matches(cost, monthlyRange, seasons, plots));
    const value = scope.summary(monthly, monthlyRange, seasons, catName);
    trend.push({ ym, income: value.income, expense: value.expense, net: value.net });
  }
  const tags = domain.normalizeTags(rawTags);
  const singlePlotHome = Boolean(context.homeConversation && context.plotId);
  const viewOnly = localSnapshot || singlePlotHome;
  const accounts = viewOnly ? [] : domain.accountSummary({ tags, costs }, today);
  const cashComplete = !viewOnly && accounts.every(account => account.balance !== null);
  const cash = cashComplete ? rounded(accounts.reduce((sum, account) => sum + account.balance, 0)) : null;
  const stockComplete = !viewOnly && tags.stock.every(item => Number.isFinite(Number(item.onHand)) && (item.costCents !== null && item.costCents !== undefined || Number.isFinite(Number(item.lastPrice)) && Number(item.lastPrice) > 0 || Number(item.onHand) === 0) && !['partial', 'unknown'].includes(item.valuationQuality));
  const stockKnownValue = rounded(tags.stock.reduce((sum, item) => sum + (item.costCents !== null && item.costCents !== undefined ? item.costCents / 100 : item.knownCostCents !== null && item.knownCostCents !== undefined ? item.knownCostCents / 100 : Number(item.onHand) * Number(item.lastPrice) || 0), 0));
  const stockValue = stockComplete ? stockKnownValue : null;
  const allRange = { filter: {}, q: '', version: 1 };
  const overall = scope.summary(costs.filter(cost => scope.matches(cost, allRange, seasons, plots)), allRange, seasons, catName);
  const assets = cash === null || stockValue === null ? null : rounded(cash + stockValue + overall.receivable);
  const versions = (singlePlotHome ? [['costs', rows]] : localSnapshot ? [['costs', costs]] : [['tags', [rawTags]], ['costs', costs], ['seasons', seasons], ['plots', plots]]).flatMap(([collection, records]) => records.map(record => ({ collection, id: collection === 'tags' ? 'tags' : record.id || record._id, version: localSnapshot && /^[a-f0-9]{16}$/.test(record.businessVersion || '') ? record.businessVersion : domain.version(collection === 'tags' ? tags : record) })));
  return {
    scope: { kind, period, seasonId: filter.seasonId || '', from: filter.from || '', to: filter.to || '' }, source: localSnapshot ? localSnapshot.pending ? 'local_pending_upload' : 'local_snapshot' : 'cloud', complete: !localSnapshot, capturedAt: localSnapshot ? localSnapshot.capturedAt : Date.now(),
    ...(expandHistory ? { scopeExpanded: 'historical_seasons' } : {}),
    truncated: rows.length > 15, recordCount: rows.length, warnings: (localSnapshot ? ['finance_snapshot_partial', 'account_balance_not_in_snapshot', 'stock_value_not_in_snapshot'] : []).concat(cashComplete ? [] : ['account_incomplete']).concat(stockComplete ? [] : ['stock_value_incomplete']),
    summary, trend, trendScope: { ...trendRange, months: 6, dateBasis: 'cost.date' },
    balance: { cash, stockValue, receivable: viewOnly ? null : overall.receivable, payable: viewOnly ? null : overall.payable, assets, liabilities: viewOnly ? null : overall.payable, net: assets === null ? null : rounded(assets - overall.payable) },
    balanceScope: singlePlotHome ? 'not_in_plot_scope' : 'account_all_history',
    accounts,
    stockValuation: { complete: stockComplete, knownValue: viewOnly ? null : stockKnownValue, source: viewOnly ? 'not_in_scope' : 'current_stock_reference', observedAt: today },
    references: rows.slice(0, 15).map(cost => ({ kind: 'cost', id: cost.id || cost._id, updatedAt: cost.updatedAt || 0 })),
    sourceRefs: versions.map(({ collection, id }) => ({ collection, id })),
    observedVersions: versions
  };
}

module.exports = { queryFinance, monthRange, shiftMonth };

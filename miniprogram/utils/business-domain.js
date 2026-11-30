const MONEY_MAX = 9999999999;
const DEFAULT_TAGS = require('./business-defaults.js');
const COLLECTIONS = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'weather', 'tags'];
const STATES = ['unknown', 'unpaid', 'partial', 'paid'];
const STAGE_REFERENCES = {
  wheat: [
    { key: 'sow', name: '播种', gdd: 0, tip: '刚播下' },
    { key: 'emerge', name: '出苗期', gdd: 120, tip: '大部分苗露出地面 2 公分' },
    { key: 'leaf3', name: '三叶期', gdd: 220, tip: '主茎第三片叶伸出一半' },
    { key: 'tiller', name: '分蘖期', gdd: 380, tip: '叶腋长出第一个分蘖' },
    { key: 'winter', name: '越冬期', gdd: 560, tip: '日均温降到 0℃ 以下，停止生长' },
    { key: 'green', name: '返青期', gdd: 700, tip: '开春新叶转绿、开始生长' },
    { key: 'joint', name: '拔节期', gdd: 950, tip: '基部第一节间伸长 1.5–2 公分' },
    { key: 'head', name: '抽穗期', gdd: 1350, tip: '麦穗从旗叶鞘里露出一半' },
    { key: 'fill', name: '灌浆期', gdd: 1550, tip: '籽粒开始长饱' },
    { key: 'mature', name: '成熟期', gdd: 2050, tip: '籽粒变硬、茎叶变黄' }
  ],
  corn: [
    { key: 'sow', name: '播种', gdd: 0, tip: '刚播下' },
    { key: 'emerge', name: '出苗期', gdd: 70, tip: '幼苗露出地面 2 公分' },
    { key: 'joint', name: '拔节期', gdd: 380, tip: '茎基部节间开始伸长' },
    { key: 'trumpet', name: '大喇叭口期', gdd: 640, tip: '上部叶片呈喇叭口状' },
    { key: 'tassel', name: '抽雄期', gdd: 820, tip: '雄穗从顶叶露出' },
    { key: 'silk', name: '吐丝期', gdd: 880, tip: '雌穗花丝吐出' },
    { key: 'fill', name: '灌浆期', gdd: 1050, tip: '籽粒开始长饱' },
    { key: 'milk', name: '乳熟期', gdd: 1250, tip: '籽粒挤出乳白浆' },
    { key: 'mature', name: '完熟期', gdd: 1480, tip: '乳线消失、籽粒基部出现黑层' }
  ]
};
const COMMANDS = ['plot.create', 'plot.update', 'plot.locate', 'plot.remove', 'season.start', 'season.update', 'stage.calibrate', 'season.remove', 'season.restore', 'season.purge', 'cost.create', 'cost.update', 'cost.remove', 'grainSale.create', 'grainSale.update', 'debt.settle', 'debt.unsettle', 'log.create', 'log.update', 'log.remove', 'log.correctAppliedUsage', 'task.create', 'task.update', 'task.complete', 'task.dismiss', 'task.reopen', 'harvest.upsert', 'stock.initialize', 'stock.item.create', 'stock.item.update', 'stock.item.remove', 'stock.move', 'stock.movement.update', 'budget.set', 'recurring.create', 'recurring.update', 'recurring.toggle', 'recurring.remove', 'recurring.recordOccurrence', 'recurring.releaseOccurrence', 'accounts.update', 'configuration.apply', 'weather.correct', 'weather.reset', 'recycle.restore', 'recycle.purge', 'recycle.empty', 'memory.create', 'memory.update', 'memory.forget', 'profile.update'];
const DEFAULT_VARIETIES = { wheat: ['济麦22', '济麦44', '烟农1212', '山农29', '鲁原502', '青农2号'], corn: ['登海605', '郑单958', '先玉335', '京科968', '裕丰303', '迪卡517'], peanut: ['花育25', '山花9号'] };
const DEFAULT_TILLAGE = ['旋耕', '深翻', '深松', '免耕', '秸秆还田'];
const LOG_COLORS = ['#2E5B34', '#6B8E23', '#2F6F9F', '#C98B1E', '#C4532B', '#6B5B95', '#8A6D3B', '#B0476E', '#5E6656'];

function fail(code, field) { throw Object.assign(new Error(code), { code, field: field || '' }); }
function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
function normalizeTags(input) {
  const tags = Object.assign(clone(DEFAULT_TAGS), clone(input || {}));
  ['stock', 'stockMoves', 'recurring', 'templates', 'income', 'log', 'accounts'].forEach(field => { if (!Array.isArray(tags[field])) tags[field] = clone(DEFAULT_TAGS[field]); });
  if (!tags.cost) tags.cost = clone(DEFAULT_TAGS.cost);
  if (tags.accountsVer !== DEFAULT_TAGS.accountsVer) {
    DEFAULT_TAGS.accounts.forEach((account, index) => {
      if (tags.accounts.some(item => item.name === account.name)) return;
      let position = 0;
      for (let earlier = index - 1; earlier >= 0; earlier--) {
        const previous = tags.accounts.findIndex(item => item.name === DEFAULT_TAGS.accounts[earlier].name);
        if (previous >= 0) { position = previous + 1; break; }
      }
      tags.accounts.splice(position, 0, clone(account));
    });
    tags.accountsVer = DEFAULT_TAGS.accountsVer;
  }
  tags.log.forEach(item => {
    if (!Array.isArray(item.fields)) { const defaults = DEFAULT_TAGS.log.find(existing => existing.name === item.name); item.fields = defaults ? defaults.fields.slice() : []; item.matType = defaults ? defaults.matType : ''; }
  });
  tags.stock = tags.stock.map(item => Object.assign({}, item, { id: item.id || 'stock_' + fingerprint({ name: item.name, unit: item.unit }) }));
  return tags;
}
function moneyCents(value, signed) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  if (!(signed ? /^-?\d+(?:\.\d{1,2})?$/ : /^\d+(?:\.\d{1,2})?$/).test(text)) fail('VALIDATION', 'amount');
  const negative = text.startsWith('-');
  const parts = text.replace(/^-/, '').split('.');
  const result = Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(result) || result > MONEY_MAX) fail('VALIDATION', 'amount');
  return negative ? -result : result;
}
function decimal(value, positive) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(text)) fail('VALIDATION', 'quantity');
  const result = Number(text);
  if (!Number.isFinite(result) || result > 1000000000 || positive && result <= 0) fail('VALIDATION', 'quantity');
  return result;
}
function expressionCents(text) {
  const source = String(text).replace(/\s/g, '');
  if (!/^\d+(?:\.\d{1,2})?(?:[+-]\d+(?:\.\d{1,2})?)*$/.test(source)) fail('VALIDATION', 'expr');
  const result = source.match(/[+-]?\d+(?:\.\d{1,2})?/g).reduce((total, part) => total + (part.startsWith('-') ? -1 : 1) * moneyCents(part.replace(/^[+-]/, '')), 0);
  if (!Number.isSafeInteger(result) || result < 0 || result > MONEY_MAX) fail('VALIDATION', 'expr');
  return result;
}
function calculatedCents(calc) {
  if (!calc || calc.mode === 'fixed') return null;
  if (!['perMu', 'perMuPrice', 'perDay', 'perJin'].includes(calc.mode)) fail('VALIDATION', 'calc.mode');
  const price = calc.unitPriceDecimal === undefined ? calc.unitPrice : calc.unitPriceDecimal;
  let quantity = ['perMu', 'perMuPrice'].includes(calc.mode) ? calc.areaMuDecimal === undefined ? calc.mu : calc.areaMuDecimal : calc.quantityDecimal === undefined ? calc.mode === 'perDay' ? calc.people : calc.qty : calc.quantityDecimal;
  if (calc.mode === 'perDay' && (calc.peopleDecimal !== undefined || calc.daysDecimal !== undefined)) {
    const personDays = decimal(calc.peopleDecimal, true) * decimal(calc.daysDecimal, true);
    if (!Number.isSafeInteger(personDays * 1000000) || personDays > 1000000000 || quantity !== undefined && Math.abs(decimal(quantity, true) - personDays) > 0.000001) fail('VALIDATION', 'personDays');
    quantity = String(personDays);
  }
  const scaled = value => {
    const parsed = decimal(value, false), text = String(value), pieces = text.split('.');
    const digits = (pieces[1] || '').length;
    const integer = Number(pieces.join(''));
    return { integer, denominator: Math.pow(10, digits), parsed };
  };
  const unit = scaled(price), count = scaled(quantity);
  const numerator = unit.integer * count.integer * 100;
  const denominator = unit.denominator * count.denominator;
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) fail('VALIDATION', 'calculationPrecision');
  return Math.floor((numerator + denominator / 2) / denominator);
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  const result = {};
  Object.keys(value).sort().forEach(field => {
    if (value[field] !== undefined && !['_id', '_openid', '_owner', '_outbox', '_sync', 'recordVersion', 'businessVersion', 'syncRevision', 'revision', 'updatedAt', 'createdAt', 'localPath', 'fileID', 'uploadFailed', 'attachmentRevision', 'aiActions', 'aiActionId'].includes(field)) result[field] = stable(value[field]);
  });
  return result;
}
function fingerprint(value) {
  const text = JSON.stringify(stable(value));
  let first = 2166136261;
  let second = 5381;
  for (let index = 0; index < text.length; index++) {
    first = Math.imul(first ^ text.charCodeAt(index), 16777619);
    second = Math.imul(second, 33) ^ text.charCodeAt(index);
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}
function version(record) {
  if (!record) return null;
  if (!record.deletionInfo || !Array.isArray(record.deletionInfo.shares)) return fingerprint(record);
  const normalized = clone(record);
  normalized.deletionInfo.shares.sort((left, right) => String(left.costId).localeCompare(String(right.costId)));
  return fingerprint(normalized);
}
function versionMatches(record, expected) { return version(record) === expected || record && record.deletionInfo && Array.isArray(record.deletionInfo.shares) && fingerprint(record) === expected; }
function validId(id) { if (typeof id !== 'string' || !/^[\w@#.:/-]{1,160}$/.test(id)) fail('VALIDATION', 'id'); return id; }
function validDate(date, today, future) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Number.isFinite(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date || !future && date > today) fail('VALIDATION', 'date');
  return date;
}
function keysAllowed(payload, fields) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(field => !fields.includes(field) || ['__proto__', 'constructor', 'prototype'].includes(field))) fail('VALIDATION', 'payload');
}
function totalCents(cost) {
  if (Number.isSafeInteger(cost.totalCents)) return cost.totalCents;
  if (Array.isArray(cost.allocationLedger)) return cost.allocationLedger.reduce((sum, item) => sum + item.amountCents, 0);
  if (Array.isArray(cost.allocations) && cost.allocations.length) return cost.allocations.reduce((sum, item) => sum + moneyCents(item.amount), 0);
  return moneyCents(cost.amount || 0);
}
function ledgerOf(cost) {
  if (Array.isArray(cost.allocationLedger)) return clone(cost.allocationLedger);
  const list = cost.allocations && cost.allocations.length ? cost.allocations : cost.seasonId ? [{ seasonId: cost.seasonId, amount: cost.amount }] : [];
  return list.map(item => ({ seasonId: item.seasonId, originSeasonId: item.seasonId, amountCents: moneyCents(item.amount), attributionState: 'active' }));
}
function allocationKindOf(cost) { return cost && cost.allocationKind === 'plot' ? 'plot' : 'season'; }
function seasonForPlotDate(plotId, date, seasons) {
  const candidates = (seasons || []).filter(season => !season.deletedAt && season.plotId === plotId && season.sowDate <= date && (!season.harvestDate || date <= season.harvestDate));
  return candidates.length === 1 ? candidates[0].id : null;
}
function activeAllocations(cost) {
  const plot = allocationKindOf(cost) === 'plot';
  return ledgerOf(cost).filter(item => plot ? item.attributionState !== 'unassigned' && item.plotId : item.attributionState === 'active').map(item => plot ? { seasonId: item.seasonId, plotId: item.plotId, amount: item.amountCents / 100 } : { seasonId: item.seasonId, amount: item.amountCents / 100 });
}
function settlementOf(cost) {
  if (cost.settlement && STATES.includes(cost.settlement.state)) return clone(cost.settlement);
  if (!cost.debt) return { state: 'paid', party: '', source: 'legacy' };
  const paid = moneyCents(cost.debt.paidAmount || 0);
  return { state: cost.debt.settled ? 'paid' : paid > 0 ? 'partial' : 'unpaid', party: cost.debt.party || '', dueDate: cost.debt.dueDate || '', source: 'legacy' };
}
function paidCents(cost) {
  if (Array.isArray(cost.settlements)) return cost.settlements.reduce((sum, item) => sum + item.amountCents, 0) + (cost.legacyPaidCents || 0);
  if (cost.settlement && ['unknown', 'unpaid'].includes(cost.settlement.state)) return 0;
  if (cost.settlement && cost.settlement.state === 'partial' && !cost.debt) return cost.settlement.paidCents || 0;
  return cost.debt ? moneyCents(cost.debt.paidAmount || (cost.debt.settled ? totalCents(cost) / 100 : 0)) : totalCents(cost);
}
function remainingCents(cost) { return settlementOf(cost).state === 'unknown' ? null : Math.max(0, totalCents(cost) - paidCents(cost)); }
function splitCents(total, entries) {
  if (!Number.isSafeInteger(total) || total < 0) fail('VALIDATION', 'totalCents');
  const sorted = entries.map(item => ({ key: item.key, weight: Number(item.weight) })).sort((left, right) => left.key.localeCompare(right.key));
  if (sorted.some(item => !Number.isFinite(item.weight) || item.weight < 0) || new Set(sorted.map(item => item.key)).size !== sorted.length) fail('ALLOCATION_MISMATCH');
  const positive = sorted.filter(item => item.weight > 0), weight = positive.reduce((sum, item) => sum + item.weight, 0);
  if (!weight) fail('ALLOCATION_MISMATCH');
  let assigned = 0;
  return sorted.map(item => {
    const cents = item.weight === 0 ? 0 : item === positive[positive.length - 1] ? total - assigned : Math.floor(total * item.weight / weight);
    assigned += cents;
    return { key: item.key, amountCents: cents };
  });
}
function remainingAllocations(cost) {
  const remaining = remainingCents(cost);
  if (remaining === null) return [];
  const ledger = ledgerOf(cost);
  const plot = allocationKindOf(cost) === 'plot';
  const keyOf = item => plot ? item.originPlotId || item.plotId : item.originSeasonId || item.seasonId;
  if (!remaining) return ledger.map(item => Object.assign({}, item, { amountCents: 0 }));
  const split = splitCents(remaining, ledger.map(item => ({ key: keyOf(item), weight: item.amountCents })));
  return ledger.map(item => Object.assign({}, item, { amountCents: split.find(part => part.key === keyOf(item)).amountCents }));
}
function grainQuantity(cost, seasonId) {
  if ((cost.category || cost.cat) !== 'grain' || cost.dir !== 'in') return { quantity: 0, known: true };
  if (cost.grainQuantityStatus === 'unknown' || cost.grainQuantityStatus === 'conflict') return { quantity: null, known: false };
  const active = ledgerOf(cost).filter(item => item.attributionState === 'active');
  if (!active.some(item => item.seasonId === seasonId)) return { quantity: 0, known: true };
  if (Array.isArray(cost.grainAllocations)) {
    if (new Set(cost.grainAllocations.map(allocation => allocation.seasonId)).size !== cost.grainAllocations.length) return { quantity: null, known: false };
    if (cost.grainAllocations.some(allocation => !/^\d+(?:\.\d{1,6})?$/.test(String(allocation.quantityJinDecimal)) || !Number.isFinite(Number(allocation.quantityJinDecimal)) || Number(allocation.quantityJinDecimal) < 0)) return { quantity: null, known: false };
    const sum = cost.grainAllocations.reduce((total, allocation) => total + Number(allocation.quantityJinDecimal), 0);
    if (cost.soldQtyJinDecimal !== undefined && cost.soldQtyJinDecimal !== null && Math.abs(sum - Number(cost.soldQtyJinDecimal)) > 0.000001) return { quantity: null, known: false };
    const item = cost.grainAllocations.find(allocation => allocation.seasonId === seasonId);
    if (cost.saleQtyAllocations && !cost.legacyGrainSuperseded) {
      if (!Array.isArray(cost.saleQtyAllocations) || new Set(cost.saleQtyAllocations.map(allocation => allocation.seasonId)).size !== cost.saleQtyAllocations.length || cost.saleQtyAllocations.length !== cost.grainAllocations.length || cost.grainAllocations.some(allocation => { const legacy = cost.saleQtyAllocations.find(part => part.seasonId === allocation.seasonId); return !legacy || Math.abs(Number(legacy.qty === undefined ? legacy.quantity : legacy.qty) - Number(allocation.quantityJinDecimal)) > 0.000001; })) return { quantity: null, known: false };
    }
    if (cost.calc && cost.calc.mode === 'perJin' && !cost.legacyGrainSuperseded) {
      const calcQuantity = cost.calc.quantityDecimal === undefined ? cost.calc.qty : cost.calc.quantityDecimal;
      if (cost.calc.unit && cost.calc.unit !== '斤' || calcQuantity !== undefined && Math.abs(Number(calcQuantity) - sum) > 0.000001) return { quantity: null, known: false };
    }
    return item ? { quantity: decimal(item.quantityJinDecimal, false), known: true } : { quantity: null, known: false };
  }
  if (Array.isArray(cost.saleQtyAllocations)) {
    const keys = cost.saleQtyAllocations.map(allocation => allocation.seasonId);
    const quantityOf = allocation => allocation.qty === undefined ? allocation.quantity : allocation.qty;
    if (new Set(keys).size !== keys.length || cost.saleQtyAllocations.some(allocation => !/^\d+(?:\.\d{1,6})?$/.test(String(quantityOf(allocation))) || !Number.isFinite(Number(quantityOf(allocation))) || Number(quantityOf(allocation)) < 0 || !ledgerOf(cost).some(part => (part.originSeasonId || part.seasonId) === allocation.seasonId))) return { quantity: null, known: false };
    const allocated = cost.saleQtyAllocations.reduce((total, allocation) => total + Number(quantityOf(allocation)), 0);
    const totals = [];
    if (cost.soldQtyJinDecimal !== undefined && cost.soldQtyJinDecimal !== null) totals.push(cost.soldQtyJinDecimal);
    if (cost.calc && cost.calc.mode === 'perJin' && !cost.legacyGrainSuperseded) {
      if (cost.calc.unit && cost.calc.unit !== '斤') return { quantity: null, known: false };
      totals.push(cost.calc.quantityDecimal === undefined ? cost.calc.qty : cost.calc.quantityDecimal);
    }
    if (totals.some(total => !/^\d+(?:\.\d{1,6})?$/.test(String(total)) || !Number.isFinite(Number(total)) || Math.abs(Number(total) - allocated) > 0.000001)) return { quantity: null, known: false };
    const item = cost.saleQtyAllocations.find(allocation => allocation.seasonId === seasonId);
    if (item) return { quantity: Number(item.qty === undefined ? item.quantity : item.qty), known: Number.isFinite(Number(item.qty === undefined ? item.quantity : item.qty)) };
  }
  if (cost.calc && cost.calc.unit && cost.calc.unit !== '斤') return { quantity: null, known: false };
  const quantity = cost.soldQtyJinDecimal === null ? null : cost.soldQtyJinDecimal !== undefined ? Number(cost.soldQtyJinDecimal) : cost.calc && cost.calc.mode === 'perJin' ? Number(cost.calc.qty === undefined ? cost.calc.quantityDecimal : cost.calc.qty) : null;
  return active.length === 1 && quantity !== null && Number.isFinite(quantity) && quantity >= 0 ? { quantity, known: true } : { quantity: null, known: false };
}
function accountSummary(snapshot, cutoff, filter) {
  const until = cutoff || '9999-12-31';
  return (snapshot.tags.accounts || []).map(account => {
    let income = 0, expense = 0, balanceIncome = 0, balanceExpense = 0, missing = 0, count = 0;
    const openingKnown = account.openingKnown === true;
    const boundary = account.openingAsOfAt || (account.openingDate ? account.openingDate + 'T00:00:00' : '');
    (snapshot.costs || []).filter(cost => !cost.deletedAt).forEach(cost => {
      const payments = cost.settlements || [];
      if (!payments.length && paidCents(cost) && cost.account === account.key) missing++;
      payments.filter(payment => payment.accountKey === account.key && payment.occurredOn <= until).forEach(payment => {
        if (!filter || filter(Object.assign({}, cost, { date: payment.occurredOn }))) {
          count++;
          if (cost.dir === 'in') income += payment.amountCents;
          else expense += payment.amountCents;
        }
        let include = true;
        if (boundary) {
          const day = boundary.slice(0, 10);
          if (payment.occurredOn < day) include = false;
          else if (payment.occurredOn === day && account.openingAsOfAt) {
            if (payment.occurredAt) include = payment.occurredAt > boundary;
            else if (payment.openingInclusion && payment.openingInclusion.openingRevision === account.openingRevision) include = payment.openingInclusion.included === false;
            else { missing++; include = false; }
          }
        }
        if (include) {
          if (cost.dir === 'in') balanceIncome += payment.amountCents;
          else balanceExpense += payment.amountCents;
        }
      });
    });
    const opening = openingKnown ? account.openingCents === undefined ? moneyCents(account.init || 0, true) : account.openingCents : 0;
    const complete = openingKnown && !!boundary && !missing;
    return { key: account.key, name: account.name, init: opening / 100, count, income: income / 100, expense: expense / 100, netChange: (income - expense) / 100, balance: complete ? (opening + balanceIncome - balanceExpense) / 100 : null, complete, missing, openingKnown };
  });
}
function collectionRecord(snapshot, col, id) {
  if (col === 'tags') return snapshot.tags;
  if (col === 'weather') { const split = id.indexOf('@'); return (snapshot.weather[id.slice(0, split)] || {})[id.slice(split + 1)] || null; }
  return (snapshot[col] || []).find(item => item.id === id) || null;
}
function plotRemovalImpact(snapshot, plotId) {
  if (!collectionRecord(snapshot, 'plots', plotId)) fail('RECORD_NOT_FOUND', plotId);
  const seasonIds = (snapshot.seasons || []).filter(record => record.plotId === plotId).map(record => record.id);
  const targets = [{ collection: 'plots', id: plotId }];
  seasonIds.forEach(id => targets.push({ collection: 'seasons', id }));
  ['logs', 'tasks'].forEach(collection => (snapshot[collection] || []).filter(record => seasonIds.includes(record.seasonId)).forEach(record => targets.push({ collection, id: record.id })));
  (snapshot.costs || []).filter(record => ledgerOf(record).some(allocation => seasonIds.includes(allocation.seasonId))).forEach(record => targets.push({ collection: 'costs', id: record.id }));
  Object.keys((snapshot.weather || {})[plotId] || {}).forEach(date => targets.push({ collection: 'weather', id: plotId + '@' + date }));
  targets.sort((left, right) => (left.collection + ':' + left.id).localeCompare(right.collection + ':' + right.id));
  return { affectedRecordIds: targets.map(target => target.collection + ':' + target.id), references: targets.map(target => ({ ...target, version: version(collectionRecord(snapshot, target.collection, target.id)) })), counts: Object.fromEntries(COLLECTIONS.map(collection => [collection, targets.filter(target => target.collection === collection).length])) };
}
function changesBetween(before, after) {
  const changes = [];
  COLLECTIONS.forEach(col => {
    if (col === 'tags') { if (version(before.tags) !== version(after.tags)) changes.push({ collection: col, id: 'tags', previous: clone(before.tags), next: clone(after.tags) }); return; }
    if (col === 'weather') {
      const plotIds = new Set(Object.keys(before.weather || {}).concat(Object.keys(after.weather || {})));
      plotIds.forEach(plotId => new Set(Object.keys(before.weather[plotId] || {}).concat(Object.keys(after.weather[plotId] || {}))).forEach(day => {
        const previous = (before.weather[plotId] || {})[day] || null, next = (after.weather[plotId] || {})[day] || null;
        if (version(previous) !== version(next)) changes.push({ collection: col, id: plotId + '@' + day, previous: clone(previous), next: clone(next) });
      }));
      return;
    }
    const ids = new Set((before[col] || []).map(item => item.id).concat((after[col] || []).map(item => item.id)));
    Array.from(ids).sort().forEach(id => { const previous = collectionRecord(before, col, id), next = collectionRecord(after, col, id); if (version(previous) !== version(next)) changes.push({ collection: col, id, previous: clone(previous), next: clone(next) }); });
  });
  return changes;
}
function materialUsage(material, area) {
  const legacyPerMu = /\/亩$/.test(material.unit || '');
  const basis = material.quantityBasis || (legacyPerMu ? 'perMu' : 'total');
  const unit = material.baseUnit || String(material.unit || '').replace(/\/亩$/, '');
  const quantity = decimal(material.quantityDecimal === undefined ? material.rate : material.quantityDecimal, false);
  const total = basis === 'perMu' ? quantity * decimal(material.areaMuDecimal === undefined ? area : material.areaMuDecimal, true) : quantity;
  return { unit, quantity: Math.round(total * 1000000) / 1000000 };
}
function normalizeCost(record, snapshot, previous, today) {
  const result = clone(record);
  const allocationKind = allocationKindOf(result);
  result.cat = result.category || result.cat;
  result.category = result.cat;
  if (result.subtypeName !== undefined) result.sub = result.subtypeName;
  else result.subtypeName = result.sub || '';
  if (result.splitMode !== undefined) result.split = result.splitMode;
  else result.splitMode = result.split || 'current';
  if (!['out', 'in'].includes(result.dir || 'out')) fail('VALIDATION', 'dir');
  result.dir = result.dir || 'out';
  if ((!previous || result.category !== (previous.category || previous.cat) || result.dir !== (previous.dir || 'out')) && !(result.dir === 'out' ? Object.hasOwn(DEFAULT_TAGS.cost, result.category) : ['grain', 'subsidy', 'rent', 'service', 'insure', 'inother'].includes(result.category))) fail('VALIDATION', 'category');
  validDate(result.date, today);
  const ledger = ledgerOf(result);
  if (allocationKind === 'plot' && result.dir !== 'out') fail('VALIDATION', 'allocationKind');
  if (!ledger.length || new Set(ledger.map(item => allocationKind === 'plot' ? item.originPlotId || item.plotId : item.originSeasonId || item.seasonId)).size !== ledger.length) fail('ALLOCATION_MISMATCH');
  ledger.forEach(item => {
    keysAllowed(item, ['seasonId', 'originSeasonId', 'plotId', 'originPlotId', 'amountCents', 'attributionState']);
    if (allocationKind === 'plot') {
      item.plotId = item.plotId || item.originPlotId || null;
      item.originPlotId = item.originPlotId || item.plotId;
      validId(item.originPlotId);
      if (item.seasonId === undefined) item.seasonId = seasonForPlotDate(item.plotId, result.date, snapshot.seasons);
      if (item.originSeasonId === undefined) item.originSeasonId = item.seasonId;
      if (item.originSeasonId) validId(item.originSeasonId);
      if (item.attributionState === 'active' && !(snapshot.plots || []).some(plot => plot.id === item.plotId && !plot.deletedAt)) fail('RECORD_NOT_FOUND', 'plotId');
      if (item.seasonId && !(snapshot.seasons || []).some(season => season.id === item.seasonId && !season.deletedAt && season.plotId === item.plotId)) fail('RECORD_NOT_FOUND', 'seasonId');
      if (item.attributionState === 'unassigned' && (item.seasonId !== null || item.plotId !== null)) fail('ALLOCATION_MISMATCH');
    } else {
      validId(item.originSeasonId || item.seasonId);
    }
    if (item.attributionState === 'unassigned' && item.seasonId !== null) fail('ALLOCATION_MISMATCH');
    if (!Number.isSafeInteger(item.amountCents) || item.amountCents < 0 || !['active', 'deletedSeason', 'unassigned'].includes(item.attributionState)) fail('ALLOCATION_MISMATCH');
    if (allocationKind === 'season' && item.attributionState === 'active' && !(snapshot.seasons || []).some(season => season.id === item.seasonId && !season.deletedAt)) fail('RECORD_NOT_FOUND', 'seasonId');
  });
  result.allocationLedger = ledger;
  const sum = ledger.reduce((total, item) => total + item.amountCents, 0);
  if (result.totalCents !== undefined && result.totalCents !== sum) fail('ALLOCATION_MISMATCH');
  if (!sum || sum > MONEY_MAX) fail('VALIDATION', 'totalCents');
  result.totalCents = sum;
  result.amount = sum / 100;
  result.allocations = activeAllocations(result);
  result.seasonId = result.allocations.find(item => item.seasonId) && result.allocations.find(item => item.seasonId).seasonId || '';
  if (allocationKind === 'plot') result.plotId = result.allocations[0] && result.allocations[0].plotId || '';
  result.settlement = result.settlement || settlementOf(result);
  if (!STATES.includes(result.settlement.state)) fail('VALIDATION', 'settlement.state');
  if (['unpaid', 'partial'].includes(result.settlement.state) && !String(result.settlement.party || result.debt && result.debt.party || '').trim()) fail('MISSING_REQUIRED', 'party');
  if (result.settlement.initialPayments && !result.settlements) {
    if (!Array.isArray(result.settlement.initialPayments)) fail('VALIDATION', 'initialPayments');
    result.settlements = result.settlement.initialPayments.map((payment, index) => Object.assign({ id: result.id + ':payment:' + index, occurredOn: result.date, timePrecision: 'date' }, payment));
    delete result.settlement.initialPayments;
  }
  const paid = paidCents(result);
  if (paid > sum || previous && paidCents(previous) > sum) fail('PAID_EXCEEDS_TOTAL');
  if (previous && paid < paidCents(previous)) fail('PAID_EXCEEDS_TOTAL', 'paidAmount');
  if (Array.isArray(result.settlements)) result.settlements.forEach(payment => {
    validId(payment.id);
    validDate(payment.occurredOn, today);
    if (!Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0) fail('VALIDATION', 'payment');
  });
  if (result.settlements && new Set(result.settlements.map(payment => payment.id)).size !== result.settlements.length) fail('VALIDATION', 'payments');
  if (result.settlement.state === 'paid' && paid !== sum) fail('VALIDATION', 'settlement');
  if (result.settlement.state === 'unpaid' && paid !== 0) fail('VALIDATION', 'settlement');
  if (result.settlement.state === 'partial' && !(paid > 0 && paid < sum)) fail('VALIDATION', 'settlement');
  if (result.settlement.state === 'unknown') {
    if (Array.isArray(result.settlements) && result.settlements.length) fail('VALIDATION', 'settlement');
    result.debt = null;
  } else if (result.settlement.state !== 'paid' || result.debt) {
    result.debt = Object.assign({}, result.debt, { party: result.settlement.party || result.debt && result.debt.party || '', dueDate: result.settlement.dueDate || result.debt && result.debt.dueDate || '', paidAmount: paid / 100, settled: paid === sum });
  }
  if (result.calc && result.calc.mode === 'fixed') result.calc = { mode: 'fixed' };
  else if (result.calc && (!previous || fingerprint(result.calc) !== fingerprint(previous.calc) || result.calc.unitPriceDecimal !== undefined) && calculatedCents(result.calc) !== sum) fail('ALLOCATION_MISMATCH', 'calc');
  if (result.grainAllocations) {
    if (!Array.isArray(result.grainAllocations) || new Set(result.grainAllocations.map(item => item.seasonId)).size !== result.grainAllocations.length) fail('GRAIN_QUANTITY_AMBIGUOUS');
    const sold = result.grainAllocations.reduce((total, item) => total + decimal(item.quantityJinDecimal, false), 0);
    if (result.soldQtyJinDecimal !== undefined && result.soldQtyJinDecimal !== null && Math.abs(sold - decimal(result.soldQtyJinDecimal, false)) > 0.000001) fail('GRAIN_QUANTITY_AMBIGUOUS');
    if (result.grainAllocations.some(item => !ledger.some(allocation => allocation.seasonId === item.seasonId))) fail('SCOPE_VIOLATION');
    result.saleQtyAllocations = result.grainAllocations.map(item => ({ seasonId: item.seasonId, qty: Number(item.quantityJinDecimal) }));
  }
  return result;
}

function revalueStock(snapshot, itemId) {
  const item = snapshot.tags.stock.find(record => record.id === itemId);
  if (!item) fail('RECORD_NOT_FOUND');
  const movements = (snapshot.tags.stockMoves || []).filter(record => record.itemId === itemId && !record.deletedAt && !(item.openingIncludedMovementIds || []).includes(record.id));
  movements.sort((left, right) => left.occurredOn.localeCompare(right.occurredOn) || (left.occurredAt || '').localeCompare(right.occurredAt || '') || (left.daySequence || 0) - (right.daySequence || 0) || left.id.localeCompare(right.id));
  let quantity = decimal(item.openingQtyDecimal === undefined ? item.onHand || 0 : item.openingQtyDecimal, false);
  let cost = item.openingUnitCostDecimal === null || item.openingUnitCostDecimal === undefined ? null : Math.round(quantity * decimal(item.openingUnitCostDecimal, false) * 100);
  let complete = cost !== null, orderKnown = true;
  movements.forEach((movement, index) => {
    const previous = movements[index - 1];
    if (previous && movement.occurredOn === previous.occurredOn && (!movement.occurredAt || !previous.occurredAt) && (!movement.daySequence || !previous.daySequence)) orderKnown = false;
    const delta = Number(movement.quantityDeltaDecimal);
    if (delta > 0) {
      if (movement.unitCostDecimal === null || movement.unitCostDecimal === undefined) complete = false;
      else if (cost !== null) cost += Math.round(delta * decimal(movement.unitCostDecimal, false) * 100);
    } else if (delta < 0) {
      if (quantity + delta < -0.000001) fail('INSUFFICIENT_STOCK');
      if (cost !== null && quantity > 0) cost -= Math.round(cost * -delta / quantity);
    }
    quantity = Math.round((quantity + delta) * 1000000) / 1000000;
    if (!quantity) cost = complete ? 0 : cost;
    movement.valuationRevision = (item.valuationRevision || 0) + 1;
  });
  item.onHand = quantity;
  item.valuationRevision = (item.valuationRevision || 0) + 1;
  item.valuationQuality = complete && orderKnown ? 'complete' : 'partial';
  item.knownCostCents = cost;
  item.costCents = complete && orderKnown ? cost : null;
  if (quantity > 0 && cost !== null && complete) item.lastPrice = Math.round(cost / quantity) / 100;
  return item;
}
function calendarPeriod(rule, date) {
  const freq = rule.frequency || rule.freq;
  if (freq === 'month') return rule.id + ':M:' + date.slice(0, 7);
  if (freq === 'year') return rule.id + ':Y:' + date.slice(0, 4);
  if (freq === 'week') {
    const value = new Date(date + 'T00:00:00Z');
    value.setUTCDate(value.getUTCDate() - (value.getUTCDay() + 6) % 7);
    return rule.id + ':W:' + value.toISOString().slice(0, 10);
  }
  const anchor = rule.anchorMonth || rule.month || Number((rule.startAt || date).slice(5, 7));
  const month = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
  return rule.id + ':Q:' + Math.floor((month - anchor + 1) / 3);
}
function installmentIndex(rule, date) {
  const plan = rule.installment;
  if (!plan) return null;
  if (!plan.firstDueDate && !rule.startAt) return plan.index || 1;
  let first = plan.firstDueDate || rule.startAt;
  if (!plan.firstDueDate) {
    for (let offset = 0; offset < 370 && !calendarDueDate(rule, first); offset++) {
      first = new Date(new Date(first + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
    }
  }
  const frequency = rule.frequency || rule.freq;
  const month = value => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
  if (frequency === 'month') return month(date) - month(first) + 1;
  if (frequency === 'year') return Number(date.slice(0, 4)) - Number(first.slice(0, 4)) + 1;
  if (frequency === 'quarter') return Number(calendarPeriod(rule, date).split(':Q:')[1]) - Number(calendarPeriod(rule, first).split(':Q:')[1]) + 1;
  const monday = value => {
    const parsed = new Date(value + 'T00:00:00Z');
    return parsed.getTime() - (parsed.getUTCDay() + 6) % 7 * 86400000;
  };
  return Math.round((monday(date) - monday(first)) / 604800000) + 1;
}
function occurrenceKey(rule, date) {
  const recorded = (rule.occurrences || []).find(item => item.date === date && !item.releasedAt);
  if (recorded) return recorded.key;
  const index = installmentIndex(rule, date);
  return index === null ? calendarPeriod(rule, date) : rule.id + ':I:' + index;
}
function installmentAmount(rule, date) {
  const index = installmentIndex(rule, date), plan = rule.installment;
  if (!plan || index < 1 || index > plan.periods) return null;
  if (Array.isArray(plan.amountsCents)) return plan.amountsCents[index - 1] / 100;
  const cents = Math.round(plan.total * 100), regular = Math.floor(cents / plan.periods);
  return (index === plan.periods ? cents - regular * (plan.periods - 1) : regular) / 100;
}
function effectiveRecurring(rule, date) {
  if (!rule) return clone(rule);
  let result = clone(rule);
  if (rule.pendingSchedule && date > rule.pendingSchedule.effectiveAfterDate) {
    const patch = clone(rule.pendingSchedule);
    delete patch.effectiveAfterPeriod; delete patch.effectiveAfterDate;
    result = recurringFields(patch, rule);
    delete result.pendingSchedule;
  }
  if (result.installment) {
    result.installment.index = installmentIndex(result, date);
    result.amount = installmentAmount(result, date);
  }
  return result;
}
function recurringDueDate(rule, date) {
  const current = effectiveRecurring(rule, date);
  if (current.installment && (current.installment.index < 1 || current.installment.index > current.installment.periods || current.installment.index <= (current.installment.recordedThrough || 0))) return false;
  return calendarDueDate(current, date);
}
function calendarDueDate(current, date) {
  const frequency = current.frequency || current.freq;
  const value = new Date(date + 'T00:00:00Z');
  const lastDay = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0)).getUTCDate();
  if (frequency === 'week') return value.getUTCDay() === current.day;
  if (value.getUTCDate() !== Math.min(current.day || 1, lastDay)) return false;
  if (frequency === 'month') return true;
  const anchor = current.anchorMonth || current.month || Number(current.startAt.slice(5, 7));
  return frequency === 'year' ? value.getUTCMonth() + 1 === anchor : ((value.getUTCMonth() + 1 - anchor) % 3 + 3) % 3 === 0;
}
function periodEnd(rule, date) {
  const freq = rule.frequency || rule.freq;
  const parsed = new Date(date + 'T00:00:00Z');
  if (freq === 'week') parsed.setUTCDate(parsed.getUTCDate() + (7 - parsed.getUTCDay()) % 7);
  else if (freq === 'year') { parsed.setUTCMonth(11); parsed.setUTCDate(31); }
  else {
    const month = parsed.getUTCMonth();
    const count = freq === 'quarter' ? 3 - ((month + 1 - (rule.anchorMonth || rule.month || 1)) % 3 + 3) % 3 : 1;
    parsed.setUTCMonth(month + count, 0);
  }
  return parsed.toISOString().slice(0, 10);
}
function recurringFields(input, previous) {
  const rule = Object.assign({}, previous, input);
  const category = rule.category || rule.cat;
  if ((!previous || category !== (previous.category || previous.cat) || (rule.dir || 'out') !== (previous.dir || 'out')) && !((rule.dir || 'out') === 'out' ? Object.hasOwn(DEFAULT_TAGS.cost, category) : ['grain', 'subsidy', 'rent', 'service', 'insure', 'inother'].includes(category))) fail('VALIDATION', 'category');
  if (!String(rule.name || '').trim() || rule.name.length > 60 || !['week', 'month', 'quarter', 'year'].includes(rule.frequency || rule.freq)) fail('VALIDATION', 'recurring');
  const freq = rule.frequency || rule.freq;
  if (!Number.isInteger(rule.day) || rule.day < (freq === 'week' ? 0 : 1) || rule.day > (freq === 'week' ? 6 : 31)) fail('VALIDATION', 'day');
  if (['quarter', 'year'].includes(freq) && (!Number.isInteger(rule.anchorMonth || rule.month) || (rule.anchorMonth || rule.month) < 1 || (rule.anchorMonth || rule.month) > 12)) fail('VALIDATION', 'anchorMonth');
  const calc = rule.calc || { mode: rule.mode || 'fixed', amount: rule.amount, unitPriceDecimal: rule.unitPrice };
  if (!['fixed', 'perMu', 'perDay', 'perJin', 'perMuPrice'].includes(calc.mode)) fail('VALIDATION', 'calc');
  rule.mode = calc.mode;
  rule.freq = freq; rule.frequency = freq;
  rule.cat = rule.category || rule.cat;
  rule.month = rule.anchorMonth || rule.month;
  if (rule.endAt && rule.endAt < rule.startAt) fail('VALIDATION', 'endAt');
  if (rule.installPeriods !== undefined && rule.installPeriods !== null) {
    if (!Number.isSafeInteger(rule.installPeriods) || rule.installPeriods < 2 || !Number.isSafeInteger(rule.installTotalCents) || rule.installTotalCents < rule.installPeriods || rule.installTotalCents > MONEY_MAX || calc.mode !== 'fixed') fail('VALIDATION', 'installment');
    const index = previous && previous.installment ? previous.installment.index : 1;
    const regular = Math.floor(rule.installTotalCents / rule.installPeriods);
    const priorPlan = input.installment || previous && previous.installment;
    let firstDueDate = priorPlan && priorPlan.firstDueDate || rule.startAt;
    if (!priorPlan || !priorPlan.firstDueDate) {
      for (let offset = 0; offset < 370 && !calendarDueDate(rule, firstDueDate); offset++) firstDueDate = new Date(new Date(firstDueDate + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
    }
    rule.installment = { total: rule.installTotalCents / 100, periods: rule.installPeriods, index, firstDueDate, recordedThrough: priorPlan && priorPlan.recordedThrough || priorPlan && !(previous.occurrences || []).length && index - 1 || 0 };
    if (priorPlan && Array.isArray(priorPlan.amountsCents)) rule.installment.amountsCents = priorPlan.amountsCents.slice();
    rule.amount = rule.installment.amountsCents ? rule.installment.amountsCents[index - 1] / 100 : (index === rule.installPeriods ? rule.installTotalCents - regular * (rule.installPeriods - 1) : regular) / 100;
  } else {
    rule.installment = null;
    if (calc.mode === 'fixed') {
      const cents = moneyCents(calc.amount);
      if (!cents) fail('VALIDATION', 'amount');
      rule.amount = cents / 100;
    } else {
      rule.unitPrice = decimal(calc.unitPriceDecimal, true);
      rule.amount = 0;
    }
  }
  return rule;
}
function advanceRecurring(rule, cost, date, commandId) {
  const key = occurrenceKey(rule, date);
  const occurrence = (rule.occurrences || []).find(item => item.key === key && !item.releasedAt);
  if (occurrence) { if (occurrence.costId !== cost.id) fail('OCCURRENCE_ALREADY_RECORDED'); return rule; }
  rule.occurrences = (rule.occurrences || []).concat({ key, costId: cost.id, commandId, date, amountCents: totalCents(cost) });
  rule.lastFiredAt = !rule.lastFiredAt || date > rule.lastFiredAt ? date : rule.lastFiredAt;
  if (rule.installment) {
    const plan = rule.installment;
    let index = (plan.recordedThrough || 0) + 1;
    while (index <= plan.periods && rule.occurrences.some(item => !item.releasedAt && installmentIndex(rule, item.date) === index)) index++;
    plan.index = index;
    rule.enabled = plan.index <= plan.periods;
    if (Array.isArray(plan.amountsCents)) rule.amount = (plan.amountsCents[plan.index - 1] || 0) / 100;
    else { const cents = Math.round(plan.total * 100), regular = Math.floor(cents / plan.periods); rule.amount = (plan.index === plan.periods ? cents - regular * (plan.periods - 1) : regular) / 100; }
  }
  return rule;
}
function executeSingle(input, command, options) {
  const today = options && options.today || new Date().toISOString().slice(0, 10);
  const timestamp = command.occurredAtMs || options && options.now || Date.now();
  const commandDate = command.occurredAtMs ? new Date(command.occurredAtMs + 8 * 3600000).toISOString().slice(0, 10) : today;
  const snapshot = clone(input);
  COLLECTIONS.filter(col => !['weather', 'tags'].includes(col)).forEach(col => { if (!Array.isArray(snapshot[col])) snapshot[col] = []; });
  snapshot.weather = snapshot.weather || {};
  snapshot.tags = normalizeTags(snapshot.tags);
  const before = clone(snapshot);
  (command.expectedVersions || []).forEach(reference => {
    if (!COLLECTIONS.includes(reference.collection) || !versionMatches(collectionRecord(snapshot, reference.collection, reference.id), reference.version)) fail('VERSION_CONFLICT', reference.id);
  });
  const type = command.commandType;
  if (!COMMANDS.includes(type)) fail('VALIDATION', 'commandType');
  validId(command.commandId);
  const payload = clone(command.payload || {});
  const affected = [];
  const readReferences = new Map();
  const read = (col, id) => {
    const item = collectionRecord(snapshot, col, validId(id));
    if (!item) fail('RECORD_NOT_FOUND', id);
    readReferences.set(col + ':' + id, { collection: col, id, version: version(collectionRecord(before, col, id)) });
    return item;
  };
  const put = (col, value) => {
    validId(value.id);
    const index = snapshot[col].findIndex(item => item.id === value.id);
    const item = Object.assign({}, index >= 0 ? snapshot[col][index] : {}, value, { updatedAt: timestamp, createdAt: index >= 0 ? snapshot[col][index].createdAt : timestamp });
    if (index < 0) snapshot[col].push(item); else snapshot[col][index] = item;
    affected.push({ collection: col, id: item.id });
    return item;
  };
  const remove = (col, id, soft) => {
    const item = read(col, id);
    if (soft) { item.deletedAt = timestamp; item.updatedAt = timestamp; affected.push({ collection: col, id }); }
    else { snapshot[col] = snapshot[col].filter(record => record.id !== id); affected.push({ collection: col, id }); }
    return item;
  };
  const verifySeason = id => { const season = read('seasons', id); if (season.deletedAt) fail('RECORD_NOT_FOUND', 'seasonId'); return season; };
  const markLedger = (seasonIds, attributionState, includeDeleted) => {
    snapshot.costs.filter(cost => includeDeleted || !cost.deletedAt).forEach(cost => {
      const ledger = ledgerOf(cost);
      let changed = false;
      ledger.forEach(item => {
        if (seasonIds.includes(item.seasonId)) {
          if (allocationKindOf(cost) === 'plot') {
            item.attributionState = 'deletedSeason';
            item.seasonId = null;
          } else {
            item.attributionState = attributionState;
            if (attributionState === 'unassigned') item.seasonId = null;
          }
          changed = true;
        }
      });
      if (changed) {
        cost.allocationLedger = ledger;
        cost.totalCents = totalCents(cost);
        cost.amount = cost.totalCents / 100;
        cost.allocations = activeAllocations(cost);
        cost.seasonId = cost.allocations[0] && cost.allocations[0].seasonId || '';
        cost.updatedAt = timestamp;
        affected.push({ collection: 'costs', id: cost.id });
      }
    });
  };
  const costWrite = (record, previous) => {
    ledgerOf(record).filter(item => item.attributionState === 'active' && item.seasonId).forEach(item => read('seasons', item.seasonId));
    if (allocationKindOf(record) === 'plot') ledgerOf(record).filter(item => item.attributionState === 'active').forEach(item => read('plots', item.plotId));
    if (record.accountKey || record.account || (record.settlements || []).some(payment => payment.accountKey) || (record.settlement && record.settlement.initialPayments || []).some(payment => payment.accountKey)) read('tags', 'tags');
    if (record.logId) read('logs', record.logId);
    return put('costs', normalizeCost(record, snapshot, previous, today));
  };
  if (type === 'plot.create' || type === 'plot.update') {
    keysAllowed(payload, type === 'plot.create' ? ['id', 'name', 'areaDecimal', 'area', 'address'] : ['id', 'patch']);
    const old = type === 'plot.update' ? read('plots', payload.id) : null;
    if (old) keysAllowed(payload.patch, ['name', 'areaDecimal', 'area', 'address']);
    if (type === 'plot.create' && snapshot.plots.some(item => item.id === payload.id)) fail('VERSION_CONFLICT');
    const record = Object.assign({}, old, type === 'plot.update' ? payload.patch : payload);
    if (!String(record.name || '').trim() || record.name.length > 60) fail('VALIDATION', 'name');
    record.area = decimal(record.areaDecimal === undefined ? record.area : record.areaDecimal, true);
    put('plots', record);
  } else if (type === 'plot.locate') {
    keysAllowed(payload, ['plotId', 'selectedPosition', 'selectionReceiptId']);
    const plot = read('plots', payload.plotId), position = payload.selectedPosition;
    if (!position || !Number.isFinite(position.lat) || Math.abs(position.lat) > 90 || !Number.isFinite(position.lng) || Math.abs(position.lng) > 180 || !payload.selectionReceiptId) fail('VALIDATION', 'selectedPosition');
    const location = { lat: position.lat, lng: position.lng, address: position.address || '', locationSource: position.source || 'user_selected', coordinateSystem: 'gcj02', locationAccuracy: null, locationCapturedAt: null };
    if (Number.isFinite(position.accuracy) && position.accuracy >= 0) location.locationAccuracy = position.accuracy;
    if (Number.isSafeInteger(position.capturedAt)) location.locationCapturedAt = position.capturedAt;
    put('plots', Object.assign({}, plot, location));
  } else if (type === 'plot.remove') {
    keysAllowed(payload, ['plotId', 'affectedRecordIds', 'impactReceiptId']);
    if (!payload.impactReceiptId) fail('MISSING_REQUIRED', 'impactReceiptId');
    const impact = plotRemovalImpact(snapshot, payload.plotId);
    if (!Array.isArray(payload.affectedRecordIds) || new Set(payload.affectedRecordIds).size !== payload.affectedRecordIds.length || JSON.stringify(payload.affectedRecordIds.slice().sort()) !== JSON.stringify(impact.affectedRecordIds.slice().sort())) fail('IMPACT_CHANGED', 'affectedRecordIds');
    impact.references.forEach(reference => read(reference.collection, reference.id));
    read('plots', payload.plotId);
    const seasons = snapshot.seasons.filter(item => item.plotId === payload.plotId).map(item => item.id);
    snapshot.costs.filter(cost => allocationKindOf(cost) === 'plot').forEach(cost => {
      const ledger = ledgerOf(cost);
      let changed = false;
      ledger.forEach(item => {
        if (item.plotId !== payload.plotId) return;
        item.attributionState = 'unassigned';
        item.plotId = null;
        item.seasonId = null;
        changed = true;
      });
      if (changed) { cost.allocationLedger = ledger; cost.allocations = activeAllocations(cost); cost.seasonId = ''; cost.plotId = ''; }
    });
    markLedger(seasons, 'unassigned', true);
    ['logs', 'tasks'].forEach(col => snapshot[col].filter(item => seasons.includes(item.seasonId)).forEach(item => remove(col, item.id, false)));
    seasons.forEach(id => remove('seasons', id, false));
    remove('plots', payload.plotId, false);
    delete snapshot.weather[payload.plotId];
  } else if (type === 'season.start') {
    keysAllowed(payload, ['id', 'plotId', 'crop', 'sowDate', 'variety', 'seedRateDecimal', 'tillage']);
    read('plots', payload.plotId);
    if (!['wheat', 'corn'].includes(payload.crop)) fail('VALIDATION', 'crop');
    validDate(payload.sowDate, today);
    if (snapshot.seasons.some(item => !item.deletedAt && item.plotId === payload.plotId && item.status === 'growing')) fail('GROWING_SEASON_CONFLICT');
    if (snapshot.seasons.some(item => item.id === payload.id)) fail('VERSION_CONFLICT');
    put('seasons', Object.assign({}, payload, { status: 'growing', seedRate: payload.seedRateDecimal === undefined ? undefined : decimal(payload.seedRateDecimal, false) }));
  } else if (type === 'season.update' || type === 'stage.calibrate') {
    keysAllowed(payload, type === 'season.update' ? ['seasonId', 'patch'] : ['seasonId', 'observedStage', 'date']);
    const season = verifySeason(payload.seasonId);
    if (type === 'season.update') keysAllowed(payload.patch, ['crop', 'sowDate', 'variety', 'seedRateDecimal', 'tillage']);
    const record = Object.assign({}, season, type === 'season.update' ? payload.patch : { stageCalib: { stage: payload.observedStage, date: validDate(payload.date, today), source: 'user' } });
    if (type === 'stage.calibrate') {
      const stages = STAGE_REFERENCES[season.crop] || [];
      const stage = stages.find(item => item.key === payload.observedStage || item.name === payload.observedStage);
      if (!stage) fail('VALIDATION', 'observedStage');
      record.stageCalib.stage = stage.key;
      const rules = season.crop === 'corn' ? { base: 10, cap: 30 } : { base: 0, cap: 99 };
      const values = snapshot.weather[season.plotId] || {};
      record.stageCalib.gddAt = Math.round(Object.keys(values).filter(day => day >= season.sowDate && day <= record.stageCalib.date).reduce((sum, day) => {
        read('weather', season.plotId + '@' + day);
        const value = values[day].t;
        return value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? sum : sum + Math.max(0, Math.min(Number(value), rules.cap) - rules.base);
      }, 0));
    }
    if (!['wheat', 'corn'].includes(record.crop)) fail('VALIDATION', 'crop');
    if (record.seedRateDecimal !== undefined) record.seedRate = decimal(record.seedRateDecimal, false);
    validDate(record.sowDate, today);
    if (record.harvestDate && record.sowDate > record.harvestDate) fail('VALIDATION', 'sowDate');
    if (record.status === 'growing' && snapshot.seasons.some(item => !item.deletedAt && item.id !== record.id && item.plotId === record.plotId && item.status === 'growing')) fail('GROWING_SEASON_CONFLICT');
    put('seasons', record);
  } else if (type === 'cost.create' || type === 'cost.update' || type === 'grainSale.create' || type === 'grainSale.update') {
    const update = type.endsWith('update');
    if (update) keysAllowed(payload, ['id', 'costId', 'patch']);
    const old = update ? read('costs', payload.id || payload.costId) : null;
    if (!update && snapshot.costs.some(item => item.id === payload.id)) fail('VERSION_CONFLICT');
    const patch = update ? payload.patch : payload;
    const allowed = ['id', 'dir', 'date', 'category', 'subtypeName', 'splitMode', 'totalCents', 'allocationKind', 'allocationLedger', 'allocations', 'calc', 'expr', 'settlement', 'settlements', 'legacyPaidCents', 'accountKey', 'note', 'logId', 'attachments', 'grainAllocations', 'soldQtyJinDecimal', 'harvestRefs', 'harvestSeasonId', 'grainQuantityStatus', 'recurringId', 'recurringDate', 'occurrenceKey', 'plotId'];
    keysAllowed(patch, allowed);
    const record = Object.assign({}, old, patch);
    if (old && patch.id !== undefined && patch.id !== old.id) fail('SCOPE_VIOLATION', 'id');
    if (record.accountKey !== undefined) record.account = record.accountKey;
    if (patch.allocations && !patch.allocationLedger) record.allocationLedger = patch.allocations.map(item => ({ seasonId: item.seasonId, originSeasonId: item.seasonId, amountCents: item.amountCents === undefined ? moneyCents(item.amount) : item.amountCents, attributionState: 'active' }));
    if (type.startsWith('grainSale')) record.category = 'grain';
    costWrite(record, old);
  } else if (type === 'cost.remove' || type === 'log.remove') {
    keysAllowed(payload, type === 'cost.remove' ? ['costId', 'reason'] : ['logId', 'reason']);
    remove(type === 'cost.remove' ? 'costs' : 'logs', payload.costId || payload.logId, true);
  } else if (type === 'debt.settle') {
    keysAllowed(payload, ['costId', 'payment']);
    const cost = read('costs', payload.costId), payment = payload.payment;
    keysAllowed(payment, ['id', 'amountCents', 'occurredOn', 'occurredAt', 'timePrecision', 'accountKey', 'method', 'openingInclusion', 'daySequence']);
    validId(payment.id);
    if (payment.accountKey) { const tags = read('tags', 'tags'); if (!tags.accounts.some(account => account.key === payment.accountKey)) fail('RECORD_NOT_FOUND', 'accountKey'); }
    validDate(payment.occurredOn, today);
    const existing = (cost.settlements || []).find(item => item.id === payment.id);
    if (existing) {
      if (fingerprint(existing) !== fingerprint(Object.assign({}, payment, { commandId: command.commandId }))) fail('VERSION_CONFLICT');
    } else {
      const prior = paidCents(cost);
      if (!Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0 || prior + payment.amountCents > totalCents(cost)) fail('PAID_EXCEEDS_TOTAL');
      if (!Array.isArray(cost.settlements)) { cost.legacyPaidCents = prior; cost.settlements = []; }
      cost.settlements.push(Object.assign({}, payment, { commandId: command.commandId }));
      cost.settlement = Object.assign({}, settlementOf(cost), { state: prior + payment.amountCents === totalCents(cost) ? 'paid' : 'partial' });
      cost.debt = Object.assign({}, cost.debt, { party: cost.settlement.party || cost.debt && cost.debt.party || '', paidAmount: (prior + payment.amountCents) / 100, settled: prior + payment.amountCents === totalCents(cost), settledAt: payment.occurredOn });
      put('costs', cost);
    }
  } else if (type === 'debt.unsettle') {
    keysAllowed(payload, ['costId', 'paymentId']);
    const cost = read('costs', payload.costId);
    const payments = Array.isArray(cost.settlements) ? cost.settlements : [];
    if (!payments.some(item => item.id === payload.paymentId)) fail('RECORD_NOT_FOUND', 'paymentId');
    cost.settlements = payments.filter(item => item.id !== payload.paymentId);
    const paid = paidCents(cost), total = totalCents(cost);
    const party = cost.settlement && cost.settlement.party || cost.debt && cost.debt.party || '';
    const state = paid === 0 ? (party ? 'unpaid' : 'unknown') : paid === total ? 'paid' : 'partial';
    cost.settlement = Object.assign({}, cost.settlement, { state });
    cost.debt = state === 'unknown' ? null : Object.assign({}, cost.debt, { party, paidAmount: paid / 100, settled: paid === total });
    put('costs', cost);
  } else if (type === 'log.create' || type === 'log.update' || type === 'log.correctAppliedUsage') {
    const update = type !== 'log.create';
    if (update) keysAllowed(payload, type === 'log.update' ? ['logId', 'patch'] : ['logId', 'oldAppliedRef', 'desiredApplied', 'reason']);
    const old = update ? read('logs', payload.logId) : null;
    let record = Object.assign({}, old, type === 'log.update' ? payload.patch : type === 'log.correctAppliedUsage' ? {} : payload);
    const allowed = ['id', 'seasonId', 'date', 'phase', 'ops', 'text', 'machine', 'areaMuDecimal', 'areaMu', 'growth', 'pest', 'moisture', 'materials', 'stockChoice', 'taskId', 'costIds'];
    if (type !== 'log.correctAppliedUsage') keysAllowed(type === 'log.update' ? payload.patch : payload, allowed);
    if (old && (record.id !== old.id || record.seasonId !== old.seasonId)) fail('SCOPE_VIOLATION', 'logId');
    const season = verifySeason(record.seasonId);
    validDate(record.date, today);
    if (record.date < season.sowDate && record.phase !== 'preSowing' || season.harvestDate && record.date > season.harvestDate && record.phase !== 'postHarvest') fail('VALIDATION', 'phase');
    if (!Array.isArray(record.ops) || !record.ops.length) fail('MISSING_REQUIRED', 'ops');
    const previousApplied = clone(old && old.stockApplied || []);
    const usageChanged = !old || type === 'log.correctAppliedUsage' || ['materials', 'stockChoice', 'areaMuDecimal', 'areaMu'].some(field => Object.hasOwn(payload.patch || {}, field) && JSON.stringify(stable(record[field])) !== JSON.stringify(stable(old[field])));
    if (type === 'log.correctAppliedUsage' && (!payload.reason || payload.oldAppliedRef !== fingerprint(previousApplied))) fail('VERSION_CONFLICT', 'oldAppliedRef');
    if (usageChanged && (record.stockChoice === 'deduct' || type === 'log.correctAppliedUsage')) read('tags', 'tags');
    let desired = previousApplied;
    if (type === 'log.correctAppliedUsage') desired = payload.desiredApplied;
    else if (usageChanged && record.stockChoice === 'deduct') {
      if (!snapshot.tags.stockInit) fail('STOCK_NOT_INITIALIZED');
      desired = (record.materials || []).map(material => {
        const usage = materialUsage(material, record.areaMuDecimal === undefined ? record.areaMu : record.areaMuDecimal);
        const item = snapshot.tags.stock.find(value => material.itemId ? value.id === material.itemId : value.name === material.name && value.unit === usage.unit);
        if (!item || item.unit !== usage.unit) fail('STOCK_UNIT_MISMATCH');
        return { itemId: item.id, name: item.name, baseUnit: item.unit, consumedDecimal: String(usage.quantity), qty: usage.quantity };
      });
    }
    const entries = new Set(usageChanged ? previousApplied.map(item => item.itemId || item.name).concat((desired || []).map(item => item.itemId || item.name)) : []);
    entries.forEach(key => {
      const prior = previousApplied.filter(item => (item.itemId || item.name) === key);
      const next = (desired || []).filter(item => (item.itemId || item.name) === key);
      const item = snapshot.tags.stock.find(stock => stock.id === key || stock.name === key);
      if (!item) fail('STOCK_UNIT_MISMATCH');
      if (prior.concat(next).some(usage => usage.baseUnit && usage.baseUnit !== item.unit)) fail('STOCK_UNIT_MISMATCH');
      const priorQty = prior.reduce((sum, usage) => sum + decimal(usage.consumedDecimal === undefined ? usage.qty : usage.consumedDecimal, false), 0);
      const nextQty = next.reduce((sum, usage) => sum + decimal(usage.consumedDecimal === undefined ? usage.qty : usage.consumedDecimal, false), 0);
      const change = priorQty - nextQty;
      if (item.onHand + change < -0.000001) fail('INSUFFICIENT_STOCK');
      if (change) {
        item.onHand = Math.round((item.onHand + change) * 1000000) / 1000000;
        if (item.openingQtyDecimal !== undefined) {
          snapshot.tags.stockMoves.push({ id: command.commandId + ':stock:' + item.id, commandId: command.commandId, itemId: item.id, occurredOn: record.date, timePrecision: 'date', quantityDeltaDecimal: String(change), sourceLogId: record.id, baseUnit: item.unit });
          revalueStock(snapshot, item.id);
        }
      }
    });
    record.stockApplied = desired;
    record = put('logs', record);
    if (record.taskId) {
      const task = read('tasks', record.taskId);
      if (task.seasonId !== record.seasonId) fail('SCOPE_VIOLATION', 'taskId');
      put('tasks', Object.assign({}, task, { status: 'done', logId: record.id, doneAt: record.date }));
    }
  } else if (type.startsWith('task.')) {
    const action = type.slice(5), old = action === 'create' ? null : read('tasks', payload.taskId);
    if (action === 'create') {
      keysAllowed(payload, ['id', 'seasonId', 'title', 'dueStart', 'dueEnd', 'source', 'why', 'steps', 'ref', 'ops']);
      const season = verifySeason(payload.seasonId);
      validDate(payload.dueStart, today, true);
      if (!payload.title || !['user', 'advice', 'stage', 'weather', 'record'].includes(payload.source)) fail('VALIDATION', 'task');
      put('tasks', Object.assign({}, payload, { plotId: season.plotId, status: 'open' }));
    } else if (action === 'update') {
      keysAllowed(payload, ['taskId', 'patch']);
      keysAllowed(payload.patch, ['title', 'dueStart', 'dueEnd', 'reason']);
      const record = Object.assign({}, old, payload.patch);
      validDate(record.dueStart, today, true);
      put('tasks', record);
    } else {
      keysAllowed(payload, ['taskId', 'date', 'logId', 'reason']);
      if (payload.logId && read('logs', payload.logId).seasonId !== old.seasonId) fail('SCOPE_VIOLATION');
      put('tasks', Object.assign({}, old, { status: action === 'complete' ? 'done' : action === 'dismiss' ? 'dismissed' : 'open', doneAt: action === 'complete' ? validDate(payload.date, today) : '', logId: payload.logId || '', reason: payload.reason || '' }));
    }
  } else if (type === 'harvest.upsert') {
    keysAllowed(payload, ['mode', 'seasonId', 'date', 'yieldJinDecimal', 'rows', 'note', 'saleIntent', 'withdraw']);
    if (payload.withdraw) {
      const season = verifySeason(payload.seasonId);
      const next = Object.assign({}, season, { harvestDate: '', yieldJin: null, harvestWithdrawnAt: timestamp });
      if (!snapshot.seasons.some(other => other.id !== season.id && !other.deletedAt && other.plotId === season.plotId && other.status === 'growing')) next.status = 'growing';
      put('seasons', next);
    } else {
    const rows = payload.mode === 'batch' ? payload.rows : [{ seasonId: payload.seasonId, date: payload.date, yieldJinDecimal: payload.yieldJinDecimal, note: payload.note }];
    if (!Array.isArray(rows) || !rows.length || new Set(rows.map(row => row.seasonId)).size !== rows.length) fail('VALIDATION', 'rows');
    rows.forEach(row => {
      const season = verifySeason(row.seasonId);
      validDate(row.date, today);
      if (row.date < season.sowDate || row.plotId && row.plotId !== season.plotId) fail('VALIDATION', 'harvest');
      put('seasons', Object.assign({}, season, { status: 'done', harvestDate: row.date, ...(row.yieldJinDecimal === undefined ? {} : { yieldJin: decimal(row.yieldJinDecimal, false) }), harvestNote: row.note || '' }));
    });
    if (payload.saleIntent) {
      const sale = payload.saleIntent;
      if (sale.id && snapshot.costs.some(item => item.id === sale.id)) costWrite(Object.assign({}, read('costs', sale.id), sale), read('costs', sale.id));
      else costWrite(Object.assign({ category: 'grain', dir: 'in' }, sale), null);
      rows.forEach(row => { const season = read('seasons', row.seasonId); if (!season.saleCostId) season.saleCostId = sale.id; });
    }
    }
  } else if (type === 'season.remove') {
    keysAllowed(payload, ['seasonId', 'reason']);
    const season = verifySeason(payload.seasonId);
    const shares = snapshot.costs.filter(cost => !cost.deletedAt).map(cost => ({ costId: cost.id, ledger: ledgerOf(cost).filter(item => item.seasonId === season.id && item.attributionState === 'active') })).filter(item => item.ledger.length).sort((left, right) => left.costId.localeCompare(right.costId));
    season.deletionInfo = { version: 2, shares };
    markLedger([season.id], 'deletedSeason');
    ['logs', 'tasks'].forEach(col => snapshot[col].filter(item => item.seasonId === season.id && !item.deletedAt).forEach(item => { item.deletedAt = timestamp; item.deletedWithSeason = season.id; affected.push({ collection: col, id: item.id }); }));
    remove('seasons', season.id, true);
  } else if (type === 'season.restore') {
    keysAllowed(payload, ['seasonId', 'deletionInfoRef']);
    const season = read('seasons', payload.seasonId);
    if (!season.deletedAt || timestamp - season.deletedAt >= 30 * 86400000) fail('RESTORE_EXPIRED');
    read('plots', season.plotId);
    if (season.status === 'growing' && snapshot.seasons.some(item => item.id !== season.id && !item.deletedAt && item.plotId === season.plotId && item.status === 'growing')) fail('RESTORE_CONFLICT');
    if (!season.deletionInfo || season.deletionInfo.version !== 2) fail('RESTORE_CONFLICT');
    season.deletionInfo.shares.forEach(share => {
      const cost = read('costs', share.costId), ledger = ledgerOf(cost);
      if (ledger.reduce((sum, item) => sum + item.amountCents, 0) !== totalCents(cost)) fail('RESTORE_CONFLICT');
      share.ledger.forEach(original => {
        const present = ledger.find(item => item.originSeasonId === original.originSeasonId);
        if (!present || present.attributionState !== 'deletedSeason' || present.amountCents !== original.amountCents) fail('RESTORE_CONFLICT');
        present.attributionState = 'active';
        if (allocationKindOf(cost) === 'plot') present.seasonId = original.originSeasonId;
      });
      cost.allocationLedger = ledger;
      cost.allocations = activeAllocations(cost);
      cost.seasonId = cost.allocations.find(item => item.seasonId) && cost.allocations.find(item => item.seasonId).seasonId || '';
      put('costs', cost);
    });
    delete season.deletedAt;
    delete season.deletionInfo;
    put('seasons', season);
    ['logs', 'tasks'].forEach(col => snapshot[col].filter(item => item.deletedWithSeason === season.id).forEach(item => { delete item.deletedAt; delete item.deletedWithSeason; put(col, item); }));
  } else if (type === 'season.purge') {
    const season = read('seasons', payload.seasonId);
    if (!season.deletedAt) fail('VALIDATION', 'deletedAt');
    markLedger([season.id], 'unassigned', true);
    ['logs', 'tasks'].forEach(col => snapshot[col].filter(item => item.deletedWithSeason === season.id).forEach(item => remove(col, item.id, false)));
    remove('seasons', season.id, false);
  } else if (type === 'budget.set') {
    keysAllowed(payload, ['seasonId', 'mode', 'totalCents', 'perMuPriceDecimal', 'categories']);
    const season = verifySeason(payload.seasonId);
    if (!['none', 'total', 'perMu'].includes(payload.mode)) fail('VALIDATION', 'mode');
    if (payload.mode === 'total' && (!Number.isSafeInteger(payload.totalCents) || payload.totalCents < 0)) fail('VALIDATION', 'totalCents');
    season.budget = { mode: payload.mode, total: payload.mode === 'total' ? payload.totalCents / 100 : 0, perMu: payload.mode === 'perMu' ? decimal(payload.perMuPriceDecimal, false) : 0, cats: payload.categories || {} };
    put('seasons', season);
  } else if (type.startsWith('stock.')) {
    snapshot.tags.stock = snapshot.tags.stock || [];
    snapshot.tags.stockMoves = snapshot.tags.stockMoves || [];
    if (type === 'stock.item.create') {
      keysAllowed(payload, ['id', 'name', 'baseUnit', 'warnAt']);
      if (!payload.name || !payload.baseUnit || snapshot.tags.stock.some(item => item.name === payload.name || item.id === payload.id)) fail('VALIDATION', 'stock');
      snapshot.tags.stock.push({ id: validId(payload.id), name: payload.name, unit: payload.baseUnit, onHand: 0, warnAt: payload.warnAt || 0, lastPrice: 0 });
    } else {
      const item = snapshot.tags.stock.find(record => record.id === payload.itemId);
      if (!item) fail('RECORD_NOT_FOUND', 'itemId');
      if (type === 'stock.initialize') {
        keysAllowed(payload, ['itemId', 'name', 'baseUnit', 'openingQtyDecimal', 'openingOn', 'unitCostDecimal', 'quantityOnly', 'openingBasis', 'includedMovementIds']);
        if ((snapshot.tags.stockMoves || []).some(movement => movement.itemId === item.id && !movement.deletedAt) && item.openingOn && payload.openingOn !== item.openingOn) fail('VALIDATION', 'openingOn');
        const movements = (snapshot.tags.stockMoves || []).filter(movement => movement.itemId === item.id && !movement.deletedAt);
        if (movements.length && !['currentCount', 'historical'].includes(payload.openingBasis)) fail('OPENING_BOUNDARY_REQUIRED');
        if (payload.openingBasis === 'currentCount') {
          if (!Array.isArray(payload.includedMovementIds) || movements.some(movement => !payload.includedMovementIds.includes(movement.id)) || payload.includedMovementIds.some(id => !movements.some(movement => movement.id === id))) fail('VERSION_CONFLICT', 'includedMovementIds');
          item.openingIncludedMovementIds = payload.includedMovementIds.slice();
        } else if (payload.openingBasis === 'historical') item.openingIncludedMovementIds = [];
        item.openingQtyDecimal = String(decimal(payload.openingQtyDecimal, false));
        item.openingUnitCostDecimal = payload.unitCostDecimal === undefined || payload.unitCostDecimal === null ? null : String(decimal(payload.unitCostDecimal, false));
        item.openingOn = validDate(payload.openingOn, today);
        item.unit = payload.baseUnit || item.unit;
        snapshot.tags.stockInit = true;
        revalueStock(snapshot, item.id);
      } else if (type === 'stock.item.update') {
        keysAllowed(payload, ['itemId', 'patch']);
        keysAllowed(payload.patch, ['name', 'baseUnit', 'warnAt']);
        if (payload.patch.name && snapshot.tags.stock.some(other => other.id !== item.id && other.name === payload.patch.name)) fail('VALIDATION', 'name');
        if (payload.patch.baseUnit && payload.patch.baseUnit !== item.unit && ((snapshot.tags.stockMoves || []).some(movement => movement.itemId === item.id) || item.onHand)) fail('STOCK_UNIT_MISMATCH');
        Object.assign(item, payload.patch);
        if (payload.patch.baseUnit) item.unit = payload.patch.baseUnit;
      } else if (type === 'stock.item.remove') {
        keysAllowed(payload, ['itemId']);
        snapshot.tags.stock = snapshot.tags.stock.filter(record => record.id !== item.id);
      } else if (type === 'stock.move') {
        keysAllowed(payload, ['id', 'itemId', 'direction', 'quantityDecimal', 'baseUnit', 'occurredOn', 'occurredAt', 'timePrecision', 'daySequence', 'unitCostDecimal', 'recordOnly', 'sourceLogId']);
        const quantity = decimal(payload.quantityDecimal, true);
        validDate(payload.occurredOn, today);
        if (payload.baseUnit !== item.unit || !['in', 'out'].includes(payload.direction)) fail('STOCK_UNIT_MISMATCH');
        if (item.openingQtyDecimal === undefined) { item.openingQtyDecimal = String(item.onHand || 0); item.openingUnitCostDecimal = item.lastPrice ? String(item.lastPrice) : null; item.openingOn = payload.occurredOn; }
        const movement = { id: validId(payload.id), itemId: item.id, commandId: command.commandId, occurredOn: payload.occurredOn, occurredAt: payload.occurredAt || '', timePrecision: payload.timePrecision || 'date', daySequence: payload.daySequence || null, quantityDeltaDecimal: String(payload.recordOnly ? 0 : quantity * (payload.direction === 'out' ? -1 : 1)), recordedQtyDecimal: String(quantity), unitCostDecimal: payload.unitCostDecimal === undefined ? null : payload.unitCostDecimal, baseUnit: item.unit, sourceLogId: payload.sourceLogId || '' };
        if (snapshot.tags.stockMoves.some(record => record.id === payload.id)) fail('VERSION_CONFLICT', 'movementId');
        snapshot.tags.stockMoves.push(movement);
        revalueStock(snapshot, item.id);
      } else {
        keysAllowed(payload, ['itemId', 'eventId', 'patch', 'reason']);
        keysAllowed(payload.patch, ['unitCostDecimal', 'occurredOn', 'occurredAt', 'timePrecision', 'daySequence']);
        const movement = snapshot.tags.stockMoves.find(record => record.id === payload.eventId && record.itemId === item.id);
        if (!movement) fail('RECORD_NOT_FOUND', 'eventId');
        Object.assign(movement, payload.patch);
        validDate(movement.occurredOn, today);
        revalueStock(snapshot, item.id);
      }
    }
    affected.push({ collection: 'tags', id: 'tags' });
  } else if (type.startsWith('recurring.')) {
    read('tags', 'tags');
    const list = snapshot.tags.recurring;
    if (type === 'recurring.create') {
      keysAllowed(payload, ['id', 'name', 'dir', 'category', 'sub', 'frequency', 'startAt', 'endAt', 'day', 'anchorMonth', 'calc', 'installTotalCents', 'installPeriods', 'enabled', 'accountKey']);
      if (list.some(item => item.id === payload.id)) fail('VERSION_CONFLICT');
      if (!['week', 'month', 'quarter', 'year'].includes(payload.frequency)) fail('VALIDATION', 'frequency');
      validDate(payload.startAt, today, true);
      list.push(recurringFields(Object.assign({}, payload, { enabled: payload.enabled !== false, occurrences: [] })));
    } else {
      const rule = list.find(item => item.id === payload.ruleId);
      if (!rule) fail('RECORD_NOT_FOUND', 'ruleId');
      if (type === 'recurring.update') {
        keysAllowed(payload, ['ruleId', 'patch']);
        if (rule.installment && payload.patch.startAt && payload.patch.startAt !== rule.startAt) fail('VALIDATION', 'scheduleLineage');
        if (payload.patch.frequency && payload.patch.frequency !== (rule.frequency || rule.freq) || payload.patch.anchorMonth && payload.patch.anchorMonth !== (rule.anchorMonth || rule.month)) fail('VALIDATION', 'scheduleLineage');
        rule.pendingSchedule = clone(payload.patch);
        rule.pendingSchedule.effectiveAfterPeriod = occurrenceKey(rule, commandDate);
        rule.pendingSchedule.effectiveAfterDate = periodEnd(rule, commandDate);
        const fields = recurringFields(payload.patch, rule);
        if (rule.installment && (rule.occurrences || []).length && payload.patch.installPeriods !== undefined && payload.patch.installPeriods !== rule.installment.periods) fail('VALIDATION', 'installment');
        if (rule.installment && (rule.occurrences || []).length && payload.patch.installTotalCents !== undefined && payload.patch.installTotalCents !== rule.installTotalCents) {
          const plan = rule.installment;
          const begun = Math.max(0, Math.min(plan.periods, installmentIndex(rule, commandDate)));
          const oldTotal = Math.round(plan.total * 100), regular = Math.floor(oldTotal / plan.periods);
          const amounts = plan.amountsCents || Array.from({ length: plan.periods }, (_, index) => index === plan.periods - 1 ? oldTotal - regular * (plan.periods - 1) : regular);
          const immutable = amounts.slice(0, begun).reduce((sum, cents) => sum + cents, 0), remaining = plan.periods - begun;
          if (!remaining || !Number.isSafeInteger(payload.patch.installTotalCents) || payload.patch.installTotalCents - immutable < remaining) fail('VALIDATION', 'installment');
          const future = splitCents(payload.patch.installTotalCents - immutable, Array.from({ length: remaining }, (_, index) => ({ key: String(begun + index + 1).padStart(6, '0'), weight: 1 }))).map(item => item.amountCents);
          const revisedPlan = { ...plan, total: payload.patch.installTotalCents / 100, amountsCents: amounts.slice(0, begun).concat(future) };
          rule.pendingSchedule.installment = revisedPlan;
          rule.pendingSchedule.installTotalCents = payload.patch.installTotalCents;
        }
        if (!(rule.occurrences || []).length) Object.assign(rule, fields);
        else Object.assign(rule, { name: fields.name, cat: fields.cat, category: fields.category, sub: fields.sub, enabled: fields.enabled });
        rule.scheduleRevision = (rule.scheduleRevision || 0) + 1;
      } else if (type === 'recurring.toggle') rule.enabled = !!payload.enabled;
      else if (type === 'recurring.remove') { rule.deletedAt = timestamp; rule.enabled = false; }
      else if (type === 'recurring.releaseOccurrence') {
        const occurrence = (rule.occurrences || []).find(item => item.key === payload.occurrenceKey);
        keysAllowed(payload, ['ruleId', 'occurrenceKey', 'deletedCostRef', 'reason', 'explicitReRecord']);
        if (!payload.explicitReRecord || !occurrence || snapshot.costs.some(item => item.id === occurrence.costId) || !payload.deletedCostRef || payload.deletedCostRef.costId !== occurrence.costId || !String(payload.reason || '').trim()) fail('VALIDATION', 'occurrence');
        occurrence.releasedAt = timestamp;
        occurrence.releaseReason = payload.reason;
        occurrence.deletedCostRef = clone(payload.deletedCostRef);
        if (rule.installment && !rule.deletedAt) { rule.installment.index = Math.min(rule.installment.index, installmentIndex(rule, occurrence.date)); rule.enabled = true; }
      } else {
        const effective = effectiveRecurring(rule, payload.date);
        if (effective && !effective.pendingSchedule) { Object.assign(rule, effective); delete rule.pendingSchedule; }
        const key = occurrenceKey(rule, payload.date);
        if (key !== payload.occurrenceKey) fail('VALIDATION', 'occurrenceKey');
        validDate(payload.date, today);
        if (!recurringDueDate(rule, payload.date)) fail('VALIDATION', 'occurrenceDate');
        if (rule.deletedAt || rule.startAt && payload.date < rule.startAt || rule.endAt && payload.date > rule.endAt) fail('VALIDATION', 'occurrenceDate');
        const occurrence = (rule.occurrences || []).find(item => item.key === key && !item.releasedAt);
        if (occurrence) fail('OCCURRENCE_ALREADY_RECORDED');
        const cost = Object.assign({}, payload.costPayload, { recurringId: rule.id, occurrenceKey: key, recurringDate: payload.date });
        if (effective.installment && totalCents(cost) !== moneyCents(String(effective.amount))) fail('INSTALLMENT_AMOUNT_MISMATCH', 'totalCents');
        if (snapshot.costs.some(record => record.id === cost.id)) fail('VERSION_CONFLICT');
        costWrite(cost, null);
        advanceRecurring(rule, cost, payload.date, command.commandId);
      }
    }
    affected.push({ collection: 'tags', id: 'tags' });
  } else if (type === 'accounts.update') {
    read('tags', 'tags');
    keysAllowed(payload, ['listPatch']);
    (payload.listPatch || []).forEach(change => {
      keysAllowed(change, ['operation', 'accountKey', 'values', 'order']);
      const index = snapshot.tags.accounts.findIndex(item => item.key === change.accountKey), account = index >= 0 ? snapshot.tags.accounts[index] : null;
      if (change.operation === 'remove') {
        if (snapshot.costs.some(cost => cost.account === change.accountKey || (cost.settlements || []).some(payment => payment.accountKey === change.accountKey))) fail('ACCOUNT_IN_USE');
        snapshot.tags.accounts = snapshot.tags.accounts.filter(item => item.key !== change.accountKey);
      } else if (change.operation === 'reorder') {
        snapshot.tags.accounts.sort((left, right) => change.order.indexOf(left.key) - change.order.indexOf(right.key));
      } else {
        keysAllowed(change.values, ['name', 'openingCents', 'openingDate', 'openingAsOfAt', 'openingKnown']);
        const value = Object.assign({}, account, change.values, { key: change.accountKey });
        if (!value.name || value.openingCents !== undefined && (!Number.isSafeInteger(value.openingCents) || Math.abs(value.openingCents) > MONEY_MAX)) fail('VALIDATION', 'account');
        if (value.openingDate) validDate(value.openingDate, today);
        const boundaryChanged = !account || ['openingCents', 'openingDate', 'openingAsOfAt', 'openingKnown'].some(field => JSON.stringify(value[field]) !== JSON.stringify(account[field]));
        value.openingRevision = (account && account.openingRevision || 0) + (boundaryChanged ? 1 : 0);
        if (value.openingCents !== undefined) value.init = value.openingCents / 100;
        if (index >= 0) snapshot.tags.accounts[index] = value; else snapshot.tags.accounts.push(value);
      }
    });
    affected.push({ collection: 'tags', id: 'tags' });
  } else if (type === 'configuration.apply') {
    const kind = payload.kind, operation = payload.operation;
    const kinds = ['template', 'incomeType', 'logType', 'keyboard', 'subtype', 'costType', 'variety', 'tillage', 'preference'];
    const operations = ['create', 'update', 'rename', 'remove', 'reorder', 'reset'];
    if (!kinds.includes(kind) || !operations.includes(operation)) fail('VALIDATION', kinds.includes(kind) ? 'operation' : 'kind');
    const only = fields => keysAllowed(payload, ['kind', 'operation'].concat(fields));
    const text = (value, field, max) => {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > (max || 60)) fail('VALIDATION', field);
      return value.trim();
    };
    const reordered = (list, order, key) => {
      const keys = list.map(key);
      if (!Array.isArray(order) || order.length !== keys.length || new Set(order).size !== order.length || new Set(keys).size !== keys.length || order.some(item => !keys.includes(item))) fail('VALIDATION', 'order');
      return order.map(id => list[keys.indexOf(id)]);
    };
    if (operation === 'reset') {
      only([]);
      if (!['costType', 'incomeType', 'logType', 'subtype'].includes(kind)) fail('VALIDATION', 'operation');
      snapshot.tags.cost = clone(DEFAULT_TAGS.cost);
      snapshot.tags.income = clone(DEFAULT_TAGS.income);
      snapshot.tags.log = clone(DEFAULT_TAGS.log);
    } else if (kind === 'keyboard') {
      only(['values']);
      if (!['create', 'update'].includes(operation) || !payload.values || typeof payload.values !== 'object' || Array.isArray(payload.values)) fail('VALIDATION', 'values');
      keysAllowed(payload.values, ['preset', 'fnKey', 'recentCount', 'recentSub', 'thousands', 'vibrate', 'longClear']);
      if (!Object.keys(payload.values).length || payload.values.preset !== undefined && !['default', 'entry', 'simple', 'custom'].includes(payload.values.preset) || payload.values.fnKey !== undefined && !['again', 'clear', 'today', 'tpl', 'attach'].includes(payload.values.fnKey) || payload.values.recentCount !== undefined && (!Number.isSafeInteger(payload.values.recentCount) || payload.values.recentCount < 0 || payload.values.recentCount > 20) || ['recentSub', 'thousands', 'vibrate', 'longClear'].some(field => payload.values[field] !== undefined && typeof payload.values[field] !== 'boolean')) fail('VALIDATION', 'values');
      snapshot.tags.keyboard = Object.assign({}, snapshot.tags.keyboard, payload.values);
    } else if (kind === 'preference') {
      only(['values']);
      if (operation !== 'update') fail('VALIDATION', 'operation');
      keysAllowed(payload.values, ['logStock', 'stockInit']);
      if (!Object.keys(payload.values).length || Object.values(payload.values).some(value => typeof value !== 'boolean')) fail('VALIDATION', 'values');
      Object.assign(snapshot.tags, payload.values);
    } else if (kind === 'variety' || kind === 'tillage') {
      const variety = kind === 'variety', values = payload.values || {};
      only(['targetId', 'values', 'order']);
      keysAllowed(values, variety ? ['crop', 'name'] : ['name']);
      let crop = '';
      if (variety) {
        crop = text(values.crop, 'crop', 40);
        if (!/^[A-Za-z0-9_-]+$/.test(crop)) fail('VALIDATION', 'crop');
        if (!snapshot.tags.variety || typeof snapshot.tags.variety !== 'object' || Array.isArray(snapshot.tags.variety)) snapshot.tags.variety = {};
      }
      const stored = variety ? snapshot.tags.variety[crop] : snapshot.tags.tillage;
      if (stored !== undefined && (!Array.isArray(stored) || stored.some(item => typeof item !== 'string'))) fail('VALIDATION', kind);
      const list = stored ? stored.slice() : clone(variety ? DEFAULT_VARIETIES[crop] || [] : DEFAULT_TILLAGE);
      if (operation === 'reorder') {
        if (payload.targetId !== undefined || Object.keys(values).some(field => field !== 'crop')) fail('VALIDATION', 'payload');
        const result = reordered(list, payload.order, item => item);
        if (variety) snapshot.tags.variety[crop] = result; else snapshot.tags.tillage = result;
      } else if (operation === 'remove') {
        if (Object.keys(values).some(field => field !== 'crop') || payload.order !== undefined) fail('VALIDATION', 'payload');
        const target = text(payload.targetId, 'targetId', variety ? 20 : 12), index = list.indexOf(target);
        if (index < 0) fail('RECORD_NOT_FOUND', 'targetId');
        list.splice(index, 1);
        if (variety) snapshot.tags.variety[crop] = list; else snapshot.tags.tillage = list;
      } else {
        if (!['create', 'update', 'rename'].includes(operation) || payload.order !== undefined) fail('VALIDATION', 'operation');
        const name = text(values.name, 'name', variety ? 20 : 12);
        if (operation === 'create') {
          if (payload.targetId !== undefined || list.includes(name)) fail('VALIDATION', list.includes(name) ? 'name' : 'targetId');
          list.push(name);
        } else {
          const target = text(payload.targetId, 'targetId', variety ? 20 : 12), index = list.indexOf(target);
          if (index < 0) fail('RECORD_NOT_FOUND', 'targetId');
          if (list.includes(name)) fail('VALIDATION', 'name');
          list[index] = name;
          snapshot.seasons.forEach(season => {
            const field = variety ? 'variety' : 'tillage';
            if ((!variety || season.crop === crop) && season[field] === target) season[field] = name;
          });
        }
        if (variety) snapshot.tags.variety[crop] = list; else snapshot.tags.tillage = list;
      }
    } else if (kind === 'template') {
      const list = snapshot.tags.templates;
      if (operation === 'reorder') {
        only(['order']);
        snapshot.tags.templates = reordered(list, payload.order, item => item.id);
      } else if (operation === 'remove') {
        only(['targetId']);
        const index = list.findIndex(item => item.id === payload.targetId || item.name === payload.targetId);
        if (index < 0) fail('RECORD_NOT_FOUND', 'targetId');
        list.splice(index, 1);
      } else {
        only(['targetId', 'values']);
        if (!['create', 'update', 'rename'].includes(operation)) fail('VALIDATION', 'operation');
        const values = payload.values || {};
        keysAllowed(values, ['id', 'name', 'dir', 'cat', 'sub', 'mode', 'unitPrice', 'amount', 'people', 'split', 'note', 'subtypeName', 'splitMode', 'qty', 'mu', 'days', 'quantityBasis', 'account', 'debt', 'allocationKind', 'allocationLedger', 'allocations', 'calc']);
        if (operation === 'rename') keysAllowed(values, ['name']);
        if (operation !== 'update' && values.name === undefined || operation === 'update' && !Object.keys(values).length) fail('MISSING_REQUIRED', 'values');
        if (operation !== 'create' && values.id !== undefined) fail('VALIDATION', 'id');
        const index = operation === 'create' ? -1 : list.findIndex(item => item.id === payload.targetId || item.name === payload.targetId);
        if (operation !== 'create' && index < 0) fail('RECORD_NOT_FOUND', 'targetId');
        const id = index >= 0 ? list[index].id : payload.targetId || values.id;
        if (operation === 'create' && !id) fail('MISSING_REQUIRED', 'targetId');
        validId(id);
        if (operation === 'create' && values.id !== undefined && payload.targetId !== undefined && values.id !== payload.targetId) fail('VALIDATION', 'id');
        const record = Object.assign({}, index >= 0 ? list[index] : {}, values, { id });
        record.name = text(record.name, 'name', 60);
        if (list.some((item, itemIndex) => itemIndex !== index && (item.id === id || item.name === record.name))) fail('VALIDATION', 'name');
        if (record.dir !== undefined && !['in', 'out'].includes(record.dir)) fail('VALIDATION', 'dir');
        record.dir = record.dir === 'in' ? 'in' : 'out';
        record.cat = text(record.cat || 'agri', 'cat', 40);
        if (record.sub !== undefined && typeof record.sub !== 'string') fail('VALIDATION', 'sub');
        record.sub = record.sub === undefined ? '' : String(record.sub);
        record.mode = record.mode || record.calc && record.calc.mode || 'fixed';
        if (!['fixed', 'perMu', 'perDay', 'perJin', 'perMuPrice'].includes(record.mode)) fail('VALIDATION', 'mode');
        ['unitPrice', 'amount', 'people'].forEach(field => {
          const value = record[field] === undefined || record[field] === '' ? 0 : Number(record[field]);
          if (!Number.isFinite(value) || value < 0) fail('VALIDATION', field);
          record[field] = value;
        });
        moneyCents(record.amount);
        decimal(record.unitPrice, false);
        decimal(record.people, false);
        if (record.mode === 'fixed' ? !(record.amount > 0) : !(record.unitPrice > 0 || record.calc && decimal(record.calc.unitPriceDecimal, true) > 0)) fail('VALIDATION', record.mode === 'fixed' ? 'amount' : 'unitPrice');
        record.split = record.split || 'current';
        if (!['current', 'area', 'even', 'manual'].includes(record.split)) fail('VALIDATION', 'split');
        record.splitMode = values.split !== undefined && values.splitMode === undefined ? record.split : record.splitMode || record.split;
        record.subtypeName = values.sub !== undefined && values.subtypeName === undefined ? record.sub : record.subtypeName === undefined ? record.sub : record.subtypeName;
        record.note = record.note || '';
        if (typeof record.note !== 'string') fail('VALIDATION', 'note');
        if (index >= 0) list[index] = record; else list.push(record);
      }
    } else if (kind === 'incomeType' || kind === 'logType') {
      const income = kind === 'incomeType', field = income ? 'income' : 'log', list = snapshot.tags[field];
      const key = item => typeof item === 'string' ? item : item.name;
      if (operation === 'reorder') {
        only(['order']);
        snapshot.tags[field] = reordered(list, payload.order, key);
      } else if (operation === 'remove') {
        only(['targetId']);
        const index = list.findIndex(item => key(item) === payload.targetId);
        if (index < 0) fail('RECORD_NOT_FOUND', 'targetId');
        list.splice(index, 1);
      } else {
        only(['targetId', 'values']);
        if (!['create', 'update', 'rename'].includes(operation)) fail('VALIDATION', 'operation');
        const values = payload.values || {};
        keysAllowed(values, income ? ['name'] : ['name', 'color', 'costCat', 'costSub', 'fields', 'matType']);
        if (operation === 'rename') keysAllowed(values, ['name']);
        if (operation !== 'update' && values.name === undefined || operation === 'update' && !Object.keys(values).length) fail('MISSING_REQUIRED', 'values');
        const index = operation === 'create' ? -1 : list.findIndex(item => key(item) === payload.targetId);
        if (operation !== 'create' && index < 0) fail('RECORD_NOT_FOUND', 'targetId');
        const old = index >= 0 ? list[index] : null, name = text(values.name === undefined ? old && old.name : values.name, 'name', 60);
        if (list.some((item, itemIndex) => itemIndex !== index && key(item) === name)) fail('VALIDATION', 'name');
        if (income) {
          if (index >= 0) list[index] = name; else list.push(name);
        } else {
          const record = Object.assign({}, old, values, { name });
          keysAllowed(record, ['name', 'color', 'costCat', 'costSub', 'fields', 'matType']);
          record.color = record.color || LOG_COLORS[list.length % LOG_COLORS.length];
          record.costCat = record.costCat || ''; record.costSub = record.costSub || ''; record.matType = record.matType || '';
          if (!Array.isArray(record.fields) || new Set(record.fields).size !== record.fields.length || record.fields.some(item => !['mat', 'machine', 'area', 'growth', 'pest', 'moisture'].includes(item))) fail('VALIDATION', 'fields');
          if (record.costCat && (!Object.hasOwn(snapshot.tags.cost, record.costCat) || !Array.isArray(snapshot.tags.cost[record.costCat]))) fail('VALIDATION', 'costCat');
          if (record.costSub && (!record.costCat || !snapshot.tags.cost[record.costCat].includes(record.costSub))) fail('VALIDATION', 'costSub');
          ['color', 'costCat', 'costSub', 'matType'].forEach(field => { if (typeof record[field] !== 'string') fail('VALIDATION', field); });
          if (index >= 0) list[index] = record; else list.push(record);
        }
        if (index >= 0 && key(old) !== name) {
          snapshot.costs.forEach(cost => {
            if (cost.sub === key(old) && (income ? cost.dir === 'in' : false)) { cost.sub = name; cost.subtypeName = name; }
          });
          if (!income) snapshot.logs.forEach(log => { log.ops = (log.ops || []).map(op => op === key(old) ? name : op); });
        }
      }
    } else {
      const values = payload.values || {};
      only(['targetId', 'values', 'order']);
      keysAllowed(values, ['category', 'name']);
      const category = text(values.category, 'category', 40);
      if (!Object.hasOwn(snapshot.tags.cost, category) || !Array.isArray(snapshot.tags.cost[category])) fail('VALIDATION', 'category');
      const list = snapshot.tags.cost[category];
      if (operation === 'reorder') {
        if (payload.targetId !== undefined || values.name !== undefined) fail('VALIDATION', 'payload');
        snapshot.tags.cost[category] = reordered(list, payload.order, item => item);
      } else if (operation === 'remove') {
        if (values.name !== undefined || payload.order !== undefined) fail('VALIDATION', 'payload');
        const index = list.indexOf(payload.targetId);
        if (index < 0) fail('RECORD_NOT_FOUND', 'targetId');
        list.splice(index, 1);
        snapshot.tags.log.forEach(item => { if (item.costCat === category && item.costSub === payload.targetId) item.costSub = ''; });
      } else {
        if (!['create', 'update', 'rename'].includes(operation) || payload.order !== undefined) fail('VALIDATION', 'operation');
        const name = text(values.name, 'name', 60);
        if (operation === 'create') {
          if (payload.targetId !== undefined || list.includes(name)) fail('VALIDATION', list.includes(name) ? 'name' : 'targetId');
          list.push(name);
        } else {
          const index = list.indexOf(payload.targetId);
          if (index < 0) fail('RECORD_NOT_FOUND', 'targetId');
          if (list.includes(name)) fail('VALIDATION', 'name');
          list[index] = name;
          snapshot.costs.forEach(cost => { if ((cost.cat || cost.category) === category && cost.sub === payload.targetId) { cost.sub = name; cost.subtypeName = name; } });
          snapshot.tags.log.forEach(item => { if (item.costCat === category && item.costSub === payload.targetId) item.costSub = name; });
        }
      }
    }
    affected.push({ collection: 'tags', id: 'tags' });
  } else if (type === 'weather.correct' || type === 'weather.reset') {
    keysAllowed(payload, type === 'weather.correct' ? ['plotId', 'date', 'fields'] : ['plotId', 'date', 'resetFields']);
    read('plots', payload.plotId);
    validDate(payload.date, today);
    snapshot.weather[payload.plotId] = snapshot.weather[payload.plotId] || {};
    const current = snapshot.weather[payload.plotId][payload.date] || { t: null, p: null, wind: null, src: 'api' };
    const next = clone(current), api = current.apiValues || (current.src === 'manual' ? { t: null, p: null, wind: null } : { t: current.t === undefined ? null : current.t, p: current.p === undefined ? null : current.p, wind: current.wind === undefined ? null : current.wind });
    next.apiValues = api;
    next.manualOverlay = next.manualOverlay || (current.src === 'manual' ? { t: current.t, p: current.p, wind: current.wind } : {});
    if (type === 'weather.correct') {
      keysAllowed(payload.fields, ['t', 'p', 'wind']);
      Object.entries(payload.fields).forEach(([field, value]) => { if (value !== null && (!Number.isFinite(value) || field !== 't' && value < 0 || field === 't' && (value < -80 || value > 60))) fail('VALIDATION', field); next.manualOverlay[field] = value; });
    } else {
      if (!Array.isArray(payload.resetFields) || payload.resetFields.some(field => !['t', 'p', 'wind'].includes(field))) fail('VALIDATION', 'resetFields');
      payload.resetFields.forEach(field => delete next.manualOverlay[field]);
    }
    ['t', 'p', 'wind'].forEach(field => next[field] = Object.hasOwn(next.manualOverlay, field) ? next.manualOverlay[field] : next.apiValues[field]);
    next.src = Object.keys(next.manualOverlay).length ? 'manual' : 'api';
    next.updatedAt = timestamp;
    snapshot.weather[payload.plotId][payload.date] = next;
    affected.push({ collection: 'weather', id: payload.plotId + '@' + payload.date });
  } else if (type.startsWith('recycle.')) {
    const targets = type === 'recycle.empty' ? payload.targets : [payload];
    if (!Array.isArray(targets)) fail('VALIDATION', 'targets');
    targets.forEach(target => {
      if (!['costs', 'logs'].includes(target.collection)) fail('VALIDATION', 'collection');
      const item = read(target.collection, target.id);
      if (!item.deletedAt) fail('VALIDATION', 'deletedAt');
      if (type === 'recycle.restore') {
        if (timestamp - item.deletedAt >= 30 * 86400000 || item.deletedWithSeason) fail('RESTORE_EXPIRED');
        if (target.collection === 'costs') {
          ledgerOf(item).filter(allocation => allocation.attributionState === 'active' && allocation.seasonId).forEach(allocation => verifySeason(allocation.seasonId));
          if (allocationKindOf(item) === 'plot') ledgerOf(item).filter(allocation => allocation.attributionState === 'active').forEach(allocation => { if (!snapshot.plots.some(plot => plot.id === allocation.plotId && !plot.deletedAt)) fail('RESTORE_CONFLICT'); });
        }
        if (target.collection === 'logs') verifySeason(item.seasonId);
        delete item.deletedAt;
        put(target.collection, item);
      } else remove(target.collection, target.id, false);
    });
  } else if (type.startsWith('memory.')) {
    if (type === 'memory.forget') {
      remove('memory', payload.memoryId, false);
      snapshot.tags.memoryDeletionGeneration = (snapshot.tags.memoryDeletionGeneration || 0) + 1;
    } else {
      const update = type === 'memory.update', old = update ? read('memory', payload.memoryId) : null;
      if (!payload.sourceMessageId || !String(payload.userText || '').trim()) fail('MISSING_REQUIRED', 'sourceMessageId');
      keysAllowed(payload, update ? ['memoryId', 'userText', 'scope', 'sourceMessageId', 'kind', 'ruleKey'] : ['id', 'userText', 'scope', 'sourceMessageId', 'kind', 'ruleKey']);
      const memoryScope = payload.scope === undefined ? old || {} : payload.scope;
      keysAllowed(payload.scope || {}, ['plotId', 'seasonId']);
      if (memoryScope.plotId) { const plot = read('plots', memoryScope.plotId); if (plot.deletedAt) fail('RECORD_NOT_FOUND', 'plotId'); }
      if (memoryScope.seasonId) { const season = verifySeason(memoryScope.seasonId); if (memoryScope.plotId && season.plotId !== memoryScope.plotId) fail('SCOPE_VIOLATION'); }
      put('memory', Object.assign({}, old, { id: update ? old.id : payload.id, text: payload.userText, userText: payload.userText, sourceMessageId: payload.sourceMessageId, plotId: payload.scope === undefined ? old && old.plotId || '' : payload.scope.plotId || '', seasonId: payload.scope === undefined ? old && old.seasonId || '' : payload.scope.seasonId || '', kind: payload.kind === undefined ? old && old.kind || 'note' : payload.kind, ruleKey: payload.ruleKey === undefined ? old && old.ruleKey || '' : payload.ruleKey, source: 'user_confirmed', deletionGeneration: snapshot.tags.memoryDeletionGeneration || 0 }));
    }
  } else {
    keysAllowed(payload, ['nickname', 'verifiedAvatarRef']);
    fail('PROFILE_DEDICATED_SERVICE', 'profile');
  }
  const changes = changesBetween(before, snapshot);
  if (JSON.stringify(snapshot.tags).length > 200000) fail('CAPACITY_LIMIT');
  changes.forEach(change => { if (change.next) { change.next.businessVersion = version(change.next); const item = collectionRecord(snapshot, change.collection, change.id); if (item) item.businessVersion = change.next.businessVersion; } });
  changes.forEach(change => readReferences.set(change.collection + ':' + change.id, { collection: change.collection, id: change.id, version: version(change.previous) }));
  return { snapshot, changes, requiredReferences: Array.from(readReferences.values()), affected, receipt: { commandId: command.commandId, commandType: type, actionId: command.actionId || '', affectedRecordIds: changes.map(change => change.id), targetVersions: changes.map(change => ({ collection: change.collection, id: change.id, version: version(change.next) })), localStatus: 'saved', syncStatus: 'pending', actionStatus: 'localSavedAwaitingSync', appliedAt: timestamp } };
}
function execute(input, command, options) {
  if (!command.operations) return executeSingle(input, command, options);
  if (!Array.isArray(command.operations) || !command.operations.length || command.operations.length > 30 || command.commandType !== command.operations[0].commandType) fail('VALIDATION', 'operations');
  const before = clone(input);
  before.tags = normalizeTags(before.tags);
  before.weather = before.weather || {};
  COLLECTIONS.filter(col => !['tags', 'weather'].includes(col)).forEach(col => { if (!Array.isArray(before[col])) before[col] = []; });
  (command.expectedVersions || []).forEach(reference => { if (!versionMatches(collectionRecord(before, reference.collection, reference.id), reference.version)) fail('VERSION_CONFLICT', reference.id); });
  let snapshot = before;
  const references = new Map(), affected = [];
  command.operations.forEach((operation, index) => {
    keysAllowed(operation, ['commandType', 'payload']);
    const result = executeSingle(snapshot, { ...command, operations: undefined, commandType: operation.commandType, payload: operation.payload, commandId: command.commandId + ':' + index, expectedVersions: [] }, options);
    snapshot = result.snapshot;
    result.requiredReferences.forEach(reference => references.set(reference.collection + ':' + reference.id, { ...reference, version: version(collectionRecord(before, reference.collection, reference.id)) }));
    affected.push(...result.affected);
  });
  const changes = changesBetween(before, snapshot);
  return { snapshot, changes, requiredReferences: Array.from(references.values()), affected, receipt: { commandId: command.commandId, commandType: command.commandType, actionId: command.actionId || '', requestId: command.requestId || '', affectedRecordIds: changes.map(change => change.id), targetVersions: changes.map(change => ({ collection: change.collection, id: change.id, version: version(change.next) })), localStatus: 'saved', syncStatus: 'pending', actionStatus: 'localSavedAwaitingSync', appliedAt: options && options.now || Date.now(), operations: command.operations.map(operation => operation.commandType) } };
}
function actionCard(draft, snapshot, today) {
  const card = { id: draft.actionId || draft.id, actionId: draft.actionId || '', reqId: draft.reqId || '', type: draft.type, canonicalCommand: !!(draft.payload && AI_COMMAND_SCHEMAS[draft.type]), payload: clone(draft.payload || draft) };
  if (card.canonicalCommand) return card;
  const source = card.payload;
  if (draft.type === 'cost.create' && draft.cost) {
    const value = draft.cost, plotExpense = (value.dir || 'out') === 'out' && value.allocationMode !== 'season' && !!value.plotIds, ids = plotExpense ? value.plotIds : value.seasonIds || [value.seasonId], money = value.money || { mode: 'fixed', amount: 0 };
    let calc = { mode: money.mode || 'fixed' }, cents;
    if (calc.mode === 'fixed') cents = moneyCents(money.amount);
    else {
      calc.unitPriceDecimal = String(money.unitPrice);
      if (['perMu', 'perMuPrice'].includes(calc.mode)) calc.areaMuDecimal = String(money.mu > 0 ? money.mu : ids.reduce((sum, id) => {
        if (plotExpense) return sum + Number((snapshot.plots.find(item => item.id === id) || {}).area || 0);
        const season = snapshot.seasons.find(item => item.id === id);
        return sum + Number((snapshot.plots.find(item => season && item.id === season.plotId) || {}).area || 0);
      }, 0));
      else calc.quantityDecimal = String(calc.mode === 'perDay' ? money.people : money.qty);
      if (calc.mode === 'perDay') calc.quantityBasis = 'personDays';
      cents = calculatedCents(calc);
    }
    const weights = ids.map(id => {
      if (plotExpense) return { key: id, weight: ids.length === 1 ? 1 : Number((snapshot.plots.find(item => item.id === id) || {}).area || 0) };
      const season = snapshot.seasons.find(item => item.id === id);
      return { key: id, weight: ids.length === 1 ? 1 : Number((snapshot.plots.find(item => season && item.id === season.plotId) || {}).area || 0) };
    });
    const totalWeight = weights.reduce((sum, item) => sum + item.weight, 0);
    const parts = splitCents(cents, weights.map(item => Object.assign({}, item, { weight: totalWeight ? item.weight : 1 })));
    const account = snapshot.tags.accounts.find(item => item.key === value.account || item.name === value.account);
    card.payload = { date: value.date || today, dir: value.dir || 'out', category: value.category || value.cat, subtypeName: value.subtypeName || value.sub || '', totalCents: cents, allocationLedger: parts.map(item => plotExpense ? { plotId: item.key, originPlotId: item.key, amountCents: item.amountCents, attributionState: 'active' } : { seasonId: item.key, originSeasonId: item.key, amountCents: item.amountCents, attributionState: 'active' }), splitMode: ids.length > 1 ? 'area' : 'current', calc, note: value.note || '', accountKey: account ? account.key : null, settlement: value.settlement || (value.debt ? { state: 'unpaid', party: value.debt.party, dueDate: value.debt.dueDate || '' } : { state: 'unknown' }), ...(value.logId ? { logId: value.logId } : {}) };
    if ((value.dir || 'out') === 'out') card.payload.allocationKind = plotExpense ? 'plot' : 'season';
    if (plotExpense) card.payload.plotId = ids[0];
    if (card.payload.settlement.state === 'partial' && !card.payload.settlement.initialPayments) card.payload.settlement.initialPayments = [{ id: 'ai_' + (card.actionId || 'legacy:' + card.id) + ':0:payment', amountCents: card.payload.settlement.paidCents, occurredOn: card.payload.date, timePrecision: 'date', ...(account ? { accountKey: account.key } : {}) }];
    if (value.soldQtyJinDecimal !== undefined) card.payload.soldQtyJinDecimal = value.soldQtyJinDecimal;
    if (value.grainAllocations) card.payload.grainAllocations = value.grainAllocations;
  } else if (draft.type === 'log.create') card.payload = { ...clone(draft.log || source), ...(draft.cost ? { cost: clone(draft.cost) } : {}) };
  else if (draft.type === 'recurring.create') card.payload = clone(draft.recurring || source);
  else if (draft.type === 'task.create') card.payload = { ...source, dueStart: source.dueStart || source.date || today, dueEnd: source.dueEnd || source.date || today, why: source.why || [], steps: source.steps || [] };
  else if (draft.type === 'task.update') card.payload = { ...source, dueStart: source.dueStart || source.date, dueEnd: source.dueEnd || source.date };
  else if (draft.type === 'log.update') {
    const patch = source.patch || {};
    ['text', 'ops', 'materials', 'machine', 'areaMu', 'growth', 'pest', 'moisture', 'stockChoice', 'phase', 'date'].forEach(field => { if (source[field] !== undefined && !(['ops', 'materials'].includes(field) && source[field] === null)) patch[field] = source[field]; });
    card.payload = { logId: source.logId, patch };
  } else if (draft.type === 'stage.calibrate') {
    const season = snapshot.seasons.find(item => item.id === source.seasonId);
    const stages = STAGE_REFERENCES[season && season.crop] || [];
    const stage = stages.find(item => item.key === source.stage || item.name === source.stage);
    if (!stage) fail('VALIDATION', 'observedStage');
    card.payload.stage = stage.key;
    card.payload.date = source.date || today;
    if (!season) fail('RECORD_NOT_FOUND');
  }
  return card;
}
function actionBinding(operations) {
  return fingerprint(operations.map(operation => {
    const payload = clone(operation.payload);
    return { commandType: operation.commandType, payload };
  }));
}
function logPayload(source, seasonId, id, snapshot) {
  const season = snapshot.seasons.find(item => item.id === seasonId);
  if (!season) fail('RECORD_NOT_FOUND');
  const result = { id, seasonId, date: source.date, phase: source.phase || 'inSeason', ops: source.ops || [], text: source.text || '', machine: source.machine || '', growth: source.growth || '', pest: source.pest || '', moisture: source.moisture || '', stockChoice: source.stockChoice || 'recordOnly', materials: (source.materials || []).map(material => ({ type: material.type || '其他', name: material.name || '', quantityBasis: material.quantityBasis || (/\/亩$/.test(material.unit || '') ? 'perMu' : 'total'), quantityDecimal: material.quantityDecimal === undefined ? material.rate === '' ? null : String(material.rate) : material.quantityDecimal, baseUnit: material.baseUnit || String(material.unit || '').replace(/\/亩$/, ''), ...(material.areaMuDecimal ? { areaMuDecimal: material.areaMuDecimal } : {}) })) };
  if (source.areaMuDecimal || source.areaMu) result.areaMuDecimal = String(source.areaMuDecimal || source.areaMu);
  if (source.taskId && (snapshot.tasks.find(item => item.id === source.taskId) || {}).seasonId === seasonId) result.taskId = source.taskId;
  return result;
}
function actionOperations(card, snapshot, today) {
  const source = card.payload || {}, actionId = card.actionId || 'legacy:' + card.id, id = 'ai_' + actionId + ':0';
  const operation = (commandType, payload) => ({ commandType, payload });
  if (card.canonicalCommand === true && AI_COMMAND_SCHEMAS[card.type]) {
    if (!schemaMatches(source, { type: 'object', additionalProperties: false, properties: AI_COMMAND_SCHEMAS[card.type], required: AI_COMMAND_REQUIRED[card.type] })) fail('VALIDATION');
    return [operation(card.type, card.type === 'stock.move' ? { ...source, id: 'ai_' + actionId + ':movement' } : source)];
  }
  const memory = (text, scope, kind, ruleKey) => operation('memory.create', { id: 'ai_' + actionId + ':memory', userText: text, scope, sourceMessageId: card.reqId || card.id, ...(kind ? { kind } : {}), ...(ruleKey ? { ruleKey } : {}) });
  if (card.type.startsWith('cost.') || card.type === 'debt.settle') return [operation(card.type, costPayload(card, today))];
  if (card.type === 'plot.create') return [operation('plot.create', { id, name: source.name, areaDecimal: String(source.areaDecimal === undefined ? source.area : source.areaDecimal), address: source.address || '' })];
  if (card.type === 'plot.update') {
    const patch = source.patch || {};
    if (source.name) patch.name = source.name;
    if (source.area !== undefined && source.area !== '') patch.areaDecimal = String(source.area);
    return [operation('plot.update', { id: source.plotId || source.id, patch })];
  }
  if (card.type === 'plot.remove') fail('PLOT_REMOVAL_DEDICATED_SERVICE', 'plotId');
  if (card.type === 'plot.locate') return [operation('plot.locate', { plotId: source.plotId, selectedPosition: source.selectedPosition, selectionReceiptId: source.selectionReceiptId })];
  if (card.type === 'season.create') return [operation('season.start', { id, plotId: source.plotId, crop: source.crop, sowDate: source.sowDate, variety: source.variety || '', ...(source.seedRate ? { seedRateDecimal: String(source.seedRate) } : {}), tillage: source.tillage || '' })];
  if (card.type === 'season.harvest') return [operation('harvest.upsert', { mode: 'single', seasonId: source.seasonId, date: source.date, ...(source.yieldJin !== '' && source.yieldJin !== undefined ? { yieldJinDecimal: String(source.yieldJin) } : {}), note: source.note || '' })];
  if (card.type === 'season.remove') return [operation('season.remove', { seasonId: source.seasonId })];
  if (card.type === 'season.update' || card.type === 'season.variety') {
    const patch = { ...source.patch };
    ['crop', 'sowDate', 'variety', 'tillage'].forEach(field => { if (source[field]) patch[field] = source[field]; });
    if (source.seedRate !== undefined && source.seedRate !== '' && source.seedRate !== 0) patch.seedRateDecimal = String(source.seedRate);
    return [operation('season.update', { seasonId: source.seasonId, patch })];
  }
  if (card.type === 'stage.calibrate') return [operation('stage.calibrate', { seasonId: source.seasonId, observedStage: source.stage, date: source.date || today })];
  if (card.type === 'log.create') {
    const seasons = source.seasonIds || (source.seasonId ? [source.seasonId] : []);
    if (!seasons.length) fail('MISSING_REQUIRED');
    if (seasons.length > 1 && (source.materials || []).some(material => (material.quantityBasis || (/\/亩$/.test(material.unit || '') ? 'perMu' : 'total')) === 'total') && !source.seasonMaterials) fail('MATERIAL_ALLOCATION_REQUIRED');
    const logs = seasons.map((seasonId, index) => operation('log.create', logPayload({ ...source, ...(source.seasonMaterials ? { materials: source.seasonMaterials[seasonId] || [] } : {}), ...(seasons.length > 1 ? { areaMu: (snapshot.plots.find(item => item.id === (snapshot.seasons.find(season => season.id === seasonId) || {}).plotId) || {}).area } : {}) }, seasonId, 'ai_' + actionId + ':' + index, snapshot)));
    if (!source.cost) return logs;
    if (seasons.length !== 1) fail('MATERIAL_ALLOCATION_REQUIRED');
    const costCard = actionCard({ type: 'cost.create', actionId: actionId + ':cost', reqId: card.reqId, cost: { ...source.cost, seasonIds: seasons, date: source.cost.date || source.date } }, snapshot, today);
    const expense = costPayload(costCard, today);
    expense.logId = logs[0].payload.id;
    return logs.concat(operation('cost.create', expense));
  }
  if (card.type === 'log.update') {
    const old = snapshot.logs.find(item => item.id === source.logId);
    if (!old) fail('RECORD_NOT_FOUND');
    const patch = { ...source.patch };
    for (const field of ['ops', 'materials']) if (patch[field] === null) delete patch[field];
    const merged = { ...old, ...source, ...patch };
    for (const field of ['ops', 'materials']) if (merged[field] === null) merged[field] = old[field];
    const payload = logPayload(merged, old.seasonId, old.id, snapshot);
    delete payload.id;
    return [operation('log.update', { logId: old.id, patch: payload })];
  }
  if (card.type === 'log.remove') return [operation('log.remove', { logId: source.logId })];
  if (card.type === 'task.create') return [operation('task.create', { id, seasonId: source.seasonId, title: source.title, dueStart: source.dueStart, dueEnd: source.dueEnd || source.dueStart, source: source.source || 'user', why: source.why || [], steps: source.steps || [], ref: source.ref || '', ops: source.ops || [] })];
  if (card.type === 'task.update') return [operation('task.update', { taskId: source.taskId, patch: { dueStart: source.dueStart, dueEnd: source.dueEnd || source.dueStart } })];
  if (card.type === 'task.complete') return [operation('task.complete', { taskId: source.taskId, date: source.date || today })];
  if (card.type === 'task.dismiss') {
    const result = [operation('task.dismiss', { taskId: source.taskId, reason: source.reason || '用户确认不做' })];
    const task = snapshot.tasks.find(item => item.id === source.taskId);
    if (source.remember && task && task.key) result.push(memory(task.title + '以后不再提醒', { plotId: task.plotId, seasonId: task.seasonId }, 'suppress', task.key));
    return result;
  }
  if (card.type === 'memory.add') return [operation('memory.create', { id, userText: source.text, scope: { plotId: source.plotId || '', seasonId: source.seasonId || '' }, sourceMessageId: card.reqId || card.id })];
  if (card.type === 'memory.remove') return [operation('memory.forget', { memoryId: source.id })];
  if (card.type === 'weather.set') return [operation('weather.correct', { plotId: source.plotId, date: source.date, fields: Object.fromEntries(['t', 'p', 'wind'].filter(field => source[field] !== undefined && source[field] !== '').map(field => [field, source[field]])) })];
  if (card.type === 'recurring.create') return [operation('recurring.create', { id, name: source.name, dir: source.dir || 'out', category: source.cat, sub: source.sub || '', frequency: source.freq, day: source.day, ...(['quarter', 'year'].includes(source.freq) ? { anchorMonth: source.month } : {}), startAt: source.startAt || today, calc: { mode: 'fixed', amount: source.amount }, enabled: true })];
  if (card.type.startsWith('tag.')) return [operation('configuration.apply', { kind: card.type === 'tag.cost' ? 'subtype' : card.type === 'tag.log' ? 'logType' : 'incomeType', operation: 'create', values: { name: source.name, ...(source.cat ? { category: source.cat } : {}) } })];
  if (card.type === 'stock.adjust') {
    const item = snapshot.tags.stock.find(item => item.name === source.name), itemId = item && item.id || 'ai_' + actionId + ':stock';
    const result = item ? [] : [operation('stock.item.create', { id: itemId, name: source.name, baseUnit: source.unit || '件' })];
    result.push(operation('stock.move', { id: 'ai_' + actionId + ':movement', itemId, direction: source.qty >= 0 ? 'in' : 'out', quantityDecimal: String(Math.abs(source.qty)), baseUnit: source.unit || item && item.unit || '件', occurredOn: source.date || today, timePrecision: 'date', unitCostDecimal: source.price ? String(source.price) : null, recordOnly: false }));
    return result;
  }
  fail('VALIDATION');
}
function costPayload(card, today) {
  const source = card.payload;
  const actionId = card.actionId || 'legacy:' + card.id;
  if (card.type === 'cost.remove') return { costId: source.costId };
  if (card.type === 'cost.update') return { id: source.costId || source.id, patch: source.patch };
  if (card.type === 'debt.settle') return { costId: source.costId, payment: { id: 'ai_' + actionId + ':payment', amountCents: moneyCents(source.amount), occurredOn: source.date || today, timePrecision: source.occurredAt ? 'minute' : 'date', ...(source.accountKey ? { accountKey: source.accountKey } : {}), ...(source.method ? { method: source.method } : {}), ...(source.occurredAt ? { occurredAt: source.occurredAt } : {}) } };
  const id = 'ai_' + actionId + ':0';
  const total = source.totalCents === undefined ? source.allocations.reduce((sum, item) => sum + moneyCents(item.amount), 0) : source.totalCents;
  const calc = clone(source.calc || { mode: 'fixed' });
  if (calc.mode !== 'fixed') {
    calc.unitPriceDecimal = String(calc.unitPriceDecimal === undefined ? calc.unitPrice : calc.unitPriceDecimal);
    if (['perMu', 'perMuPrice'].includes(calc.mode)) calc.areaMuDecimal = String(calc.areaMuDecimal === undefined ? calc.mu : calc.areaMuDecimal);
    else calc.quantityDecimal = String(calc.quantityDecimal === undefined ? calc.mode === 'perDay' ? calc.people : calc.qty : calc.quantityDecimal);
    if (calc.mode === 'perDay') calc.quantityBasis = 'personDays';
    ['unitPrice', 'mu', 'people', 'qty', 'unit'].forEach(field => delete calc[field]);
  }
  const plot = source.allocationKind === 'plot' || (source.allocations || []).some(item => item.plotId);
  const payload = { id, dir: source.dir || 'out', date: source.date, category: source.category || source.cat, subtypeName: source.subtypeName || source.sub || '', splitMode: source.splitMode || source.split || 'current', totalCents: total, allocationLedger: source.allocationLedger || source.allocations.map(item => plot ? { plotId: item.plotId, originPlotId: item.plotId, amountCents: moneyCents(item.amount), attributionState: 'active' } : { seasonId: item.seasonId, originSeasonId: item.seasonId, amountCents: moneyCents(item.amount), attributionState: 'active' }), calc, note: source.note || '', settlement: source.settlement || (source.debt ? { state: 'unpaid', party: source.debt.party, dueDate: source.debt.dueDate || '' } : { state: 'unknown' }) };
  if (source.allocationKind) payload.allocationKind = source.allocationKind;
  if (plot) payload.plotId = source.plotId || source.allocations && source.allocations[0] && source.allocations[0].plotId || null;
  if (source.accountKey !== undefined || source.account) payload.accountKey = source.accountKey === undefined ? source.account : source.accountKey;
  if (source.logId) payload.logId = source.logId;
  if (source.attachments) payload.attachments = source.attachments;
  if (source.expr !== undefined) payload.expr = source.expr;
  if (payload.category === 'grain' && payload.dir === 'in') {
    if (source.soldQtyJinDecimal !== undefined) payload.soldQtyJinDecimal = source.soldQtyJinDecimal;
    else if (source.calc && source.calc.mode === 'perJin') payload.soldQtyJinDecimal = String(source.calc.quantityDecimal === undefined ? source.calc.qty : source.calc.quantityDecimal);
    if (source.grainAllocations) payload.grainAllocations = source.grainAllocations;
    else if (payload.soldQtyJinDecimal && payload.allocationLedger.length === 1) payload.grainAllocations = [{ seasonId: payload.allocationLedger[0].seasonId, quantityJinDecimal: payload.soldQtyJinDecimal }];
  }
  if (['paid', 'partial'].includes(payload.settlement.state) && !payload.settlement.initialPayments) payload.settlement.initialPayments = [{ id: id + ':payment', amountCents: payload.settlement.state === 'paid' ? total : payload.settlement.paidCents, occurredOn: source.date, timePrecision: 'date', ...(payload.accountKey ? { accountKey: payload.accountKey } : {}) }];
  return payload;
}
const AI_STRING = { type: 'string' };
const AI_ALLOCATIONS = { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, properties: { seasonId: { type: ['string', 'null'] }, originSeasonId: { type: ['string', 'null'] }, plotId: { type: ['string', 'null'] }, originPlotId: { type: ['string', 'null'] }, amountCents: { type: 'integer', minimum: 0 }, attributionState: { type: 'string', enum: ['active', 'deletedSeason', 'unassigned'] } }, required: ['amountCents', 'attributionState'] } };
const AI_CALC = { type: 'object', additionalProperties: false, properties: { mode: { type: 'string', enum: ['fixed', 'perMu', 'perDay', 'perJin', 'perMuPrice'] }, unitPriceDecimal: AI_STRING, quantityDecimal: AI_STRING, quantityBasis: AI_STRING, areaMuDecimal: AI_STRING, peopleDecimal: AI_STRING, daysDecimal: AI_STRING }, required: ['mode'] };
const AI_SETTLEMENT = { type: 'object', additionalProperties: false, properties: { state: { type: 'string', enum: ['unknown', 'unpaid', 'partial', 'paid'] }, party: AI_STRING, dueDate: AI_STRING, paidCents: { type: 'integer', minimum: 0 }, initialPayments: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: AI_STRING, amountCents: { type: 'integer', minimum: 1 }, occurredOn: AI_STRING, occurredAt: AI_STRING, timePrecision: { type: 'string', enum: ['date', 'minute', 'second'] }, accountKey: AI_STRING, method: AI_STRING }, required: ['id', 'amountCents', 'occurredOn', 'timePrecision'] } } }, required: ['state'] };
const AI_COST_PROPERTIES = {
  id: AI_STRING, dir: { type: 'string', enum: ['in', 'out'] }, date: AI_STRING, category: AI_STRING, subtypeName: AI_STRING,
  splitMode: { type: 'string', enum: ['current', 'area', 'even', 'manual'] }, allocationKind: { type: 'string', enum: ['season', 'plot'] }, plotId: { type: ['string', 'null'] }, totalCents: { type: 'integer', minimum: 1 }, allocationLedger: AI_ALLOCATIONS,
  calc: AI_CALC, expr: { type: ['string', 'null'] }, settlement: AI_SETTLEMENT, accountKey: { type: ['string', 'null'] }, note: AI_STRING, logId: { type: ['string', 'null'] },
  attachments: { type: 'array', items: { type: 'object' } }, soldQtyJinDecimal: { type: ['string', 'null'] },
  grainAllocations: { type: ['array', 'null'], items: { type: 'object', additionalProperties: false, properties: { seasonId: AI_STRING, quantityJinDecimal: AI_STRING }, required: ['seasonId', 'quantityJinDecimal'] } },
  harvestRefs: { type: 'array', items: { type: 'object' } }, recurringId: AI_STRING, recurringDate: AI_STRING, occurrenceKey: AI_STRING
};
const AI_COST_CREATE = Object.fromEntries(Object.entries(AI_COST_PROPERTIES).filter(([field]) => field !== 'id').concat([['id', AI_STRING]]));
const AI_COST_PATCH = { type: 'object', additionalProperties: false, properties: Object.fromEntries(Object.entries(AI_COST_PROPERTIES).filter(([field]) => field !== 'id')) };
const AI_RECORD_TARGET = { collection: { type: 'string', enum: ['costs', 'logs'] }, id: AI_STRING, deletionRef: AI_STRING };
const AI_SEASON_FIELDS = { crop: { type: 'string', enum: ['wheat', 'corn'] }, sowDate: AI_STRING, variety: { type: 'string', maxLength: 60 }, seedRateDecimal: AI_STRING, tillage: AI_STRING };
const AI_LOG_FIELDS = { seasonId: AI_STRING, date: AI_STRING, phase: { type: 'string', enum: ['preSowing', 'inSeason', 'postHarvest'] }, ops: { type: 'array', minItems: 1, items: AI_STRING }, text: { type: 'string', maxLength: 2000 }, machine: AI_STRING, areaMuDecimal: AI_STRING, growth: AI_STRING, pest: AI_STRING, moisture: AI_STRING, stockChoice: { type: 'string', enum: ['deduct', 'recordOnly'] }, taskId: AI_STRING, materials: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { type: AI_STRING, name: AI_STRING, quantityBasis: { type: 'string', enum: ['total', 'perMu'] }, quantityDecimal: { type: ['string', 'null'] }, baseUnit: AI_STRING, areaMuDecimal: AI_STRING }, required: ['name', 'quantityBasis', 'quantityDecimal', 'baseUnit'] } } };
const AI_COMMAND_SCHEMAS = {
  'plot.create': { id: AI_STRING, name: { type: 'string', maxLength: 60 }, areaDecimal: AI_STRING, address: AI_STRING },
  'plot.update': { id: AI_STRING, patch: { type: 'object', additionalProperties: false, properties: { name: { type: 'string', maxLength: 60 }, areaDecimal: AI_STRING, address: AI_STRING } } },
  'season.start': { id: AI_STRING, plotId: AI_STRING, ...AI_SEASON_FIELDS },
  'season.update': { seasonId: AI_STRING, patch: { type: 'object', additionalProperties: false, properties: AI_SEASON_FIELDS } },
  'season.remove': { seasonId: AI_STRING, reason: AI_STRING },
  'stage.calibrate': { seasonId: AI_STRING, observedStage: AI_STRING, date: AI_STRING },
  'cost.create': AI_COST_PROPERTIES,
  'cost.remove': { costId: AI_STRING, reason: AI_STRING },
  'debt.settle': { costId: AI_STRING, payment: AI_SETTLEMENT.properties.initialPayments.items },
  'log.create': { id: AI_STRING, ...AI_LOG_FIELDS },
  'log.update': { logId: AI_STRING, patch: { type: 'object', additionalProperties: false, properties: AI_LOG_FIELDS } },
  'log.remove': { logId: AI_STRING, reason: AI_STRING },
  'task.create': { id: AI_STRING, seasonId: AI_STRING, title: { type: 'string', maxLength: 60 }, dueStart: AI_STRING, dueEnd: AI_STRING, source: { type: 'string', enum: ['user', 'advice'] }, why: { type: 'array', items: AI_STRING }, steps: { type: 'array', items: AI_STRING } },
  'task.update': { taskId: AI_STRING, patch: { type: 'object', additionalProperties: false, properties: { title: { type: 'string', maxLength: 60 }, dueStart: AI_STRING, dueEnd: AI_STRING, reason: AI_STRING } } },
  'task.complete': { taskId: AI_STRING, date: AI_STRING, logId: AI_STRING },
  'task.dismiss': { taskId: AI_STRING, reason: AI_STRING },
  'memory.forget': { memoryId: AI_STRING },
  'cost.update': { id: AI_STRING, costId: AI_STRING, patch: AI_COST_PATCH },
  'grainSale.create': AI_COST_PROPERTIES,
  'grainSale.update': { id: AI_STRING, costId: AI_STRING, patch: AI_COST_PATCH },
  'harvest.upsert': { mode: { type: 'string', enum: ['single', 'batch'] }, seasonId: AI_STRING, date: AI_STRING, yieldJinDecimal: AI_STRING, rows: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { seasonId: AI_STRING, plotId: AI_STRING, date: AI_STRING, yieldJinDecimal: AI_STRING, note: AI_STRING }, required: ['seasonId', 'date'] } }, note: AI_STRING, saleIntent: { type: 'object', additionalProperties: false, properties: AI_COST_CREATE, required: ['id', 'dir', 'date', 'category', 'totalCents', 'allocationLedger', 'calc', 'settlement'] }, withdraw: { type: 'boolean' } },
  'season.restore': { seasonId: AI_STRING, deletionInfoRef: AI_STRING },
  'season.purge': { seasonId: AI_STRING, reason: AI_STRING },
  'log.correctAppliedUsage': { logId: AI_STRING, oldAppliedRef: AI_STRING, desiredApplied: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { itemId: AI_STRING, baseUnit: AI_STRING, consumedDecimal: AI_STRING }, required: ['itemId', 'baseUnit', 'consumedDecimal'] } }, reason: AI_STRING },
  'stock.item.create': { id: AI_STRING, name: AI_STRING, baseUnit: AI_STRING, warnAt: { type: 'number', minimum: 0 } },
  'stock.item.remove': { itemId: AI_STRING },
  'recurring.create': { id: AI_STRING, name: AI_STRING, dir: { type: 'string', enum: ['in', 'out'] }, category: AI_STRING, sub: AI_STRING, frequency: { type: 'string', enum: ['week', 'month', 'quarter', 'year'] }, day: { type: 'integer', minimum: 0, maximum: 31 }, anchorMonth: { type: 'integer', minimum: 1, maximum: 12 }, startAt: AI_STRING, endAt: AI_STRING, calc: { ...AI_CALC, properties: { ...AI_CALC.properties, amount: { type: 'number' } } }, enabled: { type: 'boolean' }, installTotalCents: { type: 'integer', minimum: 1 }, installPeriods: { type: 'integer', minimum: 2 } },
  'recurring.recordOccurrence': { ruleId: AI_STRING, occurrenceKey: AI_STRING, date: AI_STRING, costPayload: { type: 'object', additionalProperties: false, properties: AI_COST_CREATE, required: ['id', 'dir', 'date', 'category', 'totalCents', 'allocationLedger', 'calc', 'settlement'] } },
  'recurring.releaseOccurrence': { ruleId: AI_STRING, occurrenceKey: AI_STRING, deletedCostRef: { type: 'object', additionalProperties: false, properties: { costId: AI_STRING, commandId: AI_STRING }, required: ['costId'] }, reason: AI_STRING, explicitReRecord: { type: 'boolean', enum: [true] } },
  'configuration.apply': { kind: { type: 'string', enum: ['template', 'incomeType', 'logType', 'keyboard', 'subtype', 'costType', 'variety', 'tillage', 'preference'] }, operation: { type: 'string', enum: ['create', 'update', 'rename', 'remove', 'reorder', 'reset'] }, targetId: AI_STRING, values: { type: 'object' }, order: { type: 'array', items: AI_STRING } },
  'weather.correct': { plotId: AI_STRING, date: AI_STRING, fields: { type: 'object', additionalProperties: false, properties: { t: { type: ['number', 'null'], minimum: -80, maximum: 60 }, p: { type: ['number', 'null'], minimum: 0 }, wind: { type: ['number', 'null'], minimum: 0 } } } },
  'recycle.restore': AI_RECORD_TARGET,
  'recycle.purge': AI_RECORD_TARGET,
  'recycle.empty': { targets: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, properties: AI_RECORD_TARGET, required: ['collection', 'id'] } } },
  'memory.create': { id: AI_STRING, userText: AI_STRING, scope: { type: 'object', additionalProperties: false, properties: { plotId: AI_STRING, seasonId: AI_STRING } }, sourceMessageId: AI_STRING, kind: AI_STRING, ruleKey: AI_STRING },
  'budget.set': { seasonId: { type: 'string' }, mode: { type: 'string', enum: ['none', 'total', 'perMu'] }, totalCents: { type: 'integer', minimum: 1 }, perMuPriceDecimal: { type: 'string' }, categories: { type: 'object', properties: { agri: { type: 'number', minimum: 0 }, mach: { type: 'number', minimum: 0 }, trans: { type: 'number', minimum: 0 }, labor: { type: 'number', minimum: 0 }, asset: { type: 'number', minimum: 0 } }, additionalProperties: false } },
  'accounts.update': { listPatch: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, properties: { operation: { type: 'string', enum: ['create', 'update', 'remove', 'reorder'] }, accountKey: { type: 'string' }, order: { type: 'array', items: { type: 'string' } }, values: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, openingCents: { type: 'integer' }, openingDate: { type: 'string' }, openingAsOfAt: { type: 'string' }, openingKnown: { type: 'boolean' } } } }, required: ['operation', 'accountKey'] } } },
  'recurring.update': { ruleId: { type: 'string' }, patch: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, dir: { type: 'string', enum: ['in', 'out'] }, category: { type: 'string' }, sub: { type: 'string' }, day: { type: 'integer', minimum: 0, maximum: 31 }, endAt: { type: 'string' }, enabled: { type: 'boolean' }, calc: { type: 'object', additionalProperties: false, properties: { mode: { type: 'string', enum: ['fixed', 'perMu', 'perDay', 'perJin', 'perMuPrice'] }, amount: { type: 'number' }, unitPriceDecimal: { type: 'string' } }, required: ['mode'] } } } },
  'recurring.toggle': { ruleId: { type: 'string' }, enabled: { type: 'boolean' } },
  'recurring.remove': { ruleId: { type: 'string' } },
  'task.reopen': { taskId: { type: 'string' }, reason: { type: 'string' } },
  'stock.initialize': { itemId: { type: 'string' }, name: { type: 'string' }, baseUnit: { type: 'string' }, openingQtyDecimal: { type: 'string' }, openingOn: { type: 'string' }, unitCostDecimal: { type: ['string', 'null'] }, quantityOnly: { type: 'boolean' } },
  'stock.move': { itemId: { type: 'string' }, direction: { type: 'string', enum: ['in', 'out'] }, quantityDecimal: { type: 'string' }, baseUnit: { type: 'string' }, occurredOn: { type: 'string' }, occurredAt: { type: 'string' }, timePrecision: { type: 'string', enum: ['date', 'minute', 'second'] }, daySequence: { type: 'integer', minimum: 1 }, unitCostDecimal: { type: ['string', 'null'] }, recordOnly: { type: 'boolean' } },
  'stock.item.update': { itemId: { type: 'string' }, patch: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, baseUnit: { type: 'string' }, warnAt: { type: 'number', minimum: 0 } } } },
  'stock.movement.update': { itemId: { type: 'string' }, eventId: { type: 'string' }, reason: { type: 'string' }, patch: { type: 'object', additionalProperties: false, properties: { unitCostDecimal: { type: ['string', 'null'] }, occurredOn: { type: 'string' }, occurredAt: { type: 'string' }, timePrecision: { type: 'string', enum: ['date', 'minute', 'second'] }, daySequence: { type: 'integer', minimum: 1 } } } },
  'weather.reset': { plotId: { type: 'string' }, date: { type: 'string' }, resetFields: { type: 'array', minItems: 1, items: { type: 'string', enum: ['t', 'p', 'wind'] } } },
  'memory.update': { memoryId: { type: 'string' }, userText: { type: 'string' }, sourceMessageId: { type: 'string' } }
};
const AI_COMMAND_REQUIRED = {
  'plot.create': ['id', 'name', 'areaDecimal'], 'plot.update': ['id', 'patch'], 'season.start': ['id', 'plotId', 'crop', 'sowDate'], 'season.update': ['seasonId', 'patch'], 'season.remove': ['seasonId'], 'stage.calibrate': ['seasonId', 'observedStage', 'date'],
  'cost.remove': ['costId'], 'debt.settle': ['costId', 'payment'], 'debt.unsettle': ['costId', 'paymentId'], 'log.create': ['id', 'seasonId', 'date', 'ops', 'stockChoice'], 'log.update': ['logId', 'patch'], 'log.remove': ['logId'],
  'task.create': ['id', 'seasonId', 'title', 'dueStart', 'source'], 'task.update': ['taskId', 'patch'], 'task.complete': ['taskId', 'date'], 'task.dismiss': ['taskId', 'reason'], 'memory.forget': ['memoryId'],
  'cost.create': ['id', 'dir', 'date', 'category', 'totalCents', 'allocationLedger', 'calc', 'settlement'], 'cost.update': ['costId', 'patch'],
  'grainSale.create': ['id', 'dir', 'date', 'category', 'totalCents', 'allocationLedger', 'calc', 'settlement'], 'grainSale.update': ['costId', 'patch'],
  'harvest.upsert': ['mode'], 'season.restore': ['seasonId'], 'season.purge': ['seasonId'], 'log.correctAppliedUsage': ['logId', 'oldAppliedRef', 'desiredApplied', 'reason'],
  'stock.item.create': ['id', 'name', 'baseUnit'], 'stock.item.remove': ['itemId'],
  'recurring.create': ['id', 'name', 'dir', 'category', 'frequency', 'startAt', 'calc', 'enabled'], 'recurring.recordOccurrence': ['ruleId', 'occurrenceKey', 'date', 'costPayload'], 'recurring.releaseOccurrence': ['ruleId', 'occurrenceKey', 'deletedCostRef', 'reason', 'explicitReRecord'],
  'configuration.apply': ['kind', 'operation'], 'weather.correct': ['plotId', 'date', 'fields'], 'recycle.restore': ['collection', 'id'], 'recycle.purge': ['collection', 'id'], 'recycle.empty': ['targets'], 'memory.create': ['id', 'userText', 'scope', 'sourceMessageId'],
  'budget.set': ['seasonId', 'mode'], 'accounts.update': ['listPatch'], 'recurring.update': ['ruleId', 'patch'], 'recurring.toggle': ['ruleId', 'enabled'], 'recurring.remove': ['ruleId'], 'task.reopen': ['taskId'], 'stock.initialize': ['itemId', 'name', 'baseUnit', 'openingQtyDecimal', 'openingOn', 'quantityOnly'], 'stock.move': ['itemId', 'direction', 'quantityDecimal', 'baseUnit', 'occurredOn', 'recordOnly'], 'stock.item.update': ['itemId', 'patch'], 'stock.movement.update': ['itemId', 'eventId', 'patch', 'reason'], 'weather.reset': ['plotId', 'date', 'resetFields'], 'memory.update': ['memoryId', 'userText', 'sourceMessageId']
};
function schemaMatches(value, schema) {
  if (value === null) return [].concat(schema.type || []).includes('null');
  const types = [].concat(schema.type || []);
  if (types.length && !types.some(type => type === 'array' ? Array.isArray(value) : type === 'integer' ? Number.isSafeInteger(value) : type === 'object' ? !!value && typeof value === 'object' && !Array.isArray(value) : typeof value === type)) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (typeof value === 'number' && (!Number.isFinite(value) || schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum)) return false;
  if (typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) return false;
  if (Array.isArray(value)) return !(schema.minItems && value.length < schema.minItems) && value.length <= (schema.maxItems || 100) && (!schema.items || value.every(item => schemaMatches(item, schema.items)));
  if (value && typeof value === 'object') {
    if ((schema.required || []).some(field => value[field] === undefined)) return false;
    if (schema.additionalProperties === false && Object.keys(value).some(field => !Object.prototype.hasOwnProperty.call(schema.properties || {}, field))) return false;
    return Object.entries(value).every(([field, item]) => !schema.properties || !schema.properties[field] || schemaMatches(item, schema.properties[field]));
  }
  return true;
}
function draftMetadata(card, snapshot, today, previousCard) {
  const operations = actionOperations(card, snapshot, today);
  const previousOperations = previousCard ? actionOperations(previousCard, snapshot, today) : [];
  const previousSources = previousCard && previousCard.metadata && previousCard.metadata.fieldSources || {};
  const fieldSources = {};
  operations.forEach((operation, index) => {
    const visit = (value, previous, prefix, field) => {
      if (value && typeof value === 'object') {
        Object.keys(value).forEach(key => visit(value[key], previous && previous[key], prefix + '.' + key, key));
        return;
      }
      const derived = ['totalCents', 'amountCents'].includes(field) && /(?:allocationLedger|totalCents)/.test(prefix);
      const source = ['id', 'seasonId', 'originSeasonId', 'plotId', 'costId', 'logId', 'taskId', 'ruleId', 'memoryId'].includes(field) ? 'selected_context' : derived ? 'deterministic_calculation' : 'model_suggestion';
      fieldSources[prefix] = previousCard && JSON.stringify(value) !== JSON.stringify(previous) && !derived ? 'user_input' : previousSources[prefix] || source;
    };
    visit(operation.payload, previousOperations[index] && previousOperations[index].payload, String(index), '');
  });
  return { schemaVersion: 2, draftVersion: card.draftVersion || 1, groupId: card.actionId || card.id, payloadHash: actionBinding(operations), targetRefs: operations.map(operation => ({ commandType: operation.commandType, recordId: operation.payload.id || operation.payload.costId || operation.payload.logId || operation.payload.taskId || operation.payload.seasonId || operation.payload.plotId || operation.payload.ruleId || operation.payload.memoryId || 'tags' })), fieldSources, status: 'draft' };
}
module.exports = { draftMetadata, AI_COMMAND_SCHEMAS, AI_COMMAND_REQUIRED, schemaMatches, actionBinding, actionCard, actionOperations, COMMANDS, COLLECTIONS, moneyCents, decimal, expressionCents, calculatedCents, version, fingerprint, stable, normalizeTags, ledgerOf, activeAllocations, allocationKindOf, seasonForPlotDate, totalCents, settlementOf, paidCents, remainingCents, remainingAllocations, splitCents, grainQuantity, materialUsage, accountSummary, revalueStock, occurrenceKey, effectiveRecurring, recurringDueDate, recurringFields, advanceRecurring, collectionRecord, plotRemovalImpact, changesBetween, normalizeCost, execute, fail };

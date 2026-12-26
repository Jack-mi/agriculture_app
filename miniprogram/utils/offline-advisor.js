// 纯离线本机资料速查辅助（只读本地 kb / store / growth，绝不冒充大模型，不写任何数据）
const store = require('./store.js');
const growth = require('./growth.js');
const C = require('./const.js');
const U = require('./util.js');
const kb = require('../kb/index.js');

const PREFIX = '【当前离线 · 仅本机资料参考，非 AI 回答】';
const CROP_NAMES = { wheat: '小麦', corn: '玉米', peanut: '花生' };
const GENERIC_WORDS = new Set(['小麦', '冬小麦', '玉米', '夏玉米', '花生', '管理', '技术', '意见', '识别', '田间', '要点', '指南', '防御', '防控', '处理', '减损']);

function detectCrop(q, fallback) {
  if (/小麦|麦田|麦苗/.test(q)) return 'wheat';
  if (/玉米|苞米|棒子/.test(q)) return 'corn';
  if (/花生/.test(q)) return 'peanut';
  return fallback || '';
}

function resolveScope(q, ctx) {
  ctx = ctx || {};
  try {
    const plots = store.plots.all().filter(p => p && !p.deletedAt);
    const seasons = store.seasons.all().filter(s => s && !s.deletedAt);
    const filter = (ctx.rangeSnapshot && ctx.rangeSnapshot.range && ctx.rangeSnapshot.range.filter)
      || (ctx.ledgerRange && ctx.ledgerRange.filter) || {};
    const task = ctx.taskId ? store.tasks.get(ctx.taskId) : null;
    const seasonId = filter.seasonId || (task && task.seasonId) || ctx.seasonId || ctx.currentSeasonId || '';
    let season = seasonId ? store.seasons.get(seasonId) : null;
    const plotId = filter.plotId || (season && season.plotId) || ctx.plotId || '';
    let plot = plotId ? store.plots.get(plotId) : null;
    if (!plot && plots.length) {
      plot = plots.find(p => p.name && q.indexOf(p.name) >= 0) || null;
    }
    if (!season && plot) {
      season = store.seasons.current(plot.id) || store.seasons.byPlot(plot.id)[0] || null;
    }
    const scopedSeasons = season
      ? [season]
      : plot
        ? store.seasons.byPlot(plot.id)
        : Array.isArray(filter.seasonIds)
          ? seasons.filter(s => filter.seasonIds.indexOf(s.id) >= 0)
          : filter.currentGrowing
            ? store.seasons.growing()
            : seasons;
    return { plots, seasons, plot, season, scopedSeasons };
  } catch (e) {
    return { plots: [], seasons: [], plot: null, season: null, scopedSeasons: [] };
  }
}

function matchPesticides(q, crop) {
  const lines = [];
  const ql = q.toLowerCase().replace(/\s+/g, '');
  const blocked = Array.isArray(kb.BLOCKED) ? kb.BLOCKED : [];
  blocked.forEach(b => {
    const names = [b.name].concat(Array.isArray(b.aliases) ? b.aliases : []);
    const hit = names.some(alias => {
      const bn = String(alias || '').toLowerCase().replace(/\s+/g, '');
      return bn && ql.indexOf(bn) >= 0;
    });
    if (hit) lines.push('禁限用警告：' + b.name + ' — ' + b.reason);
  });
  const regs = Array.isArray(kb.PESTICIDES) ? kb.PESTICIDES : [];
  regs.forEach(r => {
    if (r.name && q.indexOf(r.name) >= 0) {
      const cropsTxt = (r.crops || []).map(c => CROP_NAMES[c] || c).join('/');
      const range = Array.isArray(r.rate) ? (r.rate[0] + '–' + r.rate[1] + ' ' + (r.unit || '')) : '';
      const mismatch = crop && Array.isArray(r.crops) && r.crops.indexOf(crop) < 0 ? '（注意：未登记用于当前作物）' : '';
      const phi = r.phiDays ? '，安全间隔期 ' + r.phiDays + ' 天' : '';
      lines.push('农药登记参考：' + r.name + (r.form ? '（' + r.form + '）' : '') + '，适用' + cropsTxt + '，防' + r.target + (range ? '，常见用量 ' + range : '') + phi + mismatch + (r.note ? '；' + r.note : '') + '，具体以标签为准。');
    }
  });
  if (!lines.length && typeof kb.checkPesticide === 'function') {
    try {
      const res = kb.checkPesticide(q, crop || undefined);
      if (res && res.level === 'blocked') {
        lines.push('禁限用警告：' + res.name + ' — ' + res.reason);
      } else if (res && res.level === 'ok') {
        const range = Array.isArray(res.rate) ? (res.rate[0] + '–' + res.rate[1] + ' ' + (res.unit || '')) : '';
        lines.push('农药登记参考：' + res.name + (range ? '，常见用量 ' + range : '') + '，具体以标签为准。');
      }
    } catch (e) {}
  }
  return lines.slice(0, 2);
}

function matchDocs(q, crop) {
  if (typeof kb.searchKb === 'function') {
    try {
      const res = kb.searchKb(q, { crop: crop || undefined, limit: 2 });
      const list = Array.isArray(res) ? res : (res && Array.isArray(res.docs) ? res.docs : []);
      const valid = list.filter(d => d && d.title && d.excerpt && (d.score === undefined || d.score >= 4));
      if (valid.length) {
        return valid.slice(0, 2).map(d => '农技资料《' + d.title + '》：' + d.excerpt);
      }
    } catch (e) {}
  }
  const docs = kb.DOCS && typeof kb.DOCS === 'object' ? Object.values(kb.DOCS) : [];
  const scored = [];
  docs.forEach(doc => {
    if (!doc || !doc.excerpt) return;
    let base = 0;
    (doc.tags || []).forEach(tag => {
      if (tag && !GENERIC_WORDS.has(tag) && q.indexOf(tag) >= 0) {
        base += tag.length >= 3 ? 6 : 4;
      }
    });
    if (base === 0 && doc.title) {
      String(doc.title).split(/[、，。与和及的“”"（）()\s]+/).forEach(part => {
        if (part.length >= 3 && !GENERIC_WORDS.has(part) && q.indexOf(part) >= 0) base += 4;
      });
    }
    if (base > 0) {
      const cropBoost = crop && Array.isArray(doc.crops) && doc.crops.indexOf(crop) >= 0 ? 2 : 0;
      scored.push({ doc, score: base + cropBoost });
    }
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 2).map(item => {
    const d = item.doc;
    const meta = d.org ? '（' + d.org + (d.year ? ' ' + d.year : '') + '）' : '';
    return '农技资料《' + d.title + '》' + meta + '：' + d.excerpt;
  });
}

function matchLocalSnapshot(q, scope) {
  const lines = [];
  const askCost = /花了多少|花多少|账本|支出|花费|开销|成本|投入|算账|多少钱/.test(q);
  const askStage = /生育期|积温|长到哪|啥阶段|什么阶段|什么期|啥期/.test(q);
  if (askCost) {
    try {
      const allCosts = store.costs.all();
      const seasonSet = scope.season
        ? new Set([scope.season.id])
        : scope.plot
          ? new Set(store.seasons.byPlot(scope.plot.id).map(s => s.id))
          : scope.scopedSeasons.length && scope.scopedSeasons.length < scope.seasons.length
            ? new Set(scope.scopedSeasons.map(s => s.id))
            : null;
      let outTotal = 0;
      let inTotal = 0;
      let count = 0;
      allCosts.forEach(c => {
        let amt = 0;
        if (seasonSet) {
          const allocs = store.costs.allocOf(c);
          amt = allocs.reduce((sum, a) => {
            if (a.seasonId && seasonSet.has(a.seasonId)) return sum + a.amount;
            if (scope.plot && a.plotId === scope.plot.id) return sum + a.amount;
            return sum;
          }, 0);
        } else {
          amt = store.costs.allocTotal(c);
        }
        if (amt > 0) {
          count += 1;
          if (store.costs.isIncome(c)) inTotal += amt;
          else outTotal += amt;
        }
      });
      if (count > 0) {
        const label = scope.plot ? scope.plot.name : '当前范围';
        lines.push('本机账本快照（' + label + '）：已缓存 ' + count + ' 笔，累计支出 ¥' + U.money(outTotal) + (inTotal > 0 ? '，累计收入 ¥' + U.money(inTotal) : '') + '（仅本机缓存，联网后以云端核算为准）。');
      }
    } catch (e) {}
  }
  if (askStage && scope.scopedSeasons.length) {
    try {
      const targetSeasons = scope.scopedSeasons.filter(s => s.status === 'growing');
      const list = (targetSeasons.length ? targetSeasons : scope.scopedSeasons).slice(0, 3);
      const parts = list.map(s => {
        const plot = store.plots.get(s.plotId) || {};
        const cur = growth.current(s);
        const cropName = C.cropOf(s.crop).name;
        return (plot.name || '地块') + '·' + cropName + '约在「' + cur.stage.name + '」（累计积温 ' + cur.gdd + '℃·d' + (cur.next ? '，下阶段 ' + cur.next.name : '') + '）';
      });
      if (parts.length) lines.push('本机生育期参考：' + parts.join('；') + '。');
    } catch (e) {}
  }
  return lines;
}

function assist(query, ctx) {
  const q = String(query || '').trim();
  if (!q) return null;
  const scope = resolveScope(q, ctx);
  const crop = detectCrop(q, scope.season && scope.season.crop);
  const lines = []
    .concat(matchPesticides(q, crop))
    .concat(matchDocs(q, crop))
    .concat(matchLocalSnapshot(q, scope));
  if (!lines.length) return null;
  return PREFIX + '\n' + lines.slice(0, 3).join('\n');
}

module.exports = { assist, PREFIX };

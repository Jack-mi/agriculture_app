const scope = require('./scope');
const { cancelsPending } = require('./task-flow');
const idOf = record => record._id || record.id;
function plotOption(plot, plots) {
  const sameName = plots.filter(item => item.name === plot.name);
  const label = sameName.length > 1 ? plot.name.slice(0, 36) + ' · ' + (plot.area ? plot.area + '亩 · ' : '') + '编号尾号 ' + idOf(plot).slice(-6) : plot.name;
  return { label, value: idOf(plot) };
}

async function resolveHomeScope(db, owner, input, context, pending) {
  const [plotRows, seasonRows, memoryRows] = await Promise.all(['plots', 'seasons', 'memory'].map(collection => scope.readAll(db, collection, owner)));
  const plots = plotRows.filter(plot => !plot.deletedAt);
  const seasons = seasonRows.filter(season => !season.deletedAt);
  const text = String(input || '').trim();
  const pickedSeason = pending?.slot === 'season' && seasons.find(season => idOf(season) === pending.selectedOption && season.status === 'growing');
  const picked = plots.find(plot => pending?.slot === 'plot' && idOf(plot) === pending.selectedOption && [plot.name, plotOption(plot, plots).label].includes(text) || pickedSeason && pickedSeason.plotId === idOf(plot) && text === plot.name + ' · ' + plot.area + '亩');
  const mentionedNames = [...new Set(plots.map(plot => plot.name).filter(name => name && text.includes(name)))].sort((left, right) => right.length - left.length);
  const matched = new Set();
  let searchable = text;
  for (const name of mentionedNames) {
    if (!searchable.includes(name)) continue;
    matched.add(name);
    searchable = searchable.split(name).join('\u0000');
  }
  const mentions = picked ? [picked] : plots.filter(plot => matched.has(plot.name));
  const negated = /不要|不看|不问|别看|别问|排除|除了|不是|不查/.test(text);
  const resetPrefix = text.match(/^(?:请|我想|帮我)?(?:切回|切换到|恢复到?|看|查|问)?(?:全部地块|所有地块|全地块|所有田块)/);
  const reset = !mentions.length && !negated && !!resetPrefix;
  const ambiguous = !reset && (mentions.length > 1 || mentions.length > 0 && !picked && negated || !mentions.length && (pending?.slot === 'plot' || /(?:只看|切到|切换到|指定)[^，。！？]{1,25}(?:地块|田|地)/.test(text)));
  const previous = context.plotId && plots.find(plot => idOf(plot) === context.plotId);
  const cancelPending = !!pending && cancelsPending(text);
  const chosen = reset ? null : !ambiguous && mentions.length === 1 ? mentions[0] : previous;
  const plotId = chosen ? idOf(chosen) : '';
  const ownedPlotIds = plots.map(idOf);
  const allowedPlots = new Set(chosen ? [plotId] : ownedPlotIds);
  const allowedSeasons = seasons.filter(season => allowedPlots.has(season.plotId));
  const allowedSeasonIds = new Set(allowedSeasons.map(idOf));
  const allowedMemory = (Array.isArray(memoryRows) ? memoryRows : [])
    .filter(memory => !memory.deletedAt && (!memory.seasonId && !memory.plotId || memory.seasonId && allowedSeasonIds.has(memory.seasonId) || !memory.seasonId && memory.plotId && allowedPlots.has(memory.plotId)))
    .map(memory => ({ id: idOf(memory), text: String(memory.userText || memory.text || '').trim().slice(0, 200) }))
    .filter(memory => memory.text)
    .slice(0, 10);
  const effectiveScope = { scopeType: chosen ? 'plot' : 'allPlots', plotId, label: chosen ? chosen.name : '全部地块' };
  const next = {
    sourcePage: 'index', homeConversation: true, scopeType: effectiveScope.scopeType, plotId, today: new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10), localPending: context.localPending === true, localPendingReason: typeof context.localPendingReason === 'string' ? context.localPendingReason : '',
    plots: plots.filter(plot => allowedPlots.has(idOf(plot))).map(plot => ({ plotId: idOf(plot), name: plot.name, area: plot.area, growingSeasonId: idOf(allowedSeasons.find(season => season.plotId === idOf(plot) && season.status === 'growing') || {}) || '' })),
    seasons: allowedSeasons.map(season => ({ id: idOf(season), seasonId: idOf(season), plotId: season.plotId, crop: season.crop, variety: season.variety || '', seedRate: season.seedRate || '', stageCalib: season.stageCalib || null, status: season.status, sowDate: season.sowDate, harvestDate: season.harvestDate })),
    memory: allowedMemory,
  };
  const range = { filter: { ...(plotId ? { plotId } : {}), seasonIds: allowedSeasons.map(idOf).sort(), plotIds: [...allowedPlots].sort() }, q: '', version: 1 };
  const resetOnly = reset && /^[\s。！!]*$/.test(text.slice(resetPrefix[0].length));
  const selectedOnly = !!picked && pending?.slot === 'plot' || !!chosen && !ambiguous && mentions.length === 1 && text === chosen.name;
  return {
    context: next, effectiveScope, range,
    scopeOnly: resetOnly || !pending?.intent && selectedOnly,
    changed: (context.plotId || '') !== plotId,
    clarification: !cancelPending && (ambiguous || !!context.plotId && !previous && !reset && !mentions.length),
    options: (mentions.length ? mentions : plots).filter(plot => plot.name).slice(0, 6).map(plot => plotOption(plot, plots)),
  };
}

module.exports = { resolveHomeScope };

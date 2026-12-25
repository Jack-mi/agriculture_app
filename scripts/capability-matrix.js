#!/usr/bin/env node
'use strict';

// Static presence is implementation evidence only; E2E verification must be supplied separately.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const groups = [
  ['C01', ['plot.create', 'plot.update'], ['plot-edit'], ['draft_plot', 'draft_plot_update']],
  ['C02', ['plot.locate'], ['plot-edit'], ['draft_locate']],
  ['C03', ['season.start'], ['season-new'], ['draft_season']],
  ['C04', ['season.update', 'stage.calibrate'], ['season'], ['draft_season_update', 'draft_stage']],
  ['C05', ['cost.create', 'cost.update'], ['cost-edit', 'cost-detail'], ['draft_cost', 'draft_cost_update']],
  ['C06', ['cost.remove'], ['cost-detail', 'cost-edit'], ['draft_cost_remove']],
  ['C07', ['debt.settle'], ['report', 'cost-detail'], ['draft_debt_settle']],
  ['C08', ['log.create', 'log.update', 'log.correctAppliedUsage'], ['log-edit'], ['draft_log', 'draft_log_update']],
  ['C09', ['log.remove'], ['log-edit'], ['draft_log_remove']],
  ['C10', ['task.create', 'task.update'], ['task'], ['draft_task', 'draft_task_move']],
  ['C11', ['task.complete', 'task.dismiss', 'task.reopen'], ['task'], ['draft_task_done', 'draft_task_skip']],
  ['C12', ['harvest.upsert'], ['harvest', 'season'], ['draft_harvest']],
  ['C13', ['grainSale.create', 'grainSale.update'], ['cost-edit', 'harvest'], []],
  ['C14', ['stock.initialize', 'stock.item.create', 'stock.item.update', 'stock.item.remove', 'stock.move', 'stock.movement.update'], ['stock'], ['draft_stock_adjust']],
  ['C15', ['budget.set'], ['budget'], ['draft_budget']],
  ['C16', ['recurring.create', 'recurring.update', 'recurring.toggle', 'recurring.remove'], ['recurring', 'cost-edit'], ['draft_recurring']],
  ['C17', ['recurring.recordOccurrence', 'recurring.releaseOccurrence'], ['cost-edit', 'recurring'], []],
  ['C18', ['accounts.update'], ['funds'], ['draft_accounts']],
  ['C19', ['configuration.apply'], ['tags', 'keypanel', 'ledger-settings'], ['draft_tag_cost', 'draft_tag_income', 'draft_tag_log']],
  ['C20', ['weather.correct', 'weather.reset'], ['season'], ['draft_weather']],
  ['C21', ['season.remove', 'season.restore', 'season.purge'], ['season', 'trash'], ['draft_season_remove']],
  ['C22', ['recycle.restore', 'recycle.purge', 'recycle.empty'], ['trash'], []],
  ['C23', ['memory.create', 'memory.update', 'memory.forget'], ['advisor-settings'], ['memory_save', 'memory_forget']],
  ['C24', ['profile.update'], ['profile-setup', 'mine'], []],
  ['C25', ['plot.remove'], ['plot-edit'], ['draft_plot_remove']]
];
const queryRows = [
  ['Q01', 'queryWorkspace', ['index'], ['query_tasks', 'query_plots', 'query_seasons']],
  ['Q02', 'readRecord', ['cost-detail', 'season'], ['query_costs']],
  ['Q03', 'queryLedger', ['ledger', 'report'], ['query_costs', 'query_summary']],
  ['Q04', 'querySeason', ['plots', 'season'], ['query_plots', 'query_seasons']],
  ['Q05', 'queryFinance', ['report', 'funds', 'balance'], ['query_summary', 'query_debts']],
  ['Q06', 'queryStock', ['stock', 'harvest'], ['query_stock']],
  ['Q07', 'queryWeatherKnowledge', ['season', 'alert'], ['query_weather', 'weather_forecast', 'kb_search']],
  ['Q08', 'queryAdvisorState', ['chat', 'advisor-settings'], ['memory_search']],
  ['Q09', 'queryDataAccount', ['mine'], []]
];
const destructive = new Set([
  'plot.remove', 'season.remove', 'season.restore', 'season.purge', 'cost.remove',
  'log.remove', 'stock.item.remove', 'recurring.remove', 'recurring.releaseOccurrence', 'recycle.restore',
  'recycle.purge', 'recycle.empty', 'memory.forget'
]);
const testAliases = {
  queryWorkspace: ['home', 'index'], readRecord: ['read_record'], queryLedger: ['query_costs', 'query_summary', 'ledger-range'],
  querySeason: ['query_seasons', '季详情'], queryStock: ['query_stock', 'stockSummary'],
  queryWeatherKnowledge: ['query_weather', 'weather_forecast', 'kb_search'], queryAdvisorState: ['advisorRequests', 'getMessages', 'chatlog'],
  queryDataAccount: ['data-status', 'sync.status', 'accountState']
};

function capability(id, prd, kind, pages, tools) {
  const query = kind === 'query';
  const dedicated = id === 'profile.update';
  return {
    id, prd, kind,
    risk: query ? 'read' : destructive.has(id) ? 'destructive' : 'write',
    aiRequired: !dedicated && id !== 'queryDataAccount',
    aiMode: dedicated ? 'dedicated/not-ai' : query ? 'read' : 'draft-confirm',
    pageRequired: true,
    cloudRequired: true,
    cancelOrNegativeRequired: true,
    cleanupRequired: !query,
    aiTools: tools,
    pages
  };
}

const commandRows = groups.flatMap(([prd, ids, pages, tools]) => ids.map(id => capability(id, prd, 'command', pages, tools)));
if (commandRows.length !== 50 || new Set(commandRows.map(row => row.id)).size !== 50) {
  throw new Error('Capability matrix does not contain the 50 unique PRD commands');
}
const capabilities = commandRows.concat(queryRows.map(([prd, id, pages, tools]) => capability(id, prd, 'query', pages, tools)));

function defaultSources(root) {
  const read = relative => {
    const filename = path.join(root, relative);
    return fs.existsSync(filename) ? fs.readFileSync(filename, 'utf8') : '';
  };
  return {
    ai: read('cloudfunctions/advisorAgent/index.js'),
    adapter: read('miniprogram/utils/business-domain.js'),
    pages: {
      ...Object.fromEntries(fs.readdirSync(path.join(root, 'miniprogram/pages')).map(name => [name, read(`miniprogram/pages/${name}/${name}.js`)])),
      ...Object.fromEntries(fs.readdirSync(path.join(root, 'miniprogram/subpackages/finance')).filter(name => fs.existsSync(path.join(root, 'miniprogram/subpackages/finance', name, name + '.js'))).map(name => [name, read(`miniprogram/subpackages/finance/${name}/${name}.js`)])),
      'plot-edit': read('miniprogram/subpackages/plot/edit.js')
    },
    cloud: read('cloudfunctions/userRecords/business-command.js') + read('cloudfunctions/userRecords/business-domain.js') + read('cloudfunctions/userRecords/service.js'),
    tests: fs.readdirSync(path.join(root, 'miniprogram/tests')).filter(file => file.endsWith('.test.js')).map(file => ({ file, source: read(`miniprogram/tests/${file}`) }))
  };
}

function evidenceFor(item, sources) {
  const aiTool = item.aiTools.some(tool => new RegExp(`T\\(['"]${tool}['"]`).test(sources.ai));
  const generatedAi = /Object\.entries\(require\('\.\/business-domain'\)\.AI_COMMAND_SCHEMAS\)/.test(sources.ai) && new RegExp(`['"]${item.id.replace('.', '\\.')}['"]`).test(sources.adapter);
  const genericAi = generatedAi || new RegExp(`['"]${item.id.replace('.', '\\.')}['"]`).test(sources.ai) && new RegExp(`['"]${item.id.replace('.', '\\.')}['"]`).test(sources.adapter);
  const ai = item.aiMode === 'dedicated/not-ai' ? !aiTool : aiTool || genericAi;
  const page = item.pages.some(name => {
    const source = sources.pages[name] || '';
    if (item.id === 'profile.update') return /sync\.updateProfile\s*\(/.test(source);
    if (item.kind === 'query') return /(?:store\.|sync\.|readBusiness|query)/.test(source);
    if (['grainSale.create', 'grainSale.update'].includes(item.id)) return /executeBusiness\s*\([^\n]*['"](?:cost\.(?:create|update)|harvest\.upsert)['"]/.test(source);
    if (item.id === 'stock.movement.update') return /stock\.updateMovement\s*\(/.test(source);
    if (item.id === 'recurring.toggle') return /executeBusiness\s*\([^\n]*['"]recurring\.update['"]/.test(source) && /enabled/.test(source);
    if (item.id === 'season.restore') return /trash\.restore\s*\(/.test(source);
    if (item.id === 'season.purge') return /trash\.purge\s*\(/.test(source);
    return new RegExp(`executeBusiness\\s*\\([^\n]*['"]${item.id.replace('.', '\\.')}['"]`).test(source) ||
      new RegExp(`['"]${item.id.replace('.', '\\.')}['"]`).test(source) && /executeBusiness\s*\(/.test(source);
  });
  const cloud = item.kind === 'query' ? /readBusiness|getThreads|getMessages|query/i.test(sources.cloud) :
    new RegExp(`['"]${item.id.replace('.', '\\.')}['"]`).test(sources.cloud) && /domain\.execute\s*\(/.test(sources.cloud);
  const aliases = testAliases[item.id] || [];
  const tests = sources.tests.filter(test => test.source.includes(item.id) || test.source.includes(item.prd) || aliases.some(alias => test.source.includes(alias) || test.file.includes(alias))).map(test => test.file);
  return { ai, page, cloud, tests, test: tests.length > 0 };
}

function auditCoverage(options = {}) {
  const root = options.root || ROOT;
  const rows = options.capabilities || capabilities;
  const sources = options.sources || defaultSources(root);
  const e2e = options.e2eEvidence || {};
  const results = rows.map(item => {
    const staticEvidence = evidenceFor(item, sources);
    const verifiedEvidence = e2e[item.id] || {};
    const required = ['ai', 'page', 'cloud', 'cancelOrNegative', 'cleanup'];
    const missing = required.filter(name => {
      if (name === 'ai') return item.aiRequired && (!staticEvidence.ai || verifiedEvidence.ai !== true);
      if (name === 'cleanup') return item.cleanupRequired && !verifiedEvidence.cleanup;
      return item[`${name}Required`] && verifiedEvidence[name] !== true;
    });
    if (!staticEvidence.page) missing.push('page');
    if (!staticEvidence.cloud) missing.push('cloud');
    if (!staticEvidence.test) missing.push('test');
    const implemented = (!item.aiRequired || staticEvidence.ai) && staticEvidence.page && staticEvidence.cloud;
    const verified = required.every(name => !item[`${name}Required`] || verifiedEvidence[name] === true);
    return { id: item.id, prd: item.prd, implemented, verified, status: implemented && verified && staticEvidence.test ? 'passed' : 'failed', missing, static: staticEvidence, e2e: verifiedEvidence };
  });
  return {
    ok: results.every(row => row.status === 'passed'),
    total: results.length,
    implemented: results.filter(row => row.implemented).length,
    verified: results.filter(row => row.verified).length,
    failed: results.filter(row => row.status === 'failed').length,
    results
  };
}

function renderReport(audit) {
  const lines = [
    `Capability coverage: ${audit.ok ? 'PASS' : 'FAIL'} (${audit.failed} gaps / ${audit.total} capabilities)`,
    `Static implemented: ${audit.implemented}; E2E verified: ${audit.verified}. Static presence is not E2E passed.`
  ];
  audit.results.forEach(row => lines.push(`${row.status === 'passed' ? 'PASS' : 'FAIL'} ${row.prd} ${row.id}: implemented=${row.implemented} verified=${row.verified}${row.missing.length ? ` missing=${[...new Set(row.missing)].join(',')}` : ''}`));
  return lines.join('\n');
}

function inputHash(root = ROOT) {
  const files = [];
  function collect(directory) {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      // 小程序：与 packOptions.ignore 同一口径，只排除 tests 目录（运行目录里被 require 的 *.test.js 会上包，必须参与哈希）
      if (entry.name === 'node_modules') continue;
      if (directory === 'miniprogram' || directory.startsWith('miniprogram/')) { if (entry.name === 'tests') continue; }
      // 云函数：与部署 zip 同一口径，*.test.js 不上云，不参与哈希（tests 目录会上云，参与哈希）
      if (directory.startsWith('cloudfunctions/') && entry.name.endsWith('.test.js')) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) collect(filename);
      else if (entry.isFile()) files.push(filename);
    }
  }
  collect('miniprogram');
  // 验收证据绑定全部云函数代码：此前只哈希 userRecords 与 advisorAgent，改 weatherForecast 等函数不会让证据失效。
  // 回执的 inputHash 一旦与当前不符即作废（见 verifyEvidence），所以这里必须覆盖 cloudfunctions/ 下每个目录。
  for (const entry of fs.readdirSync(path.join(root, 'cloudfunctions'), { withFileTypes: true })) {
    // 只算真正的云函数目录（有自己的 package.json）；代理工具留下的隐藏目录不是代码
    if (entry.isDirectory() && fs.existsSync(path.join(root, 'cloudfunctions', entry.name, 'package.json'))) collect('cloudfunctions/' + entry.name);
  }
  files.push('scripts/capability-matrix.js', 'scripts/capability-page-e2e.js', 'project.config.json');
  const hash = crypto.createHash('sha256');
  for (const filename of files.sort()) { hash.update(filename); hash.update(fs.readFileSync(path.join(root, filename))); }
  return hash.digest('hex');
}

function verifyEvidence(receipt, environment, root = ROOT) {
  const sourcesValid = !receipt?.sourceManifest || Array.isArray(receipt.sourceManifest) && receipt.sourceManifest.every(row => {
    try { return path.isAbsolute(row.path) && crypto.createHash('sha256').update(fs.readFileSync(row.path)).digest('hex') === row.sha256; }
    catch { return false; }
  });
  if (!receipt || receipt.schema !== 2 || receipt.root !== fs.realpathSync(root) || receipt.inputHash !== inputHash(root) ||
      receipt.environment !== environment.env || receipt.owner !== environment.owner || !receipt.cloudCodeVerified ||
      !sourcesValid ||
      receipt.evidenceMode === 'merged' && (!receipt.consolidation || !receipt.sourceManifest?.length || !receipt.cleanupCoverage) ||
      receipt.cleaned !== true || (receipt.invalidatedInputs || []).length || receipt.active || receipt.pageActive || receipt.queryActive ||
      !Number.isFinite(Date.parse(receipt.completedAt)) || Date.now() - Date.parse(receipt.completedAt) > 86400000 || Date.parse(receipt.completedAt) > Date.now() + 60000) return auditCoverage({ root });
  const e2eEvidence = {};
  for (const item of capabilities) {
    const row = receipt.evidence && receipt.evidence[item.id];
    if (!row || row.status !== 'passed') continue;
    const page = receipt.pageEvidence && receipt.pageEvidence[item.id];
    const ai = row.aiSubmitted === true && row.modelCalls > 0 && (item.kind === 'query' || row.confirmed === true && row.commandId);
    e2eEvidence[item.id] = { ai: !!ai, page: page?.pageInteraction === true && page.pageReadback === true && page.inputHash === receipt.inputHash,
      cloud: row.cloudReadback === true && page?.cloudReadback === true, cancelOrNegative: row.cancelVerified === true && page?.cancelVerified === true,
      cleanup: row.cleanupVerified === true && (receipt.evidenceMode !== 'merged' || !!receipt.cleanupCoverage[item.id]) };
  }
  return auditCoverage({ root, e2eEvidence });
}

module.exports = { capabilities, auditCoverage, renderReport, inputHash, verifyEvidence };

if (require.main === module) {
  const audit = auditCoverage();
  console.log(renderReport(audit));
  if (!audit.ok) process.exitCode = 1;
}

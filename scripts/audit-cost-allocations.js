const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { createAdmin } = require('./cloud-admin.js');
const domain = require('../cloudfunctions/userRecords/business-domain.js');

function maskOwner(owner) { return crypto.createHash('sha256').update(String(owner)).digest('hex').slice(0, 10); }
function auditSnapshot(input, options = {}) {
  const today = options.today || new Date().toISOString().slice(0, 10);
  const identify = options.identify || maskOwner;
  const users = input.users || [], costs = input.costs || [], plots = input.plots || [], seasons = input.seasons || [];
  const owners = new Set([...users, ...costs, ...plots, ...seasons].map(row => row._openid).filter(Boolean));
  const issues = [], accounts = [];
  const addIssue = (owner, collection, id, reason) => issues.push({ account: identify(owner), owner, collection, id, reason });
  [...users, ...costs, ...plots, ...seasons].filter(row => !row._openid).forEach(row => addIssue('', 'ownership', row._id || row.id || '', 'missing_owner'));
  for (const owner of [...owners].sort()) {
    const state = {
      costs: costs.filter(row => row._openid === owner),
      plots: plots.filter(row => row._openid === owner),
      seasons: seasons.filter(row => row._openid === owner)
    };
    for (const [collection, rows] of Object.entries(state)) {
      const ids = new Set();
      rows.forEach(row => {
        if (!row.id) addIssue(owner, collection, row._id || '', 'missing_record_id');
        else if (ids.has(row.id)) addIssue(owner, collection, row.id, 'duplicate_record_id');
        ids.add(row.id);
      });
    }
    const account = {
      account: identify(owner), plots: state.plots.length, seasons: state.seasons.length,
      costs: state.costs.length, active: 0, deleted: 0, plotMode: 0, explicitSeasonMode: 0,
      legacyLedger: 0, legacyAllocations: 0, multiSeason: 0, requiredRepair: 0, records: []
    };
    for (const cost of state.costs) {
      const beforeIssues = issues.length;
      const ledger = domain.ledgerOf(cost);
      const row = {
        id: cost.id || cost._id, deleted: !!cost.deletedAt,
        format: cost.allocationKind === 'plot' ? 'plot' : cost.allocationKind === 'season' ? 'season' : Array.isArray(cost.allocationLedger) ? 'legacyLedger' : Array.isArray(cost.allocations) && cost.allocations.length ? 'legacyAllocations' : cost.seasonId ? 'legacySeasonId' : 'missingAllocation',
        totalCents: domain.totalCents(cost), paidCents: domain.paidCents(cost), allocationCount: ledger.length
      };
      account[cost.deletedAt ? 'deleted' : 'active']++;
      if (row.format === 'plot') account.plotMode++;
      else if (row.format === 'season') account.explicitSeasonMode++;
      else if (row.format === 'legacyLedger') account.legacyLedger++;
      else if (row.format === 'legacyAllocations' || row.format === 'legacySeasonId') account.legacyAllocations++;
      else addIssue(owner, 'costs', row.id, 'missing_allocation');
      if (ledger.length > 1) account.multiSeason++;
      try {
        const normalized = domain.normalizeCost(cost, state, cost, today);
        const seasonIds = [...new Set(ledger.map(item => item.seasonId).filter(Boolean))];
        const same = domain.totalCents(cost) === domain.totalCents(normalized)
          && domain.paidCents(cost) === domain.paidCents(normalized)
          && domain.remainingCents(cost) === domain.remainingCents(normalized)
          && JSON.stringify(domain.activeAllocations(cost)) === JSON.stringify(domain.activeAllocations(normalized))
          && JSON.stringify(seasonIds.map(id => domain.grainQuantity(cost, id))) === JSON.stringify(seasonIds.map(id => domain.grainQuantity(normalized, id)));
        if (!same) addIssue(owner, 'costs', row.id, 'canonical_invariant_changed');
      } catch (error) {
        addIssue(owner, 'costs', row.id, error.code || error.message);
      }
      if (issues.length > beforeIssues) account.requiredRepair++;
      account.records.push(row);
    }
    accounts.push(account);
  }
  const summary = {
    registeredUsers: users.length, auditedAccounts: owners.size,
    costs: costs.length, requiredRepair: new Set(issues.filter(issue => issue.collection === 'costs').map(issue => issue.account + ':' + issue.id)).size,
    legacyLedger: accounts.reduce((sum, account) => sum + account.legacyLedger, 0),
    legacyAllocations: accounts.reduce((sum, account) => sum + account.legacyAllocations, 0),
    plotMode: accounts.reduce((sum, account) => sum + account.plotMode, 0),
    multiSeason: accounts.reduce((sum, account) => sum + account.multiSeason, 0)
  };
  return { summary, accounts, issues: issues.map(({ owner, ...issue }) => issue) };
}

function run() {
  const admin = createAdmin();
  if (admin.appid !== 'wxd63b1265355b0538' || admin.env !== 'cloud1-d5gzevmwkdff99eb5') throw new Error('拒绝审计非田祖记生产环境');
  const [users, costs, plots, seasons] = [admin.all('users'), admin.all('costs'), admin.all('plots'), admin.all('seasons')];
  const at = new Date().toISOString();
  const publicReport = auditSnapshot({ users, costs, plots, seasons }, { today: at.slice(0, 10) });
  const privateReport = auditSnapshot({ users, costs, plots, seasons }, { today: at.slice(0, 10), identify: owner => owner });
  privateReport.at = at;
  privateReport.environment = admin.env;
  privateReport.businessWrites = 0;
  const directory = path.join(os.homedir(), '.local/share/agriculture/allocation-audits');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, at.replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(filename, JSON.stringify(privateReport, null, 2), { mode: 0o600 });
  return { at, environment: admin.env, ...publicReport.summary, issues: publicReport.issues, privateReport: filename, businessWrites: 0 };
}

if (require.main === module) {
  try { console.log(JSON.stringify(run(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { auditSnapshot, maskOwner, run };

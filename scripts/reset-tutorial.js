const fs = require('node:fs');
const crypto = require('node:crypto');
const { createAdmin } = require('./cloud-admin');
const VERSION = 3;

function digest(rows) {
  return crypto.createHash('sha256').update(JSON.stringify(rows.map(row => row._id).sort())).digest('hex');
}
function validateTarget(options) {
  if (!options || !/^wx[a-f0-9]{16}$/.test(options.appid || '') || !/^[a-zA-Z0-9-]{4,80}$/.test(options.env || '')) throw new Error('explicit_appid_env_required');
}
function preview(admin, options) {
  validateTarget(options);
  if (admin.appid !== options.appid || admin.env !== options.env) throw new Error('target_mismatch');
  const rows = admin.all('users', options.env, { _id: true, tutorialRequiredVersion: true, tutorialResetAt: true });
  const ids = rows.map(row => row._id);
  if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) throw new Error('incomplete_user_list');
  if (rows.some(row => ['tutorialRequiredVersion', 'tutorialResetAt'].some(field => row[field] !== undefined && (!Number.isSafeInteger(row[field]) || row[field] < 0)))) throw new Error('invalid_tutorial_gate');
  return { schema: 1, mode: 'preview', appid: options.appid, env: options.env, count: rows.length, idsHash: digest(rows), requiredVersion: VERSION, resetAt: Date.now() };
}
function execute(admin, options, receipt) {
  validateTarget(options);
  if (!receipt || receipt.schema !== 1 || receipt.mode !== 'preview' || receipt.appid !== options.appid || receipt.env !== options.env
    || receipt.requiredVersion !== VERSION || !Number.isSafeInteger(receipt.count) || receipt.count < 0
    || !Number.isSafeInteger(receipt.resetAt) || receipt.resetAt <= 0 || !/^[a-f0-9]{64}$/.test(receipt.idsHash || '')) throw new Error('preview_required');
  const current = preview(admin, options);
  if (current.count !== receipt.count || current.idsHash !== receipt.idsHash) throw new Error('preview_user_list_changed');
  const rows = admin.all('users', options.env, { _id: true, tutorialRequiredVersion: true, tutorialResetAt: true });
  if (rows.length !== receipt.count || digest(rows) !== receipt.idsHash) throw new Error('preview_user_list_changed');
  const result = { schema: 1, mode: 'execute', count: rows.length, updated: 0, skipped: 0, failed: 0, resetAt: receipt.resetAt, requiredVersion: VERSION, idsHash: receipt.idsHash, rerunSafe: true };
  for (const row of rows) {
    if ((row.tutorialResetAt || 0) >= receipt.resetAt) { result.skipped++; continue; }
    const patch = { tutorialVersionSeen: 0, tutorialShownAt: 0, tutorialRequiredVersion: Math.max(VERSION, row.tutorialRequiredVersion || 0), tutorialResetAt: receipt.resetAt };
    try {
      const resetCondition = row.tutorialResetAt === undefined ? 'db.command.exists(false)' : JSON.stringify(row.tutorialResetAt);
      const versionCondition = row.tutorialRequiredVersion === undefined ? 'db.command.exists(false)' : JSON.stringify(row.tutorialRequiredVersion);
      const expression = 'db.collection("users").where({_id:' + JSON.stringify(row._id) + ',tutorialResetAt:' + resetCondition + ',tutorialRequiredVersion:' + versionCondition + '}).update({data:' + JSON.stringify(patch) + '})';
      const response = admin.wx('/tcb/databaseupdate', { env: options.env, query: expression });
      if (response.modified === 1) result.updated++;
      else result.failed++;
    } catch (error) { result.failed++; }
  }
  return result;
}
function main(args, factory = createAdmin) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const name = args[index];
    if (name === '--execute') options.execute = true;
    else if (['--appid', '--env', '--preview'].includes(name) && args[index + 1] && !args[index + 1].startsWith('--')) options[name.slice(2)] = args[++index];
    else throw new Error('invalid_arguments');
  }
  validateTarget(options);
  if (!options.preview) throw new Error('preview_file_required');
  const receipt = options.execute ? JSON.parse(fs.readFileSync(options.preview, 'utf8')) : null;
  if (options.execute && (!receipt || receipt.appid !== options.appid || receipt.env !== options.env)) throw new Error('preview_target_mismatch');
  const admin = factory();
  const result = options.execute ? execute(admin, options, receipt) : preview(admin, options);
  if (!options.execute) fs.writeFileSync(options.preview, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return result;
}
if (require.main === module) {
  try { const result = main(process.argv.slice(2)); console.log(JSON.stringify(result)); if (result.failed) process.exitCode = 1; }
  catch (error) { console.error(JSON.stringify({ error: 'tutorial_reset_aborted' })); process.exitCode = 1; }
}
module.exports = { VERSION, preview, execute, main };

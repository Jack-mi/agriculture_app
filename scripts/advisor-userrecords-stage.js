const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, request, ROOT } = require('./cloud-admin');

function updateLargeFunction(admin, name, code) {
  const identity = admin.wx('/tcb/getqcloudtoken', { lifespan: 7200 });
  const service = 'scf', host = 'scf.tencentcloudapi.com', action = 'UpdateFunctionCode', version = '2018-04-16';
  const body = JSON.stringify({ FunctionName: name, Namespace: admin.env, ZipFile: code.toString('base64'), InstallDependency: 'TRUE', Handler: 'index.main', CodeSource: 'ZipFile' });
  const timestamp = Math.floor(Date.now() / 1000), date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const scope = date + '/' + service + '/tc3_request';
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  const sign = (key, value) => crypto.createHmac('sha256', key).update(value).digest();
  const canonical = 'POST\n/\n\ncontent-type:application/json\nhost:' + host + '\n\ncontent-type;host\n' + hash(body);
  const signingKey = sign(sign(sign('TC3' + identity.secretkey, date), service), 'tc3_request');
  const signature = crypto.createHmac('sha256', signingKey).update('TC3-HMAC-SHA256\n' + timestamp + '\n' + scope + '\n' + hash(canonical)).digest('hex');
  return new Promise((resolve, reject) => {
    const req = require('https').request({ hostname: host, path: '/', method: 'POST', headers: {
      'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
      Authorization: 'TC3-HMAC-SHA256 Credential=' + identity.secretid + '/' + scope + ', SignedHeaders=content-type;host, Signature=' + signature,
      'X-TC-Action': action, 'X-TC-Version': version, 'X-TC-Timestamp': String(timestamp), 'X-TC-Region': 'ap-shanghai', 'X-TC-Token': identity.token
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')).Response;
          if (!parsed || parsed.Error) return reject(new Error(action + ': ' + JSON.stringify(parsed && parsed.Error)));
          resolve(parsed);
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('large_upload_timeout')));
    req.write(body);
    req.end();
  });
}

function sha(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function appendEnum(source, name, values) {
  const pattern = new RegExp('(const ' + name + ' = \\[)([\\s\\S]*?)(\\];)');
  const match = source.match(pattern);
  if (!match) throw new Error('missing_declaration:' + name);
  const existing = new Set(Array.from(match[2].matchAll(/'([^']+)'/g)).map(item => item[1]));
  const additions = values.filter(value => !existing.has(value)).map(value => `'${value}'`).join(', ');
  if (!additions) return source;
  return source.replace(pattern, (all, start, body, end) => start + body + ', ' + additions + end);
}
function stage() {
  const admin = createAdmin();
  if (admin.env !== 'cloud1-d5gzevmwkdff99eb5') throw new Error('unexpected_environment');
  const address = admin.cloud('scf', 'GetFunctionAddress', { FunctionName: 'userRecords', Namespace: admin.env }, '2018-04-16');
  const url = new URL(address.Url);
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname.endsWith('.myqcloud.com')) throw new Error('unexpected_code_host');
  const archive = request(address.Url, undefined, {}, true);
  const store = path.join(os.homedir(), '.local/share/agriculture/advisor-userrecords-stage');
  fs.rmSync(store, { recursive: true, force: true });
  fs.mkdirSync(store, { recursive: true, mode: 0o700 });
  const baselineZip = path.join(store, 'production.zip');
  fs.writeFileSync(baselineZip, archive, { mode: 0o600 });
  execFileSync('unzip', ['-q', baselineZip, '-d', path.join(store, 'package')]);
  const filename = path.join(store, 'package/service.js');
  const baseline = fs.readFileSync(filename, 'utf8');
  const local = fs.readFileSync(path.join(ROOT, 'cloudfunctions/userRecords/service.js'), 'utf8');
  let next = appendEnum(baseline, 'EVENT_NAMES', ['ai_chat_opened', 'ai_clarification_shown', 'ai_draft_created', 'ai_action_completed', 'ai_answer_feedback']);
  next = appendEnum(next, 'EVENT_STATUSES', ['helpful', 'unhelpful', 'adopted']);
  if (!next.includes('if (value.interaction &&')) {
    const start = local.indexOf('  if (value.interaction &&');
    const end = local.indexOf('  if (value.model)', start);
    if (start < 0 || end < 0 || !next.includes('  if (value.model)')) throw new Error('message_protocol_anchor_missing');
    next = next.replace('  if (value.model)', local.slice(start, end) + '  if (value.model)');
  }
  fs.writeFileSync(filename, next, { mode: 0o600 });
  execFileSync(process.execPath, ['--check', filename]);
  const service = require(filename);
  const base = { id: 'stage_event', at: Date.now(), source: 'test', version: '1', entityType: 'request', entityId: 'r1', reqId: 'r1' };
  service.eventRecord(Object.assign({}, base, { name: 'ai_answer_feedback', status: 'helpful' }));
  service.eventRecord(Object.assign({}, base, { name: 'ai_chat_opened', status: 'opened' }));
  const message = service.messageRecord({ id: 'ai:r1', role: 'assistant', text: 'fixture', at: Date.now(), source: 'test', interaction: { kind: 'draft', intent: 'log_create', draft: { seasonId: 's1' } }, evidenceRefs: [{ kind: 'season', id: 's1', label: 'fixture', source: 'cloud' }] });
  if (message.interaction.kind !== 'draft' || message.evidenceRefs[0].id !== 's1') throw new Error('stage_protocol_check_failed');
  const files = [];
  execFileSync('find', [path.join(store, 'package'), '-type', 'f']).toString().trim().split('\n').forEach(file => { if (file) files.push(path.relative(path.join(store, 'package'), file)); });
  const changed = files.filter(file => file !== 'service.js' && !fs.readFileSync(path.join(store, 'package', file)).equals(execFileSync('unzip', ['-p', baselineZip, file], { maxBuffer: 64 * 1024 * 1024 })));
  if (changed.length) throw new Error('non_ai_files_changed:' + changed.join(','));
  const output = path.join(store, 'candidate.zip');
  execFileSync('zip', ['-q', '-r', output, '.'], { cwd: path.join(store, 'package') });
  const receipt = { at: new Date().toISOString(), productionSha256: sha(archive), candidateSha256: sha(fs.readFileSync(output)), nonAiFilesChanged: [], protocolChecks: ['ai_event_whitelist', 'interaction_message', 'evidence_message'], candidate: output, deployed: false };
  fs.writeFileSync(path.join(os.homedir(), '.local/share/agriculture/advisor-userrecords-stage.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
  return receipt;
}
async function deploy() {
  const staged = stage();
  const admin = createAdmin();
  await updateLargeFunction(admin, 'userRecords', fs.readFileSync(staged.candidate));
  require('./rich-cloud-probe').waitForActive(admin, 'userRecords');
  const address = admin.cloud('scf', 'GetFunctionAddress', { FunctionName: 'userRecords', Namespace: admin.env }, '2018-04-16');
  const archive = request(address.Url, undefined, {}, true);
  const verifyDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'advisor-userrecords-verify-'));
  try {
    const zip = path.join(verifyDirectory, 'deployed.zip');
    fs.writeFileSync(zip, archive);
    execFileSync('unzip', ['-q', zip, '-d', verifyDirectory]);
    const candidateService = fs.readFileSync(path.join(storePath(), 'package/service.js'));
    if (!fs.readFileSync(path.join(verifyDirectory, 'service.js')).equals(candidateService)) throw new Error('deployed_service_mismatch');
    const receipt = Object.assign({}, staged, { deployed: true, verified: true, deployedAt: new Date().toISOString() });
    fs.writeFileSync(path.join(os.homedir(), '.local/share/agriculture/advisor-userrecords-stage.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
    return receipt;
  } finally { fs.rmSync(verifyDirectory, { recursive: true, force: true }); }
}
function storePath() { return path.join(os.homedir(), '.local/share/agriculture/advisor-userrecords-stage'); }
if (require.main === module) {
  if (process.argv.includes('--deploy')) deploy().then(result => console.log(JSON.stringify(result))).catch(error => { console.error(error.message); process.exitCode = 1; });
  else {
    try { console.log(JSON.stringify(stage())); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
module.exports = { stage, deploy, appendEnum, updateLargeFunction };

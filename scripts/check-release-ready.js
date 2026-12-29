#!/usr/bin/env node
'use strict';
// 发布前置检查：纯本地，不访问云端或网络。只读，不修改任何文件。
// 这是 check-release-version.js 上传门的「更早一道」检查，不替代也不放宽那道门。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const VERSION_FILE = 'miniprogram/utils/build-version.js';
const RELEASE_NOTES = 'docs/releases.md';
const PRIVACY_DECLARATION = 'docs/platform/privacy-apis.json';
const SCANNED_COMMITS = 200;

// 发布/候选提交的约定：主题以「准备 / 发布 / 记录」开头并紧跟版本号，允许 `docs: ` 这类类型前缀。
// 例：`准备0.16.12正式候选：…`、`发布0.16.11开发包：…`、`docs: 记录0.16.13腾讯定位验证与候选上传`。
// `fix: 0.16.13 …`、`记录天气上游超时…` 这类不带发布动词或版本号的提交不算发布提交。
const RELEASE_SUBJECT = /^(?:[A-Za-z]+(?:\([^)]*\))?:\s*)?(?:准备|发布|记录)\s*(?:正式|开发)?\s*(?:发布|候选|版本|包)?\s*v?(\d+\.\d+\.\d+)/;

// 严格 semver（无前缀、无预发布/构建后缀），返回三个数字；不合法返回 null。
function parseVersion(value) {
  const match = typeof value === 'string' && value.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  return match ? match.slice(1).map(Number) : null;
}

function compareVersions(first, second) {
  const a = parseVersion(first), b = parseVersion(second);
  if (!a || !b) throw new Error('版本不是严格 semver: ' + first + ' / ' + second);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

function readVersion(source) {
  const match = source.match(/^module\.exports\s*=\s*'([^']+)';\s*$/m);
  return match && parseVersion(match[1]) ? match[1] : null;
}

function defaultGit(root) {
  return args => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

// 最近一次发布提交；最近 200 条主题里找不到时返回 null，由调用方退回到最早提交。
function findLastReleaseCommit(git) {
  const log = git(['log', '-' + SCANNED_COMMITS, '--format=%H%x09%s']);
  for (const line of log.split('\n')) {
    const separator = line.indexOf('\t');
    if (separator < 0) continue;
    const match = RELEASE_SUBJECT.exec(line.slice(separator + 1).trim());
    if (match) return { commit: line.slice(0, separator), subject: line.slice(separator + 1).trim(), version: match[1] };
  }
  return null;
}

// 发布提交之后 miniprogram/（不含 tests）里改动过的已跟踪文件，外加未跟踪的新文件；未跟踪文件同样是会上包的改动。
function changedSince(git, commit) {
  const tracked = git(['diff', '--name-only', commit, '--', 'miniprogram']).split('\n');
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', 'miniprogram']).split('\n');
  return [...new Set(tracked.concat(untracked))].filter(file => file && !file.startsWith('miniprogram/tests/')).sort();
}

// docs/releases.md 的宽容解析：记录每个出现的版本，并标出哪一行把它记成「已上传 / 已上线 / 已是体验版」。
// 标题与普通行同一口径：只判断版本号之后、下一个版本号之前的状态片段，成功与否定字样不跨版本串扰。
// 只认明确的成功写法；`success:false`（提审预检查未通过）不算上传成功。
// 明确的上传成功写法。「体验版 / 开发版本 / 线上版本」只是状态名词，证据较弱：
// 没有被前面的否定词否掉时才算已上传，例如「（上传失败，体验版）」不算，「（开发体验版已核验）」算。
const UPLOAD_SUCCESS_WORDS = /上传成功|已上传|execution_success|success\s*[:=]\s*['"]?true|已正式发布|正式发布上线|已上线|最新成功上传/;
const UPLOAD_STATUS_WORDS = /体验版|开发版本|线上版本/;
// 只认与上传本身相关的否定或未完成词。「审核已撤回」说的是提审，不影响这个版本已经上传的事实。
const UPLOAD_NEGATIVE_WORDS = /超限|上传失败|上传未成功|未上传|待上传|准备上传/;
const UPLOAD_STATE_WORDS = new RegExp('(?:' + UPLOAD_SUCCESS_WORDS.source + '|' + UPLOAD_STATUS_WORDS.source + '|' + UPLOAD_NEGATIVE_WORDS.source + ')', 'g');
// 一个版本的上传状态只看它自己的状态片段：否定词之后只有再次出现明确的成功写法才翻回已上传
// （「首次上传失败；重试上传成功」算已上传），弱状态词翻不回来（「上传失败，体验版」不算）。
function segmentUploaded(segment) {
  let state = 'none';
  for (const match of segment.matchAll(UPLOAD_STATE_WORDS)) {
    if (UPLOAD_SUCCESS_WORDS.test(match[0])) state = 'uploaded';
    else if (UPLOAD_NEGATIVE_WORDS.test(match[0])) state = 'not-uploaded';
    else if (state === 'none') state = 'uploaded';
  }
  return state === 'uploaded';
}

function parseReleaseNotes(text) {
  const mentioned = new Set();
  const uploaded = [];
  text.split('\n').forEach((line, index) => {
    const occurrences = [...line.matchAll(/\d+\.\d+\.\d+/g)].filter(match => parseVersion(match[0]));
    occurrences.forEach(match => mentioned.add(match[0]));
    // 每个版本只看它后面到下一个版本（或行尾）之间的状态片段，标题里版本之前的文字不算
    occurrences.forEach((match, position) => {
      const end = position + 1 < occurrences.length ? occurrences[position + 1].index : line.length;
      if (segmentUploaded(line.slice(match.index, end))) uploaded.push({ version: match[0], line: index + 1, kind: /^##\s/.test(line) ? 'heading' : 'line' });
    });
  });
  return { mentioned: [...mentioned].sort(compareVersions), uploaded };
}

function highestUploaded(uploaded) {
  return uploaded.map(item => item.version).sort(compareVersions).pop() || null;
}

// 规则 1：miniprogram/ 相对最近发布提交有改动，就必须同时改 build-version.js；版本还必须高于发布记录里已上传的最高版本。
function checkVersionBump({ root, git, notes }) {
  const version = readVersion(fs.readFileSync(path.join(root, VERSION_FILE), 'utf8'));
  const release = findLastReleaseCommit(git);
  const baseline = release ? release.commit : git(['rev-list', '--max-parents=0', 'HEAD']).trim().split('\n').pop();
  const changed = changedSince(git, baseline);
  const top = highestUploaded(notes.uploaded);
  const data = { version, lastRelease: release, baseline, baselineKind: release ? 'release-commit' : 'earliest-commit', miniprogramChanged: changed, versionFileChanged: changed.includes(VERSION_FILE), highestUploaded: top };
  const reasons = [];
  if (!version) reasons.push(VERSION_FILE + ' 的版本不是严格 semver');
  if (!release) reasons.push('最近 ' + SCANNED_COMMITS + ' 条提交里找不到发布提交，已退回到最早提交 ' + baseline.slice(0, 7) + ' 作为基线');
  if (changed.length && !data.versionFileChanged) reasons.push('miniprogram/ 自 ' + baseline.slice(0, 7) + ' 起改了 ' + changed.length + ' 个文件但未升版本：' + changed.slice(0, 5).join('、') + (changed.length > 5 ? '…' : ''));
  if (version && top && compareVersions(version, top) <= 0) reasons.push('当前版本 ' + version + ' 不高于发布记录里已上传的最高版本 ' + top);
  const fatal = !version || changed.length && !data.versionFileChanged || !!version && !!top && compareVersions(version, top) <= 0;
  return { rule: 'version-bump', status: fatal ? 'failed' : 'passed', lines: reasons, data };
}

// 规则 2：当前版本要么已在 docs/releases.md 写了说明，要么严格高于所有已记录上传的版本。
function checkReleaseNotes({ version, notes }) {
  const top = highestUploaded(notes.uploaded);
  const written = notes.mentioned.includes(version);
  const newer = !top || compareVersions(version, top) > 0;
  return {
    rule: 'release-notes', status: written || newer ? 'passed' : 'failed',
    lines: [written || newer ? '' : 'docs/releases.md 没有 ' + version + ' 的说明，且它不高于已记录上传的最高版本 ' + top],
    data: { writtenUp: written, newerThanEveryUploaded: newer, highestUploaded: top }
  };
}

// 规则 3：验收回执必须存在、完整通过，且候选哈希等于当前候选。AGRICULTURE_UPLOAD_GATE=0 可绕过，但必须写明原因。
function checkAcceptanceReceipt({ root, store, env, candidateHash }) {
  if (env.AGRICULTURE_UPLOAD_GATE === '0') {
    const reason = String(env.AGRI_GATE_BYPASS_REASON || '').trim();
    if (!reason) return { rule: 'acceptance-receipt', status: 'failed', lines: ['BYPASS: AGRICULTURE_UPLOAD_GATE=0 跳过了验收回执核验，但未设置 AGRI_GATE_BYPASS_REASON；绕过必须写明原因'], data: { bypass: true, reason: '' } };
    return { rule: 'acceptance-receipt', status: 'bypassed', lines: ['BYPASS: AGRICULTURE_UPLOAD_GATE=0 已跳过验收回执核验（不等于验收通过）——原因：' + reason], data: { bypass: true, reason } };
  }
  let pointer, receipt;
  try {
    pointer = JSON.parse(fs.readFileSync(path.join(store, 'latest-accepted.json'), 'utf8'));
    receipt = JSON.parse(fs.readFileSync(path.resolve(store, pointer.receipt), 'utf8'));
  } catch {
    return { rule: 'acceptance-receipt', status: 'failed', lines: ['缺少可读的验收回执 ' + path.join(store, 'latest-accepted.json') + '（及其指向的 receipt）'], data: { bypass: false } };
  }
  const current = candidateHash(root);
  const problems = [];
  if (!receipt.acceptance || receipt.acceptance.complete !== true) problems.push('acceptance.complete 不为 true');
  if (receipt.status !== 'passed') problems.push('status=' + JSON.stringify(receipt.status) + '，不是 passed');
  if (receipt.finalCandidateHash !== current) problems.push('回执 finalCandidateHash 与当前候选哈希不一致（候选已变化，验收证据失效）');
  return { rule: 'acceptance-receipt', status: problems.length ? 'failed' : 'passed', lines: problems, data: { candidateHash: current, bypass: false } };
}

// 规则 4：隐私接口声明清单存在且结构可用；每条声明至少对应 miniprogram/ 里一个真实文件。
function globToRegExp(pattern) {
  return new RegExp('^' + pattern.split('**').map(part => part.split('*').map(piece => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');
}

function checkPrivacyDeclaration({ root }) {
  const filename = path.join(root, PRIVACY_DECLARATION);
  if (!fs.existsSync(filename)) return { rule: 'privacy-declaration', status: 'failed', lines: ['缺少 ' + PRIVACY_DECLARATION + '：隐私接口声明清单是发版前置，没有它无法核对平台隐私指引'], data: {} };
  let declaration;
  try { declaration = JSON.parse(fs.readFileSync(filename, 'utf8')); }
  catch (error) { return { rule: 'privacy-declaration', status: 'failed', lines: [PRIVACY_DECLARATION + ' 不是合法 JSON：' + error.message], data: {} }; }
  if (!Array.isArray(declaration.apis) || !declaration.apis.length) return { rule: 'privacy-declaration', status: 'failed', lines: [PRIVACY_DECLARATION + ' 缺少非空的 apis 数组'], data: {} };
  const files = [];
  (function walk(relative) {
    for (const entry of fs.readdirSync(path.join(root, 'miniprogram', relative), { withFileTypes: true })) {
      if (entry.name === 'tests' || entry.name === 'node_modules') continue;
      const next = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) walk(next);
      else files.push(next);
    }
  })('');
  const problems = [];
  declaration.apis.forEach(entry => {
    if (typeof entry.api !== 'string' || !entry.api) problems.push('有条目缺 api：' + JSON.stringify(entry).slice(0, 80));
    if (!Array.isArray(entry.files) || !entry.files.length) problems.push((entry.api || '?') + ' 缺 files');
    else entry.files.forEach(pattern => { if (!files.some(file => globToRegExp(pattern).test(file))) problems.push((entry.api || '?') + ' 声明的文件不存在：' + pattern); });
  });
  return { rule: 'privacy-declaration', status: problems.length ? 'failed' : 'passed', lines: problems, data: { apis: declaration.apis.length, files: files.length } };
}

// 规则 5：踩坑护栏静态校验（云函数 SDK/POST 签名/共享配置/游客白名单/声纹授权门禁）。
function checkPitfallGuard({ root }) {
  const { runChecks } = require('./pitfall-guard');
  const guard = runChecks({ root, stage: 'mp-upload' });
  return {
    rule: 'pitfall-guard',
    status: guard.ok ? 'passed' : 'failed',
    lines: guard.ok ? [] : guard.problems,
    data: { checked: guard.checked, stage: guard.stage }
  };
}

function checkReleaseReady(options = {}) {
  const root = options.root || ROOT;
  const env = options.env || process.env;
  const git = options.git || defaultGit(root);
  const store = options.store || path.join(os.homedir(), '.local/share/agriculture/regression');
  const candidateHash = options.candidateHash || (directory => require('./regression').captureManifest(directory).manifest.hash);
  const notes = parseReleaseNotes(fs.readFileSync(path.join(root, RELEASE_NOTES), 'utf8'));
  const version = readVersion(fs.readFileSync(path.join(root, VERSION_FILE), 'utf8'));
  const results = [
    checkVersionBump({ root, git, notes }),
    checkReleaseNotes({ version, notes }),
    checkAcceptanceReceipt({ root, store, env, candidateHash }),
    checkPrivacyDeclaration({ root }),
    checkPitfallGuard({ root })
  ];
  return { ok: !results.some(item => item.status === 'failed'), version, notes, results };
}

function render(result) {
  const label = { passed: 'PASS', failed: 'FAIL', skipped: 'WARN', bypassed: 'BYPASS' };
  const lines = ['[release-ready] 版本 ' + result.version + ' · 发布记录已上传最高版本 ' + (highestUploaded(result.notes.uploaded) || '无') + ' · ' + (result.ok ? '可发布' : '不可发布')];
  result.results.forEach(item => {
    const reasons = item.lines.filter(Boolean);
    if (!reasons.length) lines.push('[release-ready] ' + label[item.status] + ' ' + item.rule);
    else reasons.forEach(reason => lines.push('[release-ready] ' + label[item.status] + ' ' + item.rule + '：' + reason));
  });
  return lines.join('\n');
}

if (require.main === module) {
  try {
    const result = checkReleaseReady();
    console.log(process.argv.includes('--json') ? JSON.stringify(result, null, 2) : render(result));
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) { console.error('[release-ready] 检查无法完成：' + error.message); process.exitCode = 1; }
}

module.exports = { checkReleaseReady, render, parseVersion, compareVersions, readVersion, findLastReleaseCommit, changedSince, parseReleaseNotes, checkVersionBump, checkReleaseNotes, checkAcceptanceReceipt, checkPrivacyDeclaration, checkPitfallGuard, RELEASE_SUBJECT };

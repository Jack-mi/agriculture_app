#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { spawn, spawnSync } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const config = require('./regression-config');

const ROOT = path.resolve(__dirname, '..');
const RUNNER_VERSION = 1;
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const fingerprint = files => digest(JSON.stringify(Object.entries(files).sort(([first], [second]) => first.localeCompare(second))));
const slash = value => value.split(path.sep).join('/');
const privateName = file => /(?:^|\/)(?:\.env(?:\..*)?|[^/]*(?:token|credential|secret)[^/]*)$/i.test(file) && !file.endsWith('.example');
const sourceFile = file => /\.(?:js|mjs|cjs|ts|json|wxml|wxss|wxs|md|html|sh|swift|ya?ml|png|jpe?g|webp|svg|gif|woff2?|ttf|wasm)$/.test(file) || file.endsWith('AGENTS.md') || file.endsWith('.gitignore');
const isDoc = file => /^(?:docs\/(?!(?:platform|cloud)\/)|README\.md$)/.test(file); // docs/platform、docs/cloud 是脚本读取的配置，按运行输入处理

function walk(root, directory, files, issues) {
  const absolute = path.join(root, directory);
  if (!fs.existsSync(absolute)) return;
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const file = slash(path.join(directory, entry.name));
    if (['node_modules', '.git', '.DS_Store'].includes(entry.name) || privateName(file)) continue;
    if (entry.isSymbolicLink()) { issues.push({ file, reason: '符号链接未作为可重复候选输入读取' }); continue; }
    if (entry.isDirectory()) walk(root, file, files, issues);
    else if (entry.isFile()) files.push(file);
  }
}

function resolveLocal(root, consumer, reference, known) {
  const base = reference.startsWith('/') ? path.join('miniprogram', reference.slice(1)) : path.join(path.dirname(consumer), reference);
  const candidates = [base, base + '.js', base + '.json', base + '.wxml', base + '.wxss', path.join(base, 'index.js')].map(slash);
  return candidates.find(file => known.has(file)) || null;
}

function dependencies(root, files, texts) {
  const known = new Set(files), graph = {}, issues = [];
  for (const file of files) {
    graph[file] = [];
    const text = texts.get(file);
    if (!text || !/\.(?:js|mjs|cjs|json|wxml|wxss|wxs|html)$/.test(file)) continue;
    const references = [];
    if (/\.(?:js|mjs|cjs|wxs)$/.test(file)) {
      for (const match of text.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)|\b(?:from|import)\s*(?:\(\s*)?['"]([^'"]+)['"]/g)) {
        const reference = match[1] || match[2];
        if (reference.startsWith('.')) references.push(reference);
        else if (!reference.startsWith('node:')) {
          graph[file].push(...files.filter(candidate => /(?:^|\/)package(?:-lock)?\.json$/.test(candidate)));
        }
      }
      if (/\brequire\s*\(\s*[^\s'"]/.test(text)) issues.push({ file, reason: '动态 require 未证明完整依赖' });
    }
    if (/\.(?:wxml|html)$/.test(file)) {
      for (const inline of text.matchAll(/<wxs\b[^>]*>([\s\S]*?)<\/wxs>/g)) {
        for (const match of inline[1].matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) references.push(match[1]);
        if (/\brequire\s*\(\s*[^\s'"]/.test(inline[1])) issues.push({ file, reason: '内联 WXS 动态依赖未解析' });
      }
      for (const match of text.matchAll(/<(?:import|include|wxs)\b[^>]*\bsrc\s*=\s*['"]([^'"]+)['"]/g)) {
        if (match[1].includes('{{')) issues.push({ file, reason: '动态模板依赖未解析' });
        else references.push(match[1]);
      }
    }
    if (file.endsWith('.wxss')) for (const match of text.matchAll(/@import\s+['"]([^'"]+)['"]/g)) references.push(match[1]);
    if (file.endsWith('.json')) {
      try {
        const json = JSON.parse(text);
        for (const reference of Object.values(json.usingComponents || {})) if (!reference.startsWith('plugin://')) references.push(reference);
      } catch { issues.push({ file, reason: 'JSON 无法解析' }); }
    }
    for (const reference of references) {
      const target = resolveLocal(root, file, reference, known);
      if (target) graph[file].push(target);
      else issues.push({ file, reason: '本地依赖未解析: ' + reference });
    }
    if (file.startsWith('miniprogram/') && !file.startsWith('miniprogram/tests/')) {
      graph[file].push(...['miniprogram/app.wxss', 'miniprogram/app.json', 'project.config.json', 'project.private.config.json'].filter(candidate => known.has(candidate) && candidate !== file));
    }
    graph[file] = [...new Set(graph[file])].sort();
  }
  return { graph, issues };
}

function packIgnored(file, rule) {
  const value = String(rule.value || '').replace(/^\/+|\/+$/g, '');
  if (rule.type === 'file') return file === value;
  if (rule.type === 'folder') return file === value || file.startsWith(value + '/');
  if (rule.type === 'suffix') return file.endsWith(value);
  if (rule.type === 'prefix') return file.startsWith(value);
  if (rule.type === 'regexp') return new RegExp(value).test(file);
  throw new Error('未知打包规则: ' + rule.type);
}

function captureManifest(root = ROOT) {
  const paths = [], issues = [], texts = new Map(), files = {};
  for (const directory of config.roots) walk(root, directory, paths, issues);
  for (const file of config.rootFiles) if (fs.existsSync(path.join(root, file))) paths.push(file);
  for (const file of [...new Set(paths)].sort()) {
    const absolute = path.join(root, file);
    if (fs.lstatSync(absolute).isSymbolicLink()) { issues.push({ file, reason: '候选配置是符号链接' }); continue; }
    let content = fs.readFileSync(absolute);
    if (file === 'project.private.config.json') {
      const json = JSON.parse(content);
      content = Buffer.from(JSON.stringify(Object.fromEntries(config.privateConfigKeys.filter(key => key in json).map(key => [key, json[key]]))));
    }
    files[file] = digest(content);
    if (sourceFile(file) && !/\.(?:png|jpe?g|webp|gif|woff2?|ttf|wasm)$/.test(file)) texts.set(file, content.toString('utf8'));
  }
  const project = JSON.parse(texts.get('project.config.json') || '{}');
  const miniprogramRoot = String(project.miniprogramRoot || 'miniprogram/').replace(/\/+$/, '') + '/';
  const uploadFiles = {};
  for (const [file, hash] of Object.entries(files)) {
    if (!file.startsWith(miniprogramRoot)) continue;
    const packedPath = file.slice(miniprogramRoot.length);
    try {
      const included = (project.packOptions?.include || []).some(rule => packIgnored(packedPath, rule));
      if (included || !(project.packOptions?.ignore || []).some(rule => packIgnored(packedPath, rule))) uploadFiles[file] = hash;
    } catch (error) { issues.push({ file: 'project.config.json', reason: error.message }); uploadFiles[file] = hash; }
  }
  const graph = dependencies(root, Object.keys(files), texts);
  const layoutHashes = {};
  for (const [file, text] of texts) {
    if (!file.startsWith('miniprogram/') || file.startsWith('miniprogram/tests/') || !file.endsWith('.js')) continue;
    const lines = text.split('\n'), sensitive = new Set();
    lines.forEach((line, index) => {
      if (/keyboardHeight|safeArea|safe-area|windowHeight|windowWidth|viewport|Viewport|onKeyboard|KeyboardHeight|screenHeight|screenWidth/i.test(line)) {
        for (let cursor = Math.max(0, index - 12); cursor <= Math.min(lines.length - 1, index + 12); cursor++) sensitive.add(cursor);
      }
    });
    if (sensitive.size) layoutHashes[file] = digest([...sensitive].sort((first, second) => first - second).map(index => lines[index]).join('\n'));
  }
  const versionMatch = (texts.get('miniprogram/utils/build-version.js') || '').match(/module\.exports\s*=\s*['"]([^'"]+)['"]/);
  return {
    manifest: { schema: 1, root: fs.realpathSync(root), version: versionMatch?.[1] || null, files, hash: fingerprint(files), uploadFiles, uploadHash: fingerprint({ ...uploadFiles, ...Object.fromEntries(['project.config.json', 'project.private.config.json'].filter(file => files[file]).map(file => [file, files[file]])) }), layoutHashes, dependencies: graph.graph, issues: [...issues, ...graph.issues], rulesVersion: config.version, runnerVersion: RUNNER_VERSION },
    texts
  };
}

function changedFiles(current, baseline) {
  return [...new Set([...Object.keys(current.files), ...Object.keys(baseline?.files || {})])].filter(file => current.files[file] !== baseline?.files[file]).sort();
}

function closure(seeds, graph, reverse = false) {
  const edges = reverse ? {} : graph;
  if (reverse) for (const [consumer, targets] of Object.entries(graph)) for (const target of targets) (edges[target] ||= []).push(consumer);
  const result = new Set(seeds), queue = [...seeds];
  for (let index = 0; index < queue.length; index++) for (const target of edges[queue[index]] || []) if (!result.has(target)) { result.add(target); queue.push(target); }
  return [...result].sort();
}

function validBaseline(baseline, current) {
  return baseline?.schema === 1 && baseline.root === current.root && baseline.rulesVersion === config.version && baseline.runnerVersion === RUNNER_VERSION && baseline.files && baseline.dependencies && fingerprint(baseline.files) === baseline.hash;
}

function environmentFingerprint() {
  return { node: process.version, platform: process.platform, arch: process.arch, ide: '未实时读取', device: '未实时读取', cloud: '未实时读取' };
}

function testScenarios(file, manifest) {
  if (!file.endsWith('.test.js') || manifest.issues.some(issue => issue.file === file)) return null;
  const matches = config.testFamilies.filter(family => family.match.test(file));
  if (matches.some(family => family.full)) return null;
  const dependencies = (manifest.dependencies[file] || []).filter(target => !target.startsWith('miniprogram/tests/') && !/^miniprogram\/app\./.test(target));
  const ids = new Set(matches.flatMap(family => family.scenarios));
  for (const target of dependencies) for (const family of config.families.filter(item => item.match.test(target))) {
    for (const id of [...family.scenarios, ...(target.startsWith('cloudfunctions/') ? family.cloud || [] : [])]) ids.add(id);
  }
  return ids.size ? [...ids] : null;
}

function scenarioInputs(id, manifest, graph) {
  const files = Object.keys(manifest.files);
  let seeds;
  if (id.startsWith('compile:')) seeds = files.filter(file => file.startsWith('miniprogram/' + id.slice(8) + '.'));
  else if (id.startsWith('native-')) seeds = files.filter(file => !isDoc(file) && !file.startsWith('scripts/') && !file.startsWith('miniprogram/tests/'));
  else if (id === 'startup-tabs') seeds = files.filter(file => /^miniprogram\/(?:app\.|pages\/(?:index|ledger|plots|mine)\/|assets\/)/.test(file) || /^project\./.test(file));
  else seeds = files.filter(file => !file.startsWith('miniprogram/tests/') && config.families.some(family => family.match.test(file) && [...family.scenarios, ...(family.cloud || [])].includes(id)));
  const tests = files.filter(file => file.startsWith('miniprogram/tests/') && (!testScenarios(file, manifest) || testScenarios(file, manifest).includes(id)));
  return closure([...seeds, ...tests, 'scripts/regression.js', 'scripts/regression-config.js', 'scripts/regression-ide.js'], graph);
}

function scenarioContract(definition) {
  return digest(JSON.stringify({ id: definition.id, version: definition.version, executor: definition.executor, assertions: definition.assertions, testIds: definition.testIds, fixture: definition.fixture }));
}

function buildPlan({ manifest, texts = new Map(), baseline = null, mode = 'dev', baselineId = null, pendingScenarios = [] }) {
  if (!config.modes.includes(mode)) throw new Error('mode 必须是 dev / candidate / full');
  const usableBaseline = validBaseline(baseline, manifest);
  const changed = changedFiles(manifest, usableBaseline ? baseline : null);
  const graph = { ...baseline?.dependencies, ...manifest.dependencies };
  for (const file of Object.keys(graph)) graph[file] = [...new Set([...(baseline?.dependencies?.[file] || []), ...(manifest.dependencies[file] || [])])];
  const companionFiles = changed.flatMap(file => /^miniprogram\/(?:pages|components)\/[^/]+\//.test(file) ? Object.keys(manifest.files).filter(candidate => path.dirname(candidate) === path.dirname(file)) : []);
  const consumerClosure = closure([...changed, ...companionFiles], graph, true);
  const consumerCompanions = consumerClosure.flatMap(file => /^miniprogram\/(?:pages|components)\/[^/]+\//.test(file) ? Object.keys(manifest.files).filter(candidate => path.dirname(candidate) === path.dirname(file)) : []);
  const affected = [...new Set([...consumerClosure, ...consumerCompanions])].sort();
  const docOnly = mode !== 'full' && changed.length > 0 && changed.every(isDoc) && affected.every(isDoc);
  const reasons = [], selected = new Map(), families = new Set();
  let expanded = mode === 'full' || !usableBaseline && !docOnly;
  if (mode === 'full') reasons.push('明确要求全量模式');
  if (!usableBaseline && !docOnly) reasons.push('无有效逐文件检查点；不得用历史聚合 hash 冒充差异基线');
  const select = (id, reason) => { if (!selected.has(id)) selected.set(id, []); selected.get(id).push(reason); };
  const inheritedPending = pendingScenarios.filter(id => config.scenarios.some(item => item.id === id && item.required !== false) ||
    id.startsWith('compile:') && Object.hasOwn(manifest.files, 'miniprogram/' + id.slice('compile:'.length) + '.wxml'));
  if (mode !== 'dev') for (const id of inheritedPending) select(id, '上次候选仍未完成的真实验收；小改和本地检查点不得洗掉缺口');
  for (const file of affected) {
    if (isDoc(file) || file.startsWith('miniprogram/tests/')) continue;
    const matches = config.families.filter(family => family.match.test(file));
    if (!matches.length && !file.startsWith('miniprogram/tests/')) { expanded = true; reasons.push('未分类运行输入: ' + file); }
    for (const family of matches) {
      families.add(family.id);
      for (const id of family.scenarios) select(id, family.id + ': ' + file);
      if (family.full) { expanded = true; reasons.push('共享基础能力变化: ' + file); }
      if (family.cloud && file.startsWith('cloudfunctions/')) for (const id of family.cloud) select(id, '云接口变化: ' + file);
      if (family.conditional && family.conditional.patterns.test(texts.get(file) || '')) for (const id of family.conditional.scenarios) select(id, '原生能力路径需核验: ' + file);
    }
  }
  for (const file of changed) {
    if (config.fullPatterns.some(pattern => pattern.test(file))) { expanded = true; reasons.push('选择器 / 依赖版本变化: ' + file); }
    if (config.layoutPattern.test(file) && !isDoc(file)) select('native-layout', '原生布局 / 键盘输入变化: ' + file);
    if ((manifest.layoutHashes[file] || baseline?.layoutHashes?.[file]) && manifest.layoutHashes[file] !== baseline?.layoutHashes?.[file]) select('native-layout', 'JS 原生键盘 / 安全区 / 窗口计算片段变化: ' + file);
    if (config.writePattern.test(file)) select('business-chain', '领域 / 云写操作变化: ' + file);
    if (file.startsWith('miniprogram/tests/') && file.endsWith('.js')) {
      const ids = testScenarios(file, manifest);
      if (!ids) { expanded = true; reasons.push('未知测试依赖或公共夹具变化: ' + file); }
      else for (const id of ids) select(id, '相关测试契约变化: ' + file);
    }
  }
  for (const issue of manifest.issues) if (affected.includes(issue.file) && !isDoc(issue.file) && !issue.file.startsWith('miniprogram/tests/')) { expanded = true; reasons.push(issue.reason + ': ' + issue.file); }
  if (expanded) for (const item of config.scenarios) select(item.id, '保守扩大为 full');
  const runtime = !docOnly && (changed.length > 0 || mode !== 'dev');
  const allTests = Object.keys(manifest.files).filter(file => /^miniprogram\/tests\/.*\.test\.js$/.test(file)).sort();
  let localTestFiles = allTests;
  let localTestReason = '候选冻结或full验收执行完整本地回归';
  if (mode === 'dev') {
    const touched = new Set(affected);
    localTestFiles = allTests.filter(file => touched.has(file));
    const unknown = !usableBaseline || changed.some(file => !isDoc(file) && (config.fullPatterns.some(pattern => pattern.test(file)) || manifest.issues.some(issue => issue.file === file))) || runtime && !localTestFiles.length;
    if (unknown) { localTestFiles = allTests; localTestReason = '无可信依赖基线或依赖无法解析，保守执行全量'; }
    else localTestReason = 'dev仅执行改动文件及其传递依赖消费者的测试';
    // 静态守卫（regression-config staticGuards）：按文件内容扫描的测试没有 require 依赖边，改动命中其输入就必须重跑
    for (const guard of config.staticGuards || []) if (changed.some(file => guard.match.test(file)) && !localTestFiles.includes(guard.test)) localTestFiles.push(guard.test);
    localTestFiles.sort();
  }
  if (runtime && mode !== 'dev') select('startup-tabs', '每个新体验候选必须检查启动与四 Tab');
  const pages = expanded ? Object.keys(manifest.files).filter(file => /^miniprogram\/(?:pages|subpackages\/[^/]+)\/[^/]+\/[^/]+\.wxml$/.test(file)) : affected.filter(file => /^miniprogram\/(?:pages|subpackages\/[^/]+)\/[^/]+\/[^/]+\.wxml$/.test(file));
  if (expanded) pages.push(...Object.keys(manifest.files).filter(file => /^miniprogram\/(?:components\/|utils\/advisor-template\.wxml$)/.test(file) && file.endsWith('.wxml')));
  for (const file of pages) {
    const page = file.slice('miniprogram/'.length, -'.wxml'.length);
    select('compile:' + page, '受影响页面模板 / 样式: ' + page);
  }
  const environment = environmentFingerprint();
  const scenarios = [...selected.entries()].map(([id, impactReasons]) => {
    const definition = config.scenarios.find(item => item.id === id) || { id, stage: 'G2', executor: 'ide', resource: 'ide', testIds: [], assertions: '真实编译对应 WXML/WXSS，核验错误状态；不以静态检查代替', fixture: '当前冻结候选', version: 1 };
    const inputs = scenarioInputs(id, manifest, graph);
    const inputHash = fingerprint(Object.fromEntries(inputs.map(file => [file, manifest.files[file] || 'deleted'])));
    const required = mode !== 'dev' && definition.required !== false;
    return { ...definition, scenarioId: id, required, status: required ? 'blocked' : 'not_triggered', impactReasons: [...new Set(impactReasons)], inputs, inputHash, contractHash: scenarioContract(definition), cacheKey: digest(JSON.stringify({ id, version: definition.version, runner: RUNNER_VERSION, rules: config.version, inputHash, environment })), evidenceLevel: 'unverified', reason: definition.required === false ? '用户于2026-11-08取消手机真机测试要求；不执行、不阻塞，不表示已测试通过' : mode === 'dev' ? 'dev 只执行本地检查；本项保留在后续候选计划，不表示已经验收' : '尚无当前输入对应的真实 IDE / 云端验收回执；不会自动执行写操作' };
  });
  return {
    schema: 1, mode, effectiveMode: expanded ? 'full' : mode, candidateVersion: manifest.version, candidateHash: manifest.hash, uploadInputHash: manifest.uploadHash,
    baselineId: usableBaseline ? baselineId : null, baselineKind: usableBaseline ? 'local-checked-checkpoint-not-release-acceptance' : 'none',
    rulesVersion: config.version, runnerVersion: RUNNER_VERSION, changedFiles: changed, affectedFiles: affected, impactReasons: [...new Set(reasons)], families: [...families].sort(),
    documentationOnly: docOnly, localRequired: runtime, localConcurrency: config.localConcurrency, localTestFiles, localTestReason, environment, scenarios, inheritedPending,
    gates: { G0: 'planned', G1: 'planned', G2: scenarios.some(item => item.required && item.stage === 'G2') ? 'blocked' : 'not_triggered', G3: scenarios.some(item => item.required && item.stage === 'G3') ? 'blocked' : 'not_triggered', G4: 'not_triggered' },
    release: { authorizedByRun: false, deployment: 'not_started', upload: 'not_started', review: 'not_started', publish: 'not_started', reason: '--run 不部署、不上传、不提审、不发布；验收缺口不自动豁免' }
  };
}

function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function artifactHashes(artifacts) {
  return artifacts.map(file => ({ file: fs.realpathSync(file), hash: digest(fs.readFileSync(file)) }));
}

function reuseEvidence(plan, bundles, { root, environment, now = Date.now() }) {
  const accepted = new Map();
  const rejected = [];
  for (const bundle of bundles) {
    try {
      if (!bundle || typeof bundle !== 'object') throw new Error('证据结构无效');
      if (bundle.schema !== 1 || bundle.root !== fs.realpathSync(root) || bundle.rulesVersion !== config.version || bundle.runnerVersion !== RUNNER_VERSION) throw new Error('证据版本或工程不匹配');
      if (!environment || fingerprint(bundle.environment || {}) !== fingerprint(environment)) throw new Error('未取得相同的实时环境、账号及业务夹具');
      const age = now - Date.parse(bundle.executedAt);
      if (!Number.isFinite(age) || age < 0 || age > 86400000) throw new Error('证据时间无效或超过24小时');
      if (!Array.isArray(bundle.artifacts) || !bundle.artifacts.length) throw new Error('缺少可校验证据文件');
      for (const artifact of bundle.artifacts) if (!path.isAbsolute(artifact.file) || digest(fs.readFileSync(artifact.file)) !== artifact.hash) throw new Error('证据文件缺失或内容改变');
      const source = JSON.parse(fs.readFileSync(bundle.source, 'utf8'));
      if (!bundle.artifacts.some(item => item.file === fs.realpathSync(bundle.source))) throw new Error('原始回执未绑定文件摘要');
      if (source.executedAt !== bundle.executedAt || fingerprint(source.evidenceEnvironment || {}) !== fingerprint(environment)) throw new Error('原件时间或执行环境未绑定，不能重新包装旧证据');
      if ((source.artifacts || []).some(file => !bundle.artifacts.some(item => item.file === fs.realpathSync(file)))) throw new Error('原件引用的附件不完整');
      const scenario = plan.scenarios.find(item => item.scenarioId === bundle.scenarioId);
      if (!scenario || !scenario.required || scenario.executor === 'device') throw new Error('不是本轮必需场景');
      if (scenario.resource === 'cloud' && !environment.cloudFingerprint || scenario.executor === 'real-ai' && !environment.modelFingerprint) throw new Error('缺少实时云端代码或模型环境指纹，不复用云端证据');
      const level = ['cloud-read', 'cloud-write'].includes(scenario.executor) ? 'cloud' : scenario.executor;
      if (source.scenarioId !== scenario.scenarioId || source.status !== 'passed' || source.inputHash !== scenario.inputHash || source.contractHash !== scenario.contractHash || source.evidenceLevel !== level) throw new Error('原始回执不是相同输入和契约的真实通过证据');
      if (source.cleanup?.status !== 'passed' && source.cleanup?.status !== 'not_needed') throw new Error('清理未完成，不能复用业务断言成功');
      const requiredChecks = scenario.testIds.length ? scenario.testIds : [scenario.scenarioId];
      const checked = new Set((source.checks || []).filter(item => item.status === 'passed').map(item => item.id));
      if (requiredChecks.some(id => !checked.has(id))) throw new Error('部分证据不能覆盖整个场景');
      if (source.pendingTask || source.failureKind || source.cleanup.status === 'not_needed' && scenario.executor === 'cloud-write') throw new Error('仍有原任务或写入清理待核对');
      accepted.set(scenario.scenarioId, { ...scenario, status: 'reused', evidenceLevel: source.evidenceLevel, checks: source.checks, cleanup: source.cleanup, artifacts: bundle.artifacts.map(item => item.file), reusedEvidence: bundle.source, evidenceVerified: true, reason: '复用24小时内输入、契约、实时环境、账号及夹具一致的完整证据' });
    } catch (error) { rejected.push({ scenarioId: bundle?.scenarioId, reason: error.message }); }
  }
  return { scenarios: plan.scenarios.map(item => accepted.get(item.scenarioId) || item), rejected };
}

function evidenceBundle(root, manifest, environment, result) {
  if (result.status !== 'passed' || !result.contractHash || !environment || !result.artifacts?.length) return null;
  const source = result.artifacts.at(-1);
  return { schema: 1, root: fs.realpathSync(root), scenarioId: result.scenarioId, rulesVersion: config.version, runnerVersion: RUNNER_VERSION, executedAt: result.executedAt, environment, source, artifacts: artifactHashes(result.artifacts) };
}

async function resumeScenario({ scenario, environment, checkpoint, steps, signal }) {
  const identity = fingerprint({ inputHash: scenario.inputHash, contractHash: scenario.contractHash, environment, steps: steps.map(step => ({ id: step.id, request: step.request })) });
  if (new Set(steps.map(step => step.id)).size !== steps.length) throw new Error('断点步骤编号不能重复');
  let state = { schema: 1, identity, steps: {} };
  if (fs.existsSync(checkpoint)) {
    state = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
    if (state.schema !== 1 || state.identity !== identity) throw Object.assign(new Error('断点输入、契约或环境改变，不重放已执行操作'), { code: 'CHECKPOINT_CHANGED' });
  }
  for (const step of steps) {
    if (signal?.aborted) throw Object.assign(new Error('本轮已取消'), { code: 'CANCELLED' });
    if (!step.id || typeof step.observe !== 'function' || typeof step.assert !== 'function') throw new Error('断点步骤需原任务观察和业务断言');
    let saved = state.steps[step.id];
    if (!saved) {
      if (typeof step.start !== 'function' || !step.request || !step.request.id) throw new Error('步骤必须先固化原请求编号');
      saved = state.steps[step.id] = { status: 'waiting', request: step.request };
      saveJson(checkpoint, state);
      try { await step.start(saved.request); }
      catch (error) { saved.error = error.message;saveJson(checkpoint, state); }
    }
    const observed = await step.observe(saved.request);
    if (!observed || observed.pending) throw Object.assign(new Error('原步骤仍待核对，不重新提交: ' + step.id), { code: 'STEP_PENDING', requestId: saved.request.id });
    await step.assert(observed, saved.request);
    saved.status = 'passed';saved.checkedAt = new Date().toISOString();
    saveJson(checkpoint, state);
  }
  return state;
}

function acquireLock(directory, resource, identity) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, digest(resource) + '.lock');
  const owner = { ...identity, resource, pid: process.pid, token: crypto.randomUUID(), createdAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() };
  try { fs.writeFileSync(file, JSON.stringify(owner), { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let holder = {}; try { holder = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    let alive = false; try { process.kill(holder.pid, 0); alive = true; } catch (probeError) { alive = probeError.code === 'EPERM'; }
    const blocked = new Error('资源被占用；先核验原进程 / 原任务，不按 TTL 删除锁');
    blocked.code = 'RESOURCE_LOCKED'; blocked.holder = { ...holder, alive }; throw blocked;
  }
  const readOwned = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).token === owner.token; } catch { return false; } };
  return {
    file, owner,
    heartbeat: () => { if (readOwned()) { owner.heartbeatAt = new Date().toISOString(); saveJson(file, owner); } },
    release: () => { if (readOwned()) fs.unlinkSync(file); }
  };
}

function redact(text) {
  return text.replace(/(Bearer\s+)[\w.+/=-]+/gi, '$1[REDACTED]').replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)[^\s,}]+/gi, '$1[REDACTED]').replace(/([?&](?:token|key|access_token|code)=)[^\s&#]+/gi, '$1[REDACTED]');
}

function runProcess({ command, args, root, timeoutMs = config.localTimeoutMs, signal, redactOutput = true }) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let output = '', timedOut = false, cancelled = false, spawnError = null, killTimer, childClosed = false, cleanupDone = false, exitCode, exitSignal;
    const stdoutDecoder = new StringDecoder('utf8'), stderrDecoder = new StringDecoder('utf8');
    const collect = text => { if (output.length < 4 * 1024 * 1024) output += text; };
    child.stdout.on('data', chunk => collect(stdoutDecoder.write(chunk))); child.stderr.on('data', chunk => collect(stderrDecoder.write(chunk)));
    child.on('error', error => { spawnError = error.message; });
    const kill = termination => { try { if (process.platform !== 'win32') process.kill(-child.pid, termination); else child.kill(termination); } catch {} };
    const finish = () => {
      if (!childClosed || (timedOut || cancelled) && !cleanupDone) return;
      signal?.removeEventListener('abort', abort);
      resolve({ status: !timedOut && !cancelled && !spawnError && exitCode === 0 ? 'passed' : 'failed', exitCode, terminationSignal: exitSignal, timedOut, cancelled, spawnError, durationMs: Date.now() - started, output: redactOutput ? redact(output) : output });
    };
    const terminate = () => {
      if (killTimer) return;
      kill('SIGTERM');
      killTimer = setTimeout(() => { kill('SIGKILL'); cleanupDone = true;finish(); }, 1000);
    };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    const abort = () => { cancelled = true; terminate(); };
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    child.on('close', (code, terminationSignal) => {
      collect(stdoutDecoder.end()); collect(stderrDecoder.end());
      clearTimeout(timer);childClosed = true;exitCode = code;exitSignal = terminationSignal;finish();
    });
  });
}

function validateDocuments(root, paths) {
  const errors = [];
  for (const file of paths.filter(isDoc)) {
    if (!fs.existsSync(path.join(root, file))) continue;
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    if (file.endsWith('.html')) {
      for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/\bsrc\s*=|type\s*=\s*['"](?:application\/ld\+json|application\/json|module)['"]/.test(match[1])) continue;
        try { new vm.Script(match[2], { filename: file }); } catch (error) { errors.push(file + ': ' + error.message); }
      }
      if (!/<html\b/i.test(text) || !/<\/html>/i.test(text)) errors.push(file + ': HTML 文档结构不完整');
    }
    if (file.endsWith('.md') && (text.match(/^\s*```/gm) || []).length % 2) errors.push(file + ': Markdown 围栏不成对');
  }
  return { status: errors.length ? 'failed' : 'passed', output: errors.join('\n') || '本地文档 / HTML 脚本结构检查通过；未验证外网链接或设计签收' };
}

function localJobs(root, plan, manifest) {
  const jobs = [{ id: 'diff-check', command: 'git', args: ['diff', '--check', 'HEAD'] }];
  if (plan.changedFiles.some(isDoc)) jobs.push({ id: 'documents', run: () => validateDocuments(root, plan.changedFiles) });
  if (!plan.localRequired) return jobs;
  const tests = plan.localTestFiles || Object.keys(manifest.files).filter(file => /^miniprogram\/tests\/.*\.test\.js$/.test(file)).sort();
  if (!tests.length) throw new Error('没有找到现有测试，不能将空测试集算为通过');
  jobs.push(
    { id: 'node-tests', command: process.execPath, args: ['--test', '--test-concurrency=' + config.localConcurrency, ...tests] },
    { id: 'miniprogram-static', command: process.execPath, args: ['scripts/check-miniprogram.js'] },
    { id: 'kb-copies', command: process.execPath, args: ['scripts/check-kb-sync.js'] },
    { id: 'release-version', command: process.execPath, args: ['scripts/check-release-version.js', 'upload', '--project', root, '--upload-version', manifest.version || 'invalid'] }
  );
  return jobs;
}

async function executeLocal({ root = ROOT, plan, manifest, directory, signal, jobs = localJobs(root, plan, manifest) }) {
  const results = [];
  await Promise.all(jobs.map(async job => {
    const started = Date.now();
    let result;
    try { result = job.run ? await job.run() : await runProcess({ ...job, root, signal }); }
    catch (error) { result = { status: 'failed', output: error.message }; }
    const output = redact(result.output || '');
    const artifact = path.join(directory, job.id + '.log');
    fs.writeFileSync(artifact, output + '\n', { mode: 0o600 });
    const { output: omitted, ...summary } = result;
    const item = { scenarioId: job.id, stage: 'G1', required: true, inputHash: manifest.hash, evidenceLevel: 'local', ...summary, durationMs: result.durationMs ?? Date.now() - started, artifacts: [artifact] };
    results.push(item); saveJson(path.join(directory, job.id + '.json'), item);
    process.stderr.write('[回归] ' + job.id + ' ' + item.status + ' ' + item.durationMs + 'ms\n');
  }));
  return results.sort((first, second) => first.scenarioId.localeCompare(second.scenarioId));
}

function finishReceipt(plan, manifest, after, local) {
  const unchanged = manifest.hash === after.hash;
  if (!unchanged) for (const item of local) { item.originalStatus = item.status; item.status = 'invalidated'; }
  const passed = unchanged && local.length > 0 && local.every(item => item.status === 'passed');
  const scenarios = plan.scenarios.map(item => unchanged ? item : { ...item, originalStatus: item.status, status: 'invalidated' });
  const completed = new Set(scenarios.filter(item => ['passed', 'reused'].includes(item.status) && item.evidenceVerified).map(item => item.scenarioId));
  const inheritedPending = [...new Set([...(plan.inheritedPending || []), ...scenarios.filter(item => item.executor !== 'device' && !completed.has(item.scenarioId)).map(item => item.scenarioId)])].filter(id => !completed.has(id) && !config.scenarios.some(item => item.id === id && item.required === false));
  const gate = stage => {
    const required = scenarios.filter(item => item.required && item.stage === stage);
    return !required.length ? 'not_triggered' : required.every(item => completed.has(item.scenarioId)) ? 'passed' : required.some(item => item.status === 'failed') ? 'failed' : !unchanged || required.some(item => item.status === 'invalidated') ? 'invalidated' : 'blocked';
  };
  const pending = scenarios.filter(item => item.required && !completed.has(item.scenarioId)).map(item => item.scenarioId);
  const unverified = scenarios.filter(item => item.required && !item.evidenceVerified).map(item => item.scenarioId);
  const selectedContractsComplete = passed && plan.mode !== 'dev' && !pending.length && !unverified.length;
  const capabilities = plan.capabilityAcceptance || { ok: false, total: 59, verified: 0, reason: '全业务真实链证据未验证' };
  const complete = selectedContractsComplete && capabilities.ok === true;
  return {
    ...plan, scenarios, local, inheritedPending,
    status: !unchanged || scenarios.some(item => item.required && item.status === 'invalidated') ? 'invalidated' : !passed || scenarios.some(item => item.required && item.status === 'failed') ? 'failed' : pending.length || unverified.length || plan.capabilityAcceptance && !capabilities.ok ? 'blocked' : 'passed',
    gates: { ...plan.gates, G0: unchanged ? 'passed' : 'invalidated', G1: !unchanged ? 'invalidated' : passed ? 'passed' : 'failed', G2: gate('G2'), G3: gate('G3') },
    acceptance: { localPassed: passed, complete, selectedContractsComplete, capabilities, scope: 'C01-C25 / Q01-Q09 全业务真实链', releaseAllowed: false, pending, unverified, reason: complete ? '全部业务真实链及本轮契约通过；上传、提审和正式发布仍分别核验' : '真实链证据尚未齐全；选测契约或本地通过不等于完整验收' },
    finalCandidateHash: after.hash
  };
}

function coverWithCapabilityEvidence(scenarios, audit, artifact) {
  if (!audit.ok) return scenarios;
  return scenarios.map(item => item.required && item.status === 'blocked' && item.executor !== 'device' ? { ...item, status: 'reused', evidenceVerified: true, evidenceLevel: 'real-cloud-native-consolidated', checks: { capabilities: audit.verified }, cleanup: { status: 'passed' }, artifacts: [artifact] } : item);
}

function readBaseline(store, explicit, current) {
  try {
    const pointer = explicit ? { manifest: path.resolve(explicit) } : JSON.parse(fs.readFileSync(path.join(store, 'latest-local.json'), 'utf8'));
    const baseline = JSON.parse(fs.readFileSync(pointer.manifest, 'utf8'));
    return validBaseline(baseline, current) ? { baseline, baselineId: pointer.runId || pointer.manifest, pendingScenarios: pointer.pendingScenarios || [] } : { baseline: null, baselineId: null, pendingScenarios: pointer.pendingScenarios || [] };
  } catch { return { baseline: null, baselineId: null }; }
}

function parseArgs(args) {
  const options = { mode: 'dev', action: 'plan' }, seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--help') return { help: true };
    if (argument === '--ide' || argument === '--business') {
      if (seen.has(argument)) throw new Error(argument + ' 只能指定一次');
      seen.add(argument);options[argument.slice(2)] = true;continue;
    }
    if (['--plan', '--run'].includes(argument)) {
      if (seen.has('action')) throw new Error('--plan / --run 只能选一个');
      seen.add('action');options.action = argument.slice(2);continue;
    }
    if (['--mode', '--baseline', '--evidence', '--business-evidence'].includes(argument)) {
      if (seen.has(argument) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error(argument + ' 必须且只能指定一个值');
      const key = argument.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      seen.add(argument);options[key] = args[++index];continue;
    }
    throw new Error('未知选项: ' + argument);
  }
  if (!config.modes.includes(options.mode)) throw new Error('mode 必须是 dev / candidate / full');
  if (options.ide && (options.mode === 'dev' || options.action !== 'run')) throw new Error('--ide 只用于 candidate / full 的 --run；不在 dev 或只读计划中操作 IDE');
  if (options.evidence && !options.ide) throw new Error('--evidence 必须与 --ide 一起实时核对环境，不采纳离线声称的验收');
  if (options.business && (!options.ide || options.mode !== 'full' || options.action !== 'run')) throw new Error('--business 必须与 --mode full --run --ide 一起运行');
  if (options.businessEvidence && !options.business) throw new Error('--business-evidence 必须与 --business 一起运行');
  return options;
}

async function main(args) {
  const options = parseArgs(args);
  if (options.help) { console.log('node scripts/regression.js --mode dev|candidate|full --plan|--run [--baseline manifest.json] [--ide] [--evidence bundles.json] [--business]\n--plan 只读；--run 默认本地门禁。--ide 追加真实编译和四 Tab 冒烟；--business 在 full 模式追加实际 AI 指令、确认、云端及页面读回与定向清理。不上传、提审或发布。'); return; }
  const store = path.join(os.homedir(), '.local/share/agriculture/regression');
  const captured = captureManifest();
  const baseline = readBaseline(store, options.baseline, captured.manifest);
  const plan = buildPlan({ ...captured, ...baseline, mode: options.mode });
  if (options.action === 'plan') { console.log(JSON.stringify(plan, null, 2)); return; }
  const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomUUID().slice(0, 8);
  const directory = path.join(store, 'runs', runId);
  const lock = acquireLock(path.join(store, 'locks'), 'local:' + ROOT, { runId, candidateHash: captured.manifest.hash });
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGINT', abort);process.once('SIGTERM', abort);
  const heartbeat = setInterval(() => lock.heartbeat(), 1000);
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const manifestPath = path.join(directory, 'manifest.json');
    saveJson(manifestPath, captured.manifest);saveJson(path.join(directory, 'plan.json'), { ...plan, runId, manifestPath });
    const local = await executeLocal({ plan, manifest: captured.manifest, directory, signal: controller.signal });
    if (options.ide && local.every(item => item.status === 'passed') && captureManifest().manifest.hash === captured.manifest.hash) {
      const ideLock = acquireLock(path.join(store, 'locks'), 'ide:' + ROOT, { runId, candidateHash: captured.manifest.hash });
      const ideHeartbeat = setInterval(() => ideLock.heartbeat(), 1000);
      try {
        const { executeIde } = require('./regression-ide');
        const evidencePath = path.join(store, 'evidence.json');
        let bundles = [];
        try { const saved = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));if (Array.isArray(saved)) bundles = saved; } catch {}
        if (options.evidence) {
          const imported = JSON.parse(fs.readFileSync(path.resolve(options.evidence), 'utf8'));
          if (!Array.isArray(imported)) throw new Error('--evidence 必须是证据数组');
          bundles.push(...imported);
        }
        const results = await executeIde({ root: ROOT, plan, manifest: captured.manifest, directory, signal: controller.signal, bundles });
        plan.scenarios = plan.scenarios.map(item => results.find(result => result.scenarioId === item.scenarioId) || item);
        const fresh = results.map(result => evidenceBundle(ROOT, captured.manifest, plan.evidenceEnvironment, result)).filter(Boolean);
        saveJson(evidencePath, [...bundles.filter(bundle => !fresh.some(item => item.scenarioId === bundle.scenarioId)), ...fresh]);
        if (options.business && results.every(item => ['passed', 'reused'].includes(item.status))) {
          try {
            const identity = await require('./regression-ide').runtimeIdentity(require('./regression-ide').createClient(ROOT, controller.signal));
            const businessReceipt = options.businessEvidence ? JSON.parse(fs.readFileSync(path.resolve(options.businessEvidence), 'utf8')) : await require('./capability-page-e2e').main({ directory, signal: controller.signal });
            plan.capabilityAcceptance = require('./capability-matrix').verifyEvidence(businessReceipt, { env: require('./cloud-admin').createAdmin().env, owner: identity.owner });
            if (options.businessEvidence) saveJson(path.join(directory, 'capabilities.json'), businessReceipt);
            if (options.businessEvidence) plan.scenarios = coverWithCapabilityEvidence(plan.scenarios, plan.capabilityAcceptance, path.resolve(options.businessEvidence));
          } catch (error) {
            plan.capabilityAcceptance = { ok: false, total: 59, reason: error.message, status: 'blocked' };
            saveJson(path.join(directory, 'business-failure.json'), { reason: error.message, at: new Date().toISOString() });
          }
        }
      } finally { clearInterval(ideHeartbeat);ideLock.release(); }
    }
    const after = captureManifest().manifest;
    const receipt = { ...finishReceipt(plan, captured.manifest, after, local), runId, manifestPath, completedAt: new Date().toISOString() };
    const receiptPath = path.join(directory, 'receipt.json');saveJson(receiptPath, receipt);
    const capabilitiesPath = path.join(directory, 'capabilities.json');
    if (receipt.acceptance.complete) saveJson(path.join(store, 'latest-accepted.json'), { runId, receipt: receiptPath, capabilities: capabilitiesPath, capabilitiesSha256: crypto.createHash('sha256').update(fs.readFileSync(capabilitiesPath)).digest('hex') });
    if (receipt.acceptance.localPassed) saveJson(path.join(store, 'latest-local.json'), { runId, manifest: manifestPath, receipt: receiptPath, kind: 'local-only', pendingScenarios: receipt.inheritedPending });
    console.log(JSON.stringify({ runId, status: receipt.status, effectiveMode: receipt.effectiveMode, changedFiles: plan.changedFiles.length, local: receipt.local, gates: receipt.gates, pendingScenarios: receipt.acceptance.pending, acceptanceComplete: receipt.acceptance.complete, unverifiedEvidence: receipt.acceptance.unverified, releaseAllowed: false, receipt: receiptPath }, null, 2));
    if (['failed', 'invalidated'].includes(receipt.status)) process.exitCode = 1;
    else if (receipt.status === 'blocked') process.exitCode = 2;
  } finally {
    clearInterval(heartbeat);process.removeListener('SIGINT', abort);process.removeListener('SIGTERM', abort);lock.release();
  }
}

// BLOCKED 与 RESOURCE_LOCKED 是环境前置不满足：退出码 2，与回执的 blocked 同一口径
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(JSON.stringify({ error: error.message, code: error.code, holder: error.holder }));process.exitCode = ['BLOCKED', 'RESOURCE_LOCKED'].includes(error.code) ? 2 : 1; });
module.exports = { captureManifest, buildPlan, changedFiles, closure, validBaseline, acquireLock, runProcess, executeLocal, finishReceipt, coverWithCapabilityEvidence, parseArgs, fingerprint, redact, validateDocuments, packIgnored, reuseEvidence, evidenceBundle, resumeScenario };

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { skillVersion } = require('./local-data-backup');

function responseResult(response, tool) {
  // IDE 开启了令牌校验而本机没配置令牌：这是环境前置，按 blocked 处理，不是候选的代码失败
  if (response && (response.reason === 'cli_token_required' || response.errorType === 'cli_token_required')) {
    throw Object.assign(new Error('微信 CLI 需要令牌：设置 WECHATIDE_TOKEN 或写入 ~/.wechatide-token'), { code: 'BLOCKED' });
  }
  if (!response.ok || response.result === undefined || response.result === null || response.result?.success === false) throw Object.assign(new Error('微信工具拒绝或失败: ' + tool + ' / ' + (response.reason || response.errorType || 'unknown')), { code: 'TOOL_FAILURE' });
  if (tool !== 'polling_task_result' && (response.result.status === 'pending' || response.result.taskId)) {
    const error = new Error('原任务需确认或轮询；不重复发送');
    error.taskId = response.result.taskId;error.tool = tool;throw error;
  }
  return response.result;
}

function createClient(root, signal) {
  // CLI 令牌是可选的：IDE 未开启令牌校验（cliTokenRequired:false）时不带 --token 也能调用。
  // 配置了 WECHATIDE_TOKEN 或 ~/.wechatide-token 才带；IDE 明确要求令牌时 responseResult 按 blocked 处理。
  let token = process.env.WECHATIDE_TOKEN || '';
  if (!token) {
    try { token = fs.readFileSync(path.join(os.homedir(), '.wechatide-token'), 'utf8').trim(); } catch { /* 本机没有令牌文件 */ }
  }
  const tokenFlags = token ? ['--token', token] : [];
  return async (tool, flags = []) => {
    if (signal?.aborted) throw Object.assign(new Error('本轮已取消'), { code: 'CANCELLED' });
    const { runProcess } = require('./regression');
    const result = await runProcess({ root, command: 'wechatide', args: ['-c', 'codex', tool, '--project', root, ...flags, ...tokenFlags], timeoutMs: 30000, signal, redactOutput: false });
    if (result.cancelled) throw Object.assign(new Error('本轮已取消'), { code: 'CANCELLED' });
    const output = result.output;
    if (!output.includes('{')) throw Object.assign(new Error('微信工具调用未完成: ' + tool + '；不自动重复任务'), { code: 'TOOL_FAILURE' });
    let response;
    try { response = JSON.parse(output.slice(output.indexOf('{'))); }
    catch { throw Object.assign(new Error('微信工具响应不完整: ' + tool), { code: 'TOOL_FAILURE' }); }
    return responseResult(response, tool);
  };
}

async function evaluate(client, source) {
  const result = await client('automation_evaluate', ['--fn-source', source]);
  if (!result.result || !Object.prototype.hasOwnProperty.call(result.result, 'result')) throw new Error('原生运行时结果缺失');
  return result.result.result;
}

async function runtimeIdentity(client) {
  return evaluate(client, 'function(){const store=require("utils/store.js"),db=store.db(),auth=require("utils/auth.js").state(),parts={};for(const name of ["plots","seasons","costs","logs","memory","tags","tasks","weather"])parts[name]=store.businessDomain.fingerprint(db[name]);return {owner:auth.openid||"",status:auth.status,pending:store.outbox().length,commands:store.business.pending().length,original:store.businessDomain.fingerprint({plots:db.plots,seasons:db.seasons,costs:db.costs,logs:db.logs,memory:db.memory,tags:db.tags,tasks:db.tasks,weather:db.weather}),parts,page:getCurrentPages().map(item=>item.route).slice(-1)[0]};}');
}

async function waitPage(client, expected, signal, { attempts = 12, intervalMs = 500, timeoutMs = 15000, record = null, readyFields = [], expectedData = {} } = {}) {
  let observed, recovered = false;
  const deadline = Date.now() + timeoutMs;
  const fields = [...new Set(readyFields.concat(Object.keys(expectedData), record ? [record.key] : []))];
  const source = 'function(){const page=getCurrentPages().slice(-1)[0];if(!page)return null;const data={};for(const field of ' + JSON.stringify(fields) + '){const parts=field.split(".");let target=data;for(const part of parts.slice(0,-1))target=target[part]||(target[part]={});target[parts[parts.length-1]]=parts.reduce((value,key)=>value&&value[key],page.data);}return {path:page.route,data};}';
  for (let attempt = 0; attempt < attempts && Date.now() < deadline; attempt++) {
    if (signal?.aborted) throw Object.assign(new Error('本轮已取消'), { code: 'CANCELLED' });
    try { observed = await evaluate(client, source); }
    catch (error) {
      if (error.code !== 'TOOL_FAILURE' || recovered || error.taskId) throw error;
      recovered = true;
      await client('automation_runtime_info', ['--action', 'currentPage']);
      continue;
    }
    if (!observed || typeof observed.path !== 'string') throw Object.assign(new Error('原生页面状态缺少route，不用SDK缓存路由替代'), { code: 'SCRIPT_FAILURE' });
    const data = observed.data || {};
    const valueAt = field => field.split('.').reduce((value, key) => value?.[key], data);
    if (observed.path.replace(/^\//, '') === expected && (!record || valueAt(record.key) === record.value) && readyFields.every(field => valueAt(field) !== undefined) && Object.entries(expectedData).every(([field, value]) => valueAt(field) === value)) return observed;
    if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw Object.assign(new Error('原生页面路由、记录或就绪状态未完成: ' + expected), { code: 'PAGE_TIMEOUT', observed });
}

function failureKind(error) {
  return error.taskId || error.code === 'CANCELLED' ? 'external-blocker' : error.code === 'TOOL_FAILURE' ? 'tool-failure' : ['SCRIPT_FAILURE', 'PAGE_TIMEOUT'].includes(error.code) ? 'test-script' : 'product-assertion';
}

function compilerEnvironment(readiness, systemInfo) {
  const system = systemInfo.systemInfo?.result || systemInfo.systemInfo || {};
  let ideVersion = readiness.ideVersion || '';
  if (!ideVersion && readiness.skillPath) {
    try { ideVersion = JSON.parse(fs.readFileSync(path.join(readiness.skillPath, '..', 'package.json'), 'utf8')).version || ''; } catch {}
  }
  if (!ideVersion && readiness.skillPath?.includes('.app/Contents/')) {
    try {
      const plist = fs.readFileSync(readiness.skillPath.split('.app/Contents/')[0] + '.app/Contents/Info.plist', 'utf8');
      ideVersion = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1] || '';
    } catch {}
  }
  return ideVersion && system.SDKVersion && readiness.skillVersion ? { ideVersion, sdkVersion: system.SDKVersion, skillVersion: readiness.skillVersion } : null;
}

function compileInput(root, page) {
  const { captureManifest, fingerprint } = require('./regression');
  const manifest = captureManifest(root).manifest, prefix = 'miniprogram/' + page;
  const queue = [prefix + '.wxml', prefix + '.wxss', prefix + '.json'].filter(file => manifest.files[file]), visited = new Set();
  for (let index = 0; index < queue.length; index++) {
    const file = queue[index];
    if (visited.has(file)) continue;
    visited.add(file);
    for (const dependency of manifest.dependencies[file] || []) {
      if (dependency.endsWith('.js') && file.endsWith('.json')) queue.push(...['.wxml', '.wxss', '.json'].map(suffix => dependency.slice(0, -3) + suffix).filter(target => manifest.files[target]));
      else if (/\.(?:wxml|wxss|wxs|json)$/.test(dependency)) queue.push(dependency);
    }
  }
  if (!manifest.files[prefix + '.wxml'] || !manifest.files[prefix + '.wxss'] || manifest.issues.some(issue => visited.has(issue.file))) return null;
  return fingerprint(Object.fromEntries([...visited].map(file => [file, manifest.files[file]])));
}

async function executeIde({ root, plan, manifest, directory, signal, client = createClient(root, signal), bundles = [], pendingPath = path.join(directory, '..', '..', 'ide-pending.json'), cacheDirectory = path.join(directory, '..', '..', 'compile-cache') }) {
  const results = [];
  let selected = plan.scenarios.filter(item => item.required && (item.scenarioId.startsWith('compile:') || item.scenarioId === 'startup-tabs'));
  if (!selected.length) return results;
  const app = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'));
  const writePending = value => {
    fs.mkdirSync(path.dirname(pendingPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(pendingPath, JSON.stringify(value, null, 2), { mode: 0o600 });
  };
  let prior, activeCompile, stopped = false;
  const call = async (tool, flags = []) => {
    if (stopped || signal?.aborted) throw Object.assign(new Error('IDE 已停止，保留原任务，不继续操作'), { code: 'CANCELLED' });
    if (prior && prior.tool === tool && JSON.stringify(prior.flags) === JSON.stringify(flags)) {
      const result = prior.result;prior = null;writePending({ status: 'consumed', consumedAt: new Date().toISOString() });return result;
    }
    try { return await client(tool, flags); }
    catch (error) {
      if (error.taskId) {
        stopped = true;
        writePending({ status: 'pending', taskId: error.taskId, tool, flags, candidateHash: manifest.hash, compile: activeCompile, createdAt: new Date().toISOString() });
      } else if (error.code === 'CANCELLED') stopped = true;
      throw error;
    }
  };
  const mark = (scenario, value) => {
    const result = { ...scenario, ...value, evidenceLevel: 'ide', evidenceEnvironment: plan.evidenceEnvironment, evidenceVerified: ['passed', 'reused'].includes(value.status), checks: value.status === 'passed' ? [{ id: scenario.scenarioId, status: 'passed' }] : value.checks, cleanup: value.cleanup || { status: 'not_needed' }, executedAt: new Date().toISOString() };
    const filename = path.join(directory, 'ide-' + scenario.scenarioId.replace(/[^a-z0-9-]/gi, '_') + '.json');
    fs.writeFileSync(filename, JSON.stringify(result, null, 2), { mode: 0o600 });
    result.artifacts = [...(result.artifacts || []), filename];results.push(result);
    process.stderr.write('[IDE回归] ' + scenario.scenarioId + ' ' + result.status + '\n');
  };
  let original, environment;
  try {
    if (fs.existsSync(pendingPath)) {
      const saved = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
      if (saved.status === 'pending') {
        const result = await client('polling_task_result', ['--task-id', saved.taskId]);
        if (result.status !== 'success') throw Object.assign(new Error('原 IDE 任务仍未成功: ' + result.status), { taskId: saved.taskId, tool: saved.tool });
        if (saved.candidateHash !== manifest.hash) throw Object.assign(new Error('原任务候选已变，保留句柄供核对，不重新执行'), { taskId: saved.taskId, tool: saved.tool });
        prior = { ...saved, result: result.result };
      }
    }
    const readiness = await call('check_wechatide_status', ['--skill-version', skillVersion(root)]);
    if (readiness.loginExpired !== false || !['equal', 'agent_ahead'].includes(readiness.versionRelation)) throw new Error('微信工具登录或版本未通过');
    await call('automation_runtime_info', ['--action', 'currentPage']);
    environment = compilerEnvironment(readiness, await call('automation_runtime_info', ['--action', 'systemInfo']));
    if (prior && /^compile_/.test(prior.tool) && (!prior.compile?.environment || !prior.compile.inputHash || JSON.stringify(prior.compile.environment) !== JSON.stringify(environment) || prior.compile.inputHash !== compileInput(root, prior.compile.page))) throw Object.assign(new Error('原编译任务环境或输入已变化，保留回执，不混合旧新摘要'), { taskId: prior.taskId, tool: prior.tool, invalidated: true });
    original = await runtimeIdentity(call);
    if (original.pending || original.commands) throw new Error('原账号仍有待传，不启动页面冒烟');
    const { fingerprint, reuseEvidence } = require('./regression');
    plan.evidenceEnvironment = environment && original.owner && original.original ? { ...environment, ownerHash: fingerprint({ owner: original.owner }), fixtureHash: original.original } : null;
    const reused = reuseEvidence(plan, bundles, { root, environment: plan.evidenceEnvironment });
    plan.rejectedEvidence = reused.rejected;
    for (const result of reused.scenarios.filter(item => item.status === 'reused')) results.push(result);
    selected = selected.filter(item => !results.some(result => result.scenarioId === item.scenarioId));
  } catch (error) {
    for (const scenario of selected) mark(scenario, { status: error.invalidated ? 'invalidated' : 'blocked', failureKind: failureKind(error), reason: error.message, pendingTask: error.taskId ? { taskId: error.taskId, tool: error.tool } : undefined, durationMs: 0 });
    return results;
  }
  const started = Date.now();
  for (const scenario of selected.filter(item => item.scenarioId.startsWith('compile:'))) {
    if (stopped || signal?.aborted) break;
    const page = scenario.scenarioId.slice('compile:'.length), pageStarted = Date.now();
    try {
      const inputHash = compileInput(root, page);
      const key = inputHash && environment ? crypto.createHash('sha256').update(JSON.stringify({ version: 2, root, page, inputHash, environment })).digest('hex') : '';
      const cachePath = key ? path.join(cacheDirectory, key + '.json') : '';
      let cached;
      try { if (cachePath) cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch {}
      let evidence;
      try { if (cached?.evidence) evidence = JSON.parse(fs.readFileSync(cached.evidence, 'utf8')); } catch {}
      if (!prior && cached?.status === 'passed' && cached.key === key && cached.compile?.wxmlLength > 0 && cached.compile?.wxssLength > 0 && evidence) {
        if (evidence.status === 'passed' && evidence.compileKey === key && JSON.stringify(evidence.compile) === JSON.stringify(cached.compile)) {
          mark(scenario, { status: 'reused', reason: '模板/样式及完整静态依赖和实际编译环境未变，复用原生编译摘要；不复用页面交互', durationMs: Date.now() - pageStarted, compile: cached.compile, compileKey: key, reusedEvidence: cached.evidence });
          continue;
        }
      }
      activeCompile = { page, inputHash, environment };
      const savedWxml = prior?.tool === 'compile_wxss' && prior.compile?.page === page ? prior.compile.wxml : null;
      const wxml = savedWxml || await call('compile_wxml', ['--file-path', page + '.wxml']);
      activeCompile.wxml = wxml;
      const wxss = await call('compile_wxss', ['--file-path', page + '.wxss']);
      if (signal?.aborted) throw new Error('本轮已取消，不继续编译');
      if (!(wxml.codeLength > 0) || !(wxss.totalCodeLength > 0)) throw new Error('模板 / 样式编译摘要为空');
      const compile = { wxmlLength: wxml.codeLength, wxssLength: wxss.totalCodeLength };
      const stable = inputHash && inputHash === compileInput(root, page);
      mark(scenario, { status: inputHash && !stable ? 'invalidated' : 'passed', reason: inputHash && !stable ? '编译期间模板依赖改变，证据失效' : '真实 WXML / WXSS 编译摘要成功；不是整页交互或真机验收', durationMs: Date.now() - pageStarted, compile, compileKey: key, compilerEnvironment: environment });
      if (cachePath && stable) {
        fs.mkdirSync(cacheDirectory, { recursive: true, mode: 0o700 });
        const temporary = cachePath + '.' + process.pid + '.tmp';
        fs.writeFileSync(temporary, JSON.stringify({ status: 'passed', key, compile, evidence: results.at(-1).artifacts.at(-1) }), { mode: 0o600 });
        fs.renameSync(temporary, cachePath);
      }
      activeCompile = null;
    } catch (error) {
      mark(scenario, { status: error.taskId ? 'blocked' : 'failed', failureKind: failureKind(error), reason: error.message, pendingTask: error.taskId ? { taskId: error.taskId, tool: error.tool } : undefined, durationMs: Date.now() - pageStarted });
      if (error.code === 'TOOL_FAILURE') stopped = true;
    }
  }
  const startup = selected.find(item => item.scenarioId === 'startup-tabs');
  if (startup && !stopped && !signal?.aborted) {
    const tabStarted = Date.now(), artifacts = [], tabs = [];
    let error, cleanupError;
    try {
      for (const tab of app.tabBar.list) {
        if (signal?.aborted) throw new Error('本轮已取消，不继续页面操作');
        const current = await runtimeIdentity(call);
        if (current.owner !== original.owner || current.status !== original.status) throw new Error('账号变化，停止剩余页面操作');
        await call('automation_navigate', ['--action', 'switchTab', '--url', '/' + tab.pagePath]);
        const page = await waitPage(call, tab.pagePath, signal);
        const screenshot = path.join(directory, 'tab-' + tab.pagePath.split('/')[1] + '.jpg');
        const image = await call('simulator_screenshot', ['--path', screenshot]);
        if (image.path !== screenshot || !fs.existsSync(screenshot) || fs.statSync(screenshot).size < 100) throw new Error('Tab 截图未生成');
        artifacts.push(screenshot);tabs.push({ page: tab.pagePath, title: page.title, iconPath: tab.iconPath, selectedIconPath: tab.selectedIconPath, width: image.imageWidth, height: image.imageHeight });
      }
    } catch (failure) { error = failure; }
    try {
      if (stopped || signal?.aborted) throw new Error('已停止，不再自动恢复导航');
      const current = await runtimeIdentity(call);
      if (current.owner === original.owner) {
        const returnPage = app.tabBar.list.find(tab => tab.pagePath === original.page)?.pagePath || app.tabBar.list[0].pagePath;
        await call('automation_navigate', ['--action', 'switchTab', '--url', '/' + returnPage]);
        await waitPage(call, returnPage, signal);
      } else throw new Error('账号变化，不恢复页面');
    } catch (failure) { cleanupError = failure; }
    try {
      if (stopped || signal?.aborted) throw new Error('已停止，不再读取原生状态');
      const after = await runtimeIdentity(call);
      if (after.owner !== original.owner || after.original !== original.original || after.pending || after.commands) {
        const changed = original.parts && after.parts ? Object.keys(original.parts).filter(name => original.parts[name] !== after.parts[name]).join('、') : '未分字段';
        throw new Error('业务输入或待传在页面检查期间变化（' + changed + '）；不自动回滚');
      }
    } catch (failure) { cleanupError ||= failure; }
    const failure = error || cleanupError;
    mark(startup, { status: failure?.taskId ? 'blocked' : failure ? 'failed' : 'passed', failureKind: failure ? failureKind(failure) : undefined, cleanup: { status: cleanupError ? 'failed' : 'passed', reason: cleanupError?.message }, businessAssertion: { status: error ? 'failed' : 'passed', reason: error?.message }, pendingTask: failure?.taskId ? { taskId: failure.taskId, tool: failure.tool } : undefined, reason: failure ? failure.message : '四个原生 Tab 实际导航与截图完成；需人工核图，不代替二级业务和真机验收', durationMs: Date.now() - tabStarted, artifacts, tabs });
  }
  if (results.some(result => result.status === 'reused' && !result.scenarioId.startsWith('compile:'))) {
    try {
      const after = await runtimeIdentity(call);
      if (after.owner !== original.owner || after.original !== original.original || after.pending || after.commands) throw new Error('复用期间账号、业务数据或待传改变，复用证据失效');
    } catch (error) {
      for (const result of results.filter(item => item.status === 'reused' && !item.scenarioId.startsWith('compile:'))) Object.assign(result, { status: 'invalidated', evidenceVerified: false, reason: error.message, failureKind: failureKind(error) });
    }
  }
  plan.ideDurationMs = Date.now() - started;
  return results;
}

module.exports = { executeIde, createClient, evaluate, runtimeIdentity, waitPage, responseResult, compileInput, compilerEnvironment, failureKind };

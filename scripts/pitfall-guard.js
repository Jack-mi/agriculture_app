#!/usr/bin/env node
'use strict';
// 踩坑护栏统一引擎（docs/pitfalls.md 单一真源的可执行映射）。
// 被四层调用：
//   1. CLI / 人工自查：node scripts/pitfall-guard.js check --stage <stage> [--files a,b] [--json]
//   2. Antigravity PreToolUse Hook：.agents/hooks/pitfall-pretool.js
//   3. Git pre-commit Hook：.githooks/pre-commit
//   4. 部署与发版脚本：scripts/deploy-records.js / scripts/check-release-ready.js
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { compareShared, checkCloudConfigs, checkCloudSdkVersions } = require('./check-shared-sync');

const ROOT = path.resolve(__dirname, '..');

const PITFALLS = [
  { id: 'PF-001', stage: 'cloud-deploy', title: '禁止旧版 wx-server-sdk / @cloudbase/node-sdk 与 sax@2.0.0（防 Node16 冷启动 145 崩溃）', checkable: true },
  { id: 'PF-002', stage: 'cloud-deploy', title: 'userRecords 必须保留 storage.getUploadMetadata POST 签名兼容层', checkable: true },
  { id: 'PF-003', stage: 'cloud-deploy', title: '跨端共享模块（9组/35文件）与云函数 config.json 超时一致', checkable: true },
  { id: 'PF-004', stage: 'cloud-deploy', title: 'CloudBase openapi -501001 规避与成长计划 AI 用户态实例调用', checkable: false },
  { id: 'PF-005', stage: 'cloud-deploy', title: '部署后核对 QWEATHER_*/TENCENT_LBS 环境变量键名与 daily0830 触发器', checkable: false },
  { id: 'PF-006', stage: 'frontend-compliance', title: '游客白名单完整性（publicMine 含 onReady，首页非写入事件全入 canBrowse）', checkable: true },
  { id: 'PF-007', stage: 'frontend-compliance', title: '独立《声纹授权协议》注册、游客可读与 holdStart 前置授权门禁', checkable: true },
  { id: 'PF-008', stage: 'frontend-compliance', title: 'wx.showModal 按钮文案 ≤4 字与主包 <2MB 体积预算', checkable: false },
  { id: 'PF-009', stage: 'data-weather', title: 'GCJ-02/WGS84 单次转换、和风历史窗口与负温积温不扣减口径', checkable: false },
  { id: 'PF-010', stage: 'data-weather', title: '离线优先账本保护（严禁清空/静默认领 legacy）与 openid+generation 隔离', checkable: false },
  { id: 'PF-011', stage: 'release-upload-review', title: 'cli upload -i 禁止 /tmp 软链路径（须用仓库内 $PWD/tmp/...）', checkable: true },
  { id: 'PF-012', stage: 'release-upload-review', title: 'ego-browser 提审弹窗须真实点击、selfCheck 判读与凭据防泄露', checkable: true }
];

// 首页明确需要登录的写入 / 账户操作，不要求出现在游客 canBrowse 白名单中
const HOME_WRITE_HANDLERS = new Set([
  'goTask', 'addCost', 'addLog', 'addPlot', 'newSeason', 'goRecent', 'goAlert', 'goSeason', 'askSubs'
]);

const WX_SDK_OK = /^(?:\^|~)?(?:4\.0\.[3-9]|4\.[1-9]\d*\.|[5-9]\.)/;
const TCB_SDK_OK = /^(?:\^|~)?(?:3\.(?:19|[2-9]\d)\.|[4-9]\.)/;

function readText(fullPath) {
  return fs.readFileSync(fullPath, 'utf8');
}

function loadAuthModule(authPath) {
  const source = readText(authPath);
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    wx: { getStorageSync: () => null, setStorageSync: () => {}, removeStorageSync: () => {} },
    console,
    setTimeout,
    clearTimeout,
    Date,
    Object,
    Array,
    RegExp,
    Number,
    JSON,
    Math,
    Promise,
    Error,
    encodeURIComponent,
    getCurrentPages: () => [],
    require: id => {
      if (id === './startup-trace.js') return { authStart() {}, authEnd() {}, pageLifecycle() {} };
      return {};
    }
  };
  vm.runInNewContext(source, sandbox, { filename: authPath });
  return { source, exports: mod.exports };
}

function checkPF001(root = ROOT) {
  const cfRoot = path.join(root, 'cloudfunctions');
  if (!fs.existsSync(cfRoot)) return { id: 'PF-001', status: 'skipped', problems: [] };
  const problems = checkCloudSdkVersions(root);
  return { id: 'PF-001', status: problems.length ? 'failed' : 'passed', problems };
}

function checkPF002(root = ROOT) {
  const filePath = path.join(root, 'cloudfunctions/userRecords/index.js');
  if (!fs.existsSync(filePath)) return { id: 'PF-002', status: 'skipped', problems: [] };
  const source = readText(filePath);
  const problems = [];
  if (!/getUploadMetadata/.test(source)) {
    problems.push('[PF-002] cloudfunctions/userRecords/index.js 缺少 storage.getUploadMetadata 封装');
  }
  if (!/tcbapirequester/.test(source) || !/method\s*:\s*['"]post['"]/i.test(source) || !/action\s*:\s*['"]storage\.getUploadMetadata['"]/.test(source)) {
    problems.push('[PF-002] cloudfunctions/userRecords/index.js 缺少 @cloudbase/node-sdk 3.x POST 签名兼容层（tcbapirequester + method: \'post\' + action: \'storage.getUploadMetadata\'）');
  }
  return { id: 'PF-002', status: problems.length ? 'failed' : 'passed', problems };
}

function checkPF003(root = ROOT) {
  const problems = [];
  let ran = false;
  const cfRoot = path.join(root, 'cloudfunctions');
  const mpRoot = path.join(root, 'miniprogram');
  if (fs.existsSync(cfRoot) && fs.existsSync(mpRoot)) {
    // 只有至少一组完整目录存在时才运行共享模块比对，兼容最小单测夹具
    const shared = compareShared(root);
    // 仅当目标仓库存在实际 cloudfunctions/login/auth.js 时作为真实工程检查，避免空夹具误报
    if (fs.existsSync(path.join(cfRoot, 'login/auth.js'))) {
      ran = true;
      for (const p of shared.problems) problems.push(`[PF-003] ${p}`);
    }
  }
  if (fs.existsSync(path.join(root, 'docs/cloud/timeouts.json')) && fs.existsSync(cfRoot)) {
    ran = true;
    for (const p of checkCloudConfigs(root)) problems.push(`[PF-003] ${p}`);
  }
  if (!ran) return { id: 'PF-003', status: 'skipped', problems: [] };
  return { id: 'PF-003', status: problems.length ? 'failed' : 'passed', problems };
}

function extractHomeBrowseHandlers(wxml) {
  const handlers = new Set();
  const attrRe = /\b(?:bind|catch)(?::)?[a-zA-Z0-9_-]+\s*=\s*"([^"]+)"/g;
  const collectFrom = snippet => {
    let match;
    while ((match = attrRe.exec(snippet)) !== null) {
      const name = match[1].trim();
      if (!name || name.includes('{{')) continue;
      if (HOME_WRITE_HANDLERS.has(name)) continue;
      handlers.add(name);
    }
  };
  const navMatch = wxml.match(/<brand-nav\b[\s\S]*?\/>/);
  if (navMatch) collectFrom(navMatch[0]);
  const ctxStart = wxml.indexOf('id="home-context-scroll"');
  if (ctxStart >= 0) {
    const legacyMarker = wxml.indexOf('wx:if="{{!showAI}}"', ctxStart);
    const slice = legacyMarker > ctxStart ? wxml.slice(ctxStart, legacyMarker) : wxml.slice(ctxStart);
    collectFrom(slice);
  }
  return [...handlers].sort();
}

function checkPF006(root = ROOT) {
  const authPath = path.join(root, 'miniprogram/utils/auth.js');
  if (!fs.existsSync(authPath)) return { id: 'PF-006', status: 'skipped', problems: [] };
  const problems = [];
  let loaded;
  try { loaded = loadAuthModule(authPath); }
  catch (error) { return { id: 'PF-006', status: 'failed', problems: [`[PF-006] 无法加载 auth.js：${error.message}`] }; }
  const { source, exports: auth } = loaded;
  const mineMatch = source.match(/const\s+publicMine\s*=\s*\[([\s\S]*?)\]/);
  if (!mineMatch) {
    problems.push('[PF-006] miniprogram/utils/auth.js 缺少 publicMine 白名单声明');
  } else {
    const items = [...mineMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]);
    for (const needed of ['onLoad', 'onShow', 'onReady']) {
      if (!items.includes(needed)) problems.push(`[PF-006] auth.js publicMine 缺少 '${needed}'，游客访问「我的」页可能误弹登录框`);
    }
  }
  const indexWxmlPath = path.join(root, 'miniprogram/pages/index/index.wxml');
  if (fs.existsSync(indexWxmlPath) && typeof auth.canBrowse === 'function') {
    const handlers = extractHomeBrowseHandlers(readText(indexWxmlPath));
    for (const handler of handlers) {
      if (!auth.canBrowse('pages/index/index', handler)) {
        problems.push(`[PF-006] 首页绑定事件 '${handler}' 未加入 auth.canBrowse('pages/index/index', ...) 游客白名单`);
      }
    }
  }
  return { id: 'PF-006', status: problems.length ? 'failed' : 'passed', problems };
}

function checkPF007(root = ROOT) {
  const appJsonPath = path.join(root, 'miniprogram/app.json');
  const authPath = path.join(root, 'miniprogram/utils/auth.js');
  const runtimePath = path.join(root, 'miniprogram/utils/advisor-runtime.js');
  if (!fs.existsSync(appJsonPath) && !fs.existsSync(runtimePath)) {
    return { id: 'PF-007', status: 'skipped', problems: [] };
  }
  const problems = [];
  if (fs.existsSync(appJsonPath)) {
    try {
      const appJson = JSON.parse(readText(appJsonPath));
      const subs = Array.isArray(appJson.subpackages) ? appJson.subpackages : [];
      const legal = subs.find(s => s && s.root === 'subpackages/legal');
      if (!legal || !Array.isArray(legal.pages) || !legal.pages.includes('voice')) {
        problems.push('[PF-007] miniprogram/app.json subpackages/legal 缺少独立声纹协议页 "voice"');
      }
    } catch (error) {
      problems.push(`[PF-007] miniprogram/app.json 解析失败：${error.message}`);
    }
  }
  if (fs.existsSync(authPath) && fs.existsSync(appJsonPath)) {
    try {
      const { exports: auth } = loadAuthModule(authPath);
      if (typeof auth.canBrowse === 'function') {
        for (const method of ['onLoad', 'onShow', 'onReady']) {
          if (!auth.canBrowse('subpackages/legal/voice', method)) {
            problems.push(`[PF-007] auth.canBrowse('subpackages/legal/voice', '${method}') 必须返回 true`);
          }
        }
      }
    } catch (error) {
      problems.push(`[PF-007] 无法校验 voice 页游客白名单：${error.message}`);
    }
  }
  if (fs.existsSync(runtimePath)) {
    const src = readText(runtimePath);
    const holdIdx = src.indexOf('holdStart(');
    if (holdIdx < 0) {
      problems.push('[PF-007] advisor-runtime.js 缺少 holdStart() 方法');
    } else {
      const block = src.slice(holdIdx, holdIdx + 1200);
      if (!/voiceConsent\.hasConsented\s*\(/.test(block)) {
        problems.push('[PF-007] advisor-runtime.js holdStart() 必须在申请麦克风权限前调用 voiceConsent.hasConsented()');
      }
    }
  }
  return { id: 'PF-007', status: problems.length ? 'failed' : 'passed', problems };
}

function stagesFor(stage = 'all') {
  if (!stage || stage === 'all' || stage === 'commit') {
    return ['cloud-deploy', 'frontend-compliance', 'data-weather', 'release-upload-review'];
  }
  if (stage === 'mp-upload') {
    return ['cloud-deploy', 'frontend-compliance', 'release-upload-review'];
  }
  return [stage];
}

function inferStagesFromFiles(files = []) {
  const list = files.filter(Boolean);
  if (!list.length) return null;
  const set = new Set();
  for (const f of list) {
    const norm = String(f).replace(/\\/g, '/');
    if (/^(?:cloudfunctions\/|docs\/cloud\/|scripts\/deploy-records\.js|scripts\/check-shared-sync\.js)/.test(norm)) set.add('cloud-deploy');
    if (/^(?:miniprogram\/|scripts\/check-miniprogram\.js)/.test(norm)) set.add('frontend-compliance');
    if (/weather|growth|store\.js|sync\.js|background-jobs\.js/.test(norm)) set.add('data-weather');
    if (/^(?:scripts\/wxrun\.sh|scripts\/check-release-|docs\/releases\.md|docs\/pitfalls\.md|\.codex\/skills\/agriculture-)/.test(norm)) set.add('release-upload-review');
  }
  return set.size ? [...set] : null;
}

function runChecks(options = {}) {
  const root = options.root || ROOT;
  const stage = options.stage || 'all';
  const files = Array.isArray(options.files) ? options.files : [];
  let activeStages = stagesFor(stage);
  if (stage === 'commit' && files.length) {
    activeStages = inferStagesFromFiles(files) || [];
  }
  const checkerMap = {
    'PF-001': () => checkPF001(root),
    'PF-002': () => checkPF002(root),
    'PF-003': () => checkPF003(root),
    'PF-006': () => checkPF006(root),
    'PF-007': () => checkPF007(root)
  };
  const results = [];
  for (const p of PITFALLS) {
    if (!activeStages.includes(p.stage)) continue;
    const fn = checkerMap[p.id];
    if (fn) results.push(fn());
  }
  const problems = results.flatMap(r => r.problems);
  return {
    ok: problems.length === 0,
    stage,
    activeStages,
    checked: results.filter(r => r.status !== 'skipped').map(r => r.id),
    results,
    problems
  };
}

function isSafeSecretAssignment(segment) {
  // 允许形如 WECHAT_DEVTOOLS_CLI_TOKEN="$(cat ~/.wechatide-token)" 或 VAR="$(tr -d ... < ~/.wechatide-token)" 的变量赋值
  return /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(?:"\$\([^)]*(?:\.wechatide-token|\.env)[^)]*\)"|\$\([^)]*(?:\.wechatide-token|\.env)[^)]*\))\s*$/.test(segment);
}

function commandLeaksSecret(command) {
  // 直接 echo $WECHAT_DEVTOOLS_CLI_TOKEN / $WECHATIDE_TOKEN 等敏感环境变量
  if (/\b(?:echo|printf)\b[^\n;|&]*(?:WECHAT_DEVTOOLS_CLI_TOKEN|WECHATIDE_TOKEN|TENCENT_LBS_WEB_SERVICE_KEY|QWEATHER_KEY)\b/.test(command)) {
    return true;
  }
  const segments = String(command).split(/(?:&&|\|\||;|\n)/);
  const dumpToolRe = /^\s*(?:cat|head|tail|less|more|nl|sed|awk|bat|strings)\b/;
  const secretFileRe = /(?:^|[\s"'/=<>])(?:\.env(?:\.[A-Za-z0-9_-]+)?|~\/\.wechatide-token|\/[^\s"']*\.wechatide-token)(?:$|[\s"'])/;
  for (const rawSeg of segments) {
    const seg = rawSeg.trim();
    if (!seg) continue;
    if (isSafeSecretAssignment(seg)) continue;
    // 允许命令前缀里紧跟变量赋值（如 WECHAT_DEVTOOLS_CLI_TOKEN="$(cat ~/.wechatide-token)" /.../cli upload ...）
    const stripped = seg.replace(/^[A-Za-z_][A-Za-z0-9_]*="\$\([^)]*(?:\.wechatide-token|\.env)[^)]*\)"\s+/, '');
    if (stripped !== seg && !dumpToolRe.test(stripped) && !secretFileRe.test(stripped)) continue;
    if (dumpToolRe.test(seg) && secretFileRe.test(seg)) return true;
  }
  return false;
}

function inspectCommand(command, options = {}) {
  const cmd = String(command || '');
  const root = options.root || ROOT;
  // PF-011: cli upload -i /tmp/... 软链问题
  if (/\bcli\s+upload\b/.test(cmd) && /(?:^|\s)(?:-i|--info-output)(?:\s+|=)["']?\/tmp(?:\/|$|\s|["'])/.test(cmd)) {
    return {
      decision: 'deny',
      pitfallIds: ['PF-011'],
      reason: '[PF-011] macOS /tmp 是指向 /private/tmp 的软链，微信开发者工具 cli upload -i /tmp/... 会报错误码 17/10；请改用仓库内路径 "$PWD/tmp/upload-<version>-info.json" 并用后删除。'
    };
  }
  // PF-012: 敏感凭据防泄露
  if (commandLeaksSecret(cmd)) {
    return {
      decision: 'deny',
      pitfallIds: ['PF-012'],
      reason: '[PF-012] 禁止直接打印或输出 .env、~/.wechatide-token 或敏感环境变量；如需鉴权请仅使用 VAR="$(cat ~/.wechatide-token)" 形式传入子进程。'
    };
  }
  // PF-012: ego-browser evaluate 内调 .click() 点提审按钮
  if (/\bego-browser\b/.test(cmd) && /\bevaluate\s*\(/.test(cmd) && /\.click\s*\(/.test(cmd) && /继续提交|提交审核|下一步|已阅读|continue/i.test(cmd)) {
    return {
      decision: 'deny',
      pitfallIds: ['PF-012'],
      reason: '[PF-012] 禁止在 ego-browser evaluate() 内对提审弹窗按钮调合成 .click()（会触发弹窗拦截吞掉 newWindowOpen）；请改用真实点击 page.click()。'
    };
  }
  // PF-001 / PF-002: 非只读 deploy-records.js 部署前强制静态校验
  const deployMatch = cmd.match(/\bnode\s+(?:[^\s]*\/)?scripts\/deploy-records\.js\s+([A-Za-z0-9_-]+)/);
  if (deployMatch) {
    const sub = deployMatch[1];
    const readOnly = new Set(['verify', 'status', 'readback', 'timeout-verify', 'smoke', 'configure', '--help', '-h']);
    if (!readOnly.has(sub)) {
      const r1 = checkPF001(root);
      const r2 = checkPF002(root);
      const problems = r1.problems.concat(r2.problems);
      if (problems.length) {
        return {
          decision: 'deny',
          pitfallIds: [r1.problems.length ? 'PF-001' : null, r2.problems.length ? 'PF-002' : null].filter(Boolean),
          reason: '部署前踩坑护栏未通过：\n' + problems.join('\n')
        };
      }
    }
  }
  return { decision: 'allow', pitfallIds: [], reason: '' };
}

function inspectFileEdit(filePath, content, options = {}) {
  const root = options.root || ROOT;
  const rel = path.isAbsolute(filePath || '')
    ? path.relative(root, filePath).replace(/\\/g, '/')
    : String(filePath || '').replace(/\\/g, '/');
  const nextText = typeof content === 'string' ? content : '';
  const targetText = typeof options.target === 'string' ? options.target : '';
  const isFullWrite = options.isFullWrite === true;

  // PF-001: 禁止把 cloudfunctions/*/package.json 回退到旧版 SDK
  if (/^cloudfunctions\/[^/]+\/package\.json$/.test(rel)) {
    const wxMatch = nextText.match(/"wx-server-sdk"\s*:\s*"([^"]+)"/);
    if (wxMatch && !WX_SDK_OK.test(wxMatch[1])) {
      return {
        decision: 'deny',
        pitfallIds: ['PF-001'],
        reason: `[PF-001] 禁止将 ${rel} 的 wx-server-sdk 设为 "${wxMatch[1]}"（必须 >= 4.0.3，旧版 2.x 会在 Nodejs16.13 拉入 sax@2.0.0 导致冷启动 145 崩溃）。`
      };
    }
    const tcbMatch = nextText.match(/"@cloudbase\/node-sdk"\s*:\s*"([^"]+)"/);
    if (tcbMatch && !TCB_SDK_OK.test(tcbMatch[1])) {
      return {
        decision: 'deny',
        pitfallIds: ['PF-001'],
        reason: `[PF-001] 禁止将 ${rel} 的 @cloudbase/node-sdk 设为 "${tcbMatch[1]}"（必须 >= 3.19.1，旧版 2.x 会在 Nodejs16.13 拉入 sax@2.0.0 导致冷启动 145 崩溃）。`
      };
    }
  }

  // PF-002: 禁止移除 userRecords/index.js 的 POST 签名兼容层
  if (rel === 'cloudfunctions/userRecords/index.js') {
    const removesCompat = (isFullWrite && (!/tcbapirequester/.test(nextText) || !/method\s*:\s*['"]post['"]/i.test(nextText)))
      || (!isFullWrite && /tcbapirequester|method\s*:\s*['"]post['"]/i.test(targetText) && (!/tcbapirequester/.test(nextText) && /tcbapirequester/.test(targetText) || !/method\s*:\s*['"]post['"]/i.test(nextText) && /method\s*:\s*['"]post['"]/i.test(targetText)));
    if (removesCompat) {
      return {
        decision: 'deny',
        pitfallIds: ['PF-002'],
        reason: '[PF-002] 禁止移除 cloudfunctions/userRecords/index.js 的 storage.getUploadMetadata POST 签名兼容层（@cloudbase/node-sdk 3.x 默认 put 会破坏 wx.uploadFile 上传）。'
      };
    }
  }

  return { decision: 'allow', pitfallIds: [], reason: '' };
}

function parseArgs(argv) {
  const cmd = argv[0] || 'check';
  let stage = 'all';
  let files = [];
  const json = argv.includes('--json');
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--stage' && argv[i + 1]) { stage = argv[++i]; }
    else if (argv[i] === '--files' && argv[i + 1]) { files = argv[++i].split(',').map(s => s.trim()).filter(Boolean); }
  }
  return { cmd, stage, files, json };
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if (args.cmd === 'list') {
    const active = args.files.length ? (inferStagesFromFiles(args.files) || stagesFor(args.stage)) : stagesFor(args.stage);
    const items = PITFALLS.filter(p => active.includes(p.stage));
    if (args.json) console.log(JSON.stringify({ stage: args.stage, activeStages: active, items }, null, 2));
    else {
      console.log(`[pitfall-guard] 适用踩坑条款（stage=${args.stage}，共 ${items.length} 条）：`);
      for (const p of items) console.log(`  - ${p.id} [${p.stage}]${p.checkable ? ' (自动校验)' : ' (人工/清单)'}: ${p.title}`);
    }
    process.exit(0);
  }
  const result = runChecks({ stage: args.stage, files: args.files });
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(`[pitfall-guard] PASS (stage=${result.stage}, checked=${result.checked.join(',') || 'none'})`);
  } else {
    console.error(`[pitfall-guard] FAIL (stage=${result.stage})：`);
    for (const p of result.problems) console.error('  ' + p);
  }
  process.exit(result.ok ? 0 : 1);
}

module.exports = {
  PITFALLS,
  checkPF001,
  checkPF002,
  checkPF003,
  checkPF006,
  checkPF007,
  runChecks,
  inspectCommand,
  inspectFileEdit,
  extractHomeBrowseHandlers,
  commandLeaksSecret
};

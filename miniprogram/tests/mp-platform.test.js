'use strict';
// 小程序平台约束守卫（纯静态、无网络、无模型）：
//   a) 隐私接口声明   docs/platform/privacy-apis.json 覆盖每处真实使用，且无过期声明
//   b) 定位声明       app.json requiredPrivateInfos / permission 与代码用到的定位能力一致
//   c) 页面跳转       navigateTo / redirectTo / reLaunch / switchTab / navigator 的目标都是已注册页面
//   d) 包体预算       按 project.config.json 打包规则求和，不超预算
//   e) 回归配置       regression-config.js families 里写到的页面 / 模块路径真实存在
//   f) 组件事件       check-miniprogram.js 的组件清单由引用关系推导，而不是写死两个
//   g) kb 双份一致    miniprogram/kb 与 cloudfunctions/advisorAgent/kb 目录逐文件一致
//   h) 外部域名       docs/platform/request-domains.json 与代码里出现的主机一致
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 包体预算（字节）。量的是上传前的源码树，不是开发者工具压缩后的上传包：
//   0.16.1 上传 2221KB 失败，0.16.2 上传 2070KB 失败，0.16.13 上传 2,056,704 字节通过。
// 0.16.13 对应的源码树实测 2,342,927 字节，即上传包约为源码树的 0.878。
// 微信主包上限 2 MiB = 2,097,152 字节，按这个比例折算成源码树约 2,388,000 字节，定为硬线。
// 警戒线取实测源码树 + 约 1% 余量：任务书预设的 2,048,000 / 1,950,000 是上传包口径，
// 源码树本来就高于它，所以这里按实测重新定线；再涨需要有意识地改这里并说明原因。
//
// 这两条线证明不了什么：0.878 是「整棵树」的一个历史平均，只对代码成立（压缩 / 压缩后变小）。
// 图片编译器压不动，一张 2.1 MB 的 PNG 加一个很小的 app.js 源码树仍在硬线以内，上传包却必然超限。
// 所以另加一条不依赖比例的线：
//   二进制资源字节 + 代码折算余量 CODE_ALLOWANCE_BYTES <= 2,097,152
//   余量 = 0.16.13 上传包 2,056,704 − 当时二进制资源 485,879 = 1,570,825，向上取整到 10 KB = 1,576,960。
//   即「代码部分按 0.16.13 上传时的实测大小算不再长」。代码长了这里不报警，由上面的源码树预算兜底
//   （0.16.13 之后源码树没变，两条线才同时对得上）；代码变短了余量也不跟着降，偏保守。
//   二进制资源上限因此是 2,097,152 − 1,576,960 = 520,192 字节。
// 2026-11-29 增加「撤销结款」和列表逐笔编辑后源码树 2,365,636 字节；0.16.16 实测上传 2,050,791，
// 离 2 MiB 仍有 46 KB，上传侧硬约束是下面的二进制 + 代码余量线，这里按新实测同步上调。
// 2026-11-30 首页三个能力改为对话内信息收集卡，源码树 2,382,999 字节；按 0.16.16 的 0.867
// 折算上传约 2,066,000，仍在 2 MiB 内；二进制 + 代码余量实测 2,063,136 / 2,097,152。
const PACKAGE_WARNING_BYTES = 2392000;
const PACKAGE_HARD_BYTES = 2412000;
const UPLOAD_BYTES_AT_0_16_13 = 2056704;
const BINARY_BYTES_AT_0_16_13 = 485879;
const WECHAT_MAIN_PACKAGE_LIMIT = 2097152;
const CODE_ALLOWANCE_BYTES = Math.ceil((UPLOAD_BYTES_AT_0_16_13 - BINARY_BYTES_AT_0_16_13) / 10240) * 10240;
// 编译器压不动的资源：图片，以及字体、音视频、wasm 这类已经是压缩格式的文件
const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|svg|woff2?|ttf|otf|eot|mp3|m4a|wav|mp4|wasm)$/i;

const REPO = path.join(__dirname, '..', '..');
const MP = path.join(REPO, 'miniprogram');
const CODE_EXT = /\.(?:js|wxml|wxss|wxs|json)$/;
const slash = value => value.split(path.sep).join('/');
const read = file => fs.readFileSync(file, 'utf8');
const readJson = file => JSON.parse(read(file));
const lineOf = (text, index) => text.slice(0, index).split('\n').length;
const where = usage => usage.file + ':' + usage.line;

function walk(directory, out = [], excludedDirs = new Set()) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory() && excludedDirs.has(entry.name)) continue;
    if (entry.isDirectory()) walk(file, out, excludedDirs);
    else out.push(file);
  }
  return out;
}

// 非测试代码：miniprogram/ 下除 tests/、node_modules/ 以外的源码文件
const codeFiles = walk(MP).filter(file => {
  const rel = slash(path.relative(MP, file));
  return !rel.startsWith('tests/') && !rel.startsWith('node_modules/') && rel !== 'package-lock.json' && CODE_EXT.test(rel);
});
const mpRel = file => slash(path.relative(MP, file));

const blank = text => text.replace(/[^\n]/g, ' ');
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
// 正则字面量：/ 在「表达式开头」的位置才是正则（前一个有效字符是运算符 / 括号 / 分号，或前面是 return 等关键字）
function skipRegex(text, start) {
  let i = start + 1, inClass = false;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (c === '\n') return start + 1;                   // 跨行说明它不是正则，按普通字符处理
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) { i++; break; }
  }
  while (i < text.length && /[a-z]/i.test(text[i])) i++;
  return i;
}
// 模板字面量：跳到收尾的 ` 之后；${…} 里的引号与嵌套模板递归跳过
function skipTemplate(text, start) {
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '`') return i + 1;
    if (c === '$' && text[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < text.length && depth) {
        const d = text[i];
        if (d === '"' || d === "'") { i = skipString(text, i); continue; }
        if (d === '`') { i = skipTemplate(text, i); continue; }
        if (d === '{') depth++;
        else if (d === '}') depth--;
        i++;
      }
      continue;
    }
    i++;
  }
  return i;
}
// 注释替换成等长空白（保留换行，行号不变）：注释里提到的接口不算使用。
// 逐字符扫描并跟踪字符串 / 模板 / 正则状态：字符串里的 //（如分隔符、URL）不是注释，不能把它后面的真实调用一起抹掉。
function maskJsComments(text) {
  let out = '', i = 0, last = '';
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      let end = text.indexOf('\n', i);
      if (end < 0) end = text.length;
      out += ' '.repeat(end - i); i = end; continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      let end = text.indexOf('*/', i + 2);
      end = end < 0 ? text.length : end + 2;
      out += blank(text.slice(i, end)); last = ' '; i = end; continue;
    }
    if (c === '"' || c === "'") {
      // 普通字符串不能跨行：找不到同一行的收尾引号就当它不是字符串（误判正则时才发生），影响不超出本行
      let end = i + 1;
      while (end < text.length && text[end] !== c && text[end] !== '\n') { if (text[end] === '\\') end++; end++; }
      end = text[end] === c ? end + 1 : i + 1;
      out += text.slice(i, end); last = text[end - 1]; i = end; continue;
    }
    if (c === '`') { const end = skipTemplate(text, i); out += text.slice(i, end); last = '`'; i = end; continue; }
    if (c === '/') {
      const word = /([A-Za-z_$][\w$]*)\s*$/.exec(out.slice(Math.max(0, out.length - 12)));
      if (last === '' || '([{,;=:!&|?+-*%^~<>'.includes(last) || (word && REGEX_KEYWORDS.has(word[1]))) {
        const end = skipRegex(text, i); out += text.slice(i, end); last = '/'; i = end; continue;
      }
    }
    if (!/\s/.test(c)) last = c;
    out += c; i++;
  }
  return out;
}
const maskComments = file => file.endsWith('.js') ? maskJsComments(read(file)) : read(file);
const masked = new Map(codeFiles.map(file => [file, maskComments(file)]));

function scan(detectors, source = masked) {
  const usages = [];
  for (const [file, text] of source) {
    for (const detector of detectors) {
      for (const match of text.matchAll(new RegExp(detector.pattern.source, 'g'))) {
        usages.push({ api: detector.name ? detector.name(match) : detector.api, file: mpRel(file), line: lineOf(text, match.index) });
      }
    }
  }
  return usages.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

// files 条目：glob，或相对 miniprogram/ 的路径 / 目录前缀
function matcher(pattern) {
  if (!/[*?]/.test(pattern)) return file => file === pattern || file.startsWith(pattern.replace(/\/$/, '') + '/');
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*' && pattern[i + 2] === '/') { source += '(?:.*/)?'; i += 2; }
    else if (c === '*' && pattern[i + 1] === '*') { source += '.*'; i++; }
    else if (c === '*') source += '[^/]*';
    else if (c === '?') source += '[^/]';
    else source += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const re = new RegExp('^' + source + '$');
  return file => re.test(file);
}

// ---------------------------------------------------------------- a) 隐私接口声明
const PRIVACY_API_NAMES = [
  // 定位类隐私接口与 LOCATION_KEYS 对应，调用处同样必须在 privacy-apis.json 里声明
  'getFuzzyLocation', 'onLocationChange', 'startLocationUpdate', 'startLocationUpdateBackground', 'choosePoi',
  'chooseMedia', 'chooseImage', 'getRecorderManager', 'startRecord', 'authorize', 'getSetting', 'openSetting',
  'openBluetoothAdapter', 'closeBluetoothAdapter', 'startBluetoothDevicesDiscovery', 'stopBluetoothDevicesDiscovery',
  'onBluetoothDeviceFound', 'offBluetoothDeviceFound', 'createBLEConnection', 'closeBLEConnection',
  'getBLEDeviceServices', 'getBLEDeviceCharacteristics', 'notifyBLECharacteristicValueChange',
  'onBLECharacteristicValueChange', 'offBLECharacteristicValueChange', 'onBLEConnectionStateChange', 'offBLEConnectionStateChange',
  'setClipboardData', 'getClipboardData', 'chooseLocation', 'getLocation', 'saveImageToPhotosAlbum',
  'requestSubscribeMessage', 'login', 'getUserProfile', 'getUserInfo'
];
const PRIVACY_DETECTORS = [
  ...PRIVACY_API_NAMES.map(name => ({ api: 'wx.' + name, pattern: new RegExp('\\bwx\\.' + name + '(?![\\w$])') })),
  { api: 'requirePlugin', pattern: /\brequirePlugin\s*\(/ },
  { api: 'open-type="chooseAvatar"', pattern: /\bopen-type\s*=\s*["']chooseAvatar["']/ },
  { api: 'open-type="getPhoneNumber"', pattern: /\bopen-type\s*=\s*["']getPhoneNumber["']/ },
  // 只认字符串字面量：scope.plotId / scope.seasonId 是业务范围对象的属性，不是微信授权范围
  { api: 'scope.*', pattern: /(['"])scope\.([A-Za-z]+)\1/, name: match => 'scope.' + match[2] }
];
// 动态调用 wx[expr](…)：被调用的接口名在运行时才确定，只能按同一文件里出现的接口名字符串归因。
// 只认「动态调用」（wx[…] 后面直接跟括号）：wx[name] = … / typeof wx[name] 是打补丁与探测，不是调用，
// 这样 utils/auth.js 里 { name: 'login' } 的云函数名、被它包一层的 chooseMedia 等都不会被误算成使用。
const DYNAMIC_WX_CALL = /\bwx\[[^\]\n]+\]\s*\(/;
// 一个文件里带引号的隐私接口名，仅当该文件同时含动态调用 wx[…] ( 时才算使用
function dynamicCallUsages(source) {
  const usages = [];
  for (const [file, text] of source) {
    if (!DYNAMIC_WX_CALL.test(text)) continue;
    for (const name of PRIVACY_API_NAMES) {
      for (const match of text.matchAll(new RegExp("(['\"])(" + name + ")\\1", 'g'))) usages.push({ api: 'wx.' + name, file: mpRel(file), line: lineOf(text, match.index) });
    }
  }
  return usages;
}
const privacyDeclaration = readJson(path.join(REPO, 'docs/platform/privacy-apis.json'));
const privacyUsages = (source = masked) => [...scan(PRIVACY_DETECTORS, source), ...dynamicCallUsages(source)];

// 每处使用都必须有声明，且声明的 files 覆盖到这个文件
function undeclaredUsages(usages, declaration = privacyDeclaration) {
  const problems = [];
  for (const usage of usages) {
    const entries = declaration.apis.filter(entry => entry.api === usage.api);
    if (!entries.length) problems.push(`${where(usage)} 用了 ${usage.api}，但 docs/platform/privacy-apis.json 没有声明`);
    else if (!entries.some(entry => entry.files.some(pattern => matcher(pattern)(usage.file)))) problems.push(`${where(usage)} 用了 ${usage.api}，但不在任何声明的 files 里（允许：${entries.flatMap(entry => entry.files).join('、')}）`);
  }
  return problems;
}

test('privacy: every privacy-sensitive API usage in live code is declared and allowed in that file', () => {
  assert.ok(Array.isArray(privacyDeclaration.apis), 'docs/platform/privacy-apis.json 必须有 apis 数组');
  privacyDeclaration.apis.forEach(entry => {
    assert.ok(typeof entry.api === 'string' && entry.api, 'privacy-apis.json 条目缺 api：' + JSON.stringify(entry));
    assert.ok(typeof entry.purpose === 'string' && /[\u4e00-\u9fff]/.test(entry.purpose), entry.api + ' 的 purpose 必须是中文用途');
    assert.ok(typeof entry.guide === 'string' && entry.guide, entry.api + ' 缺 guide（应出现在平台隐私指引的哪里）');
    assert.ok(Array.isArray(entry.files) && entry.files.length, entry.api + ' 缺 files');
  });
  const usages = privacyUsages();
  assert.ok(usages.length > 0, '扫描不到任何隐私接口使用，检测器可能失效');
  assert.deepEqual(undeclaredUsages(usages), [], '隐私接口使用未被声明覆盖：\n  ' + undeclaredUsages(usages).join('\n  '));
});

test('privacy: a privacy API reached through a dynamic wx[name](…) call is still attributed to that file', () => {
  const file = path.join(MP, 'utils/zz-dynamic.js');
  const probe = text => undeclaredUsages(privacyUsages(new Map([[file, text]])));
  // 对照：同样一行，没有动态调用时不归因（接口名字符串本身不是使用）
  assert.deepEqual(probe("const name = 'saveImageToPhotosAlbum';\n"), []);
  const problems = probe("function save(name) { wx[name]({ filePath }); }\nsave('saveImageToPhotosAlbum');\n");
  assert.equal(problems.length, 1, 'wx[name] 调用 + 接口名字符串应被算作使用：' + JSON.stringify(problems));
  assert.match(problems[0], /^utils\/zz-dynamic\.js:2 用了 wx\.saveImageToPhotosAlbum/);
  // 真实仓库：utils/home-weather.js 用 wx[method](…) 调 getLocation / chooseLocation，必须被归因到这个文件
  const dynamic = dynamicCallUsages(masked);
  assert.deepEqual(dynamic.filter(usage => /Location$/.test(usage.api)).map(usage => where(usage) + " " + usage.api).sort(), ["utils/home-weather.js:15 wx.getLocation", "utils/home-weather.js:97 wx.getLocation", "utils/home-weather.js:98 wx.getLocation", "utils/home-weather.js:115 wx.chooseLocation"].sort(), "动态调用检测器应命中 utils/home-weather.js 里的接口名");
  // 探测 / 打补丁不是调用：utils/auth.js 的写法不应产生使用
  assert.deepEqual(probe("['chooseMedia', 'getLocation'].forEach(name => {\n  if (typeof wx[name] !== 'function') return;\n  wx[name] = options => original(options);\n});\n"), []);
});

test('privacy: the declaration list has no stale entries', () => {
  const usages = privacyUsages();
  const stale = privacyDeclaration.apis.filter(entry => !usages.some(usage => usage.api === entry.api && entry.files.some(pattern => matcher(pattern)(usage.file))));
  assert.deepEqual(stale.map(entry => entry.api), [], 'privacy-apis.json 里已无真实使用的声明（api 不在检测器清单里同样算过期）：' + stale.map(entry => entry.api).join('、'));
});

test('privacy: comment masking tracks string, template and regex literals, so // inside them cannot hide a call', () => {
  const file = path.join(MP, 'utils/zz-mask.js');
  const probe = source => undeclaredUsages(scan(PRIVACY_DETECTORS, new Map([[file, maskJsComments(source)]])));
  const cases = [
    "const delimiter = '//'; wx.chooseMedia({});",                      // 字符串里的 // 不是注释
    "const url = 'https://example.invalid/x'; wx.setClipboardData({ data: url });",
    'const tpl = `a//b${x}c`; wx.getLocation();',                       // 模板字面量
    "const re = /[\"']/g; wx.saveImageToPhotosAlbum({});",               // 正则里的引号不能吞掉后面的调用
    "const re = /\\/\\//g; wx.chooseImage({});",                        // 正则里的 // 不是注释
    "const q = \"it's\"; wx.getClipboardData({});",                      // 撇号在双引号字符串里
    "const a = b / c / d; wx.login({});"                                // 除法
  ];
  for (const source of cases) {
    const found = probe(source + '\n');
    assert.ok(found.length >= 1, '同一行前面的字面量把真实调用藏掉了：' + JSON.stringify(source));
    assert.ok(found.every(problem => problem.startsWith('utils/zz-mask.js:1 用了 ')), JSON.stringify(source) + ' → ' + JSON.stringify(found));
  }
  // 真注释仍然被抹掉，且行号不变
  const silent = probe("// wx.chooseMedia({})\n/* wx.getLocation() */\nconst next = 1; // wx.login()\n");
  assert.deepEqual(silent, [], '注释里提到的接口不算使用：' + JSON.stringify(silent));
});

// ---------------------------------------------------------------- b) 定位声明
const LOCATION_KEYS = {
  'wx.getLocation': 'getLocation', 'wx.chooseLocation': 'chooseLocation', 'wx.onLocationChange': 'onLocationChange',
  'wx.startLocationUpdate': 'startLocationUpdate', 'wx.startLocationUpdateBackground': 'startLocationUpdateBackground',
  'wx.choosePoi': 'choosePoi', 'wx.getFuzzyLocation': 'getFuzzyLocation'
};
const app = readJson(path.join(MP, 'app.json'));

test('location: requiredPrivateInfos equals the location capabilities the code actually uses', () => {
  // 与隐私扫描同一口径：wx['getFuzzyLocation']({...}) 这类动态调用也要算作使用
  const direct = scan(Object.keys(LOCATION_KEYS).map(api => ({ api, pattern: new RegExp('\\b' + api + '(?![\\w$])') })));
  const dynamic = privacyUsages().filter(usage => LOCATION_KEYS[usage.api]);
  const used = [...direct, ...dynamic.filter(usage => !direct.some(item => item.file === usage.file && item.api === usage.api))];
  const required = new Set(used.map(usage => LOCATION_KEYS[usage.api]));
  const declared = new Set(app.requiredPrivateInfos || []);
  const missing = [...required].filter(key => !declared.has(key)).map(key => `${key}（代码在用：${used.filter(usage => LOCATION_KEYS[usage.api] === key).map(where).join('、')}）`);
  const stale = [...declared].filter(key => !required.has(key));
  assert.deepEqual(missing, [], 'app.json requiredPrivateInfos 缺少代码已使用的定位能力：' + missing.join('；'));
  assert.deepEqual(stale, [], 'app.json requiredPrivateInfos 有代码未使用的过期条目：' + stale.join('、'));
  if (used.length) {
    const desc = app.permission && app.permission['scope.userLocation'] && app.permission['scope.userLocation'].desc;
    assert.ok(typeof desc === 'string' && desc, `app.json 缺 permission.scope.userLocation.desc，但代码在用定位：${used.map(where).join('、')}`);
  }
});

// ---------------------------------------------------------------- c) 页面跳转
const NAV_METHODS = ['navigateTo', 'redirectTo', 'reLaunch', 'switchTab'];
const subpackages = app.subpackages || app.subPackages || [];
const pages = new Set((app.pages || []).concat(subpackages.flatMap(pkg => (pkg.pages || []).map(page => String(pkg.root || '').replace(/^\/+|\/+$/g, '') + '/' + page))));
const tabPages = new Set((app.tabBar && app.tabBar.list || []).map(item => item.pagePath));

function skipString(text, start) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length && text[i] !== quote) { if (text[i] === '\\') i++; i++; }
  return i + 1;
}
// 模板字面量拆项：`a${x}b` → ['a', 'x', 'b']（奇数位是插值表达式）；不是一个完整模板时返回 null
function templateParts(expr) {
  if (expr[0] !== '`') return null;
  const parts = [];
  let staticText = '';
  for (let i = 1; i < expr.length; i++) {
    const c = expr[i];
    if (c === '\\') { staticText += expr.slice(i, i + 2); i++; continue; }
    if (c === '`') { parts.push(staticText); return i === expr.length - 1 ? parts : null; }
    if (c === '$' && expr[i + 1] === '{') {
      let depth = 1, end = i + 2;
      for (; end < expr.length && depth; end++) {
        const d = expr[end];
        if (d === '"' || d === "'" || d === '`') { end = skipString(expr, end) - 1; continue; }
        if (d === '{') depth++;
        else if (d === '}') depth--;
      }
      if (depth) return null;
      parts.push(staticText, expr.slice(i + 2, end - 1));
      staticText = ''; i = end - 1; continue;
    }
    staticText += c;
  }
  return null;
}
// 顶层按 + 拆项（跳过字符串与括号）
function concatParts(expr) {
  const parts = [];
  let depth = 0, start = 0, i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(expr, i); continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === '+' && depth === 0 && expr[i + 1] !== '+' && expr[i - 1] !== '+') { parts.push(expr.slice(start, i).trim()); start = i + 1; }
    i++;
  }
  parts.push(expr.slice(start).trim());
  return parts.filter(Boolean);
}
// 顶层三元 cond ? a : b → [cond, a, b]
function ternary(expr) {
  let depth = 0, i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(expr, i); continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === '?' && depth === 0 && expr[i + 1] !== '.' && expr[i + 1] !== '?') {
      let j = i + 1;
      for (; j < expr.length; j++) {
        const d = expr[j];
        if (d === '"' || d === "'" || d === '`') { j = skipString(expr, j) - 1; continue; }
        if ('([{'.includes(d)) depth++;
        else if (')]}'.includes(d)) depth--;
        else if (d === ':' && depth === 0) return [expr.slice(0, i).trim(), expr.slice(i + 1, j).trim(), expr.slice(j + 1).trim()];
      }
      return null;
    }
    i++;
  }
  return null;
}
function objectLiteral(text) {
  const body = /^\{([\s\S]*)\}$/.exec(text);
  if (!body) return null;
  const table = {};
  for (const match of body[1].matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*|'[^']*'|"[^"]*")\s*:\s*(['"])([^'"]*)\2/g)) table[match[1].replace(/^['"]|['"]$/g, '')] = match[3];
  return table;
}
// 静态求值：返回 { values, uncertain }。values 是 url 候选，确定不了的部分记为 *（动态目标）；
// uncertain 表示候选来自运行时才能判断的分支；能静态确定的每个候选都必须是已注册页面。
const UNKNOWN = { values: ['*'], uncertain: false };
const certain = values => ({ values: [...new Set(values)], uncertain: false });
function evaluate(expr, ctx) {
  expr = expr.trim();
  if (ctx.depth > 6) return { ...UNKNOWN, uncertain: true };
  if (expr.startsWith('(') && expr.endsWith(')') && skipString(expr, 0) >= expr.length - 1 && !expr.includes('\n')) return evaluate(expr.slice(1, -1), ctx);
  const literal = /^(['"])(.*)\1$/s.exec(expr);
  if (literal) return certain([literal[2]]);
  // 模板字面量：保留静态片段，每个插值能静态求出唯一值就代入，否则记为 *（动态片段，按通配符校验）
  const template = templateParts(expr);
  if (template) {
    let url = '', uncertain = false;
    template.forEach((part, index) => {
      if (index % 2 === 0) { url += part; return; }
      const result = evaluate(part, { ...ctx, depth: ctx.depth + 1 });
      const known = !result.uncertain && result.values.length === 1 && !result.values[0].includes('*');
      if (!known) uncertain = true;
      url += known ? result.values[0] : '*';
    });
    return { values: [url], uncertain };
  }
  const branch = ternary(expr);
  if (branch) {
    // X === '字面量' ? a : b 且 X 的取值已知：逐个取值选分支，并把 X 绑定后继续求值
    const compare = /^([A-Za-z_$][\w$]*)\s*(===|!==|==|!=)\s*(['"])([^'"]*)\3$/.exec(branch[0]);
    const left = compare && resolve(compare[1], ctx);
    if (left && left.values.length && !left.values.includes('*')) {
      const values = new Set();
      let uncertain = false;
      for (const value of left.values) {
        const taken = (value === compare[4]) === (compare[2] === '===' || compare[2] === '==');
        const result = evaluate(taken ? branch[1] : branch[2], { ...ctx, bindings: new Map(ctx.bindings).set(compare[1], value), depth: ctx.depth + 1 });
        if (result.uncertain) uncertain = true;
        result.values.forEach(item => values.add(item));
      }
      return { values: [...values].filter(Boolean), uncertain };
    }
    const yes = evaluate(branch[1], { ...ctx, depth: ctx.depth + 1 });
    const no = evaluate(branch[2], { ...ctx, depth: ctx.depth + 1 });
    return { values: [...new Set([...yes.values, ...no.values])].filter(Boolean), uncertain: true };
  }
  const parts = concatParts(expr);
  if (parts.length > 1) {
    // 同一个子表达式出现多次（'/pages/' + r + '/' + r）必须取同一个值，不做笛卡尔积
    const choices = new Map();
    for (const part of parts) if (!choices.has(part)) choices.set(part, evaluate(part, ctx));
    const varying = [...choices].filter(([, result]) => result.values.length > 1);
    const total = varying.reduce((count, [, result]) => count * result.values.length, 1);
    if (total > 200) return { ...UNKNOWN, uncertain: true };
    const out = [];
    for (let pick = 0; pick < total; pick++) {
      let rest = pick;
      const selected = new Map(varying.map(([part, result]) => { const value = result.values[rest % result.values.length]; rest = Math.floor(rest / result.values.length); return [part, value]; }));
      let url = '';
      for (const part of parts) {
        // 查询串开始后页面路径已确定，后面的动态参数不影响目标页
        if (url.includes('?')) break;
        url += choices.get(part).values.length > 1 ? selected.get(part) : choices.get(part).values[0];
      }
      out.push(url);
    }
    return { values: [...new Set(out)], uncertain: [...choices.values()].some(result => result.uncertain) };
  }
  return resolve(expr, ctx);
}
// 标识符 / 对象取值：先看分支绑定，再取调用点之前最近的一行字面量定义
function resolve(expr, ctx) {
  const member = /^([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*)|\[(.*)\])?$/.exec(expr);
  if (!member) return { ...UNKNOWN, uncertain: true };
  if (!member[0].includes('.') && !member[0].includes('[')) {
    if (ctx.bindings.has(member[1])) return certain([ctx.bindings.get(member[1])]);
  }
  const definition = [...ctx.text.slice(0, ctx.from).matchAll(new RegExp('(?:const|let|var)\\s+' + member[1] + '\\s*=\\s*([^\\n]*)', 'g'))].pop();
  if (!definition) return UNKNOWN;
  const rhs = definition[1].trim().replace(/;$/, '');
  if (member[0] !== member[1]) {
    // routes[kind] / routes.cost：同文件里的字面量对象，展开全部取值
    const table = /^\{.*\}$/.test(rhs) ? objectLiteral(rhs) : null;
    if (!table) return UNKNOWN;
    if (member[2] !== undefined) return member[2] in table ? certain([table[member[2]]]) : UNKNOWN;
    return certain(Object.values(table));
  }
  return evaluate(rhs, { ...ctx, depth: ctx.depth + 1 });
}

// 页面路径：去掉查询串与开头的 /；相对路径按调用文件所在目录解析
function normalise(url, file) {
  const clean = url.split('?')[0].split('#')[0];
  if (/^[a-z]+:/i.test(clean) && !clean.startsWith('pages/')) return null;
  return clean.startsWith('/') ? clean.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(file), clean));
}
function navigationUsages(source = masked) {
  const out = [];
  for (const [file, text] of source) {
    const rel = mpRel(file);
    if (file.endsWith('.wxml')) {
      for (const match of text.matchAll(/<navigator\b[^>]*\burl\s*=\s*"([^"{}]*)"/g)) out.push({ method: 'navigator', urls: [match[1]], expr: match[1], file: rel, line: lineOf(text, match.index) });
      continue;
    }
    for (const match of text.matchAll(new RegExp('\\bwx\\.(' + NAV_METHODS.join('|') + ')\\s*\\(', 'g'))) {
      let i = match.index + match[0].length, depth = 1, arg = '';
      while (i < text.length && depth) {
        const c = text[i];
        if (c === '"' || c === "'" || c === '`') { const end = skipString(text, i); arg += text.slice(i, end); i = end; continue; }
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') { depth--; if (!depth) break; }
        arg += c; i++;
      }
      const usage = { method: match[1], file: rel, line: lineOf(text, match.index) };
      // url: <表达式>，或 ES6 简写 { url }
      const key = /(?:^|[{,\s])url\b\s*(:\s*)?/.exec(arg);
      if (!key) { out.push({ ...usage, urls: [], expr: '', note: '调用参数里没有 url' }); continue; }
      let j = key.index + key[0].length, expr = key[0].includes(':') ? '' : 'url', level = 0;
      while (j < arg.length) {
        const c = arg[j];
        if (c === '"' || c === "'" || c === '`') { const end = skipString(arg, j); expr += arg.slice(j, end); j = end; continue; }
        if (c === '(' || c === '[' || c === '{') level++;
        else if (c === ')' || c === ']' || c === '}') { if (level === 0) break; level--; }
        else if (c === ',' && level === 0) break;
        expr += c; j++;
      }
      const result = evaluate(expr, { text, from: match.index, bindings: new Map(), depth: 0 });
      out.push({ ...usage, urls: result.values, uncertain: result.uncertain, expr: expr.trim() });
    }
  }
  return out;
}
const patternOf = url => new RegExp('^' + url.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');
// 带通配符（模板插值 / 动态片段）的目标：同时给出原始表达式与归一化后的候选
const label = usage => usage.expr.includes('*') || usage.urls.some(url => url.includes('*')) ? `${usage.expr}（${usage.urls.join(' / ')}）` : usage.urls.join(' / ');

function checkTargets(methods, registered, what, source = masked) {
  const problems = [];
  for (const usage of navigationUsages(source).filter(item => methods.includes(item.method))) {
    if (usage.note) { problems.push(`${where(usage)} ${usage.method} 调用参数里没有 url`); continue; }
    if (!usage.urls.length) continue;
    const resolved = usage.urls.map(url => ({ url, page: normalise(url, usage.file) }));
    const checkable = resolved.filter(item => item.page && (!item.page.includes('*') || item.page.startsWith('pages/')));
    // 候选来自运行时才判断的分支时，每个能静态确定的候选都必须是已注册页面：
    // 只要求「至少一个合法」会放过 flag ? 'mine' : 'gone' 这种一半分支必白屏的写法
    const failing = checkable.filter(item => !matches(item, registered));
    for (const item of failing) problems.push(`${where(usage)} ${usage.method} 指向${what}：${label(usage)}`);
  }
  return problems;
}
// 带通配符的目标只按静态片段校验；完全动态（没有 pages/ 片段）的放过
function matches(item, registered) {
  if (item.page.includes('*')) return item.page.startsWith('pages/') && [...registered].some(page => patternOf(item.page).test(page));
  return registered.has(item.page);
}

test('navigation: every navigateTo / redirectTo / reLaunch / navigator target is a page registered in app.json', t => {
  const problems = checkTargets(['navigateTo', 'redirectTo', 'reLaunch', 'navigator'], pages, '未注册页面');
  t.diagnostic('动态跳转目标（只能按静态片段校验）：' + navigationUsages().filter(usage => usage.method !== 'switchTab' && usage.expr.includes('*')).map(usage => `${where(usage)} ${usage.expr}`).join('；'));
  assert.deepEqual(problems, [], '跳转目标未在 app.json pages 注册：\n  ' + problems.join('\n  '));
});

test('navigation: switchTab targets are tabBar pages', () => {
  const problems = checkTargets(['switchTab'], tabPages, '非 tabBar 页面');
  assert.deepEqual(problems, [], 'switchTab 目标必须在 app.json tabBar.list 里：\n  ' + problems.join('\n  '));
});

test('navigation: a template-literal url keeps its static parts, so an unregistered directory cannot hide behind ${…}', () => {
  const file = path.join(MP, 'pages/mine/mine.js');
  const line = maskJsComments(read(file)).split('\n').length + 1;       // 注入行的行号
  const inject = extra => new Map([...masked, [file, maskJsComments(read(file)) + '\n' + extra + '\n']]);
  // 对照：动态片段落在已注册的目录里（pages/<dir>/* 至少命中一个已注册页面）不算问题
  assert.deepEqual(checkTargets(['navigateTo'], pages, '未注册页面', inject("wx.navigateTo({ url: `/pages/${kind}-edit/${kind}-edit` });")), [], '已注册目录下的模板目标不应报错');
  // pages/gone/ 下没有任何已注册页面：以前整个 url 塌缩成 *，按调用文件所在目录解析后反而命中 mine 自己
  const problems = checkTargets(['navigateTo'], pages, '未注册页面', inject("wx.navigateTo({ url: `/pages/gone/${id}` });"));
  assert.equal(problems.length, 1, '未注册目录下的模板目标应报错：' + JSON.stringify(problems));
  assert.equal(problems[0], `pages/mine/mine.js:${line} navigateTo 指向未注册页面：\`/pages/gone/\${id}\`（/pages/gone/*）`);
});

test('navigation: every page path literal in live code names a registered page', () => {
  const problems = [];
  for (const [file, text] of masked) {
    // 不带开头 / 的 'pages/x/x' 是页面 route 字符串（app.json pages 的写法），同样必须已注册
    for (const match of text.matchAll(/['"`](\/?)((?:pages|subpackages)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,2})(?=[\s'"`?#]|$)/g)) {
      const page = match[2]; if (!pages.has(page)) problems.push(`${mpRel(file)}:${lineOf(text, match.index)} 页面路径字面量未注册：${page}`);
    }
  }
  assert.deepEqual(problems, [], '代码里写死的页面路径必须在 app.json pages 里：\n  ' + problems.join('\n  '));
});

// ---------------------------------------------------------------- d) 包体预算
// 与 scripts/regression.js packIgnored 相同的规则：先看 include 再看 ignore
function measurePackage(root = REPO) {
  const project = readJson(path.join(root, 'project.config.json'));
  const miniApp = readJson(path.join(root, 'miniprogram', 'app.json'));
  const subpackageRoots = (miniApp.subpackages || miniApp.subPackages || []).map(pkg => String(pkg.root || '').replace(/^\/+|\/+$/g, '')).filter(Boolean);
  const base = path.join(root, String(project.miniprogramRoot || 'miniprogram/').replace(/\/+$/, ''));
  const hits = (file, list) => (list || []).some(rule => {
    const value = String(rule.value || '').replace(/^\/+|\/+$/g, '');
    if (rule.type === 'folder') return file === value || file.startsWith(value + '/');
    if (rule.type === 'file') return file === value;
    if (rule.type === 'suffix') return file.endsWith(value);
    if (rule.type === 'prefix') return file.startsWith(value);
    if (rule.type === 'regexp') return new RegExp(value).test(file);
    throw new Error('未知打包规则: ' + rule.type);
  });
  const pack = project.packOptions || {};
  return walk(base)
    .map(file => slash(path.relative(base, file)))
    .filter(file => !subpackageRoots.some(sub => file === sub || file.startsWith(sub + '/')))
    .filter(file => !file.split('/').includes('node_modules'))
    .map(file => ({ file: slash(path.relative(root, path.join(base, file))), bytes: fs.statSync(path.join(base, file)).size, packed: hits(file, pack.include) || !hits(file, pack.ignore) }));
}

// 两条线各自独立判断：源码树总量（历史比例）与 二进制资源 + 代码折算余量（不依赖比例）
function packageBudget(files) {
  const packed = files.filter(file => file.packed);
  const bytes = packed.reduce((sum, file) => sum + file.bytes, 0);
  const binaryBytes = packed.filter(file => BINARY_EXT.test(file.file)).reduce((sum, file) => sum + file.bytes, 0);
  const codeBytes = bytes - binaryBytes;
  const largest = packed.slice().sort((a, b) => b.bytes - a.bytes).slice(0, 5).map(file => `${file.file} ${file.bytes}`).join('，');
  const detail = `主包源码树实测 ${bytes} 字节（${packed.length} 个文件）；最大的 5 个：${largest}。参考：0.16.13 上传包 ${UPLOAD_BYTES_AT_0_16_13} 字节（约为源码树的 0.878）。`;
  const binaryDetail = `二进制资源实测 ${binaryBytes} 字节 + 代码折算余量 ${CODE_ALLOWANCE_BYTES} 字节 = ${binaryBytes + CODE_ALLOWANCE_BYTES} 字节，上限 ${WECHAT_MAIN_PACKAGE_LIMIT} 字节（二进制资源最多 ${WECHAT_MAIN_PACKAGE_LIMIT - CODE_ALLOWANCE_BYTES} 字节）；源码树里非二进制 ${codeBytes} 字节。`;
  const problems = [];
  if (bytes > PACKAGE_HARD_BYTES) problems.push(`包体超过硬线 ${PACKAGE_HARD_BYTES} 字节。${detail}`);
  else if (bytes > PACKAGE_WARNING_BYTES) problems.push(`包体超过警戒线 ${PACKAGE_WARNING_BYTES} 字节，接近微信主包上限。${detail}`);
  if (binaryBytes + CODE_ALLOWANCE_BYTES > WECHAT_MAIN_PACKAGE_LIMIT) problems.push(`二进制资源超出主包余量：${binaryDetail}`);
  return { bytes, codeBytes, binaryBytes, problems };
}

test('location: a dynamic wx[...] call to a location API still requires its declaration', () => {
  const direct = scan(Object.keys(LOCATION_KEYS).map(api => ({ api, pattern: new RegExp('\\b' + api + '(?![\\w$])') })));
  const fixture = new Map([['utils/zz-dynamic-locate.js', "const api = 'getFuzzyLocation'; wx[api]({});"]]);
  const used = [...direct, ...privacyUsages(fixture).filter(usage => LOCATION_KEYS[usage.api])];
  assert.ok(used.some(usage => usage.api === 'wx.getFuzzyLocation' && /zz-dynamic-locate/.test(usage.file)), '动态调用的定位接口必须被识别为使用');
});

test('package size: fonts and other precompressed assets count toward the incompressible budget', () => {
  const budget = packageBudget([
    { file: 'miniprogram/assets/large.woff2', bytes: 2100000, packed: true },
    { file: 'miniprogram/app.js', bytes: 1000, packed: true },
  ]);
  assert.equal(budget.binaryBytes, 2100000);
  assert.ok(budget.problems.some(problem => /二进制资源超出主包余量/.test(problem)));
});

test('package size stays inside the upload budget after packOptions.ignore', () => {
  const files = measurePackage();
  assert.ok(files.some(file => !file.packed), 'project.config.json 的 packOptions.ignore 没有排除任何文件，规则可能失效');
  const budget = packageBudget(files);
  assert.deepEqual(budget.problems, [], '包体预算：\n  ' + budget.problems.join('\n  '));
  assert.ok(budget.binaryBytes > 0, '没量到任何二进制资源，BINARY_EXT 可能失效');
});

test('package size: an incompressible asset is bounded without relying on the historical source ratio', () => {
  // 一张 2.1 MB 的 PNG 加很小的 app.js：源码树总量在硬线以内（两条历史线都放得过），上传包却必然超过 2 MiB
  const budget = packageBudget([
    { file: 'miniprogram/assets/big.png', bytes: 2100000, packed: true },
    { file: 'miniprogram/app.js', bytes: 1000, packed: true },
    { file: 'miniprogram/tests/x.test.js', bytes: 5000000, packed: false }
  ]);
  assert.ok(budget.bytes <= PACKAGE_WARNING_BYTES, '反例的源码树总量应在警戒线以内，否则证明不了旧线的漏洞');
  assert.deepEqual(budget.problems, [`二进制资源超出主包余量：二进制资源实测 2100000 字节 + 代码折算余量 ${CODE_ALLOWANCE_BYTES} 字节 = ${2100000 + CODE_ALLOWANCE_BYTES} 字节，上限 ${WECHAT_MAIN_PACKAGE_LIMIT} 字节（二进制资源最多 ${WECHAT_MAIN_PACKAGE_LIMIT - CODE_ALLOWANCE_BYTES} 字节）；源码树里非二进制 1000 字节。`]);
  // 余量的推导：0.16.13 上传包减去当时的二进制资源，向上取整到 10 KB
  assert.equal(CODE_ALLOWANCE_BYTES, 1576960);
});

// ---------------------------------------------------------------- e) 回归配置里的路径是活的
// 把正则源码里的 (?:a|b) 交替展开成字面路径；含正则元字符的分支跳过
function expandAlternation(text) {
  const alternatives = [[]];
  for (let i = 0; i < text.length && alternatives.length <= 200; i++) {
    const c = text[i];
    if (c === '(') {
      let j = i + 1, depth = 1;
      for (; j < text.length && depth; j++) { if (text[j] === '(') depth++; else if (text[j] === ')') depth--; }
      alternatives[alternatives.length - 1].push(expandAlternation(text.slice(i + 1, j - 1).replace(/^\?:/, '')));
      i = j - 1;
    } else if (c === '|') alternatives.push([]);
    else alternatives[alternatives.length - 1].push([c]);
  }
  return alternatives.map(items => items.reduce((out, values) => out.flatMap(prefix => values.map(value => prefix + value)), ['']));
}
// Tool-owned scratch is not a configuration source and may disappear concurrently.
// Exclude before recursion rather than swallowing missing real application paths.
const configFiles = (root = REPO) => walk(root, [], new Set(['.git', 'node_modules', '.claude', '.agri', '.runtime', 'tmp', 'output']))
  .map(file => slash(path.relative(root, file)));

test('regression-config scan ignores tool scratch before recursion but keeps application inputs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-config-'));
  try {
    fs.mkdirSync(path.join(root, 'miniprogram/utils'), { recursive: true });
    fs.writeFileSync(path.join(root, 'miniprogram/utils/real.js'), 'source');
    fs.mkdirSync(path.join(root, '.claude/.cc-writes'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude/.cc-writes/ephemeral.js'), 'scratch');
    assert.deepEqual(configFiles(root), ['miniprogram/utils/real.js']);
    fs.rmSync(path.join(root, '.claude'), { recursive: true });
    assert.deepEqual(configFiles(root), ['miniprogram/utils/real.js']);
    assert.throws(() => walk(path.join(root, 'missing-real-source')), /ENOENT/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('regression-config families only name pages and modules that exist', () => {
  const configPath = path.join(REPO, 'scripts/regression-config.js');
  const config = require(configPath);
  const files = configFiles();
  const problems = [];
  config.families.forEach(family => {
    const line = read(configPath).split('\n').findIndex(text => text.includes("{ id: '" + family.id + "'")) + 1;
    // 正则源码里的 \/ 是转义的斜杠，去掉后再读
    for (const match of family.match.source.split('\\').join('').matchAll(/(?:pages|utils|components|cloudfunctions)\/\(\?:([^)]*(?:\([^)]*\)[^)]*)*)\)/g)) {
      for (const name of expandAlternation(match[1]).flat()) {
        if (/[[\]^$+*?{}]/.test(name)) continue;
        const target = (match[0].startsWith('cloudfunctions') ? '' : 'miniprogram/') + match[0].slice(0, match[0].indexOf('/')) + '/' + name;
        if (!files.some(file => file.startsWith(target))) problems.push(`scripts/regression-config.js:${line} families[${family.id}] 引用了不存在的路径 ${target}（匹配不到任何文件）`);
      }
    }
  });
  assert.deepEqual(problems, [], '回归配置里的路径已过期：\n  ' + problems.join('\n  '));
});

// ---------------------------------------------------------------- f) / g) 脚本守卫
function runScript(root, script) {
  const result = spawnSync(process.execPath, [path.join(root, script)], { cwd: root, encoding: 'utf8', timeout: 120000 });
  return { status: result.status, output: (result.stdout || '') + (result.stderr || '') };
}
function copyTree(from, to, skip = () => false) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    if (entry.isDirectory()) copyTree(source, path.join(to, entry.name), skip);
    else if (!skip(source)) fs.copyFileSync(source, path.join(to, entry.name));
  }
}
// 临时副本：只带 check-miniprogram.js 运行所需的部分，用来证明守卫会咬人
function scaffold(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-platform-'));
  t.after(() => { assert.ok(root.startsWith(path.join(os.tmpdir(), 'mp-platform-'))); fs.rmSync(root, { recursive: true, force: true }); });
  copyTree(MP, path.join(root, 'miniprogram'), file => slash(path.relative(MP, file)).startsWith('tests/'));
  copyTree(path.join(REPO, 'cloudfunctions/advisorAgent/kb'), path.join(root, 'cloudfunctions/advisorAgent/kb'));
  copyTree(path.join(REPO, 'docs/cloud'), path.join(root, 'docs/cloud'));
  const sharedSync = require('../../scripts/check-shared-sync.js');
  for (const group of sharedSync.SHARED_GROUPS) {
    for (const rel of group.files) {
      if (rel.startsWith('miniprogram/')) continue;
      const dst = path.join(root, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(REPO, rel), dst);
    }
  }
  for (const fn of fs.readdirSync(path.join(REPO, 'cloudfunctions'))) {
    const cfg = path.join(REPO, 'cloudfunctions', fn, 'config.json');
    if (fs.existsSync(cfg)) {
      const dst = path.join(root, 'cloudfunctions', fn, 'config.json');
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(cfg, dst);
    }
  }
  for (const script of ['scripts/check-miniprogram.js', 'scripts/check-kb-sync.js', 'scripts/check-shared-sync.js']) {
    fs.mkdirSync(path.dirname(path.join(root, script)), { recursive: true });
    fs.copyFileSync(path.join(REPO, script), path.join(root, script));
  }
  return root;
}

test('check-miniprogram derives its component list from usingComponents and the components directory', t => {
  const expected = new Set(fs.readdirSync(path.join(MP, 'components')).filter(name => fs.statSync(path.join(MP, 'components', name)).isDirectory()).map(name => 'components/' + name + '/' + name));
  for (const page of app.pages) for (const target of Object.values(readJson(path.join(MP, page + '.json')).usingComponents || {})) if (!target.startsWith('plugin://')) expected.add(target.replace(/^\//, '').replace(/\.js$/, ''));
  const result = runScript(REPO, 'scripts/check-miniprogram.js');
  assert.equal(result.status, 0, 'check-miniprogram.js 应通过：\n' + result.output);
  const missing = [...expected].filter(component => !result.output.includes(component));
  assert.deepEqual(missing, [], 'check-miniprogram.js 的输出里没有这些组件，说明组件清单没有覆盖到它们：\n' + result.output);
  assert.ok(!/keypad \/ advisor-panel 组件/.test(result.output), '组件清单不应再写死为 keypad / advisor-panel');
});

test('check-miniprogram fails for an unreferenced component with an undeclared handler', t => {
  const root = scaffold(t);
  assert.equal(runScript(root, 'scripts/check-miniprogram.js').status, 0, '副本在改动前应通过');
  const dir = path.join(root, 'miniprogram/components/zz-probe');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'zz-probe.json'), '{"component":true}\n');
  fs.writeFileSync(path.join(dir, 'zz-probe.js'), "Component({ methods: {} });\n");
  fs.writeFileSync(path.join(dir, 'zz-probe.wxml'), '<view bindtap="missingHandler">x</view>\n');
  const result = runScript(root, 'scripts/check-miniprogram.js');
  assert.equal(result.status, 1, '未声明的组件事件处理函数应让 check-miniprogram.js 失败：\n' + result.output);
  assert.match(result.output, /components\/zz-probe\/zz-probe\.wxml 绑定了 missingHandler/);
});

test('check-kb-sync passes and requires the two kb directories to be identical', t => {
  const result = runScript(REPO, 'scripts/check-kb-sync.js');
  assert.equal(result.status, 0, 'kb 两份拷贝应一致：\n' + result.output);
  const root = scaffold(t);
  const only = path.join(root, 'cloudfunctions/advisorAgent/kb/orphan.js');
  fs.writeFileSync(only, 'module.exports = 1;\n');
  const failed = runScript(root, 'scripts/check-kb-sync.js');
  assert.equal(failed.status, 1, '只在一侧存在的 kb 文件应让 check-kb-sync.js 失败');
  assert.match(failed.output, /orphan\.js/);
});

// ---------------------------------------------------------------- h) 外部域名白名单
const domains = readJson(path.join(REPO, 'docs/platform/request-domains.json'));
const HOST_RE = /https?:\/\/[A-Za-z0-9.-]+/g;
function hostsIn(files, relativeTo) {
  const found = new Map();
  for (const file of files) {
    const text = read(file);
    for (const match of text.matchAll(HOST_RE)) {
      const host = match[0].replace(/^https?:\/\//, '').toLowerCase();
      if (!found.has(host)) found.set(host, []);
      found.get(host).push(slash(path.relative(relativeTo, file)) + ':' + lineOf(text, match.index));
    }
  }
  return found;
}
// 云函数侧只看会被部署的文件：deploy-records.js 打包时排除 node_modules 与 *.test.js（candidateFiles 与 zip -x 共用这条规则），
// 测试夹具里的 URL 不需要生产白名单条目
const deployRecords = require(path.join(REPO, 'scripts/deploy-records.js'));
// 一个云函数目录里会被部署的文件（相对函数目录）：清单先过 deploy-records.js 的 normalizeEntries（与 zip -x 同一条排除规则）
const deployedIn = (directory, name) => deployRecords.normalizeEntries(name, walk(directory).map(file => name + '/' + slash(path.relative(directory, file)))).files.sort();
const cloudCode = deployRecords.functionNames()
  .flatMap(name => deployedIn(path.join(REPO, 'cloudfunctions', name), name).map(file => path.join(REPO, 'cloudfunctions', name, file)))
  .filter(file => /\.(?:js|json)$/.test(file) && !file.endsWith('package-lock.json'));

test('request domains allowlist matches the hosts that appear in code', () => {
  for (const key of ['miniprogram', 'cloudfunctions']) assert.ok(Array.isArray(domains[key]), 'docs/platform/request-domains.json 缺 ' + key + ' 数组');
  // 小程序侧只看源码文件：SVG 里的 xmlns 命名空间与 README 里的说明不是请求
  const problems = requestDomainProblems({ miniprogram: [codeFiles, MP], cloudfunctions: [cloudCode, REPO] }, domains);
  assert.deepEqual(problems, [], '外部域名与白名单不一致：\n  ' + problems.join('\n  '));
});

function requestDomainProblems(sides, allowlist) {
  const problems = [];
  for (const [key, [files, relativeTo]] of Object.entries(sides)) {
    const found = hostsIn(files, relativeTo);
    for (const [host, places] of found) if (!allowlist[key].includes(host)) problems.push(`${key} 代码访问了未登记的主机 ${host}（${places.slice(0, 3).join('、')}）`);
    for (const host of allowlist[key]) if (!found.has(host)) problems.push(`docs/platform/request-domains.json ${key} 里的 ${host} 已不在代码中出现`);
  }
  return problems;
}

test('request domains: the cloud side only scans files that deploy actually packs (no *.test.js, no node_modules)', t => {
  // 真实仓库：本文件用的清单必须与 deploy-records.js 自己的 candidateFiles（本地待部署清单）逐函数一致
  for (const name of deployRecords.functionNames()) assert.deepEqual(deployedIn(path.join(REPO, 'cloudfunctions', name), name), deployRecords.candidateFiles(name), name + ' 的部署清单与 candidateFiles 不一致');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-platform-hosts-'));
  t.after(() => { assert.ok(root.startsWith(path.join(os.tmpdir(), 'mp-platform-hosts-'))); fs.rmSync(root, { recursive: true, force: true }); });
  const dir = path.join(root, 'cloudfunctions/zzProbe');
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  const fixture = "const url = 'https://fixture.invalid/bad';\nmodule.exports = {};\n";
  // 白名单里只有真实代码的主机：夹具主机从未登记
  const allowlist = { miniprogram: [], cloudfunctions: ['api.deepseek.com'] };
  const scan = () => requestDomainProblems({ cloudfunctions: [deployedIn(dir, 'zzProbe').map(file => path.join(dir, file)), root] }, allowlist);
  write('index.js', "const url = 'https://api.deepseek.com/v1';\n");
  write('zzProbe.test.js', fixture);
  write('node_modules/dep/index.js', fixture);
  assert.deepEqual(scan(), [], '测试夹具与 node_modules 里的主机不应要求白名单条目：\n' + scan().join('\n'));
  write('index.js', "const url = 'https://fixture.invalid/bad';\nmodule.exports = {};\n");
  const problems = scan();
  assert.deepEqual(problems, ['cloudfunctions 代码访问了未登记的主机 fixture.invalid（cloudfunctions/zzProbe/index.js:1）', 'docs/platform/request-domains.json cloudfunctions 里的 api.deepseek.com 已不在代码中出现']);
});

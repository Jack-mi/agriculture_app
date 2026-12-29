#!/usr/bin/env node
// 小程序静态自检（无需开发者工具）：
//   1) app.json 里每个页面的 4 个文件都在
//   2) wxml 里 bind*/catch* 绑定的事件处理函数在页面 js 里存在
//   3) 页面/组件里用到的 store / stats / C / U / pref 上的方法确实存在
// 用法：node scripts/check-miniprogram.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'miniprogram');
const errors = [];
const warns = [];

function read(p) { return fs.readFileSync(p, 'utf8'); }

const app = JSON.parse(read(path.join(ROOT, 'app.json')));
const subpackages = app.subpackages || app.subPackages || [];
const pages = (app.pages || []).concat(subpackages.flatMap(pkg => (pkg.pages || []).map(page => String(pkg.root || '').replace(/^\/+|\/+$/g, '') + '/' + page)));
const modalSources = new Set(['app.js', 'utils/advisor-runtime.js', ...pages.map(page => page + '.js'), 'components/keypad/keypad.js', 'components/advisor-panel/advisor-panel.js']);
modalSources.forEach(relative => {
  const filename = path.join(ROOT, relative);
  if (!fs.existsSync(filename)) return;
  for (const match of read(filename).matchAll(/\b(confirmText|cancelText)\s*:\s*(['"])([^'"\r\n]*)\2/g)) {
    if (Array.from(match[3]).length > 4) errors.push(`${relative} ${match[1]} 超过原生4字符限制：${match[3]}`);
  }
});

// 1) 文件齐不齐
pages.forEach(rel => {
  ['js', 'json', 'wxml', 'wxss'].forEach(ext => {
    const f = path.join(ROOT, rel + '.' + ext);
    if (!fs.existsSync(f)) errors.push(`缺文件：${rel}.${ext}`);
  });
});
(app.tabBar && app.tabBar.list ? app.tabBar.list : []).forEach(t => {
  if (pages.indexOf(t.pagePath) < 0) errors.push(`tabBar 指向未注册页面：${t.pagePath}`);
  // Native tabBar icons must be bundled bitmaps, not the SVGs used inside pages.
  ['iconPath', 'selectedIconPath'].forEach(key => {
    const rel = t[key];
    if (typeof rel !== 'string' || !/\.png$/i.test(rel)) {
      errors.push(`tabBar ${t.text} 缺少本地 PNG 图标：${key}`);
      return;
    }
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) {
      errors.push(`tabBar 图标不存在：${rel}`);
      return;
    }
    const image = fs.readFileSync(file);
    if (image.length < 24 || !image.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) || image.length > 40 * 1024) {
      errors.push(`tabBar 图标须为有效 PNG 且不超过 40KB：${rel}`);
    }
  });
});

// 静态模块的方法表
const mem = {};
global.wx = { getStorageSync: k => mem[k], setStorageSync: (k, v) => { mem[k] = v; }, removeStorageSync: k => { delete mem[k]; } };
global.getApp = () => null;
function methodsOf(mod) {
  const out = new Set();
  (function walk(o, prefix, depth) {
    if (!o || typeof o !== 'object' || depth > 2) return;
    Object.keys(o).forEach(k => {
      const v = o[k];
      out.add(prefix + k);
      if (v && typeof v === 'object') walk(v, prefix + k + '.', depth + 1);
    });
  })(mod, '', 0);
  return out;
}
const MODS = {
  store: require(path.join(ROOT, 'utils/store.js')),
  stats: require(path.join(ROOT, 'utils/stats.js')),
  C: require(path.join(ROOT, 'utils/const.js')),
  U: require(path.join(ROOT, 'utils/util.js')),
  K: require(path.join(ROOT, 'utils/keypad.js')),
  pref: require(path.join(ROOT, 'utils/pref.js'))
};
const TABLES = {};
Object.keys(MODS).forEach(k => { TABLES[k] = methodsOf(MODS[k]); });

// 2)+3) 逐页检查
pages.forEach(rel => {
  const jsPath = path.join(ROOT, rel + '.js');
  const wxmlPath = path.join(ROOT, rel + '.wxml');
  if (!fs.existsSync(jsPath) || !fs.existsSync(wxmlPath)) return;
  let js = read(jsPath);
  const rawPageJs = js;
  let wxml = read(wxmlPath);
  if (js.includes('advisor-runtime.js')) js += '\n' + read(path.join(ROOT, 'utils/advisor-runtime.js'));
  if (js.includes('...editor') && js.includes('plot-boundary-editor.js')) js += '\n' + read(path.join(ROOT, 'subpackages/plot/lib/plot-boundary-editor.js'));
  if (js.includes('tutorial.decorate(')) js += '\n' + read(path.join(ROOT, 'utils/tutorial.js'));
  if (wxml.includes('advisor-template.wxml')) wxml += '\n' + read(path.join(ROOT, 'utils/advisor-template.wxml'));
  // 去掉注释和 require('...') 里的路径，避免把注释里的 store.js 当成方法调用
  const code = js
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/require\([^)]*\)/g, 'require()');

  // 事件处理函数
  const handlers = new Set();
  const re = /\b(?:bind|catch|capture-bind|capture-catch)[:]?([a-zA-Z]+)\s*=\s*"([^"{}]+)"/g;
  let m;
  while ((m = re.exec(wxml))) handlers.add(m[2].trim());
  handlers.forEach(h => {
    const declared = new RegExp('(^|[\\s,{])' + h + '\\s*[(:=]', 'm').test(js) || new RegExp('definition\\.' + h + '\\s*=\\s*function\\b').test(js);
    if (!declared) errors.push(`${rel}.wxml 绑定了 ${h}，但 ${rel}.js 里没有`);
  });

  // 模块方法
  Object.keys(TABLES).forEach(mod => {
    const re2 = new RegExp('\\b' + mod + '\\.([a-zA-Z_$][\\w$]*)', 'g');
    let mm;
    while ((mm = re2.exec(code))) {
      const name = mm[1];
      if (!TABLES[mod].has(name)) errors.push(`${rel}.js 用了 ${mod}.${name}，但该方法不存在`);
    }
  });

  // 相对 require 存在性与导航字面量路由校验（只检查本文件源码，不含上方拼接的混入文件）
  const rawNoComments = rawPageJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const match of rawNoComments.matchAll(/require\(\s*(['"])(\.[^'"]+)\1\s*\)/g)) {
    const resolved = path.resolve(path.dirname(jsPath), match[2]);
    if (!fs.existsSync(resolved) && !fs.existsSync(resolved + '.js')) {
      errors.push(`${rel}.js 引用了不存在的模块：${match[2]}`);
    }
  }
  for (const match of rawNoComments.matchAll(/\bwx\.(?:navigateTo|redirectTo|switchTab|reLaunch)\(\s*\{\s*url\s*:\s*(['"])\/?((?:pages|subpackages)\/[a-zA-Z0-9_/-]+)(?:\?[^'"]*)?\1/g)) {
    const targetRoute = match[2];
    if (!pages.includes(targetRoute)) {
      errors.push(`${rel}.js 跳转到未注册页面：${targetRoute}`);
    }
  }
});

// 组件清单由引用关系推导，不写死：页面 usingComponents 引用的每个组件 + components/ 下的每个目录。
// 没被任何页面引用的组件（如 advisor-launcher）也要查，避免事件绑定了却没人声明。
function componentSources() {
  const list = new Set();
  const componentRoot = path.join(ROOT, 'components');
  if (fs.existsSync(componentRoot)) fs.readdirSync(componentRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).forEach(entry => list.add('components/' + entry.name + '/' + entry.name));
  [...pages.map(page => page + '.json'), 'app.json'].forEach(relative => {
    const filename = path.join(ROOT, relative);
    if (!fs.existsSync(filename)) return;
    Object.values(JSON.parse(read(filename)).usingComponents || {}).forEach(target => {
      // 插件组件没有本地源码
      if (/^plugin:\/\//.test(target)) return;
      list.add(target.replace(/^\//, '').replace(/\.js$/, ''));
    });
  });
  return [...list].sort();
}

// 组件同理（只查事件处理函数）
const components = componentSources();
components.forEach(rel => {
  if (!fs.existsSync(path.join(ROOT, rel + '.js')) || !fs.existsSync(path.join(ROOT, rel + '.wxml'))) {
    errors.push(`组件缺文件：${rel}.js / ${rel}.wxml`);
    return;
  }
  let js = read(path.join(ROOT, rel + '.js'));
  let wxml = read(path.join(ROOT, rel + '.wxml'));
  if (js.includes('advisor-runtime.js')) js += '\n' + read(path.join(ROOT, 'utils/advisor-runtime.js'));
  if (wxml.includes('advisor-template.wxml')) wxml += '\n' + read(path.join(ROOT, 'utils/advisor-template.wxml'));
  const handlers = new Set();
  const re = /\b(?:bind|catch)[:]?([a-zA-Z]+)\s*=\s*"([^"{}]+)"/g;
  let m;
  while ((m = re.exec(wxml))) handlers.add(m[2].trim());
  handlers.forEach(h => {
    const declared = new RegExp('(^|[\\s,{])' + h + '\\s*[(:=]', 'm').test(js);
    if (!declared) errors.push(`${rel}.wxml 绑定了 ${h}，但组件 js 里没有`);
  });
});

// 主包原始字节预算守卫（排除 tests / node_modules / subpackages / packOptions.ignore）
function checkAllRequires(dir, rel = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const childRel = rel ? rel + '/' + entry.name : entry.name;
    if (childRel === 'tests' || childRel === 'node_modules' || childRel === 'miniprogram_npm') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) checkAllRequires(full, childRel);
    else if (entry.name.endsWith('.js')) {
      const stripped = read(full).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      for (const match of stripped.matchAll(/require\(\s*(['"])(\.[^'"]+)\1\s*\)/g)) {
        const resolved = path.resolve(path.dirname(full), match[2]);
        if (!fs.existsSync(resolved) && !fs.existsSync(resolved + '.js')) {
          errors.push(`${childRel} 引用了不存在的模块：${match[2]}`);
        }
      }
    }
  }
}
checkAllRequires(ROOT);
const subRoots = new Set(subpackages.map(pkg => String(pkg.root || '').replace(/^\/+|\/+$/g, '').split('/')[0] + '/' + (String(pkg.root || '').replace(/^\/+|\/+$/g, '').split('/')[1] || '')));
function mainPackageBytes(dir, rel = '') {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const childRel = rel ? rel + '/' + entry.name : entry.name;
    if (childRel === 'tests' || childRel === 'node_modules' || childRel === 'subpackages') continue;
    if (['README.md', 'package.json', 'package-lock.json', 'project.config.json'].includes(childRel)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += mainPackageBytes(full, childRel);
    else if (!entry.name.startsWith('.') && !entry.name.endsWith('.map')) total += fs.statSync(full).size;
  }
  return total;
}
const mainBytes = mainPackageBytes(ROOT);
const MAIN_WARN_BYTES = 1800 * 1024;
const MAIN_MAX_BYTES = 1950 * 1024;
if (mainBytes > MAIN_MAX_BYTES) errors.push(`主包原始体积超预算：${mainBytes} B（上限 ${MAIN_MAX_BYTES} B）`);
else if (mainBytes > MAIN_WARN_BYTES) warns.push(`主包原始体积接近上限：${mainBytes} B（告警线 ${MAIN_WARN_BYTES} B）`);
void subRoots;

console.log(`检查 ${pages.length} 个页面 + ${components.length} 个组件（${components.join('、')}）及共用模板 | 主包原始体积 ${(mainBytes / 1024).toFixed(1)} KB`);
if (warns.length) console.log('警告：\n  ' + warns.join('\n  '));
if (errors.length) {
  console.log(`\n✖ 发现 ${errors.length} 个问题：`);
  errors.forEach(e => console.log('  - ' + e));
  process.exit(1);
}
console.log('✔ 全部通过');

// kb 双份拷贝一致性（miniprogram/kb vs cloudfunctions/advisorAgent/kb）
require('./check-kb-sync.js');
// 跨端 / 跨云共享模块与云函数 config.json 一致性
const sharedSync = require('./check-shared-sync.js');
const sharedProblems = sharedSync.compareShared().problems.concat(sharedSync.checkCloudConfigs(), sharedSync.checkCloudSdkVersions());
if (sharedProblems.length) {
  console.error('✖ 共享模块、云函数配置或 SDK 版本不一致：\n  ' + sharedProblems.join('\n  '));
  process.exit(1);
}
console.log(`✔ 共享模块、云函数 config.json 与 SDK 版本一致`);

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = filename => fs.readFileSync(path.join(root, filename), 'utf8');
const markup = read('pages/index/index.wxml');
const styles = read('pages/index/index.wxss');
test('所有页面及共用参谋的原生弹窗按钮不超过四字符，静态门禁覆盖这些入口', () => {
  const pages = JSON.parse(read('app.json')).pages;
  for (const filename of ['app.js', 'utils/advisor-runtime.js', ...pages.map(page => page + '.js')]) {
    for (const match of read(filename).matchAll(/\b(confirmText|cancelText)\s*:\s*(['"])([^'"\r\n]*)\2/g)) assert.ok(Array.from(match[3]).length <= 4, filename + ':' + match[1] + '=' + match[3]);
  }
  const checker = fs.readFileSync(path.join(root, '../scripts/check-miniprogram.js'), 'utf8');
  assert.match(checker, /modalSources/);
  assert.match(checker, /超过原生4字符限制/);
});

function homepage() {
  let definition, navigation;
  const wx = { navigateTo: options => { navigation = options; } };
  vm.runInNewContext(read('pages/index/index.js'), { require: name => name.includes('startup-trace') ? { mark() {} } : name.includes('tutorial.js') ? require('../utils/tutorial.js') : {}, wx, Page: value => { definition = value; }, setTimeout, clearTimeout });
  const home = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)), setData(patch) { Object.assign(this.data, patch); } });
  return { home, navigation: () => navigation };
}

test('native home binds real current temperature and seasonal phenology without motion', () => {
  assert.match(markup, /class="farm-temperature num">\{\{weatherTemp\}\}/);
  assert.match(markup, /class="farm-season"[^\n]*\{\{lm\.hou\}\}/);
  assert.match(markup, /class="farm-guide" bindtap="openGuide"[^>]*aria-label="应用使用教程"/);
  assert.doesNotMatch(styles, /@keyframes farm-|animation:\s*farm-/);
});

test('home weather does not expose provider or reverse-geocoding diagnostics', () => {
  for (const filename of ['pages/index/index.js', 'pages/plot-detail/plot-detail.wxml', 'pages/alert/alert.wxml', 'pages/season/season.wxml', 'pages/mine/mine.js']) assert.doesNotMatch(read(filename), /Open-Meteo|地名未解析/);
  assert.match(read('pages/index/index.js'), /current\.time\.slice\(11, 16\) \+ ' 更新'/);
});

test('home has four ordered cards, a single shared advisor and no plot selector', () => {
  assert.deepEqual([...markup.matchAll(/bindtap="homeCapability" data-intent="([^"]+)"/g)].map(match => match[1]), ['plotAdd', 'log', 'cost', 'advisor']);
  assert.doesNotMatch(markup, /home-panel-toggle|home-return|class="(?:sug|alertbar)"|<picker/);
  assert.equal(JSON.parse(read('pages/index/index.json')).usingComponents['advisor-panel'], '/components/advisor-panel/advisor-panel');
});

test('home navigation and embedded conversation share one light visual surface', () => {
  const config = JSON.parse(read('pages/index/index.json'));
  assert.equal(config.navigationBarBackgroundColor, '#F4F1E8');
  assert.equal(config.navigationBarTextStyle, 'black');
  const template = read('utils/advisor-template.wxml');
  assert.match(template, /embedded \? '\/assets\/icons\/mic_sub\.svg' : '\/assets\/icons\/mic_w\.svg'/);
  const styles = read('utils/advisor-template.wxss');
  assert.match(styles, /\.advisor-shell\.embedded \.hold \{[^}]*background: #2e5b34[^}]*color: #fff/);
  assert.match(styles, /\.embedded-send \{[^}]*background: #2e5b34/);
  assert.match(styles, /\.advisor-shell\.embedded \.bub\.me \{[^}]*background: #2e5b34/);
});

test('home opens standalone chat with all plots and ledger while preserving workbench position', () => {
  const { home, navigation } = homepage();
  home.onHomeScroll({ detail: { scrollTop: 240 } });
  home.talk();
  home.onHide();
  const options = navigation();
  assert.match(options.url, /^\/pages\/chat\/chat\?context=/);
  const context = JSON.parse(decodeURIComponent(options.url.split('?context=')[1]));
  assert.equal(context.sourcePage, 'index');
  assert.equal(context.ledgerRange, undefined);
  assert.equal(context.returnState.scrollTop, 240);
  assert.equal(home.data.homeScrollTop, 240);
  assert.equal(home.data.advisorExpanded, undefined);
});

test('ledger advisor carries the current range and a matching local snapshot', () => {
  const source = read('pages/ledger/ledger.js');
  const method = source.slice(source.indexOf('askLedger()'), source.indexOf('// 行渲染'));
  assert.match(method, /const range = this\.range\(\)/);
  assert.match(method, /ledgerRange: range/);
  assert.match(method, /rangeSnapshot: ledgerRange\.snapshot\(range\)/);
});

test('ledger scope stays ahead of the simplified core actions without changing the picker', () => {
  const markup = read('pages/ledger/ledger.wxml');
  assert.match(markup, /class="scope-button" bindtap="pickScope"/);
  assert.match(markup, /账本范围/);
  assert.match(markup, /class="overview-card"/);
  assert.doesNotMatch(markup, /class="ledger-scope"/);
  assert.match(read('pages/ledger/ledger.wxss'), /\.scope-button \{[^}]*min-height:\s*0/);
  assert.match(markup, /class="overview-actions"/);
  assert.doesNotMatch(markup, /class="hub ledger-tools"/);
  assert.ok(markup.indexOf('class="scope-button"') < markup.indexOf('class="overview-action ai-action"'));
});

test('standalone scope changes update the home reentry scope without resetting scroll', () => {
  const { home, navigation } = homepage();
  home.onHomeScroll({ detail: { scrollTop: 240 } });
  home.talk();
  const context = { sourcePage: 'index', seasonId: 'old-season', plotId: 'south' };
  navigation().events.advisorScope(context);
  home.talk();
  const returned = JSON.parse(decodeURIComponent(navigation().url.split('?context=')[1]));
  assert.equal(returned.seasonId, 'old-season');
  assert.equal(returned.returnState.scrollTop, 240);
});

test('advisor has one scope selector and ends at the unified composer', () => {
  const shared = read('utils/advisor-template.wxml');
  assert.match(shared, /class="scope-selector" bindtap="chooseScope"/);
  assert.doesNotMatch(shared, /standalone-return|panel-header|context-line|删除本段对话|只重试保存/);
  assert.match(shared, /class="advisor-composer"/);
  const styles = read('utils/advisor-template.wxss');
  assert.match(styles, /\.advisor-composer[^}]*safe-area-inset-bottom/);
  assert.match(styles, /\.hold[^}]*min-width:\s*0[^}]*height:\s*88rpx/);
  assert.doesNotMatch(styles, /\.embedded\s+\.bar|\.ib\s*\{[^}]*72rpx/);
  assert.match(shared, /adjust-position="{{false}}"/);
  assert.match(shared, /padding-bottom:calc\(16rpx \+ ' \+ keyboardHeight \+ 'px\)/);
  assert.doesNotMatch(shared, /'bottom:' \+ keyboardHeight/);
});

test('mine opens an independent advisor settings page without inline expansion', () => {
  const mine = read('pages/mine/mine.wxml');
  assert.doesNotMatch(mine, /保存明细|业务记录待上传|使用记录|失败 \/ 冲突|toggleDataStatus/);
  const advisor = read('utils/advisor-template.wxml');
  assert.match(advisor, /class="history-entry" bindtap="openHistory"/);
  assert.match(advisor, /bindtap="goAdvisorMemory"/);
  assert.doesNotMatch(mine, /advisorSettingsOpen|toggleCapabilities|viewMemory|goAdvisorSettings|数据与参谋/);
  assert.ok(JSON.parse(read('app.json')).pages.includes('pages/advisor-settings/advisor-settings'));
});

test('native tabs avoid duplicate launchers and advisor stays accessible from plot details', () => {
  for (const page of ['ledger', 'plots', 'mine']) {
    assert.doesNotMatch(read(`pages/${page}/${page}.wxml`), /advisor-launcher/);
    assert.equal(JSON.parse(read(`pages/${page}/${page}.json`)).usingComponents['advisor-launcher'], undefined);
  }
  assert.match(read('pages/plots/plots.wxml'), /class="capability-card ai-card" bindtap="askAdvisor"/);
  assert.doesNotMatch(read('pages/plots/plots.wxml'), /advisor-launcher/);
  assert.match(read('components/advisor-launcher/advisor-launcher.wxml'), /advisor-ai-fab\.png/);
  assert.match(read('components/advisor-launcher/advisor-launcher.wxss'), /border-radius:\s*50%/);
  assert.match(read('pages/ledger/ledger.wxml'), /class="overview-action ai-action" bindtap="askLedger"/);
  assert.match(read('pages/plot-detail/plot-detail.js'), /if \(view === 'advisor'\)/);
  assert.doesNotMatch(read('pages/ledger/ledger.wxml'), /advisor-panel/);
  assert.doesNotMatch(read('pages/plots/plots.wxml'), /advisor-panel/);
});

test('launcher passes entry-specific context without inventing a plot', () => {
  const filename = path.join(root, 'components/advisor-launcher/advisor-launcher.js');
  let definition, opened;
  const entry = { open: context => { opened = context; } };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Component: value => { definition = value; }, require: name => name.includes('advisor-entry') ? entry : { seasons: { growing: () => [] } } }, { filename });
  definition.methods.open.call({ data: { source: 'ledger', plotId: '', seasonId: '' } });
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), { sourcePage: 'ledger', scopeType: 'ledger' });
  definition.methods.open.call({ data: { source: 'plots', plotId: 'south', seasonId: 'winter' } });
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), { sourcePage: 'plots', plotId: 'south', seasonId: 'winter' });
  definition.methods.open.call({ data: { source: 'index', plotId: '', seasonId: '' } });
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), { sourcePage: 'index' });
});

test('bookkeeping reserves keypad space and scrolls the complete form on small screens', () => {
  const template = read('pages/cost-edit/cost-edit.wxml');
  const css = read('pages/cost-edit/cost-edit.wxss');
  const formStart = template.indexOf('<scroll-view scroll-y class="form-scroll">');
  const paymentStart = template.indexOf('<view class="paybar">');
  const formEnd = template.lastIndexOf('</scroll-view>', paymentStart);
  assert.ok(formStart >= 0 && formStart < template.indexOf('<view class="topbar">'));
  assert.ok(formEnd > template.indexOf('<view class="inline">'));
  assert.ok(formEnd < paymentStart && paymentStart < template.indexOf('<keypad class="entry-keypad"'));
  assert.doesNotMatch(template, /<scroll-view scroll-y class="mid"/);
  assert.match(css, /\.form-scroll\s*\{[^}]*flex:\s*1;[^}]*height:\s*0;[^}]*min-height:\s*0/);
  assert.match(css, /\.entry-keypad\s*\{[^}]*flex-shrink:\s*0/);
  assert.doesNotMatch(css, /\.mid\s*\{[^}]*min-height:\s*160rpx/);
});

test('keypad exposes its actual save control and disabled state to accessibility', () => {
  const template = read('components/keypad/keypad.wxml');
  assert.match(template, /role="button"[^>]*aria-label="\{\{hasOp \? '计算结果' : okText\}\}"[^>]*aria-disabled=/);
});

test('keypad exposes every number and operator as a named button', () => {
  const source = fs.readFileSync(path.join(__dirname, '../components/keypad/keypad.wxml'), 'utf8');
  for (const label of ['数字0', '数字1', '数字2', '数字3', '数字4', '数字5', '数字6', '数字7', '数字8', '数字9', '小数点', '加号', '减号', '删除，长按清空', '清空']) assert.ok(source.includes(`aria-label="${label}"`), label);
  assert.equal((source.match(/role="button"/g) || []).length >= 16, true);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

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
  vm.runInNewContext(read('pages/index/index.js'), { require: name => name.includes('startup-trace') ? { mark() {} } : {}, wx, Page: value => { definition = value; }, setTimeout, clearTimeout });
  const home = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)), setData(patch) { Object.assign(this.data, patch); } });
  return { home, navigation: () => navigation };
}

test('native home keeps the exact hero markup and internal CSS hashes', () => {
  const heroStart = markup.indexOf('<view class="hero">');
  const hero = markup.slice(heroStart, markup.indexOf('\n\n', heroStart)).trim().replace('<view class="hero-wx" bindtap="weatherPosition"><image class="hero-wx-ic" src="/assets/icons/location_w.svg" /><text>{{wxLine}}</text></view>', '<view wx:if="{{wxLine}}" class="hero-wx"><image class="hero-wx-ic" src="/assets/icons/rain_w.svg" />{{wxLine}}</view>');
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  assert.equal(hash(hero), '731572a427060e128be0d477dd98f125b9bb1306e1d7807b71e89756e7b9e837');
  assert.match(markup, /class="tutorial-help" bindtap="openGuide"[^>]*aria-label="应用使用教程"/);
  assert.equal(hash(JSON.stringify(styles.split('\n').filter(line => /^\.hero[^ ]*\s*\{/.test(line)))), '1fe834a75d74b48aa454f4dbdf0408e00415f9e450f727be92f71e105ce19562');
});

test('home restores the original green AI card before manual actions with no inline chat', () => {
  assert.match(markup, /class="ai-hero" bindtap="talk"/);
  for (const label of ['跟参谋说', 'AI 语音参谋', '问建议 · 记一笔 · 改任务']) assert.ok(markup.includes(label));
  assert.ok(markup.indexOf('class="ai-hero"') < markup.indexOf('class="manual-actions"'));
  assert.doesNotMatch(markup, /advisor-panel|home-panel-toggle|home-return|class="(?:sug|alertbar)"|<input/);
  assert.doesNotMatch(styles, /home-advisor-slot|home-advisor\.is-expanded|has-keyboard/);
  assert.equal(JSON.parse(read('pages/index/index.json')).usingComponents['advisor-launcher'], '/components/advisor-launcher/advisor-launcher');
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

test('ledger advisor uses the complete ledger rather than the current filter', () => {
  const source = read('pages/ledger/ledger.js');
  const method = source.slice(source.indexOf('askLedger()'), source.indexOf('// 行渲染'));
  assert.match(method, /scopeType:\s*'ledger'/);
  assert.doesNotMatch(method, /ledgerRange|rangeSnapshot|this\.range\(/);
});

test('ledger scope stays ahead of the simplified core actions without changing the picker', () => {
  const markup = read('pages/ledger/ledger.wxml');
  assert.match(markup, /class="ledger-scope" bindtap="pickScope"/);
  assert.match(markup, /账本范围/);
  assert.match(markup, /切换 ›/);
  assert.doesNotMatch(markup, /class="chip" bindtap="pickScope"/);
  assert.match(read('pages/ledger/ledger.wxss'), /\.ledger-scope \{[^}]*min-height:\s*88rpx/);
  assert.match(markup, /class="money-links"/);
  assert.doesNotMatch(markup, /class="hub ledger-tools"/);
  assert.ok(markup.indexOf('class="ledger-scope"') < markup.indexOf('class="ai-hero"'));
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
});

test('mine opens an independent advisor settings page without inline expansion', () => {
  const mine = read('pages/mine/mine.wxml');
  assert.doesNotMatch(mine, /保存明细|业务记录待上传|使用记录|失败 \/ 冲突|toggleDataStatus/);
  assert.match(mine, /bindtap="goAdvisorSettings"/);
  assert.doesNotMatch(mine, /advisorSettingsOpen|toggleCapabilities|viewMemory/);
  assert.ok(JSON.parse(read('app.json')).pages.includes('pages/advisor-settings/advisor-settings'));
  assert.ok(mine.indexOf('数据保存状态') < mine.indexOf('参谋设置'));
  assert.ok(mine.indexOf('参谋设置') < mine.indexOf('数据与隐私</view>'));
});

test('all native tabs expose the selected circular AI launcher and ledger and plots retain prominent AI cards', () => {
  for (const [page, source] of [['index', 'index'], ['ledger', 'ledger'], ['plots', 'plots'], ['mine', 'mine']]) {
    const markup = read(`pages/${page}/${page}.wxml`);
    assert.match(markup, new RegExp(`<advisor-launcher id="advisor-launcher" source="${source}"`));
    assert.equal(JSON.parse(read(`pages/${page}/${page}.json`)).usingComponents['advisor-launcher'], '/components/advisor-launcher/advisor-launcher');
  }
  assert.match(read('components/advisor-launcher/advisor-launcher.wxml'), /advisor-ai-fab\.png/);
  assert.match(read('components/advisor-launcher/advisor-launcher.wxss'), /border-radius:\s*50%/);
  assert.match(read('pages/ledger/ledger.wxml'), /class="ai-hero" bindtap="askLedger"/);
  assert.match(read('pages/plots/plots.wxml'), /class="ai-hero"[^>]*bindtap="askPlot"/);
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

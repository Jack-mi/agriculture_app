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
  vm.runInNewContext(read('pages/index/index.js'), { require: () => ({}), wx, Page: value => { definition = value; } });
  const home = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)), setData(patch) { Object.assign(this.data, patch); } });
  return { home, navigation: () => navigation };
}

test('native home keeps the exact hero markup and internal CSS hashes', () => {
  const heroStart = markup.indexOf('<view class="hero">');
  const hero = markup.slice(heroStart, markup.indexOf('\n\n', heroStart)).trim().replace('<view class="hero-wx" bindtap="weatherPosition"><image class="hero-wx-ic" src="/assets/icons/location_w.svg" /><text>{{wxLine}}</text></view>', '<view wx:if="{{wxLine}}" class="hero-wx"><image class="hero-wx-ic" src="/assets/icons/rain_w.svg" />{{wxLine}}</view>');
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  assert.equal(hash(hero), 'bd1c943240547aeec1aacef1176ca384a4ee844647305f0279537165e9fae52e');
  assert.equal(hash(JSON.stringify(styles.split('\n').filter(line => /^\.hero[^ ]*\s*\{/.test(line)))), '23d5da620ef358d56784f43d0b5b8956935e7f1fe3971f1f34e7782a37d6350c');
});

test('home restores the original green AI card before manual actions with no inline chat', () => {
  assert.match(markup, /class="ai-hero" bindtap="talk"/);
  for (const label of ['跟参谋说', 'AI 语音参谋', '问建议 · 记一笔 · 改任务']) assert.ok(markup.includes(label));
  assert.ok(markup.indexOf('class="ai-hero"') < markup.indexOf('class="manual-actions"'));
  assert.doesNotMatch(markup, /advisor-panel|home-panel-toggle|home-return|class="(?:sug|alertbar)"|<input/);
  assert.doesNotMatch(styles, /home-advisor-slot|home-advisor\.is-expanded|has-keyboard/);
  assert.equal(JSON.parse(read('pages/index/index.json')).usingComponents, undefined);
});

test('home opens standalone chat with growing-only scope and preserves workbench position', () => {
  const { home, navigation } = homepage();
  home.onHomeScroll({ detail: { scrollTop: 240 } });
  home.talk();
  home.onHide();
  const options = navigation();
  assert.match(options.url, /^\/pages\/chat\/chat\?context=/);
  const context = JSON.parse(decodeURIComponent(options.url.split('?context=')[1]));
  assert.equal(context.sourcePage, 'index');
  assert.equal(context.ledgerRange.filter.currentGrowing, true);
  assert.equal(context.returnState.scrollTop, 240);
  assert.equal(home.data.homeScrollTop, 240);
  assert.equal(home.data.advisorExpanded, undefined);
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

test('standalone chat has range selection and an explicit bottom Today return', () => {
  const shared = read('utils/advisor-template.wxml');
  assert.match(shared, /<text style="float:right" bindtap="chooseScope">/);
  assert.match(shared, /wx:if="{{!embedded}}" class="standalone-return" bindtap="returnToday"/);
  assert.match(read('utils/advisor-template.wxss'), /\.standalone-return[^}]*safe-area-inset-bottom/);
  assert.match(shared, /adjust-position="{{false}}"/);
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

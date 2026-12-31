const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('all four primary pages reuse the left-aligned serif brand navigation', () => {
  const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
  const markup = read('components/brand-nav/brand-nav.wxml');
  const styles = read('components/brand-nav/brand-nav.wxss');
  assert.match(markup, /class="brand-nav-title">\{\{title\}\}/);
  assert.match(styles, /\.brand-nav \{[^}]*justify-content: flex-start/);
  assert.match(styles, /\.brand-nav-title \{[^}]*"Songti SC", "STSong", "Noto Serif SC", serif/);
  assert.match(styles, /font-size: 38\.4rpx/);
  assert.doesNotMatch(markup, /brand-nav-logo/);
  assert.ok(read('components/brand-nav/brand-nav.js').includes('getMenuButtonBoundingClientRect'));
  for (const name of ['index', 'plots', 'ledger', 'mine']) {
    const config = JSON.parse(read(`pages/${name}/${name}.json`));
    assert.equal(config.navigationStyle, 'custom', name);
    assert.equal(config.usingComponents['brand-nav'], '/components/brand-nav/brand-nav', name);
    const pageMarkup = read(`pages/${name}/${name}.wxml`);
    if (name === 'index') {
      assert.match(pageMarkup, /<brand-nav [^>]*showHistory="\{\{showAI\}\}"[^>]*bind:history="openHomeHistory"/);
    } else {
      assert.match(pageMarkup, /<brand-nav [^>]*showHistory="\{\{true\}\}"[^>]*bind:history="openGlobalHistory"/, name);
    }
  }
  assert.match(read('pages/index/index.wxss'), /\.home-shell \{[^}]*flex: 1/);
  assert.match(read('pages/ledger/ledger.wxss'), /\.ledger-scroll \{[^}]*flex: 1/);
});

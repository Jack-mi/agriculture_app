const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('home title uses the serif reference at 1.2x and stays left aligned', () => {
  const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
  const config = JSON.parse(read('pages/index/index.json'));
  const markup = read('pages/index/index.wxml');
  const styles = read('pages/index/index.wxss');
  assert.equal(config.navigationStyle, 'custom');
  assert.match(markup, /class="home-nav-title">田祖记：种粮大户的 AI 参谋/);
  assert.match(styles, /\.home-nav \{[^}]*justify-content: flex-start/);
  assert.match(styles, /\.home-nav-title \{[^}]*"Songti SC", "STSong", "Noto Serif SC", serif/);
  assert.match(styles, /font-size: 38\.4rpx/);
  assert.match(markup, /height:calc\(100% - \{\{homeNav\.height\}\}px\)/);
  assert.ok(read('pages/index/index.js').includes('getMenuButtonBoundingClientRect'));
});

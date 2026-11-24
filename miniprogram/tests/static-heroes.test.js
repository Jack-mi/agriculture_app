'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const heroes = [
  ['pages/index/index.wxml', 'assets/weather/field.jpg'],
  ['pages/ledger/ledger.wxml', 'assets/heroes/ledger-hero.jpg'],
  ['pages/plots/plots.wxml', 'assets/heroes/plots-hero.jpg'],
  ['pages/mine/mine.wxml', 'assets/heroes/mine-hero.jpg']
];

test('every tab hero is an eager local static JPEG with no animated weather layer', () => {
  for (const [page, asset] of heroes) {
    const markup = fs.readFileSync(path.join(root, page), 'utf8');
    const bytes = fs.readFileSync(path.join(root, asset));
    assert.ok(markup.includes('src="/' + asset + '"'), page);
    assert.match(markup, /lazy-load="\{\{false\}\}"/, page);
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'ffd8ff', asset);
    assert.ok(bytes.length > 10000, asset);
  }
  const home = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'pages/index/index.wxss'), 'utf8');
  assert.doesNotMatch(home, /<video|\.gif|\.webp|farm-weather-(?:motion|depth|ripple|bolt)/);
  assert.doesNotMatch(styles, /@keyframes farm-|animation:\s*farm-/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');

test('ledger settlement labels and amounts share a centered baseline', () => {
  const styles = read('pages/ledger/ledger.wxss');
  assert.match(styles, /\.settlement-stat \{[^}]*display: flex[^}]*flex-direction: column[^}]*align-items: center[^}]*justify-content: center/);
  assert.match(styles, /\.settlement-label \{[^}]*display: block[^}]*width: 100%[^}]*margin: 0/);
  assert.match(styles, /\.settlement-value \{[^}]*display: block[^}]*width: 100%[^}]*margin: 8rpx 0 0/);
});

test('week title and summary stay on one line', () => {
  const styles = read('pages/ledger/ledger.wxss');
  assert.match(styles, /\.week-heading \{[^}]*flex: 1/);
  assert.match(styles, /\.week-heading > text:first-child \{[^}]*white-space: nowrap/);
  assert.match(styles, /\.week-heading > text:last-child \{[^}]*white-space: nowrap/);
});

test('draft action labels are centered in both axes', () => {
  const styles = read('utils/advisor-template.wxss');
  assert.match(styles, /\.small-b \{[^}]*display: flex[^}]*align-items: center[^}]*justify-content: center/);
  assert.match(styles, /\.small-b \{[^}]*line-height: 1.3/);
  assert.match(styles, /\.act-b \.btn\.small-b \{ line-height: 1.3; \}/);
});

test('plot editor reuses the aligned form surface without nested boundary cards', () => {
  const markup = read('pages/plot-edit/plot-edit.wxml');
  const styles = read('pages/plot-edit/plot-edit.wxss');
  assert.match(styles, /@import "\.\.\/\.\.\/utils\/home-alignment\.wxss"/);
  assert.match(markup, /class="card plot-basic-card"/);
  assert.match(markup, /class="card boundary-card"/);
  assert.doesNotMatch(markup, /class="row between loc"/);
});

test('current location action stays centered and overrides legacy button line height', () => {
  const markup = read('pages/plot-edit/plot-edit.wxml');
  const styles = read('pages/plot-edit/plot-edit.wxss');
  assert.match(markup, /class="btn ghost small current-location-btn"/);
  assert.match(styles, /page \.plot-edit-page \.btn\.current-location-btn \{[^}]*display: flex[^}]*align-items: center[^}]*justify-content: center[^}]*line-height: 1\.35/);
});

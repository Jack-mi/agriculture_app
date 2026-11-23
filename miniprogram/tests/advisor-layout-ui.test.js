const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const template = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
const styles = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxss'), 'utf8');

test('empty prompt and list arrays do not stretch message bubbles', () => {
  assert.match(template, /\{\{\(item\.cards && item\.cards\.length\) \|\| \(item\.prompts && item\.prompts\.length\) \? 'wide' : ''\}\}/);
  assert.doesNotMatch(template, /\|\| item\.prompts \? 'wide'/);
  assert.match(template, /wx:if="\{\{item\.list && item\.list\.length\}\}" class="mlist"/);
});

test('message feedback remains inline instead of adding two block rows', () => {
  assert.match(styles, /\.record-state > \.record-retry \{[^}]*display: inline-block;[^}]*width: auto;/);
});

test('layout fix preserves standalone scrolling and existing centered card actions', () => {
  assert.match(styles, /\.body \{ flex: 1; min-height: 0; height: 0;/);
  assert.match(styles, /\.advisor-shell\.embedded \.body \{ flex: none; height: auto;/);
  assert.match(styles, /\.small-b \{[^}]*align-items: center;[^}]*justify-content: center;/);
});

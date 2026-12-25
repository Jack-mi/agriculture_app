'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '../subpackages/finance/stock');
const markup = fs.readFileSync(path.join(dir, 'stock.wxml'), 'utf8');
const styles = fs.readFileSync(path.join(dir, 'stock.wxss'), 'utf8');
const config = JSON.parse(fs.readFileSync(path.join(dir, 'stock.json'), 'utf8'));

test('stock uses the current off-white navigation and shared card palette', () => {
  assert.equal(config.navigationBarBackgroundColor, '#F4F1E8');
  assert.equal(config.navigationBarTextStyle, 'black');
  assert.match(styles, /--paper:\s*#F4F1E8/);
  assert.match(styles, /--card:\s*#FCFBF5/);
  assert.match(styles, /--green:\s*#2E5B34/);
  assert.match(styles, /--wheat:\s*#C89A3D/);
  assert.match(markup, /class="stock-tabs"/);
  assert.match(markup, /class="overview-card"/);
  assert.match(markup, /class="fixed-bar stock-fixed-bar"/);
  assert.doesNotMatch(markup, /btn wheat/);
});

test('stock redesign preserves every existing business entry and acceptance selector', () => {
  // 「新增品项」不再是页面上的独立按钮：newItem 仍可从页内调用，用户入口是入库弹层里的开关 toggleItemOnly
  for (const handler of ['setTab', 'editItem', 'openMove', 'save', 'initStock', 'initLogOnly', 'sellGrain', 'openHarvest', 'editMovement', 'saveMovement', 'toggleItemOnly']) {
    assert.match(markup, new RegExp('bindtap="' + handler + '"'));
  }
  assert.doesNotMatch(markup, /bindtap="newItem"/);
  for (const selector of ['new-stock-item', 'save-stock-move', 'save-movement', 'initialize-stock-item', 'save-stock-threshold', 'remove-stock-item']) {
    assert.match(markup, new RegExp(selector));
  }
  assert.match(markup, /class="flow stock-item"/);
  assert.match(markup, /class="kv movement-row"/);
});

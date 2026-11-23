const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('attachment badges stay independent after removing technical pending status', () => {
  const wxml = fs.readFileSync(path.join(__dirname, '../pages/cost-detail/cost-detail.wxml'), 'utf8');
  assert.doesNotMatch(wxml, /待传|待上传|待同步|saveState|retryUpload/);
  assert.doesNotMatch(wxml, /class="thumb-ph">图<\/view>\s*<view wx:elif/);
  assert.match(wxml, /<view wx:if="\{\{item.loading\}\}" class="thumb-badge">/);
  assert.match(wxml, /<view wx:if="\{\{item.error\}\}" class="thumb-badge">/);
});

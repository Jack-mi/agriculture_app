const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('merged bill page keeps payment revoke, scope share, attachment badges and delete confirm', () => {
  const wxml = fs.readFileSync(path.join(__dirname, '../pages/cost-edit/cost-edit.wxml'), 'utf8');
  assert.match(wxml, /catchtap="removePayment" data-id="\{\{item\.id\}\}"/);
  assert.match(wxml, /当前范围份额 ¥\{\{scopeAmount\}\}/);
  assert.match(wxml, /<view wx:if="\{\{item\.loading\}\}" class="thumb-badge">/);
  assert.match(wxml, /<view wx:if="\{\{item\.error\}\}" class="thumb-badge">/);
  assert.match(wxml, /bindtap="openPayment"/);
  assert.match(wxml, /bindtap="askDelete"/);
  assert.doesNotMatch(wxml, /cost-detail/);
});

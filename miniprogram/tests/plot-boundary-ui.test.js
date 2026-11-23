const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const page = name => fs.readFileSync(require.resolve(`../pages/plot-boundary/plot-boundary.${name}`), 'utf8');
const wxml = page('wxml');
const wxss = page('wxss');
const js = page('js');

test('boundary page keeps the approved header, three modes, map, panels and fixed actions', () => {
  assert.match(wxml, /圈出\{\{plotName\}\}/);
  assert.match(wxml, /status-chip/);
  assert.match(wxml, /busy \? '正在保存'/);
  assert.doesNotMatch(wxml, /待同步|草稿已存本机/);
  assert.deepEqual([...wxml.matchAll(/class="mode-tab[^"]*" data-mode="(draw|walk|import)"/g)].map(match => match[1]), ['draw', 'walk', 'import']);
  assert.match(wxml, /<map id="boundary-map"/);
  assert.match(wxml, /class="action-grid"/);
  assert.match(wxml, /class="walk-status-card"/);
  assert.match(wxml, /class="import-help"/);
  assert.match(wxml, /class="stats-card"/);
  assert.match(wxml, /经营填报/);
  assert.match(wxml, /class="boundary-bottom-bar"/);
  assert.match(wxml, /id="boundary-discard"/);
  assert.match(wxml, /id="boundary-confirm"/);
  assert.match(wxss, /\.boundary-bottom-bar \{ position: fixed;/);
  assert.match(wxss, /padding-bottom: calc\(224rpx \+ env\(safe-area-inset-bottom\)\)/);
});

test('save and discard use explicit sheets without replacing the existing command pipeline', () => {
  assert.match(wxml, /wx:if="\{\{confirmSheet\}\}"/);
  assert.match(wxml, /bindtap="saveBoundary"/);
  assert.match(wxml, /wx:if="\{\{discardSheet\}\}"/);
  assert.match(wxml, /bindtap="confirmDiscard"/);
  assert.match(js, /boundary\.prepare\(this\._id, this\._version, this\._vertices, false, this\._source\)/);
  assert.match(js, /return this\.sendPending\(\)/);
  assert.doesNotMatch(js, /commandId\s*:/);
});

test('unavailable walk and unverified imports stay honest and never use demo wording', () => {
  assert.match(wxml, /当前版本未开放绕地采点，不会请求定位权限/);
  assert.match(wxml, /轮廓预览 · 未叠加卫星图/);
  assert.match(wxml, /精度未核验/);
  assert.match(wxml, /WGS 84/);
  assert.doesNotMatch(wxml, /演示中|演示数据|模拟定位/);
  assert.match(js, /walkAvailable: !!\(walk && walk\.available\(\)\)/);
  assert.match(js, /polygons: result\.error \|\| filePreview \? \[\]/);
});

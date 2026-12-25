const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const page = name => fs.readFileSync(require.resolve(`../subpackages/plot/edit.${name}`), 'utf8');
const wxml = page('wxml');
const wxss = page('wxss');
const js = fs.readFileSync(require.resolve('../subpackages/plot/lib/plot-boundary-editor.js'), 'utf8');

test('native map zoom text centers without flex and undo keeps its original event and guard', () => {
  const zoom = wxss.match(/\.map-zoom > cover-view \{([^}]+)\}/)[1];
  for (const declaration of ['height: 68rpx;', 'line-height: 68rpx;', 'text-align: center;']) assert.ok(zoom.includes(declaration), declaration);
  assert.doesNotMatch(zoom, /display: flex/);
  const explicitZoom = wxss.match(/\.boundary-page \.map-zoom \.map-zoom-button \{([^}]+)\}/)[1];
  for (const declaration of ['width: 72rpx;', 'height: 68rpx;', 'line-height: 68rpx;', 'text-align: center;', 'padding: 0;', 'box-sizing: border-box;']) assert.ok(explicitZoom.includes(declaration), declaration);
  assert.doesNotMatch(explicitZoom, /display: flex/);
  const locate = wxss.match(/\.map-locate \{([^}]+)\}/)[1];
  for (const declaration of ['width: 72rpx;', 'height: 72rpx;', 'line-height: 72rpx;', 'text-align: center;']) assert.ok(locate.includes(declaration), declaration);
  assert.doesNotMatch(locate, /display: flex/);
  assert.match(wxml, /<cover-view class="map-zoom-button" bindtap="zoomIn" aria-label="放大">＋<\/cover-view>/);
  assert.match(wxml, /<cover-view class="map-zoom-button" bindtap="zoomOut" aria-label="缩小">−<\/cover-view>/);
  assert.match(wxml, /id="boundary-undo" class="action-button" bindtap="undo" disabled="{{!canEdit \|\| !count \|\| busy \|\| walking \|\| samples}}"><image class="action-icon-image" src="\/assets\/icons\/undo_sub.svg" mode="aspectFit" \/>撤销/);
  const icon = fs.readFileSync(require.resolve('../assets/icons/undo_sub.svg'), 'utf8');
  assert.match(icon, /viewBox="0 0 24 24"/);
  assert.match(icon, /fill="none"/);
  assert.match(icon, /m8 4-5 5 5 5M3 9h11/);
});

test('native action buttons outrank intrinsic width and disabled surfaces remain opaque', () => {
  const equalRule = wxss.match(/\.boundary-page \.mode-tabs > \.mode-tab,[^{}]+\{([^}]+)\}/);
  assert.ok(equalRule);
  for (const selector of ['.boundary-page .action-grid > button', '.boundary-page .walk-actions > button', '.boundary-page .import-empty > button', '.boundary-page .boundary-content button.primary-button', '.boundary-page .boundary-content button.secondary-button', '.boundary-page .boundary-content button.soft-button']) assert.ok(equalRule[0].includes(selector), selector);
  for (const declaration of ['width: 100%;', 'min-width: 0;', 'max-width: 100%;', 'box-sizing: border-box;', 'margin: 0;']) assert.ok(equalRule[1].includes(declaration), declaration);
  assert.match(wxss, /\.boundary-page \.file-card > button \{ width: auto; min-width: 0; max-width: 100%; box-sizing: border-box; margin: 0;/);
  assert.match(wxss, /\.boundary-page \.bottom-actions > button, \.boundary-sheet \.sheet-actions > button \{ width: 0; min-width: 0; max-width: 100%; box-sizing: border-box; margin: 0;/);
  assert.match(wxss, /\.boundary-page \.bottom-actions > \.discard-button, \.boundary-sheet \.sheet-actions > \.discard-button \{ width: 224rpx;/);
  assert.match(wxss, /\.confirm-button \{ flex: 1;/);
  assert.match(wxss, /\.boundary-page button\[disabled\], \.boundary-mask button\[disabled\] \{ opacity: 1; border-color: #E4DFD1; background: #E8E4D6; color: #676A5C;/);
  assert.doesNotMatch(wxss, /button\[disabled\][^}]+opacity: \.|\.confirm-button\[disabled\]/);
});

test('boundary editor keeps three tools and one fixed save action', () => {
  assert.match(wxml, /位置与边界/);
  assert.match(wxml, /class="editor-action danger" bindtap="del"/);
  assert.match(wxss, /\.boundary-page \.editor-action\.danger/);
  assert.doesNotMatch(wxml, /待同步|草稿已存本机/);
  assert.deepEqual([...wxml.matchAll(/class="mode-tab[^"]*" data-mode="(draw|walk|import)"/g)].map(match => match[1]), ['draw', 'walk', 'import']);
  assert.match(wxml, /<map id="boundary-map"/);
  assert.match(wxml, /<map id="boundary-map"[^>]*max-scale="\{\{20\}\}"/);
  assert.match(js, /scale: 18/);
  assert.match(wxml, /class="action-grid"/);
  assert.match(wxml, /class="walk-status-card"/);
  assert.match(wxml, /class="import-preview|class="map-shell import-preview/);
  assert.match(wxml, /class="editor-estimate"/);
  assert.match(wxml, /经营面积/);
  assert.match(wxml, /class="boundary-bottom-bar"/);
  assert.match(wxml, /id="plot-save"[^>]*bindtap="save"/);
  assert.doesNotMatch(wxml, /id="boundary-confirm"|bindtap="openBoundary"/);
  assert.match(wxss, /\.boundary-bottom-bar \{ position: fixed;/);
  assert.match(wxss, /padding-bottom: calc\(224rpx \+ env\(safe-area-inset-bottom\)\)/);
});

test('discard still confirms and unified save uses the existing boundary command pipeline', () => {
  assert.match(wxml, /wx:if="\{\{discardSheet\}\}"/);
  assert.match(wxml, /bindtap="confirmDiscard"/);
  assert.match(js, /boundary\.prepare\(this\._id, this\._version, this\._vertices, false, this\._source,/);
  assert.match(js, /return this\.sendPending\(\)/);
  assert.doesNotMatch(js, /commandId\s*:/);
});

test('unavailable walk and unverified imports stay honest and never use demo wording', () => {
  assert.match(wxml, /当前版本请使用地图手绘/);
  assert.match(wxml, /轮廓预览 · 未叠加卫星图/);
  assert.match(wxml, /精度未核验/);
  assert.match(wxml, /WGS 84/);
  assert.doesNotMatch(wxml, /演示中|演示数据|模拟定位/);
  assert.match(js, /walkAvailable: !!\(walk && walk\.available\(\)\)/);
  assert.match(js, /polygons: result\.error \|\| filePreview \? \[\]/);
});

test('walk has explicit start, pause, resume and end states', () => {
  const boundaryWxml = fs.readFileSync(require.resolve('../subpackages/plot/boundary.wxml'), 'utf8');
  for (const copy of ['开始绕地', '继续绕地', '重新绕地', '结束绕地', '绕地已结束']) assert.match(boundaryWxml, new RegExp(copy));
  assert.match(js, /本次绕地已结束，请检查边界、修点后再保存/);
  assert.match(js, /当前微信不支持前台连续定位，请先使用手绘/);
});

test('new plot flow keeps basic fields first and binds the skipped season to the plot', () => {
  const season = name => fs.readFileSync(require.resolve(`../pages/season-new/season-new.${name}`), 'utf8');
  assert.match(wxml, /第 1 步 · 基础资料/);
  assert.match(wxml, /class="boundary-section \{\{boundaryOpen \? 'is-open' : ''\}\}"/);
  assert.match(wxml, /bindtap="toggleBoundary"/);
  assert.doesNotMatch(wxml, /toggleStartSeason|保存后开一季/);
  assert.match(wxml, /开启种植季/);
  assert.match(season('wxml'), /fromCreate \? '完成开季' : '开始这一季'/);
  assert.match(season('wxml'), /bindtap="skipSeason">暂不开季，先看地块/);
  assert.match(season('wxml'), /地块已锁定/);
  assert.match(page('js'), /from=create/);
  assert.match(season('js'), /skipSeason\(\)/);
  assert.match(season('js'), /plot-detail\/plot-detail\?plotId=/);
});

test('hand drawing locates with high accuracy and zooms into the first tap before adding a point', () => {
  const boundaryJs = fs.readFileSync(require.resolve('../subpackages/plot/boundary.js'), 'utf8');
  const boundaryWxml = fs.readFileSync(require.resolve('../subpackages/plot/boundary.wxml'), 'utf8');
  assert.match(boundaryJs, /isHighAccuracy: true/);
  assert.match(boundaryJs, /highAccuracyExpireTime: 5000/);
  assert.match(boundaryWxml, /<map id="boundary-map"[^>]*show-location/);
  assert.match(js, /else this\.setData\(\{ latitude: value\[1\], longitude: value\[0\], scale: 18 \}, add\)/);
});

test('edge midpoint editing and the four-step guide are reachable from both drawing flows', () => {
  const boundaryWxml = fs.readFileSync(require.resolve('../subpackages/plot/boundary.wxml'), 'utf8');
  const guide = fs.readFileSync(require.resolve('../subpackages/plot/guide.wxml'), 'utf8');
  const app = JSON.parse(fs.readFileSync(require.resolve('../app.json'), 'utf8'));
  assert.match(js, /MIDPOINT_ID_BASE = 10000/);
  assert.match(js, /insertEdgePoint\(edgeIndex, value\)/);
  assert.match(boundaryWxml, /bindtap="openGuide">第一次画？看四步手绘教学/);
  assert.match(wxml, /class="draw-guide-link" data-from="edit" bindtap="openGuide">不会画？看四步手绘教学/);
  assert.ok(app.subpackages.find(item => item.root === 'subpackages/plot').pages.includes('guide'));
  for (const copy of ['沿边打点', '修边', '核对后继续', '不要交叉', '边上的小圆点']) assert.match(guide, new RegExp(copy));
});

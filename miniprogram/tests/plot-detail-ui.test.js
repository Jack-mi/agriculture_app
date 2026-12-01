const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Module = require('node:module');
const path = require('node:path');

const wxml = fs.readFileSync(require.resolve('../pages/plot-detail/plot-detail.wxml'), 'utf8');
const wxss = fs.readFileSync(require.resolve('../pages/plot-detail/plot-detail.wxss'), 'utf8');
const js = fs.readFileSync(require.resolve('../pages/plot-detail/plot-detail.js'), 'utf8');

test('plot detail keeps the map and one clear row for editing plots and recording farm work', () => {
  assert.match(wxss, /\.plot-map-hero \{[^}]*height: 704rpx/);
  assert.match(wxss, /\.map-fade \{[^}]*var\(--paper\) 97%/);
  assert.match(wxss, /\.plot-heading::before \{[^}]*top: calc\(var\(--map-overlap\) - 8rpx\);[^}]*background: var\(--paper\); pointer-events: none/);
  assert.doesNotMatch(wxml + wxss, /map-actions|patrol-button|boundary-button|画地块|巡田/);
  assert.match(wxml, /class="plot-actions"><view class="edit-button" bindtap="editPlot">✎ 编辑地块<\/view><view class="record-button" bindtap="record">＋ 记录农事<\/view>/);
  assert.doesNotMatch(wxml, /class="farm-actions"><view class="record-button"/);
  assert.match(wxml, /class="farm-actions"><picker[^>]*bindchange="recordAt"/);
  assert.equal((wxml.match(/bindtap="record"/g) || []).length, 1);
  assert.doesNotMatch(wxml, /openCurrent|进入种植季/);
  assert.match(js, /\/subpackages\/plot\/boundary\?id=/);
  assert.doesNotMatch(wxml, /map-plot-label/);
  assert.match(js, /scale: 18/);
  assert.match(js, /plot-vertex\.png/);
  assert.doesNotMatch(js, /moveToLocation/);
});

test('plot detail exposes all five entries and all in-page panels', () => {
  for (const title of ['最近农事', '地块天气', 'AI 参谋', '往期记录', '本季账本']) assert.ok(js.includes(title));
  for (const icon of ['clipboard_list_green.svg', 'cloud_sun_green.svg', 'sparkles_wheat.svg', 'history_green.svg', 'receipt_text_green.svg']) assert.ok(js.includes(icon));
  assert.doesNotMatch(js, /advisor-ai-fab\.png|rain_green\.svg|clock_green\.svg|book_green\.svg|note_green\.svg/);
  assert.match(wxss, /\.entry-icon image, \.entry-icon\.advisor image \{ width: 40rpx; height: 40rpx/);
  for (const segment of ['overview', 'farm', 'weather', 'history', 'ledger']) assert.match(wxml, new RegExp(`segment === '${segment}'`));
  assert.match(wxml, /class="season-card"/);
  assert.match(wxml, /class="panel-card ledger-summary"/);
  assert.match(wxml, /bindtap="addCost"/);
  assert.match(wxml, /bindtap="openCost"/);
  assert.doesNotMatch(wxml, /wx:else[^>]*wx:for/);
});

test('plot map reads and fits the saved polygon instead of substituting the current-location marker', () => {
  assert.match(wxml, /polygons="{{polygons}}"/);
  assert.match(wxml, /max-scale="\{\{20\}\}"/);
  assert.match(wxml, /include-points="{{fitBoundary \? boundaryPoints : \[\]}}"/);
  assert.match(js, /boundaryStore\.read\(session, this\.plotId\)/);
  assert.match(js, /hasBoundary: true[\s\S]*markers: \[\]/);
  assert.match(js, /weatherLatitude = hasLocation \? Number\(plot\.lat\) : null/);
  assert.match(js, /weatherLongitude = hasLocation \? Number\(plot\.lng\) : null/);
  assert.match(js, /weatherLatitude, weatherLongitude/);
});

test('plot detail has no demo facts and maps real backend fields with missing fallbacks', () => {
  assert.doesNotMatch(wxml + js, /东大块|小王庄村|今晚 19 点|演示中|未来 5 天无需再浇/);
  assert.match(wxml, /current\.conditionLabel/);
  assert.match(js, /weatherCode/);
  assert.match(wxml, /体感 \{\{current\.apparentTemperatureC/);
  assert.match(wxml, /seasonStage/);
  assert.match(wxml, /stage-track/);
  assert.match(js, /high: available\(row\.tmax\) \? row\.tmax : null/);
  assert.match(js, /operator: log\.operator \|\| '未填写'/);
});

test('plot detail ledger reads only the current season share through the real store and ledger range', () => {
  const storage = {};
  const previousWx = global.wx, previousApp = global.getApp;
  global.wx = {
    getStorageSync: key => storage[key], setStorageSync: (key, value) => { storage[key] = value; }, removeStorageSync: key => { delete storage[key]; },
    setNavigationBarTitle() {}, navigateTo() {}, pageScrollTo() {}
  };
  global.getApp = () => ({ globalData: {} });
  try {
    const { authenticate } = require('./account-test-db');
    authenticate('plot-detail-ui');
    const store = require('../utils/store');
    const U = require('../utils/util');
    U.today = () => '2026-11-05';
    store.replaceAll({ _owner: 'plot-detail-ui' });
    store.plots.save({ id: 'p1', name: '东地', area: 10 });
    store.plots.save({ id: 'p2', name: '西地', area: 20 });
    store.seasons.save({ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-10-01' });
    store.seasons.save({ id: 's2', plotId: 'p2', crop: 'wheat', sowDate: '2026-10-01' });
    store.executeBusiness('cost.create', { id: 'shared', dir: 'out', date: '2026-11-01', category: 'agri', subtypeName: '化肥', totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 4000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 6000, attributionState: 'active' }], settlement: { state: 'unknown' } });
    const filename = path.join(__dirname, '../pages/plot-detail/plot-detail.js');
    let definition;
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: Module.createRequire(filename), Page: value => { definition = value; }, wx: global.wx, getApp: global.getApp }, { filename });
    const page = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data)), setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback(); } });
    page.onLoad({ plotId: 'p1', view: 'ledger' });
    assert.equal(page.render(), true);
    assert.equal(page.data.brief.costText, '40');
    assert.equal(page.data.ledger.summary.expense, 40);
    assert.equal(page.data.ledger.records.length, 1);
    assert.equal(page.data.ledger.records[0].amountText, '40');
    assert.equal(page.data.ledger.perMuText, '4');
  } finally {
    global.wx = previousWx;
    global.getApp = previousApp;
  }
});

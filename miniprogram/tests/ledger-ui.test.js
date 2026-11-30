const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { authenticate } = require('./account-test-db');

const root = path.join(__dirname, '..');
const wxml = fs.readFileSync(path.join(root, 'pages/ledger/ledger.wxml'), 'utf8');
const wxss = fs.readFileSync(path.join(root, 'pages/ledger/ledger.wxss'), 'utf8');
const source = fs.readFileSync(path.join(root, 'pages/ledger/ledger.js'), 'utf8');
const storage = {};
const routes = [];

global.wx = {
  getStorageSync: key => storage[key],
  setStorageSync: (key, value) => { storage[key] = JSON.parse(JSON.stringify(value)); },
  removeStorageSync: key => { delete storage[key]; },
  navigateTo: options => routes.push(options.url),
  switchTab: options => routes.push(options.url),
  showActionSheet() {},
  showToast() {},
  stopPullDownRefresh() {}
};
global.getApp = () => ({ globalData: { online: false } });
authenticate('ledger-ui-fixture');
const store = require('../utils/store.js');
const U = require('../utils/util.js');

function loadPage() {
  const filename = path.join(root, 'pages/ledger/ledger.js');
  let definition;
  vm.runInNewContext(source, {
    require: Module.createRequire(filename), wx: global.wx, getApp: global.getApp,
    Page: value => { definition = value; }, setTimeout, clearTimeout, Date, Promise
  }, { filename });
  const page = Object.assign({}, definition, {
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback(); }
  });
  page.onLoad({});
  page.onShow();
  return page;
}

function event(dataset = {}, value = '') { return { currentTarget: { dataset }, detail: { value } }; }

function reset() {
  Object.keys(storage).forEach(key => delete storage[key]);
  routes.length = 0;
  authenticate('ledger-ui-fixture');
  store.replaceAll({ _owner: 'ledger-ui-fixture' });
  store.plots.save({ id: 'plot', name: '东地', area: 20 });
  store.seasons.save({ id: 'season', plotId: 'plot', crop: 'corn', sowDate: '2026-06-01' });
  U.today = () => '2026-11-23';
}

function addCost(id, state) {
  store.executeBusiness('cost.create', {
    id, dir: 'out', date: '2026-11-23', category: 'agri', subtypeName: id,
    totalCents: 10000, allocationLedger: [{ seasonId: 'season', originSeasonId: 'season', amountCents: 10000, attributionState: 'active' }],
    settlement: { state, party: '农资店' }
  });
}

test('账本页面顺序、头图和真实动作与设计契约一致', () => {
  assert.ok(fs.statSync(path.join(root, 'assets/heroes/ledger-hero.jpg')).size < 90000);
  assert.match(wxss, /\.ledger-hero \{[^}]*height: 416rpx/);
  assert.match(wxss, /\.ledger-content \{[^}]*margin-top: -144rpx/);
  assert.ok(wxml.indexOf('class="ledger-hero"') < wxml.indexOf('class="overview-card"'));
  assert.ok(wxml.indexOf('class="overview-card"') < wxml.indexOf('class="ledger-toolbar"'));
  // 欠款并入收支报表：账本页不再有独立的欠款入口
  for (const handler of ['pickScope', 'goReport', 'askLedger', 'goDue', 'onSearch', 'openFilter', 'setView', 'goCatchup', 'addCost', 'openCost']) {
    assert.match(wxml, new RegExp('bindtap="' + handler + '"'), handler);
  }
  assert.doesNotMatch(wxml, /id="ledger-debt"|bindtap="goDebt"/);
  assert.match(wxml, /bindtap="goReport"[^>]*aria-label="收支报表与欠款"/);
  assert.match(wxml, /bindtap="quickSettlement" data-k="unknown"/);
  // 行尾用箭头示意可点，进详情页再编辑，不在列表里塞按钮
  assert.match(wxml, /class="row-chev" aria-hidden="true">›</);
  assert.match(wxml, /待收[\s\S]*待付[\s\S]*结款未知/);
  assert.match(source, /k: 'list', n: '列表'[\s\S]*k: 'cal', n: '月历'[\s\S]*k: 'week', n: '周历'/);
  assert.doesNotMatch(source, /guest-sample|demo|mock/i);
  assert.doesNotMatch(source, /syncNow|sync\.flush\(\)|syncIssueCount|unsynced/);
  // 欠款入口并入收支报表后，这排从三个按钮变成两个
  assert.match(wxss, /\.overview-actions \{[^}]*grid-template-columns: 1fr 1\.55fr/);
  assert.match(wxss, /\.overview-action \{[^}]*box-sizing: border-box/);
  assert.match(wxss, /\.status-summary \{[^}]*box-sizing: border-box/);
  assert.match(wxml, /<view class="status-summary" bindtap="toggleStatus" role="button"/);
  assert.match(wxss, /\.srch \{[^}]*font-size: 28rpx/);
  // hand_coins_green.svg 随欠款按钮一起离开账本页，现在用在报表页的欠款分段里
  for (const icon of ['map_pinned_green.svg', 'trending_up_green.svg', 'sparkles_green.svg', 'bell_ring_wheat.svg', 'search_sub.svg', 'sliders_ink.svg', 'list_plus_green.svg']) {
    assert.ok(wxml.includes('/assets/icons/' + icon), icon);
  }
  assert.ok(fs.readFileSync(path.join(root, 'pages/report/report.wxml'), 'utf8').includes('/assets/icons/hand_coins_green.svg'));
  assert.doesNotMatch(wxml, /<button[^>]*class="overview-action/);
  assert.match(wxml, /<view class="record-button" bindtap="addCost"/);
  assert.match(wxml, /<view class="filter-button/);
  assert.doesNotMatch(wxml, /disabled="\{\{guest\}"/);
  assert.doesNotMatch(wxml, /待同步|同步问题|立即同步|去核对/);
});

test('结款未知与未结款快捷筛选使用真实账目和范围汇总', () => {
  reset();
  addCost('unknown', 'unknown');
  addCost('pending', 'unpaid');
  const page = loadPage();
  page.quickSettlement(event({ k: 'unknown' }));
  assert.equal(page.data.total.count, 1);
  assert.equal(page.data.days[0].items[0].id, 'unknown');
  assert.equal(page.data.days[0].items[0].badge.text, '结款未知');
  assert.equal(page.data.statusCount, 0);
  page.quickSettlement(event({ k: 'pending' }));
  assert.equal(page.data.total.count, 1);
  assert.equal(page.data.days[0].items[0].id, 'pending');
  assert.equal(page.data.days[0].items[0].badge.text, '待付');
  assert.equal(page.data.unsettled.payable, 100);
});

test('月历和周历只调整显示为周一起始，日期明细保留未知筛选', () => {
  reset();
  addCost('unknown', 'unknown');
  addCost('paid', 'paid');
  const page = loadPage();
  assert.equal(new Date(page.data.cal.cells[0].date.replace(/-/g, '/')).getDay(), 1);
  assert.deepEqual(Array.from(page.data.wk.cells, cell => cell.weekday), ['一', '二', '三', '四', '五', '六', '日']);
  assert.deepEqual(Array.from(page.data.wk.cells, cell => cell.date), [
    '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'
  ]);
  assert.equal(page.data.wk.title, '11月23日 – 11月29日');
  page.quickSettlement(event({ k: 'unknown' }));
  page.setData({ view: 'cal' });
  page.render();
  const index = page.data.cal.cells.findIndex(cell => cell.date === '2026-11-23');
  page.openDay(event({ i: index }));
  assert.equal(page.data.dayRows.length, 1);
  assert.equal(page.data.dayRows[0].id, 'unknown');
  page.openDay(event({ i: index }));
  assert.equal(page.data.day, null);
});

test('周历跨月仍按连续自然日期排列并显示同一范围', () => {
  reset();
  store.costs.save({ id: 'oct-week', date: '2026-10-26', cat: 'agri', allocations: [{ seasonId: 'season', amount: 10 }] });
  store.costs.save({ id: 'nov-week', date: '2026-11-01', cat: 'agri', allocations: [{ seasonId: 'season', amount: 100 }] });
  const page = loadPage();
  page.setData({ wkStart: '2026-10-25' });
  page.render();
  assert.deepEqual(Array.from(page.data.wk.cells, cell => cell.date), [
    '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01'
  ]);
  assert.equal(page.data.wk.title, '10月26日 – 11月1日');
  assert.equal(page.data.wk.cells[0].spend, 10);
  assert.equal(page.data.wk.cells[6].spend, 100);
  assert.equal(page.data.wk.expense, 110);
});

test('范围清空不丢地块，固定记账和连续补账仍进入原页面', () => {
  reset();
  const page = loadPage();
  page.setData({ f: Object.assign({}, page.data.f, { plotId: 'plot', currentGrowing: false, dir: 'out' }) });
  page.fClear();
  assert.equal(page.data.f.plotId, 'plot');
  assert.equal(page.data.f.dir, 'all');
  page.addCost();
  page.goCatchup();
  page.goReport();
  page.goDebt();
  // 收支报表与欠款现在是同一页；账本当前范围完整带过去，两处金额才对得上
  const carried = 'range=' + encodeURIComponent(JSON.stringify(page.range()));
  assert.deepEqual(routes, [
    '/pages/cost-edit/cost-edit', '/pages/cost-edit/cost-edit?batch=1',
    '/pages/report/report?' + carried, '/pages/report/report?view=debt&' + carried
  ]);
});

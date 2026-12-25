const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { authenticate } = require('./account-test-db');

const storage = {};
const state = { routes: [], modals: [], messages: [] };
global.wx = {
  getStorageSync: key => storage[key],
  setStorageSync: (key, value) => { storage[key] = JSON.parse(JSON.stringify(value)); },
  removeStorageSync: key => { delete storage[key]; },
  showToast: options => state.messages.push(options.title),
  showModal: options => state.modals.push(options),
  setNavigationBarTitle() {},
  navigateBack() {},
  navigateTo: options => state.routes.push(options),
  redirectTo: options => state.routes.push(options),
  switchTab: options => state.routes.push(options),
  showActionSheet: options => { state.action = options; },
  chooseLocation: options => { state.location = options; },
  getLocation: options => { state.currentLocation = options; },
  getSystemInfoSync: () => ({ windowHeight: 800 }),
  setTabBarBadge() {},
  removeTabBarBadge() {},
  stopPullDownRefresh() {}
};
global.getApp = () => ({ globalData: { online: false } });
authenticate('v5-fixture');
const store = require('../utils/store');
const domain = require('../utils/business-domain');
const U = require('../utils/util');
const C = require('../utils/const');
const pref = require('../utils/pref');
U.today = () => '2026-11-05';

function seed() {
  Object.keys(storage).forEach(key => delete storage[key]);
  state.routes.length = 0; state.modals.length = 0; state.messages.length = 0;
  authenticate('v5-fixture');
  U.today = () => '2026-11-05';
  store.replaceAll({ _owner: 'v5-fixture' });
  store.plots.save({ id: 'p1', name: '东地', area: 10 });
  store.plots.save({ id: 'p2', name: '西地', area: 20 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'corn', sowDate: '2026-06-01' });
  store.seasons.save({ id: 's2', plotId: 'p2', crop: 'corn', sowDate: '2026-06-01' });
}
const FINANCE_PAGES = new Set(['report', 'stock', 'recurring', 'tags', 'trash', 'funds', 'budget', 'keypanel', 'balance', 'ledger-settings']);
function page(name, query = {}) {
  const filename = FINANCE_PAGES.has(name)
    ? path.join(__dirname, '../subpackages/finance', name, name + '.js')
    : path.join(__dirname, '../pages', name, name + '.js');
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: Module.createRequire(filename), wx: global.wx, getApp: global.getApp, Page: value => { definition = value; }, setTimeout: () => 0, clearTimeout, Date, Promise }, { filename });
  const instance = Object.assign({}, definition, { data: JSON.parse(JSON.stringify(definition.data || {})), setData(patch, callback) {
    Object.entries(patch).forEach(([key, value]) => {
      const segments = key.replace(/\[(\d+)\]/g, '.$1').split('.');
      let target = this.data;
      segments.slice(0, -1).forEach(segment => { if (!target[segment]) target[segment] = {}; target = target[segment]; });
      target[segments.at(-1)] = value;
    });
    if (callback) callback();
  } });
  if (instance.onLoad) instance.onLoad(query);
  return instance;
}
const event = (dataset = {}, value) => ({ currentTarget: { dataset }, detail: { value } });
function cost(overrides = {}) {
  const payload = Object.assign({ id: 'sale', dir: 'in', date: '2026-10-01', category: 'grain', subtypeName: '卖粮', totalCents: 100000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 100000, attributionState: 'active' }], calc: { mode: 'fixed' }, settlement: { state: 'unknown' }, soldQtyJinDecimal: '1000', grainAllocations: [{ seasonId: 's1', quantityJinDecimal: '1000' }] }, overrides);
  store.executeBusiness('cost.create', payload);
  return store.costs.get(payload.id);
}

test('v5 keeps finance routes while the ledger exposes only core farmer tasks', () => {
  const app = require('../app.json');
  assert.ok(app.pages.includes('pages/plot-detail/plot-detail'));
  assert.ok(app.subpackages.some(pkg => pkg.root === 'subpackages/plot' && pkg.pages.includes('boundary')));
  assert.ok(app.subpackages.some(pkg => pkg.root === 'subpackages/guide' && pkg.pages.includes('guide')));
  assert.deepEqual(app.tabBar.list.map(item => item.text), ['参谋', '地块', '账本', '我的']);
  const financePkg = app.subpackages.find(pkg => pkg.root === 'subpackages/finance');
  assert.ok(financePkg);
  for (const name of ['report', 'stock', 'budget', 'funds', 'balance', 'recurring']) assert.ok(financePkg.pages.includes(`${name}/${name}`));
  // 欠款并入收支报表，不再是独立页面
  assert.ok(!app.pages.includes('pages/debt/debt'));
  const source = fs.readFileSync(path.join(__dirname, '../pages/ledger/ledger.wxml'), 'utf8');
  assert.match(source, /id="ledger-report"/);
  assert.doesNotMatch(source, /id="ledger-debt"|pages\/debt\/debt/);
  assert.doesNotMatch(source, /id="ledger-(?:stock|budget|funds|balance)"|class="reccard"/);
  assert.doesNotMatch(source, /农资与粮食/);
  assert.doesNotMatch(source, /范围内原账计一次|细分（可多选）|金额区间|只看带附件|只看关联记事/);
  assert.match(source, /bindtap="askLedger"/);
  assert.match(source, /bindconfirm="onSearch"/);
  assert.match(source, /class="srch-submit" bindtap="onSearch"><image src="\/assets\/icons\/search_sub\.svg"/);
});

test('plots opens the shared inventory while the ledger keeps only money tools', () => {
  seed();
  const plotsSource = fs.readFileSync(path.join(__dirname, '../pages/plots/plots.wxml'), 'utf8');
  assert.match(plotsSource, /class="card stock-entry" bindtap="goStock"/);
  assert.match(plotsSource, /农资与粮食/);
  assert.match(plotsSource, /查看全部库存和出入库记录/);
  const plots = page('plots');
  plots.goStock();
  assert.equal(state.routes.at(-1).url, '/subpackages/finance/stock/stock');
});

test('ledger search runs only on confirmation and simple filters stay relevant', () => {
  seed();
  cost();
  const ledger = page('ledger');
  ledger.onQ(event({}, '卖粮'));
  assert.equal(ledger.data.q, '');
  ledger.onSearch();
  assert.equal(ledger.data.q, '卖粮');
  assert.equal(ledger.data.total.count, 1);
  ledger.onQ(event({}, '不存在的账'));
  assert.equal(ledger.data.q, '卖粮');
  assert.equal(ledger.data.total.count, 1);
  ledger.onSearch();
  assert.equal(ledger.data.total.count, 0);
  ledger.fPickDir(event({ k: 'out' }));
  assert.equal(JSON.stringify(ledger.data.filterCats.map(item => item.key)), JSON.stringify(['agri', 'mach', 'labor']));
  ledger.fPickCat(event({ k: 'agri' }));
  assert.equal(JSON.stringify(ledger.data.f.cats), JSON.stringify(['agri']));
  ledger.fPickCat(event({ k: 'mach' }));
  assert.equal(JSON.stringify(ledger.data.f.cats), JSON.stringify(['mach']));
  ledger.fPickDir(event({ k: 'in' }));
  assert.equal(JSON.stringify(ledger.data.f.cats), JSON.stringify([]));
  assert.equal(JSON.stringify(ledger.data.filterCats.map(item => item.key)), JSON.stringify(['grain', 'subsidy']));
});

test('一分钱三块地分摊保留零份额合法归属和完整编辑预填', async () => {
  seed();
  store.plots.save({ id: 'p3', name: '第三块', area: 12 });
  store.seasons.save({ id: 's3', plotId: 'p3', crop: 'wheat', sowDate: '2026-01-01' });
  const editor = page('cost-edit', { seasonId: 's1' });
  editor.setData({ amountExpr: '0.01', picked: ['p1', 'p2', 'p3'], split: 'even', settlementState: 'unknown' });
  editor.recalc();
  await editor.save(false);
  const saved = store.costs.all()[0];
  assert.deepEqual(saved.allocationLedger.map(item => item.amountCents), [0, 0, 1]);
  assert.deepEqual(saved.allocationLedger.map(item => item.plotId), ['p1', 'p2', 'p3']);
});

test('未开季地块也能记支出并保留地块归属', async () => {
  seed();
  store.plots.save({ id: 'p3', name: '新地块', area: 12 });
  const editor = page('cost-edit');
  editor.setData({ amountExpr: '100', picked: ['p3'], settlementState: 'unknown' });
  editor.recalc();
  await editor.save(false);
  const saved = store.costs.all()[0];
  assert.equal(saved.allocationKind, 'plot');
  assert.equal(saved.allocationLedger[0].plotId, 'p3');
  assert.equal(saved.allocationLedger[0].seasonId, null);
  assert.equal(saved.totalCents, 10000, state.messages.join(' / '));
});

test('收支切换时重置为对应地块或种植季，不混用编号', () => {
  seed();
  const editor = page('cost-edit');
  editor.setData({ picked: ['p1', 'p2'] });
  editor.pickDir(event({ k: 'in' }));
  assert.equal(JSON.stringify(editor.data.picked), JSON.stringify(['s1']));
  editor.pickDir(event({ k: 'out' }));
  assert.equal(JSON.stringify(editor.data.picked), JSON.stringify(['p1']));
});

test('同一地块多季旧账只改备注时保留原始分季明细', async () => {
  seed();
  store.seasons.save({ id: 's1-old', plotId: 'p1', crop: 'wheat', sowDate: '2025-01-01', status: 'done', harvestDate: '2025-06-01' });
  const original = [{ seasonId: 's1-old', originSeasonId: 's1-old', amountCents: 4000, attributionState: 'active' }, { seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'active' }];
  store.executeBusiness('cost.create', { id: 'legacy-same-plot', dir: 'out', date: '2026-11-05', category: 'mach', subtypeName: '飞防', totalCents: 10000, allocationLedger: original, settlement: { state: 'unknown' } });
  store.executeBusiness('cost.create', { id: 'legacy-one', dir: 'out', date: '2026-11-05', category: 'agri', subtypeName: '化肥', totalCents: 9000, allocationLedger: [{ seasonId: 's2', originSeasonId: 's2', amountCents: 9000, attributionState: 'active' }], settlement: { state: 'unknown' } });
  store.executeBusiness('cost.create', { id: 'legacy-cross', dir: 'out', date: '2026-11-05', category: 'mach', subtypeName: '飞防', totalCents: 9000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 3000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 6000, attributionState: 'active' }], settlement: { state: 'unknown' } });
  const selected = editor => editor.data.allocView.filter(item => item.on).map(item => item.id).sort();
  const one = page('cost-edit', { id: 'legacy-one' });
  assert.deepEqual(one.data.picked, ['s2']);
  assert.deepEqual(selected(one), ['s2']);
  assert.equal(one.data.headLabel, '西地 · 玉米');
  const cross = page('cost-edit', { id: 'legacy-cross' });
  assert.deepEqual(cross.data.picked, ['s1', 's2']);
  assert.deepEqual(selected(cross), ['s1', 's2']);
  assert.equal(cross.data.headLabel, '2 个种植季');
  const editor = page('cost-edit', { id: 'legacy-same-plot' });
  assert.deepEqual(editor.data.picked, ['s1-old', 's1']);
  assert.equal(editor.data.manual['s1-old'], '40');
  assert.equal(editor.data.manual.s1, '60');
  assert.deepEqual(selected(editor), ['s1', 's1-old']);
  assert.equal(editor.data.headLabel, '2 个种植季');
  editor.setData({ note: '只更正备注' });
  await editor.save(false);
  assert.deepEqual(store.costs.get('legacy-same-plot').allocationLedger, original);
  assert.equal(store.costs.get('legacy-same-plot').note, '只更正备注');
  const dated = page('cost-edit', { id: 'legacy-same-plot' });
  state.messages.length = 0;
  dated.onDate({ detail: { value: '2026-11-04' } });
  await dated.save(false);
  const saved = store.costs.get('legacy-same-plot');
  assert.equal(saved.date, '2026-11-04');
  assert.deepEqual(saved.allocationLedger.map(item => [item.seasonId, item.amountCents]), [['s1-old', 4000], ['s1', 6000]]);
  assert.equal(state.messages.at(-1), '记好了');
});

test('已结清的账改大金额自动变成部分结，改到已结以下才拦，撤销付款后可改小', async () => {
  seed();
  store.executeBusiness('cost.create', { id: 'paid', dir: 'out', date: '2026-11-05', category: 'agri', subtypeName: '化肥', totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'paid', party: '老王', initialPayments: [{ id: 'pay1', amountCents: 10000, occurredOn: '2026-11-05', timePrecision: 'date' }] } });
  let editor = page('cost-edit', { id: 'paid' });
  editor.setData({ amountExpr: '120' });
  editor.recalc();
  await editor.save(false);
  let saved = store.costs.get('paid');
  assert.equal(saved.totalCents, 12000);
  assert.equal(domain.paidCents(saved), 10000);
  assert.equal(saved.settlement.state, 'partial');
  editor = page('cost-edit', { id: 'paid' });
  editor.setData({ amountExpr: '50' });
  editor.recalc();
  await editor.save(false);
  assert.match(state.messages.at(-1), /低于已结/);
  assert.equal(store.costs.get('paid').totalCents, 12000);
  store.executeBusiness('debt.unsettle', { costId: 'paid', paymentId: 'pay1' });
  editor = page('cost-edit', { id: 'paid' });
  editor.setData({ amountExpr: '80' });
  editor.recalc();
  await editor.save(false);
  saved = store.costs.get('paid');
  assert.equal(saved.totalCents, 8000);
  assert.equal(domain.paidCents(saved), 0);
  assert.equal(saved.allocationLedger.reduce((sum, item) => sum + item.amountCents, 0), 8000);
});

test('已有账标记已付走 debt.settle，撤销后恢复未付', () => {
  seed();
  store.executeBusiness('cost.create', { id: 'payflow', dir: 'out', date: '2026-11-05', category: 'agri', subtypeName: '化肥', totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unpaid', party: '老王' } });
  const editor = page('cost-edit', { id: 'payflow' });
  editor.openPayment();
  assert.equal(editor.data.sheet, 'payment');
  editor.setData({ 'payment.method': '现金', 'payment.date': '2026-11-05' });
  editor.savePayment();
  assert.equal(domain.paidCents(store.costs.get('payflow')), 10000);
  assert.equal(store.costs.get('payflow').settlements.length, 1);
  assert.equal(editor.data.remainingText, '0');
  assert.equal(editor.data.payments[0].method, '现金');
  const paymentId = store.costs.get('payflow').settlements[0].id;
  editor.removePayment({ currentTarget: { dataset: { id: paymentId } } });
  state.modals.at(-1).success({ confirm: true });
  assert.equal(domain.paidCents(store.costs.get('payflow')), 0);
  assert.equal(editor.data.remainingText, '100');
});

test('打开账单页只读，不改旧账任何字段', () => {
  seed();
  store.executeBusiness('cost.create', { id: 'readonly', dir: 'out', date: '2026-11-05', category: 'agri', subtypeName: '化肥', totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'unpaid', party: '老王' } });
  const before = JSON.stringify(store.costs.get('readonly'));
  page('cost-edit', { id: 'readonly' });
  assert.equal(JSON.stringify(store.costs.get('readonly')), before);
});

test('合并后的这笔账页展示结款流水、结款摘要和当前范围份额', () => {
  seed();
  store.executeBusiness('cost.create', { id: 'merged', dir: 'out', date: '2026-11-05', category: 'agri', subtypeName: '化肥', totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 10000, attributionState: 'active' }], settlement: { state: 'paid', party: '老王', initialPayments: [{ id: 'pay1', amountCents: 10000, occurredOn: '2026-11-05', timePrecision: 'date' }] } });
  const editor = page('cost-edit', { id: 'merged', range: encodeURIComponent(JSON.stringify({ filter: { seasonId: 's1' } })) });
  assert.equal(editor.data.payments.length, 1);
  assert.equal(editor.data.payments[0].amount, '100');
  assert.equal(editor.data.paidText, '100');
  assert.equal(editor.data.remainingText, '0');
  assert.equal(editor.data.scopeAmount, '100');
  assert.equal(editor.data.allocRows.length, 1);
});

test('跨种植季新建保留每季金额，模式切换不丢各地选择', async () => {
  seed();
  store.seasons.save({ id: 's1-old', plotId: 'p1', crop: 'wheat', sowDate: '2025-01-01', status: 'done', harvestDate: '2025-06-01' });
  const editor = page('cost-edit');
  const initialPicked = editor.data.picked.slice();
  editor.switchAllocationMode(event({ k: 'season' }));
  assert.equal(JSON.stringify(editor.data.picked.slice().sort()), JSON.stringify(['s1', 's2']));
  editor.setData({ picked: ['s1-old', 's1'], split: 'manual', manual: { 's1-old': '40', s1: '60' }, amountExpr: '100', settlementState: 'unknown' });
  editor.recalc();
  await editor.save(false);
  const saved = store.costs.all()[0];
  assert.equal(saved.allocationKind, 'season');
  assert.deepEqual(saved.allocationLedger.map(item => [item.seasonId, item.amountCents]), [['s1-old', 4000], ['s1', 6000]]);
  const merged = page('cost-edit', { id: saved.id });
  assert.equal(merged.data.isEdit, true);
  assert.equal(merged.data.allocRows.length, 2);
  editor.switchAllocationMode(event({ k: 'plot' }));
  assert.equal(JSON.stringify(editor.data.picked), JSON.stringify(initialPicked));
});

test('共用账被删季份额保留，原账仍可更正备注和当前季金额', async () => {
  seed();
  store.executeBusiness('cost.create', { id: 'shared', dir: 'out', date: '2026-11-05', category: 'mach', subtypeName: '飞防', totalCents: 10000, splitMode: 'manual', allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 6000, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 4000, attributionState: 'active' }], settlement: { state: 'unpaid', party: '机手' } });
  store.executeBusiness('season.remove', { seasonId: 's1' });
  const editor = page('cost-edit', { id: 'shared' });
  editor.setData({ note: '仅更正备注' });
  await editor.save(false);
  assert.equal(store.costs.get('shared').note, '仅更正备注');
  assert.equal(domain.totalCents(store.costs.get('shared')), 10000);
  assert.deepEqual(domain.ledgerOf(store.costs.get('shared')).map(allocation => allocation.amountCents).sort((left, right) => left - right), [4000, 6000]);
  assert.equal(domain.ledgerOf(store.costs.get('shared')).find(allocation => allocation.seasonId === 's1').attributionState, 'deletedSeason');
});
test('v5 has no restored homepage warning strip or sug and uses truthful task empty state', () => {
  const source = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  assert.match(source, /暂时没有待办/);
  assert.doesNotMatch(source, /class="(?:alertbar|sug)|今天地里没有要紧的事/);
  assert.match(source, /data-kind="\{\{item.kind\}\}"/);
});
test('T03最近记录按kind和原编号跳转，返回保留工作台位置且不重建账或农事', () => {
  seed();
  store.costs.save({ id: 'recent-cost:one', seasonId: 's1', date: '2026-11-05', cat: 'mach', sub: '飞防', allocations: [{ seasonId: 's1', amount: 100 }] });
  store.logs.save({ id: 'recent-log:one', seasonId: 's1', date: '2026-11-05', ops: ['巡田'], text: '原巡田记录' });
  const home = page('index'); home.render();
  const original = JSON.parse(JSON.stringify({ costs: store.db().costs, logs: store.db().logs }));
  home.onHomeScroll({ detail: { scrollTop: 215 } });
  for (const [kind, id, target] of [['cost', 'recent-cost:one', 'cost-edit'], ['log', 'recent-log:one', 'log-edit']]) {
    assert.ok(home.data.recent.some(record => record.kind === kind && record.id === id));
    home.goRecent(event({ kind, id })); home.onHide();
    const route = state.routes.at(-1).url;
    assert.equal(route, '/pages/' + target + '/' + target + '?id=' + encodeURIComponent(id));
    const detail = page(target, { id });
    assert.equal(detail.data.id || detail.data.c.id, id);
    home.render();
    assert.equal(home.data.homeScrollTop, 215);
  }
  assert.deepEqual(JSON.parse(JSON.stringify({ costs: store.db().costs, logs: store.db().logs })), original);
});
test('T44旧advisor/cost/log/wx和新命名入口均保留同一往季身份', () => {
  seed();
  store.seasons.save({ id: 's1', status: 'done', harvestDate: '2026-09-01', yieldJin: 1000 });
  for (const [tab, expected] of [['advisor', 'advisor'], ['cost', 'cost'], ['log', 'log'], ['wx', 'wx'], ['overview', 'advisor'], ['ledger', 'cost'], ['weather', 'wx']]) {
    const season = page('season', { id: 's1', tab });
    assert.equal(season.data.id, 's1');
    assert.equal(season.data.tab, expected);
    season.render();
    assert.equal(season.data.season.id, 's1');
    assert.equal(season.data.season.status, 'done');
  }
});

test('merged bill page keeps scope share and calc explanation as caption lines', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/cost-edit/cost-edit.wxml'), 'utf8');
  assert.match(markup, /当前范围份额 ¥\{\{scopeAmount\}\}/);
  assert.match(markup, /wx:if="\{\{calcText\}\}" class="caption"/);
});

test('homepage todo redesign uses full-width restrained rows with title before source and stable targets', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const design = fs.readFileSync(path.join(__dirname, '../../docs/design/田祖记-AI全模块实施设计稿-v5.html'), 'utf8');
  assert.match(markup, /wx:for="{{homeTaskRows}}" wx:key="id" class="home-todo-row" bindtap="goTask"/);
  assert.ok(markup.indexOf('class="home-todo-title"') < markup.indexOf('{{item.sourceLabel}}'));
  assert.match(design, /\.home-todo-row\{[^}]*display:flex;[^}]*width:100%/);
  assert.doesNotMatch(design, /<h2>已登记的待办<\/h2>/);
  assert.ok(markup.indexOf('class="home-todos"') < markup.indexOf('class="manual-actions"'));
  const homeDesign = design.slice(design.lastIndexOf('home=function(){'));
  assert.ok(design.lastIndexOf('home=function(){') >= 0);
  assert.ok(homeDesign.indexOf('class="quick-grid"') < homeDesign.indexOf('class="home-todos"'));
  seed();
  store.tasks.save({ id: 'user-todo', seasonId: 's1', plotId: 'p1', title: '核对飞防费用', dueStart: '2026-11-05', dueEnd: '2026-11-05', source: 'user', status: 'open' });
  store.tasks.save({ id: 'rule-todo', seasonId: 's1', plotId: 'p1', title: '查看出苗', dueStart: '2026-11-06', dueEnd: '2026-11-06', source: 'stage', status: 'open' });
  const home = page('index'); home.render();
  assert.ok(home.data.homeTaskCount >= 2);
  assert.equal(home.data.homeTaskRows.find(item => item.id === 'user-todo').sourceLabel, '你安排的');
  assert.equal(home.data.homeTaskRows.find(item => item.id === 'user-todo').dateLabel, '今天');
  assert.equal(home.data.homeTaskRows.find(item => item.id === 'rule-todo').dateLabel, '明天');
  for (let index = 0; index < 3; index++) store.tasks.save({ id: 'more-todo-' + index, seasonId: 's1', plotId: 'p1', title: '其他待办 ' + index, dueStart: '2026-11-07', dueEnd: '2026-11-07', source: 'user', status: 'open' });
  home.render();
  assert.equal(home.data.homeTaskRows.length, 3);
  home.toggleHomeTasks();
  assert.equal(home.data.homeTaskRows.length, home.data.homeTaskCount);
  home.toggleHomeTasks();
  assert.equal(home.data.homeTaskRows.length, 3);
});

test('homepage proactive insight uses real task and plot weather, expands evidence and preserves explicit actions', () => {
  seed();
  store.plots.save({ id: 'p1', lat: 30, lng: 120 });
  store.tasks.save({ id: 'insight-task', seasonId: 's1', plotId: 'p1', title: '查苗', dueStart: '2026-11-05', dueEnd: '2026-11-05', source: 'user', status: 'open' });
  wx.setStorageSync('guyuji_fc_p1', { date: '2026-11-05', days: [{ date: '2026-11-05', tmin: 16, tmax: 25, p: 0, wind: 2 }], plotId: 'p1', owner: 'v5-fixture', lat: 30, lng: 120 });
  const home = page('index');
  home.render();
  assert.equal(home.data.homeInsight.taskId, 'insight-task');
  assert.match(home.data.homeInsight.title, /今天无雨.*查苗/);
  assert.match(home.data.homeInsight.evidence[1].text, /16–25°C.*无雨/);
  assert.equal(home.data.homeInsightEvidenceOpen, false);
  home.toggleHomeInsight();
  assert.equal(home.data.homeInsightEvidenceOpen, true);
  home.homeInsightPrimary();
  assert.equal(state.routes.at(-1).url, '/pages/task/task?id=insight-task');
  let follow;
  home.selectComponent = () => ({ openHomeIntent: (intent, options) => { follow = { intent, options }; } });
  const routeCount = state.routes.length;
  home.homeInsightFollow();
  assert.equal(follow.intent, 'advisor');
  assert.match(follow.options.prompt, /东地.*查苗/);
  assert.equal(state.routes.length, routeCount);
});

test('homepage insight rejects forecast cache from another owner or plot location', () => {
  for (const mismatch of [{ owner: 'another-account', lat: 30, lng: 120 }, { owner: 'v5-fixture', lat: 31, lng: 120 }]) {
    seed();
    store.plots.save({ id: 'p1', lat: 30, lng: 120 });
    store.tasks.save({ id: 'insight-task', seasonId: 's1', plotId: 'p1', title: '查苗', dueStart: '2026-11-05', dueEnd: '2026-11-05', source: 'user', status: 'open' });
    wx.setStorageSync('guyuji_fc_p1', { date: '2026-11-05', days: [{ date: '2026-11-05', tmin: 16, tmax: 25, p: 0 }], plotId: 'p1', ...mismatch });
    const home = page('index');
    home.render();
    assert.match(home.data.homeInsight.evidence[1].text, /待更新.*未使用当前位置天气代替/);
    assert.doesNotMatch(home.data.homeInsight.title, /今天无雨/);
  }
});
test('alert missing forecast has an actionable empty view instead of a blank return', () => {
  seed();
  const alert = page('alert', { seasonId: 's1' });
  assert.equal(alert.data.a, null);
  alert.goWeather();
  assert.match(state.routes.at(-1).url, /season\/season\?id=s1&tab=wx/);
  const markup = fs.readFileSync(path.join(__dirname, '../pages/alert/alert.wxml'), 'utf8');
  assert.match(markup, /暂时没有可展示的预警/);
  assert.match(markup, /不代表没有天气风险/);
});

test('harvest defaults to harvest only and preserves existing sale and payments', () => {
  seed(); cost();
  store.seasons.save({ id: 's1', status: 'done', harvestDate: '2026-09-01', yieldJin: 1000, saleCostId: 'sale' });
  const before = JSON.stringify(store.costs.get('sale'));
  const harvest = page('harvest', { id: 's1' });
  assert.equal(harvest.data.withIncome, false);
  harvest.onYield(event({}, '1200'));
  harvest.save();
  assert.equal(store.seasons.get('s1').yieldJin, 1200);
  assert.equal(JSON.stringify(store.costs.get('sale')), before);
  assert.equal(store.costs.all().length, 1);
});
test('harvest independent sold quantity and partial payment produce one sale only', () => {
  seed();
  const harvest = page('harvest', { id: 's1' });
  harvest.setData({ yieldJin: '2000', date: '2026-09-01', withIncome: true, saleSelection: 'new', soldQty: '400', price: '1.5', saleAmount: '600', settle: 'partial', paidAmount: '200', party: '粮站', saleDate: '2026-10-01', paymentDate: '2026-10-02' });
  harvest.save();
  assert.equal(store.seasons.get('s1').yieldJin, 2000);
  const sale = store.costs.all()[0];
  assert.ok(sale, state.messages.join(' / '));
  assert.equal(sale.soldQtyJinDecimal, '400');
  assert.equal(domain.paidCents(sale), 20000);
  assert.equal(domain.remainingCents(sale), 40000);
  assert.equal(sale.date, '2026-10-01');
  assert.equal(sale.settlements[0].occurredOn, '2026-10-02');
  harvest.save(); assert.equal(store.costs.all().length, 1);
});
test('harvest batch identifies each original season, no total copied between seasons', () => {
  seed();
  const harvest = page('harvest', { id: 's1' });
  harvest.setData({ rows: [{ seasonId: 's1', plotId: 'p1', date: '2026-09-01', jin: '1000' }, { seasonId: 's2', plotId: 'p2', date: '2026-09-02', jin: '500' }] });
  harvest.save();
  assert.equal(store.seasons.get('s1').yieldJin, 1000);
  assert.equal(store.seasons.get('s2').yieldJin, 500);
});
test('legacy harvest row without season identity cannot silently update another season', () => {
  seed();
  const harvest = page('harvest', { id: 's1' });
  harvest.setData({ rows: [{ plotId: 'p2', date: '2026-09-01', jin: '500' }] });
  harvest.save();
  assert.equal(store.seasons.get('s1').status, 'growing');
  assert.equal(store.seasons.get('s2').status, 'growing');
});
test('cost fixed migration preserves independent sold quantity and clears old calc fields', async () => {
  seed();
  cost({ calc: { mode: 'perJin', unitPriceDecimal: '1', quantityDecimal: '1000' } });
  const editor = page('cost-edit', { id: 'sale' });
  editor.pickMode(event({ m: 'fixed' }));
  editor.setData({ amountExpr: '1200' }); editor.recalc();
  await editor.save(false);
  const saved = store.costs.get('sale');
  assert.equal(saved.totalCents, 120000, state.messages.join(' / '));
  assert.deepEqual(saved.calc, { mode: 'fixed' });
  assert.equal(saved.soldQtyJinDecimal, '1000');
  assert.equal(domain.grainQuantity(saved, 's1').quantity, 1000);
});
test('cost five modes remain and perJin does not default to harvested quantity', () => {
  seed(); store.seasons.save({ id: 's1', yieldJin: 2000 });
  const editor = page('cost-edit', { seasonId: 's1' });
  editor.pickMode(event({ m: 'perJin' }));
  assert.equal(editor.data.qtyExpr, '');
  assert.deepEqual([...new Set(C.CALC_MODES.concat(C.INCOME_CALC_MODES).map(item => item.key))].sort(), ['fixed', 'perDay', 'perJin', 'perMu', 'perMuPrice'].sort());
});
test('cost saves a comma-formatted amount from raw numeric value, not formatted text', async () => {
  seed();
  const editor = page('cost-edit', { seasonId: 's1' });
  editor.setData({ mode: 'fixed', field: 'amount', amountExpr: '15120' }); editor.recalc();
  assert.equal(editor.data.totalText, '15,120');
  await editor.save(false);
  assert.equal(store.costs.all()[0].totalCents, 1512000, state.messages.join(' / '));
});
test('取消对方编辑不改动原值', () => {
  seed();
  const editor = page('cost-edit', { seasonId: 's1' });
  editor.setData({ party: '原买方' });
  editor.openParty(); editor.setData({ party: '误填' }); editor.closeSheet();
  assert.equal(editor.data.party, '原买方');
});
test('附件选择失败保留已填内容，用户取消不重复提示', () => {
  seed();
  const editor = page('cost-edit', { seasonId: 's1' });
  editor.setData({ note: '已填备注', amountExpr: '12' });
  wx.chooseMedia = options => options.fail({ errMsg: 'chooseMedia:fail auth deny' });
  editor.addAtt();
  assert.equal(editor.data.note, '已填备注');
  assert.equal(editor.data.amountExpr, '12');
  assert.equal(state.messages.at(-1), '图片未选中，请重试');
  const count = state.messages.length;
  wx.chooseMedia = options => options.fail({ errMsg: 'chooseMedia:fail cancel' });
  editor.addAtt();
  assert.equal(state.messages.length, count);
});
test('catchup opens the first missing date and preserves each date draft when date picker changes', () => {
  seed();
  store.seasons.save({ id: 's1', sowDate: '2026-11-01' });
  const editor = page('cost-edit', { seasonId: 's1', batch: '1' });
  assert.equal(editor.data.date, editor.data.batchDays[0]);
  editor.setData({ amountExpr: '30', note: '第一天', settlementState: 'unpaid', payNow: false, party: '供货人' }); editor.recalc();
  editor.onDate(event({}, '2026-11-02'));
  editor.setData({ amountExpr: '40', note: '第二天' }); editor.recalc();
  editor.onDate(event({}, '2026-11-01'));
  assert.equal(editor.data.amountExpr, '30');
  assert.equal(editor.data.note, '第一天');
  assert.equal(editor.data.party, '供货人');
  assert.equal(editor.data.settlementState, 'unpaid');
});
test('catchup retains per-date unsaved input after page unload and isolates account/epoch', () => {
  seed();store.seasons.save({ id:'s1',sowDate:'2026-11-01' });
  const query={seasonId:'s1',batch:'1'};
  const editor=page('cost-edit',query);
  editor.setData({ amountExpr:'12.34',note:'第一天',party:'老王',settlementState:'unpaid',payNow:false,attachments:[{localPath:'wxfile://draft',name:'收据'}] });editor.recalc();
  editor.onDate(event({},'2026-11-02'));
  editor.setData({amountExpr:'56.78',note:'第二天',mode:'fixed'});editor.recalc();editor.onUnload();
  const before=domain.fingerprint(store.db());
  const restored=page('cost-edit',query);
  assert.equal(restored.data.date,'2026-11-02');assert.equal(restored.data.amountExpr,'56.78');assert.equal(restored.data.note,'第二天');
  restored.onDate(event({},'2026-11-01'));
  assert.equal(restored.data.amountExpr,'12.34');assert.equal(restored.data.party,'老王');assert.equal(restored.data.settlementState,'unpaid');
  assert.equal(restored.data.attachments[0].localPath,'wxfile://draft');
  assert.equal(domain.fingerprint(store.db()),before);assert.equal(store.costs.all().length,0);
  wx.setStorageSync('guyuji_account_epoch_v5-fixture',2);
  const recreated=page('cost-edit',query);assert.equal(recreated.data.amountExpr,'');assert.equal(recreated.data.note,'');
});
test('catchup last-day navigation does not report unrecorded days complete or erase input', () => {
  seed();store.seasons.save({id:'s1',sowDate:'2026-11-05'});
  const editor=page('cost-edit',{seasonId:'s1',batch:'1'});
  editor.setData({amountExpr:'10',note:'最后一天未保存'});editor.recalc();editor.batchNext();
  assert.match(state.messages.at(-1),/最后一天.*未保存/);
  const restored=page('cost-edit',{seasonId:'s1',batch:'1'});
  assert.equal(restored.data.amountExpr,'10');assert.equal(store.costs.all().length,0);
});
test('catchup saved date is removed from drafts and completed batch cannot restore duplicate input', async () => {
  seed();store.seasons.save({id:'s1',sowDate:'2026-11-05'});
  const query={seasonId:'s1',batch:'1'},editor=page('cost-edit',query);
  editor.setData({amountExpr:'10',settlementState:'unknown'});editor.recalc();editor.onHide();
  const key=editor._batchStorageKey;assert.ok(storage[key]);
  await editor.save(false);assert.equal(store.costs.all().length,1,state.messages.join(' / '));
  assert.equal(storage[key],undefined);editor.onUnload();assert.equal(storage[key],undefined);
  const next=page('cost-edit',query);assert.equal(next.data.amountExpr,'');assert.equal(next.data.batchTotal,0);
});
test('late catchup unload after account change cannot write a new account draft', () => {
  seed();store.seasons.save({id:'s1',sowDate:'2026-11-01'});
  const editor=page('cost-edit',{seasonId:'s1',batch:'1'});
  editor.setData({amountExpr:'30',note:'旧账号'});editor.recalc();editor.onHide();
  const before=JSON.stringify(storage[editor._batchStorageKey]);
  wx.setStorageSync('guyuji_openid','other');
  editor.setData({amountExpr:'999',note:'迟到'});editor.onUnload();
  assert.equal(JSON.stringify(storage[editor._batchStorageKey]),before);
});
test('saving one catchup date restores the next unsaved date rather than overwriting its draft', async () => {
  seed();store.seasons.save({id:'s1',sowDate:'2026-11-04'});
  const query={seasonId:'s1',batch:'1'},editor=page('cost-edit',query);
  editor.onKey({detail:{expr:'10',value:10}});editor.onNote(event({},'第一天'));
  editor.batchNext();editor.onKey({detail:{expr:'20',value:20}});editor.onNote(event({},'第二天'));
  editor.batchPrev();await editor.save(false);
  assert.equal(store.costs.all().length,1,state.messages.join(' / '));
  assert.equal(editor.data.date,'2026-11-05');assert.equal(editor.data.amountExpr,'20');assert.equal(editor.data.note,'第二天');
  assert.equal(storage[editor._batchStorageKey].drafts['2026-11-04'],undefined);
  editor.onUnload();const restored=page('cost-edit',query);
  assert.equal(restored.data.amountExpr,'20');assert.equal(restored.data.note,'第二天');
});

test('ordinary and catchup keypad completion retain arithmetic, manual allocation and actual settlement', async () => {
  for (const batch of [false, true]) {
    seed(); store.seasons.save({ id: 's1', sowDate: '2026-11-04' });
    const editor = page('cost-edit', { seasonId: 's1', ...(batch ? { batch: '1' } : {}) });
    editor.onKey({ detail: { expr: '10+20', value: 30 } });
    editor.setData({ picked: ['p1', 'p2'], split: 'manual', manual: { p1: '10', p2: '20' }, payNow: false, pendingPayments: [{ id: 'pay1', amountCents: 500, occurredOn: '2026-11-04', method: '现金' }], party: '供货人' });
    editor.recalc();
    const save = editor.save;
    let completion;
    editor.save = function(again) { completion = save.call(this, again); return completion; };
    const date = editor.data.date;
    editor.onKeyDone();
    await completion;
    const saved = store.costs.all()[0];
    assert.ok(saved, state.messages.join(' / '));
    assert.equal(saved.totalCents, 3000);
    assert.equal(saved.date, date);
    assert.deepEqual(saved.allocationLedger.map(item => item.amountCents), [1000, 2000]);
    assert.equal(domain.paidCents(saved), 500);
    assert.equal(saved.settlements[0].occurredOn, '2026-11-04');
    assert.equal(store.costs.all().length, 1);
    if (batch) assert.equal(editor.data.date, '2026-11-05');
  }
});
test('catchup storage failure leaves current input intact and externally recorded days do not consume unsaved drafts', () => {
  seed();store.seasons.save({id:'s1',sowDate:'2026-11-01'});
  const query={seasonId:'s1',batch:'1'},editor=page('cost-edit',query);
  const original=wx.setStorageSync;wx.setStorageSync=()=>{throw Error('storage_full');};
  try{editor.onKey({detail:{expr:'30',value:30}});assert.equal(editor.data.amountExpr,'30');assert.match(state.messages.at(-1),/未保存.*留在本页/);}finally{wx.setStorageSync=original;}
  editor.onHide();
  store.costs.save({id:'external-save',date:'2026-11-01',cat:'agri',allocations:[{seasonId:'s1',amount:30}]});
  const restored=page('cost-edit',query);assert.equal(restored.data.date,'2026-11-01');assert.equal(restored.data.amountExpr,'30');
  assert.equal(store.costs.all().length,1);
});
test('catchup manual and even splits survive unload and save the original cents', async () => {
  for (const split of ['manual', 'even']) {
    seed();store.seasons.save({id:'s1',sowDate:'2026-11-05'});
    const query={seasonId:'s1',batch:'1'},editor=page('cost-edit',query);
    editor.setData({amountExpr:'100',picked:['p1','p2'],split,manual:{p1:'90',p2:'10'},settlementState:'unknown'});
    editor.recalc();editor.onUnload();
    const restored=page('cost-edit',query);
    assert.equal(restored.data.split,split);
    await restored.save(false);
    assert.deepEqual(store.costs.all()[0].allocationLedger.map(item=>item.amountCents),split==='manual'?[9000,1000]:[5000,5000]);
  }
});
test('catchup split mode stays with its own date when switching between manual and even', () => {
  seed();store.seasons.save({id:'s1',sowDate:'2026-11-04'});
  const query={seasonId:'s1',batch:'1'},editor=page('cost-edit',query);
  editor.setData({amountExpr:'100',picked:['p1','p2'],split:'manual',manual:{p1:'90',p2:'10'}});editor.recalc();
  editor.batchNext();editor.setData({amountExpr:'100',split:'even'});editor.recalc();editor.onUnload();
  const restored=page('cost-edit',query);
  assert.equal(restored.data.split,'even');
  restored.batchPrev();assert.equal(restored.data.split,'manual');assert.deepEqual(restored.data.manual,{p1:'90',p2:'10'});
  restored.batchNext();assert.equal(restored.data.split,'even');
});
test('catchup explicitly chosen recorded-day draft survives restart and another day save without duplicate writes', async () => {
  seed();store.seasons.save({id:'s1',sowDate:'2026-11-04'});
  store.costs.save({id:'existing',date:'2026-11-05',cat:'agri',allocations:[{seasonId:'s1',amount:5}]});
  const query={seasonId:'s1',batch:'1'},editor=page('cost-edit',query);
  editor.setData({amountExpr:'10'});editor.recalc();
  editor.onDate(event({},'2026-11-05'));
  editor.setData({amountExpr:'75',note:'当日另一笔未保存',attachments:[{localPath:'wxfile://second',name:'另一张收据'}]});editor.recalc();editor.onUnload();
  const restored=page('cost-edit',query);
  assert.equal(restored.data.date,'2026-11-05');assert.equal(restored.data.amountExpr,'75');assert.equal(restored.data.attachments[0].localPath,'wxfile://second');
  assert.equal(store.costs.all().length,1);
  restored.batchPrev();await restored.save(false);
  assert.equal(store.costs.all().length,2);assert.equal(store.costs.get('existing').allocations[0].amount,5);
  assert.equal(restored.data.date,'2026-11-05');assert.equal(restored.data.amountExpr,'75');assert.equal(restored.data.note,'当日另一笔未保存');
  restored.onUnload();assert.equal(page('cost-edit',query).data.amountExpr,'75');
});

test('stale cost editor keeps input and does not overwrite a changed original record', async () => {
  seed(); cost();
  const editor = page('cost-edit', { id: 'sale' });
  store.executeBusiness('cost.update', { id: 'sale', patch: { note: '另一处已修改' } });
  editor.setData({ amountExpr: '1200' }); editor.pickMode(event({ m: 'fixed' })); editor.recalc();
  await editor.save(false);
  assert.equal(store.costs.get('sale').note, '另一处已修改');
  assert.equal(store.costs.get('sale').totalCents, 100000);
  assert.equal(editor.data.amountExpr, '1200');
});
test('AI cost.update modifies only the draft and returns for explicit confirmation', async () => {
  seed();
  cost({ note: '原备注', accountKey: 'cash' });
  const entry = require('../utils/advisor-entry');
  const card = { id: 'card-update', type: 'cost.update', payload: { costId: 'sale', patch: { note: '参谋更正' } } };
  const token = entry.putDraft({ kind: 'cost', card, context: { sourcePage: 'ledger' }, payload: card.payload });
  const editor = page('cost-edit', { draftToken: token });
  assert.equal(editor.data.id, 'sale'); assert.equal(editor.data.isEdit, true);
  assert.equal(editor.data.note, '参谋更正'); assert.equal(editor.data.total, 1000);
  assert.equal(editor.data.account, 'cash'); assert.equal(editor.data.picked[0], 's1');
  const chat = require('../utils/chat');
  const original = entry.updateDraft;
  let received;
  entry.updateDraft = (draft, payload) => { received = { draft, payload }; return original(draft, payload); };
  try { await editor.save(false); }
  finally { entry.updateDraft = original; }
  assert.equal(received.draft.card.id, 'card-update');
  assert.equal(received.payload.costId, 'sale');
  assert.equal(received.payload.patch.totalCents, 100000);
  assert.equal(received.payload.patch.category, 'grain');
  assert.equal(received.payload.patch.soldQtyJinDecimal, '1000');
  assert.equal(store.costs.all().length, 1);
  assert.equal(store.costs.get('sale').note, '原备注');
  assert.ok(state.messages.includes('草稿已修改，返回参谋核对确认'));
});
test('budget chooses one explicit basis and retains category summary when collapsed', () => {
  seed();
  const budget = page('budget', { seasonId: 's1' }); budget.render();
  budget.onIn(event({ k: 'total' }, '1000')); budget.save();
  assert.equal(store.seasons.budget('s1').total, 1000);
  budget.onIn(event({ k: 'perMu' }, '50')); budget.save();
  assert.equal(store.seasons.budget('s1').perMu, 50);
  assert.equal(store.seasons.budget('s1').total, 0);
});

test('AI农事修改不扣库存不完成任务，只返回新版草稿并保留取消路径', async () => {
  seed();
  const entry = require('../utils/advisor-entry'), chatlog = require('../utils/chatlog');
  const context = { seasonId: 's1', sourcePage: 'season' };
  const card = { id: 'log-draft', type: 'log.create', payload: { seasonIds: ['s1'], date: '2026-11-05', ops: ['巡田'], text: '原草稿', stockChoice: 'recordOnly', materials: [] } };
  chatlog.save(context, { msgs: [{ id: 'ai-draft', role: 'ai', text: '请核对', cards: [card] }], cards: { [card.id]: card } });
  const editor = page('log-edit', { draftToken: entry.putDraft({ kind: 'log', card, context, payload: card.payload }) });
  editor.onShow();
  editor.setData({ text: '用户修改后的实情' });
  const before = store.business.pending().length;
  await editor.save();
  assert.equal(store.db().logs.length, 0);
  assert.equal(store.business.pending().length, before);
  const updated = chatlog.load(context).cards[card.id];
  assert.equal(updated.payload.text, '用户修改后的实情', state.messages.join(' / '));
  assert.equal(updated.draftVersion, 2);
  assert.match(updated.draftHash, /^[a-f0-9]{16}$/);
});

test('AI log.update完整预填原记录和新版patch，不把未改字段清空', () => {
  seed();
  const domain = require('../utils/business-domain');
  store.executeBusiness('log.create', { id: 'oldlog', seasonId: 's1', date: '2026-11-01', ops: ['巡田'], text: '原观察', machine: '原设备', moisture: '湿', stockChoice: 'recordOnly', materials: [] });
  const card = { id: 'log-edit-card', type: 'log.update', payload: { logId: 'oldlog', patch: { text: '更正观察' } } };
  const entry = require('../utils/advisor-entry');
  const editor = page('log-edit', { draftToken: entry.putDraft({ kind: 'log', card, payload: card.payload, context: { seasonId: 's1' } }) });
  editor.onShow();
  assert.equal(editor.data.text, '更正观察');
  assert.equal(editor.data.machine, '原设备');
  assert.equal(editor.data.moisture, '湿');
  assert.equal(editor.data.ops['巡田'], true);
});
test('task direct completion creates no log and recommended first drug never prefills', () => {
  seed(); store.tasks.save({ id: 'task', seasonId: 's1', plotId: 'p1', title: '巡田', dueStart: '2026-11-05', source: 'user' });
  const task = page('task', { id: 'task' }); task.render();
  task.setData({ prods: [{ name: '不可自动使用', unit: '克/亩' }] }); task.goLog();
  assert.doesNotMatch(state.routes.at(-1).url, /matName|不可自动使用/);
  task.complete(); state.modals.at(-1).success({ confirm: true });
  assert.equal(store.tasks.get('task').status, 'done');
  assert.equal(store.logs.bySeason('s1').length, 0);
});
test('task reschedule updates only its date after explicit confirmation', () => {
  seed(); store.tasks.save({ id: 'task', seasonId: 's1', plotId: 'p1', title: '巡田', dueStart: '2026-11-05', source: 'user' });
  const task = page('task', { id: 'task' }); task.render();
  task.changeDue(event({}, '2026-11-08')); state.modals.at(-1).success({ confirm: true });
  assert.equal(store.tasks.get('task').dueStart, '2026-11-08');
  assert.equal(store.tasks.get('task').status, 'open');
});
test('farm log hidden values survive type changes, recordOnly never deducts inventory', () => {
  seed(); store.stock.upsert({ name: '尿素', unit: '袋', onHand: 20 });
  const log = page('log-edit', { seasonId: 's1' }); log.onShow();
  log.setData({ ops: { 施肥: true }, machine: '原机手', materials: [log.matRow({ type: '化肥', name: '尿素', rate: '2', unit: '袋' })] }); log.syncFields();
  log.toggleOp(event({ o: '施肥' })); log.toggleOp(event({ o: '巡田' }));
  assert.match(log.data.hiddenSummary, /原机手|尿素/);
  log.setData({ opsAll: [{ name: '巡田' }], ops: { 巡田: true } });
  const saved = log.persist();
  assert.ok(saved, state.messages.join(' / ')); assert.equal(saved.machine, '原机手');
  assert.equal(store.stock.find('尿素').onHand, 20);
});

test('库存保存失败不遗留新建品名或半张流水，取消保持输入可改', () => {
  for (const values of [{ date: '2026-02-30', dir: 'in' }, { date: '2026-11-05', dir: 'out' }]) {
    seed();
    const inventory = page('stock');
    inventory.startMove(values.dir);
    inventory.setData({ 'move.name': '失败品名', 'move.qty': '2', 'move.unit': '袋', 'move.date': values.date });
    const before = JSON.stringify(store.db());
    inventory.save();
    assert.equal(JSON.stringify(store.db()), before);
    assert.equal(inventory.data.sheet, 'move');
    assert.equal(inventory.data.move.qty, '2');
    inventory.closeSheet();
    assert.equal(JSON.stringify(store.db()), before);
  }
});
test('库存单位覆盖农事实际单位，保留旧选项顺序且同单位公斤可扣减', () => {
  seed();
  const inventory = page('stock');
  assert.deepEqual(inventory.data.units.slice(0, 5), ['袋', '斤', '瓶', '件', '吨']);
  for (const unit of C.MATERIAL_UNITS) assert.ok(inventory.data.units.includes(unit.replace(/\/亩$/, '')), unit);
  inventory.startMove('in');
  inventory.setData({ 'move.name': '公斤肥', 'move.unit': '公斤', 'move.qty': '10', 'move.initial': true });
  inventory.save();
  assert.equal(store.stock.find('公斤肥').unit, '公斤');
  assert.equal(store.stock.find('公斤肥').onHand, 10);
  const editor = page('log-edit', { seasonId: 's1', ops: encodeURIComponent('施肥') });
  editor.onShow();
  editor.onMatUnit(event({ i: 0 }, editor.data.materialUnits.indexOf('公斤')));
  editor.onMatName(event({ i: 0 }, '公斤肥'));
  editor.onMatRate(event({ i: 0 }, '2'));
  editor.setData({ stockChoice: 'deduct' });
  assert.ok(editor.persist());
  assert.equal(store.stock.find('公斤肥').onHand, 8);
});
test('库存只记录流水与实际扣量明确分开，现有品名更新在同一事务里', () => {
  seed();
  const inventory = page('stock');
  inventory.startMove('in');
  inventory.setData({ 'move.name': '复合肥', 'move.qty': '10', 'move.initial': true, 'move.unit': '袋' });
  inventory.save();
  inventory.startMove('out', '复合肥');
  inventory.setData({ 'move.qty': '2', 'move.recordOnly': true, 'move.warnAt': '3' });
  inventory.save();
  assert.equal(store.stock.find('复合肥').onHand, 10);
  assert.equal(store.stock.find('复合肥').warnAt, 3);
  const movement = store.stock.movements().at(-1);
  assert.equal(movement.quantityDeltaDecimal, '0');
  assert.equal(movement.recordedQtyDecimal, '2');
  assert.equal(store.costs.all().length, 0);
  const receipt = store.db()._commandJournal.at(-1).receipt;
  assert.deepEqual(receipt.operations, ['stock.move', 'stock.item.update']);
});
test('农事手填本次2袋按总量扣库，编辑3袋仅补扣1袋且不乘面积', () => {
  seed();
  store.executeBusiness('stock.item.create', { id: 'fert-bags', name: '验收袋肥', baseUnit: '袋' });
  store.executeBusiness('stock.initialize', { itemId: 'fert-bags', name: '验收袋肥', baseUnit: '袋', openingQtyDecimal: '10', openingOn: '2026-11-05', quantityOnly: true });
  const editor = page('log-edit', { seasonId: 's1', ops: encodeURIComponent('施肥'), mat: encodeURIComponent('化肥') });
  editor.onShow();
  const unitIndex = editor.data.materialUnits.indexOf('袋');
  assert.ok(unitIndex >= 0, '手填单位必须支持本次总袋数');
  editor.onMatUnit(event({ i: 0 }, unitIndex));
  editor.onMatName(event({ i: 0 }, '验收袋肥'));
  editor.onMatRate(event({ i: 0 }, '2'));
  editor.setData({ stockChoice: 'deduct', areaMu: '12' });
  const saved = editor.persist();
  assert.ok(saved, state.messages.join(' / '));
  assert.equal(saved.materials[0].quantityBasis, 'total');
  assert.equal(store.stock.find('验收袋肥').onHand, 8);
  const revising = page('log-edit', { id: saved.id });
  revising.onShow();
  revising.onMatRate(event({ i: 0 }, '3'));
  assert.ok(revising.persist());
  assert.equal(store.stock.find('验收袋肥').onHand, 7);
});

test('农事切总量和每亩单位更新quantityBasis，改类型回默认每亩而不沿用旧总量', () => {
  seed();
  const editor = page('log-edit', { seasonId: 's1', ops: encodeURIComponent('施肥'), mat: encodeURIComponent('化肥') });
  editor.setData({ 'materials[0].quantityBasis': 'perMu' });
  const totalIndex = editor.data.materialUnits.indexOf('斤');
  assert.ok(totalIndex >= 0);
  editor.onMatUnit(event({ i: 0 }, totalIndex));
  assert.equal(editor.data.materials[0].quantityBasis, 'total');
  editor.onMatUnit(event({ i: 0 }, editor.data.materialUnits.indexOf('斤/亩')));
  assert.equal(editor.data.materials[0].quantityBasis, 'perMu');
  editor.onMatUnit(event({ i: 0 }, totalIndex));
  editor.onMatType(event({ i: 0 }, editor.data.materialTypes.indexOf('农药')));
  assert.equal(editor.data.materials[0].unit, 'ml/亩');
  assert.equal(editor.data.materials[0].quantityBasis, 'perMu');
});
test('farm log outside original season requires explicit pre or post phase', () => {
  seed();
  const log = page('log-edit', { seasonId: 's1', date: '2026-05-01' });
  log.setData({ opsAll: [{ name: '整地' }], ops: { 整地: true } });
  assert.equal(log.collect(), null);
  log.pickPhase(event({ k: 'preSowing' })); assert.ok(log.collect());
});
test('funds accepts negative opening and does not call incomplete coverage a wallet balance', () => {
  seed();
  const funds = page('funds'); funds.render(); funds.add();
  const index = funds.data.edit.length - 1;
  funds.onIn(event({ i: index, k: 'name' }, '验证钱包')); funds.toggleOpening(event({ i: index }));
  funds.onIn(event({ i: index, k: 'openingText' }, '-200')); funds.onIn(event({ i: index, k: 'openingDate' }, '2026-11-01'));
  funds.save();
  assert.equal(store.accounts.items().find(item => item.name === '验证钱包').openingCents, -20000, state.messages.join(' / '));
  assert.ok(funds.data.edit.some(item => item.coverage && !item.coverage.complete));
});
test('stock movement records date and optional unknown price without an implicit purchase bill', () => {
  seed();
  const stock = page('stock'); stock.render(); stock.startMove('in');
  stock.setData({ 'move.name': '验证肥', 'move.unit': '袋', 'move.qty': '10', 'move.price': '', 'move.date': '2026-11-01' }); stock.save();
  assert.equal(store.stock.find('验证肥').onHand, 10, state.messages.join(' / '));
  assert.equal(store.stock.movements().at(-1).occurredOn, '2026-11-01');
  assert.equal(store.stock.movements().at(-1).unitCostDecimal, null);
  assert.equal(store.costs.all().length, 0);
});
test('stock known unit price alone never selects procurement; explicit selection enters chooseSeason for history', () => {
  seed();
  store.seasons.all().forEach(season => store.seasons.save({ id: season.id, status: 'done' }));
  const stock = page('stock'); stock.render(); stock.startMove('in');
  stock.setData({ 'move.name': '验证肥', 'move.unit': '袋', 'move.qty': '2', 'move.price': '12.5', 'move.date': '2026-11-01' });
  assert.equal(stock.data.move.makeCost, false);
  stock.toggleCost(); stock.save();
  assert.match(state.routes.at(-1).url, /chooseSeason=1/);
  assert.match(state.routes.at(-1).url, /amount=25/);
  assert.doesNotMatch(state.routes.at(-1).url, /seasonId=/);
  assert.equal(store.costs.all().length, 0);
});
test('stock zero opening remains known rather than missing and unknown price is preserved', () => {
  seed();
  const stock = page('stock'); stock.render(); stock.initStock();
  stock.setData({ 'move.name': '零起点肥', 'move.unit': '袋', 'move.qty': '0', 'move.price': '' }); stock.save();
  const item = store.stock.find('零起点肥');
  assert.equal(item.openingQtyDecimal, '0', state.messages.join(' / '));
  assert.equal(item.openingUnitCostDecimal, null);
});
test('installment form preserves incorrect input and leaves the period available until corrected', async () => {
  seed();
  store.executeBusiness('recurring.create', { id: 'installment', name: '三期', dir: 'out', category: 'asset', frequency: 'month', startAt: '2026-08-01', day: 1, calc: { mode: 'fixed' }, installTotalCents: 10000, installPeriods: 3 });
  const editor = page('cost-edit', { seasonId: 's1', recurring: 'installment', recurringDate: '2026-08-01' });
  editor.setData({ amountExpr: '100', settlementState: 'unknown' }); editor.recalc();
  await editor.save(false);
  assert.equal(store.costs.all().length, 0);
  assert.equal(store.recurring.get('installment').installment.index, 1);
  assert.equal(editor.data.amountExpr, '100');
  assert.equal(editor._saving, false);
  assert.match(state.messages.at(-1), /金额与本期不符/);
  editor.setData({ amountExpr: '33.33' }); editor.recalc();
  await editor.save(false);
  assert.equal(store.costs.all().length, 1);
  assert.equal(store.costs.all()[0].totalCents, 3333);
  assert.equal(store.recurring.get('installment').installment.index, 2);
});

test('period occurrence rejects transaction date drift and preserves the selected period date', async () => {
  seed();
  const rule = store.recurring.save({ id: 'rule', name: '租金', dir: 'out', cat: 'asset', mode: 'fixed', amount: 20, freq: 'month', day: 1, startAt: '2026-01-01' });
  const editor = page('cost-edit', { seasonId: 's1', recurring: rule.id, recurringDate: '2026-10-01' });
  assert.equal(editor.data.date, '2026-10-01');
  editor.setData({ date: '2026-11-02', settlementState: 'unknown' }); editor.recalc();
  await editor.save(false);
  assert.equal(store.costs.all().length, 0);
  assert.match(state.messages.at(-1), /期次日期已变化/);
  editor.setData({ date: '2026-10-01' }); editor.recalc();
  await editor.save(false);
  const saved = store.costs.all()[0];
  assert.ok(saved, state.messages.join(' / '));
  assert.equal(saved.date, '2026-10-01');
  assert.equal(saved.occurrenceKey, 'rule:M:2026-10');
  assert.equal(saved.recurringDate, '2026-10-01');
});

test('周期账完成三期显示已记完和总额，不展示不存在的第四期', () => {
  seed();
  store.recurring.save({ id: 'finished-installment', name: '土地流转分期', dir: 'out', cat: 'asset', mode: 'fixed', amount: 33.33, freq: 'month', day: 31, startAt: '2026-08-31', enabled: false, installment: { total: 100, periods: 3, index: 4 }, occurrences: [] });
  const recurring = page('recurring');
  recurring.render();
  const row = recurring.data.list.find(item => item.id === 'finished-installment');
  assert.equal(row.completed, true);
  assert.equal(row.statusText, '已记完');
  assert.equal(row.installmentText, '已记完 · 共 3 期');
  assert.equal(row.amountLabel, '分期总额');
  assert.equal(row.amountText, '100');
  assert.equal(store.recurring.get('finished-installment').installment.index, 4);
});

test('暂停周期账保留真实期次，不误称已经完成', () => {
  seed();
  store.recurring.save({ id: 'paused-installment', name: '暂停的土地流转', dir: 'out', cat: 'asset', mode: 'fixed', amount: 33.33, freq: 'month', day: 31, startAt: '2026-08-31', enabled: false, installment: { total: 100, periods: 3, index: 2 }, occurrences: [] });
  const recurring = page('recurring'); recurring.render();
  const row = recurring.data.list.find(item => item.id === 'paused-installment');
  assert.equal(row.completed, false);
  assert.equal(row.statusText, '已暂停');
  assert.equal(row.installmentText, '第 2 / 3 期');
});

test('周期账操作独占一行，不与长标题和说明争抢宽度', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../subpackages/finance/recurring/recurring.wxml'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '../subpackages/finance/recurring/recurring.wxss'), 'utf8');
  assert.match(markup, /class="card recurring-card"/);
  assert.match(markup, /class="recurring-heading"/);
  assert.match(markup, /class="recurring-meta"/);
  assert.match(markup, /class="recurring-actions"/);
  assert.match(styles, /\.recurring-heading\s*\{[^}]*grid-template-columns:\s*72rpx minmax\(0,\s*1fr\) auto/);
  assert.match(styles, /\.recurring-actions\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(styles, /\.recurring-name\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(markup, /<view style="text-align:right">/);
});

test('粮食库存与回收站将操作独立放在说明下方，长文本不挤成窄列', () => {
  for (const [name, prefix] of [['stock', 'grain'], ['trash', 'trash']]) {
    const markup = fs.readFileSync(path.join(__dirname, '../subpackages/finance', name, name + '.wxml'), 'utf8');
    const styles = fs.readFileSync(path.join(__dirname, '../subpackages/finance', name, name + '.wxss'), 'utf8');
    assert.match(markup, new RegExp('class="' + prefix + '-heading"'));
    assert.match(markup, new RegExp('class="' + prefix + '-details"'));
    assert.match(markup, new RegExp('class="' + prefix + '-actions"'));
    assert.match(styles, new RegExp('\\.' + prefix + '-actions\\s*\\{[^}]*flex-wrap:\\s*wrap'));
    assert.match(styles, new RegExp('\\.' + prefix + '-details\\s*\\{[^}]*overflow-wrap:\\s*anywhere'));
  }
  const stock = fs.readFileSync(path.join(__dirname, '../subpackages/finance/stock/stock.wxml'), 'utf8');
  assert.match(stock, /bindtap="sellGrain" data-id="{{item.id}}"/);
  assert.match(stock, /bindtap="openHarvest" data-id="{{item.id}}"/);
  const trash = fs.readFileSync(path.join(__dirname, '../subpackages/finance/trash/trash.wxml'), 'utf8');
  assert.match(trash, /catchtap="restore" data-col="{{item.col}}" data-id="{{item.id}}"/);
  assert.match(trash, /catchtap="purge" data-col="{{item.col}}" data-id="{{item.id}}"/);
});
test('same-day payment requires explicit opening inclusion or a real timestamp', () => {
  seed();
  cost({ settlement: { state: 'unpaid', party: '粮站' }, soldQtyJinDecimal: null, grainAllocations: null });
  store.executeBusiness('accounts.update', { listPatch: [{ operation: 'update', accountKey: 'cash', values: { name: '现金', openingKnown: true, openingDate: '2026-11-05', openingAsOfAt: '2026-11-05T10:00:00+08:00', openingCents: 10000 } }] });
  const debt = page('report', { view: 'debt' }); debt.render(); debt.openDetail(event({ id: 'sale' }));
  debt.pickAccount(event({ k: 'cash' })); debt.setData({ 'settle.amount': '100' }); debt.doSettle();
  assert.equal(domain.paidCents(store.costs.get('sale')), 0);
  debt.chooseOpening(event({ k: 'after' })); debt.doSettle();
  assert.equal(domain.paidCents(store.costs.get('sale')), 10000);
  assert.equal(store.costs.get('sale').settlements[0].openingInclusion.included, false);
});
test('scoped remaining cents uses one domain split and does not independently round each season', () => {
  seed();
  cost({ totalCents: 10000, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: 3333, attributionState: 'active' }, { seasonId: 's2', originSeasonId: 's2', amountCents: 6667, attributionState: 'active' }], settlement: { state: 'partial', party: '粮站', initialPayments: [{ id: 'partial', amountCents: 4000, occurredOn: '2026-11-01', timePrecision: 'date' }] }, soldQtyJinDecimal: null, grainAllocations: null });
  const debt = page('report', { view: 'debt', seasonId: 's1' }); debt.render(); debt.openDetail(event({ id: 'sale' }));
  assert.equal(debt.data.detail.scopeRemainText, '19.99');
  assert.equal(debt.data.debtSum.total, '19.99');
  assert.equal(domain.remainingAllocations(store.costs.get('sale')).reduce((sum, item) => sum + item.amountCents, 0), 6000);
});
test('ledger new default is growing seasons, explicit history survives same-account return', () => {
  seed();
  const ledger = page('ledger'); assert.equal(ledger.data.f.currentGrowing, true);
  ledger.goAll(); ledger.onHide();
  const returned = page('ledger'); assert.equal(returned.data.f.currentGrowing, undefined);
  assert.equal(returned.data.view, 'list');
});
test('season retains four content tabs and a separate information entry', () => {
  const source = fs.readFileSync(path.join(__dirname, '../pages/season/season.wxml'), 'utf8');
  const tabs = source.slice(source.indexOf('<!-- Tab -->'), source.indexOf('<view class="season-info-entry"'));
  assert.equal((tabs.match(/class="tab /g) || []).length, 4);
  assert.match(source, /bindtap="toggleResetField"/);
});
test('ledger result resizing clamps the captured position after rendering, not the automatic anchor offset', () => {
  seed();
  const ledger = page('ledger');
  let contentHeight = 1030.09375;
  ledger.createSelectorQuery = () => {
    const query = { select() { return query; }, boundingClientRect() { return query; }, exec(callback) { callback([{ height: 586 }, { height: contentHeight }]); } };
    return query;
  };
  ledger.onScroll({ detail: { scrollTop: 750 } });
  ledger.onQ({ detail: { value: '没有这笔账' } });
  ledger.onSearch();
  assert.equal(ledger.data.scrollTop, 444.09375);
  assert.equal(ledger._scrollTop, 444.09375);
  contentHeight = 1500;
  ledger.onQ({ detail: { value: '' } });
  ledger.onSearch();
  assert.equal(ledger.data.scrollTop, 444.09375);
  ledger.onScroll({ detail: { scrollTop: 250 } });
  ledger.setView(event({ v: 'week' }));
  assert.equal(ledger.data.scrollTop, 250);
  contentHeight = 400;
  ledger.setView(event({ v: 'list' }));
  assert.equal(ledger.data.scrollTop, 0);
  const callbacks = [];
  ledger.createSelectorQuery = () => {
    const query = { select() { return query; }, boundingClientRect() { return query; }, exec(callback) { callbacks.push(callback); } };
    return query;
  };
  ledger.rememberPosition(750);
  ledger.rememberPosition(200);
  callbacks[1]([{ height: 586 }, { height: 1030 }]);
  callbacks[0]([{ height: 586 }, { height: 1500 }]);
  assert.equal(ledger.data.scrollTop, 200);
  ledger.rememberPosition(100);
  callbacks[2]([null, null]);
  assert.equal(ledger.data.scrollTop, 200);
});
test('设计稿库存采购先进入待核对记账表单，不自动选季或落账', () => {
  const html = fs.readFileSync(path.join(__dirname, '../../docs/design/田祖记-AI全模块实施设计稿-v5.html'), 'utf8');
  const start = html.indexOf("    if(name==='stock-form'){");
  const end = html.indexOf("    if(name==='budget-form')", start);
  const draftState = { stocks: [{ id: 'fert', name: '复合肥', qty: 10, price: 2, unit: '袋' }], records: [], stockMoves: [] };
  let destination;
  const scope = { state: draftState, plots: { east: { season: '当前季', area: 10, sow: '2026-10-01' } }, Date, Math, Number, String,
    FormData: function () { return new Map([['item', 'fert'], ['qty', '2'], ['price', '3'], ['unit', '袋'], ['date', '2026-11-05'], ['plot', ''], ['makeCost', 'on'], ['costCat', '农资'], ['costSub', '化肥'], ['note', '']]); },
    validMoney: value => Number.isFinite(value) && value >= 0, formError: (form, message) => { throw Error(message); }, closeUtility() {}, render() {}, showTool() {}, go: page => { destination = page; } };
  vm.runInNewContext('function submitStock(form){const name="stock-form",data=new FormData(form);' + html.slice(start, end) + '}this.submitStock=submitStock;', scope);
  scope.submitStock({ dataset: { mode: 'in' } });
  assert.equal(draftState.stocks[0].qty, 12);
  assert.equal(draftState.records.length, 0);
  assert.equal(destination, 'cost-edit');
  assert.equal(draftState.formDraft.amount, 6);
  assert.equal(draftState.formDraft.settlementState, 'unknown');
  assert.equal(draftState.formDraft.chooseSeason, true);
  assert.equal(draftState.formDraft.allocation.length, 0);
  assert.match(html, /flag\('入库后核对采购花费','makeCost',false\)/);
});
test('all v5 page JavaScript parses without network or filesystem business writes', () => {
  for (const route of require('../app.json').pages) new vm.Script(fs.readFileSync(path.join(__dirname, '..', route + '.js'), 'utf8'), { filename: route });
  assert.ok(Object.keys(storage).every(key => !key.includes('production')));
  assert.ok(pref.all());
});

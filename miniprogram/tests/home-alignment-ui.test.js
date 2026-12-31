const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
const pages = ['harvest', 'plot-edit', 'report'];
const pageFile = (name, extension) => name === 'plot-edit'
  ? `subpackages/plot/edit.${extension}`
  : name === 'report'
    ? `subpackages/finance/report/report.${extension}`
    : `pages/${name}/${name}.${extension}`;

test('three secondary pages share the exact current-home visual tokens', () => {
  const shared = read('utils/home-alignment.wxss');
  for (const token of ['#F4F1E8', '#FCFBF5', '#2E5B34', '#6C7062', '#E4DFCF']) assert.ok(shared.includes(token), token);
  for (const name of pages) {
    const expectedImport = name === 'report'
      ? /@import "\.\.\/\.\.\/\.\.\/utils\/home-alignment\.wxss"/
      : /@import "\.\.\/\.\.\/utils\/home-alignment\.wxss"/;
    assert.match(read(pageFile(name, 'wxss')), expectedImport);
    assert.match(read(pageFile(name, 'wxml')), /home-aligned/);
  }
  assert.doesNotMatch(read('pages/index/index.wxss'), /home-alignment\.wxss/);
  assert.doesNotMatch(read('components/advisor-panel/advisor-panel.wxss'), /home-alignment\.wxss/);
});

test('visual alignment keeps every existing business binding and field marker', () => {
  const expectations = {
    harvest: ['onDate', 'onYield', 'onNote', 'onRowDate', 'onRowJin', 'delRow', 'addRow', 'useManual', 'toggleIncome', 'newSale', 'sellAll', 'onPrice', 'onParty', 'pickSettle', 'pickParty', 'pickAccount', 'reviewSale', 'openSale', 'save'],
    'plot-edit': ['onName', 'onArea', 'pickLoc', 'useCurrent', 'useEstimatedArea', 'discardDraft', 'toggleBoundary', 'del', 'save'],
    // 欠款台账并入报表页成为分段：原有的事件绑定一个不少，只是 setTab 改名以免与报表冲突
    report: ['pickScope', 'toggleDetails', 'goDebt', 'goBudget', 'toggleFinance', 'goFunds', 'goBalance', 'setBreakdown', 'goSeason', 'openCategory', 'closeCategory', 'openRecord',
      'setView', 'setDebtTab', 'openDetail', 'addDebt', 'closeSheet', 'goCost', 'onSettleAmt', 'onSettleDate', 'onSettleTime', 'pickMethod', 'pickAccount', 'chooseOpening', 'urge', 'doSettle']
  };
  for (const [name, bindings] of Object.entries(expectations)) {
    const source = read(pageFile(name, 'wxml'));
    for (const binding of bindings) assert.match(source, new RegExp('(?:bindtap|bindinput|bindchange|catchtap)="' + binding + '"'), name + ':' + binding);
  }
  const harvest = read('pages/harvest/harvest.wxml');
  for (const key of ['saleDate', 'soldQty', 'saleAmount', 'paidAmount', 'paymentDate']) assert.ok(harvest.includes(`data-k="${key}"`), key);
  assert.match(read('subpackages/plot/edit.wxml'), /maxlength="60"/);
  assert.match(read('subpackages/finance/report/report.wxml'), /不是现金余额，也不是最终经营利润/);
});

test('report starts with one primary action, compact scope and outstanding balances', () => {
  const source = read('subpackages/finance/report/report.wxml');
  const styles = read('subpackages/finance/report/report.wxss');
  const ordered = ['report-summary', 'debt-shortcuts', 'season-overview', 'finance-entry', 'breakdown-head'];
  assert.ok(ordered.every((token, index) => source.indexOf(token) >= 0 && (!index || source.indexOf(token) > source.indexOf(ordered[index - 1]))));
  assert.ok(source.indexOf('breakdown-head') < source.indexOf('支出结构'));
  assert.ok(source.indexOf('支出结构') < source.indexOf('{{trendTitle}}'));
  assert.doesNotMatch(source, /成本进度/);
  assert.match(source, /class="report-range" bindtap="pickScope"/);
  assert.match(source, /class="report-primary btn" bindtap="toggleDetails"/);
  assert.match(source, /wx:if="{{detailsOpen}}">\s*<view class="card season-overview">/);
  assert.match(styles, /\.report-page \.report-primary \{[^}]*align-items: center;[^}]*justify-content: center/);
});

test('debt ledger lives inside the report page as a segment instead of its own page', () => {
  const source = read('subpackages/finance/report/report.wxml');
  const script = read('subpackages/finance/report/report.js');
  // 页面已不存在，欠款内容在报表页里由 view 切换
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'pages/debt')), false);
  assert.ok(!JSON.parse(read('app.json')).pages.includes('pages/debt/debt'));
  assert.match(source, /data-view="report"[^>]*>收支<\/view>/);
  assert.match(source, /data-view="debt"[^>]*>欠款<\/view>/);
  assert.match(source, /<block wx:if="\{\{view !== 'debt'\}\}">/);
  assert.match(source, /<block wx:if="\{\{view === 'debt'\}\}">/);
  // 收支分段原有的首屏结构不变
  const income = source.slice(source.indexOf('wx:if="{{view !== \'debt\'}}"'), source.indexOf('wx:if="{{view === \'debt\'}}"'));
  assert.ok(income.indexOf('report-summary') < income.indexOf('debt-shortcuts'));
  // 底部「记一笔赊账」只在欠款分段出现
  assert.match(source, /wx:if="\{\{!guest && view === 'debt'\}\}" class="fixed-bar home-aligned-bar"/);
  // 销账的关键路径逐项保留
  for (const marker of ['store.executeBusiness(\'debt.settle\'', 'domain.remainingCents', '销账不能超过原账剩余款', '同日起点请核对已含还是之后发生', 'openingInclusion', 'timePrecision']) assert.ok(script.includes(marker), marker);
});

test('standalone advisor additions cannot leak into the embedded home advisor', () => {
  const template = read('utils/advisor-template.wxml');
  assert.match(template, /wx:if="\{\{!embedded && mode !== 'stream' && msgs\.length <= 1\}\}" class="standalone-welcome"/);
  assert.match(template, /class="composer-note"/);
  const styles = read('pages/chat/chat.wxss');
  assert.match(styles, /\.advisor-shell\.standalone/);
  assert.match(styles, /\.standalone \.advisor-composer/);
  assert.doesNotMatch(styles, /\.embedded(?:\s|\.|\{|:)/);
  for (const selector of ['class="tin"', 'class="btn send"', 'data-advisor-surface="messages"']) assert.ok(template.includes(selector), selector);
  assert.match(template, /class="[^"]*type-toggle/);
});

test('primary tabs mount option C advisor shell while secondary detail pages reuse standalone runtime', () => {
  const entry = read('utils/advisor-entry.js');
  assert.match(entry, /wx\.navigateTo\(\{ url: '\/pages\/chat\/chat\?context='/);
  assert.match(read('pages/chat/chat.js'), /Page\(tutorial\.decorate\(Object\.assign\(\{\}, runtime/);
  for (const source of ['pages/plots/plots.js', 'pages/plot-detail/plot-detail.js', 'pages/season/season.js', 'pages/task/task.js', 'pages/ledger/ledger.js']) {
    assert.match(read(source), /advisorEntry\.open|entry\.open|advisor-entry\.js['"]\)\.open/, source);
  }
  for (const source of ['pages/index/index.js', 'pages/advisor-settings/advisor-settings.js', 'utils/tutorial.js']) assert.ok(read(source).includes('/pages/chat/chat'), source);
  const tabPages = new Set(['pages/index/index', 'pages/plots/plots', 'pages/ledger/ledger', 'pages/mine/mine']);
  for (const tab of ['pages/plots/plots', 'pages/ledger/ledger', 'pages/mine/mine']) {
    assert.match(read(tab + '.wxml'), /<advisor-panel[^>]*mode="dock"/, tab);
  }
  const app = JSON.parse(read('app.json'));
  for (const page of app.pages.filter(page => !tabPages.has(page))) {
    const filename = page + '.wxml';
    if (fs.existsSync(path.join(__dirname, '..', filename))) assert.doesNotMatch(read(filename), /<advisor-panel/, page);
  }
});

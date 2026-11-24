const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
const pages = ['harvest', 'plot-edit', 'debt', 'report'];

test('four secondary pages share the exact current-home visual tokens', () => {
  const shared = read('utils/home-alignment.wxss');
  for (const token of ['#F4F1E8', '#FCFBF5', '#2E5B34', '#6C7062', '#E4DFCF']) assert.ok(shared.includes(token), token);
  for (const name of pages) {
    assert.match(read(`pages/${name}/${name}.wxss`), /@import "\.\.\/\.\.\/utils\/home-alignment\.wxss"/);
    assert.match(read(`pages/${name}/${name}.wxml`), /home-aligned/);
  }
  assert.doesNotMatch(read('pages/index/index.wxss'), /home-alignment\.wxss/);
  assert.doesNotMatch(read('components/advisor-panel/advisor-panel.wxss'), /home-alignment\.wxss/);
});

test('visual alignment keeps every existing business binding and field marker', () => {
  const expectations = {
    harvest: ['onDate', 'onYield', 'onNote', 'onRowDate', 'onRowJin', 'delRow', 'addRow', 'useManual', 'toggleIncome', 'newSale', 'sellAll', 'onPrice', 'onParty', 'pickSettle', 'pickParty', 'pickAccount', 'reviewSale', 'openSale', 'save'],
    'plot-edit': ['onName', 'onArea', 'pickLoc', 'useCurrent', 'useEstimatedArea', 'discardDraft', 'toggleStartSeason', 'del', 'save'],
    debt: ['setTab', 'openDetail', 'addDebt', 'closeSheet', 'goCost', 'onSettleAmt', 'onSettleDate', 'onSettleTime', 'pickMethod', 'pickAccount', 'chooseOpening', 'urge', 'doSettle'],
    report: ['pickScope', 'toggleDetails', 'goDebt', 'goBudget', 'toggleFinance', 'goFunds', 'goBalance', 'setBreakdown', 'goSeason', 'openCategory', 'closeCategory', 'openRecord']
  };
  for (const [name, bindings] of Object.entries(expectations)) {
    const source = read(`pages/${name}/${name}.wxml`);
    for (const binding of bindings) assert.match(source, new RegExp('(?:bindtap|bindinput|bindchange|catchtap)="' + binding + '"'), name + ':' + binding);
  }
  const harvest = read('pages/harvest/harvest.wxml');
  for (const key of ['saleDate', 'soldQty', 'saleAmount', 'paidAmount', 'paymentDate']) assert.ok(harvest.includes(`data-k="${key}"`), key);
  assert.match(read('pages/plot-edit/plot-edit.wxml'), /maxlength="60"/);
  assert.match(read('pages/report/report.wxml'), /不是现金余额，也不是最终经营利润/);
});

test('report starts with one primary action, compact scope and outstanding balances', () => {
  const source = read('pages/report/report.wxml');
  const styles = read('pages/report/report.wxss');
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

test('standalone advisor additions cannot leak into the embedded home advisor', () => {
  const template = read('utils/advisor-template.wxml');
  assert.match(template, /wx:if="\{\{!embedded && msgs\.length <= 1\}\}" class="standalone-welcome"/);
  assert.match(template, /wx:if="\{\{!embedded\}\}" class="composer-note"/);
  const styles = read('pages/chat/chat.wxss');
  assert.match(styles, /\.advisor-shell\.standalone/);
  assert.match(styles, /\.standalone \.advisor-composer/);
  assert.doesNotMatch(styles, /\.embedded(?:\s|\.|\{|:)/);
  for (const selector of ['class="tin"', 'class="btn send"', 'data-advisor-surface="messages"']) assert.ok(template.includes(selector), selector);
  assert.match(template, /class="[^"]*type-toggle/);
});

test('every secondary advisor entry resolves to the same standalone page and runtime', () => {
  const entry = read('utils/advisor-entry.js');
  assert.match(entry, /wx\.navigateTo\(\{ url: '\/pages\/chat\/chat\?context='/);
  assert.match(read('pages/chat/chat.js'), /Page\(tutorial\.decorate\(Object\.assign\(\{\}, runtime/);
  for (const source of ['pages/plots/plots.js', 'pages/plot-detail/plot-detail.js', 'pages/season/season.js', 'pages/task/task.js', 'pages/ledger/ledger.js', 'components/advisor-launcher/advisor-launcher.js']) {
    assert.match(read(source), /advisorEntry\.open|entry\.open|advisor-entry\.js['"]\)\.open/, source);
  }
  for (const source of ['pages/index/index.js', 'pages/advisor-settings/advisor-settings.js', 'utils/tutorial.js']) assert.ok(read(source).includes('/pages/chat/chat'), source);
  const app = JSON.parse(read('app.json'));
  for (const page of app.pages.filter(page => page !== 'pages/index/index')) {
    const filename = page + '.wxml';
    if (fs.existsSync(path.join(__dirname, '..', filename))) assert.doesNotMatch(read(filename), /<advisor-panel/, page);
  }
});

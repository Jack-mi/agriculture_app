const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');

test('home insight evidence uses fixed aligned labels and wrapping content without changing its data', () => {
  const styles = read('pages/index/index.wxss');
  const markup = read('pages/index/index.wxml');
  assert.match(styles, /\.home-insight-evidence-row \{[^}]*align-items: flex-start[^}]*line-height: 1.5/);
  assert.match(styles, /\.home-insight-evidence-row > text \{ width: 120rpx; flex: 0 0 120rpx;/);
  assert.match(styles, /\.home-insight-evidence-row > view \{ flex: 1; min-width: 0; overflow-wrap: break-word;/);
  assert.match(markup, /wx:for="{{homeInsight.evidence}}" wx:key="label" class="home-insight-evidence-row"><text>{{item.label}}<\/text><view>{{item.text}}<\/view>/);
  assert.match(markup, /bindtap="toggleHomeInsight" role="button" aria-expanded="{{homeInsightEvidenceOpen}}"/);
});

test('cost entry removes stacked legacy size overrides while retaining keypad and compact category space', () => {
  const styles = read('pages/cost-edit/cost-edit.wxss');
  const markup = read('pages/cost-edit/cost-edit.wxml');
  assert.ok(styles.includes('@import "../../utils/home-alignment.wxss";'));
  assert.equal((styles.match(/\.amtbox\s*\{/g) || []).length, 1);
  assert.match(styles, /\.amtbox \{[^}]*height: 168rpx;[^}]*overflow: hidden;/);
  assert.match(styles, /\.mode \{[^}]*height: 60rpx/);
  assert.match(styles, /\.rowline \{[^}]*height: 68rpx/);
  assert.doesNotMatch(styles, /min-height:\s*88rpx|height:\s*190rpx|#FFFDF7|#F5F0E4/);
  assert.match(styles, /\.sec-block \{[^}]*border-radius: 32rpx/);
  assert.match(styles, /\.seg \{[^}]*flex-wrap: nowrap[^}]*white-space: nowrap/);
  for (const handler of ['pickDir', 'batchPrev', 'batchNext', 'onDate', 'pickMode', 'openAlloc', 'openPayment', 'savePayment', 'openParty', 'confirmParty']) assert.ok(markup.includes('="' + handler + '"'));
  assert.match(markup, /batch \? '保存并下一天'/);
  for (const handler of ['onKey', 'onKeyDone', 'onKeyAgain', 'onKeyFn']) assert.ok(markup.includes('="' + handler + '"'));
  const keypad = read('components/keypad/keypad.wxss');
  assert.match(keypad, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\); grid-auto-rows: 100rpx/);
  for (const color of ['#F4F1E8', '#FCFBF5', '#2E5B34']) assert.ok(keypad.includes(color));
  assert.match(keypad, /\.k\.ok\.long \{[^}]*white-space: normal/);
  assert.ok(keypad.indexOf('.k.ok.dis') > keypad.indexOf('.k.ok.in'), 'disabled income keys must not regain the active green background');
});

test('compact and map-select buttons center labels with flex instead of line-height', () => {
  const shared = read('utils/home-alignment.wxss');
  assert.match(shared, /page \.btn\.small \{[^}]*display: inline-flex[^}]*align-items: center[^}]*justify-content: center[^}]*height: auto/);
  const locate = read('subpackages/plot/locate.wxss');
  assert.match(locate, /\.locate-actions button \{[^}]*display: flex[^}]*align-items: center[^}]*justify-content: center/);
});

test('the legacy ledger settings route only offers record recovery', () => {
  const styles = read('subpackages/finance/ledger-settings/ledger-settings.wxss');
  const markup = read('subpackages/finance/ledger-settings/ledger-settings.wxml');
  const source = read('subpackages/finance/ledger-settings/ledger-settings.js');
  assert.ok(styles.includes('@import "../../../utils/home-alignment.wxss";'));
  assert.doesNotMatch(styles, /page\s*\{|#FFFDF7|#F5F0E4|\.textarea|\.input/);
  assert.match(styles, /page \.card\.list \{ padding: 4rpx 28rpx/);
  assert.match(styles, /\.list \.item \{[^}]*gap: 24rpx[^}]*padding: 24rpx 0/);
  assert.match(styles, /\.it \{ font-size: 28rpx/);
  assert.match(styles, /\.it-ic \{ width: 64rpx; height: 64rpx; border-radius: 20rpx/);
  assert.deepEqual(Array.from(markup.matchAll(/bindtap="([^"]+)"/g), match => match[1]), ['goTrash']);
  assert.match(markup, /trash_green\.svg/);
  assert.match(source, /goTrash\(\).*subpackages\/finance\/trash\/trash/);
});

test('the shared ledger editor offers selections, not configuration, and farm log settings do not link back', () => {
  const editor = read('pages/cost-edit/cost-edit.wxml');
  for (const handler of ['pickCat', 'pickSub', 'pickIncCat', 'pickAcct', 'openRec', 'useTpl']) {
    assert.ok(editor.includes('bindtap="' + handler + '"'), handler);
  }
  assert.doesNotMatch(editor, /addSub|goTplManage|saveAsTpl|goAcctManage|自定义/);
  assert.match(editor, /wx:if="{{templateDirs\[dir\] && kpPref.fnKey !== 'tpl'}}" class="sec-side link" bindtap="openTpl"/);
  assert.match(editor, /preferences="{{kpPref}}"/);
  const tags = read('subpackages/finance/tags/tags.wxml');
  assert.doesNotMatch(tags, /bindtap="setTab"|bindtap="reset"/);
  for (const page of ['log-edit', 'season']) {
    assert.match(read('pages/' + page + '/' + page + '.js'), /subpackages\/finance\/tags\/tags\?tab=log/);
  }
});

test('ledger settlement labels and amounts share a centered baseline', () => {
  const styles = read('pages/ledger/ledger.wxss');
  assert.match(styles, /\.settlement-stat \{[^}]*display: flex[^}]*flex-direction: column[^}]*align-items: center[^}]*justify-content: center/);
  assert.match(styles, /\.settlement-label \{[^}]*display: block[^}]*width: 100%[^}]*margin: 0/);
  assert.match(styles, /\.settlement-value \{[^}]*display: block[^}]*width: 100%[^}]*margin: 8rpx 0 0/);
});

test('mixed settlement view and native buttons explicitly fill equal border-box columns', () => {
  const markup = read('pages/ledger/ledger.wxml');
  const styles = read('pages/ledger/ledger.wxss');
  const rule = styles.match(/\.settlement-stat \{([^}]+)\}/)[1];
  assert.match(styles, /\.settlement-stats \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  for (const declaration of ['width: 100%;', 'max-width: 100%;', 'box-sizing: border-box;', 'margin: 0;', 'min-width: 0;']) assert.ok(rule.includes(declaration), declaration);
  assert.equal((markup.match(/<view class="settlement-stat">/g) || []).length, 1);
  const buttons = Array.from(markup.matchAll(/<button class="settlement-stat settlement-button"([^>]+)>/g));
  assert.equal(buttons.length, 1);
  for (const button of buttons) {
    assert.ok(button[1].includes('bindtap="quickSettlement"'));
    assert.ok(button[1].includes('data-k="pending"'));
    assert.ok(button[1].includes('disabled="{{guest}}"'));
  }
  assert.match(styles, /\.settlement-label \{[^}]*white-space: nowrap/);
  assert.match(styles, /\.settlement-value\.emphasis \{ color: var\(--wheat\); \}/);
  assert.ok(markup.includes("unsettled.payable > 0 ? 'emphasis' : ''"));
});

test('week title and summary stay on one line', () => {
  const styles = read('pages/ledger/ledger.wxss');
  assert.match(styles, /\.week-heading \{[^}]*flex: 1/);
  assert.match(styles, /\.week-heading > text:first-child \{[^}]*white-space: nowrap/);
  assert.match(styles, /\.week-heading > text:last-child \{[^}]*white-space: nowrap/);
});

test('week navigation reserves fixed width and all seven day columns keep their full box', () => {
  const markup = read('pages/ledger/ledger.wxml');
  const styles = read('pages/ledger/ledger.wxss');
  assert.match(styles, /\.cal-h \{[^}]*width: 100%[^}]*min-width: 0/);
  assert.match(styles, /\.cal-nav \{[^}]*width: 64rpx[^}]*min-width: 0[^}]*box-sizing: border-box[^}]*flex-shrink: 0/);
  assert.match(styles, /\.week-cal \{[^}]*grid-template-columns: repeat\(7, minmax\(0, 1fr\)\)[^}]*width: 100%/);
  assert.match(styles, /\.week-cell \{[^}]*width: 100%[^}]*min-width: 0[^}]*box-sizing: border-box/);
  assert.match(styles, /\.week-cell text \{ white-space: nowrap; \}/);
  assert.ok(markup.includes('wx:for="{{wk.cells}}" wx:key="date"'));
  for (const binding of ['weekPrev', 'weekNext', 'openDay']) assert.ok(markup.includes(`bindtap="${binding}"`));
});

test('calendar header locally overrides native button sizing without consuming the week title', () => {
  const styles = read('pages/ledger/ledger.wxss');
  const rule = styles.match(/\.cal-h > \.cal-nav \{([^}]+)\}/);
  assert.ok(rule, 'header navigation must outrank the native button width default');
  for (const declaration of ['flex: 0 0 64rpx;', 'width: 64rpx;', 'max-width: 64rpx;', 'box-sizing: border-box;', 'min-width: 0;', 'margin: 0;', 'padding: 0;']) assert.ok(rule[1].includes(declaration), declaration);
});

test('ledger bounds internal scrolling to the viewport without shrinking its brand navigation', () => {
  const styles = read('pages/ledger/ledger.wxss');
  const pageRule = styles.match(/^page \{([^}]+)\}/)[1];
  for (const declaration of ['display: flex;', 'flex-direction: column;', 'height: 100vh;', 'overflow: hidden;']) assert.ok(pageRule.includes(declaration), declaration);
  const scrollRule = styles.match(/\.ledger-scroll \{([^}]+)\}/)[1];
  for (const declaration of ['flex: 1;', 'min-height: 0;', 'height: 0;', 'box-sizing: border-box;']) assert.ok(scrollRule.includes(declaration), declaration);
  assert.match(styles, /\.brand-nav \{[^}]*flex-shrink: 0/);
  assert.match(styles, /\.ledger-scroll-body \{ min-height: 100%; \}/);
  assert.match(styles, /\.ledger-content \{[^}]*padding: 0 32rpx calc\(280rpx \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(styles, /\.fixed-bar \{[^}]*position: fixed[^}]*bottom: 0/);
});

test('log editor flattens only its form cards and keeps rounded fields and secondary cancel', () => {
  const styles = read('pages/log-edit/log-edit.wxss');
  const shared = read('utils/home-alignment.wxss');
  const flat = styles.match(/page \.log-edit-page > \.card:not\(\.legacy-card\) \{([^}]+)\}/);
  assert.ok(flat, 'local override must outrank shared page .card without removing the legacy summary surface');
  for (const declaration of ['padding: 0;', 'border: 0;', 'border-radius: 0;', 'background: transparent;', 'box-shadow: none;']) assert.ok(flat[1].includes(declaration), declaration);
  assert.match(shared, /page \.input, page \.picker, page \.loc \{[^}]*border-radius: 24rpx[^}]*background: var\(--card\)/);
  assert.match(styles, /page \.log-edit-bar \.cancel-log \{[^}]*border-color: var\(--line\)[^}]*background: var\(--card\)[^}]*color: var\(--ink\)/);
});

test('log editor retains dynamic multi-select, inventory, date, phase and every existing action', () => {
  const markup = read('pages/log-edit/log-edit.wxml');
  const bindings = ['onDate', 'pickPhase', 'toggleOp', 'addOp', 'manageTags', 'onMatType', 'onMatName', 'delMat', 'onMatRate', 'onMatUnit', 'addMat', 'pickStockChoice', 'onMachine', 'onAreaMu', 'onPest', 'onGrowth', 'pickMoist', 'onMoist', 'onText', 'saveWithCost', 'correctApplied', 'del', 'save'];
  for (const binding of bindings) assert.match(markup, new RegExp('(?:bindtap|bindinput|bindchange)="' + binding + '"'), binding);
  assert.match(markup, /wx:for="\{\{opsAll\}\}" wx:key="name"[^>]*ops\[item\.name\][^>]*bindtap="toggleOp" data-o="\{\{item\.name\}\}"/);
  assert.ok(markup.includes('可多选'));
  for (const choice of ['recordOnly', 'deduct', 'none', 'inSeason', 'preSowing', 'postHarvest']) assert.ok(markup.includes(`data-k="${choice}"`));
  assert.match(markup, /<picker mode="date" value="\{\{date\}\}" start="\{\{dateStart\}\}" end="\{\{dateEnd\}\}" bindchange="onDate"/);
  assert.match(markup, /<navigator class="btn ghost cancel-log" open-type="navigateBack" delta="1"/);
  assert.ok(markup.includes("{{editingAdvisorDraft ? '保存修改，返回确认' : '保存'}}"));
});

test('draft action labels are centered in both axes', () => {
  const styles = read('utils/advisor-template.wxss');
  assert.match(styles, /\.small-b \{[^}]*display: flex[^}]*align-items: center[^}]*justify-content: center/);
  assert.match(styles, /\.small-b \{[^}]*line-height: 1.3/);
  assert.match(styles, /\.act-b \.btn\.small-b \{ line-height: 1.3; \}/);
});

test('plot editor starts with basic fields and keeps the boundary optional', () => {
  const markup = read('subpackages/plot/edit.wxml');
  const styles = read('subpackages/plot/edit.wxss');
  assert.match(styles, /@import "\.\.\/\.\.\/utils\/home-alignment\.wxss"/);
  assert.ok(markup.indexOf('class="editor-fields"') < markup.indexOf('class="boundary-section'));
  assert.match(markup, /第 1 步 · 基础资料/);
  assert.match(markup, /wx:if="{{boundaryOpen}}" class="boundary-body"/);
  assert.match(markup, /class="editor-link boundary-toggle" bindtap="toggleBoundary"/);
  assert.match(markup, /可选 · 可稍后补/);
  assert.doesNotMatch(markup, /detailsOpen|toggleDetails/);
  assert.doesNotMatch(markup, /bindtap="openBoundary"/);
});

test('current location is an explicit action with a fixed touch target', () => {
  const markup = read('subpackages/plot/edit.wxml');
  const styles = read('subpackages/plot/edit.wxss');
  assert.match(markup, /class="editor-link" bindtap="useCurrent">用当前位置/);
  assert.match(styles, /\.boundary-page \.editor-link \{[^}]*min-height: 64rpx;[^}]*line-height: 64rpx/);
});

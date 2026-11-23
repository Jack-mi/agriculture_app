const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');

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
  assert.match(styles, /\.settlement-stats \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  for (const declaration of ['width: 100%;', 'max-width: 100%;', 'box-sizing: border-box;', 'margin: 0;', 'min-width: 0;']) assert.ok(rule.includes(declaration), declaration);
  assert.equal((markup.match(/<view class="settlement-stat">/g) || []).length, 1);
  const buttons = Array.from(markup.matchAll(/<button class="settlement-stat settlement-button"([^>]+)>/g));
  assert.equal(buttons.length, 2);
  for (const [index, button] of buttons.entries()) {
    assert.ok(button[1].includes('bindtap="quickSettlement"'));
    assert.ok(button[1].includes(`data-k="${['pending', 'unknown'][index]}"`));
    assert.ok(button[1].includes('disabled="{{guest}}"'));
  }
  assert.match(styles, /\.settlement-label \{[^}]*white-space: nowrap/);
  assert.match(styles, /\.settlement-value\.emphasis \{ color: var\(--wheat\); \}/);
  for (const condition of ['unsettled.payable > 0', 'unsettled.settlementUnknownCount > 0']) assert.ok(markup.includes(condition + " ? 'emphasis' : ''"));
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

test('plot editor reuses the aligned form surface without nested boundary cards', () => {
  const markup = read('pages/plot-edit/plot-edit.wxml');
  const styles = read('pages/plot-edit/plot-edit.wxss');
  assert.match(styles, /@import "\.\.\/\.\.\/utils\/home-alignment\.wxss"/);
  assert.match(markup, /class="card plot-basic-card"/);
  assert.match(markup, /class="card boundary-card"/);
  assert.doesNotMatch(markup, /class="row between loc"/);
});

test('current location action stays centered and overrides legacy button line height', () => {
  const markup = read('pages/plot-edit/plot-edit.wxml');
  const styles = read('pages/plot-edit/plot-edit.wxss');
  assert.match(markup, /class="btn ghost small current-location-btn"/);
  assert.match(styles, /page \.plot-edit-page \.btn\.current-location-btn \{[^}]*display: flex[^}]*align-items: center[^}]*justify-content: center[^}]*line-height: 1\.35/);
});

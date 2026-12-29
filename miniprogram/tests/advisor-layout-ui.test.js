const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const template = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
const styles = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxss'), 'utf8');

test('embedded advisor header keeps its title without the scope badge', () => {
  const header = template.slice(template.indexOf('class="embedded-advisor-head"'), template.indexOf('class="scope-selector"'));
  assert.match(header, /class="embedded-advisor-title">\{\{homeSessionTitle \|\| '参谋'\}\}<\/view>/);
  assert.match(header, /bindtap="collapseHomeWorkspace"[^>]*>收起<\/view>/);
  assert.doesNotMatch(header, /生效范围|embedded-advisor-scope|embedded-scope-value/);
  assert.doesNotMatch(styles, /embedded-advisor-scope|embedded-scope-value/);
  assert.match(template, /class="scope-selector" bindtap="chooseScope"/);
});

test('embedded voice composer uses attach button, a green hold button and a trailing keyboard toggle', () => {
  const composer = template.slice(template.indexOf('class="composer-row"'), template.indexOf('class="composer-note"'));
  const embedded = composer.slice(0, composer.indexOf('class="ib attach-btn"'));
  const voiceBranch = embedded.slice(embedded.indexOf('class="hold embedded-hold'));
  assert.ok(embedded.indexOf('bindtap="openAttachMenu"') < embedded.indexOf('class="hold embedded-hold'));
  assert.ok(voiceBranch.indexOf('bindtap="toggleType"') > 0);
  assert.match(embedded, /class="hold embedded-hold[^>]*catchtouchstart="holdStart"[^>]*catchtouchmove="onVoiceTouchMove"[^>]*catchtouchend="holdEnd"[^>]*catchtouchcancel="holdCancel"/);
  assert.match(embedded, /src="\/assets\/icons\/mic_w.svg" class="ii" mode="aspectFit"/);
  assert.match(embedded, /typing \|\| !hasVoice/);
  assert.match(embedded, /bindconfirm="sendText"/);
  assert.match(styles, /\.advisor-shell\.embedded \.hold \{[^}]*gap: 10rpx;[^}]*border-radius: 26rpx;[^}]*background: #2e5b34; color: #fff;/);
  assert.match(styles, /\.advisor-shell\.embedded \.ib \{[^}]*border: 2rpx solid #e5dfcd;[^}]*background: #fffdf7;/);
});

test('empty prompt and list arrays do not stretch message bubbles', () => {
  assert.match(template, /\{\{\(item\.cards && item\.cards\.length\) \|\| \(item\.prompts && item\.prompts\.length\) \? 'wide' : ''\}\}/);
  assert.doesNotMatch(template, /\|\| item\.prompts \? 'wide'/);
  assert.match(template, /wx:if="\{\{item\.list && item\.list\.length\}\}" class="mlist"/);
});

test('message feedback uses compact accessible local icons without native button widths', () => {
  const feedback = template.slice(template.indexOf('class="answer-feedback"'), template.indexOf('wx:for="{{item.references}}"'));
  assert.equal((feedback.match(/role="button"/g) || []).length, 2);
  assert.equal((feedback.match(/bindtap="feedback" data-req="{{item.reqId}}"/g) || []).length, 2);
  for (const [value, icon, label] of [['helpful', 'up', '有用'], ['unhelpful', 'down', '不准']]) {
    assert.ok(feedback.includes('data-value="' + value + '"'));
    assert.ok(feedback.includes("item.feedback === '" + value + "' ? 'selected' : ''"));
    assert.ok(feedback.includes('aria-label="{{item.feedback === \'' + value + "' ? '" + label + "，已选择' : '" + label + "'}}"));
    const svg = fs.readFileSync(path.join(__dirname, '../assets/icons/thumb_' + icon + '_green.svg'), 'utf8');
    assert.match(svg, /viewBox="0 0 24 24"/);
    assert.match(svg, /fill="none" stroke="#2E5B34"/);
    assert.match(svg, /stroke-width="1.8"/);
  }
  assert.doesNotMatch(feedback, /<button|<text/);
  assert.match(styles, /\.answer-feedback \{[^}]*display: flex/);
  assert.match(styles, /\.feedback-icon \{ width: 18px; height: 18px; \}/);
  assert.match(styles, /\.feedback-button\.selected \{[^}]*border-color: var\(--green\)[^}]*background: var\(--green-l\)/);
});

test('drafts keep primary actions separate from expandable secondary operations', () => {
  const primary = template.slice(template.indexOf('class="row act-b"'), template.indexOf("c.state === 'done'"));
  assert.match(primary, /c.editable[^>]*bindtap="edit" data-id="{{c.id}}"/);
  assert.match(primary, /bindtap="confirm" data-id="{{c.id}}"/);
  assert.doesNotMatch(primary, /checkCard|reject|originalRecord|closeTaskPreview/);
  const secondary = template.slice(template.indexOf('wx:if="{{c.moreOpen}}"'));
  for (const handler of ['checkCard', 'reject', 'closeTaskPreview', 'originalRecord']) assert.ok(secondary.includes('bindtap="' + handler + '" data-id="{{c.id}}"'));
  assert.match(secondary, /wx:if="{{c.hasOriginal}}" class="record-retry" bindtap="originalRecord"/);
  assert.match(template, /aria-expanded="{{c.moreOpen}}" bindtap="toggleCardMore" data-id="{{c.id}}"/);
  assert.ok(template.includes('更多操作，含取消'));
  assert.ok(template.includes('待确认，确认后才保存'));
  assert.doesNotMatch(template, /草稿 v|c.draftVersion/);
  assert.match(template, /wx:if="{{c.warn}}" class="warn"/);
  for (const state of ['done', 'confirming', 'edit', 'uncertain', 'closed']) assert.ok(template.includes("c.state === '" + state + "'"));
});

test('message and suggestion boxes retain inset padding and short embedded bubbles do not grow', () => {
  assert.match(styles, /\.bub \{[^}]*box-sizing: border-box;[^}]*min-width: 0;[^}]*padding: 20rpx 24rpx;/);
  assert.match(styles, /\.advisor-shell\.standalone\.fresh \.bub \{ padding: 20rpx 24rpx; \}/);
  for (const selector of ['prompts', 'prompt']) {
    const rule = styles.match(new RegExp('^\\.' + selector + ' \\{([^}]+)\\}', 'm'))[1];
    for (const declaration of ['box-sizing: border-box;', 'width: 100%;', 'min-width: 0;', 'max-width: 100%;']) assert.ok(rule.includes(declaration), selector + declaration);
  }
  assert.match(styles, /\.prompt \{[^}]*padding: 20rpx 24rpx/);
  assert.match(styles, /\.prompt-a \{[^}]*flex-shrink: 0[^}]*margin-left: 16rpx/);
  assert.match(styles, /\.advisor-shell\.embedded \.bub\.wide \{[^}]*flex: 0 1 auto/);
});

test('layout fix preserves standalone scrolling and existing centered card actions', () => {
  assert.match(styles, /\.body \{ flex: 1; min-height: 0; height: 0;/);
  assert.match(styles, /\.advisor-shell\.embedded \.body \{ flex: none; height: auto;/);
  assert.match(styles, /\.small-b \{[^}]*align-items: center;[^}]*justify-content: center;/);
});

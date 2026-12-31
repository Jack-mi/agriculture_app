const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const template = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
const styles = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxss'), 'utf8');

test('option C dock answer header and standalone scope selector stay separated without legacy scope badges', () => {
  const dockHead = template.slice(template.indexOf('class="dock-answer-head"'), template.indexOf('class="dock-answer-body"'));
  assert.match(dockHead, /class="dock-answer-title">\{\{homeCollect \? \(collectFrom \|\| '参谋'\) : \(dockSheetTitle \|\| '参谋回答'\)\}\}<\/text>/);
  assert.match(dockHead, /catchtap="expandToFullStream"[^>]*>全屏看<\/view>/);
  assert.match(dockHead, /catchtap="closeDockSheet"/);
  assert.doesNotMatch(dockHead, /生效范围|embedded-advisor-scope|embedded-scope-value/);
  assert.doesNotMatch(styles, /embedded-advisor-scope|embedded-scope-value/);
  assert.match(template, /class="scope-selector" bindtap="chooseScope"/);
});

test('option C voice dock uses quick-more toggle, hold button and trailing keyboard toggle', () => {
  const dock = template.slice(template.indexOf('class="dock-composer-row"'), template.indexOf('id="tutorial-input"'));
  const voiceBranch = dock.slice(dock.indexOf('class="dock-voice-btn'));
  assert.ok(dock.indexOf('bindtap="toggleDockMore"') < dock.indexOf('class="dock-voice-btn'));
  assert.ok(voiceBranch.indexOf('bindtap="toggleType"') > 0);
  assert.match(dock, /class="dock-voice-btn[^>]*catchtouchstart="holdStart"[^>]*catchtouchmove="onVoiceTouchMove"[^>]*catchtouchend="holdEnd"[^>]*catchtouchcancel="holdCancel"/);
  assert.match(dock, /src="\/assets\/icons\/mic_green\.svg" class="dock-mic-ic" mode="aspectFit"/);
  assert.match(dock, /typing \|\| !hasVoice/);
  assert.match(dock, /bindconfirm="sendText"/);
  assert.match(styles, /\.dock-shell \{[^}]*background: #1F4024/);
  assert.match(styles, /\.dock-voice-btn \{[^}]*background: #F5E7C6;[^}]*color: #1E241C/);
});

test('empty prompt and list arrays do not stretch message bubbles', () => {
  assert.match(template, /\{\{item\.settlementCard \|\| \(item\.cards && item\.cards\.length\) \|\| \(item\.prompts && item\.prompts\.length\) \? 'wide' : ''\}\}/);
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

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const insight = require('../utils/home-insight');

const base = {
  guest: false, hasPlots: true, today: '2026-11-22',
  plots: [{ id: 'p1', name: '东大块', area: 12 }],
  seasons: [{ id: 's1', plotId: 'p1', crop: 'wheat', status: 'growing' }],
  stages: [{ id: 's1', crop: '小麦', dayN: 14, stage: '出苗期' }],
  tasks: [{ id: 'task1', seasonId: 's1', title: '查苗，缺苗断垄及时补种', due: '11月23日前' }],
  forecastOf: () => [{ date: '2026-11-22', tmin: 16, tmax: 25, p: 0, wind: 2 }],
  observedOf: () => null
};

test('guest briefing explains real setup without inventing plot data or a follow-up', () => {
  const view = insight.build({ guest: true, sample: { plot: '东地', area: 12, crop: '小麦', dayN: 40, ask: '要浇水吗', answer: '示例回答' } });
  assert.equal(view.sample, false);
  assert.equal(view.primaryKind, 'start');
  assert.equal(view.taskId, '');
  assert.equal(view.followUp, '');
  assert.doesNotMatch(JSON.stringify(view), /东地|示例回答|要浇水吗/);
});

test('missing plots and growing seasons expose their real setup actions', () => {
  assert.equal(insight.build({ guest: false, hasPlots: false }).primaryKind, 'addPlot');
  assert.equal(insight.build({ guest: false, hasPlots: true, seasons: [] }).primaryKind, 'newSeason');
});

test('dry plot forecast produces a task briefing with three traceable evidence rows', () => {
  const view = insight.build(base);
  assert.match(view.title, /今天无雨.*查苗/);
  assert.equal(view.taskId, 'task1');
  assert.deepEqual(view.evidence.map(row => row.label), ['生育期', '地块天气', '待办']);
  assert.match(view.evidence[0].text, /东大块.*播种第 14 天/);
  assert.match(view.evidence[1].text, /16–25°C.*无雨/);
  assert.equal(view.primaryKind, 'task');
});

test('rain and wind change operational wording without inventing a completed task', () => {
  const rainy = insight.build({ ...base, forecastOf: () => [{ date: '2026-11-22', p: 52 }] });
  assert.match(rainy.title, /强降雨.*核对/);
  const spray = insight.build({ ...base, tasks: [{ ...base.tasks[0], title: '飞防打药' }], forecastOf: () => [{ date: '2026-11-22', p: 0, wind: 12 }] });
  assert.match(spray.title, /风偏大.*避开/);
  assert.equal(spray.taskId, 'task1');
});

test('missing plot weather never falls back to an unrelated current-location reading', () => {
  const view = insight.build({ ...base, forecastOf: () => [], observedOf: () => null });
  assert.match(view.evidence[1].text, /待更新.*未使用当前位置天气代替/);
  assert.match(view.detail, /安排前再核对实时天气/);
  assert.doesNotMatch(JSON.stringify(view), /undefined|NaN/);
});

test('wind-only evidence stays internally consistent and visible for non-spraying tasks too', () => {
  const windy = { ...base, forecastOf: () => [{ date: '2026-11-22', wind: 12 }] };
  const spray = insight.build({ ...windy, tasks: [{ ...base.tasks[0], title: '飞防打药' }] });
  assert.match(spray.title, /风偏大/);
  assert.match(spray.evidence[1].text, /大风 12m\/s/);
  assert.doesNotMatch(spray.evidence[1].text, /未使用当前位置天气代替/);
  const inspection = insight.build(windy);
  assert.match(inspection.evidence[1].text, /大风 12m\/s/);
});

test('a growing season without tasks still gets a useful follow-up but no fake task route', () => {
  const view = insight.build({ ...base, tasks: [] });
  assert.equal(view.primaryKind, 'follow');
  assert.equal(view.taskId, '');
  assert.match(view.followUp, /东大块/);
  assert.match(view.evidence[2].text, /没有待办/);
});

test('homepage markup preserves the field hero and orders briefing, four entries, then embedded advisor', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxss'), 'utf8');
  const indexSource = fs.readFileSync(path.join(__dirname, '../pages/index/index.js'), 'utf8');
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'));
  const hero = markup.indexOf('class="farm-weather-art"');
  const briefing = markup.indexOf('class="home-insight"');
  const capabilities = markup.indexOf('class="home-capabilities"');
  const advisor = markup.indexOf('<advisor-panel ');
  assert.ok(hero >= 0 && hero < briefing && briefing < capabilities && capabilities < advisor);
  assert.match(markup, /src="\/assets\/weather\/field.jpg"/);
  assert.doesNotMatch(markup, /farm-weather-(?:motion|depth|ripple|bolt)/);
  assert.doesNotMatch(styles, /@keyframes farm-/);
  assert.match(markup, />新增地块</);
  assert.match(markup, />AI种地决策</);
  assert.doesNotMatch(markup, /农事参谋 <text class="cap-ai"/);
  assert.match(markup, /scroll-y class="home-context-scroll"/);
  assert.match(markup, /<view class="home-shell">/);
  assert.doesNotMatch(markup, /homeKeyboard|bind:keyboard/);
  assert.equal(app.window.navigationBarTitleText, '田祖记：种粮大户的 AI 参谋');
  assert.match(styles, /\.home-insight \{[^}]*margin: 24rpx/);
  assert.match(styles, /\.farm-weather \{[^}]*height: 336rpx/);
  assert.match(styles, /\.home-context-scroll \{[^}]*overflow: hidden/);
  assert.match(styles, /\.home-advisor-panel \{[^}]*overflow: visible/);
  assert.ok(advisor < markup.indexOf('<scroll-view wx:if="{{!showAI}}"'));
  assert.match(styles, /\.home-capability \.cap-icon \{[^}]*align-items: center;[^}]*justify-content: center;[^}]*line-height: 0/);
  assert.match(styles, /\.home-capability \{[^}]*align-items: center/);
  assert.match(styles, /\.home-capability \.cap-icon image \{[^}]*display: block;[^}]*margin: auto/);
  assert.equal((markup.match(/class="cap-icon"><image [^>]*mode="aspectFit"/g) || []).length, 4);
  assert.match(indexSource, /const place = value\.position/);
  assert.doesNotMatch(indexSource, /source\.position/);
  for (const match of markup.matchAll(/class="cap-(?:title|subtitle)">([^<]+)</g)) {
    assert.ok(Array.from(match[1]).length <= 6, match[1]);
  }
  assert.match(markup, /class="cap-subtitle">金额·用途</);
});

test('homepage reproduces the approved design hotspots instead of substituting generic controls', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxss'), 'utf8');
  const advisor = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
  const advisorStyles = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxss'), 'utf8');
  for (const asset of ['location_w.svg', 'sun_wheat.svg', 'chevron_down_green.svg', 'message_green.svg', 'clipboard_wheat.svg', 'layers_green.svg', 'cam_green.svg', 'mic_green.svg', 'send_white.svg']) {
    assert.ok(fs.existsSync(path.join(__dirname, '../assets/icons', asset)), asset);
  }
  assert.match(markup, /class="farm-range">\{\{weatherRange \|\| '气温缺测'\}\}/);
  assert.match(markup, /class="farm-update">\{\{\(weatherTime \|\| weatherNotice \|\| '天气待更新'\) \+ ' · 和风天气'\}\}/);
  assert.match(styles, /\.farm-weather \{[^}]*height: 336rpx/);
  assert.match(styles, /\.farm-temperature \{[^}]*font-size: 92rpx/);
  assert.match(styles, /\.home-capabilities \{[^}]*gap: 24rpx/);
  assert.match(advisor, /class="embedded-advisor-head"/);
  assert.match(advisor, /全部地块和账本/);
  assert.match(advisorStyles, /\.embedded-send \{[^}]*width: 88rpx;[^}]*height: 88rpx;[^}]*border-radius: 50%/);
  assert.ok(advisor.indexOf('bindtap="photo"') < advisor.indexOf('class="hold embedded-hold'));
  assert.ok(advisor.indexOf('class="hold embedded-hold') < advisor.indexOf('bindtap="toggleType"'));
  assert.ok(advisor.indexOf('class="tin embedded-tin"') < advisor.indexOf('class="embedded-send'));
});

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

test('homepage markup uses option C segment nav, three farm pulse pills and full-height advisor stream', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxss'), 'utf8');
  const indexSource = fs.readFileSync(path.join(__dirname, '../pages/index/index.js'), 'utf8');
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'));
  const nav = markup.indexOf('<segment-nav active="chat"');
  const pills = markup.indexOf('class="pulse-pills"');
  const advisor = markup.indexOf('<advisor-panel ');
  assert.ok(nav >= 0 && nav < pills && pills < advisor);
  assert.match(markup, /<advisor-progress-pill/);
  assert.match(markup, /mode="stream"/);
  assert.match(markup, /<global-history-drawer/);
  assert.doesNotMatch(markup, /farm-weather-(?:motion|depth|ripple|bolt)/);
  assert.doesNotMatch(styles, /@keyframes farm-/);
  assert.equal((markup.match(/class="pulse-pill"/g) || []).length, 3);
  assert.match(markup, /id="home-context-scroll" class="home-shell"/);
  assert.doesNotMatch(markup, /homeKeyboard|bind:keyboard/);
  assert.equal(app.window.navigationBarTitleText, '田祖记：种粮大户的 AI 参谋');
  assert.match(styles, /\.home-shell \{[^}]*flex: 1;[^}]*min-height: 0;[^}]*height: 0/);
  assert.match(styles, /\.home-stream-panel \{[^}]*flex: 1;[^}]*min-height: 0;[^}]*height: 0/);
  assert.match(indexSource, /const place = value\.position/);
  assert.doesNotMatch(indexSource, /source\.position/);
});

test('homepage reproduces option C dock controls, stream briefing and required local icon assets', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8');
  const advisor = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
  const advisorStyles = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxss'), 'utf8');
  for (const asset of ['location_w.svg', 'sun_wheat.svg', 'history_green.svg', 'message_green.svg', 'cam_green.svg', 'mic_green.svg', 'send_white.svg', 'receipt_text_green.svg', 'sprout_green.svg', 'flask_agri.svg', 'wallet_green.svg', 'cloud_sun_green.svg', 'leaf_agri.svg']) {
    assert.ok(fs.existsSync(path.join(__dirname, '../assets/icons', asset)), asset);
  }
  assert.match(markup, /weatherTemp/);
  assert.match(markup, /weatherPlaceShort/);
  assert.match(advisor, /class="stream-brief"/);
  assert.match(advisor, /全部地块和账本/);
  assert.match(advisorStyles, /\.dock-shell \{[^}]*background: #1F4024/);
  assert.ok(advisor.indexOf('bindtap="toggleDockMore"') < advisor.indexOf('class="dock-voice-btn'));
  assert.ok(advisor.indexOf('bindtap="toggleType"', advisor.indexOf('class="dock-voice-btn')) > advisor.indexOf('class="dock-voice-btn'));
  assert.ok(advisor.indexOf('class="dock-input"') < advisor.indexOf('class="dock-send-btn'));
});

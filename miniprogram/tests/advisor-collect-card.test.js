const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { authenticate, clientFixture } = require('./account-test-db');

clientFixture();
const store = require('../utils/store');
const runtime = require('../utils/advisor-runtime');
const template = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxml'), 'utf8');
const styles = fs.readFileSync(path.join(__dirname, '../utils/advisor-template.wxss'), 'utf8');

let memory;
function reset() {
  memory = { guyuji_openid: 'one' };
  global.wx = {
    getStorageSync: key => memory[key] === undefined ? '' : JSON.parse(JSON.stringify(memory[key])),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    showToast() {},
    showModal() {},
    navigateTo() {}
  };
  authenticate('one');
  store.replaceAll({ _owner: 'one' });
}

function panel() {
  const data = JSON.parse(JSON.stringify(runtime.data));
  const instance = Object.assign({}, runtime, { data, ctx: { homeConversation: true }, history: [], cards: {}, _account: 'one', _closed: false, sent: null });
  instance.setData = update => { Object.assign(instance.data, update); };
  instance.requireLogin = () => true;
  instance.saveDraft = () => {};
  instance.send = (text, source, pending) => { instance.sent = { text, source, pending }; };
  return instance;
}

function input(value, field) {
  return { currentTarget: { dataset: { field } }, detail: { value } };
}

test('collect card is wired into the advisor template with a plot dropdown', () => {
  assert.match(template, /<template wx:if="\{\{homeCollect\}\}" is="collectCard"/);
  assert.match(template, /<view id="advisor-collect-card" class="collect/);
  assert.ok(template.indexOf('<template wx:if="{{homeCollect}}" is="collectCard"') < template.indexOf('wx:for="{{msgs}}"'), 'collect card must be anchored above messages');
  assert.match(template, /bindinput="onCollectInput"/);
  assert.match(template, /bindtap="submitCollect"/);
  assert.doesNotMatch(template, /改用说话/);
  assert.doesNotMatch(template, /bindtap="dismissCollect"/);
  assert.match(template, /bindtap="collapseHomeWorkspace"/);
  assert.match(template, /picker mode="selector" range="\{\{collectPlots\}\}" range-key="name" value="\{\{collectPlotIndex\}\}" bindchange="pickCollectPlot"/);
  assert.match(template, /class="collect-select"/);
  assert.doesNotMatch(template, /tapCollectPlot/);
  assert.match(styles, /\.collect \{/);
  assert.match(styles, /\.collect-select \{/);
});

test('plot card collects name and area then sends a structured message', () => {
  reset();
  const view = panel();
  view.openHomeIntent('plotAdd');
  assert.equal(view.data.homeCollect, 'plot');
  assert.equal(view.data.collectTitle, '先给我这几样');
  view.submitCollect();
  assert.equal(view.data.homeCollect, 'plot');
  assert.match(view.data.collectError, /地块名称/);
  view.onCollectInput(input('村东大块', 'name'));
  view.onCollectInput(input('42', 'area'));
  view.submitCollect();
  assert.equal(view.data.homeCollect, '');
  assert.match(view.sent.text, /村东大块/);
  assert.match(view.sent.text, /42 亩/);
  assert.equal(view.sent.source, 'manual');
  assert.equal(view.sent.pending, null);
});

test('log card uses a plot dropdown and only asks for material on fertilize or spray', () => {
  reset();
  store.plots.save({ id: 'p1', name: '东大块', area: 12 });
  store.plots.save({ id: 'p2', name: '河边地', area: 8 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-09-30' });
  const view = panel();
  view.openHomeIntent('log');
  assert.equal(view.data.homeCollect, 'log');
  assert.deepEqual(view.data.collectPlots.slice(0, 2).map(plot => plot.name), ['东大块', '河边地']);
  assert.equal(view.data.collectPlots[view.data.collectPlotIndex].name, '东大块');
  assert.equal(view.data.collectNeedMaterial, false);
  view.pickCollectPlot({ detail: { value: '1' } });
  assert.equal(view.data.collect.plotId, 'p2');
  assert.equal(view.data.collectPlots[view.data.collectPlotIndex].name, '河边地');
  view.submitCollect();
  assert.match(view.data.collectError, /今天干的活/);
  view.tapCollectAct({ currentTarget: { dataset: { name: '施肥' } } });
  assert.equal(view.data.collectNeedMaterial, true);
  view.onCollectInput(input('尿素', 'material'));
  view.onCollectInput(input('20', 'rate'));
  view.submitCollect();
  assert.equal(view.data.homeCollect, '');
  assert.match(view.sent.text, /河边地/);
  assert.match(view.sent.text, /施肥/);
  assert.match(view.sent.text, /尿素 20 斤\/亩/);
});

test('cost card validates amount and sends direction, category and scope', () => {
  reset();
  store.plots.save({ id: 'p1', name: '东大块', area: 12 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: '2026-09-30' });
  const view = panel();
  view.openHomeIntent('cost');
  assert.equal(view.data.homeCollect, 'cost');
  assert.equal(view.data.collect.dir, 'out');
  assert.equal(view.data.collectCats.length, 5);
  view.submitCollect();
  assert.match(view.data.collectError, /金额/);
  view.onCollectInput(input('1280', 'amount'));
  view.submitCollect();
  assert.equal(view.data.homeCollect, '');
  assert.match(view.sent.text, /支出 1280 元/);
  assert.match(view.sent.text, /农资投入/);
  assert.match(view.sent.text, /东大块/);
});

test('log falls back to the plot card when no plot exists', () => {
  reset();
  const view = panel();
  view.openHomeIntent('log');
  assert.equal(view.data.homeCollect, 'plot');
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domain = require('../utils/business-domain');
const C = require('../utils/const');

const filename = path.join(__dirname, '../pages/season/season.js');
const source = fs.readFileSync(filename, 'utf8');
const flows = [
  { method: 'calibrateStage', event: { detail: { value: '0' } }, type: 'stage.calibrate', fields: { observedStage: 'mature', date: '2026-11-10' } },
  { method: 'editSeed', content: '4.5', type: 'season.update', fields: { patch: { seedRateDecimal: '4.5' } } },
  { method: 'editTillage', content: '  deep tillage  ', type: 'season.update', fields: { patch: { tillage: 'deep tillage' } } },
  { method: 'reopen', type: 'harvest.upsert', fields: { mode: 'single', withdraw: true } },
  { method: 'delSeason', type: 'season.remove', fields: {} },
  { method: 'editVariety', pick: 0, content: '  manual variety  ', type: 'season.update', fields: { patch: { variety: 'manual variety' } } },
  { method: 'editVariety', pick: 1, type: 'season.update', fields: { patch: { variety: 'quick variety' } } },
  { method: 'editVariety', pick: 2, type: 'season.update', fields: { patch: { variety: '' } } }
];

function harness() {
  const session = { openid: 'one', generation: 1, token: 'original' };
  let snapshot = {
    plots: [{ id: 'plot', name: 'fixture', area: 10 }],
    seasons: [{ id: 'season', plotId: 'plot', crop: 'corn', sowDate: '2026-06-01', status: 'done', harvestDate: '2026-09-01', yieldJin: 100, variety: 'existing', seedRate: 3, tillage: 'existing' }],
    costs: [], logs: [], tasks: [], tags: {}, weather: {}
  };
  const writes = [], modals = [], sheets = [], messages = [], effects = { renders: 0, backs: 0 };
  const auth = {
    requireSession() { if (!session.token) throw new Error('noauth'); return { ...session }; },
    check(original) { assert.deepEqual(this.requireSession(), original, 'account_changed'); }
  };
  const store = {
    seasons: {
      get: id => snapshot.seasons.find(season => season.id === id && !season.deletedAt),
      varieties: () => ({ all: ['quick variety'] })
    },
    db: () => snapshot,
    executeBusiness(type, payload) {
      const command = typeof type === 'object' ? type : { commandType: type, payload, commandId: 'command-' + writes.length };
      const result = domain.execute(snapshot, command, { today: '2026-11-10', now: Date.parse('2026-11-10T00:00:00Z') });
      writes.push(structuredClone(command)); snapshot = result.snapshot;
      return { ok: true };
    }
  };
  let definition;
  vm.runInNewContext(source, {
    Page: value => { definition = value; },
    require: name => name.endsWith('/store.js') ? store : name.endsWith('/auth.js') ? auth : name.endsWith('/business-domain.js') ? domain : name.endsWith('/const.js') ? C : name.endsWith('/util.js') ? { today: () => '2026-11-10', uid: prefix => prefix + '-test', toast: text => messages.push(text) } : {},
    wx: { showModal: options => modals.push(options), showActionSheet: options => sheets.push(options), navigateBack: () => { effects.backs++; } }
  }, { filename });
  const page = Object.assign({}, definition, {
    data: { ...structuredClone(definition.data), id: 'season', season: structuredClone(snapshot.seasons[0]), stageOptions: [{ key: 'mature', name: 'mature' }] },
    render() { effects.renders++; }
  });
  return { page, session, store, writes, modals, sheets, messages, effects, snapshot: () => structuredClone(snapshot) };
}

function open(flow, fixture) {
  fixture.page[flow.method](flow.event);
  if (flow.method === 'editVariety' && flow.pick === 0) fixture.sheets.at(-1).success({ tapIndex: 0 });
  return () => flow.method === 'editVariety' && flow.pick !== 0
    ? fixture.sheets.at(-1).success({ tapIndex: flow.pick })
    : fixture.modals.at(-1).success({ confirm: true, content: flow.content });
}

test('unchanged native callbacks preserve the original command payloads', () => {
  for (const flow of flows) {
    const fixture = harness(); open(flow, fixture)();
    assert.equal(fixture.writes.length, 1, flow.method);
    assert.equal(fixture.writes[0].commandType, flow.type);
    assert.deepEqual(fixture.writes[0].payload, { seasonId: 'season', ...flow.fields });
    assert.equal(fixture.effects.backs, flow.method === 'delSeason' ? 1 : 0);
  }
});

test('old callbacks reject switched accounts, renewed identity and logout', () => {
  for (const change of [fixture => { fixture.session.openid = 'two'; }, fixture => { fixture.session.generation++; }, fixture => { fixture.session.token = 'replacement'; }, fixture => { fixture.session.token = ''; }]) {
    for (const flow of flows) {
      const fixture = harness(), confirm = open(flow, fixture);
      change(fixture); const before = fixture.snapshot(); confirm();
      assert.deepEqual(fixture.snapshot(), before, flow.method);
      assert.equal(fixture.writes.length, 0, flow.method);
      assert.deepEqual(fixture.effects, { renders: 0, backs: 0 });
    }
  }
});

test('open dialogs reject redirected, changed and deleted season targets', () => {
  for (const change of [fixture => { fixture.page.data.id = 'other-season'; }, fixture => { fixture.store.seasons.get('season').variety = 'newer value'; }, fixture => { fixture.store.seasons.get('season').deletedAt = 1; }]) {
    for (const flow of flows) {
      const fixture = harness(), confirm = open(flow, fixture);
      change(fixture); const before = fixture.snapshot(); confirm();
      assert.deepEqual(fixture.snapshot(), before, flow.method);
      assert.equal(fixture.writes.length, 0, flow.method);
      assert.deepEqual(fixture.effects, { renders: 0, backs: 0 });
    }
  }
});

test('variety selection retains the first action-sheet identity and version', () => {
  for (const change of [fixture => { fixture.session.openid = 'two'; }, fixture => { fixture.page.data.id = 'other-season'; }, fixture => { fixture.store.seasons.get('season').tillage = 'newer value'; }]) {
    const fixture = harness(); fixture.page.editVariety(); change(fixture);
    fixture.sheets[0].success({ tapIndex: 0 });
    assert.equal(fixture.modals.length, 0);
    assert.equal(fixture.writes.length, 0);
  }
});

test('cancelled modals and action sheets never write or refresh', () => {
  for (const flow of flows.filter(flow => flow.method !== 'editVariety' || flow.pick === 0)) {
    const fixture = harness(); open(flow, fixture);
    fixture.modals.at(-1).success({ confirm: false, content: flow.content });
    assert.equal(fixture.writes.length, 0, flow.method);
    assert.deepEqual(fixture.effects, { renders: 0, backs: 0 });
  }
  const fixture = harness(); fixture.page.editVariety();
  fixture.sheets[0].fail({ errMsg: 'showActionSheet:fail cancel' });
  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.modals.length, 0);
  assert.deepEqual(fixture.messages, []);
});

test('season deletion keeps its native safe confirmation and soft-delete semantics', () => {
  const fixture = harness(); fixture.page.delSeason();
  assert.equal(fixture.modals[0].title, '删除这一季');
  assert.equal(fixture.modals[0].content, '移入回收站，30天内可恢复该季、农事和任务。共用账只移除本季份额，其他季不动；库存不表示实物回库。');
  assert.equal(fixture.modals[0].confirmText, '移入回收');
  assert.equal(fixture.modals[0].confirmColor, '#B3372B');
  fixture.modals[0].success({ confirm: true });
  assert.ok(fixture.snapshot().seasons[0].deletedAt);
  assert.equal(fixture.effects.backs, 1);
});

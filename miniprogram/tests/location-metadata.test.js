const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const domainPaths = [
  '../utils/business-domain.js',
  '../../cloudfunctions/userRecords/business-domain.js',
  '../../cloudfunctions/advisorAgent/business-domain.js'
];
const domains = domainPaths.map(filename => ({ filename, domain: require(filename) }));
const capturedAt = 1795665600000;

function fixture() {
  const plot = { id: 'plot', name: '东地', area: 10, lat: 30, lng: 120, address: '旧位置地址', locationSource: 'device_location', coordinateSystem: 'gcj02', locationAccuracy: 18, locationCapturedAt: 1000 };
  return { plots: [plot, { ...plot, id: 'untouched', name: '西地' }], seasons: [], costs: [], logs: [], tasks: [], memory: [], weather: {}, tags: {} };
}
function locate(domain, position = {}, input = fixture()) {
  return domain.execute(input, { commandId: 'new-selection', commandType: 'plot.locate', payload: { plotId: 'plot', selectionReceiptId: 'selected:' + capturedAt, selectedPosition: { lat: 31.2, lng: 121.4, ...position } } }, { today: '2026-11-26', now: capturedAt });
}

for (const { filename, domain } of domains) {
  test(filename + ': missing, null, blank and invalid accuracy are unknown, never false zero', () => {
    for (const accuracy of [undefined, null, '', ' ', '0', '12.5', false, true, -1, NaN, Infinity, -Infinity]) {
      const result = locate(domain, { accuracy, capturedAt });
      assert.equal(result.snapshot.plots[0].locationAccuracy, null, String(accuracy));
      assert.equal(result.snapshot.plots[0].locationCapturedAt, capturedAt);
    }
    assert.equal(locate(domain).snapshot.plots[0].locationAccuracy, null);
  });

  test(filename + ': real numeric zero and nonnegative fractional accuracy are retained', () => {
    for (const accuracy of [0, 12.5]) {
      const plot = locate(domain, { accuracy, capturedAt, address: '新位置地址', source: 'user_selected' }).snapshot.plots[0];
      assert.equal(plot.locationAccuracy, accuracy);
      assert.equal(plot.locationCapturedAt, capturedAt);
      assert.equal(plot.locationSource, 'user_selected');
      assert.equal(plot.coordinateSystem, 'gcj02');
      assert.equal(plot.address, '新位置地址');
    }
  });

  test(filename + ': new selections clear old metadata with JSON-safe nulls, without migrating other plots', () => {
    const input = fixture(), before = structuredClone(input);
    const result = locate(domain, {}, input);
    const plot = result.snapshot.plots[0];
    assert.equal(plot.locationAccuracy, null);
    assert.equal(plot.locationCapturedAt, null);
    assert.equal(plot.locationSource, 'user_selected');
    assert.equal(plot.address, '');
    assert.equal(plot.lat, 31.2);
    assert.equal(plot.lng, 121.4);
    const next = JSON.parse(JSON.stringify(result.changes.find(change => change.collection === 'plots' && change.id === 'plot').next));
    assert.equal(Object.hasOwn(next, 'locationAccuracy'), true);
    assert.equal(Object.hasOwn(next, 'locationCapturedAt'), true);
    assert.equal(next.locationAccuracy, null);
    assert.equal(next.locationCapturedAt, null);
    assert.deepEqual(result.snapshot.plots[1], before.plots[1]);
    assert.deepEqual(input, before);
    const renamed = domain.execute(input, { commandId: 'rename-only', commandType: 'plot.update', payload: { id: 'plot', patch: { name: '改名' } } }, { today: '2026-11-26', now: capturedAt }).snapshot.plots[0];
    assert.equal(renamed.locationAccuracy, 18);
    assert.equal(renamed.locationCapturedAt, 1000);
  });

  test(filename + ': only safe integer capturedAt replaces old capture time', () => {
    for (const time of [undefined, null, '', ' ', String(capturedAt), false, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]) {
      const plot = locate(domain, { accuracy: 0, capturedAt: time }).snapshot.plots[0];
      assert.equal(plot.locationAccuracy, 0);
      assert.equal(plot.locationCapturedAt, null, String(time));
    }
    for (const time of [0, capturedAt]) assert.equal(locate(domain, { capturedAt: time }).snapshot.plots[0].locationCapturedAt, time);
  });
}

test('client and both cloud domain copies remain byte-identical and produce the same location changes', () => {
  const source = fs.readFileSync(require.resolve(domainPaths[0]), 'utf8');
  for (const filename of domainPaths.slice(1)) assert.equal(fs.readFileSync(require.resolve(filename), 'utf8'), source);
  for (const position of [{}, { accuracy: null }, { accuracy: ' ' }, { accuracy: 0, capturedAt }, { accuracy: 8.5, source: 'device_location', capturedAt }]) {
    const results = domains.map(({ domain }) => locate(domain, position));
    for (const result of results.slice(1)) assert.deepEqual(result, results[0]);
  }
});

function advisorHarness(options = {}) {
  const session = { account: 'owner', generation: 1 };
  let snapshot = fixture(), definition;
  const calls = [], locations = [], toasts = [], states = [];
  const domain = domains[0].domain;
  const filename = path.join(__dirname, '../utils/advisor-runtime.js');
  const chat = {
    dedicatedRoute: () => null,
    async executeConfirmed(card, operation, editedPayload) {
      calls.push(structuredClone(editedPayload));
      if (options.execute) return options.execute(editedPayload);
      snapshot = locate(domain, editedPayload.selectedPosition, snapshot).snapshot;
      return { ok: true };
    }
  };
  const store = { plots: { get: id => snapshot.plots.find(plot => plot.id === id) } };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    require: name => name === './chat.js' ? chat : name === './store.js' ? store : name === './auth.js' ? { state: () => ({ generation: session.generation }) } : {},
    wx: { getStorageSync: () => session.account, chooseLocation: args => locations.push(args), showToast: args => toasts.push(args.title) },
    Date: { now: () => capturedAt }
  }, { filename });
  definition = module.exports;
  const card = { id: 'location-card', type: 'plot.locate', payload: { plotId: 'plot' } };
  const panel = Object.assign({}, definition, {
    data: { msgs: [{ cards: [{ id: card.id, state: 'open' }] }] },
    ctx: {}, cards: { [card.id]: card }, history: [], _account: 'owner', _sessionGeneration: 1, _closed: false,
    setCardState(id, state) { this.data.msgs[0].cards[0].state = state; states.push(state); },
    noteCard() {}, trackActionCompletion() {}
  });
  return { panel, card, session, store, calls, locations, toasts, states, snapshot: () => structuredClone(snapshot), confirm: () => panel.confirm({ currentTarget: { dataset: { id: card.id } } }) };
}

test('AI map selection without a new address clears the old address and captures only the new point metadata', async () => {
  for (const address of [undefined, '', null]) {
    const f = advisorHarness();
    await f.confirm();
    await f.locations[0].success({ latitude: 32, longitude: 118, name: '', address });
    assert.equal(f.calls.length, 1);
    const selected = f.calls[0].selectedPosition;
    assert.equal(selected.address, '');
    assert.equal(selected.source, 'user_selected');
    assert.equal(selected.capturedAt, capturedAt);
    assert.equal(f.calls[0].selectionReceiptId, 'selected:' + selected.capturedAt);
    const plot = f.snapshot().plots[0];
    assert.equal(plot.address, '');
    assert.equal(plot.lat, 32);
    assert.equal(plot.lng, 118);
    assert.equal(plot.locationAccuracy, null);
    assert.equal(plot.locationCapturedAt, capturedAt);
    assert.equal(plot.locationSource, 'user_selected');
    assert.equal(f.panel._busy, '');
    assert.equal(f.states.at(-1), 'done');
  }
});

test('AI map selection retains new address and actual zero accuracy, not old metadata', async () => {
  for (const address of [{ name: '新点名称', address: '新点地址' }, { name: '', address: '新点地址' }]) {
    const f = advisorHarness(); await f.confirm();
    await f.locations[0].success({ latitude: 32, longitude: 118, accuracy: 0, ...address });
    const plot = f.snapshot().plots[0];
    assert.equal(plot.address, address.name || address.address);
    assert.equal(plot.locationAccuracy, 0);
    assert.equal(plot.locationCapturedAt, capturedAt);
  }
});

test('cancelled AI selection and its late callbacks preserve the original plot; reselection accepts only the new callback', async () => {
  const f = advisorHarness(), before = f.snapshot();
  await f.confirm();
  f.locations[0].fail({ errMsg: 'chooseLocation:fail cancel' });
  assert.equal(f.states.at(-1), 'open');
  assert.equal(f.panel._busy, '');
  await f.locations[0].success({ latitude: 1, longitude: 2, name: '迟到位置' });
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.calls.length, 0);
  await f.confirm();
  const states = f.states.slice(), toasts = f.toasts.slice();
  f.locations[0].fail({ errMsg: 'late failure' });
  await f.locations[0].success({ latitude: 1, longitude: 2 });
  assert.deepEqual(f.states, states);
  assert.deepEqual(f.toasts, toasts);
  await f.locations[1].success({ latitude: 32, longitude: 118, name: '重新选点' });
  await f.locations[1].success({ latitude: 1, longitude: 2 });
  f.locations[1].fail({ errMsg: 'late failure after success' });
  assert.equal(f.calls.length, 1);
  assert.equal(f.snapshot().plots[0].address, '重新选点');
  assert.equal(f.states.at(-1), 'done');
});

test('late AI selection ignores closed/replaced sessions, changed accounts, revised cards and redirected targets', async () => {
  const changes = [
    f => { f.panel._closed = true; },
    f => { f.panel._sessionGeneration++; },
    f => { f.session.account = 'other'; },
    f => { f.panel._account = 'other'; },
    f => { f.session.generation++; },
    f => { f.panel.cards[f.card.id] = { ...f.card, draftVersion: 2 }; },
    f => { f.card.payload.plotId = 'untouched'; }
  ];
  for (const change of changes) {
    const f = advisorHarness(); await f.confirm(); change(f);
    const before = f.snapshot(), states = f.states.slice();
    await f.locations[0].success({ latitude: 1, longitude: 2, name: '迟到位置' });
    f.locations[0].fail({ errMsg: 'late failure' });
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.snapshot(), before);
    assert.deepEqual(f.states, states);
  }
});

test('AI selection does not overwrite a plot changed while the native map was open', async () => {
  const f = advisorHarness(); await f.confirm();
  f.store.plots.get('plot').address = '另一处新地址';
  const before = f.snapshot();
  await f.locations[0].success({ latitude: 1, longitude: 2 });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.states.at(-1), 'open');
});

test('late AI confirmation completion cannot mutate a closed or renewed panel', async () => {
  for (const change of [f => { f.panel._closed = true; }, f => { f.panel._sessionGeneration++; }, f => { f.session.generation++; }]) {
    let release;
    const f = advisorHarness({ execute: () => new Promise(resolve => { release = resolve; }) });
    await f.confirm();
    const pending = f.locations[0].success({ latitude: 32, longitude: 118 });
    change(f); const states = f.states.slice();
    release({ ok: true }); await pending;
    assert.deepEqual(f.states, states);
  }
});

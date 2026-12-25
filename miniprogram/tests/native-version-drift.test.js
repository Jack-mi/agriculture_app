const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domain = require('../utils/business-domain');

function harness(name, create = false, options = {}) {
  const session = { openid: 'one', generation: 1, token: 'original' };
  const records = {
    plots: options.plots || { plot: { id: 'plot', name: 'Field', area: 10, address: '', lat: '', lng: '' } },
    seasons: { season: { id: 'season', plotId: 'plot', sowDate: '2026-06-01', harvestDate: '2026-09-01' } }
  };
  const writes = [], locations = [], picks = [], fills = [], messages = [], navigations = [];
  let nextId = 0, failLocate = false, definition;
  const store = {
    plots: { get: id => records.plots[id] }, seasons: { get: id => records.seasons[id] },
    executeBusiness(type, payload) {
      writes.push({ type, payload: structuredClone(payload) });
      if (type === 'plot.locate') {
        if (failLocate) throw new Error('locate_failed');
        records.plots[payload.plotId] = { ...records.plots[payload.plotId], ...payload.selectedPosition };
      } else if (type === 'season.update') records.seasons[payload.seasonId] = { ...records.seasons[payload.seasonId], ...payload.patch };
      else {
        const values = payload.patch || payload;
        records.plots[payload.id] = { ...records.plots[payload.id], ...values, id: payload.id, area: Number(values.areaDecimal) };
      }
      return { ok: true };
    }
  };
  const auth = {
    requireSession: () => ({ ...session }),
    check: original => { assert.deepEqual(original, session, 'account_changed'); },
    publicPlace: options.publicPlace
  };
  const filename = name === 'plot-edit'
    ? path.join(__dirname, '../subpackages/plot/edit.js')
    : path.join(__dirname, '../pages', name, name + '.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: value => { definition = value; },
    require: request => request.endsWith('/map-position.js') ? require('../utils/map-position.js') : request.endsWith('/plot-boundary-editor.js') ? { onLoad() {}, active: () => true } : request.endsWith('/store.js') ? store : request.endsWith('/auth.js') ? auth : request.endsWith('/business-domain.js') ? domain : request.endsWith('/plot-boundary.js') ? options.boundaries || { draft: () => null } : request.endsWith('/plot-geometry.js') ? require('../subpackages/plot/lib/plot-geometry') : request.endsWith('/sync.js') ? options.sync : request.endsWith('/util.js') ? { recordQuery: value => value, uid: prefix => prefix + (++nextId), today: () => '2026-11-10', toast: text => messages.push(text) } : request.endsWith('/weather.js') ? { fillSeason: season => new Promise((resolve, reject) => fills.push({ season: structuredClone(season), resolve, reject })) } : {},
    wx: { setNavigationBarTitle() {}, navigateTo: options => navigations.push(options), getLocation: options => locations.push(options), chooseLocation: options => picks.push(options) },
    setTimeout: () => 0
  }, { filename });
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch); },
    render() { this.renders = (this.renders || 0) + 1; this.data.season = structuredClone(records.seasons[this.data.id]); this._seasonVersion = domain.version(records.seasons[this.data.id]); }
  });
  if (name === 'plot-edit') {
    const query = { id: options.plotId || 'plot' };
    if (options.focus) query.focus = 'location';
    page.onLoad(create ? {} : query);
  }
  else { page.data.id = 'season'; page._visible = true; page.render(); }
  return { page, records, session, writes, locations, picks, fills, messages, navigations, picked(pos) { navigations.at(-1).events.picked(pos); }, failLocate() { failLocate = true; } };
}

test('plot picker always opens at the current device position and a cancelled pick writes nothing', () => {
  const plot = { id: 'plot', name: 'Field', area: 10, address: '原地址', lat: 39.9, lng: 116.4, coordinateSystem: 'wgs84' };
  const f = harness('plot-edit', false, { plots: { plot } });
  const before = structuredClone(f.records.plots.plot);
  f.page.pickLoc();
  assert.equal(f.navigations[0].url, '/subpackages/plot/locate');
  assert.deepEqual(f.records.plots.plot, before);
  assert.equal(f.page.data.lat, 39.9);
  assert.equal(f.writes.length, 0);
});

test('plots 去定位 opens the native picker instead of staying on the edit form', () => {
  const f = harness('plot-edit', false, { focus: true });
  assert.equal(f.navigations[0].url, '/subpackages/plot/locate');
});

test('the map locate button opens the native picker at the current position, not the saved plot', () => {
  const f = harness('plot-edit');
  f.page.locateMap();
  assert.equal(f.navigations[0].url, '/subpackages/plot/locate');
});
test('missing device accuracy cannot become zero metres in the location editor', () => {
  for (const accuracy of [undefined, null, '', '0']) {
    const f = harness('plot-edit'); f.page.useCurrent();
    assert.equal(f.locations[0].isHighAccuracy, true);
    assert.equal(f.locations[0].highAccuracyExpireTime, 5000);
    f.locations[0].success({ latitude: 31, longitude: 121, accuracy });
    assert.equal(f.page._selectedPosition.accuracy, null);
    assert.doesNotMatch(f.page.data.address, /±0米/);
  }
});
test('a map pick older than the latest location entrance is ignored', () => {
  const f = harness('plot-edit');
  f.page.pickLoc();
  const stale = f.navigations[0].events.picked;
  f.page.useCurrent();
  f.locations[0].success({ latitude: 31, longitude: 121 });
  const data = structuredClone(f.page.data), receipt = f.page._selectionReceiptId;
  stale({ latitude: 1, longitude: 2, address: 'old' });
  assert.deepEqual(f.page.data, data); assert.equal(f.page._selectionReceiptId, receipt);
  assert.equal(f.messages.length, 0); assert.equal(f.writes.length, 0);
});

test('location callbacks ignore redirected targets, changed plots and switched accounts', () => {
  for (const method of ['pickLoc', 'useCurrent']) for (const change of [f => { f.page.data.id = 'other'; }, f => { f.records.plots.plot.name = 'changed'; }, f => { f.session.generation++; }]) {
    const f = harness('plot-edit'); f.page[method](); change(f);
    const data = structuredClone(f.page.data);
    if (method === 'pickLoc') f.picked({ latitude: 1, longitude: 2, address: '迟到位置' });
    else f.locations[0].success({ latitude: 1, longitude: 2 });
    assert.deepEqual(f.page.data, data); assert.equal(f.page._selectionReceiptId, undefined);
  }
});

test('plot save rejects displayed baseline drift, deleted targets and account changes', () => {
  for (const change of [f => { f.records.plots.plot.area = 20; }, f => { delete f.records.plots.plot; }, f => { f.page.data.id = 'other'; }, f => { f.session.openid = 'two'; }]) {
    const f = harness('plot-edit'); f.page.data.name = 'edited'; change(f); f.page.save();
    assert.equal(f.writes.length, 0); assert.equal(f.page.data.name, 'edited');
  }
});

test('own plot update or creation advances baseline before locate and never repeats selection', () => {
  for (const create of [false, true]) {
    const f = harness('plot-edit', create); f.page.data.name = 'edited'; f.page.data.area = '12';
    f.page.pickLoc(); f.picked({ latitude: 31, longitude: 121, address: '地图选点' }); f.page.save();
    assert.deepEqual(f.writes.map(row => row.type), [create ? 'plot.create' : 'plot.update', 'plot.locate']);
    assert.equal(f.page._plotVersion, domain.version(f.records.plots[f.page.data.id]));
    f.page.save(); assert.equal(f.writes.filter(row => row.type === 'plot.locate').length, 1);
  }
});

test('device location preserves its source and accuracy instead of pretending to be a surveyed point', () => {
  const f = harness('plot-edit');
  f.page.useCurrent();
  f.locations[0].success({ latitude: 39.9, longitude: 116.4, accuracy: 12.5 });
  f.page.save();
  const position = f.writes.find(row => row.type === 'plot.locate').payload.selectedPosition;
  assert.equal(position.source, 'device_location');
  assert.equal(position.accuracy, 12.5);
  assert.equal(Number.isSafeInteger(position.capturedAt), true);
  assert.match(position.address, /已定位.*12\.5/);
  assert.equal(position.coordinateSystem, undefined);
});

test('device location shows the resolved district label and drops stale lookups', async () => {
  const pending = [];
  const f = harness('plot-edit', false, { publicPlace: () => new Promise(resolve => pending.push(resolve)) });
  f.page.useCurrent();
  f.locations[0].success({ latitude: 35.2, longitude: 116.1, accuracy: 8 });
  f.page.useCurrent();
  f.locations[1].success({ latitude: 36.6, longitude: 117.1, accuracy: 5 });
  pending[1]({ result: { place: { label: '济南市 · 历城区' } } });
  pending[0]({ result: { place: { label: '菏泽市 · 巨野县' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.page.data.address, '济南市 · 历城区');
  f.page.save();
  assert.equal(f.writes.find(row => row.type === 'plot.locate').payload.selectedPosition.address, '济南市 · 历城区');
});

test('plot update remains retryable after locate fails without adopting later external changes', () => {
  const f = harness('plot-edit'); f.page.pickLoc(); f.picked({ latitude: 31, longitude: 121, address: '地图选点' });
  f.failLocate(); f.page.save(); assert.equal(f.page._plotVersion, domain.version(f.records.plots.plot));
  f.records.plots.plot.name = 'external'; const count = f.writes.length; f.page.save(); assert.equal(f.writes.length, count);
});

test('a saved new plot resumes its boundary write after restart without a second plot or command', async () => {
  const vertices = [[117, 34], [117.001, 34], [117.001, 34.001]];
  const drafts = new Map([['@new', { vertices, version: 0, source: 'manual' }]]);
  const submitted = [];
  let commands = 0, offline = true, storageFull = false;
  const boundaries = {
    NEW: '@new',
    draft: (session, id) => drafts.get(id) || null,
    read: async () => ({ boundary: null }),
    write(session, id, value) {
      if (storageFull && id !== '@new' && value) throw new Error('storage full');
      if (value) drafts.set(id, value);
      else drafts.delete(id);
    },
    prepare: id => ({ commandId: 'boundary-' + (++commands), plotId: id }),
    async submit(session, id) {
      const pending = drafts.get(id);
      if (!pending) return null;
      submitted.push({ id, commandId: pending.command.commandId });
      if (offline) throw new Error('offline');
      drafts.delete(id);
      return { ok: true };
    }
  };
  const sync = { flush: async () => {} };
  const first = harness('plot-edit', true, { boundaries, sync });
  Object.assign(first.page.data, { name: '田边', area: '20' });
  await first.page.save();
  const id = first.page.data.id;
  assert.equal(first.writes.filter(write => write.type === 'plot.create').length, 1);
  assert.equal(drafts.has('@new'), false);
  assert.equal(drafts.get(id).command.plotId, id);
  assert.equal(first.page.data.pending, true);

  offline = false;
  const restarted = harness('plot-edit', false, { plotId: id, plots: first.records.plots, boundaries, sync });
  await restarted.page.save();
  assert.equal(restarted.writes.some(write => write.type === 'plot.create'), false);
  assert.equal(restarted.records.plots[id].area, 20);
  assert.deepEqual(submitted, [{ id, commandId: 'boundary-1' }, { id, commandId: 'boundary-1' }]);
  assert.equal(drafts.has(id), false);

  const otherPlotId = 'reserved-plot';
  drafts.set('@new', { vertices, confirmed: true, version: 0, source: 'manual', plotId: otherPlotId });
  const second = harness('plot-edit', true, { boundaries, sync, plots: first.records.plots });
  Object.assign(second.page.data, { name: '另一片田', area: '30' });
  storageFull = true;
  await second.page.save();
  assert.equal(second.page.data.id, otherPlotId);
  assert.equal(second.page.data.pending, true);
  assert.equal(drafts.get('@new').plotId, otherPlotId);
  assert.equal(drafts.has(otherPlotId), false);
  storageFull = false;
  const recovered = harness('plot-edit', false, { plotId: otherPlotId, plots: second.records.plots, boundaries, sync });
  await recovered.page.save();
  assert.equal(recovered.writes.some(write => write.type === 'plot.create'), false);
  assert.equal(recovered.records.plots[otherPlotId].area, 30);
  assert.equal(submitted.at(-1).id, otherPlotId);
  assert.equal(drafts.size, 0);
});

test('sow date rejects changed displayed season, target redirection and deletion before writing', () => {
  for (const change of [f => { f.records.seasons.season.sowDate = '2026-05-01'; }, f => { delete f.records.seasons.season; }, f => { f.page.data.id = 'other'; }]) {
    const f = harness('season'); change(f); f.page.editSow({ detail: { value: '2026-06-02' } });
    assert.equal(f.writes.length, 0); assert.equal(f.fills.length, 0);
  }
});

test('sow date preserves success and unchanged or invalid dates write nothing', async () => {
  const f = harness('season'); f.page.editSow({ detail: { value: '2026-06-02' } });
  assert.equal(f.writes.length, 1); assert.equal(f.fills[0].season.sowDate, '2026-06-02');
  const count = f.page.renders; f.fills[0].resolve({ ok: true }); await Promise.resolve(); assert.equal(f.page.renders, count + 1);
  for (const value of ['', '2026-06-02', '2026-12-01', '2026-10-01']) f.page.editSow({ detail: { value } });
  assert.equal(f.writes.length, 1);
});

test('sow weather completions ignore hidden or unloaded pages, stale generations, targets and accounts', async () => {
  for (const change of [f => f.page.onHide(), f => f.page.onUnload(), f => { f.page.onHide(); f.page._visible = true; }, f => { f.page.data.id = 'other'; }, f => { f.session.generation++; }, f => { f.records.seasons.season.tillage = 'changed'; }]) {
    const f = harness('season'); f.page.editSow({ detail: { value: '2026-06-02' } }); change(f);
    const count = f.page.renders; f.fills[0].resolve({ ok: true }); await Promise.resolve(); assert.equal(f.page.renders, count);
  }
});

test('successive sow changes ignore older fill results and handle rejected fills', async () => {
  const f = harness('season'); f.page.editSow({ detail: { value: '2026-06-02' } }); f.page.editSow({ detail: { value: '2026-06-03' } });
  const count = f.page.renders; f.fills[0].resolve({ ok: true }); await Promise.resolve(); assert.equal(f.page.renders, count);
  f.fills[1].reject(new Error('offline')); await Promise.resolve(); await Promise.resolve();
  assert.equal(f.page.renders, count); assert.equal(f.page.data.wxLoading, false);
});

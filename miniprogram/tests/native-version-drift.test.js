const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domain = require('../utils/business-domain');

function harness(name, create = false) {
  const session = { openid: 'one', generation: 1, token: 'original' };
  const records = {
    plots: { plot: { id: 'plot', name: 'Field', area: 10, address: '', lat: '', lng: '' } },
    seasons: { season: { id: 'season', plotId: 'plot', sowDate: '2026-06-01', harvestDate: '2026-09-01' } }
  };
  const writes = [], locations = [], fills = [], messages = [];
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
    check: original => { assert.deepEqual(original, session, 'account_changed'); }
  };
  const filename = path.join(__dirname, '../pages', name, name + '.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: value => { definition = value; },
    require: request => request.endsWith('/store.js') ? store : request.endsWith('/auth.js') ? auth : request.endsWith('/business-domain.js') ? domain : request.endsWith('/util.js') ? { recordQuery: value => value, uid: prefix => prefix + (++nextId), today: () => '2026-11-10', toast: text => messages.push(text) } : request.endsWith('/weather.js') ? { fillSeason: season => new Promise((resolve, reject) => fills.push({ season: structuredClone(season), resolve, reject })) } : {},
    wx: { setNavigationBarTitle() {}, chooseLocation: options => locations.push(options), getLocation: options => locations.push(options) },
    setTimeout: () => 0
  }, { filename });
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch); },
    render() { this.renders = (this.renders || 0) + 1; this.data.season = structuredClone(records.seasons[this.data.id]); this._seasonVersion = domain.version(records.seasons[this.data.id]); }
  });
  if (name === 'plot-edit') page.onLoad(create ? {} : { id: 'plot' });
  else { page.data.id = 'season'; page._visible = true; page.render(); }
  return { page, records, session, writes, locations, fills, messages, failLocate() { failLocate = true; } };
}

test('both location entrances share one generation and ignore out-of-order success and failure', () => {
  for (const methods of [['pickLoc', 'useCurrent'], ['useCurrent', 'pickLoc']]) {
    const f = harness('plot-edit');
    f.page[methods[0]](); f.page[methods[1]]();
    f.locations[1].success({ latitude: 31, longitude: 121, name: 'latest' });
    const data = structuredClone(f.page.data), receipt = f.page._selectionReceiptId;
    f.locations[0].success({ latitude: 1, longitude: 2, name: 'old' }); f.locations[0].fail();
    assert.deepEqual(f.page.data, data); assert.equal(f.page._selectionReceiptId, receipt);
    assert.equal(f.messages.length, 0); assert.equal(f.writes.length, 0);
  }
});

test('location callbacks ignore redirected targets, changed plots and switched accounts', () => {
  for (const method of ['pickLoc', 'useCurrent']) for (const change of [f => { f.page.data.id = 'other'; }, f => { f.records.plots.plot.name = 'changed'; }, f => { f.session.generation++; }]) {
    const f = harness('plot-edit'); f.page[method](); change(f);
    const data = structuredClone(f.page.data); f.locations[0].success({ latitude: 1, longitude: 2 });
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
    f.page.pickLoc(); f.locations[0].success({ latitude: 31, longitude: 121 }); f.page.save();
    assert.deepEqual(f.writes.map(row => row.type), [create ? 'plot.create' : 'plot.update', 'plot.locate']);
    assert.equal(f.page._plotVersion, domain.version(f.records.plots[f.page.data.id]));
    f.page.save(); assert.equal(f.writes.filter(row => row.type === 'plot.locate').length, 1);
  }
});

test('plot update remains retryable after locate fails without adopting later external changes', () => {
  const f = harness('plot-edit'); f.page.pickLoc(); f.locations[0].success({ latitude: 31, longitude: 121 });
  f.failLocate(); f.page.save(); assert.equal(f.page._plotVersion, domain.version(f.records.plots.plot));
  f.records.plots.plot.name = 'external'; const count = f.writes.length; f.page.save(); assert.equal(f.writes.length, count);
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

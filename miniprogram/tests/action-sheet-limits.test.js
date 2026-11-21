const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const COUNTS = [1, 6, 7, 13];

function loadPage(name, stubs, wx) {
  const filename = path.join(__dirname, '../pages', name, name + '.js');
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: value => { definition = value; },
    require: request => stubs[request] || {},
    wx,
    setTimeout: () => 0
  }, { filename });
  return Object.assign({}, definition, {
    data: structuredClone(definition.data || {}),
    setData(patch) { Object.assign(this.data, patch); }
  });
}

function choose(sheets, selectedIndex) {
  let offset = 0;
  let pageIndex = 0;
  while (selectedIndex - offset >= 5) {
    const sheet = sheets[pageIndex++];
    assert.ok(sheet.itemList.length <= 6);
    assert.equal(sheet.itemList.length, 6);
    sheet.success({ tapIndex: 5 });
    offset += 5;
    assert.equal(sheets.length, pageIndex + 1);
  }
  const sheet = sheets[pageIndex];
  assert.ok(sheet.itemList.length <= 6);
  assert.ok(selectedIndex - offset < sheet.itemList.length);
  sheet.success({ tapIndex: selectedIndex - offset });
}

function cancel(sheets) {
  const sheet = sheets[0];
  assert.ok(sheet.itemList.length <= 6);
  if (sheet.fail) sheet.fail({ errMsg: 'showActionSheet:fail cancel' });
}

function recurringFixture(count) {
  const occurrences = Array.from({ length: count }, (_, index) => ({
    key: 'occurrence-' + index,
    date: '2026-10-' + String(index + 1).padStart(2, '0'),
    amountCents: 100 + index,
    costId: 'cost-' + index
  }));
  const rule = { id: 'rule', occurrences };
  const sheets = [];
  const releases = [];
  const page = loadPage('recurring', {
    '../../utils/store.js': { recurring: { get: () => rule }, costs: { get: () => null } },
    '../../utils/const.js': { DUE_TAGS: [], COST_CATS: [], INCOME_CATS: [] },
    '../../utils/util.js': { money: String },
    '../../utils/rec.js': { FREQS: [], WEEK_DAYS: [], MONTH_OPTS: [], DAY_OPTS: [] }
  }, { showActionSheet: options => sheets.push(options) });
  page.confirmRelease = (actualRule, occurrence) => releases.push({ actualRule, occurrence });
  return { page, occurrences, rule, sheets, releases };
}

test('recurring deleted periods keep every original occurrence reachable', () => {
  for (const count of COUNTS) {
    for (let selected = 0; selected < count; selected++) {
      const fixture = recurringFixture(count);
      fixture.page.reviewDeletedPeriod({ currentTarget: { dataset: { id: 'rule' } } });
      choose(fixture.sheets, selected);
      assert.equal(fixture.releases.length, 1);
      assert.equal(fixture.releases[0].actualRule, fixture.rule);
      assert.equal(fixture.releases[0].occurrence, fixture.occurrences[selected], count + '/' + selected);
    }
  }
  const fixture = recurringFixture(7);
  fixture.page.reviewDeletedPeriod({ currentTarget: { dataset: { id: 'rule' } } });
  cancel(fixture.sheets);
  assert.equal(fixture.releases.length, 0);
});

function harvestFixture(count) {
  const options = Array.from({ length: count }, (_, index) => ({
    id: 'plot-' + index,
    seasonId: 'season-' + index,
    name: 'Plot ' + index
  }));
  const plots = Object.fromEntries(options.map(plot => [plot.id, { id: plot.id, name: plot.name, area: 2 }]));
  plots.own = { id: 'own', name: 'Own plot', area: 3 };
  const sheets = [];
  const page = loadPage('harvest', {
    '../../utils/store.js': {
      seasons: { get: () => ({ plotId: 'own' }) },
      plots: { get: id => plots[id] }
    },
    '../../utils/util.js': { today: () => '2026-11-21', money: String, toast() {} }
  }, { showActionSheet: options => sheets.push(options) });
  Object.assign(page.data, { id: 'current', date: '2026-11-20', yieldJin: '10', plotOptions: options, rows: [] });
  page.calc = () => {};
  return { page, options, sheets };
}

test('harvest plot pages add the selected original plot and season', () => {
  for (const count of COUNTS) {
    for (let selected = 0; selected < count; selected++) {
      const fixture = harvestFixture(count);
      fixture.page.addRow({ currentTarget: { dataset: {} } });
      choose(fixture.sheets, selected);
      const row = fixture.page.data.rows.at(-1);
      assert.equal(row.plotId, fixture.options[selected].id, count + '/' + selected);
      assert.equal(row.seasonId, fixture.options[selected].seasonId, count + '/' + selected);
    }
  }
  const fixture = harvestFixture(7);
  fixture.page.addRow({ currentTarget: { dataset: {} } });
  cancel(fixture.sheets);
  assert.equal(fixture.page.data.rows.length, 0);
});

function logEditFixture(count) {
  const applied = Array.from({ length: count }, (_, index) => ({
    itemId: 'item-' + index,
    name: 'Material ' + index,
    consumedDecimal: String(index + 1),
    baseUnit: 'kg'
  }));
  const log = { id: 'log', version: 3, stockApplied: applied };
  const session = { openid: 'one', generation: 1, token: 'token' };
  const sheets = [];
  const modals = [];
  const writes = [];
  const store = {
    logs: { get: () => log },
    businessDomain: { version: value => value.version, fingerprint: JSON.stringify },
    executeBusiness: (type, payload) => writes.push({ type, payload })
  };
  const page = loadPage('log-edit', {
    '../../utils/store.js': store,
    '../../utils/const.js': { MATERIAL_TYPES: [], MATERIAL_UNITS: [], MOISTURE: [] },
    '../../utils/util.js': { toast() {} },
    '../../utils/auth.js': { requireSession: () => session, check: () => {} }
  }, {
    showActionSheet: options => sheets.push(options),
    showModal: options => modals.push(options),
    navigateBack() {}
  });
  page.data.id = 'log';
  return { page, applied, sheets, modals, writes };
}

test('log correction pages preserve the absolute applied-item index', () => {
  for (const count of COUNTS) {
    for (let selected = 0; selected < count; selected++) {
      const fixture = logEditFixture(count);
      fixture.page.correctApplied();
      choose(fixture.sheets, selected);
      assert.equal(fixture.modals.length, 1);
      assert.equal(fixture.modals[0].content, fixture.applied[selected].consumedDecimal, count + '/' + selected);
      fixture.modals[0].success({ confirm: true, content: '9.25' });
      assert.equal(fixture.writes.length, 1);
      const desired = fixture.writes[0].payload.desiredApplied;
      assert.equal(desired[selected].itemId, fixture.applied[selected].itemId);
      assert.equal(desired[selected].consumedDecimal, '9.25');
      desired.forEach((item, index) => {
        if (index !== selected) assert.equal(item.consumedDecimal, fixture.applied[index].consumedDecimal);
      });
    }
  }
  const fixture = logEditFixture(7);
  fixture.page.correctApplied();
  cancel(fixture.sheets);
  assert.equal(fixture.modals.length, 0);
  assert.equal(fixture.writes.length, 0);
});

function mineFixture(count) {
  const sources = Array.from({ length: count }, (_, index) => ({
    key: 'source-' + index,
    plots: index + 1,
    costs: index + 2
  }));
  const sheets = [];
  const opened = [];
  const page = loadPage('mine', {
    '../../utils/store.js': { localSources: () => sources },
    '../../utils/util.js': { toast() {} }
  }, {
    getStorageSync: key => key === 'guyuji_openid' ? 'one' : '',
    showActionSheet: options => sheets.push(options)
  });
  page.openSource = source => opened.push(source);
  return { page, sources, sheets, opened };
}

test('local source pages open the selected original source', () => {
  for (const count of COUNTS) {
    for (let selected = 0; selected < count; selected++) {
      const fixture = mineFixture(count);
      fixture.page.reviewLocalData();
      if (count === 1) assert.equal(fixture.sheets.length, 0);
      else choose(fixture.sheets, selected);
      assert.equal(fixture.opened.length, 1);
      assert.equal(fixture.opened[0], fixture.sources[selected], count + '/' + selected);
    }
  }
  const fixture = mineFixture(7);
  fixture.page.reviewLocalData();
  cancel(fixture.sheets);
  assert.equal(fixture.opened.length, 0);
});

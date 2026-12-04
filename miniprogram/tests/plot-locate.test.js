const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness(options = {}) {
  let definition;
  const located = [], toasts = [], picked = [];
  let backs = 0, center = options.center || { latitude: 36.1, longitude: 117.2 };
  const wx = {
    getLocation: opts => located.push(opts),
    createMapContext: () => ({ getCenterLocation: opts => opts.success(center) }),
    navigateBack: () => { backs += 1; }
  };
  const filename = path.join(__dirname, '../subpackages/plot/locate.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: value => { definition = value; },
    require: name => name.endsWith('/util.js')
      ? { recordQuery: value => value, toast: text => toasts.push(text) }
      : { publicPlace: options.publicPlace || (() => Promise.resolve({ result: { place: { label: '济南市 · 历城区' } } })) },
    wx,
    Number,
    Math
  }, { filename });
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch); },
    getOpenerEventChannel: () => ({ emit: (name, value) => picked.push(value) })
  });
  page.onLoad(options.query || {});
  return { page, located, toasts, picked, backs: () => backs, setCenter: value => { center = value; } };
}

test('an old query position is ignored; the page always starts from current location', () => {
  const f = harness({ query: { lat: '39.9', lng: '116.4' } });
  assert.equal(f.page.data.latitude, 34.75);
  assert.equal(f.page.data.longitude, 113.62);
  assert.equal(f.located.length, 1);
  assert.equal(f.page.data.canPick, false);
});

test('the locate map starts on satellite and keeps a layer toggle', () => {
  const f = harness();
  assert.equal(f.page.data.satellite, true);
  f.page.toggleLayer();
  assert.equal(f.page.data.satellite, false);
  f.page.toggleLayer();
  assert.equal(f.page.data.satellite, true);
  const markup = fs.readFileSync(path.join(__dirname, '../subpackages/plot/locate.wxml'), 'utf8');
  assert.match(markup, /enable-satellite="\{\{satellite\}\}"/);
  assert.match(markup, /bindtap="toggleLayer"/);
});

test('confirming returns the map center with the resolved district', async () => {
  const f = harness();
  assert.equal(f.located[0].isHighAccuracy, true);
  assert.equal(f.located[0].highAccuracyExpireTime, 5000);
  f.located[0].success({ latitude: 36.6, longitude: 117.1, accuracy: 8 });
  f.setCenter({ latitude: 36.651234567, longitude: 117.123456789 });
  f.page.confirm();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(f.picked[0])), { lat: 36.651234567, lng: 117.123456789, address: '济南市 · 历城区' });
  assert.equal(f.backs(), 1);
});

test('district lookup failure still returns the picked point', async () => {
  const f = harness({ publicPlace: () => Promise.reject(new Error('offline')) });
  f.located[0].success({ latitude: 36.6, longitude: 117.1, accuracy: 8 });
  f.page.confirm();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(f.picked[0])), { lat: 36.1, lng: 117.2, address: '地图选点' });
});

test('a failed locate keeps the page usable and tells the user how to continue', () => {
  const f = harness();
  f.located[0].fail({ errMsg: 'getLocation:fail auth deny' });
  assert.equal(f.page.data.locating, false);
  assert.equal(f.page.data.locateFailed, true);
  assert.match(f.page.data.address, /定位失败/);
  assert.match(f.toasts[0], /重试/);
  f.page.locate();
  f.located[1].success({ latitude: 35.2, longitude: 116.1, accuracy: 8 });
  assert.equal(f.page.data.latitude, 35.2);
  assert.match(f.page.data.address, /已定位.*±8 米/);
  assert.equal(f.page.data.canPick, true);
});

test('an unlocated, untouched map cannot be confirmed as the plot position', () => {
  const f = harness();
  f.located[0].fail({ errMsg: 'getLocation:fail auth deny' });
  f.page.confirm();
  assert.equal(f.picked.length, 0);
  assert.match(f.toasts[f.toasts.length - 1], /定位|拖动/);
});

test('dragging the map enables confirming the crosshair center', async () => {
  const f = harness();
  f.located[0].fail({ errMsg: 'getLocation:fail auth deny' });
  f.page.regionChange({ type: 'end', causedBy: 'drag' });
  assert.equal(f.page.data.canPick, true);
  f.setCenter({ latitude: 36.65, longitude: 117.12 });
  f.page.confirm();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(f.picked[0])), { lat: 36.65, lng: 117.12, address: '济南市 · 历城区' });
});

test('poor GPS accuracy is disclosed and zoomed in for manual calibration', () => {
  const f = harness();
  f.located[0].success({ latitude: 36.6, longitude: 117.1, accuracy: 8 });
  f.page.locate();
  f.located[1].success({ latitude: 35.2, longitude: 116.1, accuracy: 80 });
  assert.match(f.page.data.address, /±80 米.*校准/);
  assert.equal(f.page.data.scale, 16);
  assert.equal(f.page.data.canPick, false);
});

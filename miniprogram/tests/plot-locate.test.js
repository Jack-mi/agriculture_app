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

test('a known plot position opens the map without asking for location again', () => {
  const f = harness({ query: { lat: '39.9', lng: '116.4' } });
  assert.equal(f.page.data.latitude, 39.9);
  assert.equal(f.page.data.longitude, 116.4);
  assert.equal(f.located.length, 0);
});

test('confirming returns the map center with the resolved district', async () => {
  const f = harness();
  assert.equal(f.located[0].isHighAccuracy, true);
  assert.equal(f.located[0].highAccuracyExpireTime, 5000);
  f.located[0].success({ latitude: 36.6, longitude: 117.1 });
  f.setCenter({ latitude: 36.651234567, longitude: 117.123456789 });
  f.page.confirm();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(f.picked[0])), { lat: 36.651234567, lng: 117.123456789, address: '济南市 · 历城区' });
  assert.equal(f.backs(), 1);
});

test('district lookup failure still returns the picked point', async () => {
  const f = harness({ publicPlace: () => Promise.reject(new Error('offline')) });
  f.located[0].success({ latitude: 36.6, longitude: 117.1 });
  f.page.confirm();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(f.picked[0])), { lat: 36.1, lng: 117.2, address: '地图选点' });
});

test('a failed locate keeps the page usable and tells the user how to continue', () => {
  const f = harness();
  f.located[0].fail({ errMsg: 'getLocation:fail auth deny' });
  assert.equal(f.page.data.locating, false);
  assert.match(f.toasts[0], /拖动地图/);
  f.page.locate();
  f.located[1].success({ latitude: 35.2, longitude: 116.1, accuracy: 8 });
  assert.equal(f.page.data.latitude, 35.2);
  assert.match(f.page.data.address, /已定位.*±8 米/);
});

test('poor GPS accuracy is disclosed and zoomed in for manual calibration', () => {
  const f = harness();
  f.located[0].success({ latitude: 36.6, longitude: 117.1, accuracy: 8 });
  f.page.locate();
  f.located[1].success({ latitude: 35.2, longitude: 116.1, accuracy: 80 });
  assert.match(f.page.data.address, /±80 米.*校准/);
  assert.equal(f.page.data.scale, 18);
});

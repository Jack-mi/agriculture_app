const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const field = [[117, 34], [117.001, 34], [117.001, 34.001], [117, 34.001]];

function loadPage(existing) {
  const routes = [], messages = [], drafts = [], locations = [];
  const boundary = {
    NEW: '@new',
    draft: () => null,
    write: (session, id, value) => drafts.push({ id, value })
  };
  const editor = {
    data: { loading: false, busy: false, importing: false, walking: false, samples: 0 },
    onLoad(query) { this._session = { openid: 'owner' }; this._id = query.id || '@new'; this._vertices = field; this._local = { vertices: field }; },
    onReady() {}, onUnload() {}, onHide() {},
    mountMap() {}, cancelSmart() {},
    active() { return true; },
    edit(vertices) { this._vertices = vertices; this.data.count = vertices.length; this.data.sourceKey = this._source; },
    mapTap() {},
    async saveBoundary() { return { ok: true }; }
  };
  const modules = {
    'util.js': { recordQuery: value => value, toast: text => messages.push(text), uid: () => 'id' },
    'plot-boundary-editor.js': editor, 'plot-boundary.js': boundary,
    'plot-geometry.js': require('../subpackages/plot/lib/plot-geometry'),
    'plot-recognition.js': { recognize: () => assert.fail('disabled recognition must not call the cloud') },
    'plot-stroke.js': require('../subpackages/plot/lib/plot-stroke'), 'plot-rtk-ble.js': require('../subpackages/plot/lib/plot-rtk-ble'), 'plot-rtk.js': require('../subpackages/plot/lib/plot-rtk'),
    'plot-vector.js': require('../subpackages/plot/plot-vector'), 'map-position.js': require('../utils/map-position')
  };
  let definition;
  vm.runInNewContext(fs.readFileSync(require.resolve('../subpackages/plot/boundary'), 'utf8'), {
    module: { exports: {} }, Page: value => { definition = value; },
    require: name => modules[name.split('/').at(-1)],
    wx: { setNavigationBarTitle() {}, redirectTo: value => routes.push(value), navigateBack: () => routes.push('back'),
      getLocation: value => locations.push(value) },
    setTimeout, clearTimeout
  });
  const page = { ...definition, data: structuredClone(definition.data), setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback(); } };
  page.onLoad(existing ? { id: 'plot' } : {});
  return { page, routes, messages, drafts, locations };
}

test('map-first creation keeps the same draft and continues to the existing profile form', async () => {
  const { page, routes, messages, drafts } = loadPage(false);
  assert.equal(page.data.choosing, true);
  page.chooseMethod({ currentTarget: { dataset: { mode: 'smart' } } });
  assert.ok(messages[0].includes('暂未开放智能画地'));
  assert.equal(routes.length, 0);
  page.chooseMethod({ currentTarget: { dataset: { mode: 'draw' } } });
  assert.equal(page.data.mode, 'draw');
  await page.saveOrContinue();
  assert.equal(drafts[0].id, '@new');
  assert.equal(drafts[0].value.confirmed, true);
  assert.equal(routes[0].url, '/subpackages/plot/edit?from=boundary');
});

test('existing plot saves through the shared boundary transaction and returns', async () => {
  const { page, routes } = loadPage(true);
  assert.equal(page.data.choosing, false);
  await page.saveOrContinue();
  assert.deepEqual(routes, ['back']);
});

test('a new drawing page starts fresh and asks for the current position', () => {
  const created = loadPage(false);
  assert.equal(created.page._freshBoundary, true);
  assert.equal(created.locations.length, 1);
  assert.equal(created.locations[0].isHighAccuracy, true);
  assert.equal(created.locations[0].type, 'gcj02');
  const existing = loadPage(true);
  assert.equal(existing.page._freshBoundary, false);
  assert.equal(existing.locations.length, 0);
});

test('smart stroke converts viewport touches into map-local screen coordinates', async () => {
  const { page } = loadPage(false);
  let request;
  page._map = { fromScreenLocation(options) { request = options; options.success({ longitude: 117, latitude: 34 }); } };
  page.createSelectorQuery = () => ({
    select() { return this; },
    boundingClientRect(callback) { callback({ left: 12, top: 56 }); return this; },
    exec() {}
  });
  assert.deepEqual(Array.from(await page.mapPoint(112, 156)), [117, 34]);
  assert.equal(request.x, 100);
  assert.equal(request.y, 100);
});

test('owned vector parcels can be selected on the map with provenance', () => {
  const { page } = loadPage(false);
  page._vectorFeatures = [{ id: 'parcel-a', name: '东地', vertices: field }];
  Object.assign(page.data, { mode: 'autoSelect', available: true, canEdit: true });
  const display = require('../utils/map-position').mapPosition(34.0005, 117.0005, 'wgs84');
  page.mapTap({ detail: display });
  assert.equal(page._source, 'auto_select');
  assert.equal(page._local.recognition.provider, 'user_vector_file');
  assert.equal(page._local.recognition.candidateId, 'parcel-a');
  assert.equal(page.data.count, 4);
  assert.equal(page.data.sourceKey, 'auto_select');
});

test('auto select keeps its own label and blocks continuation before a parcel is chosen', () => {
  const markup = fs.readFileSync(require.resolve('../subpackages/plot/boundary.wxml'), 'utf8');
  assert.match(markup, /mode === 'autoSelect' \? '自动选地' : sourceLabel/);
  assert.match(markup, /disabled="\{\{[^}]*mode === 'autoSelect' && sourceKey !== 'auto_select'/);
});

test('method sheet only exposes the three primary drawing methods', () => {
  const markup = fs.readFileSync(require.resolve('../subpackages/plot/boundary.wxml'), 'utf8');
  const sheet = markup.slice(markup.indexOf('class="method-sheet"'), markup.indexOf('<view wx:else'));
  assert.doesNotMatch(sheet, /method-link|data-mode="autoSelect"|skipBoundary/);
  assert.doesNotMatch(sheet, /data-mode="rtkFile"|data-mode="rtkBle"|RTK 文件导入|蓝牙 RTK/);
  assert.equal((sheet.match(/data-mode=/g) || []).length, 3);
  assert.doesNotMatch(sheet, /准星/);
});

test('hand drawing uses direct map taps and draggable vertices instead of a crosshair', () => {
  for (const page of ['boundary', 'edit']) {
    const markup = fs.readFileSync(require.resolve(`../subpackages/plot/${page}.wxml`), 'utf8');
    assert.match(markup, /bind:markerdragend="moveVertex"/);
    assert.match(markup, /enable-satellite="\{\{satellite\}\}"/);
    assert.match(markup, /bindtap="searchLocation"/);
    assert.match(markup, /bindtap="toggleLayer"/);
    assert.doesNotMatch(markup, /map-crosshair|准星/);
  }
  const editor = fs.readFileSync(require.resolve('../subpackages/plot/lib/plot-boundary-editor.js'), 'utf8');
  assert.match(editor, /draggable: true/);
  assert.doesNotMatch(editor, /useCenter|centering/);
});

test('new plot staging keeps recognition provenance and RTK quality in the original command', () => {
  const drafts = new Map();
  const boundaries = {
    NEW: '@new', draft: (session, id) => drafts.get(id),
    write: (session, id, value) => value ? drafts.set(id, value) : drafts.delete(id),
    prepare: (id, version, vertices, remove, source, metadata) => ({ id, source, ...metadata })
  };
  let definition;
  vm.runInNewContext(fs.readFileSync(require.resolve('../subpackages/plot/edit'), 'utf8'), {
    Page: value => { definition = value; },
    require: name => name.endsWith('/plot-boundary.js') ? boundaries :
      name.endsWith('/plot-boundary-editor.js') ? { data: {} } : {},
    wx: {}, setTimeout
  });
  const page = { ...definition, _plotSession: { openid: 'owner' } };
  const recognition = { candidateId: 'candidate', provider: 'provider' };
  const quality = { sampleCount: 20, accuracyP95: 0.2 };
  page.stageNewBoundary('plot', { vertices: field, source: 'smart_stroke', recognition, quality });
  assert.equal(drafts.get('plot').command.recognition, recognition);
  assert.equal(drafts.get('plot').command.quality, quality);
});

test('real entries point at the map-first page rather than a prototype route', () => {
  for (const path of ['../pages/plots/plots', '../pages/index/index']) {
    const source = fs.readFileSync(require.resolve(path), 'utf8');
    assert.match(source, /addPlot\(\) \{ wx\.navigateTo\(\{ url: '\/subpackages\/plot\/boundary' \}\); \}/);
  }
});

test('method buttons outrank the native button intrinsic width', () => {
  const styles = fs.readFileSync(require.resolve('../subpackages/plot/boundary.wxss'), 'utf8');
  const rule = styles.match(/\.draw-page \.method-sheet > button \{([^}]+)\}/);
  assert.ok(rule);
  for (const declaration of ['width: 100%;', 'min-width: 0;', 'max-width: 100%;']) assert.ok(rule[1].includes(declaration), declaration);
  const bottom = styles.match(/\.draw-page \.draw-bottom > button \{ (width: 100%;[^}]+)\}/);
  assert.ok(bottom);
  for (const declaration of ['width: 100%;', 'min-width: 0;', 'max-width: 100%;']) assert.ok(bottom[1].includes(declaration), declaration);
  assert.match(styles, /\.draw-page \.import-button \{ width: 100%; min-width: 0; max-width: 100%; \}/);
});

test('internal supplier and acceptance wording never appears in user-facing plot copy', () => {
  for (const path of ['../subpackages/plot/boundary.js', '../subpackages/plot/boundary.wxml',
    '../subpackages/plot/edit.wxml', '../subpackages/plot/lib/plot-boundary-editor.js']) {
    assert.doesNotMatch(fs.readFileSync(require.resolve(path), 'utf8'), /供应商|真田验收|待设备验收|待数据接入|已验收/, path);
  }
});

test('all plot page button labels are explicitly centered', () => {
  const boundary = fs.readFileSync(require.resolve('../subpackages/plot/boundary.wxss'), 'utf8');
  assert.match(boundary, /\.draw-page button \{[^}]*text-align: center;/);
  assert.match(boundary, /\.method \{[^}]*align-items: center[^}]*text-align: center/);
  assert.doesNotMatch(boundary, /text-align:\s*left|align-items:\s*flex-start/);
  const edit = fs.readFileSync(require.resolve('../subpackages/plot/edit.wxss'), 'utf8');
  assert.match(edit, /\.boundary-page button \{[^}]*text-align: center;/);
  assert.doesNotMatch(edit, /text-align:\s*left/);
  const locate = fs.readFileSync(require.resolve('../subpackages/plot/locate.wxss'), 'utf8');
  assert.match(locate, /\.locate-actions button \{[^}]*display: flex[^}]*align-items: center[^}]*justify-content: center/);
});

test('every map surface defaults to satellite', () => {
  for (const file of ['../subpackages/plot/boundary.wxml', '../subpackages/plot/edit.wxml']) {
    assert.match(fs.readFileSync(require.resolve(file), 'utf8'), /enable-satellite="\{\{satellite\}\}"/);
  }
  assert.match(fs.readFileSync(require.resolve('../subpackages/plot/lib/plot-boundary-editor.js'), 'utf8'), /satellite: true/);
  assert.match(fs.readFileSync(require.resolve('../pages/plot-detail/plot-detail.wxml'), 'utf8'), /<map[^>]*enable-satellite/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
  const plots = [{ id: 'east', name: '东地', area: 12, address: '村东', lat: 37, lng: 116, coordinateSystem: 'gcj02' }, { id: 'west', name: '西地', area: 8, address: '', lat: '', lng: '' }];
  const routes = [], contexts = [], messages = [], actionSheets = [];
  const store = {
    plots: { all: () => plots, get: id => plots.find(plot => plot.id === id) },
    seasons: { byPlot: id => id === 'east' ? [{ id: 'season-east', plotId: id, status: 'growing' }] : [], current: id => id === 'east' ? { id: 'season-east', plotId: id, status: 'growing' } : null }
  };
  const modules = {
    'store.js': store,
    'stats.js': { seasonBrief: season => ({ id: season.id, cropFull: '小麦', yearLabel: '2026–27', cropIcon: '/assets/crops/wheat.svg' }), weatherSeries: () => ({ missing: 0 }) },
    'const.js': {}, 'auth.js': { isAuthenticated: () => true },
    'advisor-entry.js': { open: context => contexts.push(context) },
    'guest-sample.js': {}, 'tutorial.js': require('../utils/tutorial.js'), 'sync.js': {},
    'map-position.js': require('../utils/map-position.js')
  };
  let page;
  vm.runInNewContext(fs.readFileSync(require.resolve('../pages/plots/plots.js'), 'utf8'), {
    require: name => modules[name.split('/').at(-1)], Page: value => { page = value; },
    getApp: () => ({ globalData: {} }),
    wx: { navigateTo: ({ url }) => routes.push(url), showToast: ({ title }) => messages.push(title), showActionSheet: options => { actionSheets.push(options); options.success({ tapIndex: 0 }); } }
  });
  page.setData = function (patch, callback) {
    Object.entries(patch).forEach(([key, value]) => {
      const parts = key.split('.');
      let target = this.data;
      parts.slice(0, -1).forEach(part => { target = target[part]; });
      target[parts.at(-1)] = value;
    });
    if (callback) callback();
  };
  return { page, plots, routes, contexts, messages, actionSheets };
}

test('plots overview uses real area, groups, location and scoped routes', () => {
  const { page, routes, contexts, actionSheets } = fixture();
  page.onShow();
  assert.equal(page.data.totalArea, 20);
  assert.equal(page.data.activePlots, 1);
  assert.equal(page.data.fallowPlots, 1);
  assert.equal(JSON.stringify(page.data.groups.map(group => [group.label, group.area])), JSON.stringify([['种植中', 12], ['休耕', 8]]));
  assert.equal(page.data.farmLocation, '村东');
  page.askAdvisor();
  assert.equal(actionSheets.length, 1);
  assert.equal(JSON.stringify(contexts[0]), JSON.stringify({ threadKey: 'global_advisor_stream', sourcePage: 'plots', originScene: 'plots', plotId: 'east', seasonId: 'season-east' }));
  // When in-place dock component is present, askAdvisor opens it directly instead of leaving the tab
  const dockCalls = [];
  page.selectComponent = id => id === '#plots-dock' ? { openDockSheet: opts => dockCalls.push(opts) } : null;
  page.askAdvisor();
  assert.equal(dockCalls.length, 1);
  assert.equal(dockCalls[0].contextOverride.plotId, 'east');
  assert.equal(dockCalls[0].contextOverride.seasonId, 'season-east');
  assert.equal(dockCalls[0].contextOverride.threadKey, 'global_advisor_stream');
  page.openPlot({ currentTarget: { dataset: { id: 'east' } } });
  assert.equal(routes[0], '/pages/plot-detail/plot-detail?plotId=east');
  page.locatePlot({ currentTarget: { dataset: { id: 'west' } } });
  assert.equal(routes[1], '/subpackages/plot/edit?id=west&focus=location');
});

test('plots overview treats WGS84 as located and asks to reverify unknown positions', () => {
  const { page, plots } = fixture();
  plots.push({ id: 'wgs', name: 'WGS地', area: 2, lat: 39.908823, lng: 116.39747, coordinateSystem: 'wgs84' });
  plots.push({ id: 'unknown', name: '旧地', area: 3, lat: 37, lng: 116, coordinateSystem: 'unknown' });
  const before = JSON.stringify(plots);
  plots.forEach(Object.freeze);
  page.onShow();
  assert.equal(page.data.list.find(plot => plot.id === 'wgs').hasLoc, true);
  assert.equal(page.data.list.find(plot => plot.id === 'unknown').hasLoc, false);
  assert.match(page.data.farmLocation, /坐标基准待核验.*重新选择位置/);
  assert.equal(JSON.stringify(plots), before);
});

test('plots keeps the redesigned hierarchy and optimized hero asset', () => {
  const wxml = fs.readFileSync(require.resolve('../pages/plots/plots.wxml'), 'utf8');
  const wxss = fs.readFileSync(require.resolve('../pages/plots/plots.wxss'), 'utf8');
  assert.match(wxss, /\.plots-hero \{[^}]*height: 456rpx/);
  assert.match(wxss, /\.plots-hero-fade \{[^}]*var\(--paper\) 96%/);
  assert.match(wxss, /\.plots-content \{[^}]*margin-top: -4rpx;[^}]*background: var\(--paper\)/);
  assert.ok(wxml.indexOf('plots-hero') < wxml.indexOf('capability-grid'));
  assert.ok(wxml.indexOf('capability-grid') < wxml.indexOf('stats-card'));
  assert.ok(wxml.indexOf('stats-card') < wxml.indexOf('我的地块'));
  assert.match(wxml, /bindtap="askAdvisor"/);
  assert.match(wxml, /bindtap="openPlot"/);
  assert.match(wxml, /catchtap="locatePlot"/);
  assert.doesNotMatch(wxml, /class="view-toggle"|<map /);
  assert.match(wxml, /class="capability-sub">库存与出入库</);
  assert.doesNotMatch(wxml, /买农资 · 卖余粮/);
  assert.doesNotMatch(wxml, /advisor-launcher|小王庄村|演示中/);
  const hero = fs.statSync(require.resolve('../assets/heroes/plots-hero.jpg'));
  assert.ok(hero.size > 0 && hero.size < 120 * 1024);
});

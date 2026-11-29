// 天气获取 —— 统一走 weatherBackfill 云函数（服务端调 Open-Meteo，免配 request 合法域名）。
// 自动回填以客户端为准：每次打开小程序（每天首次）补一次在种季的昨日天气 + 缺失日期（bootFill）。
// 若额外部署了 weatherDaily 定时触发器，也只是提前把数据写好，客户端逻辑照常幂等。
// 策略：
//  · 云函数写入 weather 集合后，返回的 map 同步进本地缓存（fromCloud，不进 outbox）
//  · 已有数据的日期不重复请求；手工修正过的日期永不被覆盖（云函数同样跳过 manual）
//  · 未配置云环境（纯本地模式）时天气不可用，其余功能不受影响
const U = require('./util.js');
const store = require('./store.js');
const sync = require('./sync.js');
const auth = require('./auth.js');

function cloudReady() { return sync.status().enabled; }
const filling = new Map();

function requestBackfill(plot, owner, start, end) {
  const key = JSON.stringify([owner, plot.id, start, end]);
  let task = filling.get(key);
  if (!task) {
    task = wx.cloud.callFunction({
      name: 'weatherBackfill',
      data: { plotId: plot.id, start, end, expectedOpenid: owner },
      config: { timeout: 25000 }
    }).finally(() => { if (filling.get(key) === task) filling.delete(key); });
    filling.set(key, task);
  }
  return task;
}

// 为某个种植季补齐天气（播种日 → 收获日/今天）
async function fillSeason(season, opts) {
  const plot = store.plots.get(season.plotId);
  if (!plot || plot.lat === undefined || plot.lat === null || plot.lat === '') return { ok: false, reason: 'nolocation' };
  if (!cloudReady()) return { ok: false, reason: 'nocloud' };
  const force = opts && opts.force;
  const today = U.today();
  const end = store.seasons.endDate(season) > today ? today : store.seasons.endDate(season);
  // 和风时光机只有最近 10 天，更早的日期不再回补
  const days = U.range(season.sowDate, end).filter(d => d >= U.addDays(today, -10));
  const w = store.weather.ofPlot(plot.id);
  const missing = force ? days : days.filter(d => !w[d] || (w[d].src === 'api' && (w[d].t === null || w[d].t === undefined || w[d].p === null || w[d].p === undefined || d >= U.addDays(today, -1))));
  if (!missing.length) return { ok: true, added: 0 };

  const owner = wx.getStorageSync('guyuji_openid') || '';
  if (!owner || sync.manuallyLoggedOut() || store.db()._owner !== owner) return { ok: false, reason: 'noauth' };
  const session = auth.requireSession();
  try {
    await sync.flush();
    if (store.outbox().concat(store.db()._sync.dead).some(entry => entry.col === 'plots' && entry.id === plot.id)) return { ok: false, reason: 'sync_required' };
    auth.check(session);
    const r = await requestBackfill(plot, owner, missing[0], missing[missing.length - 1]);
    auth.check(session);
    const map = (r.result && r.result.map) || {};
    const keys = Object.keys(map).filter(k => k >= season.sowDate && k <= end);
    if (!keys.length) {
      require('./diagnostics.js').report('weather.fill', r.result || new Error('Empty weather response'), { owner, entityType: 'plot', entityId: plot.id });
      return { ok: false, reason: 'network' };
    }
    const put = {};
    keys.forEach(k => { put[k] = map[k]; });
    store.weather.putApi(plot.id, put, { fromCloud: true });
    if (!r.result.ok) {
      require('./diagnostics.js').report('weather.fill', r.result, { owner, entityType: 'plot', entityId: plot.id });
      return { ok: false, reason: r.result.reason || 'network', added: keys.length };
    }
    const available = value => value !== null && value !== undefined && value !== '' && Number.isFinite(+value);
    if (missing.some(date => {
      const day = store.weather.ofPlot(plot.id)[date];
      return !day || !available(day.t) || !available(day.p);
    })) return { ok: false, reason: 'upstream', added: keys.length };
    return { ok: true, added: keys.length };
  } catch (e) {
    if (e && e.code === 'account_changed') return { ok: false, reason: 'account_changed' };
    require('./diagnostics.js').report('weather.fill', e, { owner, entityType: 'plot', entityId: plot.id });
    return { ok: false, reason: 'network' };
  }
}

// 首页用：刷新所有在种的季
function fillAllGrowing() {
  return Promise.all(store.seasons.growing().map(s => fillSeason(s).catch(() => null)));
}

// 启动兜底：每天首次打开小程序时，为所有在种的季补齐昨日 + 缺失天气（不依赖定时触发器）
const BOOT_KEY = 'guyuji_wx_bootdate';
let booting = null;
function bootFill() {
  if (!cloudReady()) return Promise.resolve(null);
  const today = U.today();
  const owner = wx.getStorageSync('guyuji_openid') || '';
  if (!owner || sync.manuallyLoggedOut()) return Promise.resolve(null);
  const stamp = owner + ':' + today;
  if (wx.getStorageSync(BOOT_KEY) === stamp) return Promise.resolve(null);
  if (booting) return booting;
  booting = fillAllGrowing().then(results => {
    if (owner === (wx.getStorageSync('guyuji_openid') || '') && results.every(result => result && result.ok)) wx.setStorageSync(BOOT_KEY, stamp);
    return results;
  }).finally(() => { booting = null; });
  return booting;
}

module.exports = { fillSeason, fillAllGrowing, bootFill };

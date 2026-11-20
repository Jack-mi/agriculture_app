const { createAdmin, readPages } = require('./cloud-admin');

function percentile(values, ratio) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))];
}
function stats(values) {
  const valid = values.filter(value => Number.isFinite(value) && value >= 0);
  if (!valid.length) return { count: 0 };
  const round = value => Math.round(value * 10) / 10;
  return {
    count: valid.length,
    mean: round(valid.reduce((sum, value) => sum + value, 0) / valid.length),
    p50: percentile(valid, 0.5),
    p90: percentile(valid, 0.9),
    p95: percentile(valid, 0.95),
    max: Math.max(...valid)
  };
}
function spanValues(events, name) {
  return events.flatMap(event => (event.performance.custom.spans || []).filter(span => span.name === name).map(span => span.duration));
}
function metrics(events) {
  return {
    appLaunch: stats(events.map(event => event.performance.native.appLaunch && event.performance.native.appLaunch.duration)),
    firstRenderEntries: stats(events.flatMap(event => (event.performance.native.renders || []).map(entry => entry.duration))),
    scriptEntries: stats(events.flatMap(event => (event.performance.native.scripts || []).map(entry => entry.duration))),
    packageEntries: stats(events.flatMap(event => (event.performance.native.packages || []).map(entry => entry.duration))),
    homeRenderCpu: stats(spanValues(events, 'home.render_cpu')),
    storeDbInit: stats(spanValues(events, 'store.db_init')),
    authLogin: stats(spanValues(events, 'auth.login')),
    syncAll: stats(spanValues(events, 'sync.all')),
    weather: stats(spanValues(events, 'home.weather')),
    usableAfterModule: stats(events.map(event => event.performance.custom.usableReady && event.performance.custom.usableReady.at)),
    firstToUsable: stats(events.map(event => {
      const custom = event.performance.custom;
      return custom.firstReady && custom.usableReady ? custom.usableReady.at - custom.firstReady.at : undefined;
    }))
  };
}
function groupKey(event) {
  const context = event.performance.context;
  return JSON.stringify({
    platform: context.platform || 'unknown',
    appVersion: event.appVersion || 'unknown',
    envVersion: event.envVersion || 'unknown',
    deviceLevel: context.deviceLevel || 'unknown',
    entryPath: context.entryPath || 'unknown',
    downloadObserved: (event.performance.native.packages || []).length > 0,
    relaunched: !!context.relaunched
  });
}
function summarize(events) {
  const groups = new Map();
  const devices = new Map();
  events.forEach(event => {
    const key = groupKey(event);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
    const context = event.performance.context;
    const device = (context.platform || 'unknown') + ' / ' + (context.model || 'unknown');
    if (!devices.has(device)) devices.set(device, []);
    devices.get(device).push(event);
  });
  return {
    events: events.length,
    outcomes: events.reduce((counts, event) => { counts[event.status] = (counts[event.status] || 0) + 1; return counts; }, {}),
    metrics: metrics(events),
    groups: [...groups.entries()].map(([key, values]) => Object.assign(JSON.parse(key), { events: values.length, metrics: metrics(values) })).sort((a, b) => b.events - a.events).slice(0, 100),
    devices: [...devices.entries()].map(([device, values]) => ({ device, events: values.length, appLaunch: metrics(values).appLaunch })).sort((a, b) => b.events - a.events).slice(0, 50)
  };
}
function report(options) {
  options = options || {};
  const admin = options.admin || createAdmin();
  const target = 'db.collection("userEvents").where({name:"startup_perf"}).field({_openid:true,name:true,at:true,status:true,source:true,envVersion:true,appVersion:true,performance:true})';
  const events = readPages((offset, limit) => admin.query(target + '.orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'), row => row._id).filter(event => {
    if (!options.includeTests && event.source === 'test') return false;
    if (options.from && event.at < options.from) return false;
    if (options.to && event.at >= options.to) return false;
    return event.performance && event.performance.native && event.performance.custom && event.performance.context;
  });
  return Object.assign({ generatedAt: new Date().toISOString(), testEventsExcluded: !options.includeTests }, summarize(events));
}
function dateArgument(value, end) {
  if (!value) return 0;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('日期格式应为 YYYY-MM-DD');
  return Date.parse(value + (end ? 'T23:59:59.999+08:00' : 'T00:00:00+08:00')) + (end ? 1 : 0);
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const value = flag => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : ''; };
    console.log(JSON.stringify(report({ from: dateArgument(value('--from'), false), to: dateArgument(value('--to'), true), includeTests: args.includes('--include-tests') }), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { report, summarize, stats, percentile };

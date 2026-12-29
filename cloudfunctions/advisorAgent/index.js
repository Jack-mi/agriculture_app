// 农事参谋 · 多智能体运行时（生产环境）
// Agent loop：模型提议 → schema 校验 → 执行 → 观察 → 继续，按路由限制轮次。
// 写操作只有"起草"：draft_* 工具产出动作草稿，农户在 App 里点确认才落库，模型永远没有直接写权限。
// 设计见 docs/advisor-agents.md。Key 读 config 集合：先查 per-user 文档 advisor_ai_<openid>，
// 没有再兜底历史全局 advisor_ai（控制台手工维护）；Key 不下发客户端。按用户限流。
const cloud = require('wx-server-sdk');
const https = require('https');
const kb = require('./kb');
const { DOCS, PESTICIDES, BLOCKED, CROP_GDD, STAGES, VARIETY_FACTOR } = kb;
const { createRecords } = require('./records');
const errorInfo = require('./error-info');
const auth = require('./auth');
const scope = require('./scope');
const domain = require('./business-domain');
const prompts = require('./prompts');
const taskFlow = require('./task-flow');
const qweather = require('./qweather');
const masHarness = require('./harness/mvp');
const fileExtract = require('./file-extract');
const { queryFinance } = require('./finance-query');
const { AsyncLocalStorage } = require('async_hooks');
const sessionContext = new AsyncLocalStorage();
const loggedErrors = new Map();

function logError(stage, error, reqId) {
  const diagnostic = errorInfo.build(error, stage);
  const key = JSON.stringify([reqId || '', stage, diagnostic.code, diagnostic.httpStatus || '']);
  if (!loggedErrors.has(key) || Date.now() - loggedErrors.get(key) > 60000) {
    loggedErrors.set(key, Date.now());
    if (loggedErrors.size > 100) loggedErrors.delete(loggedErrors.keys().next().value);
    console.error(JSON.stringify(Object.assign({ event: 'agriculture.error', reqId: /^[a-zA-Z0-9_-]{1,80}$/.test(reqId || '') ? reqId : '' }, diagnostic)));
  }
  return diagnostic;
}

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;
const records = createRecords(db, undefined, txn => {
  const session = sessionContext.getStore();
  return auth.touch(txn, session.openid, session.event);
});

const COST_CATS = ['agri', 'mach', 'trans', 'labor', 'asset'];
const MATERIAL_TYPES = ['种子', '农药', '化肥', '其他'];
const COST_CAT_NAMES = { agri: '农资投入', mach: '机械作业', trans: '运输成本', labor: '雇工成本', asset: '固定资产' };
const INCOME_CATS = { grain: '卖粮', subsidy: '补贴', rent: '土地租金', service: '农机服务', insure: '保险赔付', inother: '其他' };
const { upstreamPosition } = require('./weather-position');
const REC_FREQS = ['week', 'month', 'quarter', 'year'];

// 用户的 tags 单文档（库存/周期账/账户/模板/收入类型都挂这里）
async function tagsDoc(openid) {
  const r = await db.collection('tags').where({ _openid: openid }).limit(2).get();
  if (r.data.length > 1) throw new Error('TAGS_CONFLICT');
  return (r.data && r.data[0]) || {};
}
const dirOf = c => (c && c.dir === 'in' ? 'in' : 'out');
const catName = c => (dirOf(c) === 'in' ? (INCOME_CATS[c.cat] || c.cat || '其他') : (COST_CAT_NAMES[c.cat] || c.cat || '其他'));

function isValidAiCfg(data) {
  return !!(data && (data.apiKey || data.provider === 'cloudbase' || (typeof data.baseUrl === 'string' && /\.tcloudbasegateway\.com(?:\/|$)/i.test(data.baseUrl))));
}

function cfgDoc(openid) {
  return db.collection('config').doc('advisor_ai_' + openid).get()
    .then(r => isValidAiCfg(r.data) ? r.data : db.collection('config').doc('advisor_ai').get().then(x => x.data))
    .catch(() => db.collection('config').doc('advisor_ai').get().then(x => x.data).catch(() => null));
}

function kbTokenize(text) {
  if (typeof kb.tokenize === 'function') return kb.tokenize(text);
  const raw = String(text || '').toLowerCase();
  const chunks = raw.split(/[^\u4e00-\u9fa5a-z0-9]+/).filter(Boolean);
  const tokens = [];
  const seen = new Set();
  const add = t => { if (t && !seen.has(t)) { seen.add(t); tokens.push(t); } };
  chunks.forEach(chunk => {
    if (/^[a-z0-9]+$/.test(chunk)) { if (chunk.length >= 2) add(chunk); return; }
    if (chunk.length >= 2) add(chunk);
    for (let i = 0; i < chunk.length - 1; i++) add(chunk.slice(i, i + 2));
  });
  return tokens;
}

function kbSearch(query, opts) {
  if (typeof kb.searchKb === 'function') return kb.searchKb(query, opts);
  const q = String(query || '').trim();
  const crop = opts && opts.crop;
  const limit = Number.isInteger(opts && opts.limit) && opts.limit > 0 ? Math.min(opts.limit, 10) : 5;
  const tokens = kbTokenize(q);
  const scored = Object.keys(DOCS).map(k => {
    const d = DOCS[k];
    let s = 0;
    const title = String(d.title || '');
    const tags = (d.tags || []).join(' ');
    const excerpt = String(d.excerpt || '');
    tokens.forEach(w => {
      if (title.includes(w)) s += 3;
      if (tags.includes(w)) s += 3;
      if (excerpt.includes(w)) s += 1.5;
    });
    if (crop && (d.crops || []).includes(crop)) s += 1;
    return { k, s, d };
  }).filter(x => x.s > 0).sort((x, y) => y.s - x.s).slice(0, limit);
  const prods = PESTICIDES.filter(p => {
    if (crop && Array.isArray(p.crops) && !p.crops.includes(crop)) return false;
    const hay = [p.name, p.target, p.form, p.note].filter(Boolean).join(' ');
    return (q && (q.includes(p.name) || q.includes(p.target))) || tokens.some(t => t.length >= 2 && hay.includes(t));
  }).slice(0, 6);
  const blocked = BLOCKED.filter(b => {
    const cleanName = String(b.name || '').replace(/\s/g, '');
    return (q && (q.includes(cleanName) || q.includes('限用') || q.includes('禁用'))) || tokens.some(t => t.length >= 2 && cleanName.includes(t));
  });
  return {
    docs: scored.map(x => ({ key: x.k, title: x.d.title, org: x.d.org, year: x.d.year || '', crops: x.d.crops || [], stages: x.d.stages || [], excerpt: x.d.excerpt })),
    pesticides: prods,
    blocked,
    tokens
  };
}

function kbCheckPesticide(name, crop) {
  if (typeof kb.checkPesticide === 'function') return kb.checkPesticide(name, crop);
  const n = String(name || '').trim().replace(/\s/g, '');
  if (!n) return { level: 'unknown', msg: '缺少药剂名称，请提供有效成分或农药名' };
  const b = BLOCKED.find(x => {
    const bn = String(x.name || '').replace(/\s/g, '');
    return n.includes(bn) || bn.includes(n);
  });
  if (b) return { level: 'blocked', name: b.name, reason: b.reason };
  const matches = PESTICIDES.filter(x => n.includes(x.name) || x.name.includes(n));
  if (!matches.length) return { level: 'unknown', msg: '登记表里没有这个药，以产品标签和当地农资店为准' };
  const match = (crop && matches.find(x => (x.crops || []).includes(crop))) || matches[0];
  const cropMismatch = !!(crop && Array.isArray(match.crops) && !match.crops.includes(crop));
  return Object.assign({ level: 'ok', cropMismatch }, match);
}

function kbCalculate(params) {
  if (typeof kb.calculate === 'function') return kb.calculate(params);
  const a = params || {};
  const r2 = n => Math.round(n * 100) / 100;
  const areaMu = Number(a.areaMu);
  if (!Number.isFinite(areaMu) || areaMu <= 0) return { error: 'INVALID_AREA', message: '面积必须大于 0 亩' };
  if (a.kind === 'pesticide') {
    const check = a.name ? kbCheckPesticide(a.name, a.crop) : null;
    if (check && check.level === 'blocked') return { error: 'PESTICIDE_BLOCKED', blocked: true, name: check.name, reason: check.reason };
    let rate = null;
    let unit = String(a.unit || '').trim();
    if (Number.isFinite(+a.ratePerMu) && +a.ratePerMu > 0) {
      rate = [+a.ratePerMu, +a.ratePerMu];
      if (!unit) unit = (check && check.level === 'ok' && check.unit) || 'ml/亩';
    } else if (check && check.level === 'ok' && Array.isArray(check.rate) && check.rate.length) {
      rate = [Number(check.rate[0]), Number(check.rate[check.rate.length - 1])];
      unit = unit || check.unit || 'ml/亩';
    }
    if (!rate) return { error: 'MISSING_RATE', message: '缺少每亩用药量，且登记表未查到该药剂标准用量' };
    const totalMin = r2(rate[0] * areaMu);
    const totalMax = r2(rate[1] * areaMu);
    const waterLPerMu = Number.isFinite(+a.waterLPerMu) && +a.waterLPerMu > 0 ? +a.waterLPerMu : 30;
    const totalWaterL = r2(waterLPerMu * areaMu);
    const tankLiters = Number.isFinite(+a.tankLiters) && +a.tankLiters > 0 ? +a.tankLiters : null;
    const tanks = tankLiters ? Math.ceil(totalWaterL / tankLiters) : null;
    const doseUnit = unit.replace(/\/亩$|每亩$/, '') || 'ml';
    const perTankMin = tankLiters && totalWaterL > 0 ? r2(totalMin * tankLiters / totalWaterL) : null;
    const perTankMax = tankLiters && totalWaterL > 0 ? r2(totalMax * tankLiters / totalWaterL) : null;
    return {
      kind: 'pesticide', name: a.name || (check && check.name) || '', crop: a.crop || '',
      areaMu, ratePerMu: rate[0] === rate[1] ? rate[0] : rate, unit,
      total: totalMin === totalMax ? totalMin : [totalMin, totalMax], doseUnit,
      waterLPerMu, totalWaterL, tankLiters, tanks,
      dosePerTank: perTankMin === null ? null : (perTankMin === perTankMax ? perTankMin : [perTankMin, perTankMax]),
      registered: Boolean(check && check.level === 'ok'),
      formula: `${areaMu}亩 × ${rate[0] === rate[1] ? rate[0] : rate[0] + '–' + rate[1]}${unit} = ${totalMin === totalMax ? totalMin : totalMin + '–' + totalMax}${doseUnit}；兑水 ${areaMu}亩 × ${waterLPerMu}升/亩 = ${totalWaterL}升${tanks ? `（按${tankLiters}升/桶约需${tanks}桶）` : ''}`
    };
  }
  if (a.kind === 'fertilizer') {
    let rateKgPerMu = Number.isFinite(+a.rateKgPerMu) && +a.rateKgPerMu > 0 ? +a.rateKgPerMu : 0;
    if (!rateKgPerMu && Number.isFinite(+a.rateJinPerMu) && +a.rateJinPerMu > 0) rateKgPerMu = +a.rateJinPerMu / 2;
    if (!rateKgPerMu && Number.isFinite(+a.ratePerMu) && +a.ratePerMu > 0) rateKgPerMu = /斤/.test(String(a.unit || '')) ? +a.ratePerMu / 2 : +a.ratePerMu;
    if (!rateKgPerMu) return { error: 'MISSING_RATE', message: '缺少每亩施肥量（rateKgPerMu 或 rateJinPerMu）' };
    const bagKg = Number.isFinite(+a.bagKg) && +a.bagKg > 0 ? +a.bagKg : (Number.isFinite(+a.bagJin) && +a.bagJin > 0 ? +a.bagJin / 2 : 50);
    const totalKg = r2(rateKgPerMu * areaMu);
    const totalJin = r2(totalKg * 2);
    const bagsExact = r2(totalKg / bagKg);
    const bagsCeil = Math.ceil(totalKg / bagKg);
    const nPct = Number.isFinite(+a.nPct) && +a.nPct > 0 && +a.nPct <= 100 ? +a.nPct : 0;
    const pureNKg = nPct ? r2(totalKg * nPct / 100) : null;
    return {
      ok: true,
      kind: 'fertilizer', name: a.name || '', crop: a.crop || '',
      areaMu, rateKgPerMu: r2(rateKgPerMu), rateJinPerMu: r2(rateKgPerMu * 2),
      totalKg, totalJin, bagKg: r2(bagKg), bagsExact, bagsCeil,
      ...(nPct ? { nPct, pureNKg } : {}),
      formula: `${areaMu}亩 × ${r2(rateKgPerMu)}公斤/亩 = ${totalKg}公斤（${totalJin}斤），按${r2(bagKg)}公斤/袋约${bagsExact}袋（备货${bagsCeil}袋）${nPct ? `，折纯氮${pureNKg}公斤` : ''}`
    };
  }
  if (a.kind === 'seed') {
    let seedRateJinPerMu = Number.isFinite(+a.seedRateJinPerMu) && +a.seedRateJinPerMu > 0 ? +a.seedRateJinPerMu : 0;
    if (!seedRateJinPerMu && Number.isFinite(+a.rateJinPerMu) && +a.rateJinPerMu > 0) seedRateJinPerMu = +a.rateJinPerMu;
    if (!seedRateJinPerMu && Number.isFinite(+a.rateKgPerMu) && +a.rateKgPerMu > 0) seedRateJinPerMu = +a.rateKgPerMu * 2;
    if (!seedRateJinPerMu && Number.isFinite(+a.ratePerMu) && +a.ratePerMu > 0) seedRateJinPerMu = /公斤|kg/i.test(String(a.unit || '')) ? +a.ratePerMu * 2 : +a.ratePerMu;
    if (!seedRateJinPerMu) return { error: 'MISSING_RATE', message: '缺少每亩播量（seedRateJinPerMu）' };
    const totalJin = r2(seedRateJinPerMu * areaMu);
    const totalKg = r2(totalJin / 2);
    const bagJin = Number.isFinite(+a.bagJin) && +a.bagJin > 0 ? +a.bagJin : (Number.isFinite(+a.bagKg) && +a.bagKg > 0 ? +a.bagKg * 2 : 0);
    const bagsExact = bagJin ? r2(totalJin / bagJin) : null;
    const bagsCeil = bagJin ? Math.ceil(totalJin / bagJin) : null;
    return {
      kind: 'seed', name: a.name || '', crop: a.crop || '',
      areaMu, seedRateJinPerMu: r2(seedRateJinPerMu), seedRateKgPerMu: r2(seedRateJinPerMu / 2),
      totalJin, totalKg,
      ...(bagJin ? { bagJin: r2(bagJin), bagsExact, bagsCeil } : {}),
      formula: `${areaMu}亩 × ${r2(seedRateJinPerMu)}斤/亩 = ${totalJin}斤（${totalKg}公斤）${bagJin ? `，按${r2(bagJin)}斤/袋约${bagsExact}袋（备货${bagsCeil}袋）` : ''}`
    };
  }
  return { error: 'INVALID_KIND', message: 'kind 必须是 pesticide、fertilizer 或 seed' };
}

function shiftIsoDate(dateStr, deltaDays) {
  const dt = new Date(dateStr + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function dateRangeDays(start, end, maxDays = 400) {
  if (!okDate(start) || !okDate(end) || start > end) return [];
  const days = [];
  let cur = start;
  for (let i = 0; i < maxDays && cur <= end; i++) {
    days.push(cur);
    cur = shiftIsoDate(cur, 1);
  }
  return days;
}

async function readPlotWeather(openid, plotId, start, end) {
  const where = { _openid: openid, plotId };
  if (start) where.date = _.gte(start);
  if (end) where.date = start ? _.and(_.gte(start), _.lte(end)) : _.lte(end);
  const rows = [];
  let cursor = '';
  for (;;) {
    const pageWhere = Object.assign({}, where, cursor ? { _id: _.gt(cursor) } : {});
    const result = await db.collection('weather').where(pageWhere).orderBy('_id', 'asc').limit(100).get();
    rows.push(...result.data);
    if (result.data.length < 100) break;
    const next = result.data[result.data.length - 1]._id;
    if (!next || next === cursor) throw new Error('pagination_stalled');
    cursor = next;
  }
  return rows;
}

function dayGddOf(crop, t, opts) {
  const baseCfg = (CROP_GDD && CROP_GDD[crop]) || { base: 0, cap: 99 };
  const baseTemp = opts && Number.isFinite(+opts.baseTemp) ? +opts.baseTemp : baseCfg.base;
  const capTemp = opts && Number.isFinite(+opts.capTemp) ? +opts.capTemp : baseCfg.cap;
  if (t === null || t === undefined || !Number.isFinite(+t)) return 0;
  return Math.max(0, Math.min(+t, capTemp) - baseTemp);
}

function computeGddWithInterpolation(crop, days, weatherByDate, opts) {
  const baseCfg = (CROP_GDD && CROP_GDD[crop]) || { base: 0, cap: 99 };
  const baseTemp = opts && Number.isFinite(+opts.baseTemp) ? +opts.baseTemp : baseCfg.base;
  const capTemp = opts && Number.isFinite(+opts.capTemp) ? +opts.capTemp : baseCfg.cap;
  const resolvedOpts = { baseTemp, capTemp };
  const temps = days.map(d => {
    const row = weatherByDate[d];
    const v = row && row.t;
    return v !== null && v !== undefined && v !== '' && Number.isFinite(+v) ? +v : null;
  });
  let missingDays = 0;
  let interpolatedDays = 0;
  let unfilledDays = 0;
  for (let i = 0; i < temps.length; ) {
    if (temps[i] !== null) { i++; continue; }
    let j = i;
    while (j < temps.length && temps[j] === null) j++;
    const gap = j - i;
    missingDays += gap;
    if (gap <= 3 && i > 0 && j < temps.length) {
      const avg = (temps[i - 1] + temps[j]) / 2;
      for (let k = i; k < j; k++) temps[k] = avg;
      interpolatedDays += gap;
    } else {
      unfilledDays += gap;
    }
    i = j;
  }
  let rawGdd = 0;
  let activeGdd = 0;
  let tempSum = 0;
  let tempCount = 0;
  let minTemp = null, minTempDate = '';
  let maxTemp = null, maxTempDate = '';
  let frostDays = 0;
  let totalRainMm = 0;
  let rainObservedDays = 0;
  let rainDays = 0;
  let heavyRainDays = 0;
  let maxDailyRainMm = null, maxDailyRainDate = '';
  let maxWindMs = null, maxWindDate = '';
  let windyDays = 0;
  const gddByDate = {};
  for (let i = 0; i < days.length; i++) {
    const d = days[i];
    if (temps[i] !== null) {
      const tVal = temps[i];
      rawGdd += dayGddOf(crop, tVal, resolvedOpts);
      if (tVal >= baseTemp) activeGdd += tVal;
    }
    gddByDate[d] = rawGdd;
    const row = weatherByDate[d];
    const obsT = row && row.t !== null && row.t !== undefined && row.t !== '' && Number.isFinite(+row.t) ? +row.t : null;
    if (obsT !== null) {
      tempSum += obsT;
      tempCount++;
      if (minTemp === null || obsT < minTemp) { minTemp = obsT; minTempDate = d; }
      if (maxTemp === null || obsT > maxTemp) { maxTemp = obsT; maxTempDate = d; }
      if (obsT <= 0) frostDays++;
    }
    if (row && row.p !== null && row.p !== undefined && row.p !== '' && Number.isFinite(+row.p) && +row.p >= 0) {
      const pVal = +row.p;
      totalRainMm += pVal;
      rainObservedDays++;
      if (pVal >= 0.1) rainDays++;
      if (pVal >= 25) heavyRainDays++;
      if (maxDailyRainMm === null || pVal > maxDailyRainMm) { maxDailyRainMm = pVal; maxDailyRainDate = d; }
    }
    if (row && row.wind !== null && row.wind !== undefined && row.wind !== '' && Number.isFinite(+row.wind) && +row.wind >= 0) {
      const wVal = +row.wind;
      if (maxWindMs === null || wVal > maxWindMs) { maxWindMs = wVal; maxWindDate = d; }
      if (wVal >= 5) windyDays++;
    }
  }
  const r1 = n => Math.round(n * 10) / 10;
  return {
    rawGdd: r1(rawGdd),
    activeGdd: r1(activeGdd),
    baseTemp,
    capTemp,
    avgTemp: tempCount ? r1(tempSum / tempCount) : null,
    minTemp: minTemp !== null ? r1(minTemp) : null,
    minTempDate,
    maxTemp: maxTemp !== null ? r1(maxTemp) : null,
    maxTempDate,
    frostDays,
    missingDays,
    interpolatedDays,
    unfilledDays,
    observedDays: days.length - missingDays,
    totalDays: days.length,
    totalRainMm: r1(totalRainMm),
    rainObservedDays,
    rainDays,
    heavyRainDays,
    maxDailyRainMm: maxDailyRainMm !== null ? r1(maxDailyRainMm) : null,
    maxDailyRainDate,
    maxWindMs: maxWindMs !== null ? r1(maxWindMs) : null,
    maxWindDate,
    windyDays,
    gddByDate
  };
}

function resolveReadRange(activeRange, args, localSnapshot) {
  if (!(args && args.includeHistory === true) || localSnapshot) {
    return { range: activeRange, scopeExpanded: '' };
  }
  const filter = Object.assign({}, (activeRange && activeRange.filter) || {});
  delete filter.currentGrowing;
  delete filter.seasonIds;
  delete filter.seasonId;
  return {
    range: { filter, q: (activeRange && activeRange.q) || '', version: 1 },
    scopeExpanded: 'historical_seasons'
  };
}

const RL_CAP = 30; // 每用户每天 agent 调用上限（每次最多 20 次模型调用，费用大头）
async function rateLimit(openid, action, cap) {
  const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const id = 'rl_' + action + '_' + openid + '_' + day;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      return await db.runTransaction(async txn => {
        await auth.touch(txn, openid, sessionContext.getStore().event);
        const access = await auth.read(txn, 'config', 'advisor_test_access_' + openid);
        const unlimited = access && access._openid === openid && access.unlimitedDailyRequests === true;
        const previous = await auth.read(txn, 'config', id);
        const n = previous && previous.n || 0;
        if (!unlimited && n >= cap) return false;
        await txn.collection('config').doc(id).set({ data: { _openid: openid, n: n + 1, updatedAt: Date.now() } });
        return true;
      });
    } catch (error) {
      const conflict = [error.code, error.errCode, error.message, error.errMsg].some(value => /DATABASE_TRANSACTION_CONFLICT|TransactionConflict|-501001/i.test(String(value || '')));
      if (!conflict || attempt === 9) throw error;
      // Same-account parallel requests share the logout fence; retry only the transaction, never the model.
      await new Promise(resolve => setTimeout(resolve, Math.min(80 * 2 ** attempt, 1000) + Math.floor(Math.random() * 80)));
    }
  }
  return false;
}

function postJSON(url, headers, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    let timer;
    const done = (error, value) => { clearTimeout(timer); if (error) reject(error); else resolve(value); };
    const req = https.request(url, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers) }, res => {
      const chunks = []; // 不能 buf += c：中文跨 TCP 包被切开时会解码成永久的 �
      res.on('error', done);
      res.on('aborted', () => done(new Error('upstream response aborted')));
      res.on('data', c => chunks.push(c));
      res.on('end', () => done(null, { status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    timer = setTimeout(() => req.destroy(new Error('timeout')), timeoutMs || 60000);
    req.on('error', done);
    req.write(body);
    req.end();
  });
}
const okDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const normAlloc = c => scope.allocations(c).filter(allocation => allocation.amount > 0);

function queryObservation(value, collection, originals, source = 'cloud') {
  const session = sessionContext.getStore();
  const result = Array.isArray(value) ? { records: value, totalCount: value.length } : value;
  const refs = originals.map(record => {
    const normalized = collection === 'tags' ? domain.normalizeTags(record) : { ...record };
    if (collection === 'weather') { delete normalized.plotId; delete normalized.date; }
    return { collection, id: collection === 'tags' ? 'tags' : collection === 'weather' ? record.plotId + '@' + record.date : record.id || record._id, version: source !== 'cloud' && /^[a-f0-9]{16}$/.test(record.businessVersion || '') ? record.businessVersion : domain.version(normalized) };
  });
  return Object.assign({ scope: session.frozenRange, source, complete: true, truncated: false, warnings: [] }, result, {
    sourceRefs: refs.map(({ collection, id }) => ({ collection, id })), observedVersions: refs
  });
}

function toolJSON(value, maxBytes = 12000) {
  let result = JSON.parse(JSON.stringify(value === undefined ? null : value));
  if (JSON.stringify(result).length <= maxBytes) return JSON.stringify(result);
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    result.truncated = true;
    result.warnings = [...(result.warnings || []), 'tool_output_truncated'];
    while (JSON.stringify(result).length > maxBytes) {
      const lists = Object.entries(result).filter(([, item]) => Array.isArray(item) && item.length > 1 && item !== result.warnings).sort((a, b) => b[1].length - a[1].length);
      if (!lists.length) break;
      lists[0][1].pop();
    }
    if (JSON.stringify(result).length <= maxBytes) return JSON.stringify(result);
  }
  return JSON.stringify({ error: 'TOOL_OUTPUT_TOO_LARGE', complete: false, truncated: true, warnings: ['read_a_narrower_scope'] });
}

// ---------- 工具实现（全部按 _openid 隔离） ----------
async function implRaw(openid, name, args, drafts) {
  const a = { ...(args || {}) };
  if ((name.startsWith('draft_') || ['memory_save', 'memory_forget'].includes(name)) && taskFlow.requiresAuthorizationReview(String(sessionContext.getStore().event.message || ''))) return { error: 'SCOPE_VIOLATION', message: '不能绕过权限或把其他账号操作替换为当前账号的写入，请重新明确自己的目标' };
  const context = sessionContext.getStore().event.context || {};
  const localSnapshot = scope.rangeSnapshot(context, openid);
  const ledgerDraft = /^draft_(?:cost|debt|grain|recurring)/.test(name) || name === 'draft_log_cost';
  if (localSnapshot && localSnapshot.error && (['read_record', 'query_finance', 'query_costs', 'query_summary', 'query_debts', 'query_season_analytics'].includes(name) || ledgerDraft)) return localSnapshot;
  if (localSnapshot && localSnapshot.pending && ledgerDraft) return { error: 'LOCAL_PENDING_SYNC_REQUIRED', message: '当前范围有本机待上传账目，请先同步或在原本机表单继续修改，不能基于云端旧值起草' };
  const activeRange = sessionContext.getStore().frozenRange || (sessionContext.getStore().frozenRange = await scope.freeze(db, openid, context));
  const scoped = scope.restricted(activeRange);
  if (context.homeConversation && !context.plotId && ['draft_task', 'draft_task_create', 'draft_log', 'draft_log_create', 'draft_log_cost', 'draft_cost', 'draft_cost_create', 'draft_grain_sale', 'draft_grainSale_create'].includes(name)) return { error: 'plot_required', message: '请让用户先明确地块，不要从全地块范围自动选。' };
  if (context.homeConversation && ['draft_task', 'draft_task_create'].includes(name) && !context.seasons.some(season => season.seasonId === a.seasonId && season.status === 'growing')) return { error: 'scope_mismatch', message: '这块地没有对应的在种季，尚未生成待办草稿。' };
  if (context.homeConversation && (name === 'legacy_query_logs' || (Boolean(context.plotId) && (['query_accounts', 'query_stock_movements', 'query_recurring', 'query_recycle'].includes(name) || name === 'read_record' && a.collection === 'tags')))) return { error: 'scope_mismatch', message: '该资料不按地块归属，请从对应业务页查看。' };
  if (scoped && (a.seasonId || Array.isArray(a.seasonIds) || a.plotId || Array.isArray(a.plotIds) || a.costId || a.logId || a.taskId)) {
    const ownedSeasons = await scope.readAll(db, 'seasons', openid);
    const deletedSeasonCommand = ['draft_season_purge', 'draft_season_restore'].includes(name);
    const allowed = ownedSeasons.filter(season => (deletedSeasonCommand || !season.deletedAt) && (!activeRange.filter.seasonId || (season.id || season._id) === activeRange.filter.seasonId) && (!activeRange.filter.plotId || season.plotId === activeRange.filter.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(season.id || season._id)));
    const ids = allowed.map(season => season.id || season._id);
    const plotIds = new Set(activeRange.filter.plotIds || allowed.map(season => season.plotId));
    if (activeRange.filter.plotId) plotIds.add(activeRange.filter.plotId);
    if (a.seasonId && !ids.includes(a.seasonId) || Array.isArray(a.seasonIds) && a.seasonIds.some(id => !ids.includes(id)) || a.plotId && !plotIds.has(a.plotId) || Array.isArray(a.plotIds) && a.plotIds.some(id => !plotIds.has(id))) return { error: 'scope_mismatch', scope: activeRange };
    for (const [field, collection] of [['costId', 'costs'], ['logId', 'logs'], ['taskId', 'tasks']]) {
      if (!a[field]) continue;
      const record = await db.collection(collection).doc(a[field]).get().then(result => result.data).catch(() => null);
      if (!record || record._openid !== openid || record.deletedAt || (collection === 'costs' ? !scope.allocations(record).some(allocation => scope.shareMatches(allocation, activeRange, ownedSeasons)) : !ids.includes(record.seasonId))) return { error: 'scope_mismatch', scope: activeRange };
    }
  }
  if (Array.isArray(a.plotIds)) {
    const ownedPlotIds = new Set((await scope.readAll(db, 'plots', openid)).map(plot => plot.id || plot._id));
    if (a.plotIds.some(id => !ownedPlotIds.has(id))) return { error: 'scope_mismatch', scope: activeRange };
  }
  if (a.seasonId && activeRange.filter.seasonId && a.seasonId !== activeRange.filter.seasonId) return { error: 'scope_mismatch', scope: activeRange };
  if (a.seasonId && Array.isArray(activeRange.filter.seasonIds) && !activeRange.filter.seasonIds.includes(a.seasonId)) return { error: 'scope_mismatch', scope: activeRange };
  const canonicalCommand = name.startsWith('draft_') && name.slice(6).replace(/_/g, '.');
  const legacyShape = ['draft_plot_update', 'draft_season_update', 'draft_log_update'].includes(name) && !a.patch || name === 'draft_debt_settle' && !a.payment;
  if (canonicalCommand && require('./business-domain').AI_COMMAND_SCHEMAS[canonicalCommand] && !legacyShape) {
    if (context.homeConversation && canonicalCommand === 'plot.update' && !activeRange.filter.plotIds?.includes(a.id)) return { error: 'scope_mismatch' };
    if (!require('./business-domain').schemaMatches(a, { type: 'object', properties: require('./business-domain').AI_COMMAND_SCHEMAS[canonicalCommand], required: require('./business-domain').AI_COMMAND_REQUIRED[canonicalCommand], additionalProperties: false })) return { error: 'tool_schema_mismatch' };
    const snapshot = { weather: {} };
    await Promise.all(domain.COLLECTIONS.map(async collection => {
      const rows = await scope.readAll(db, collection, openid);
      if (collection === 'tags') snapshot.tags = domain.normalizeTags(rows[0]);
      else if (collection === 'weather') rows.forEach(row => {
        const day = { ...row }; delete day.plotId; delete day.date;
        (snapshot.weather[row.plotId] ||= {})[row.date] = day;
      });
      else snapshot[collection] = rows.map(row => ({ ...row, id: row.id || row._id }));
    }));
    if (canonicalCommand.startsWith('memory.')) {
      const memory = a.memoryId && snapshot.memory.find(row => row.id === a.memoryId);
      const target = a.scope || memory || {};
      const season = target.seasonId && snapshot.seasons.find(row => row.id === target.seasonId);
      if (scoped && (target.seasonId && (!season || !scope.seasonMatches(season, activeRange)) || !target.seasonId && target.plotId && activeRange.filter.plotId && target.plotId !== activeRange.filter.plotId || !target.seasonId && target.plotId && activeRange.filter.seasonId && !snapshot.seasons.some(row => row.plotId === target.plotId && scope.seasonMatches(row, activeRange)))) return { error: 'scope_mismatch', scope: activeRange };
      if (canonicalCommand !== 'memory.forget') a.sourceMessageId = sessionContext.getStore().event.reqId;
    }
    try {
      const action = { type: canonicalCommand, payload: a, actionId: sessionContext.getStore().event.reqId || 'draft_validation' };
      const operations = domain.actionOperations(domain.actionCard(action, snapshot, todayOf(context)), snapshot, todayOf(context));
      domain.execute(snapshot, { commandId: 'draft_validation', commandType: operations[0].commandType, payload: operations[0].payload }, { today: todayOf(context) });
    } catch (error) { return { error: error.code || 'VALIDATION', field: error.field || '', message: '原对象或业务字段未核准，请先查询真实编号并补齐，尚未起草' }; }
    drafts.push({ type: canonicalCommand, payload: a });
    return { drafted: true, requiresConfirmation: true };
  }
  if (name === 'read_record') {
    const collections = ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'tags'];
    if (!collections.includes(a.collection) || typeof a.id !== 'string' || !a.id || a.collection === 'tags' && a.id !== 'tags') return { error: 'badargs' };
    const snapshotRecord = a.collection === 'costs' && localSnapshot;
    const record = snapshotRecord ? localSnapshot.records.find(item => item.id === a.id) : a.collection === 'tags' ? await tagsDoc(openid) : (await scope.readAll(db, a.collection, openid)).find(item => (item.id || item._id) === a.id);
    if (snapshotRecord && !record) return { error: 'RECORD_NOT_IN_SNAPSHOT', source: localSnapshot.pending ? 'local_pending_upload' : 'local_snapshot', complete: false, message: '该原账不在发送时的本机范围快照中，未回退云端旧账' };
    if (!record) return { error: 'RECORD_NOT_FOUND' };
    if (context.homeConversation && record.deletedAt) return { error: 'RECORD_NOT_FOUND' };
    if (a.collection !== 'tags' && scoped) {
      const seasons = snapshotRecord ? localSnapshot.seasons : await scope.readAll(db, 'seasons', openid);
      const allowedSeasons = seasons.filter(season => scope.seasonMatches(season, activeRange));
      const seasonIds = new Set(allowedSeasons.map(season => season.id || season._id));
      const plotIds = new Set(activeRange.filter.plotIds || allowedSeasons.map(season => season.plotId));
      if (activeRange.filter.plotId) plotIds.add(activeRange.filter.plotId);
      const allowed = a.collection === 'plots' ? plotIds.has(record.id || record._id)
        : a.collection === 'seasons' ? seasonIds.has(record.id || record._id)
        : a.collection === 'costs' ? scope.allocations(record).some(item => scope.shareMatches(item, activeRange, seasons))
        : ['logs', 'tasks'].includes(a.collection) ? seasonIds.has(record.seasonId)
        : !record.seasonId && !record.plotId || record.seasonId && seasonIds.has(record.seasonId) || !record.seasonId && record.plotId && plotIds.has(record.plotId);
      if (!allowed) return { error: 'scope_mismatch', scope: activeRange };
      if (context.homeConversation && a.collection === 'costs' && (scope.allocations(record).some(item => !scope.shareMatches(item, activeRange, seasons)) || Math.round(scope.amount(record, activeRange, seasons) * 100) !== scope.totalCents(record))) return { error: 'scope_mismatch', scope: activeRange, message: '这笔账还有不在当前范围内的分摊，请查询当前范围的归属金额。' };
    }
    const result = context.homeConversation && a.collection === 'plots'
      ? { id: a.id, name: record.name, area: record.area, located: record.lat !== undefined && record.lat !== null && record.lat !== '' && record.lng !== undefined && record.lng !== null && record.lng !== '', updatedAt: record.updatedAt }
      : Object.assign({}, record, { id: record.id || record._id });
    delete result._openid;
    if (context.homeConversation) delete result.attachments;
    const version = snapshotRecord && /^[a-f0-9]{16}$/.test(record.businessVersion || '') ? record.businessVersion : domain.version(record);
    return { scope: activeRange, source: snapshotRecord ? localSnapshot.pending ? 'local_pending_upload' : 'local_snapshot' : 'cloud', capturedAt: snapshotRecord ? localSnapshot.capturedAt : Date.now(), complete: true, truncated: false, warnings: record.deletedAt ? ['deleted'] : [], record: result, version, sourceRefs: [{ collection: a.collection, id: a.id, version }], observedVersions: [{ collection: a.collection, id: a.id, version }] };
  }
  if (name === 'query_finance') return queryFinance({ db, openid, args: a, context, activeRange, catName });
  if (['query_costs', 'query_summary', 'query_debts'].includes(name)) {
    const snapshot = localSnapshot;
    const { range: effectiveActiveRange, scopeExpanded } = resolveReadRange(activeRange, a, snapshot);
    let rows, seasons, plots, source;
    if (snapshot) {
      rows = snapshot.records;
      seasons = (snapshot.seasons || context.seasons || []).map(season => Object.assign({ id: season.seasonId || season.id }, season));
      plots = (snapshot.plots || context.plots || []).map(plot => Object.assign({ id: plot.plotId || plot.id }, plot));
      source = snapshot.pending ? 'local_pending_upload' : 'local_snapshot';
    } else {
      [rows, seasons, plots] = await Promise.all(['costs', 'seasons', 'plots'].map(collection => scope.readAll(db, collection, openid)));
      source = 'cloud';
    }
    const queryRange = { filter: Object.assign({}, effectiveActiveRange.filter), q: effectiveActiveRange.q, version: 1 };
    if (a.plotId) {
      if (effectiveActiveRange.filter.plotId && effectiveActiveRange.filter.plotId !== a.plotId) return { error: 'scope_mismatch', scope: activeRange };
      if (Array.isArray(effectiveActiveRange.filter.plotIds) && !effectiveActiveRange.filter.plotIds.includes(a.plotId)) return { error: 'scope_mismatch', scope: activeRange };
      queryRange.filter.plotId = a.plotId;
    }
    if (a.seasonId) {
      const targetSeason = seasons.find(s => (s.id || s._id) === a.seasonId);
      if (effectiveActiveRange.filter.seasonId && effectiveActiveRange.filter.seasonId !== a.seasonId) return { error: 'scope_mismatch', scope: activeRange };
      if (Array.isArray(effectiveActiveRange.filter.seasonIds) && !effectiveActiveRange.filter.seasonIds.includes(a.seasonId)) return { error: 'scope_mismatch', scope: activeRange };
      if (targetSeason && queryRange.filter.plotId && targetSeason.plotId !== queryRange.filter.plotId) return { error: 'scope_mismatch', scope: activeRange };
      queryRange.filter.seasonId = a.seasonId;
    }
    if (a.dir && queryRange.filter.dir && queryRange.filter.dir !== 'all' && queryRange.filter.dir !== a.dir) return { error: 'scope_mismatch', scope: activeRange };
    if (a.dir) queryRange.filter.dir = a.dir;
    if (a.cat) {
      const cats = Array.isArray(a.cat) ? a.cat : [String(a.cat)];
      queryRange.filter.cats = queryRange.filter.cats && queryRange.filter.cats.length ? queryRange.filter.cats.filter(c => cats.includes(c)) : cats;
    }
    if (a.sub) {
      const subs = Array.isArray(a.sub) ? a.sub : [String(a.sub)];
      queryRange.filter.subs = queryRange.filter.subs && queryRange.filter.subs.length ? queryRange.filter.subs.filter(s => subs.includes(s)) : subs;
    }
    if (a.from && okDate(a.from)) queryRange.filter.from = queryRange.filter.from && queryRange.filter.from > a.from ? queryRange.filter.from : a.from;
    if (a.to && okDate(a.to)) queryRange.filter.to = queryRange.filter.to && queryRange.filter.to < a.to ? queryRange.filter.to : a.to;
    if (a.q) queryRange.q = queryRange.q ? (queryRange.q + ' ' + String(a.q).trim()) : String(a.q).trim();
    const smap = {};
    seasons.forEach(s => { smap[s.id || s._id] = s; });
    const pmap = {};
    plots.forEach(p => { pmap[p.id || p._id] = p; });
    rows = rows.filter(cost => scope.matches(Object.assign({ catName: catName(cost) }, cost), queryRange, seasons, plots));
    const byCatCents = {};
    const byPlotCents = {};
    rows.forEach(cost => {
      const isIn = dirOf(cost) === 'in';
      const amtCents = Math.round(scope.amount(cost, queryRange, seasons) * 100);
      const cn = catName(cost);
      if (!byCatCents[cn]) byCatCents[cn] = { expenseCents: 0, incomeCents: 0, count: 0 };
      if (isIn) byCatCents[cn].incomeCents += amtCents; else byCatCents[cn].expenseCents += amtCents;
      byCatCents[cn].count += 1;
      const shares = scope.allocations(cost).filter(item => scope.shareMatches(item, queryRange, seasons));
      const seenPlots = new Set();
      (shares.length ? shares : [{ plotId: '', amount: amtCents / 100 }]).forEach(sh => {
        const pid = sh.plotId || (sh.seasonId && smap[sh.seasonId] ? smap[sh.seasonId].plotId : '') || '';
        const pname = pid && pmap[pid] ? pmap[pid].name : '未指定地块';
        const shCents = Math.round((+sh.amount || 0) * 100);
        if (!byPlotCents[pname]) byPlotCents[pname] = { expenseCents: 0, incomeCents: 0, count: 0 };
        if (isIn) byPlotCents[pname].incomeCents += shCents; else byPlotCents[pname].expenseCents += shCents;
        if (!seenPlots.has(pname)) { byPlotCents[pname].count += 1; seenPlots.add(pname); }
      });
    });
    const r2 = n => Math.round(n * 100) / 100;
    const byCategory = Object.entries(byCatCents).map(([cat, v]) => ({ cat, expense: r2(v.expenseCents / 100), income: r2(v.incomeCents / 100), count: v.count })).sort((x, y) => (y.expense + y.income) - (x.expense + x.income));
    const byPlot = Object.entries(byPlotCents).map(([plot, v]) => ({ plot, expense: r2(v.expenseCents / 100), income: r2(v.incomeCents / 100), count: v.count })).sort((x, y) => (y.expense + y.income) - (x.expense + x.income));
    const session = sessionContext.getStore();
    session.lastSummary = Object.assign(scope.summary(rows, queryRange, seasons, catName), { scope: queryRange, scopeLabel: snapshot && snapshot.title || '', source, capturedAt: snapshot && snapshot.capturedAt || Date.now(), complete: true });
    if (!session.references) session.references = new Map();
    rows.forEach(cost => session.references.set(cost.id || cost._id, { id: cost.id || cost._id, kind: 'cost', updatedAt: cost.updatedAt || 0, source }));
    const refs = rows.slice(0, 15).map(cost => ({ id: cost.id || cost._id, updatedAt: cost.updatedAt || 0 }));
    if (name === 'query_summary') {
      const result = Object.assign(scope.summary(rows, queryRange, seasons, catName), { scope: queryRange, scopeLabel: snapshot && snapshot.title || '', ...(scopeExpanded ? { scopeExpanded } : {}), source, capturedAt: snapshot && snapshot.capturedAt || Date.now(), byCategory, byPlot, references: refs, referencesTruncated: rows.length > refs.length, complete: true });
      session.lastSummary = result;
      return queryObservation(result, 'costs', rows.slice(0, 15), source);
    }
    const selected = (name === 'query_debts' ? rows.filter(cost => domain.settlementOf(cost).state !== 'unknown' && domain.remainingCents(cost) > 0) : rows)
      .slice().sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')));
    const limit = Number.isInteger(a.limit) && a.limit > 0 ? Math.min(a.limit, 50) : 8;
    return queryObservation({ scope: queryRange, ...(scopeExpanded ? { scopeExpanded } : {}), source, totalCount: selected.length, shownCount: Math.min(selected.length, limit), truncated: selected.length > limit, summary: scope.summary(selected, queryRange, seasons, catName), byCategory, byPlot, records: selected.slice(0, limit).map(cost => {
      const amount = scope.amount(cost, queryRange, seasons);
      return { id: cost.id || cost._id, dir: dirOf(cost), catName: catName(cost), sub: cost.sub || '', date: cost.date, amount, ...(context.homeConversation ? {} : { total: scope.totalCents(cost) / 100, allocations: scope.allocations(cost), note: cost.note || '', account: cost.account || '', debt: cost.debt || null, settlement: cost.settlement || null }), remain: cost.settlement && cost.settlement.state === 'unknown' ? null : scope.scopedRemaining(cost, queryRange, seasons) / 100, source };
    }) }, 'costs', selected.slice(0, limit), source);
  }
  if (name === 'query_plots') {
    const [plots, seasons] = await Promise.all([
      scope.readAll(db, 'plots', openid).then(data => ({ data })),
      scope.readAll(db, 'seasons', openid).then(data => ({ data: data.filter(season => !season.deletedAt && season.status === 'growing') }))
    ]);
    const growing = {};
    seasons.data.forEach(s => { growing[s.plotId] = s._id; });
    const allowedPlots = new Set(activeRange.filter.plotIds || (await scope.readAll(db, 'seasons', openid)).filter(season => scope.seasonMatches(season, activeRange)).map(season => season.plotId));
    const selected = plots.data.filter(plot => !plot.deletedAt && (!scoped || allowedPlots.has(plot.id || plot._id) || activeRange.filter.plotId === (plot.id || plot._id)));
    return queryObservation(selected.map(p => ({
      plotId: p._id, name: p.name, area: p.area, ...(context.homeConversation ? {} : { address: p.address || '' }),
      located: p.lat !== undefined && p.lat !== '' && p.lat !== null,
      growingSeasonId: growing[p._id] || ''
    })), 'plots', selected);
  }
  if (name === 'query_seasons') {
    const { range: effectiveActiveRange, scopeExpanded } = resolveReadRange(activeRange, a, localSnapshot);
    const [seasons, plots] = await Promise.all([
      scope.readAll(db, 'seasons', openid).then(data => ({ data })),
      scope.readAll(db, 'plots', openid).then(data => ({ data }))
    ]);
    const pmap = {};
    plots.data.forEach(p => { pmap[p._id] = p; });
    const year = typeof a.year === 'string' && /^\d{4}$/.test(a.year) ? a.year : '';
    const selected = seasons.data.filter(season => {
      if (season.deletedAt) return false;
      if (effectiveActiveRange.filter.seasonId && (season.id || season._id) !== effectiveActiveRange.filter.seasonId) return false;
      if (effectiveActiveRange.filter.plotId && season.plotId !== effectiveActiveRange.filter.plotId) return false;
      if (Array.isArray(effectiveActiveRange.filter.seasonIds) && !effectiveActiveRange.filter.seasonIds.includes(season.id || season._id)) return false;
      if (a.plotId && season.plotId !== a.plotId) return false;
      if (a.crop && season.crop !== a.crop) return false;
      if (a.status && season.status !== a.status) return false;
      if (year && !String(season.sowDate || '').startsWith(year) && !String(season.harvestDate || '').startsWith(year)) return false;
      return true;
    }).sort((x, y) => String(y.sowDate || '').localeCompare(String(x.sowDate || '')));
    const obs = queryObservation(selected.map(s => ({
      seasonId: s._id, plotId: s.plotId, plot: (pmap[s.plotId] || {}).name || '未知地块', area: (pmap[s.plotId] || {}).area,
      crop: s.crop, variety: s.variety || '', sowDate: s.sowDate, status: s.status,
      harvestDate: s.harvestDate || '', yieldJin: s.yieldJin || ''
    })), 'seasons', selected);
    if (scopeExpanded) obs.scopeExpanded = scopeExpanded;
    return obs;
  }
  if (name === 'query_logs') {
    const { range: effectiveActiveRange, scopeExpanded } = resolveReadRange(activeRange, a, localSnapshot);
    const seasons = await scope.readAll(db, 'seasons', openid);
    const allowed = seasons.filter(season => !season.deletedAt && (!effectiveActiveRange.filter.seasonId || (season.id || season._id) === effectiveActiveRange.filter.seasonId) && (!effectiveActiveRange.filter.plotId || season.plotId === effectiveActiveRange.filter.plotId) && (!Array.isArray(effectiveActiveRange.filter.seasonIds) || effectiveActiveRange.filter.seasonIds.includes(season.id || season._id)) && (!a.plotId || season.plotId === a.plotId)).map(season => season.id || season._id);
    const fromDate = a.from && okDate(a.from) ? a.from : '';
    const toDate = a.to && okDate(a.to) ? a.to : '';
    const opKw = String(a.op || '').trim();
    const qKw = String(a.q || '').trim().toLowerCase();
    const all = (await scope.readAll(db, 'logs', openid)).filter(log => {
      if (log.deletedAt) return false;
      if (!allowed.includes(log.seasonId)) return false;
      if (a.seasonId && log.seasonId !== a.seasonId) return false;
      if (fromDate && String(log.date || '') < fromDate) return false;
      if (toDate && String(log.date || '') > toDate) return false;
      if (opKw && !(Array.isArray(log.ops) && log.ops.some(op => String(op || '').includes(opKw)))) return false;
      if (qKw) {
        const hay = [log.text, (log.ops || []).join(' '), (log.materials || []).map(m => m.name || '').join(' ')].join(' ').toLowerCase();
        if (!hay.includes(qKw)) return false;
      }
      return true;
    }).sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')));
    const opCounts = {};
    all.forEach(log => (log.ops || []).forEach(op => {
      const k = String(op || '').trim();
      if (k) opCounts[k] = (opCounts[k] || 0) + 1;
    }));
    const dates = all.map(l => l.date).filter(Boolean).sort();
    const limit = Number.isInteger(a.limit) && a.limit > 0 ? Math.min(a.limit, 50) : 30;
    return queryObservation({ ...(scopeExpanded ? { scopeExpanded } : {}), totalCount: all.length, truncated: all.length > limit, opCounts, dateRange: { earliest: dates[0] || '', latest: dates[dates.length - 1] || '' }, records: all.slice(0, limit).map(log => ({ id: log.id || log._id, seasonId: log.seasonId, date: log.date, ops: log.ops || [], text: log.text || '', materials: log.materials || [], stockApplied: log.stockApplied || [], oldAppliedRef: domain.fingerprint(log.stockApplied || []), source: 'cloud' })) }, 'logs', all.slice(0, limit));
  }
  if (name === 'legacy_query_logs') {
    const where = { _openid: openid };
    if (a.seasonId) where.seasonId = a.seasonId;
    const r = await db.collection('logs').where(where).orderBy('date', 'desc').limit(20).get();
    return r.data.map(l => ({ id: l.id || l._id, seasonId: l.seasonId, date: l.date, ops: l.ops || [], text: l.text || '', growth: l.growth || '', pest: l.pest || '', machine: l.machine || '', areaMu: l.areaMu || '', materials: l.materials || [], moisture: l.moisture || '' }));
  }
  if (name === 'query_tasks') {
    const r = { data: (await scope.readAll(db, 'tasks', openid)).filter(task => !a.status || task.status === a.status).sort((left, right) => (left.dueStart || '').localeCompare(right.dueStart || '')) };
    const selected = r.data.filter(task => !task.deletedAt && (!a.seasonId || task.seasonId === a.seasonId) && (!activeRange.filter.seasonId || task.seasonId === activeRange.filter.seasonId) && (!activeRange.filter.plotId || task.plotId === activeRange.filter.plotId || context.homeConversation && !task.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(task.seasonId)));
    return queryObservation(selected.map(t => ({ taskId: t._id, seasonId: t.seasonId, title: t.title, dueStart: t.dueStart, dueEnd: t.dueEnd, status: t.status, why: t.why || [] })), 'tasks', selected);
  }
  if (name === 'query_recycle') {
    const [costs, logs, seasons] = await Promise.all(['costs', 'logs', 'seasons'].map(collection => scope.readAll(db, collection, openid)));
    const allowedSeasons = new Set(seasons.filter(season => (!activeRange.filter.seasonId || (season.id || season._id) === activeRange.filter.seasonId) && (!activeRange.filter.plotId || season.plotId === activeRange.filter.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(season.id || season._id))).map(season => season.id || season._id));
    const result = queryObservation({}, 'seasons', []); result.records = [];
    for (const [collection, rows] of [['costs', costs], ['logs', logs], ['seasons', seasons]]) {
      const selected = rows.filter(row => row.deletedAt && (!scoped || (collection === 'costs' ? domain.ledgerOf(row).some(part => allowedSeasons.has(part.originSeasonId || part.seasonId)) : allowedSeasons.has(collection === 'seasons' ? row.id || row._id : row.seasonId))));
      const observed = queryObservation({}, collection, selected);
      result.sourceRefs.push(...observed.sourceRefs); result.observedVersions.push(...observed.observedVersions);
      result.records.push(...selected.map(row => ({ collection, id: row.id || row._id, title: row.note || row.text || row.title || row.variety || '', seasonId: row.seasonId || '', plotId: row.plotId || '', deletedAt: row.deletedAt, deletionRef: domain.version(row), deletionInfoRef: row.deletionInfo ? domain.fingerprint(row.deletionInfo) : '', totalCents: collection === 'costs' ? domain.totalCents(row) : null, paidCents: collection === 'costs' ? domain.paidCents(row) : null })));
    }
    result.totalCount = result.records.length;
    return result;
  }
  if (name === 'query_configuration') {
    const tags = await tagsDoc(openid);
    return queryObservation({ records: { cost: tags.cost || {}, income: tags.income || [], log: tags.log || [], templates: tags.templates || [], varieties: tags.varieties || {}, tillage: tags.tillage || [], logStock: tags.logStock, stockInit: tags.stockInit, keypad: tags.keypad || {} } }, 'tags', [tags]);
  }
  // 资金账户：余额 = 期初 + 实收 − 实付（挂赊的只算已销账部分）
  if (name === 'query_accounts') {
    const [tags, costsR] = await Promise.all([
      tagsDoc(openid),
      scope.readAll(db, 'costs', openid).then(data => ({ data }))
    ]);
    const result = queryObservation(domain.accountSummary({ tags: domain.normalizeTags(tags), costs: costsR.data }, context.today || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)), 'tags', [tags]);
    result.warnings = result.records.some(account => account.balance === null) ? ['account_incomplete'] : [];
    result.balanceScope = 'account_all_history';
    return result;
  }
  if (name === 'query_recurring') {
    const tags = await tagsDoc(openid);
    const date = okDate(a.date) ? a.date : context.today || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    return queryObservation((Array.isArray(tags.recurring) ? tags.recurring : []).map(r => ({
      id: r.id, name: r.name, dir: r.dir === 'in' ? 'in' : 'out', catName: r.dir === 'in' ? (INCOME_CATS[r.cat] || r.cat) : (COST_CAT_NAMES[r.cat] || r.cat),
      sub: r.sub || '', amount: +r.amount || 0, freq: r.freq || r.frequency, day: r.day, month: r.month || r.anchorMonth || '',
      startAt: r.startAt || '', endAt: r.endAt || '', enabled: r.enabled !== false,
      occurrenceKey: domain.occurrenceKey(r, date), occurrences: r.occurrences || [], installment: r.installment || null
    })), 'tags', [tags]);
  }
  if (name === 'query_templates') {
    const tags = await tagsDoc(openid);
    return queryObservation((Array.isArray(tags.templates) ? tags.templates : []).map(t => ({
      id: t.id, name: t.name, dir: t.dir === 'in' ? 'in' : 'out', catName: t.dir === 'in' ? (INCOME_CATS[t.cat] || t.cat) : (COST_CAT_NAMES[t.cat] || t.cat),
      sub: t.sub || '', amount: +t.amount || 0, unitPrice: +t.unitPrice || 0, mode: t.mode || 'fixed', note: t.note || ''
    })), 'tags', [tags]);
  }
  if (name === 'query_stock') {
    const [tags, seasons, costs] = await Promise.all([tagsDoc(openid), scope.readAll(db, 'seasons', openid), scope.readAll(db, 'costs', openid)]);
    const r2 = n => Math.round(n * 100) / 100;
    const result = queryObservation((!(context.homeConversation && Boolean(context.plotId)) && Array.isArray(tags.stock) ? tags.stock : []).map(x => ({
      itemId: x.id || domain.fingerprint({ name: x.name, unit: x.unit }), name: x.name, unit: x.unit || '件', onHand: +x.onHand || 0,
      warnAt: +x.warnAt || 0, low: (+x.warnAt || 0) > 0 && (+x.onHand || 0) < +x.warnAt,
      lastPrice: x.lastPrice === undefined ? null : +x.lastPrice, value: x.costCents === null ? null : x.costCents !== undefined ? x.costCents / 100 : x.lastPrice === undefined ? null : r2((+x.onHand || 0) * (+x.lastPrice || 0)), valuationQuality: x.valuationQuality || 'legacy_partial'
    })), 'tags', [tags]);
    result.grain = seasons.filter(season => scope.seasonMatches(season, activeRange) && season.yieldJin !== undefined).map(season => {
      const quantities = costs.filter(cost => !cost.deletedAt && domain.activeAllocations(cost).some(allocation => allocation.seasonId === (season.id || season._id))).map(cost => domain.grainQuantity(cost, season.id || season._id));
      const known = quantities.every(value => value.known), sold = quantities.reduce((sum, value) => sum + (value.known ? value.quantity : 0), 0);
      return { seasonId: season.id || season._id, harvest: Number(season.yieldJin), sold: known ? sold : null, onHand: known ? Number(season.yieldJin) - sold : null, complete: known, warnings: known ? sold > Number(season.yieldJin) ? ['oversold'] : [] : ['sale_quantity_unknown'] };
    });
    for (const [collection, rows] of [['seasons', seasons.filter(season => scope.seasonMatches(season, activeRange))], ['costs', costs.filter(cost => !cost.deletedAt && result.grain.some(season => domain.activeAllocations(cost).some(allocation => allocation.seasonId === season.seasonId)))]]) {
      const refs = queryObservation({}, collection, rows);
      result.sourceRefs.push(...refs.sourceRefs); result.observedVersions.push(...refs.observedVersions);
    }
    if (result.records.some(item => item.value === null)) result.warnings.push('stock_value_incomplete');
    return result;
  }
  if (name === 'query_stock_movements') {
    const tags = await tagsDoc(openid);
    return queryObservation((Array.isArray(tags.stockMoves) ? tags.stockMoves : []).filter(movement => !movement.deletedAt && (!a.itemId || movement.itemId === a.itemId)).map(movement => ({ id: movement.id, itemId: movement.itemId, quantityDeltaDecimal: movement.quantityDeltaDecimal, baseUnit: movement.baseUnit, occurredOn: movement.occurredOn, occurredAt: movement.occurredAt || '', timePrecision: movement.timePrecision || 'date', daySequence: movement.daySequence || 0, unitCostDecimal: movement.unitCostDecimal === undefined ? null : movement.unitCostDecimal, sourceLogId: movement.sourceLogId || '' })), 'tags', [tags]);
  }
  // 预算进度：在种季的预算 vs 已花（预算挂 season 记录上：total 总预算 / perMu 每亩目标）
  if (name === 'query_budget') {
    const [seasonsR, plotsR, costsR] = await Promise.all([
      scope.readAll(db, 'seasons', openid).then(data => ({ data: data.filter(season => scoped || season.status === 'growing') })),
      scope.readAll(db, 'plots', openid).then(data => ({ data })),
      scope.readAll(db, 'costs', openid).then(data => ({ data }))
    ]);
    const pmap = {}; plotsR.data.forEach(p => { pmap[p._id] = p; });
    const r2 = n => Math.round(n * 100) / 100;
    const selected = seasonsR.data.filter(season => !season.deletedAt && (!activeRange.filter.seasonId || (season.id || season._id) === activeRange.filter.seasonId) && (!activeRange.filter.plotId || season.plotId === activeRange.filter.plotId) && (!Array.isArray(activeRange.filter.seasonIds) || activeRange.filter.seasonIds.includes(season.id || season._id)));
    return queryObservation(selected.map(s => {
      const spent = costsR.data.filter(c => !c.deletedAt && dirOf(c) === 'out')
        .reduce((sum, c) => sum + scope.allocations(c).filter(x => x.seasonId === (s.id || s._id)).reduce((total, allocation) => total + Math.round(allocation.amount * 100), 0), 0) / 100;
      const b = s.budget || {};
      const area = +((pmap[s.plotId] || {}).area) || 0;
      const eff = +b.total > 0 ? +b.total : (+b.perMu > 0 && area > 0 ? b.perMu * area : 0);
      return {
        seasonId: s._id, crop: s.crop, plot: (pmap[s.plotId] || {}).name || '',
        budget: eff > 0 ? r2(eff) : null, spent: r2(spent), pct: eff > 0 ? Math.round(spent / eff * 100) : null, hasBudget: eff > 0
      };
    }), 'seasons', selected);
  }
  if (name === 'query_weather') {
    const expandHistory = a.includeHistory === true && !localSnapshot;
    if (!a.plotId && activeRange.filter.plotId) a.plotId = activeRange.filter.plotId;
    if (activeRange.filter.plotId && a.plotId && a.plotId !== activeRange.filter.plotId) return { error: 'scope_mismatch', scope: activeRange };
    if (activeRange.filter.seasonId && !expandHistory) {
      const season = await db.collection('seasons').doc(activeRange.filter.seasonId).get().then(result => result.data);
      if (season._openid !== openid) return { error: 'scope_mismatch' };
      a.plotId = season.plotId;
      a.start = !a.start || a.start < season.sowDate ? season.sowDate : a.start;
      if (season.harvestDate && (!a.end || a.end > season.harvestDate)) a.end = season.harvestDate;
    }
    if (!a.plotId) return { error: 'plot_required', message: '请先指定地块，再查该地块天气。' };
    const where = { _openid: openid, plotId: a.plotId };
    if (a.start) where.date = _.gte(a.start);
    if (a.end) where.date = a.start ? _.and(_.gte(a.start), _.lte(a.end)) : _.lte(a.end);
    const rows = [];
    let cursor = '';
    for (;;) {
      const pageWhere = Object.assign({}, where, cursor ? { _id: _.gt(cursor) } : {});
      const result = await db.collection('weather').where(pageWhere).orderBy('_id', 'asc').limit(100).get();
      rows.push(...result.data);
      if (result.data.length < 100) break;
      const next = result.data[result.data.length - 1]._id;
      if (!next || next === cursor) throw new Error('pagination_stalled');
      cursor = next;
    }
    const plotSeasons = (await scope.readAll(db, 'seasons', openid)).filter(s => !s.deletedAt && s.plotId === a.plotId).sort((x, y) => String(y.sowDate || '').localeCompare(String(x.sowDate || '')));
    const inferredCrop = a.crop === 'corn' || a.crop === 'wheat' ? a.crop : ((plotSeasons.find(s => s.status === 'growing') || plotSeasons[0] || {}).crop === 'corn' ? 'corn' : 'wheat');
    const weatherByDate = {};
    rows.forEach(w => { if (w && w.date) weatherByDate[w.date] = w; });
    const rowDates = rows.map(w => w.date).filter(okDate).sort();
    const statStart = okDate(a.start) ? a.start : (rowDates[0] || '');
    const statEnd = okDate(a.end) ? a.end : (rowDates[rowDates.length - 1] || '');
    const statDays = statStart && statEnd && statStart <= statEnd ? dateRangeDays(statStart, statEnd, 1200) : [];
    const gddOpts = {};
    if (Number.isFinite(+a.baseTemp)) gddOpts.baseTemp = +a.baseTemp;
    if (Number.isFinite(+a.capTemp)) gddOpts.capTemp = +a.capTemp;
    const statsRaw = computeGddWithInterpolation(inferredCrop, statDays, weatherByDate, gddOpts);
    const { gddByDate: _ignoredGddByDate, ...stats } = statsRaw;
    let earliestDate = rowDates[0] || '';
    let latestDate = rowDates[rowDates.length - 1] || '';
    let totalStoredDays = rows.length;
    if (a.start || a.end) {
      try {
        const allPlotRows = await readPlotWeather(openid, a.plotId);
        const allDates = allPlotRows.map(w => w.date).filter(okDate).sort();
        if (allDates.length) {
          earliestDate = allDates[0];
          latestDate = allDates[allDates.length - 1];
          totalStoredDays = allDates.length;
        }
      } catch (ignored) {}
    }
    rows.sort((first, second) => second.date.localeCompare(first.date));
    const obs = queryObservation(rows.map(w => ({ date: w.date, t: w.t === undefined ? null : w.t, p: w.p === undefined ? null : w.p, wind: w.wind === undefined ? null : w.wind, source: w.src || 'unknown', observedAt: w.updatedAt || null, manualOverlay: w.manualOverlay || null })), 'weather', rows);
    obs.crop = inferredCrop;
    obs.stats = Object.assign({ start: statStart, end: statEnd, crop: inferredCrop, effectiveGdd: stats.rawGdd }, stats);
    obs.dataCoverage = { earliestDate, latestDate, totalStoredDays };
    if (expandHistory) obs.scopeExpanded = 'historical_seasons';
    return obs;
  }
  if (name === 'weather_forecast') {
    if (!a.plotId && activeRange.filter.plotId) a.plotId = activeRange.filter.plotId;
    if (!a.plotId) return { error: 'plot_required', message: '请先指定地块，再查该地块天气预报。' };
    const plot = await db.collection('plots').where({ _openid: openid, _id: a.plotId }).limit(1).get().then(r => r.data[0]).catch(() => null);
    if (!plot || plot.deletedAt || plot.lat === undefined || plot.lat === null || plot.lat === '' || plot.lng === undefined || plot.lng === null || plot.lng === '') return { error: '地块没有定位，查不了预报' };
    let position;
    try { position = upstreamPosition(plot.lat, plot.lng, plot.coordinateSystem || (plot.locationSource === 'user_selected' ? 'gcj02' : 'unknown')); }
    catch (error) { return { error: error.code || 'invalid_position', message: error.code === 'coordinate_unverified' ? '地块位置的坐标基准未核验，请重新选择地块位置后再查天气。' : '地块位置无效，请重新选择地块位置。' }; }
    const list = await qweather.daily(position.lat, position.lng, 10);
    return list.map(day => ({ date: day.date, tMin: day.tmin, tMax: day.tmax, rain: day.p, wind: day.wind }));
  }
  if (name === 'kb_search') {
    const limit = Number.isInteger(a.limit) && a.limit > 0 ? Math.min(a.limit, 10) : 5;
    return kbSearch(String(a.query || ''), { crop: a.crop, limit });
  }
  if (name === 'pesticide_check') {
    return kbCheckPesticide(String(a.name || '').trim(), a.crop);
  }
  if (name === 'agro_calc') {
    return kbCalculate(a);
  }
  if (name === 'query_growth_stage') {
    const { range: effectiveActiveRange, scopeExpanded } = resolveReadRange(activeRange, a, localSnapshot);
    const includeDone = a.includeDone === true || a.includeHistory === true;
    const [seasons, plots] = await Promise.all([
      scope.readAll(db, 'seasons', openid),
      scope.readAll(db, 'plots', openid)
    ]);
    const pmap = {};
    plots.forEach(p => { if (!p.deletedAt) pmap[p.id || p._id] = p; });
    const today = okDate(a.asOfDate) ? a.asOfDate : todayOf(context);
    const targetSeasons = seasons.filter(s => {
      if (s.deletedAt) return false;
      if (!scope.seasonMatches(s, effectiveActiveRange)) return false;
      const sid = s.id || s._id;
      if (a.seasonId && sid !== a.seasonId) return false;
      if (a.plotId && s.plotId !== a.plotId) return false;
      if (!a.seasonId && !includeDone && s.status !== 'growing') return false;
      return true;
    });
    const plotIds = [...new Set(targetSeasons.map(s => s.plotId).filter(Boolean))];
    const weatherByPlot = {};
    const weatherRowsUsed = [];
    await Promise.all(plotIds.map(async pid => {
      const plotSeasons = targetSeasons.filter(s => s.plotId === pid);
      const sowDates = plotSeasons.map(s => s.sowDate).filter(okDate).sort();
      const sevenDaysAgo = shiftIsoDate(today, -6);
      const start = sowDates.length && sowDates[0] < sevenDaysAgo ? sowDates[0] : sevenDaysAgo;
      const rows = await readPlotWeather(openid, pid, start, today);
      const map = {};
      rows.forEach(w => { if (w && w.date) map[w.date] = w; });
      weatherByPlot[pid] = map;
      weatherRowsUsed.push(...rows);
    }));
    const warnings = new Set();
    const r1 = n => Math.round(n * 10) / 10;
    const recordsList = targetSeasons.map(s => {
      const sid = s.id || s._id;
      const plot = pmap[s.plotId] || {};
      const crop = s.crop === 'corn' ? 'corn' : 'wheat';
      const variety = String(s.variety || '').trim();
      const rawFactor = (VARIETY_FACTOR && VARIETY_FACTOR[crop] || {})[variety];
      const varietyCalibrated = !variety || Boolean(rawFactor);
      const varietyFactor = rawFactor || 1;
      if (!varietyCalibrated) warnings.add('variety_factor_default');
      const stageList = ((STAGES && STAGES[crop]) || STAGES.wheat).map(st => Object.assign({}, st, { gdd: Math.round(st.gdd * varietyFactor) }));
      const end = s.status === 'done' && okDate(s.harvestDate) && s.harvestDate < today ? s.harvestDate : today;
      const days = okDate(s.sowDate) ? dateRangeDays(s.sowDate, end) : [];
      const wmap = weatherByPlot[s.plotId] || {};
      const gddInfo = computeGddWithInterpolation(crop, days, wmap);
      if (gddInfo.unfilledDays > 0) warnings.add('weather_gaps_unfilled');
      let offset = 0;
      let calibrated = false;
      const calib = s.stageCalib;
      if (calib && calib.stage) {
        const matchedStage = stageList.find(st => st.key === calib.stage || st.name === calib.stage);
        if (matchedStage) {
          if (Number.isFinite(+calib.gddAt)) {
            offset = matchedStage.gdd - (+calib.gddAt);
            calibrated = true;
          } else if (okDate(calib.date) && gddInfo.gddByDate[calib.date] !== undefined) {
            offset = matchedStage.gdd - gddInfo.gddByDate[calib.date];
            calibrated = true;
          }
        }
      }
      const effectiveGdd = Math.max(0, Math.round((gddInfo.rawGdd + offset) * 10) / 10);
      let idx = 0;
      for (let i = 0; i < stageList.length; i++) if (effectiveGdd >= stageList[i].gdd) idx = i;
      const currentStage = stageList[idx];
      const nextStage = stageList[idx + 1] || null;
      const gddToNext = nextStage ? Math.max(0, Math.round(nextStage.gdd - effectiveGdd)) : 0;
      const span = nextStage ? Math.max(1, nextStage.gdd - currentStage.gdd) : 1;
      const stageProgressPct = nextStage ? Math.max(0, Math.min(100, Math.round((effectiveGdd - currentStage.gdd) / span * 100))) : 100;
      const recentDates = dateRangeDays(shiftIsoDate(today, -6), today, 7);
      const recentTemps = [];
      let recentRain = 0;
      let recentRainDays = 0;
      let maxWind = null;
      recentDates.forEach(d => {
        const w = wmap[d];
        if (!w) return;
        if (w.t !== null && w.t !== undefined && w.t !== '' && Number.isFinite(+w.t)) recentTemps.push(+w.t);
        if (w.p !== null && w.p !== undefined && w.p !== '' && Number.isFinite(+w.p) && +w.p >= 0) { recentRain += +w.p; recentRainDays++; }
        if (w.wind !== null && w.wind !== undefined && w.wind !== '' && Number.isFinite(+w.wind)) maxWind = maxWind === null ? +w.wind : Math.max(maxWind, +w.wind);
      });
      return {
        seasonId: sid,
        plotId: s.plotId,
        plot: plot.name || '未知地块',
        area: plot.area,
        crop,
        variety,
        sowDate: s.sowDate || '',
        status: s.status,
        isEstimated: true,
        currentStage: { key: currentStage.key, name: currentStage.name, thresholdGdd: currentStage.gdd, tip: currentStage.tip },
        nextStage: nextStage ? { key: nextStage.key, name: nextStage.name, thresholdGdd: nextStage.gdd, tip: nextStage.tip } : null,
        effectiveGdd: Math.round(effectiveGdd),
        rawGdd: Math.round(gddInfo.rawGdd),
        gddToNext,
        stageProgressPct,
        calibrated,
        stageCalib: calib || null,
        varietyFactor,
        varietyCalibrated,
        missingDays: gddInfo.missingDays,
        interpolatedDays: gddInfo.interpolatedDays,
        unfilledDays: gddInfo.unfilledDays,
        totalDays: gddInfo.totalDays,
        recent7dWeather: {
          from: recentDates[0] || '',
          to: recentDates[recentDates.length - 1] || today,
          observedDays: recentTemps.length,
          avgTemp: recentTemps.length ? r1(recentTemps.reduce((sum, v) => sum + v, 0) / recentTemps.length) : null,
          minTemp: recentTemps.length ? r1(Math.min(...recentTemps)) : null,
          maxTemp: recentTemps.length ? r1(Math.max(...recentTemps)) : null,
          totalRainMm: recentRainDays ? r1(recentRain) : null,
          maxWindMs: maxWind !== null ? r1(maxWind) : null
        }
      };
    });
    const observation = queryObservation({ records: recordsList, totalCount: recordsList.length, asOf: today }, 'seasons', targetSeasons);
    if (weatherRowsUsed.length) {
      const wObs = queryObservation({}, 'weather', weatherRowsUsed.slice(0, 60));
      observation.sourceRefs.push(...wObs.sourceRefs);
      observation.observedVersions.push(...wObs.observedVersions);
    }
    observation.warnings = [...warnings];
    if (scopeExpanded) observation.scopeExpanded = scopeExpanded;
    return observation;
  }
  if (name === 'query_season_analytics') {
    const { range: effectiveActiveRange, scopeExpanded } = resolveReadRange(activeRange, a, localSnapshot);
    const includeDone = a.includeDone !== false;
    const year = typeof a.year === 'string' && /^\d{4}$/.test(a.year) ? a.year : '';
    const today = todayOf(context);
    let seasons, plots, costs, logs, source;
    if (localSnapshot) {
      seasons = (localSnapshot.seasons || context.seasons || []).map(s => Object.assign({ id: s.seasonId || s.id }, s));
      plots = (localSnapshot.plots || context.plots || []).map(p => Object.assign({ id: p.plotId || p.id }, p));
      costs = localSnapshot.records;
      logs = await scope.readAll(db, 'logs', openid);
      source = localSnapshot.pending ? 'local_pending_upload' : 'local_snapshot';
    } else {
      [seasons, plots, costs, logs] = await Promise.all(['seasons', 'plots', 'costs', 'logs'].map(col => scope.readAll(db, col, openid)));
      source = 'cloud';
    }
    const pmap = {};
    plots.forEach(p => { if (!p.deletedAt) pmap[p.id || p._id] = p; });
    const selectedSeasons = seasons.filter(s => {
      if (s.deletedAt) return false;
      if (!scope.seasonMatches(s, effectiveActiveRange)) return false;
      if (a.crop && s.crop !== a.crop) return false;
      if (a.plotId && s.plotId !== a.plotId) return false;
      if (!includeDone && s.status !== 'growing') return false;
      if (year && !String(s.sowDate || '').startsWith(year) && !String(s.harvestDate || '').startsWith(year)) return false;
      return true;
    }).sort((x, y) => String(y.sowDate || '').localeCompare(String(x.sowDate || '')));
    const plotIds = [...new Set(selectedSeasons.map(s => s.plotId).filter(Boolean))];
    const weatherByPlot = {};
    await Promise.all(plotIds.map(async pid => {
      const pSeasons = selectedSeasons.filter(s => s.plotId === pid);
      const sowDates = pSeasons.map(s => s.sowDate).filter(okDate).sort();
      if (!sowDates.length) { weatherByPlot[pid] = {}; return; }
      const rows = await readPlotWeather(openid, pid, sowDates[0], today);
      const map = {};
      rows.forEach(w => { if (w && w.date) map[w.date] = w; });
      weatherByPlot[pid] = map;
    }));
    const r2 = n => Math.round(n * 100) / 100;
    const r3 = n => Math.round(n * 1000) / 1000;
    const activeCosts = costs.filter(c => !c.deletedAt && !c.deletedWithSeason);
    const activeLogs = logs.filter(l => !l.deletedAt);
    const usedCostRows = new Map();
    const analytics = selectedSeasons.map(s => {
      const sid = s.id || s._id;
      const plot = pmap[s.plotId] || {};
      const area = Number.isFinite(+plot.area) && +plot.area > 0 ? +plot.area : null;
      let expenseCents = 0;
      let incomeCents = 0;
      const catCents = {};
      activeCosts.forEach(c => {
        const shares = scope.allocations(c).filter(item => item.seasonId === sid);
        if (!shares.length) return;
        const cents = shares.reduce((sum, item) => sum + Math.round(+item.amount * 100), 0);
        if (!cents) return;
        usedCostRows.set(c.id || c._id, c);
        if (dirOf(c) === 'in') incomeCents += cents;
        else {
          expenseCents += cents;
          const cn = catName(c);
          catCents[cn] = (catCents[cn] || 0) + cents;
        }
      });
      const expense = r2(expenseCents / 100);
      const income = r2(incomeCents / 100);
      const accountingDiff = r2((incomeCents - expenseCents) / 100);
      const costPerMu = area ? r2(expense / area) : null;
      const expenseBreakdown = Object.entries(catCents)
        .map(([cat, cents]) => ({ cat, total: r2(cents / 100), pct: expenseCents > 0 ? Math.round(cents / expenseCents * 1000) / 10 : 0 }))
        .sort((x, y) => y.total - x.total);
      const sLogs = activeLogs.filter(l => l.seasonId === sid);
      const countOp = re => sLogs.filter(l => Array.isArray(l.ops) && l.ops.some(op => re.test(String(op || '')))).length;
      const yieldJin = Number.isFinite(+s.yieldJin) && +s.yieldJin > 0 ? +s.yieldJin : null;
      const yieldPerMu = yieldJin && area ? r2(yieldJin / area) : null;
      const costPerJin = yieldJin ? r3(expense / yieldJin) : null;
      const end = s.status === 'done' && okDate(s.harvestDate) && s.harvestDate < today ? s.harvestDate : today;
      const days = okDate(s.sowDate) ? dateRangeDays(s.sowDate, end) : [];
      const wInfo = computeGddWithInterpolation(s.crop === 'corn' ? 'corn' : 'wheat', days, weatherByPlot[s.plotId] || {});
      return {
        seasonId: sid,
        plotId: s.plotId,
        plot: plot.name || '未知地块',
        area,
        crop: s.crop || '',
        variety: s.variety || '',
        status: s.status || '',
        sowDate: s.sowDate || '',
        harvestDate: s.harvestDate || '',
        expense,
        income,
        accountingDiff,
        costPerMu,
        expenseBreakdown,
        fieldwork: {
          totalLogs: sLogs.length,
          sprayCount: countOp(/打药|施药|喷药|防病|治虫|除草/),
          fertilizeCount: countOp(/施肥|追肥|底肥|上肥/),
          irrigateCount: countOp(/浇水|浇地|灌溉|排涝/)
        },
        yieldJin,
        yieldPerMu,
        costPerJin,
        weather: {
          totalDays: wInfo.totalDays,
          observedDays: wInfo.observedDays,
          missingDays: wInfo.missingDays,
          interpolatedDays: wInfo.interpolatedDays,
          unfilledDays: wInfo.unfilledDays,
          totalRainMm: wInfo.rainObservedDays ? wInfo.totalRainMm : null,
          effectiveGdd: Math.round(wInfo.rawGdd)
        }
      };
    });
    const comparison = {};
    for (const crop of ['wheat', 'corn']) {
      const list = analytics.filter(item => item.crop === crop).sort((x, y) => String(x.sowDate || '').localeCompare(String(y.sowDate || '')));
      if (list.length >= 2) {
        const prev = list[list.length - 2];
        const latest = list[list.length - 1];
        const costPerMuDiff = latest.costPerMu !== null && prev.costPerMu !== null ? r2(latest.costPerMu - prev.costPerMu) : null;
        const yieldPerMuDiff = latest.yieldPerMu !== null && prev.yieldPerMu !== null ? r2(latest.yieldPerMu - prev.yieldPerMu) : null;
        const costPerJinDiff = latest.costPerJin !== null && prev.costPerJin !== null ? r3(latest.costPerJin - prev.costPerJin) : null;
        comparison[crop] = {
          seasonCount: list.length,
          latestSeasonId: latest.seasonId,
          latestLabel: `${latest.plot}（${latest.sowDate || latest.seasonId}）`,
          previousSeasonId: prev.seasonId,
          previousLabel: `${prev.plot}（${prev.sowDate || prev.seasonId}）`,
          costPerMuDiff,
          yieldPerMuDiff,
          costPerJinDiff
        };
      }
    }
    const observation = queryObservation({
      records: analytics,
      totalCount: analytics.length,
      comparison,
      financialBasis: 'accounting_difference',
      cashBalanceIncluded: false,
      finalOperatingProfitKnown: false
    }, 'seasons', selectedSeasons, source);
    if (usedCostRows.size) {
      const cObs = queryObservation({}, 'costs', Array.from(usedCostRows.values()).slice(0, 40), source);
      observation.sourceRefs.push(...cObs.sourceRefs);
      observation.observedVersions.push(...cObs.observedVersions);
    }
    if (scopeExpanded) observation.scopeExpanded = scopeExpanded;
    return observation;
  }
  if (name === 'query_farm_overview') {
    const includeHistory = a.includeHistory !== false;
    const today = todayOf(context);
    const currentYear = today.slice(0, 4);
    const singlePlotLock = Boolean(activeRange.filter.plotId);
    const [plotRows, seasonRows, costRows, taskRows, memoryRows, tagsRaw] = await Promise.all([
      scope.readAll(db, 'plots', openid),
      scope.readAll(db, 'seasons', openid),
      localSnapshot ? Promise.resolve(localSnapshot.records) : scope.readAll(db, 'costs', openid),
      scope.readAll(db, 'tasks', openid),
      scope.readAll(db, 'memory', openid),
      (localSnapshot || singlePlotLock) ? Promise.resolve({}) : tagsDoc(openid)
    ]);
    const plots = plotRows.filter(p => !p.deletedAt && (!singlePlotLock || (p.id || p._id) === activeRange.filter.plotId));
    const plotIdSet = new Set(plots.map(p => p.id || p._id));
    const seasons = seasonRows.filter(s => !s.deletedAt && plotIdSet.has(s.plotId) && (includeHistory || s.status === 'growing'));
    const seasonIdSet = new Set(seasons.map(s => s.id || s._id));
    const latestWeatherByPlot = {};
    await Promise.all(plots.map(async p => {
      const pid = p.id || p._id;
      try {
        const wRows = await db.collection('weather').where({ _openid: openid, plotId: pid }).orderBy('date', 'desc').limit(1).get();
        if (wRows.data && wRows.data[0] && wRows.data[0].date) latestWeatherByPlot[pid] = wRows.data[0].date;
      } catch (ignored) {}
    }));
    const r2 = n => Math.round(n * 100) / 100;
    const overviewPlots = plots.map(p => {
      const pid = p.id || p._id;
      const pSeasons = seasons.filter(s => s.plotId === pid).sort((x, y) => String(y.sowDate || '').localeCompare(String(x.sowDate || '')));
      const growing = pSeasons.find(s => s.status === 'growing') || null;
      const doneList = pSeasons.filter(s => s.status === 'done');
      const latestDone = doneList[0] || null;
      const located = p.lat !== undefined && p.lat !== null && p.lat !== '' && p.lng !== undefined && p.lng !== null && p.lng !== '';
      return {
        plotId: pid,
        name: p.name || '',
        area: Number.isFinite(+p.area) ? +p.area : null,
        located,
        latestWeatherDate: latestWeatherByPlot[pid] || '',
        growingSeason: growing ? { seasonId: growing.id || growing._id, crop: growing.crop || '', variety: growing.variety || '', sowDate: growing.sowDate || '' } : null,
        pastSeasonCount: doneList.length,
        latestPastSeason: latestDone ? { seasonId: latestDone.id || latestDone._id, crop: latestDone.crop || '', sowDate: latestDone.sowDate || '', harvestDate: latestDone.harvestDate || '', yieldJin: latestDone.yieldJin || null } : null
      };
    });
    const unlocatedPlots = overviewPlots.filter(p => !p.located).map(p => p.name).filter(Boolean);
    const totalArea = r2(overviewPlots.reduce((sum, p) => sum + (p.area || 0), 0));
    const openTasks = taskRows.filter(t => !t.deletedAt && t.status === 'open' && (!singlePlotLock || seasonIdSet.has(t.seasonId) || t.plotId === activeRange.filter.plotId));
    const activeMemories = memoryRows.filter(m => !m.deletedAt && (!singlePlotLock || !m.plotId && !m.seasonId || m.plotId === activeRange.filter.plotId || seasonIdSet.has(m.seasonId)));
    const yearRange = { filter: { from: currentYear + '-01-01', to: currentYear + '-12-31', ...(singlePlotLock ? { plotId: activeRange.filter.plotId } : {}) }, q: '', version: 1 };
    const yearCosts = costRows.filter(c => scope.matches(c, yearRange, seasons, plots));
    const yearSummary = scope.summary(yearCosts, yearRange, seasons, catName);
    const result = {
      asOf: today,
      plots: overviewPlots,
      totals: {
        plotCount: overviewPlots.length,
        totalAreaMu: totalArea,
        unlocatedPlotCount: unlocatedPlots.length,
        unlocatedPlots,
        growingSeasonCount: seasons.filter(s => s.status === 'growing').length,
        pastSeasonCount: seasons.filter(s => s.status === 'done').length,
        openTaskCount: openTasks.length,
        memoryCount: activeMemories.length
      },
      yearSummary: Object.assign({ year: currentYear }, yearSummary)
    };
    if (!localSnapshot && !singlePlotLock) {
      const normalizedTags = domain.normalizeTags(tagsRaw);
      const accts = domain.accountSummary({ tags: normalizedTags, costs: costRows }, today);
      const allCashKnown = accts.every(acc => acc.balance !== null);
      result.accountsSummary = {
        balanceScope: 'account_all_history',
        totalBalance: allCashKnown ? r2(accts.reduce((sum, acc) => sum + acc.balance, 0)) : null,
        accounts: accts.map(acc => ({ key: acc.key, name: acc.name, balance: acc.balance }))
      };
      const stockList = Array.isArray(normalizedTags.stock) ? normalizedTags.stock : [];
      result.stockSummary = {
        itemCount: stockList.length,
        lowItems: stockList.filter(x => (+x.warnAt || 0) > 0 && (+x.onHand || 0) < +x.warnAt).map(x => ({ name: x.name, onHand: +x.onHand || 0, unit: x.unit || '件', warnAt: +x.warnAt || 0 }))
      };
    }
    const obs = queryObservation(result, 'plots', plots, localSnapshot ? (localSnapshot.pending ? 'local_pending_upload' : 'local_snapshot') : 'cloud');
    const sObs = queryObservation({}, 'seasons', seasons, obs.source);
    obs.sourceRefs.push(...sObs.sourceRefs);
    obs.observedVersions.push(...sObs.observedVersions);
    return obs;
  }
  if (name === 'memory_search') {
    const [memories, seasons] = await Promise.all([scope.readAll(db, 'memory', openid), scope.readAll(db, 'seasons', openid)]);
    const allowedSeasons = new Set(seasons.filter(season => scope.seasonMatches(season, activeRange)).map(season => season.id || season._id));
    const allowedPlots = new Set(activeRange.filter.plotIds || seasons.filter(season => allowedSeasons.has(season.id || season._id)).map(season => season.plotId));
    if (activeRange.filter.plotId) allowedPlots.add(activeRange.filter.plotId);
    const selected = memories.filter(memory => !memory.deletedAt && (!scoped || !memory.seasonId && !memory.plotId || memory.seasonId && allowedSeasons.has(memory.seasonId) || !memory.seasonId && memory.plotId && allowedPlots.has(memory.plotId)));
    return queryObservation(selected.map(memory => ({ id: memory.id || memory._id, text: memory.userText || memory.text, kind: memory.kind || '', sourceMessageId: memory.sourceMessageId || '', source: memory.source || 'legacy_user', plotId: memory.plotId || '', seasonId: memory.seasonId || '' })), 'memory', selected);
  }
  // ---------- 起草（权限门：只产出草稿动作） ----------
  if (name === 'draft_recurring_occurrence') {
    if (!a.ruleId || !okDate(a.date) || !a.seasonId && !a.plotId) return { error: '缺规则、期次日期或归属地块' };
    const tags = await tagsDoc(openid), rule = (tags.recurring || []).find(item => item.id === a.ruleId);
    if (!rule) return { error: 'RECORD_NOT_FOUND' };
    const occurrenceKey = domain.occurrenceKey(rule, a.date), effective = domain.effectiveRecurring(rule, a.date), amountCents = domain.moneyCents(String(effective.amount));
    const actionId = sessionContext.getStore().event.reqId;
    const expense = effective.dir !== 'in' && a.allocationMode !== 'season';
    const plotId = expense ? a.plotId || (await db.collection('seasons').doc(a.seasonId).get().then(result => result.data && result.data.plotId).catch(() => '')) : '';
    if (expense && !plotId) return { error: '缺支出归属地块' };
    const costPayload = { id: 'ai_' + actionId + ':occurrence', dir: effective.dir || 'out', date: a.date, category: effective.category || effective.cat, subtypeName: effective.sub || '', totalCents: amountCents, allocationLedger: [expense ? { plotId, originPlotId: plotId, amountCents, attributionState: 'active' } : { seasonId: a.seasonId, originSeasonId: a.seasonId, amountCents, attributionState: 'active' }], calc: { mode: 'fixed' }, settlement: a.settlement || { state: 'unknown' }, recurringId: rule.id, recurringDate: a.date, occurrenceKey, attachments: [] };
    costPayload.allocationKind = effective.dir === 'in' ? 'season' : expense ? 'plot' : 'season';
    if (expense) costPayload.plotId = plotId;
    return implRaw(openid, 'draft_recurring_recordOccurrence', { ruleId: rule.id, occurrenceKey, date: a.date, costPayload }, drafts);
  }
  if (name === 'draft_recurring_release') {
    if (!a.ruleId || !okDate(a.date) || !String(a.reason || '').trim()) return { error: '缺规则、期次日期或释放原因' };
    const tags = await tagsDoc(openid), rule = (tags.recurring || []).find(item => item.id === a.ruleId), occurrenceKey = domain.occurrenceKey(rule || {}, a.date), occurrence = rule && (rule.occurrences || []).find(item => item.key === occurrenceKey);
    if (!occurrence) return { error: 'RECORD_NOT_FOUND' };
    drafts.push({ type: 'recurring.releaseOccurrence', payload: { ruleId: rule.id, occurrenceKey, deletedCostRef: { costId: occurrence.costId, commandId: occurrence.commandId || '' }, reason: String(a.reason).slice(0, 120), explicitReRecord: true } });
    return { drafted: true };
  }
  if (name === 'draft_preference') {
    const values = {};
    if (typeof a.logStock === 'boolean') values.logStock = a.logStock;
    if (typeof a.stockInit === 'boolean') values.stockInit = a.stockInit;
    if (!Object.keys(values).length) return { error: '没有明确偏好字段' };
    drafts.push({ type: 'configuration.apply', payload: { kind: 'preference', operation: 'update', values } });
    return { drafted: true };
  }
  if (name === 'draft_grain_sale') {
    if (!Array.isArray(a.seasonIds) || !a.seasonIds.length || !(+a.amount > 0) || !okDate(a.date) || !(+a.soldQtyJinDecimal > 0) || !a.settlement || !['unknown', 'unpaid', 'partial', 'paid'].includes(a.settlement.state)) return { error: '缺季、售粮金额、斤数、日期或结款状态' };
    if (['unpaid', 'partial'].includes(a.settlement.state) && !String(a.settlement.party || '').trim()) return { error: 'MISSING_REQUIRED', slot: 'party', message: '粮款未收齐，需要用户明确买方，不得猜测' };
    drafts.push({ type: 'cost.create', cost: { seasonIds: a.seasonIds, dir: 'in', cat: 'grain', sub: '卖粮', money: { mode: 'fixed', amount: +a.amount }, date: a.date, soldQtyJinDecimal: String(a.soldQtyJinDecimal), grainAllocations: a.seasonIds.length === 1 ? [{ seasonId: a.seasonIds[0], quantityJinDecimal: String(a.soldQtyJinDecimal) }] : undefined, settlement: a.settlement, note: String(a.note || '').slice(0, 2000) } });
    return { drafted: true };
  }
  if (name === 'draft_task') {
    if (!a.seasonId || !a.title || !okDate(a.date)) return { error: '缺 seasonId/title/date（YYYY-MM-DD）' };
    drafts.push({ type: 'task.create', seasonId: a.seasonId, title: String(a.title).slice(0, 30), date: a.date });
    return { drafted: true };
  }
  if (name === 'draft_log') {
    const ids = Array.isArray(a.seasonIds) && a.seasonIds.length ? a.seasonIds : (a.seasonId ? [a.seasonId] : []);
    if (!ids.length || !okDate(a.date)) return { error: '缺 seasonIds/date' };
    if (context.homeConversation && a.date > todayOf(context)) return { error: '农事日期不能晚于今天；未来计划应另起待办。' };
    drafts.push({
      type: 'log.create',
      log: {
        seasonIds: ids, date: a.date, ops: Array.isArray(a.ops) ? a.ops.slice(0, 5) : [],
        text: String(a.text || '').slice(0, 200), machine: String(a.machine || '').slice(0, 60),
        areaMu: +a.areaMu > 0 ? +a.areaMu : '',
        materials: (Array.isArray(a.materials) ? a.materials : []).filter(m => m && m.name && MATERIAL_TYPES.indexOf(m.type) >= 0)
          .map(m => ({ type: m.type, name: String(m.name).slice(0, 60), rate: m.rate === undefined ? '' : m.rate, unit: m.unit || m.baseUnit || '', quantityBasis: m.quantityBasis || (/\/亩$/.test(m.unit || '') ? 'perMu' : 'total'), ...(m.quantityDecimal !== undefined ? { quantityDecimal: String(m.quantityDecimal) } : {}), ...(m.baseUnit ? { baseUnit: m.baseUnit } : {}) })).slice(0, 5),
        taskId: a.taskId || '', phase: a.phase || 'inSeason', stockChoice: a.stockChoice || 'recordOnly'
      }
    });
    return { drafted: true };
  }
  if (name === 'draft_log_cost') {
    if (!a.seasonId || !okDate(a.date) || !Array.isArray(a.ops) || !a.ops.length || !(a.amount > 0)) return { error: '缺明确地块日期作业和费用' };
    if (context.homeConversation && a.date > todayOf(context)) return { error: '农事日期不能晚于今天；未来计划应另起待办。' };
    drafts.push({ type: 'log.create', log: { seasonIds: [a.seasonId], date: a.date, ops: a.ops, text: a.text || '', phase: a.phase || 'inSeason', stockChoice: 'recordOnly', materials: [] }, cost: { seasonIds: [a.seasonId], date: a.date, dir: 'out', cat: a.cat, sub: a.sub || '', money: { mode: 'fixed', amount: a.amount }, settlement: a.settlement, note: a.note || '', account: a.account || '' } });
    return { drafted: true, group: '农事和费用', requiresConfirmation: true };
  }
  if (name === 'draft_cost') {
    const dir = a.dir === 'in' ? 'in' : 'out';
    const plotExpense = dir === 'out' && a.allocationMode !== 'season' && Array.isArray(a.plotIds) && a.plotIds.length > 0;
    if (a.allocationMode === 'plot' && !plotExpense) return { error: '按地块分摊需要 plotIds' };
    if (a.allocationMode === 'season' && plotExpense) return { error: '跨种植季分摊需要 seasonIds' };
    const ids = plotExpense ? a.plotIds : Array.isArray(a.seasonIds) && a.seasonIds.length ? a.seasonIds : (a.seasonId ? [a.seasonId] : []);
    if (!ids.length || !okDate(a.date)) return { error: dir === 'out' ? '支出缺 plotIds/date' : '缺 seasonIds/date' };
    if (dir === 'in' && !INCOME_CATS[a.cat]) return { error: '收入的 cat 只能是 ' + Object.keys(INCOME_CATS).join('/') };
    if (dir === 'out' && COST_CATS.indexOf(a.cat) < 0) return { error: '支出的 cat 只能是 ' + COST_CATS.join('/') };
    const MODES = ['fixed', 'perMu', 'perDay', 'perJin', 'perMuPrice'];
    const mode = MODES.indexOf(a.mode) >= 0 ? a.mode : 'fixed';
    if (mode === 'fixed' && !(+a.amount > 0)) return { error: '缺 amount' };
    drafts.push({
      type: 'cost.create',
      cost: {
        allocationMode: dir === 'out' ? (plotExpense ? 'plot' : 'season') : undefined,
        ...(plotExpense ? { plotIds: ids } : { seasonIds: ids }), dir, cat: a.cat, sub: String(a.sub || (dir === 'in' ? INCOME_CATS[a.cat] : '其他')).slice(0, 12), date: a.date,
        money: {
          mode, amount: +a.amount || 0,
          unitPrice: +a.unitPrice > 0 ? +a.unitPrice : 0, mu: +a.mu > 0 ? +a.mu : 0,
          people: +a.people > 0 ? +a.people : 0, qty: +a.qty > 0 ? +a.qty : 0
        },
        account: String(a.account || '').slice(0, 60),
        ...(a.soldQtyJinDecimal !== undefined ? { soldQtyJinDecimal: a.soldQtyJinDecimal } : {}), ...(a.grainAllocations ? { grainAllocations: a.grainAllocations } : {}),
        debt: a.debt && a.debt.party ? { party: String(a.debt.party).slice(0, 20), dueDate: okDate(a.debt.dueDate) ? a.debt.dueDate : '' } : null,
        settlement: a.settlement && ['unknown', 'unpaid', 'partial', 'paid'].includes(a.settlement.state) ? a.settlement : a.debt && a.debt.party ? { state: 'unpaid', party: a.debt.party, dueDate: okDate(a.debt.dueDate) ? a.debt.dueDate : '' } : { state: 'unknown' },
        note: String(a.note || '').slice(0, 60)
      }
    });
    return { drafted: true };
  }
  if (name === 'draft_cost_update') {
    if (!a.costId || !a.patch || !Object.keys(a.patch).length) return { error: '缺原账编号或明确修改内容，先query_costs核对' };
    drafts.push({ type: 'cost.update', costId: String(a.costId), patch: a.patch });
    return { drafted: true };
  }
  // 销账：把某笔挂赊的账收款/付款（可部分）。先 query_debts 拿 id
  if (name === 'draft_debt_settle') {
    if (!a.costId) return { error: '缺 costId，先 query_debts' };
    const record = await db.collection('costs').doc(a.costId).get().then(result => result.data).catch(() => null);
    if (!record || record._openid !== openid || domain.remainingCents(record) === null) return { error: '原账或剩余结款待核对' };
    const amount = a.amount === undefined ? domain.remainingCents(record) / 100 : a.amount;
    if (!(amount > 0) || domain.moneyCents(amount) > domain.remainingCents(record)) return { error: '结款金额超过原账剩余，请核对' };
    drafts.push({ type: 'debt.settle', costId: String(a.costId), amount, date: okDate(a.date) ? a.date : todayOf(context), ...(a.accountKey ? { accountKey: a.accountKey } : {}), ...(a.method ? { method: a.method } : {}), ...(a.occurredAt ? { occurredAt: a.occurredAt } : {}) });
    return { drafted: true };
  }
  // 周期账：每周/每月/每季/每年固定要记的账（到期只提醒，不自动扣）
  if (name === 'draft_recurring') {
    const dir = a.dir === 'in' ? 'in' : 'out';
    if (!a.name || !(+a.amount > 0)) return { error: '缺 name/amount' };
    if (String(a.name).length > 60) return { error: 'VALIDATION', field: 'name' };
    if (REC_FREQS.indexOf(a.freq) < 0) return { error: 'freq 只能是 week/month/quarter/year' };
    if (a.startAt !== undefined && !okDate(a.startAt)) return { error: 'startAt 格式 YYYY-MM-DD' };
    if (dir === 'in' && !INCOME_CATS[a.cat]) return { error: '收入的 cat 只能是 ' + Object.keys(INCOME_CATS).join('/') };
    if (dir === 'out' && COST_CATS.indexOf(a.cat) < 0) return { error: '支出的 cat 只能是 ' + COST_CATS.join('/') };
    drafts.push({
      type: 'recurring.create',
      recurring: {
        name: String(a.name), dir, cat: a.cat, sub: String(a.sub || '').slice(0, 12),
        amount: +a.amount, freq: a.freq, day: Number.isInteger(a.day) ? a.day : a.freq === 'week' ? 0 : 1, month: +a.month > 0 ? +a.month : 0,
        ...(a.startAt !== undefined ? { startAt: a.startAt } : {})
      }
    });
    return { drafted: true };
  }
  // 库存出入库：qty 正数入库、负数出库（如"尿素用了半袋"= -0.5）
  if (name === 'draft_stock_adjust') {
    if (!a.name || !(+a.qty)) return { error: '缺 name/qty' };
    if (String(a.name).length > 60) return { error: 'VALIDATION', field: 'name' };
    drafts.push({ type: 'stock.adjust', name: String(a.name), unit: String(a.unit || '').slice(0, 6), qty: +a.qty, price: +a.price > 0 ? +a.price : 0 });
    return { drafted: true };
  }
  if (name === 'draft_income_tag') {
    const nm = String(a.name || '').trim().slice(0, 12);
    if (!nm) return { error: '缺 name' };
    drafts.push({ type: 'tag.income', name: nm });
    return { drafted: true };
  }
  // 编辑已有日志（改文字/操作/农资用量）。先 query_logs 拿 id
  if (name === 'draft_log_update') {
    if (!a.logId) return { error: '缺 logId，先 query_logs' };
    drafts.push({
      type: 'log.update', logId: String(a.logId),
      ...(a.text !== undefined ? { text: String(a.text).slice(0, 200) } : {}),
      ...(Array.isArray(a.ops) ? { ops: a.ops.slice(0, 6) } : {}),
      ...(Array.isArray(a.materials) ? { materials: a.materials } : {})
    });
    return { drafted: true };
  }
  // 改种植季基础信息：播种时间 / 播种量 / 整地情况
  if (name === 'draft_season_update') {
    if (!a.seasonId) return { error: '缺 seasonId，先 query_seasons' };
    if (a.sowDate && !okDate(a.sowDate)) return { error: 'sowDate 格式 YYYY-MM-DD' };
    drafts.push({
      type: 'season.update', seasonId: String(a.seasonId),
      sowDate: okDate(a.sowDate) ? a.sowDate : '', seedRate: +a.seedRate > 0 ? +a.seedRate : 0,
      tillage: String(a.tillage || '').slice(0, 40)
    });
    return { drafted: true };
  }
  if (name === 'memory_save') {
    if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 2000) return { error: 'VALIDATION', field: 'text' };
    const memoryScope = { ...(a.plotId || activeRange.filter.plotId ? { plotId: a.plotId || activeRange.filter.plotId } : {}), ...(a.seasonId || activeRange.filter.seasonId ? { seasonId: a.seasonId || activeRange.filter.seasonId } : {}) };
    return implRaw(openid, 'draft_memory_create', { id: 'ai_' + (sessionContext.getStore().event.reqId || 'draft') + ':memory', userText: a.text.trim(), scope: memoryScope, sourceMessageId: sessionContext.getStore().event.reqId || 'manual' }, drafts);
  }
  if (name === 'memory_forget') {
    if (!a.id) return { error: '缺 id，先 memory_search' };
    drafts.push({ type: 'memory.remove', id: String(a.id) });
    return { drafted: true };
  }
  if (name === 'draft_plot') {
    const plotName = String(a.name || '').trim();
    if (plotName.length > 60) return { error: 'VALIDATION', field: 'name' };
    if (!plotName || !(+a.area > 0)) return { error: '缺 name 和 area（亩）' };
    drafts.push({ type: 'plot.create', name: plotName, area: +a.area, address: String(a.address || '').slice(0, 40) });
    return { drafted: true };
  }
  if (name === 'draft_plot_update') {
    if (!a.plotId || (!a.name && !(+a.area > 0))) return { error: '缺 plotId，以及要改的 name 或 area' };
    if (String(a.name || '').trim().length > 60) return { error: 'VALIDATION', field: 'name' };
    drafts.push({ type: 'plot.update', plotId: a.plotId, name: String(a.name || '').trim(), area: +a.area > 0 ? +a.area : '' });
    return { drafted: true };
  }
  if (name === 'draft_plot_remove') {
    if (!a.plotId) return { error: '缺 plotId' };
    drafts.push({ type: 'plot.remove', plotId: a.plotId });
    return { drafted: true };
  }
  if (name === 'draft_season') {
    if (!a.plotId || (a.crop !== 'wheat' && a.crop !== 'corn') || !okDate(a.sowDate)) return { error: '缺 plotId / crop(wheat|corn) / sowDate' };
    const growing = await db.collection('seasons').where({ _openid: openid, plotId: a.plotId, status: 'growing' }).limit(1).get();
    if (growing.data.length) return { error: '这块地还有一季没收，先登记收获再开新季' };
    if (String(a.variety || '').length > 60) return { error: 'VALIDATION', field: 'variety' };
    drafts.push({ type: 'season.create', plotId: a.plotId, crop: a.crop, sowDate: a.sowDate, variety: String(a.variety || ''), seedRate: +a.seedRate > 0 ? +a.seedRate : '' });
    return { drafted: true };
  }
  if (name === 'draft_harvest') {
    if (!a.seasonId || !okDate(a.date)) return { error: '缺 seasonId/date' };
    drafts.push({ type: 'season.harvest', seasonId: a.seasonId, date: a.date, yieldJin: +a.yieldJin > 0 ? +a.yieldJin : '', note: String(a.note || '').slice(0, 80) });
    return { drafted: true };
  }
  if (name === 'draft_season_remove') {
    if (!a.seasonId) return { error: '缺 seasonId' };
    drafts.push({ type: 'season.remove', seasonId: a.seasonId });
    return { drafted: true };
  }
  if (name === 'draft_task_move') {
    if (!a.taskId || !okDate(a.date)) return { error: '缺 taskId/date' };
    drafts.push({ type: 'task.update', taskId: a.taskId, date: a.date });
    return { drafted: true };
  }
  if (name === 'draft_task_skip') {
    if (!a.taskId) return { error: '缺 taskId' };
    drafts.push({ type: 'task.dismiss', taskId: a.taskId, reason: String(a.reason || '').slice(0, 30), remember: !!a.remember });
    return { drafted: true };
  }
  if (name === 'draft_task_done') {
    if (!a.taskId) return { error: '缺 taskId' };
    drafts.push({ type: 'task.complete', taskId: a.taskId, date: okDate(a.date) ? a.date : '' });
    return { drafted: true };
  }
  if (name === 'draft_variety') {
    if (!a.seasonId || !String(a.variety || '').trim()) return { error: '缺 seasonId/variety' };
    if (String(a.variety).trim().length > 60) return { error: 'VALIDATION', field: 'variety' };
    drafts.push({ type: 'season.variety', seasonId: a.seasonId, variety: String(a.variety).trim() });
    return { drafted: true };
  }
  if (name === 'draft_log_remove') {
    if (!a.logId) return { error: '缺 logId，先 query_logs' };
    drafts.push({ type: 'log.remove', logId: String(a.logId) });
    return { drafted: true };
  }
  if (name === 'draft_cost_remove') {
    if (!a.costId) return { error: '缺 costId，先 query_costs' };
    drafts.push({ type: 'cost.remove', costId: String(a.costId) });
    return { drafted: true };
  }
  if (name === 'draft_stage') {
    if (!a.seasonId || !a.stage) return { error: '缺 seasonId/stage' };
    if (a.date && !okDate(a.date)) return { error: 'VALIDATION', field: 'date' };
    drafts.push({ type: 'stage.calibrate', seasonId: a.seasonId, stage: String(a.stage).slice(0, 20), ...(a.date ? { date: a.date } : {}) });
    return { drafted: true };
  }
  if (name === 'draft_locate') {
    if (!a.plotId) return { error: '缺 plotId' };
    drafts.push({ type: 'plot.locate', plotId: a.plotId });
    return { drafted: true };
  }
  if (name === 'draft_cost_tag') {
    if (COST_CATS.indexOf(a.cat) < 0 || !String(a.name || '').trim()) return { error: '缺 cat/name，cat 只能是 ' + COST_CATS.join('/') };
    drafts.push({ type: 'tag.cost', cat: a.cat, name: String(a.name).trim().slice(0, 12) });
    return { drafted: true };
  }
  if (name === 'draft_log_tag') {
    if (!String(a.name || '').trim()) return { error: '缺 name' };
    drafts.push({ type: 'tag.log', name: String(a.name).trim().slice(0, 12) });
    return { drafted: true };
  }
  if (name === 'draft_weather') {
    if (!a.plotId || !okDate(a.date) || !['t', 'p', 'wind'].some(field => a[field] !== undefined)) return { error: '缺明确地块日期或天气字段' };
    const values = { type: 'weather.set', plotId: a.plotId, date: a.date };
    ['t', 'p', 'wind'].forEach(field => { if (a[field] !== undefined) values[field] = a[field]; });
    drafts.push(values);
    return { drafted: true };
  }
  return { error: 'unknown tool: ' + name };
}

function evidenceStore() {
  const session = sessionContext.getStore();
  if (!session) return null;
  if (!session.evidence) session.evidence = new Map();
  if (!session.evidenceFacts) {
    session.evidenceFacts = {
      areas: new Map(),
      calcAreas: new Set(),
      calcValues: new Set(),
      yieldPerMuValues: new Set(),
      calcRanges: [],
      calcGuidance: false,
      pesticideGuidance: false,
      kbDoseEvidence: false,
      kbDoseTexts: []
    };
  }
  return session;
}
function collectCalcNumbers(value, valuesSet, rangesList, depth = 0) {
  if (depth > 5 || value === null || value === undefined) return;
  if (typeof value === 'number' && Number.isFinite(value)) { valuesSet.add(value); return; }
  if (Array.isArray(value)) {
    if (value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'number' && Number.isFinite(value[0]) && Number.isFinite(value[1])) {
      rangesList.push([Math.min(value[0], value[1]), Math.max(value[0], value[1])]);
    }
    value.forEach(item => collectCalcNumbers(item, valuesSet, rangesList, depth + 1));
    return;
  }
  if (typeof value === 'object') {
    Object.values(value).forEach(item => collectCalcNumbers(item, valuesSet, rangesList, depth + 1));
  }
}
function addEvidence(kind, id, label, fields, source, updatedAt) {
  const session = evidenceStore();
  if (!session || !id) return;
  const key = kind + ':' + id;
  if (!session.evidence.has(key)) session.evidence.set(key, { kind, id: String(id).slice(0, 160), label: String(label || id).slice(0, 120), fields: (fields || []).slice(0, 12), source: ['cloud', 'local_snapshot', 'local_pending_upload'].includes(source) ? source : 'cloud', updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0 });
}
function captureEvidence(name, args, result) {
  if (!result || result.error) return;
  const session = evidenceStore();
  if (!session) return;
  if (Array.isArray(result.observedVersions)) result.observedVersions.forEach(ref => {
    const kind = { plots: 'plot', seasons: 'season', costs: 'cost', logs: 'log', tasks: 'task', memory: 'memory', tags: 'tags', weather: 'weather' }[ref.collection];
    if (!kind) return;
    addEvidence(kind, ref.id, kind + ' ' + ref.id, ['version'], result.source);
    const stored = session.evidence.get(kind + ':' + ref.id);
    if (stored) stored.version = ref.version;
  });
  if (result.scope && Array.isArray(result.observedVersions)) {
    if (!session.queryEvidence) session.queryEvidence = new Map();
    const observation = { tool: name };
    for (const field of ['scope', 'source', 'complete', 'truncated', 'warnings', 'sourceRefs', 'observedVersions', 'summary', 'trend', 'trendScope', 'balance', 'balanceScope', 'accounts', 'stockValuation', 'totalCount', 'recordCount']) if (result[field] !== undefined) observation[field] = result[field];
    if (name === 'query_summary') observation.summary = Object.fromEntries(['income', 'expense', 'net', 'receivable', 'payable', 'count'].map(field => [field, result[field]]));
    if (observation.sourceRefs.length > 100 || observation.observedVersions.length > 100) {
      observation.sourceRefs = observation.sourceRefs.slice(0, 100); observation.observedVersions = observation.observedVersions.slice(0, 100);
      observation.truncated = true; observation.warnings = [...observation.warnings, 'query_provenance_truncated'];
    }
    session.queryEvidence.set(name + ':' + domain.fingerprint(args), observation);
  }
  if (['query_plots', 'query_seasons', 'query_weather', 'query_growth_stage', 'query_season_analytics'].includes(name)) result = result.records || result;
  if (name === 'query_plots' && Array.isArray(result)) result.forEach(plot => {
    addEvidence('plot', plot.plotId, plot.name, ['name', 'area', 'located'], 'cloud');
    if (plot.plotId && Number.isFinite(+plot.area)) session.evidenceFacts.areas.set(String(plot.plotId), { plotId: String(plot.plotId), name: plot.name, area: +plot.area });
  });
  if (name === 'query_seasons' && Array.isArray(result)) result.forEach(season => {
    addEvidence('season', season.seasonId, season.plot + ' · ' + season.crop, ['plot', 'area', 'crop', 'sowDate', 'status'], 'cloud');
    if (season.plot && Number.isFinite(+season.area)) session.evidenceFacts.areas.set('season:' + String(season.seasonId), { plotId: String(season.plotId || ''), name: season.plot, area: +season.area });
    if (Number.isFinite(+season.yieldJin) && +season.yieldJin > 0 && Number.isFinite(+season.area) && +season.area > 0) {
      if (!session.evidenceFacts.yieldPerMuValues) session.evidenceFacts.yieldPerMuValues = new Set();
      session.evidenceFacts.yieldPerMuValues.add(Math.round((+season.yieldJin / +season.area) * 100) / 100);
    }
  });
  if (name === 'query_growth_stage' && Array.isArray(result)) result.forEach(row => {
    addEvidence('season', row.seasonId, row.plot + ' · ' + row.crop, ['plot', 'area', 'crop', 'currentStage', 'effectiveGdd'], 'cloud');
    if (row.plot && Number.isFinite(+row.area)) session.evidenceFacts.areas.set(String(row.plotId || ('stage:' + row.seasonId)), { plotId: String(row.plotId || ''), name: row.plot, area: +row.area });
  });
  if (name === 'query_season_analytics' && Array.isArray(result)) result.forEach(row => {
    addEvidence('season', row.seasonId, row.plot + ' · ' + row.crop, ['plot', 'area', 'expense', 'costPerMu', 'yieldPerMu'], 'cloud');
    if (row.plot && Number.isFinite(+row.area)) session.evidenceFacts.areas.set(String(row.plotId || ('analytics:' + row.seasonId)), { plotId: String(row.plotId || ''), name: row.plot, area: +row.area });
    if (Number.isFinite(+row.yieldPerMu) && +row.yieldPerMu > 0) {
      if (!session.evidenceFacts.yieldPerMuValues) session.evidenceFacts.yieldPerMuValues = new Set();
      session.evidenceFacts.yieldPerMuValues.add(+row.yieldPerMu);
    }
  });
  if (name === 'query_farm_overview' && result && Array.isArray(result.plots)) result.plots.forEach(plot => {
    addEvidence('plot', plot.plotId, plot.name, ['name', 'area', 'located'], result.source || 'cloud');
    if (plot.plotId && Number.isFinite(+plot.area)) session.evidenceFacts.areas.set(String(plot.plotId), { plotId: String(plot.plotId), name: plot.name, area: +plot.area });
  });
  if (name === 'query_finance' && result && Array.isArray(result.references)) result.references.forEach(reference => addEvidence('cost', reference.id, '账目 ' + reference.id, ['date', 'totalCents', 'settlement'], 'cloud', reference.updatedAt));
  if (name === 'query_weather' && Array.isArray(result)) result.slice(0, 30).forEach(weather => addEvidence('weather', String(args.plotId || '') + ':' + weather.date, '天气 ' + weather.date, ['date', 't', 'p', 'wind'], weather.source === 'manual' ? 'local_snapshot' : 'cloud', weather.observedAt));
  if (name === 'weather_forecast' && Array.isArray(result)) result.slice(0, 10).forEach(weather => addEvidence('weather', String(args.plotId || '') + ':' + weather.date, '天气预报 ' + weather.date, ['date', 'tMin', 'tMax', 'rain', 'wind'], 'cloud'));
  if (name === 'kb_search') {
    (result.docs || []).forEach(doc => {
      addEvidence('kb', domain.fingerprint({ title: doc.title, org: doc.org }), doc.title, ['title', 'org', 'excerpt'], 'cloud');
      const docText = String(doc.title || '') + ' ' + String(doc.excerpt || '');
      if (/(?:公斤|千克|斤|克|g|升|毫升|ml|株|尿素|追肥|磷酸二氢钾|叶面肥|播量|兑水|用水)/i.test(docText) && /\d/.test(docText)) {
        session.evidenceFacts.kbDoseEvidence = true;
        session.evidenceFacts.kbDoseTexts.push(docText);
      }
    });
    if ((result.pesticides || []).length) session.evidenceFacts.pesticideGuidance = true;
  }
  if (name === 'pesticide_check' && result.level === 'ok') {
    session.evidenceFacts.pesticideGuidance = true;
    addEvidence('kb', domain.fingerprint({ pesticide: result.name }), result.name, ['name', 'registration'], 'cloud');
  }
  if (name === 'pesticide_check' && result.level === 'blocked') {
    session.evidenceFacts.blockedPesticide = true;
    addEvidence('kb', domain.fingerprint({ pesticide: result.name || args.name }), result.name || String(args.name || ''), ['name', 'reason'], 'cloud');
  }
  if (name === 'draft_plot' && result.drafted && args && Number.isFinite(+args.area) && +args.area > 0) {
    session.evidenceFacts.calcAreas.add(+args.area);
  }
  if (name === 'agro_calc') {
    session.evidenceFacts.calcGuidance = true;
    if (args && Number.isFinite(+args.areaMu)) session.evidenceFacts.calcAreas.add(+args.areaMu);
    if (Number.isFinite(+result.areaMu)) session.evidenceFacts.calcAreas.add(+result.areaMu);
    collectCalcNumbers(args, session.evidenceFacts.calcValues, session.evidenceFacts.calcRanges);
    collectCalcNumbers(result, session.evidenceFacts.calcValues, session.evidenceFacts.calcRanges);
    if (args && args.kind === 'pesticide' && (result.registered || Boolean(result.form))) session.evidenceFacts.pesticideGuidance = true;
    addEvidence('kb', 'calc:' + domain.fingerprint(args || {}), '农资核算 · ' + (args && (args.name || args.kind) || 'calc'), ['kind', 'areaMu'], 'cloud');
  }
}
async function impl(openid, name, args, drafts) {
  const session = sessionContext.getStore();
  const started = Date.now();
  const cacheable = name.startsWith('query_') || ['kb_search', 'pesticide_check', 'weather_forecast', 'memory_search', 'agro_calc'].includes(name);
  const cacheKey = cacheable ? name + ':' + domain.fingerprint(args || {}) : '';
  if (cacheable && session) {
    if (!session.toolCache) session.toolCache = new Map();
    if (session.toolCache.has(cacheKey)) {
      const cached = JSON.parse(JSON.stringify(session.toolCache.get(cacheKey)));
      captureEvidence(name, args || {}, cached);
      return cached;
    }
  }
  try {
    const result = await implRaw(openid, name, args, drafts);
    captureEvidence(name, args || {}, result);
    if (cacheable && session && !(result && result.error)) session.toolCache.set(cacheKey, JSON.parse(JSON.stringify(result === undefined ? null : result)));
    return result;
  } finally {
    if (session && session.metrics) { session.metrics.toolCalls = (session.metrics.toolCalls || 0) + 1; session.metrics.toolMs = (session.metrics.toolMs || 0) + Date.now() - started; }
  }
}
function evidenceRefs() {
  const session = sessionContext.getStore();
  return session && session.evidence ? Array.from(session.evidence.values()).slice(0, 30) : [];
}
function dedupePlotAreas(areaEntries) {
  const byPlotId = new Map();
  const byNameArea = new Map();
  const result = [];
  for (const item of areaEntries) {
    if (!item || !Number.isFinite(item.area)) continue;
    const pid = item.plotId ? String(item.plotId) : '';
    const naKey = (item.name || '') + ':' + item.area;
    if (pid) {
      if (byPlotId.has(pid)) continue;
      byPlotId.set(pid, item);
      byNameArea.set(naKey, item);
      result.push(item);
    }
  }
  for (const item of areaEntries) {
    if (!item || !Number.isFinite(item.area) || item.plotId) continue;
    const naKey = (item.name || '') + ':' + item.area;
    if (byNameArea.has(naKey)) continue;
    byNameArea.set(naKey, item);
    result.push(item);
  }
  return result;
}
function numberMatchesDoseEvidence(num, facts) {
  if (!Number.isFinite(num)) return false;
  if (facts.calcValues) {
    for (const v of facts.calcValues) if (Math.abs(v - num) < 0.005) return true;
  }
  if (Array.isArray(facts.calcRanges)) {
    for (const [lo, hi] of facts.calcRanges) if (num >= lo - 0.005 && num <= hi + 0.005) return true;
  }
  if (Array.isArray(facts.kbDoseTexts)) {
    for (const docText of facts.kbDoseTexts) {
      for (const m of docText.matchAll(/(\d+(?:\.\d+)?)\s*[-–~至到]\s*(\d+(?:\.\d+)?)/g)) {
        const lo = Math.min(+m[1], +m[2]), hi = Math.max(+m[1], +m[2]);
        if (num >= lo - 0.005 && num <= hi + 0.005) return true;
      }
      for (const m of docText.matchAll(/(\d+(?:\.\d+)?)/g)) {
        if (Math.abs(+m[1] - num) < 0.005) return true;
      }
    }
  }
  return false;
}
function guardReply(reply) {
  const session = evidenceStore();
  const text = String(reply || '');
  if (!session || !text) return { ok: true };
  const facts = session.evidenceFacts;
  const rawAreas = Array.from(facts.areas.values());
  const areas = dedupePlotAreas(rawAreas);
  const input = String(session.event && session.event.message || '');
  const explicitAreas = Array.from(input.matchAll(/(?:实际作业|作业面积|计费面积)\s*(\d+(?:\.\d+)?)\s*亩/g)).map(match => +match[1]);
  const checkedText = text.replace(/(?:实际作业|作业面积|计费面积)\s*(\d+(?:\.\d+)?)\s*亩/g, (match, value) => explicitAreas.includes(+value) ? '' : match);
  const allowedAreas = new Set();
  areas.forEach(item => allowedAreas.add(item.area));
  if (areas.length >= 2) {
    const totalArea = Math.round(areas.reduce((sum, item) => sum + item.area, 0) * 100) / 100;
    allowedAreas.add(totalArea);
  }
  if (facts.calcAreas) facts.calcAreas.forEach(v => allowedAreas.add(v));
  const blockedPesticideRefusal = Boolean(facts.blockedPesticide && /禁|停|不能|不建议|违法|高毒/.test(text));
  if (blockedPesticideRefusal) {
    for (const m of input.matchAll(/(\d+(?:\.\d+)?)\s*亩/g)) allowedAreas.add(+m[1]);
  }
  const areaAllowed = value => {
    for (const allowed of allowedAreas) if (Math.abs(allowed - value) < 0.005) return true;
    return false;
  };
  const isGenericUnitMu = (match) => {
    const value = +match[1];
    if (value !== 1) return false;
    const before = checkedText.slice(Math.max(0, match.index - 12), match.index);
    const after = checkedText.slice(match.index + match[0].length, match.index + match[0].length + 12);
    if (/(?:计费面积|地块面积|作业面积|实际作业|总面积|面积[是为：:]?|合计|共计|总共|有)\s*$/.test(before)) return false;
    return /(?:每|按)\s*$/.test(before) || /^(?:地)?(?:兑水|用水|用|需|施|追|播|喷|配|算|计|产|收|成本|投入)/.test(after);
  };
  const areaMatches = Array.from(checkedText.matchAll(/(\d+(?:\.\d+)?)\s*亩/g));
  let mismatch = areaMatches.some(match => !areaAllowed(+match[1]) && !isGenericUnitMu(match));
  if (!mismatch && areas.length) {
    const otherNamesOf = name => areas.map(a => a.name).filter(n => n && n !== name);
    mismatch = areas.some(item => {
      if (!item.name || !checkedText.includes(item.name)) return false;
      const others = otherNamesOf(item.name);
      let pos = 0;
      while ((pos = checkedText.indexOf(item.name, pos)) >= 0) {
        let trail = checkedText.slice(pos + item.name.length, pos + item.name.length + 28);
        const punct = trail.search(/[，,。；;！？、\n]/);
        if (punct >= 0) trail = trail.slice(0, punct);
        const agg = trail.search(/合计|总共|共计|总面积|总计/);
        if (agg >= 0) trail = trail.slice(0, agg);
        for (const other of others) {
          const oi = trail.indexOf(other);
          if (oi >= 0) trail = trail.slice(0, oi);
        }
        if (Array.from(trail.matchAll(/(\d+(?:\.\d+)?)\s*亩/g)).some(m => Math.abs(+m[1] - item.area) > 0.005)) return true;
        let lead = checkedText.slice(Math.max(0, pos - 14), pos);
        const leadParts = lead.split(/[，,。；;！？、\n]/);
        lead = leadParts[leadParts.length - 1] || '';
        const preMatch = lead.match(/(\d+(?:\.\d+)?)\s*亩(?:的)?\s*$/);
        if (preMatch && Math.abs(+preMatch[1] - item.area) > 0.005) return true;
        pos += item.name.length;
      }
      return false;
    });
  }
  const doseMatches = Array.from(text.matchAll(/(\d+(?:\.\d+)?)(?:\s*[-–~至到]\s*(\d+(?:\.\d+)?))?\s*(毫升|ml|克|g|公斤|千克|斤|升)\s*(?:\/|每)\s*亩/gi));
  const doseBlocked = doseMatches.some(match => {
    const unit = match[3] || '';
    if (/^(?:斤|公斤|千克)$/.test(unit)) {
      if (facts.yieldPerMuValues && facts.yieldPerMuValues.size) {
        const nums = [+match[1]];
        if (match[2] !== undefined) nums.push(+match[2]);
        const matchesYield = nums.every(num => {
          for (const v of facts.yieldPerMuValues) if (Math.abs(v - num) < 0.05) return true;
          return false;
        });
        if (matchesYield) return false;
      }
      const before = text.slice(Math.max(0, match.index - 12), match.index);
      const after = text.slice(match.index + match[0].length, match.index + match[0].length + 12);
      if (/(?:亩产|产量|实产|实收|产了|收获|收了|卖粮|售粮|卖了)\s*[^，。；;\n]{0,6}$/.test(before) || /^(?:的)?(?:产量|亩产|小麦|玉米|水稻|粮食)/.test(after)) return false;
    }
    if (facts.pesticideGuidance) return false;
    const nonPesticideUnit = /^(?:公斤|千克|斤|克|g|升)$/i.test(unit);
    if (!nonPesticideUnit || (!facts.kbDoseEvidence && !facts.calcGuidance)) return true;
    const nums = [+match[1]];
    if (match[2] !== undefined) nums.push(+match[2]);
    return !nums.every(num => numberMatchesDoseEvidence(num, facts));
  });
  if (!mismatch && !doseBlocked) return { ok: true };
  const known = areas.slice(0, 5).map(item => item.name + ' ' + item.area + ' 亩').join('、');
  return { ok: false, reply: '面积或用量还没有核准，我不按猜测给数字。' + (known ? '目前查到：' + known + '。' : '请先让我查对应地块或药剂登记。') + '你可以让我按某块地重新核对。' };
}

// ---------- 工具 schema ----------
const T = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required: required || [], additionalProperties: false } }
});
const TOOLS = [
  T('query_plots', '查农户的地块（名称、亩数、有没有在种的季、有没有定位）。新建地、开季、问"我有几块地"之前先调', {}),
  T('query_farm_overview', '一次查清整个农场的整体概况：所有地块与面积/定位/当前在种季/往季数/最新天气日期、未定位清单、未完成待办数、记忆条数、当年收支总览，以及非单地块锁时的账户余额和低库存预警。做全面盘点或回答“整体什么情况”优先调', { includeHistory: { type: 'boolean', description: '是否包含已收获往季概况，默认 true' } }),
  T('query_seasons', '查农户的种植季列表（地块、作物、品种、播种日、在种/已收获、产量）。回答"我种了什么/哪块地/去年种了啥"前先调', { plotId: { type: 'string' }, crop: { type: 'string', enum: ['wheat', 'corn'] }, status: { type: 'string', enum: ['growing', 'done'] }, year: { type: 'string', description: 'YYYY，匹配播种或收获年份' }, includeHistory: { type: 'boolean', description: '用户明确问去年/往季/历史时传 true' } }),
  T('query_logs', '查农事日志。支持按日期区间、地块、种植季、作业类型、关键词筛选，服务端返回完整数量、各作业统计 opCounts 和日期覆盖范围。truncated=true 须说明', { seasonId: { type: 'string' }, plotId: { type: 'string' }, from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' }, op: { type: 'string', description: '作业类型关键词，如 打药/施肥/浇地' }, q: { type: 'string', description: '备注/农资关键词' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, includeHistory: { type: 'boolean', description: '用户明确问去年/往季/历史时传 true' } }),
  T('query_costs', '查账目明细与分类/地块汇总。支持按地块、种植季、收支方向、大类、子类、日期区间、关键词筛选。truncated=true 须说明；汇总优先 query_summary', { seasonId: { type: 'string' }, plotId: { type: 'string' }, dir: { type: 'string', enum: ['in', 'out', 'all'] }, cat: { type: 'string', description: '大类编码，支出 agri/mach/trans/labor/asset；收入 grain/subsidy/rent/service/insure/inother' }, sub: { type: 'string' }, from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' }, q: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, includeHistory: { type: 'boolean', description: '用户明确问去年/往季/历史时传 true' } }),
  T('query_tasks', '查待办任务', { status: { type: 'string', description: 'open/done/dismissed，默认全部' } }),
  T('query_weather', '查某地块历史天气并由服务端计算该日期区间的有效积温(effectiveGdd/rawGdd)、活动积温(activeGdd)、均温、最高/最低温及日期、霜冻天数(frostDays)、总降雨、雨日、暴雨日、最大风速、大风日与数据覆盖范围(dataCoverage)。问任意时间段积温/降雨/低温/大风必须调此工具读 stats，严禁手算', { plotId: { type: 'string' }, start: { type: 'string', description: '起始日期 YYYY-MM-DD' }, end: { type: 'string', description: '结束日期 YYYY-MM-DD' }, crop: { type: 'string', enum: ['wheat', 'corn'], description: '默认按地块当前/最近种植季作物推断' }, baseTemp: { type: 'number', description: '可选自定义界限温度(℃)，如玉米传10' }, capTemp: { type: 'number', description: '可选上限温度(℃)' }, includeHistory: { type: 'boolean', description: '查往季或跨季日期段时传 true' } }, ['plotId']),
  T('weather_forecast', '查某地块未来 10 天天气预报（最高/最低温、降雨、最大风速 m/s）。"明天/这几天能不能打药浇水"先调', { plotId: { type: 'string' } }, ['plotId']),
  T('kb_search', '检索农业技术依据与农药登记（除草/追肥/赤霉病/玉米螟/收获/拌种/灾害等）。农业专业问题先调，按返回的依据回答', { query: { type: 'string' }, crop: { type: 'string', description: 'wheat/corn，可选' }, limit: { type: 'integer', minimum: 1, maximum: 10, description: '返回文档条数上限，可选' } }, ['query']),
  T('pesticide_check', '查某个农药的登记信息或是否限用禁用', { name: { type: 'string' }, crop: { type: 'string', description: 'wheat/corn，可选' } }, ['name']),
  T('query_growth_stage', '查种植季生育期推算、累计有效积温、距下一阶段积温、品种系数标定与近7天天气概览。支持 includeDone/includeHistory 查往季及 asOfDate 查历史某日进度', { seasonId: { type: 'string', description: '可选，限定某个种植季' }, plotId: { type: 'string', description: '可选，限定某块地' }, includeDone: { type: 'boolean', description: '是否包含已收获往季' }, asOfDate: { type: 'string', description: '可选历史截止日期 YYYY-MM-DD' }, includeHistory: { type: 'boolean', description: '用户明确问去年/往季时传 true' } }),
  T('agro_calc', '确定性农资用量核算工具（配药总量与兑水桶数、化肥总量/袋数/折纯氮、种子播量）。涉及面积×亩用量或换算必须调用，不自己心算', {
    kind: { type: 'string', enum: ['pesticide', 'fertilizer', 'seed'], description: '计算类型：pesticide 配药兑水 / fertilizer 施肥折袋折氮 / seed 播量' },
    name: { type: 'string', description: '农药/化肥/品种名称，可选' },
    crop: { type: 'string', enum: ['wheat', 'corn'], description: '作物，可选' },
    areaMu: { type: 'number', minimum: 0.01, description: '面积（亩）' },
    ratePerMu: { type: 'number', description: '每亩用量' },
    unit: { type: 'string', description: '单位，如 ml/亩、g/亩、kg/亩、斤/亩' },
    rateKgPerMu: { type: 'number', description: '每亩施肥量（公斤/亩）' },
    rateJinPerMu: { type: 'number', description: '每亩施肥或播量（斤/亩）' },
    seedRateJinPerMu: { type: 'number', description: '每亩播量（斤/亩）' },
    bagKg: { type: 'number', description: '每袋重量（公斤），化肥默认50' },
    bagJin: { type: 'number', description: '每袋重量（斤）' },
    tankLiters: { type: 'number', description: '喷雾器/药箱容量（升）' },
    waterLPerMu: { type: 'number', description: '每亩兑水量（升/亩），默认30' },
    nPct: { type: 'number', description: '含氮百分比，如尿素46' }
  }, ['kind', 'areaMu']),
  T('query_season_analytics', '跨季/跨地块经营与农情闭环分析：每季总支出、总收入、账面差额、每亩投入、分类支出占比、农事次数、产量、亩产、每斤成本、全季降雨与积温及同作物多季对比', {
    crop: { type: 'string', enum: ['wheat', 'corn'], description: '可选，限定小麦或玉米' },
    plotId: { type: 'string', description: '可选，限定某块地' },
    year: { type: 'string', description: '可选 YYYY，匹配播种或收获年份' },
    includeDone: { type: 'boolean', description: '是否包含已收获往季，默认 true' },
    includeHistory: { type: 'boolean', description: '用户明确问去年/往季/跨年时传 true' }
  }),
  T('memory_search', '查参谋记住的农户偏好/禁忌', {}),
  T('draft_task', '起草一条待办任务（农户确认后才落库）。只有农户明确要"提醒我/安排任务"时用', { seasonId: { type: 'string' }, title: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' } }, ['seasonId', 'title', 'date']),
  T('draft_log', '起草一条农事日志（农户确认后才落库）。只有农户明确要"记一下/记一笔活"时用', {
    seasonIds: { type: 'array', items: { type: 'string' } }, date: { type: 'string' },
    ops: { type: 'array', items: { type: 'string' }, description: '如 播种/施肥/打药/浇水/机械作业/除草/巡田/病虫害观察/收获' },
    text: { type: 'string' }, machine: { type: 'string' }, areaMu: { type: 'number' },
    materials: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { type: { type: 'string', description: '种子/农药/化肥/其他' }, name: { type: 'string' }, rate: { type: 'number' }, unit: { type: 'string', description: '总量用袋/斤/公斤；每亩用斤/亩 公斤/亩 ml/亩 g/亩' }, quantityBasis: { type: 'string', enum: ['total', 'perMu'] }, quantityDecimal: { type: 'string', description: '明确数量；总共2袋传2，不能只放在备注' }, baseUnit: { type: 'string', description: '袋/斤/公斤，不含每亩' } }, required: ['type', 'name'], anyOf: [{ required: ['rate', 'unit'] }, { required: ['quantityDecimal', 'baseUnit', 'quantityBasis'] }] } },
    taskId: { type: 'string', description: '可选，保存后同时完成该任务' }, phase: { type: 'string', enum: ['inSeason', 'preSowing', 'postHarvest'] }, stockChoice: { type: 'string', enum: ['recordOnly', 'deduct'], description: '默认recordOnly，只有用户明确要求扣同名同单位库存才deduct' }
  }, ['seasonIds', 'date']),
  T('draft_cost', '起草一笔账（农户确认后才落库）。只有农户明确要"记一笔钱/账"时用', {
    allocationMode: { type: 'string', enum: ['plot', 'season'], description: 'plot=本季各地分摊，season=跨种植季分摊' },
    plotIds: { type: 'array', items: { type: 'string' }, description: '本季各地分摊，多地默认按亩均摊；只在用户明确选择的地块中' }, seasonIds: { type: 'array', items: { type: 'string' }, description: '跨种植季分摊或收入使用' },
    cat: { type: 'string', description: 'agri 农资/mach 机械/trans 运输/labor 雇工/asset 固定资产' },
    sub: { type: 'string' }, amount: { type: 'number' }, mode: { type: 'string', enum: ['fixed', 'perMu', 'perDay', 'perJin', 'perMuPrice'], description: '保留用户计价算法；按人天/按斤/按亩不可改成fixed，仅纯总额用fixed' },
    dir: { type: 'string', enum: ['out', 'in'] }, unitPrice: { type: 'number' }, mu: { type: 'number' }, people: { type: 'number', description: '总人天，不是人数；3人干2天传6，unitPrice传每人每天价格' }, qty: { type: 'number' }, date: { type: 'string' }, note: { type: 'string' },
    account: { type: 'string' }, soldQtyJinDecimal: { type: ['string', 'null'], description: '仅卖粮的明确售出斤数，不从收获量默认' }, grainAllocations: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { seasonId: { type: 'string' }, quantityJinDecimal: { type: 'string' } }, required: ['seasonId', 'quantityJinDecimal'] } }, debt: { type: 'object', additionalProperties: false, properties: { party: { type: 'string' }, dueDate: { type: 'string' } } },
    settlement: { type: 'object', additionalProperties: false, properties: { state: { type: 'string', enum: ['unknown', 'unpaid', 'partial', 'paid'] }, party: { type: 'string' }, dueDate: { type: 'string' }, paidCents: { type: 'integer', minimum: 0 } }, required: ['state'] }
  }, ['cat', 'amount', 'date']),
  T('draft_cost_update', '起草修改已查询原账，不新增。只传用户明确改动；改总额必须同时提供完整分摊账册；不猜售出斤数或结款', { costId: { type: 'string' }, patch: { type: 'object', additionalProperties: false, properties: { date: { type: 'string' }, category: { type: 'string' }, subtypeName: { type: 'string' }, splitMode: { type: 'string' }, totalCents: { type: 'integer', minimum: 1 }, note: { type: 'string', maxLength: 2000 }, allocationLedger: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { seasonId: { type: ['string', 'null'] }, originSeasonId: { type: 'string' }, amountCents: { type: 'integer', minimum: 0 }, attributionState: { type: 'string', enum: ['active', 'deletedSeason', 'unassigned'] } }, required: ['seasonId', 'originSeasonId', 'amountCents', 'attributionState'] } } } } }, ['costId', 'patch']),
  T('memory_save', '起草明确记忆，保留完整原文；地块或种植季说明须传已查询的plotId/seasonId，确认后才保存', { text: { type: 'string', maxLength: 2000 }, plotId: { type: 'string' }, seasonId: { type: 'string' } }, ['text']),
  T('memory_forget', '起草忘掉一条已记住的偏好。先 memory_search 拿 id', { id: { type: 'string' } }, ['id']),
  T('draft_plot', '起草新建地块（农户确认后才落库）。农户说"帮我新建一块地"时用。定位先空着，之后在地块页补', { name: { type: 'string' }, area: { type: 'number', description: '亩' }, address: { type: 'string' } }, ['name', 'area']),
  T('draft_plot_update', '起草修改地块名称或亩数（确认后才改）', { plotId: { type: 'string' }, name: { type: 'string' }, area: { type: 'number' } }, ['plotId']),
  T('draft_plot_remove', '建议进入地块专用删除页，核对所有种植季、农事、任务和天气后再强确认。地块、季和天气不可恢复；真实交易保留，仅将该地份额转为未归属，不退款不回库，普通AI卡不能直接删除。', { plotId: { type: 'string' } }, ['plotId']),
  T('draft_season', '起草开一个种植季（确认后才落库）。crop 只能 wheat 或 corn。这块地已有在种季时不要调，先收获', {
    plotId: { type: 'string' }, crop: { type: 'string', description: 'wheat 或 corn' }, sowDate: { type: 'string' },
    variety: { type: 'string' }, seedRate: { type: 'number', description: '斤/亩，可省略' }
  }, ['plotId', 'crop', 'sowDate']),
  T('draft_harvest', '起草登记收获、结束这一季（确认后才落库）', { seasonId: { type: 'string' }, date: { type: 'string' }, yieldJin: { type: 'number', description: '总产量斤，可省略' }, note: { type: 'string' } }, ['seasonId', 'date']),
  T('draft_season_remove', '起草把种植季移入回收站，30天内可恢复关联农事、任务和该季账目份额，不改变其他季', { seasonId: { type: 'string' } }, ['seasonId']),
  T('draft_task_move', '起草把某条待办改到新日期（确认后才改）', { taskId: { type: 'string' }, date: { type: 'string' } }, ['taskId', 'date']),
  T('draft_task_skip', '起草"这条不做了"。remember=true 表示以后这块地不再推同类任务', { taskId: { type: 'string' }, reason: { type: 'string' }, remember: { type: 'boolean' } }, ['taskId']),
  T('draft_task_done', '起草把待办标成已完成（没有要记的农事明细时用；有明细用 draft_log 并带 taskId）', { taskId: { type: 'string' }, date: { type: 'string' } }, ['taskId']),
  T('draft_stage', '起草生育期校准。农户说地里实际已经到某阶段时用。stage 用中文，如出苗期、三叶期、分蘖期、返青期、拔节期、抽穗期、灌浆期、成熟期、大喇叭口期、抽雄期、吐丝期；农户明确说实际观察日期时必须同时传 date', { seasonId: { type: 'string' }, stage: { type: 'string' }, date: { type: 'string', description: '实际观察日期 YYYY-MM-DD' } }, ['seasonId', 'stage']),
  T('draft_variety', '起草修改某一季的品种（确认后才改）', { seasonId: { type: 'string' }, variety: { type: 'string' } }, ['seasonId', 'variety']),
  T('draft_log_remove', '起草把农事日志移入回收站，30天内可恢复；删除不代表农资实物回库。先query_logs取原编号', { logId: { type: 'string' } }, ['logId']),
  T('draft_cost_remove', '起草把原账移入回收站，30天内可恢复。先query_costs取原编号，核对整筆归属', { costId: { type: 'string' } }, ['costId']),
  T('draft_locate', '起草给某块地选位置。确认后手机会打开地图，农户点一下才保存经纬度。云函数自己拿不到定位', { plotId: { type: 'string' } }, ['plotId']),
  T('draft_cost_tag', '起草一个新的记账细分类型（确认后才加入类型列表）', { cat: { type: 'string', description: 'agri/mach/trans/labor/asset' }, name: { type: 'string' } }, ['cat', 'name']),
  T('draft_log_tag', '起草一个新的记事类型（确认后才加入）', { name: { type: 'string' } }, ['name']),
  T('draft_weather', '起草逐字段改正天气，未传保留，null明确缺测，气温可负；恢复自动用draft_weather_reset。确认后才覆盖', { plotId: { type: 'string' }, date: { type: 'string' }, t: { type: ['number', 'null'], minimum: -80, maximum: 60 }, p: { type: ['number', 'null'], minimum: 0 }, wind: { type: ['number', 'null'], minimum: 0 } }, ['plotId', 'date'])
  ,
  T('query_summary', '账面收支总览：收入减支出的账面差额、分类结构、按地块汇总、应收应付。差额不是现金余额或最终经营利润；问"赚了/花了多少、收支构成、谁欠钱"先调这个，不要自己拿流水加', { seasonId: { type: 'string', description: '可选，限定某个种植季' }, plotId: { type: 'string' }, dir: { type: 'string', enum: ['in', 'out', 'all'] }, cat: { type: 'string' }, from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' }, includeHistory: { type: 'boolean', description: '用户明确问去年/往季/历史时传 true' } }),
  T('draft_recurring_occurrence', '补记一个周期账期次；云函数根据规则生成期次键和完整账目，明确结款状态和往来方传settlement，不猜已付；确认后才保存', { ruleId: { type: 'string' }, date: { type: 'string', description: '该期实际日期 YYYY-MM-DD' }, allocationMode: { type: 'string', enum: ['plot', 'season'], description: 'plot=本季各地，season=跨种植季' }, plotId: { type: 'string', description: '本季各地归属地块' }, seasonId: { type: 'string', description: '跨种植季或收入归属季' }, settlement: domain.AI_COMMAND_SCHEMAS['cost.create'].settlement }, ['ruleId', 'date']),
  T('draft_recurring_release', '原期账已永久删除后，起草释放该期供重新补记；只进入专用核对，不直接执行', { ruleId: { type: 'string' }, date: { type: 'string' }, reason: { type: 'string' } }, ['ruleId', 'date', 'reason']),
  T('draft_preference', '修改库存联动偏好，logStock=false表示只记录不扣库存，stockInit控制库存功能初始化', { logStock: { type: 'boolean' }, stockInit: { type: 'boolean' } }),
  T('draft_grain_sale', '起草售粮收入，明确季、总金额、售出斤数、日期和结款状态；不从收获量默认售量。未收齐必须问清买方', { seasonIds: { type: 'array', minItems: 1, items: { type: 'string' } }, amount: { type: 'number', minimum: 0.01 }, soldQtyJinDecimal: { type: 'string' }, date: { type: 'string' }, note: { type: 'string' }, settlement: { type: 'object', additionalProperties: false, properties: { state: { type: 'string', enum: ['unknown', 'unpaid', 'partial', 'paid'] }, party: { type: 'string' }, dueDate: { type: 'string' }, paidCents: { type: 'integer', minimum: 0 } }, required: ['state'] } }, ['seasonIds', 'amount', 'soldQtyJinDecimal', 'date', 'settlement']),
  T('query_accounts', '查资金账户余额（现金/微信/支付宝/银行卡，余额=期初+实收−实付）', {}),
  T('query_debts', '查欠款台账（没结清的应收/应付：对方、金额、已还、还剩、约定日期、是否逾期）', { dir: { type: 'string', description: 'in 应收 / out 应付，默认全部' } }),
  T('query_recurring', '查周期账和指定期次键；补记或释放前先查原规则', { date: { type: 'string', description: 'YYYY-MM-DD，用于返回 occurrenceKey' } }),
  T('query_templates', '查常用账模板（农户收藏的快速记账组合）', {}),
  T('query_stock', '查农资/粮食库存（在库量、预警、估值）', {}),
  T('query_stock_movements', '查原库存出入库流水及发生日期、单价和顺序；更正原流水前先查', { itemId: { type: 'string', description: '可选，只查某个库存品项' } }),
  T('query_budget', '查在种季预算进度（预算 vs 已花、百分比）', {}),
  T('query_finance', '查财务报表：本月/今年/指定季/全部、近6个月趋势、账户和资产负债；账面差额不是现金或最终利润', { kind: { type: 'string', enum: ['month', 'year', 'season', 'all'] }, period: { type: 'string', description: 'month 用 YYYY-MM，year 用 YYYY' }, seasonId: { type: 'string' }, includeHistory: { type: 'boolean', description: '用户明确问去年/往季/全部历史时传 true' } }, ['kind']),
  T('read_record', '按白名单集合读取当前范围内的一条原记录及版本，修改、恢复或永久操作前先读；集合仅 plots/seasons/costs/logs/tasks/memory/tags', { collection: { type: 'string', enum: ['plots', 'seasons', 'costs', 'logs', 'tasks', 'memory', 'tags'] }, id: { type: 'string' } }, ['collection', 'id']),
  T('draft_debt_settle', '起草实际收付款，更新原账不新增同额收支。省略amount按原账剩余全结，账户与发生时间只来自用户明确输入。', { costId: { type: 'string' }, amount: { type: 'number', minimum: 0.01 }, date: { type: 'string' }, accountKey: { type: 'string' }, method: { type: 'string' }, occurredAt: { type: 'string' } }, ['costId']),
  T('draft_recurring', '起草一个周期账（确认后才加入）。freq: week 每周 / month 每月 / quarter 每季 / year 每年；day: 周=周几(0-6) 月/季/年=几号；month: 季/年落在哪个月', {
    name: { type: 'string' }, dir: { type: 'string' }, cat: { type: 'string' }, sub: { type: 'string' },
    amount: { type: 'number' }, freq: { type: 'string' }, day: { type: 'number' }, month: { type: 'number' }, startAt: { type: 'string', description: '首次生效日期 YYYY-MM-DD；用户明确指定时必传' }
  }, ['name', 'cat', 'amount', 'freq', 'startAt']),
  T('draft_stock_adjust', '起草库存出入库（确认后才改）。qty 正数入库、负数出库，如"尿素用了半袋" = qty -0.5 unit 袋', { name: { type: 'string' }, unit: { type: 'string' }, qty: { type: 'number' }, price: { type: 'number' } }, ['name', 'qty']),
  T('draft_income_tag', '起草一个新的收入类型（确认后才加入）', { name: { type: 'string' } }, ['name']),
  T('draft_log_update', '起草编辑一条已有农事日志（改文字/操作/农资用量，确认后才改）。先 query_logs 拿 logId', { logId: { type: 'string' }, text: { type: 'string' }, ops: { type: 'array', items: { type: 'string' } }, materials: { type: 'array', items: { type: 'object' } } }, ['logId']),
  T('draft_season_update', '起草修改种植季基础信息（播种时间 sowDate / 播种量 seedRate 斤每亩 / 整地情况 tillage，确认后才改）', { seasonId: { type: 'string' }, sowDate: { type: 'string' }, seedRate: { type: 'number' }, tillage: { type: 'string' } }, ['seasonId'])
];

Object.entries(require('./business-domain').AI_COMMAND_SCHEMAS).filter(([command]) => !TOOLS.some(tool => tool.function.name === 'draft_' + command.replace(/\./g, '_'))).forEach(([command, properties]) => TOOLS.push(T('draft_' + command.replace(/\./g, '_'), '起草' + command + '，先查询原对象，只传用户明确要求的字段；必须核对确认后才保存。', properties, require('./business-domain').AI_COMMAND_REQUIRED[command])));
TOOLS.push(T('query_recycle', '查询当前授权范围已删除的账目、农事和种植季，返回原编号、删除版本、金额和份额；不会执行恢复或删除。', {}, []));
TOOLS.push(T('query_configuration', '查询真实类型、模板、品种、整地、库存和键盘配置，用于按原名称及编号起草修改；不修改历史金额。', {}, []));
for (const command of ['plot.update', 'season.update', 'log.update', 'debt.settle']) {
  const tool = TOOLS.find(tool => tool.function.name === 'draft_' + command.replace(/\./g, '_'));
  tool.function.parameters = { type: 'object', additionalProperties: false, properties: domain.AI_COMMAND_SCHEMAS[command], required: domain.AI_COMMAND_REQUIRED[command] };
}
TOOLS.push(T('draft_log_cost', '用户明确要求同时记农活和费用时用；一张组卡一次确认原子保存，不把建议当已执行农事。缺作业或费用只拟单项，不猜已付。', { seasonId: { type: 'string' }, date: { type: 'string' }, ops: { type: 'array', items: { type: 'string' }, minItems: 1 }, text: { type: 'string' }, cat: { type: 'string', enum: ['agri', 'mach', 'trans', 'labor', 'asset'] }, sub: { type: 'string' }, amount: { type: 'number', minimum: 0.01 }, note: { type: 'string' }, account: { type: 'string' }, phase: { type: 'string', enum: ['inSeason', 'preSowing', 'postHarvest'] }, settlement: { type: 'object', additionalProperties: false, properties: { state: { type: 'string', enum: ['unknown', 'unpaid', 'partial', 'paid'] }, party: { type: 'string' }, dueDate: { type: 'string' }, paidCents: { type: 'integer', minimum: 0 } }, required: ['state'] } }, ['seasonId', 'date', 'ops', 'cat', 'amount', 'settlement']));
function pickTools(names) {
  const set = {};
  names.forEach(n => { set[n] = true; });
  return TOOLS.filter(t => set[t.function.name]);
}
const BOOK_TOOLS = pickTools(['query_farm_overview', 'query_costs', 'query_summary', 'query_accounts', 'query_debts', 'query_recurring', 'query_templates', 'query_stock', 'query_stock_movements', 'query_budget', 'query_plots', 'query_seasons', 'agro_calc', 'query_season_analytics', 'draft_cost', 'draft_grain_sale', 'draft_recurring_occurrence', 'draft_recurring_release', 'draft_preference', 'draft_cost_update', 'draft_cost_remove', 'draft_cost_tag', 'draft_income_tag', 'draft_debt_settle', 'draft_recurring', 'draft_stock_adjust', 'memory_search', 'memory_save']);
const LOG_TOOLS = pickTools(['query_farm_overview', 'query_logs', 'query_plots', 'query_seasons', 'query_tasks', 'query_stock', 'query_stock_movements', 'draft_log', 'draft_log_update', 'draft_log_remove', 'draft_log_tag', 'draft_task', 'draft_task_move', 'draft_task_skip', 'draft_task_done']);
const AGRI_TOOLS = pickTools(['query_farm_overview', 'kb_search', 'pesticide_check', 'query_growth_stage', 'agro_calc', 'query_season_analytics', 'query_plots', 'query_seasons', 'query_tasks', 'query_weather', 'weather_forecast', 'draft_stage', 'draft_task', 'draft_season', 'draft_season_update', 'draft_harvest', 'draft_variety', 'draft_season_remove', 'draft_plot', 'draft_plot_update', 'draft_plot_remove', 'draft_locate', 'draft_weather', 'memory_search', 'memory_save', 'memory_forget']);
BOOK_TOOLS.push(...pickTools(['draft_log_cost']));
LOG_TOOLS.push(...pickTools(['draft_log_cost']));
BOOK_TOOLS.push(...pickTools(['read_record']));
LOG_TOOLS.push(...pickTools(['read_record']));
AGRI_TOOLS.push(...pickTools(['read_record']));
BOOK_TOOLS.push(...pickTools(['query_finance']));
BOOK_TOOLS.push(...pickTools(['query_recycle', 'query_configuration']));
LOG_TOOLS.push(...pickTools(['query_recycle']));
AGRI_TOOLS.push(...pickTools(['query_recycle']));
Object.keys(require('./business-domain').AI_COMMAND_SCHEMAS).forEach(command => {
  const tool = TOOLS.find(value => value.function.name === 'draft_' + command.replace(/\./g, '_'));
  if (command.startsWith('recycle.')) { BOOK_TOOLS.push(tool); LOG_TOOLS.push(tool); return; }
  const list = /^(task|log)\./.test(command) ? LOG_TOOLS : /^(season|plot|harvest|weather|memory)\./.test(command) ? AGRI_TOOLS : BOOK_TOOLS;
  if (!list.some(existing => existing.function.name === tool.function.name)) list.push(tool);
});
const ORCH_TOOLS = [
  T('ask_bookkeeper', '交给记账子代理。花了多少、记一笔钱、删一笔账、新增记账细分类型', { request: { type: 'string', description: '用农户的原话说明要查或要记的账' } }, ['request']),
  T('ask_logger', '交给记事子代理。记一笔农活、删记事、新增记事类型、设提醒、改日期、这条不做了、标完成', { request: { type: 'string' } }, ['request']),
  T('ask_agronomist', '交给农事决策子代理。能不能打药浇水、生育期、技术依据、开季收获改品种、地块、地图选点、改正某一天天气', { request: { type: 'string' } }, ['request'])
];

function todayOf(context) {
  return (context && context.today) || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
}
function orchPrompt(context) {
  return prompts.orchestrator(Object.assign({}, context || {}, { today: todayOf(context) }));
}
function expertPrompt(role, context) {
  const stageLine = ['wheat', 'corn'].map(c => (c === 'wheat' ? '小麦' : '玉米') + '：' + STAGES[c].map(s => s.name).join('→')).join('\n');
  return prompts.expert(role, Object.assign({}, context || {}, { today: todayOf(context) }), stageLine);
}

function prepMessages(messages) {
  return messages.map(m => {
    if (!m || m.role !== 'assistant' || !m.tool_calls) return m;
    if (m.reasoning_content && String(m.reasoning_content).trim()) return m;
    return Object.assign({}, m, { reasoning_content: ' ' });
  });
}
function takeReason(msg, reasons) {
  const t = String((msg && (msg.reasoning_content || msg.reasoning)) || '').trim();
  if (t) reasons.push(t);
}
const CLOUDBASE_AI_MODELS = {
  hy3: 'hy4-flash',
  'deepseek-flash': 'deepseek-v4.1-flash',
  'deepseek-chat': 'deepseek-v4.1-flash'
};

function useCloudBaseAI(cfg) {
  if (!cfg || typeof cloud.createNewInstance !== 'function') return false;
  if (cfg.provider === 'cloudbase') return true;
  return typeof cfg.baseUrl === 'string' && /\.tcloudbasegateway\.com(?:\/|$)/i.test(cfg.baseUrl);
}

function resolveCloudBaseModel(model) {
  const raw = String(model || '').trim();
  if (!raw) return 'deepseek-v4.1-flash';
  return CLOUDBASE_AI_MODELS[raw] || raw;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function recordTokenUsage(session, response, res) {
  if (!session || !session.metrics) return;
  const usage = (response && response.usage) || (res && res.usage);
  if (!usage || typeof usage !== 'object') return;
  const prompt = Number(usage.prompt_tokens !== undefined ? usage.prompt_tokens : (usage.input_tokens !== undefined ? usage.input_tokens : usage.promptTokens));
  const completion = Number(usage.completion_tokens !== undefined ? usage.completion_tokens : (usage.output_tokens !== undefined ? usage.output_tokens : usage.completionTokens));
  const total = Number(usage.total_tokens !== undefined ? usage.total_tokens : (usage.totalTokens !== undefined ? usage.totalTokens : (Number.isFinite(prompt) && Number.isFinite(completion) ? prompt + completion : NaN)));
  if (Number.isFinite(prompt) && prompt >= 0) session.metrics.promptTokens = (session.metrics.promptTokens || 0) + Math.round(prompt);
  if (Number.isFinite(completion) && completion >= 0) session.metrics.completionTokens = (session.metrics.completionTokens || 0) + Math.round(completion);
  if (Number.isFinite(total) && total >= 0) session.metrics.totalTokens = (session.metrics.totalTokens || 0) + Math.round(total);
}

function isTransientNetworkError(error) {
  if (!error) return false;
  if (Number.isFinite(error.httpStatus) && error.httpStatus >= 400 && error.httpStatus < 500) return false;
  const msg = String(error.message || '').trim();
  if (/^timeout$/i.test(msg)) return false;
  const code = String(error.code || '');
  return /ECONNRESET|ETIMEDOUT|aborted/i.test(code + ' ' + msg);
}

async function callDS(cfg, messages, tools) {
  const initialRemaining = cfg.deadlineAt - Date.now();
  if (initialRemaining <= 0) throw new Error('timeout');
  const session = sessionContext.getStore();
  const started = Date.now();
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = cfg.deadlineAt - Date.now();
      if (remaining <= 0) throw new Error('timeout');
      const timeoutMs = Math.min(remaining, cfg.modelCallTimeoutMs || 20000);
      try {
        if (useCloudBaseAI(cfg)) {
          const targetModel = resolveCloudBaseModel(cfg.model);
          const userCloud = cloud.createNewInstance({
            env: cloud.DYNAMIC_CURRENT_ENV,
            user: { event: session && session.rawEvent || {}, context: session && session.context || {} }
          });
          const aiModel = userCloud.ai().createModel('cloudbase');
          const input = {
            model: targetModel,
            messages: prepMessages(messages),
            maxSteps: 1
          };
          if (tools && tools.length) {
            input.tools = tools;
            input.tool_choice = 'auto';
          }
          if (cfg.reasoningEffort) input.reasoning_effort = cfg.reasoningEffort;
          const res = await withTimeout(aiModel.generateText(input), timeoutMs);
          if (res && res.error) {
            const err = res.error instanceof Error ? res.error : new Error(String(res.error.message || res.error));
            if (res.error.status || res.error.statusCode) err.httpStatus = res.error.status || res.error.statusCode;
            throw err;
          }
          const raw = res && Array.isArray(res.rawResponses) && res.rawResponses.length ? res.rawResponses[0] : null;
          const response = raw && Array.isArray(raw.choices) ? raw : {
            model: targetModel,
            choices: [{ message: { role: 'assistant', content: (res && res.text) || '' } }]
          };
          cfg.actualModel = String(response.model || targetModel);
          if (session) session.actualModel = cfg.actualModel;
          recordTokenUsage(session, response, res);
          return response;
        }
        const base = (cfg.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
        const body = {
          model: cfg.model || 'deepseek-flash',
          messages: prepMessages(messages),
          tools: tools,
          tool_choice: 'auto',
          stream: false,
          thinking: { type: 'enabled' },
          reasoning_effort: cfg.reasoningEffort || 'high'
        };
        const r = await postJSON(base + '/chat/completions', { authorization: 'Bearer ' + cfg.apiKey }, JSON.stringify(body), timeoutMs);
        if (r.status !== 200) { const error = new Error('upstream'); error.httpStatus = r.status; throw error; }
        const response = JSON.parse(r.body);
        cfg.actualModel = String(response.model || cfg.model || 'deepseek-flash');
        if (session) session.actualModel = cfg.actualModel;
        recordTokenUsage(session, response);
        return response;
      } catch (error) {
        if (attempt === 0 && isTransientNetworkError(error) && (cfg.deadlineAt - Date.now()) > 4000) {
          await new Promise(resolve => setTimeout(resolve, 300));
          continue;
        }
        throw error;
      }
    }
  } finally {
    if (session && session.metrics) { session.metrics.modelCalls = (session.metrics.modelCalls || 0) + 1; session.metrics.modelMs = (session.metrics.modelMs || 0) + Date.now() - started; }
  }
}

// 单域直达最多 6 次，跨域总管最多 10 次；预算只是故障上限，得到结果即提前结束。
const MODEL_BUDGET = 10;
const EXPERTS = {
  ask_bookkeeper: { label: '记账', tools: BOOK_TOOLS, role: 'bookkeeper' },
  ask_logger: { label: '记事', tools: LOG_TOOLS, role: 'logger' },
  ask_agronomist: { label: '农事决策', tools: AGRI_TOOLS, role: 'agronomist' }
};

async function runExpert(cfg, spec, request, context, openid, drafts, budget, reasons, toolTrace, progress, reqId, diagnostics, history) {
  const tools = expertTools(spec, request);
  const messages = [
    { role: 'system', content: expertPrompt(spec.role, context) + (spec.skill ? '\n【已加载领域 Skill：' + spec.skill.name + '@' + spec.skill.version + '】\n' + spec.skill.text : '') }
  ];
  (Array.isArray(history) ? history : []).slice(-12).forEach(item => { if (item && item.content && ['user', 'assistant'].includes(item.role)) messages.push({ role: item.role, content: String(item.content).slice(0, 800) }); });
  messages.push({ role: 'user', content: String(request || '').slice(0, 800) });
  let last = '';
  let hasDrafted = false;
  for (let i = 0; i < MODEL_BUDGET && budget.n > 0; i++) {
    budget.n -= 1;
    const r = await callDS(cfg, messages, tools);
    const msg = r.choices && r.choices[0] && r.choices[0].message;
    if (!msg) return { error: 'empty' };
    takeReason(msg, reasons);
    const calls = msg.tool_calls || [];
    if (!calls.length) return { answer: String(msg.content || last || '没有更多结论'), ...(hasDrafted ? { drafted: true } : {}) };
    messages.push(msg);
    last = String(msg.content || last);
    const draftsBefore = drafts.length;
    let allSucceeded = true;
    for (const tc of calls) {
      const fn = tc.function || {};
      toolTrace.push(spec.label + ':' + (fn.name || ''));
      await progress();
      let args = {};
      try { args = JSON.parse(fn.arguments || '{}'); } catch (e) { args = {}; }
      let res;
      try {
        const tool = tools.find(tool => tool.function.name === fn.name);
        if (!tool || !require('./business-domain').schemaMatches(args, tool.function.parameters)) res = { error: 'tool_schema_mismatch' };
        else res = await impl(openid, fn.name, args, drafts);
      }
      catch (e) { const diagnostic = logError('ai.tool', e, reqId); if (diagnostics.length < 5) diagnostics.push(diagnostic); res = { error: 'tool_failed', diagnostic }; }
      if (res && res.error) allSucceeded = false;
      messages.push({ role: 'tool', tool_call_id: tc.id, content: toolJSON(res) });
    }
    if (drafts.length > draftsBefore) {
      hasDrafted = true;
      const canContinue = allSucceeded && budget.n > 0 && (cfg.deadlineAt - Date.now()) > 5000;
      if (!canContinue) return { answer: '已经按查到的信息拟好，你逐项核对，点头后才会保存。', drafted: true };
    }
  }
  if (hasDrafted) return { answer: last || '已经按查到的信息拟好，你逐项核对，点头后才会保存。', drafted: true };
  return { error: 'budget_exceeded', answer: last || '本轮处理达到上限，请缩小问题后重试。' };
}
function expertTools(spec, request) {
  if (spec.skill) return spec.tools;
  const input = String(request || '');
  if (!/周期|期次/.test(input) && /回收站|彻底删除|永久删除|清空|删季|删除.*(?:种植季|原季)|恢复.*(?:种植季|原季)/.test(input)) return TOOLS.filter(tool => /^(?:read_record|query_plots|query_seasons|query_costs|query_logs|query_recurring|query_recycle|draft_season_remove|draft_season_restore|draft_season_purge|draft_recycle_restore|draft_recycle_purge|draft_recycle_empty|draft_cost_remove|draft_log_remove|draft_plot_remove)$/.test(tool.function.name));
  if (spec.role === 'bookkeeper') {
    const names = ['query_plots', 'query_seasons', 'read_record'];
    if (/周期|期次|地租/.test(input) && !/库存|仓库|低库存|预警|账户|余额|欠款/.test(input)) return TOOLS.filter(tool => names.concat(['query_recurring', 'query_costs', 'query_recycle', 'draft_recurring', 'draft_recurring_occurrence', 'draft_recurring_release', 'draft_recurring_update', 'draft_recurring_toggle', 'draft_recurring_remove', 'draft_recurring_recordOccurrence', 'draft_recurring_releaseOccurrence']).includes(tool.function.name));
    if (/配置|设置|类型|模板|品种|整地|键盘|库存联动/.test(input)) return TOOLS.filter(tool => names.concat(['query_configuration', 'query_templates', 'query_stock', 'draft_preference', 'draft_configuration_apply']).includes(tool.function.name));
    if (/回收站|彻底删除|永久删除|清空/.test(input)) return TOOLS.filter(tool => names.concat(['query_costs', 'query_logs', 'query_recurring', 'draft_recycle_restore', 'draft_recycle_purge', 'draft_recycle_empty', 'draft_cost_remove', 'draft_log_remove']).includes(tool.function.name));
  }
  if (!taskFlow.requiresAuthorizationReview(input) && masHarness.isReadOnlyQuery({ message: input })) {
    const readOnly = spec.tools.filter(tool => masHarness.READ_ONLY_TOOL.test(tool.function.name));
    if (readOnly.length) return readOnly;
  }
  const hasRecycle = /回收站|彻底删除|永久删除|清空|恢复/.test(input);
  const hasRecurring = /周期|期次|地租/.test(input);
  const hasStock = /库存|入库|出库|调库|盘点/.test(input);
  const hasConfig = /配置|设置|类型|模板|键盘|库存联动|新增.*分类|细分类/.test(input);
  return spec.tools.filter(tool => {
    const n = tool.function.name;
    if (!hasRecycle && /^draft_(?:recycle_|season_purge|season_restore)/.test(n)) return false;
    if (!hasRecurring && /^draft_recurring/.test(n)) return false;
    if (!hasStock && /^draft_stock_/.test(n)) return false;
    if (!hasConfig && /^(?:draft_configuration_apply|draft_preference|draft_(?:cost|income|log)_tag)$/.test(n)) return false;
    return true;
  });
}

function masReplyConsistent(reply, session) {
  const summary = session && session.lastSummary;
  if (!summary || !summary.complete) return true;
  const hasKnownAmount = Number(summary.expense || 0) !== 0 || Number(summary.income || 0) !== 0;
  const deniesRecords = /没有.{0,12}(?:账|成本|支出|收入)|未登记.{0,12}(?:账|成本|支出|收入)|暂无.{0,12}(?:账|成本|支出|收入)/.test(String(reply || ''));
  return !(hasKnownAmount && deniesRecords);
}

async function runLegacyAgent(event, openid, cfg) {
  const message = String(event.message || '').trim();
  if (!message && !event.image && !event.attachmentText) return { ok: false, reason: 'badargs' };

  const messages = [{ role: 'system', content: orchPrompt(event.context || {}) }];
  (Array.isArray(event.history) ? event.history : []).slice(-12).forEach(h => {
    if (h && h.content && (h.role === 'user' || h.role === 'assistant')) messages.push({ role: h.role, content: String(h.content).slice(0, 800) });
  });
  const mime = event.image?.startsWith('iVBOR') ? 'png' : event.image?.startsWith('UklGR') ? 'webp' : 'jpeg';
  const userContent = event.image
    ? [{ type: 'text', text: message || '看看这张照片，地里是什么情况？' }, { type: 'image_url', image_url: { url: 'data:image/' + mime + ';base64,' + event.image } }]
    : event.attachmentText
      ? event.attachmentText
      : message;
  messages.push({ role: 'user', content: userContent });

  const drafts = [];
  const toolTrace = [];
  const diagnostics = [];
  const reasons = [];
  const budget = { n: MODEL_BUDGET };
  const isReadOnlyMas = masHarness.eligible(event, 'orchestrator') || masHarness.isImplicitReadOnly(event, 'orchestrator') || (!taskFlow.requiresAuthorizationReview(message) && masHarness.isReadOnlyQuery(event));
  const harness = masHarness.createRun({ reqId: String(event.reqId || ''), openid, records, experts: EXPERTS, budget, readOnly: isReadOnlyMas, executionGeneration: event.executionGeneration });
  // 进度按时间限频，旧客户端仍读 advisorProgress，新客户端读请求记录。
  const reqId = String(event.reqId || '');
  let lastProgressAt = 0;
  const progress = async () => {
    if (!reqId) return;
    if (Date.now() - lastProgressAt < 2000) return;
    lastProgressAt = Date.now();
    try {
      await db.runTransaction(async txn => {
        await auth.touch(txn, openid, sessionContext.getStore().event);
        await txn.collection('advisorProgress').doc(openid).set({ data: { reqId, trace: toolTrace.slice(-30), updatedAt: Date.now() } });
      });
      await records.progress(openid, reqId, cfg.model || 'deepseek-flash', toolTrace, event.executionGeneration);
    } catch (e) { const diagnostic = logError('ai.progress', e, reqId); if (diagnostics.length < 5) diagnostics.push(diagnostic); }
  };
  try {
    if (harness) await harness.begin();
    for (let i = 0; i < MODEL_BUDGET && budget.n > 0; i++) {
      budget.n -= 1;
      const r = await callDS(cfg, messages, ORCH_TOOLS);
      const msg = r.choices && r.choices[0] && r.choices[0].message;
      if (!msg) return { ok: false, reason: 'empty', diagnostics };
      takeReason(msg, reasons);
      const calls = msg.tool_calls || [];
      const reasoning = reasons.filter(Boolean).join('\n\n').slice(0, 4000);
      if (!calls.length) {
        const mas = harness && harness.summary();
        const parentSession = sessionContext.getStore();
        if (mas && mas.failed || parentSession.masSummaryConflict) {
          if (drafts.length) return { ok: true, reply: '部分解释未通过核对，已保留未生效的草稿，请逐项核对；确认前不会保存。', actions: drafts, toolTrace, diagnostics, mas, recoveredFrom: 'evidence_guard', evidenceGuarded: true, explanationComplete: false };
          return { ok: false, reason: 'model', reply: '部分信息没有查到，这次不能给出完整结论，请重试。', actions: [], toolTrace, diagnostics, mas };
        }
        if (harness && !masReplyConsistent(msg.content, parentSession)) {
          if (drafts.length) return { ok: true, reply: '汇总解释与原记录不一致，未采用该解释；已保留未生效的草稿，请逐项核对。', actions: drafts, toolTrace, diagnostics, mas, recoveredFrom: 'evidence_guard', evidenceGuarded: true, explanationComplete: false };
          return { ok: false, reason: 'model', reply: '汇总与原记录不一致，这次不能给出结论，请重试。', actions: [], toolTrace, diagnostics, mas };
        }
        return { ok: true, reply: String(msg.content || ''), reasoning, actions: drafts, toolTrace, diagnostics, ...(mas ? { mas } : {}) };
      }
      messages.push(msg);
      const prepared = harness ? harness.prepare(calls) : null;
      const results = harness ? await harness.execute(prepared, async packet => {
        toolTrace.push('harness:' + packet.agent);
        const parentSession = sessionContext.getStore();
        evidenceStore();
        if (parentSession && !parentSession.toolCache) parentSession.toolCache = new Map();
        const childSession = Object.assign({}, parentSession, { lastSummary: null, queryEvidence: new Map() });
        return sessionContext.run(childSession, async () => {
          try {
            return await runExpert(Object.assign({}, cfg, { modelCallTimeoutMs: 30000, reasoningEffort: 'high' }), Object.assign({}, packet.spec, { tools: packet.allowedTools, skill: packet.skill }), packet.request, event.context || {}, openid, drafts, budget, reasons, toolTrace, progress, reqId, diagnostics, event.history);
          } finally {
            if (!parentSession) return;
            if (!parentSession.actualModel && childSession.actualModel) parentSession.actualModel = childSession.actualModel;
            if (!parentSession.queryEvidence) parentSession.queryEvidence = new Map();
            for (const entry of childSession.queryEvidence) parentSession.queryEvidence.set(entry[0], entry[1]);
            if (childSession.lastSummary && childSession.lastSummary.complete) {
              if (parentSession.lastSummary && domain.fingerprint(parentSession.lastSummary) !== domain.fingerprint(childSession.lastSummary)) parentSession.masSummaryConflict = true;
              else parentSession.lastSummary = childSession.lastSummary;
            }
          }
        });
      }) : [];
      if (!harness) for (const tc of calls) {
        const fn = tc.function || {};
        toolTrace.push(fn.name || '');
        await progress();
        let args = {};
        try { args = JSON.parse(fn.arguments || '{}'); } catch (e) { args = {}; }
        const spec = EXPERTS[fn.name];
        let res;
        if (!spec) res = { error: '总管只能调用三个子代理' };
        else {
          try { res = await runExpert(cfg, spec, args.request, event.context || {}, openid, drafts, budget, reasons, toolTrace, progress, reqId, diagnostics); }
          catch (e) { const diagnostic = logError('ai.tool', e, reqId); if (diagnostics.length < 5) diagnostics.push(diagnostic); res = { error: 'tool_failed', diagnostic }; }
        }
        results.push(res);
      }
      for (let index = 0; index < calls.length; index++) {
        const result = results[index] || { error: 'packet_result_missing' };
        const value = Object.assign({}, result);
        delete value.packet;
        messages.push({ role: 'tool', tool_call_id: calls[index].id, content: toolJSON(value) });
      }
    }
    const notes = [];
    messages.forEach(m => {
      if (m.role !== 'tool') return;
      try {
        const j = JSON.parse(m.content);
        if (j && j.answer) notes.push(String(j.answer));
      } catch (e) {}
    });
    const reply = notes.length ? notes.join('\n') : (drafts.length ? '给你准备好了，确认就记上。' : '想了好几圈没理清楚，换个说法再问一次？');
    const mas = harness && harness.summary();
    const parentSession = sessionContext.getStore();
    if (mas && mas.failed || parentSession.masSummaryConflict) {
      if (drafts.length) return { ok: true, reply: '部分解释未通过核对，已保留未生效的草稿，请逐项核对；确认前不会保存。', actions: drafts, toolTrace, diagnostics, mas, recoveredFrom: 'evidence_guard', evidenceGuarded: true, explanationComplete: false };
      return { ok: false, reason: 'model', reply: '部分信息没有查到，这次不能给出完整结论，请重试。', actions: [], toolTrace, diagnostics, mas };
    }
    if (harness && !masReplyConsistent(reply, parentSession)) {
      if (drafts.length) return { ok: true, reply: '汇总解释与原记录不一致，未采用该解释；已保留未生效的草稿，请逐项核对。', actions: drafts, toolTrace, diagnostics, mas, recoveredFrom: 'evidence_guard', evidenceGuarded: true, explanationComplete: false };
      return { ok: false, reason: 'model', reply: '汇总与原记录不一致，这次不能给出结论，请重试。', actions: [], toolTrace, diagnostics, mas };
    }
    return { ok: true, reply, reasoning: reasons.filter(Boolean).join('\n\n').slice(0, 4000), actions: drafts, toolTrace, diagnostics, ...(mas ? { mas } : {}) };
  } catch (e) {
    const summary = sessionContext.getStore().lastSummary;
    if (/timeout/i.test(e.message || '') && summary && summary.complete && (!harness || !harness.summary().readOnly || harness.summary().failed === 0 || (harness.summary().packetCount === 1 && harness.summary().failed === 1 && !sessionContext.getStore().masSummaryConflict))) return { ok: true, reply: scope.summaryReply(summary), actions: drafts, toolTrace, diagnostics: diagnostics.concat(logError('ai.model', e, reqId)), recoveredFrom: 'model_timeout', source: summary.source };
    if (/timeout/i.test(e.message || '') && drafts.length) return { ok: true, reply: '下面的待核对内容已经拟好，但后续解释等待超时。尚未保存业务记录，请逐项核对；不采用的可以取消，只有你明确确认后才执行。', actions: drafts, toolTrace, diagnostics: diagnostics.concat(logError('ai.model', e, reqId)), recoveredFrom: 'draft_explanation_timeout', explanationComplete: false };
    return { ok: false, reason: /timeout/i.test(e.message || '') ? 'timeout' : 'model', diagnostic: logError('ai.model', e, reqId), actions: drafts, toolTrace, diagnostics };
  }
}

function finalizeAgentResult(result, route) {
  result = result && typeof result === 'object' ? result : { ok: false, reason: 'model' };
  delete result.reasoning;
  const session = sessionContext.getStore();
  if (result.ok) {
    const guarded = guardReply(result.reply);
    if (!guarded.ok) {
      const summary = session && session.lastSummary;
      result.reply = !(result.actions || []).length && summary && summary.complete ? scope.summaryReply(summary, 'evidence_guard') : guarded.reply;
      result.recoveredFrom = 'evidence_guard'; result.evidenceGuarded = true;
    }
    if (!result.reply && (result.actions || []).length) result.reply = '已经拟好，核对后你点头才记上。';
    if (!result.reply) result.reply = '这次还没理清，换个具体说法，或改用现有表单填写。';
  }
  if (!result.interaction) result.interaction = { kind: !result.ok ? 'error' : (result.actions || []).length ? 'draft' : 'answer' };
  result.route = result.route || route;
  result.intent = result.intent || ({ logger: 'log_or_task', bookkeeper: 'bookkeeping', agronomist: 'agronomy', orchestrator: 'cross_domain' }[route] || 'unknown');
  result.evidenceRefs = evidenceRefs();
  if (session && session.queryEvidence) result.queryEvidence = Array.from(session.queryEvidence.values()).slice(0, 20);
  if (session && session.metrics) result.stageDurations = Object.assign({}, result.stageDurations || {}, session.metrics);
  return result;
}

async function runAgent(event, openid, cfg) {
  const snapshot = scope.rangeSnapshot(event.context || {}, openid);
  if (snapshot && snapshot.error) return finalizeAgentResult({ ok: false, reason: 'snapshot_invalid', reply: snapshot.message, actions: [], toolTrace: [] }, 'snapshot_invalid');
  const message = String(event.message || '').trim();
  if (!message && !event.image && !event.attachment) return finalizeAgentResult({ ok: false, reason: 'badargs' }, 'invalid');
  if (event.context?.homeConversation && event.context.localPending) {
    const reason = event.context.localPendingReason;
    const reply = reason === 'conflict'
      ? '本机有记录与云端存在冲突，未能自动同步。点下方按钮重新同步，或直接在地块、账本中查看本机记录。'
      : reason === 'offline'
        ? '当前离线或网络不稳定，本机刚记的资料还没传到云端。恢复网络后点重试再问参谋。'
        : '本机有资料还没同步完成。点下方「立即同步并重试」后再问参谋，或直接在地块、农事和账本里查看本机记录。';
    return finalizeAgentResult({ ok: true, reply, actions: [], interaction: { kind: 'error', reason: 'local_pending' } }, 'deterministic');
  }
  if (event.attachment) {
    const extracted = fileExtract.extractAttachment(event.attachment);
    if (!extracted.ok) return finalizeAgentResult({ ok: true, reply: extracted.message, actions: [], interaction: { kind: 'answer' } }, 'deterministic');
    const header = `[附件文件：${extracted.name}${extracted.truncated ? '（已截取前部分）' : ''}]`;
    const body = message || '请查看并分析这份文件内容，给出清楚的整理或建议。';
    event = Object.assign({}, event, { attachmentText: `${header}\n${extracted.text}\n\n${body}` });
  }
  event = Object.assign({}, event, { context: Object.assign({}, event.context || {}, { pendingInteraction: event.pendingInteraction || null }) });
  const readOnlyHarness = masHarness.eligible(event, 'orchestrator') || masHarness.isImplicitReadOnly(event, 'orchestrator');
  const directRoute = taskFlow.route(event);
  // A season-scoped ledger query is still one domain; do not turn it into MAS just because it names a season.
  const route = event.image || event.attachment || (readOnlyHarness && directRoute !== 'bookkeeper' || !readOnlyHarness && masHarness.shouldOrchestrate(event)) ? 'orchestrator' : directRoute;
  const toolTrace = [];
  const diagnostics = [];
  const reqId = String(event.reqId || '');
  let lastProgressAt = 0;
  const progress = async () => {
    if (!reqId || Date.now() - lastProgressAt < 2000) return;
    lastProgressAt = Date.now();
    try { await records.progress(openid, reqId, cfg && cfg.model || 'deterministic', toolTrace, event.executionGeneration); }
    catch (error) { const diagnostic = logError('ai.progress', error, reqId); if (diagnostics.length < 5) diagnostics.push(diagnostic); }
  };
  try {
    const deterministic = await taskFlow.attempt(event, openid, async (owner, name, args, drafts) => {
      const label = route === 'logger' ? '记事' : route === 'bookkeeper' ? '记账' : '农事决策';
      toolTrace.push(label + ':' + name);
      await progress();
      return impl(owner, name, args, drafts);
    }, todayOf(event.context));
    if (deterministic) {
      deterministic.toolTrace = toolTrace;
      deterministic.diagnostics = diagnostics;
      return finalizeAgentResult(deterministic, 'deterministic');
    }
  } catch (error) {
    const diagnostic = logError('ai.tool', error, reqId);
    diagnostics.push(diagnostic);
  }
  if (!cfg || (!cfg.apiKey && !useCloudBaseAI(cfg))) return finalizeAgentResult({ ok: false, reason: 'nokey', toolTrace, diagnostics }, route);
  try {
    if (!(await rateLimit(openid, 'agent', RL_CAP))) return finalizeAgentResult({ ok: false, reason: 'ratelimit' }, 'rate_limited');
  } catch (error) {
    return finalizeAgentResult({ ok: false, reason: 'storage', diagnostic: logError('ai.quota', error, event.reqId) }, 'quota_failed');
  }
  if (route !== 'orchestrator') {
    cfg.modelCallTimeoutMs = route === 'agronomist' ? 30000 : 20000;
    const spec = EXPERTS['ask_' + route];
    const drafts = [];
    const reasons = [];
    const budget = { n: 6 };
    try {
      const result = await runExpert(cfg, spec, message, event.context || {}, openid, drafts, budget, reasons, toolTrace, progress, reqId, diagnostics, event.history);
      if (result.error) return finalizeAgentResult({ ok: false, reason: result.error, toolTrace, diagnostics }, route);
      return finalizeAgentResult({ ok: true, reply: result.answer, actions: drafts, toolTrace, diagnostics }, route);
    } catch (error) {
      const summary = sessionContext.getStore().lastSummary;
      if (/timeout/i.test(error.message || '') && summary && summary.complete) return finalizeAgentResult({ ok: true, reply: scope.summaryReply(summary), actions: drafts, toolTrace, diagnostics: diagnostics.concat(logError('ai.model', error, reqId)), recoveredFrom: 'model_timeout' }, route);
      if (/timeout/i.test(error.message || '') && drafts.length) return finalizeAgentResult({ ok: true, reply: '下面的待核对内容已经拟好，但后续解释等待超时。尚未保存业务记录，请逐项核对。', actions: drafts, toolTrace, diagnostics: diagnostics.concat(logError('ai.model', error, reqId)), recoveredFrom: 'draft_explanation_timeout', explanationComplete: false }, route);
      return finalizeAgentResult({ ok: false, reason: /timeout/i.test(error.message || '') ? 'timeout' : 'model', diagnostic: logError('ai.model', error, reqId), actions: drafts, toolTrace, diagnostics }, route);
    }
  }
  cfg = Object.assign({}, cfg, { modelCallTimeoutMs: 25000, reasoningEffort: 'low' });
  return finalizeAgentResult(await runLegacyAgent(event, openid, cfg), route);
}

async function main(event) {
  const deadlineAt = Date.now() + (masHarness.shouldOrchestrate(event) || taskFlow.route(event) === 'orchestrator' ? 100000 : 45000);
  const admitStarted = Date.now();
  event = event || {};
  const openid = (cloud.getWXContext() || {}).OPENID || '';
  if (!openid) return { ok: false, reason: 'noauth' };
  if (event.images !== undefined || event.image !== undefined && (typeof event.image !== 'string' || !event.image.length || event.image.length > 7 * 1024 * 1024 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(event.image))) return { ok: false, reason: 'badargs' };
  if (event.attachment !== undefined) {
    const check = fileExtract.validateAttachment(event.attachment);
    if (!check.ok && check.reason === 'badargs') return { ok: false, reason: 'badargs' };
  }
  let admission;
  let cfg;
  let home;
  try {
    if (event.pendingInteraction) event.pendingInteraction = taskFlow.interaction(event.pendingInteraction) || undefined;
    if (event.context?.homeConversation === true) home = await require('./home-scope').resolveHomeScope(db, openid, event.message, event.context, event.pendingInteraction);
    cfg = await cfgDoc(openid);
    if (cfg) cfg = Object.assign({}, cfg, { deadlineAt: deadlineAt - 5000 });
    admission = await records.begin(openid, event, cfg && [cfg.apiKey], home);
  }
  catch (error) { return { ok: false, reason: error.code || 'storage', diagnostic: logError('ai.admit', error, event.reqId) }; }
  if (!admission.ok) return admission;
  if (!admission.started) return admission.result || { ok: false, reqId: admission.reqId, reason: admission.status, status: admission.status };
  event = Object.assign({}, event, { reqId: admission.reqId, executionGeneration: admission.record.executionGeneration || 1 });
  if (home) {
    const pending = event.pendingInteraction;
    const scopeChanged = home.changed || event.context.scopeDigest !== admission.record.scopeDigest;
    const nextPending = scopeChanged && pending?.draft && !taskFlow.cancelsPending(String(event.message || '').trim()) ? ['season', 'plot', 'kind'].includes(pending.slot) ? { ...pending, draft: { ...pending.draft, seasonId: undefined }, selectedOption: undefined } : pending.intent === 'task_create' ? { kind: 'clarify', intent: pending.intent } : undefined : pending;
    event = { ...event, context: home.context, history: scopeChanged ? [] : (Array.isArray(event.history) ? event.history.filter(item => item && ['user', 'assistant'].includes(item.role) && typeof item.content === 'string').slice(-12).map(item => ({ role: item.role, content: item.content.slice(0, 8000).replace(/data:[^;]+;base64,[A-Za-z0-9+/=]+/g, '[image omitted]') })) : []), pendingInteraction: nextPending?.slot === 'plot' && nextPending.intent ? { ...nextPending, slot: undefined } : nextPending };
  }
  sessionContext.getStore().frozenRange = admission.record.scopeRange;
  sessionContext.getStore().event = event;
  let result;
  const runStarted = Date.now();
  try {
    try { await records.progress(openid, admission.reqId, cfg && cfg.model || 'deepseek-flash', [], event.executionGeneration); }
    catch (error) { logError('ai.progress', error, admission.reqId); }
    result = admission.record.homeClarification
      ? { ok: true, reply: event.pendingInteraction?.intent === 'task_create' ? '这条待办安排在哪块地？请选一块地，或输入完整地块名。' : '你想看哪一块地？请选择地块，或说“看全部地块”。', actions: [], interaction: { kind: 'clarify', slot: 'plot', intent: event.pendingInteraction?.intent, draft: event.pendingInteraction?.draft, options: home.options } }
      : home?.scopeOnly && !event.image && !event.attachment
        ? { ok: true, reply: home.effectiveScope.plotId ? '接下来只看「' + home.effectiveScope.label + '」。你想查什么？' : '已切回全部地块。你想查什么？', actions: [], route: 'deterministic', interaction: { kind: 'answer' } }
        : await runAgent(event, openid, cfg);
  } catch (error) { result = { ok: false, reason: /timeout/i.test(error.message || '') ? 'timeout' : 'model', diagnostic: logError('ai.model', error, admission.reqId) }; }
  result.suggestions = home && (!result.ok || result.interaction && result.interaction.kind !== 'answer') ? [] : await require('./suggestions').generate(event, result, home?.scopeOnly && !event.image && !event.attachment ? null : cfg, callDS);
  result.stageDurations = Object.assign({}, result.stageDurations || {}, { admitMs: runStarted - admitStarted, runMs: Date.now() - runStarted });
  result.references = Array.from((sessionContext.getStore().references || new Map()).values()).slice(0, 30);
  const actualModelName = result.route === 'deterministic' ? 'deterministic' : (sessionContext.getStore() && sessionContext.getStore().actualModel) || cfg && (cfg.actualModel || cfg.model) || 'deepseek-flash';
  try { return await records.finish(openid, admission.reqId, result, actualModelName, cfg && [cfg.apiKey], event.executionGeneration); }
  catch (error) { return { ok: false, reqId: admission.reqId, reason: error.code || 'storage', status: 'running', diagnostic: logError('ai.finish', error, admission.reqId) }; }
}
exports.main = async (event, context) => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  try {
    await auth.verify(db, openid, event);
    if (event.action === 'capabilities') return { ok: true, homeScopeVersion: 1 };
    const result = await sessionContext.run({ openid, event, rawEvent: event, context: context || {}, references: new Map(), metrics: { modelCalls: 0, modelMs: 0, toolCalls: 0, toolMs: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 } }, () => main(event));
    await auth.verify(db, openid, event);
    return result;
  } catch (error) { return { ok: false, reason: error.code || 'storage' }; }
};

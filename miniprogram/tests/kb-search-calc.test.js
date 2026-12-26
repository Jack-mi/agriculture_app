const test = require('node:test');
const assert = require('node:assert/strict');
const { authenticate } = require('./account-test-db');

const mem = {};
global.wx = { getStorageSync: k => mem[k], setStorageSync: (k, v) => { mem[k] = v; } };
global.getApp = () => null;
authenticate();

const kb = require('../kb/index.js');
const cloudKb = require('../../cloudfunctions/advisorAgent/kb/index.js');
const pesticideUtil = require('../utils/pesticide.js');
const U = require('../utils/util.js');
const store = require('../utils/store.js');
const growth = require('../utils/growth.js');

const T = U.today();
const D = n => U.addDays(T, n);

function resetStore() {
  Object.keys(mem).forEach(k => delete mem[k]);
  authenticate();
  store.replaceAll({ _owner: wx.getStorageSync('guyuji_openid') });
}

// ---------- 1. 知识库结构与扩容验收 ----------

test('kb/index.js 导出完整且小程序与云函数两份数据一致', () => {
  const expectedExports = [
    'DOCS', 'PESTICIDES', 'BLOCKED', 'CROP_GDD', 'STAGES', 'VARIETY_FACTOR',
    'searchKb', 'checkPesticide', 'tokenize',
    'calcPesticide', 'calcFertilizer', 'calcSeed', 'calculate'
  ];
  expectedExports.forEach(name => {
    assert.ok(kb[name] !== undefined, 'miniprogram/kb 缺少导出: ' + name);
    assert.ok(cloudKb[name] !== undefined, 'cloudfunctions/advisorAgent/kb 缺少导出: ' + name);
  });
  assert.deepEqual(Object.keys(kb.DOCS), Object.keys(cloudKb.DOCS));
  assert.equal(kb.PESTICIDES.length, cloudKb.PESTICIDES.length);
  assert.equal(kb.BLOCKED.length, cloudKb.BLOCKED.length);
});

test('DOCS 保留全部 23 个老 key 且扩容后 >= 29 条', () => {
  const legacyKeys = [
    'wheatSowing', 'wheatWinter', 'wheatSpring', 'wheatFlower', 'wheatFill', 'wheatHarvest',
    'cornSowing', 'cornManage', 'cornHarvest', 'fertilizer', 'seedTreatment', 'disaster',
    'wheatRustSign', 'wheatMildewSign', 'wheatScabSign', 'wheatBaseSign', 'wheatVirusSign',
    'wheatFreezeSign', 'cornStageSign', 'cornSilkWater', 'cornFawSign', 'peanutPeg', 'peanutWeed'
  ];
  legacyKeys.forEach(k => assert.ok(kb.DOCS[k], '老 key 缺失: ' + k));
  const totalKeys = Object.keys(kb.DOCS).length;
  assert.ok(totalKeys >= 29, 'DOCS 应至少 29 条，实际: ' + totalKeys);
  Object.entries(kb.DOCS).forEach(([k, d]) => {
    assert.ok(d.title && d.org && d.year && d.excerpt, '条目字段不完整: ' + k);
    assert.ok(Array.isArray(d.crops) && Array.isArray(d.tags), 'crops/tags 需为数组: ' + k);
  });
});

test('PESTICIDES >= 26 条且补齐参考字段并兼容 utils/pesticide.js', () => {
  assert.ok(kb.PESTICIDES.length >= 26, 'PESTICIDES 应 >= 26 条，实际: ' + kb.PESTICIDES.length);
  const mustHaveNames = [
    '双氟磺草胺', '戊唑醇', '氯虫苯甲酰胺', '苯醚甲环唑',
    '丙硫菌唑', '肟菌·戊唑醇', '噻虫嗪', '甲维盐', '乙基多杀菌素',
    '苯唑草酮', '精异丙甲草胺', '唑啉草酯', '氟唑菌酰羟胺'
  ];
  mustHaveNames.forEach(name => {
    assert.ok(kb.PESTICIDES.some(p => p.name === name), '缺少登记药剂: ' + name);
  });
  kb.PESTICIDES.forEach(p => {
    assert.ok(p.name && p.form && p.target && p.unit, '药剂基础字段缺失: ' + p.name);
    assert.ok(Array.isArray(p.crops) && p.crops.length > 0);
    assert.ok(Array.isArray(p.rate) && p.rate.length === 2 && p.rate[0] <= p.rate[1]);
    assert.ok(Number.isFinite(p.phiDays) && p.phiDays > 0, '缺少 phiDays: ' + p.name);
    assert.ok(Array.isArray(p.waterLPerMu) && p.waterLPerMu.length === 2, '缺少 waterLPerMu: ' + p.name);
    assert.ok(Number.isFinite(p.windMax) && p.windMax > 0, '缺少 windMax: ' + p.name);
    assert.equal(typeof p.mixWarn, 'string', '缺少 mixWarn: ' + p.name);
    assert.equal(typeof p.note, 'string', '缺少 note: ' + p.name);
  });
  // 兼容 utils/pesticide.js
  assert.ok(pesticideUtil.recommend('wheat', '赤霉病').some(p => p.name === '丙硫菌唑'));
  assert.equal(pesticideUtil.check('wheat', '丙硫菌唑', 40, 'ml/亩').level, 'ok');
  assert.equal(pesticideUtil.check('wheat', '丙硫菌唑', 70, 'ml/亩').level, 'warn');
  assert.equal(pesticideUtil.check('corn', '丙硫菌唑', 40, 'ml/亩').level, 'warn');
});

test('BLOCKED >= 15 条，保留老 3 条且支持 aliases', () => {
  assert.ok(kb.BLOCKED.length >= 15, 'BLOCKED 应 >= 15 条，实际: ' + kb.BLOCKED.length);
  ['百草枯', '2,4-D 丁酯', '甲磺隆', '甲胺磷', '克百威', '甲拌磷', '氟虫腈', '毒鼠强'].forEach(name => {
    assert.ok(kb.BLOCKED.some(b => b.name === name), '缺少禁限用药剂: ' + name);
  });
  kb.BLOCKED.forEach(b => {
    assert.ok(b.name && b.reason);
    assert.ok(Array.isArray(b.aliases));
  });
});

// ---------- 2. 中文分词、同义词展开与知识库检索 ----------

test('tokenize 解决整句中文 0 召回问题并展开口语同义词', () => {
  const t1 = kb.tokenize('小麦叶子上长白毛怎么办');
  assert.ok(t1.includes('白粉病'), '应展开 长白毛 -> 白粉病');
  assert.ok(t1.includes('小麦'), '应切出 2-gram 小麦');

  const t2 = kb.tokenize('玉米心叶里发现钻心虫吃心叶打什么药');
  assert.ok(t2.includes('玉米螟'), '应展开 钻心虫 -> 玉米螟');
  assert.ok(t2.includes('草地贪夜蛾'), '应展开 钻心虫 -> 草地贪夜蛾');

  const t3 = kb.tokenize('玉米叶片出现黄斑掉黄粉');
  assert.ok(t3.includes('南方锈病') || t3.includes('锈病'));

  assert.deepEqual(kb.tokenize(''), []);
});

test('searchKb 整句口语查询可精准召回对应农技条目与药剂', () => {
  const r1 = kb.searchKb('小麦叶子上长白毛怎么办', { crop: 'wheat' });
  assert.ok(r1.docs.length > 0);
  assert.equal(r1.docs[0].key, 'wheatMildewSign');

  const r2 = kb.searchKb('玉米心叶有钻心虫打什么药', { crop: 'corn' });
  assert.ok(r2.docs.some(d => d.key === 'cornBorerControl' || d.key === 'cornManage'));
  assert.ok(r2.pesticides.some(p => p.name === '氯虫苯甲酰胺' || p.name === '甲维盐'));
  assert.ok(r2.pesticides.every(p => p.crops.includes('corn')));

  const r3 = kb.searchKb('玉米叶子长黄斑掉黄粉', { crop: 'corn' });
  assert.equal(r3.docs[0].key, 'cornRustBlightSign');
  assert.ok(r3.pesticides.some(p => p.name === '吡唑醚菌酯' || p.name === '肟菌·戊唑醇'));

  const r4 = kb.searchKb('大风天打药安全间隔期怎么看');
  assert.equal(r4.docs[0].key, 'sprayWeatherPhi');

  const r5 = kb.searchKb('小麦抽穗后刮倒伏了要不要扶起来', { crop: 'wheat' });
  assert.equal(r5.docs[0].key, 'wheatLodging');

  const r6 = kb.searchKb('买农药怎么核对包装三证标签和票据');
  assert.equal(r6.docs[0].key, 'agriInputCheck');

  const r7 = kb.searchKb('返青期小麦纹枯病和腻虫怎么治', { crop: 'wheat' });
  assert.equal(r7.docs[0].key, 'wheatAphidSheath');

  const r8 = kb.searchKb('种肥同播尿素混配怎么防烧苗');
  assert.equal(r8.docs[0].key, 'fertilizerMixBurn');

  // 禁限用药别名与关键词召回
  const rBanAlias = kb.searchKb('地里能不能打24D或者呋喃丹');
  assert.ok(rBanAlias.blocked.some(b => b.name === '2,4-D 丁酯'));
  assert.ok(rBanAlias.blocked.some(b => b.name === '克百威'));

  const rBanAll = kb.searchKb('国家禁用农药有哪些');
  assert.equal(rBanAll.blocked.length, kb.BLOCKED.length);

  // 无关查询不误召回
  const rEmpty = kb.searchKb('xyzqwerty12345', { crop: 'wheat' });
  assert.deepEqual(rEmpty.docs, []);
  assert.deepEqual(rEmpty.pesticides, []);
  assert.deepEqual(rEmpty.blocked, []);

  // limit 生效
  const rLimit = kb.searchKb('小麦除草', { crop: 'wheat', limit: 2 });
  assert.ok(rLimit.docs.length <= 2);
  assert.ok(rLimit.pesticides.length <= 2);
});

test('checkPesticide 识别禁药别名、精确匹配登记药剂与未知药剂', () => {
  assert.equal(kb.checkPesticide('百草枯').level, 'blocked');
  assert.equal(kb.checkPesticide('克芜踪').name, '百草枯');
  assert.equal(kb.checkPesticide('24D').name, '2,4-D 丁酯');
  assert.equal(kb.checkPesticide(' 2,4-d ').name, '2,4-D 丁酯');
  assert.equal(kb.checkPesticide('呋喃丹').name, '克百威');
  assert.equal(kb.checkPesticide('3911').name, '甲拌磷');
  assert.equal(kb.checkPesticide('DDT').name, '滴滴涕');

  // 精确匹配戊唑醇，而非复配药肟菌·戊唑醇
  const tebu = kb.checkPesticide('戊唑醇', 'wheat');
  assert.equal(tebu.level, 'ok');
  assert.equal(tebu.name, '戊唑醇');
  assert.equal(tebu.cropMatched, true);

  const tebuCorn = kb.checkPesticide('戊唑醇', 'corn');
  assert.equal(tebuCorn.level, 'ok');
  assert.equal(tebuCorn.cropMatched, false);

  const mix = kb.checkPesticide('肟菌·戊唑醇', 'corn');
  assert.equal(mix.level, 'ok');
  assert.equal(mix.name, '肟菌·戊唑醇');
  assert.equal(mix.cropMatched, true);

  const unk = kb.checkPesticide('某某神仙水');
  assert.equal(unk.level, 'unknown');
  assert.match(unk.msg, /产品标签/);
});

// ---------- 3. 确定性农资计算工具 ----------

test('calcPesticide 禁药直接拦截，登记药自动取区间并算兑水与桶数', () => {
  const blocked = kb.calcPesticide({ name: '呋喃丹', areaMu: 10 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.error, 'blocked_pesticide');
  assert.equal(blocked.name, '克百威');

  const res = kb.calcPesticide({ name: '戊唑醇', areaMu: 28, tankLiters: 15 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.totalRange, [420, 560]);
  assert.equal(res.totalWaterL, 840);
  assert.equal(res.tanks, 56);
  assert.deepEqual(res.perTankRange, [7.5, 10]);
  assert.equal(res.phiDays, 21);
  assert.equal(res.windMax, 4);
  assert.match(res.note, /标签/);
  assert.match(res.note, /安全间隔期/);
  assert.match(res.formula, /56 桶/);

  // 大量用药自动换算 ml->升 / g->公斤
  const bigMl = kb.calcPesticide({ name: '氰烯菌酯', areaMu: 10 });
  assert.equal(bigMl.ok, true);
  assert.deepEqual(bigMl.totalRange, [1000, 1500]);
  assert.equal(bigMl.totalConverted.unit, '升');
  assert.deepEqual(bigMl.totalConverted.range, [1, 1.5]);

  const bigG = kb.calcPesticide({ name: '苯醚甲环唑', areaMu: 25 });
  assert.equal(bigG.ok, true);
  assert.deepEqual(bigG.totalRange, [1000, 1500]);
  assert.equal(bigG.totalConverted.unit, '公斤');
  assert.deepEqual(bigG.totalConverted.range, [1, 1.5]);

  // 未登记药未传 ratePerMu 返回 rate_required；传入 ratePerMu 后正常计算
  const needRate = kb.calcPesticide({ name: '新登记某药', areaMu: 10 });
  assert.equal(needRate.ok, false);
  assert.equal(needRate.error, 'rate_required');

  const withRate = kb.calcPesticide({ name: '新登记某药', areaMu: 10, ratePerMu: 20, unit: 'ml/亩', waterLPerMu: 40, tankLiters: 20 });
  assert.equal(withRate.ok, true);
  assert.deepEqual(withRate.totalRange, [200, 200]);
  assert.equal(withRate.totalWaterL, 400);
  assert.equal(withRate.tanks, 20);
  assert.deepEqual(withRate.perTankRange, [10, 10]);

  // 非法面积校验
  assert.equal(kb.calcPesticide({ name: '戊唑醇', areaMu: 0 }).error, 'invalid_area');
  assert.equal(kb.calcPesticide({ name: '戊唑醇', areaMu: -3 }).error, 'invalid_area');
});

test('calcFertilizer / calcSeed / calculate 精确计算与路由', () => {
  const f1 = kb.calcFertilizer({ areaMu: 28, rateKgPerMu: 15 });
  assert.equal(f1.ok, true);
  assert.equal(f1.name, '尿素');
  assert.equal(f1.totalKg, 420);
  assert.equal(f1.totalJin, 840);
  assert.equal(f1.bagsExact, 8.4);
  assert.equal(f1.bagsCeil, 9);
  assert.equal(f1.pureNKg, 193.2);
  assert.match(f1.formula, /420 公斤/);

  // 支持按斤/亩换算
  const f2 = kb.calcFertilizer({ name: '复合肥', areaMu: 10, rateJinPerMu: 80, bagKg: 40, nPct: 15 });
  assert.equal(f2.ok, true);
  assert.equal(f2.rateKgPerMu, 40);
  assert.equal(f2.totalKg, 400);
  assert.equal(f2.totalJin, 800);
  assert.equal(f2.bagsExact, 10);
  assert.equal(f2.bagsCeil, 10);
  assert.equal(f2.pureNKg, 60);

  const s1 = kb.calcSeed({ crop: 'wheat', areaMu: 28, seedRateJinPerMu: 25, bagJin: 50 });
  assert.equal(s1.ok, true);
  assert.equal(s1.totalJin, 700);
  assert.equal(s1.totalKg, 350);
  assert.equal(s1.bagsCeil, 14);
  assert.match(s1.formula, /700 斤/);

  const s2 = kb.calcSeed({ crop: 'corn', areaMu: 12, seedRateJinPerMu: 4 });
  assert.equal(s2.ok, true);
  assert.equal(s2.totalJin, 48);
  assert.equal(s2.totalKg, 24);
  assert.equal(s2.bagsCeil, null);

  // calculate 路由
  assert.equal(kb.calculate({ kind: 'pesticide', name: '吡虫啉', areaMu: 10 }).ok, true);
  assert.equal(kb.calculate({ kind: 'fertilizer', areaMu: 10, rateKgPerMu: 10 }).ok, true);
  assert.equal(kb.calculate({ kind: 'seed', areaMu: 10, seedRateJinPerMu: 25 }).ok, true);
  assert.equal(kb.calculate({ kind: 'other' }).error, 'unknown_kind');
});

// ---------- 4. 积温短缺口线性插值与长缺口/边界不外推 ----------

test('growth.actual / current：连续缺测 <= 3 天且前后有实测时线性插值，> 3 天或首尾缺测不外推', () => {
  // 场景 A：1 天短缺口（10, null, 20）-> 插值 15，总 GDD = 45
  resetStore();
  store.plots.save({ id: 'p1', name: '东地', area: 10, lat: 37.1, lng: 122.4 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'wheat', sowDate: D(-2) });
  store.weather.putApi('p1', {
    [D(-2)]: { t: 10, p: 0 },
    [D(-1)]: { t: null, p: 0 },
    [T]: { t: 20, p: 0 }
  }, { fromCloud: true });
  const a1 = growth.actual(store.seasons.get('s1'));
  assert.equal(a1.gdd, 45);
  assert.equal(a1.missing, 1);
  assert.equal(a1.interpolated, 1);
  assert.equal(a1.unfilled, 0);
  const c1 = growth.current(store.seasons.get('s1'), []);
  assert.equal(c1.gdd, 45);
  assert.equal(c1.missing, 1);
  assert.equal(c1.interpolated, 1);
  assert.equal(c1.unfilled, 0);

  // 场景 B：3 天短缺口（10, null, null, null, 20）-> 插值 12.5, 15, 17.5，总 GDD = 75
  resetStore();
  store.plots.save({ id: 'p2', name: '西地', area: 10, lat: 37.1, lng: 122.4 });
  store.seasons.save({ id: 's2', plotId: 'p2', crop: 'wheat', sowDate: D(-4) });
  store.weather.putApi('p2', {
    [D(-4)]: { t: 10, p: 0 },
    [D(-3)]: { t: null, p: 0 },
    [D(-2)]: { t: null, p: 0 },
    [D(-1)]: { t: null, p: 0 },
    [T]: { t: 20, p: 0 }
  }, { fromCloud: true });
  const a2 = growth.actual(store.seasons.get('s2'));
  assert.equal(a2.gdd, 75);
  assert.equal(a2.missing, 3);
  assert.equal(a2.interpolated, 3);
  assert.equal(a2.unfilled, 0);

  // 场景 C：4 天长缺口（10, null*4, 20）-> 不插值，总 GDD = 30
  resetStore();
  store.plots.save({ id: 'p3', name: '南地', area: 10, lat: 37.1, lng: 122.4 });
  store.seasons.save({ id: 's3', plotId: 'p3', crop: 'wheat', sowDate: D(-5) });
  store.weather.putApi('p3', {
    [D(-5)]: { t: 10, p: 0 },
    [T]: { t: 20, p: 0 }
  }, { fromCloud: true });
  const a3 = growth.actual(store.seasons.get('s3'));
  assert.equal(a3.gdd, 30);
  assert.equal(a3.missing, 4);
  assert.equal(a3.interpolated, 0);
  assert.equal(a3.unfilled, 4);
  const c3 = growth.current(store.seasons.get('s3'), []);
  assert.equal(c3.missing, 4);
  assert.equal(c3.interpolated, 0);
  assert.equal(c3.unfilled, 4);

  // 场景 D：首尾缺测不外推 + 中间 2 天短缺口插值
  // D(-5): null (首缺测 unfilled=1), D(-4): 10, D(-3): null, D(-2): null (2天短缺口 interpolated=2 -> 13+16=29), D(-1): 19, T: null (尾缺测 unfilled=1)
  resetStore();
  store.plots.save({ id: 'p4', name: '北地', area: 10, lat: 37.1, lng: 122.4 });
  store.seasons.save({ id: 's4', plotId: 'p4', crop: 'wheat', sowDate: D(-5) });
  store.weather.putApi('p4', {
    [D(-4)]: { t: 10, p: 0 },
    [D(-1)]: { t: 19, p: 0 }
  }, { fromCloud: true });
  const a4 = growth.actual(store.seasons.get('s4'));
  assert.equal(a4.gdd, 10 + 13 + 16 + 19);
  assert.equal(a4.missing, 4);
  assert.equal(a4.interpolated, 2);
  assert.equal(a4.unfilled, 2);
});

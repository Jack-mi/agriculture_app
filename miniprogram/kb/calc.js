// 确定性农资计算工具（纯函数，零外部依赖，小程序与 Node 双端通用）
const { checkPesticide } = require('./search.js');

function round2(n) {
  return Math.round((+n + Number.EPSILON) * 100) / 100;
}

function fmtNum(n) {
  const v = round2(n);
  return String(v);
}

function fmtRange(range, unit) {
  const suffix = unit ? ' ' + unit : '';
  return range[0] === range[1]
    ? fmtNum(range[0]) + suffix
    : fmtNum(range[0]) + '–' + fmtNum(range[1]) + suffix;
}

function stripPerMu(unit) {
  return String(unit || '').trim().replace(/\/亩$/u, '') || 'ml';
}

function convertLargeUnit(range, baseUnit) {
  const u = String(baseUnit || '').toLowerCase();
  const isMl = u === 'ml' || baseUnit === '毫升';
  const isG = u === 'g' || baseUnit === '克';
  if (!isMl && !isG) return null;
  if (range[1] < 1000) return null;
  const targetUnit = isMl ? '升' : '公斤';
  const converted = [round2(range[0] / 1000), round2(range[1] / 1000)];
  return { range: converted, unit: targetUnit, display: fmtRange(converted, targetUnit) };
}

function parsePositiveNumber(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

function parseRateRange(ratePerMu) {
  if (Array.isArray(ratePerMu)) {
    if (ratePerMu.length !== 2) return null;
    const min = parsePositiveNumber(ratePerMu[0]);
    const max = parsePositiveNumber(ratePerMu[1]);
    if (isNaN(min) || isNaN(max) || min > max) return null;
    return [min, max];
  }
  const single = parsePositiveNumber(ratePerMu);
  if (isNaN(single)) return null;
  return [single, single];
}

function calcPesticide(params) {
  const p = params || {};
  const areaMu = parsePositiveNumber(p.areaMu);
  if (isNaN(areaMu)) {
    return { ok: false, error: 'invalid_area', message: '面积（亩）必须大于 0' };
  }

  const tankLiters = p.tankLiters === undefined || p.tankLiters === null || p.tankLiters === ''
    ? 15
    : parsePositiveNumber(p.tankLiters);
  if (isNaN(tankLiters)) {
    return { ok: false, error: 'invalid_tank', message: '喷雾器单桶容量（升）必须大于 0' };
  }

  let record = null;
  if (p.name !== undefined && p.name !== null && String(p.name).trim() !== '') {
    const chk = checkPesticide(p.name);
    if (chk.level === 'blocked') {
      return {
        ok: false,
        blocked: true,
        error: 'blocked_pesticide',
        name: chk.name,
        reason: chk.reason
      };
    }
    if (chk.level === 'ok') record = chk;
  }

  let rateRange = null;
  let resolvedUnit = '';
  const hasExplicitRate = p.ratePerMu !== undefined && p.ratePerMu !== null && p.ratePerMu !== '';
  if (hasExplicitRate) {
    rateRange = parseRateRange(p.ratePerMu);
    if (!rateRange) {
      return { ok: false, error: 'invalid_rate', message: '每亩用量必须大于 0' };
    }
    resolvedUnit = p.unit || (record ? record.unit : 'ml/亩');
  } else if (record && Array.isArray(record.rate) && record.rate.length === 2) {
    rateRange = [record.rate[0], record.rate[1]];
    resolvedUnit = p.unit || record.unit;
  } else {
    return {
      ok: false,
      error: 'rate_required',
      message: '未查到该药登记用量，请提供产品标签上的每亩用量'
    };
  }

  let resolvedWaterLPerMu = 30;
  if (p.waterLPerMu !== undefined && p.waterLPerMu !== null && p.waterLPerMu !== '') {
    const w = parsePositiveNumber(p.waterLPerMu);
    if (isNaN(w)) {
      return { ok: false, error: 'invalid_water', message: '每亩兑水量（升）必须大于 0' };
    }
    resolvedWaterLPerMu = w;
  } else if (record && record.waterLPerMu) {
    resolvedWaterLPerMu = Array.isArray(record.waterLPerMu) ? record.waterLPerMu[0] : record.waterLPerMu;
  }

  const baseUnit = stripPerMu(resolvedUnit);
  const totalRange = [round2(rateRange[0] * areaMu), round2(rateRange[1] * areaMu)];
  const totalConverted = convertLargeUnit(totalRange, baseUnit);
  const totalDisplay = fmtRange(totalRange, baseUnit) + (totalConverted ? '（约 ' + totalConverted.display + '）' : '');

  const totalWaterL = round2(resolvedWaterLPerMu * areaMu);
  const tanks = round2(totalWaterL / tankLiters);
  const tanksCeil = Math.ceil(totalWaterL / tankLiters);
  const perTankRatio = tankLiters / resolvedWaterLPerMu;
  const perTankRange = [round2(rateRange[0] * perTankRatio), round2(rateRange[1] * perTankRatio)];
  const perTankDisplay = fmtRange(perTankRange, baseUnit);

  const formula = [
    '总用药量：' + fmtNum(areaMu) + ' 亩 × ' + fmtRange(rateRange, resolvedUnit) + ' = ' + totalDisplay,
    '总兑水量：' + fmtNum(areaMu) + ' 亩 × ' + fmtNum(resolvedWaterLPerMu) + ' 升/亩 = ' + fmtNum(totalWaterL) + ' 升 ÷ ' + fmtNum(tankLiters) + ' 升/桶 = ' + fmtNum(tanks) + ' 桶',
    '每满桶（' + fmtNum(tankLiters) + ' 升）加药：' + perTankDisplay
  ].join('；');

  const noteParts = ['具体用量与兑水量以所购产品包装标签为准'];
  if (record && record.phiDays) noteParts.push('安全间隔期参考 ' + record.phiDays + ' 天');
  const windMax = record && record.windMax ? record.windMax : 4;
  noteParts.push('施药风速建议不超过 ' + windMax + ' 米/秒，避免高温正午喷雾');
  if (record && record.mixWarn) noteParts.push(record.mixWarn);

  return {
    ok: true,
    kind: 'pesticide',
    name: record ? record.name : String(p.name || '').trim(),
    form: record ? record.form : '',
    areaMu: round2(areaMu),
    rateRange,
    unit: resolvedUnit,
    baseUnit,
    totalRange,
    totalDisplay,
    totalConverted,
    waterLPerMu: round2(resolvedWaterLPerMu),
    totalWaterL,
    tankLiters: round2(tankLiters),
    tanks,
    tanksCeil,
    perTankRange,
    perTankDisplay,
    phiDays: record ? record.phiDays : null,
    windMax,
    mixWarn: record ? record.mixWarn : '',
    formula,
    note: noteParts.join('；') + '。'
  };
}

function calcFertilizer(params) {
  const p = params || {};
  const name = String(p.name || '尿素').trim() || '尿素';
  const areaMu = parsePositiveNumber(p.areaMu);
  if (isNaN(areaMu)) {
    return { ok: false, error: 'invalid_area', message: '面积（亩）必须大于 0' };
  }

  const bagKg = p.bagKg === undefined || p.bagKg === null || p.bagKg === ''
    ? 50
    : parsePositiveNumber(p.bagKg);
  if (isNaN(bagKg)) {
    return { ok: false, error: 'invalid_bag', message: '单袋重量（公斤）必须大于 0' };
  }

  let kgPerMu = NaN;
  if (p.rateKgPerMu !== undefined && p.rateKgPerMu !== null && p.rateKgPerMu !== '') {
    kgPerMu = parsePositiveNumber(p.rateKgPerMu);
    if (isNaN(kgPerMu)) {
      return { ok: false, error: 'invalid_rate', message: '每亩施肥量（公斤）必须大于 0' };
    }
  } else if (p.rateJinPerMu !== undefined && p.rateJinPerMu !== null && p.rateJinPerMu !== '') {
    const jinPerMu = parsePositiveNumber(p.rateJinPerMu);
    if (isNaN(jinPerMu)) {
      return { ok: false, error: 'invalid_rate', message: '每亩施肥量（斤）必须大于 0' };
    }
    kgPerMu = jinPerMu / 2;
  } else {
    return { ok: false, error: 'rate_required', message: '请提供每亩施肥量（rateKgPerMu 或 rateJinPerMu）' };
  }

  let resolvedNPct = null;
  if (p.nPct !== undefined && p.nPct !== null && p.nPct !== '') {
    const n = Number(p.nPct);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      return { ok: false, error: 'invalid_npct', message: '含氮量百分比需在 0–100 之间' };
    }
    resolvedNPct = n;
  } else if (name.includes('尿素')) {
    resolvedNPct = 46;
  }

  const totalKg = round2(kgPerMu * areaMu);
  const totalJin = round2(totalKg * 2);
  const bagsExact = round2(totalKg / bagKg);
  const bagsCeil = Math.ceil(totalKg / bagKg);
  const pureNKg = resolvedNPct !== null ? round2(totalKg * resolvedNPct / 100) : null;

  const formulaParts = [
    fmtNum(areaMu) + ' 亩 × ' + fmtNum(kgPerMu) + ' 公斤/亩 = ' + fmtNum(totalKg) + ' 公斤（' + fmtNum(totalJin) + ' 斤）',
    '按 ' + fmtNum(bagKg) + ' 公斤/袋计需 ' + fmtNum(bagsExact) + ' 袋（备料 ' + bagsCeil + ' 袋）'
  ];
  if (pureNKg !== null) {
    formulaParts.push('含氮 ' + fmtNum(resolvedNPct) + '% 折纯氮 ' + fmtNum(pureNKg) + ' 公斤');
  }

  return {
    ok: true,
    kind: 'fertilizer',
    name,
    areaMu: round2(areaMu),
    rateKgPerMu: round2(kgPerMu),
    rateJinPerMu: round2(kgPerMu * 2),
    bagKg: round2(bagKg),
    totalKg,
    totalJin,
    bagsExact,
    bagsCeil,
    nPct: resolvedNPct,
    pureNKg,
    formula: formulaParts.join('；'),
    note: '具体施肥量结合测土配方、底墒与苗情调整；种肥同播须侧深隔离 5 厘米以上防烧苗。'
  };
}

function calcSeed(params) {
  const p = params || {};
  const crop = String(p.crop || 'wheat').trim() || 'wheat';
  const areaMu = parsePositiveNumber(p.areaMu);
  if (isNaN(areaMu)) {
    return { ok: false, error: 'invalid_area', message: '面积（亩）必须大于 0' };
  }

  const seedRateJinPerMu = parsePositiveNumber(p.seedRateJinPerMu);
  if (isNaN(seedRateJinPerMu)) {
    return { ok: false, error: 'rate_required', message: '请提供有效的每亩播量（斤/亩）' };
  }

  const bagJinRaw = p.bagJin === undefined || p.bagJin === null || p.bagJin === '' ? 0 : Number(p.bagJin);
  if (!Number.isFinite(bagJinRaw) || bagJinRaw < 0) {
    return { ok: false, error: 'invalid_bag', message: '单袋重量（斤）不能为负数' };
  }

  const totalJin = round2(seedRateJinPerMu * areaMu);
  const totalKg = round2(totalJin / 2);
  const bagsExact = bagJinRaw > 0 ? round2(totalJin / bagJinRaw) : null;
  const bagsCeil = bagJinRaw > 0 ? Math.ceil(totalJin / bagJinRaw) : null;

  const formulaParts = [
    fmtNum(areaMu) + ' 亩 × ' + fmtNum(seedRateJinPerMu) + ' 斤/亩 = ' + fmtNum(totalJin) + ' 斤（' + fmtNum(totalKg) + ' 公斤）'
  ];
  if (bagsCeil !== null) {
    formulaParts.push('按 ' + fmtNum(bagJinRaw) + ' 斤/袋计需 ' + fmtNum(bagsExact) + ' 袋（备料 ' + bagsCeil + ' 袋）');
  }

  return {
    ok: true,
    kind: 'seed',
    crop,
    areaMu: round2(areaMu),
    seedRateJinPerMu: round2(seedRateJinPerMu),
    totalJin,
    totalKg,
    bagJin: round2(bagJinRaw),
    bagsExact,
    bagsCeil,
    formula: formulaParts.join('；'),
    note: '实际播量按品种千粒重、发芽率和播期早晚微调，晚播适当增播。'
  };
}

function calculate(params) {
  if (!params || typeof params !== 'object') {
    return { ok: false, error: 'invalid_params', message: '缺少计算参数' };
  }
  if (params.kind === 'pesticide') return calcPesticide(params);
  if (params.kind === 'fertilizer') return calcFertilizer(params);
  if (params.kind === 'seed') return calcSeed(params);
  return { ok: false, error: 'unknown_kind', message: '不支持的计算类型，仅支持 pesticide / fertilizer / seed' };
}

module.exports = { calcPesticide, calcFertilizer, calcSeed, calculate };

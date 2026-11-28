// 开季回补 / 「重新获取天气」按钮：为某地块拉取 [start, end] 的逐日天气并写入 weather 集合。
// src=manual（用户手工修正）的记录永不覆盖。
// 安全（2026-10-06 加固）：只能操作本人地块；写入的 weather 文档带 _openid，
// 否则「仅创建者可读写」权限下客户端和 advisorAgent 都读不到这些记录。
const cloud = require('wx-server-sdk');
const meteo = require('./meteo.js');
const auth = require('./auth');
const { coordinateSystemForPlot } = require('./weather-position');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

function transactionConflict(error) {
  const code = error.code === undefined ? error.errCode : error.code;
  return code === undefined
    ? /DATABASE_TRANSACTION_CONFLICT|TransactionConflict|-501001/i.test(String(error.message || '') + ' ' + String(error.errMsg || ''))
    : /^(DATABASE_TRANSACTION_CONFLICT|TransactionConflict|-501001)$/i.test(String(code));
}

async function runTransaction(callback, deadline) {
  for (let attempt = 0; ; attempt++) {
    try { return await db.runTransaction(callback); }
    catch (error) {
      if (!transactionConflict(error) || attempt >= 5) throw error;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Object.assign(new Error('weather deadline exceeded'), { code: 'timeout' });
      await new Promise(resolve => setTimeout(resolve, Math.min(30 * (attempt + 1) + Math.floor(Math.random() * 30), remaining)));
      if (Date.now() >= deadline) throw Object.assign(new Error('weather deadline exceeded'), { code: 'timeout' });
    }
  }
}

exports.main = async (event) => {
  const startedAt = Date.now();
  // 每次请求输出一行结构化日志：结果、原因、写入天数与耗时。不含 key、openid、plotId 和完整坐标。
  const trace = outcome => {
    try {
      console.log(JSON.stringify({
        evt: 'weatherBackfill',
        ok: !!outcome.ok,
        reason: outcome.reason || '',
        added: outcome.added || 0,
        days: outcome.map ? Object.keys(outcome.map).length : 0,
        ms: Date.now() - startedAt,
      }));
    } catch (error) {}
    return outcome;
  };

  const { plotId, start, end, expectedOpenid } = event || {};
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (typeof plotId !== 'string' || !plotId || plotId.length > 160 || !validDate(start) || !validDate(end) || start > end || (Date.parse(end) - Date.parse(start)) / 86400000 > 732) return trace({ ok: false, reason: 'badargs', map: {} });
  const openid = (cloud.getWXContext() || {}).OPENID || '';
  if (!openid) return trace({ ok: false, reason: 'noauth', map: {} });
  try { await auth.verify(db, openid, event); }
  catch (error) { return trace({ ok: false, reason: error.code || 'storage', map: {} }); }

  const plots = await db.collection('plots').where({ _id: plotId, _openid: openid }).limit(1).get();
  const plot = plots.data[0];
  if (!plot) return trace({ ok: false, reason: 'forbidden', map: {} });
  if (plot.lat === undefined || plot.lat === null || plot.lat === '' || plot.lng === undefined || plot.lng === null || plot.lng === '' || !Number.isFinite(Number(plot.lat)) || !Number.isFinite(Number(plot.lng)) || Math.abs(Number(plot.lat)) > 90 || Math.abs(Number(plot.lng)) > 180) {
    return trace({ ok: false, reason: 'nolocation', map: {} });
  }

  const deadline = Date.now() + 15000;
  let map;
  try { map = await meteo.fetchRange(plot.lat, plot.lng, start, end, coordinateSystemForPlot(plot)); }
  catch (error) { return trace({ ok: false, reason: error.code || 'upstream', map: {} }); }
  const dates = Object.keys(map);
  if (!dates.length) return trace({ ok: false, reason: 'upstream', map: {} });

  const saved = {};
  let added = 0;
  for (const date of dates.sort()) {
    if (Date.now() >= deadline) return trace({ ok: false, reason: 'timeout', added, map: saved });
    try {
      const value = await runTransaction(async txn => {
        await auth.touch(txn, openid, event);
        let previous;
        try { previous = (await txn.collection('weather').doc(plotId + '@' + date).get()).data; }
        catch (error) {
          if (error.errCode !== -502005 && error.code !== 'DOCUMENT_NOT_FOUND' && !/document.*(?:not exist|not found)/i.test(error.message || '')) throw error;
        }
        if (previous && previous._openid !== openid) throw new Error('weather ownership mismatch');
        if (previous && (previous.src === 'manual' || previous.t === map[date].t && previous.p === map[date].p && previous.wind === map[date].wind)) return { date, record: previous, written: false };
        const record = Object.assign({ _openid: openid, plotId, date, src: 'api', updatedAt: Date.now() }, map[date]);
        await txn.collection('weather').doc(plotId + '@' + date).set({ data: record });
        return { date, record, written: true };
      }, deadline);
      saved[value.date] = value.record;
      if (value.written) added++;
    } catch (error) {
      return trace({ ok: false, reason: error.code || 'storage', added, map: saved });
    }
  }
  return trace({ ok: true, added, map: saved });
};

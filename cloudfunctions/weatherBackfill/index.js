// 开季回补 / 「重新获取天气」按钮：为某地块拉取 [start, end] 的逐日天气并写入 weather 集合。
// src=manual（用户手工修正）的记录永不覆盖。
// 安全（2026-10-06 加固）：只能操作本人地块；写入的 weather 文档带 _openid，
// 否则「仅创建者可读写」权限下客户端和 advisorAgent 都读不到这些记录。
const cloud = require('wx-server-sdk');
const meteo = require('./meteo.js');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

exports.main = async (event) => {
  const { plotId, start, end, expectedOpenid } = event || {};
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (typeof plotId !== 'string' || !plotId || plotId.length > 160 || !validDate(start) || !validDate(end) || start > end || (Date.parse(end) - Date.parse(start)) / 86400000 > 732) return { ok: false, reason: 'badargs', map: {} };
  const openid = (cloud.getWXContext() || {}).OPENID || '';
  if (!openid) return { ok: false, reason: 'noauth', map: {} };
  if (expectedOpenid && expectedOpenid !== openid) return { ok: false, reason: 'account_changed', map: {} };

  const plots = await db.collection('plots').where({ _id: plotId, _openid: openid }).limit(1).get();
  const plot = plots.data[0];
  if (!plot) return { ok: false, reason: 'forbidden', map: {} };
  if (plot.lat === undefined || plot.lat === null || plot.lat === '' || plot.lng === undefined || plot.lng === null || plot.lng === '' || !Number.isFinite(Number(plot.lat)) || !Number.isFinite(Number(plot.lng)) || Math.abs(Number(plot.lat)) > 90 || Math.abs(Number(plot.lng)) > 180) {
    return { ok: false, reason: 'nolocation', map: {} };
  }

  const deadline = Date.now() + 15000;
  const map = await meteo.fetchRange(plot.lat, plot.lng, start, end);
  const dates = Object.keys(map);
  if (!dates.length) return { ok: false, reason: 'upstream', map: {} };

  const saved = {};
  let added = 0;
  for (let offset = 0; offset < dates.length; offset += 5) {
    if (Date.now() >= deadline) return { ok: false, reason: 'timeout', added, map: saved };
    const batch = await Promise.allSettled(dates.slice(offset, offset + 5).map(date => db.runTransaction(async txn => {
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
    })));
    batch.forEach(result => {
      if (result.status !== 'fulfilled') return;
      const value = result.value;
      saved[value.date] = value.record;
      if (value.written) added++;
    });
    if (batch.some(result => result.status === 'rejected')) return { ok: false, reason: 'storage', added, map: saved };
  }
  return { ok: true, added, map: saved };
};

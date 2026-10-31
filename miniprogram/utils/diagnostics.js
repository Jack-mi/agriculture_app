const info = require('./error-info.js');
const seen = new Map();
const rates = new Map();
const WINDOW = 5 * 60 * 1000;
let timer;

function report(stage, error, metadata) {
  try {
    const details = metadata || {};
    const account = wx.getStorageSync('guyuji_openid') || '';
    if (details.owner !== undefined && details.owner !== account) return null;
    const reason = String(error && (error.code || error.reason || error.errMsg || error.message) || error || '');
    if (/^(?:account_changed|local_owner_required|noauth|thread_deleted)$/.test(reason) || /\bcancel\b|用户取消/i.test(reason)) return null;
    const diagnostic = info.valid(details.diagnostic) ? details.diagnostic : info.build(error, stage);
    if (!diagnostic) return null;
    const now = Date.now();
    for (const [key, at] of seen) if (now - at >= WINDOW) seen.delete(key);
    const key = JSON.stringify([account, diagnostic.stage, diagnostic.code, diagnostic.nativeCode || '', diagnostic.httpStatus || '', diagnostic.code === 'conflict' ? '' : diagnostic.errorType || '', details.entityType || '', details.entityId || '', details.reqId || '']);
    if (seen.has(key)) return null;
    const rate = rates.get(account) || { start: now, count: 0 };
    if (now - rate.start >= 60000) { rate.start = now; rate.count = 0; }
    if (rate.count >= 20) return null;
    rate.count++;
    rates.set(account, rate);
    seen.set(key, now);
    if (seen.size > 200) seen.delete(seen.keys().next().value);
    if (rates.size > 20) rates.delete(rates.keys().next().value);
    const eventId = account && details.persist !== false ? require('./activity.js').record('runtime_error', Object.assign({}, details, { diagnostic, source: 'system', status: diagnostic.code === 'conflict' ? 'conflict' : 'failed' })) : null;
    if (eventId && typeof setTimeout === 'function' && !timer) {
      timer = setTimeout(() => { timer = null; try { require('./activity.js').flush().catch(() => null); } catch (ignored) {} }, 2000);
    }
    try {
      const logger = wx.getRealtimeLogManager && wx.getRealtimeLogManager();
      if (logger) {
        const data = { eventId: eventId || '', diagnostic };
        if (diagnostic.code === 'conflict' && logger.warn) logger.warn('agriculture.error', data);
        else if (logger.error) logger.error('agriculture.error', data);
      }
    } catch (ignored) {}
    return eventId;
  } catch (ignored) { return null; }
}

module.exports = { report };

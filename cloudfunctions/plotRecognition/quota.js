const auth = require('./auth');

const DAILY_CAP = 20;

function quotaId(openid, now) {
  const day = new Date(now() + 8 * 3600e3).toISOString().slice(0, 10);
  return 'rl_plot_recognition_' + openid + '_' + day;
}

async function consume(db, openid, event, options = {}) {
  const cap = options.cap || DAILY_CAP, now = options.now || Date.now;
  const id = quotaId(openid, now);
  return db.runTransaction(async txn => {
    await auth.touch(txn, openid, event);
    const access = await auth.read(txn, 'config', 'advisor_test_access_' + openid);
    const unlimited = access && access._openid === openid && access.unlimitedDailyRequests === true;
    const previous = await auth.read(txn, 'config', id);
    const count = previous && previous.n || 0;
    if (!unlimited && count >= cap) auth.fail('ratelimit');
    if (!unlimited) await txn.collection('config').doc(id).set({ data: { _openid: openid, n: count + 1, updatedAt: now() } });
    return { unlimited, used: unlimited ? count : count + 1 };
  });
}

module.exports = { consume, quotaId, DAILY_CAP };

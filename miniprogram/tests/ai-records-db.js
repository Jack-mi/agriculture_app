function clone(value) { return JSON.parse(JSON.stringify(value)); }
function createDatabase() {
  let rows = {};
  let lock = Promise.resolve();
  const command = { lt: value => ({ operator: 'lt', value }), lte: value => ({ operator: 'lte', value }), gt: value => ({ operator: 'gt', value }), gte: value => ({ operator: 'gte', value }), and: (...values) => ({ operator: 'and', values }) };
  function matches(actual, expected) {
    if (!expected || !expected.operator) return actual === expected;
    if (expected.operator === 'and') return expected.values.every(value => matches(actual, value));
    if (expected.operator === 'lt') return actual < expected.value;
    if (expected.operator === 'lte') return actual <= expected.value;
    if (expected.operator === 'gte') return actual >= expected.value;
    return actual > expected.value;
  }
  function collection(name) {
    if (!rows[name]) rows[name] = {};
    function query(filter, orders, count) {
      return {
        where(value) { return query(value, orders, count); },
        orderBy(field, direction) { return query(filter, orders.concat([[field, direction]]), count); },
        limit(value) { return query(filter, orders, value); },
        async get() {
          let values = Object.values(rows[name]).filter(record => Object.entries(filter).every(([field, expected]) => matches(record[field], expected)));
          values.sort((left, right) => {
            for (const [field, direction] of orders) { if (left[field] !== right[field]) return (left[field] < right[field] ? -1 : 1) * (direction === 'desc' ? -1 : 1); }
            return 0;
          });
          return { data: clone(values.slice(0, count)) };
        },
        async count() { return { total: (await query(filter, orders, Infinity).get()).data.length }; },
        async remove() { const selected = await this.get(); selected.data.forEach(record => delete rows[name][record._id]); return { stats: { removed: selected.data.length } }; }
      };
    }
    return Object.assign(query({}, [], Infinity), {
      doc(docId) {
        return {
          async get() { if (!rows[name][docId]) { const error = new Error('document not found'); error.code = 'DOCUMENT_NOT_FOUND'; throw error; } return { data: clone(rows[name][docId]) }; },
          async set({ data }) { if (Object.hasOwn(data, '_id')) { const error = new Error('document.set invalid parameters: cannot update _id'); error.errCode = -501007; throw error; } rows[name][docId] = Object.assign(clone(data), { _id: docId }); return {}; },
          async update({ data }) {
            if (!rows[name][docId]) throw Object.assign(new Error('document not found'), { code: 'DOCUMENT_NOT_FOUND' });
            Object.entries(data).forEach(([key, value]) => {
              const parts = key.split('.'); let target = rows[name][docId];
              for (const part of parts.slice(0, -1)) target = target[part] || (target[part] = {});
              target[parts[parts.length - 1]] = clone(value);
            });
            return {};
          },
          async remove() { delete rows[name][docId]; return {}; }
        };
      }
    });
  }
  const database = {
    command,
    collection,
    runTransaction(callback) {
      const job = lock.then(async () => {
        const before = clone(rows);
        try { return await callback(database); } catch (error) { rows = before; throw error; }
      });
      lock = job.catch(() => {});
      return job;
    },
    dump(name) { return clone(Object.values(rows[name] || {})); }
  };
  return database;
}
function createAuthenticatedService(db, clock) {
  const service = require('../../cloudfunctions/userRecords/service').createService(db, clock);
  const dispatch = service.dispatch;
  service.dispatch = async (owner, event) => {
    const token = require('node:crypto').createHash('sha256').update(owner).digest('hex');
    const userId = 'fixture_' + owner;
    if (!db.dump('users').some(user => user._id === userId)) await db.collection('users').doc(userId).set({ data: { _openid: owner, status: 'active', version: 1 } });
    await db.collection('config').doc('session_' + require('../../cloudfunctions/login/auth').digest(token)).set({ data: { _openid: owner, userId, expiresAt: Date.now() + 86400000 } });
    return dispatch(owner, Object.assign({ expectedOpenid: owner, sessionToken: token }, event));
  };
  return service;
}
module.exports = { createDatabase, createAuthenticatedService };

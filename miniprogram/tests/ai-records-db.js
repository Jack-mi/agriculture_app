function clone(value) { return JSON.parse(JSON.stringify(value)); }
function createDatabase() {
  let rows = {};
  let lock = Promise.resolve();
  const command = { lt: value => ({ operator: 'lt', value }), lte: value => ({ operator: 'lte', value }), gt: value => ({ operator: 'gt', value }) };
  function collection(name) {
    if (!rows[name]) rows[name] = {};
    function query(filter, orders, count) {
      return {
        where(value) { return query(value, orders, count); },
        orderBy(field, direction) { return query(filter, orders.concat([[field, direction]]), count); },
        limit(value) { return query(filter, orders, value); },
        async get() {
          let values = Object.values(rows[name]).filter(record => Object.entries(filter).every(([field, expected]) => expected && expected.operator ? expected.operator === 'lt' ? record[field] < expected.value : expected.operator === 'lte' ? record[field] <= expected.value : record[field] > expected.value : record[field] === expected));
          values.sort((left, right) => {
            for (const [field, direction] of orders) { if (left[field] !== right[field]) return (left[field] < right[field] ? -1 : 1) * (direction === 'desc' ? -1 : 1); }
            return 0;
          });
          return { data: clone(values.slice(0, count)) };
        },
        async remove() { const selected = await this.get(); selected.data.forEach(record => delete rows[name][record._id]); return { stats: { removed: selected.data.length } }; }
      };
    }
    return Object.assign(query({}, [], Infinity), {
      doc(docId) {
        return {
          async get() { if (!rows[name][docId]) { const error = new Error('document not found'); error.code = 'DOCUMENT_NOT_FOUND'; throw error; } return { data: clone(rows[name][docId]) }; },
          async set({ data }) { if (Object.hasOwn(data, '_id')) { const error = new Error('document.set invalid parameters: cannot update _id'); error.errCode = -501007; throw error; } rows[name][docId] = Object.assign(clone(data), { _id: docId }); return {}; },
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
module.exports = { createDatabase };

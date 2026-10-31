function clone(value) { return JSON.parse(JSON.stringify(value)); }

function createAccountDatabase() {
  const rows = {};
  const command = {
    lte: value => ({ operator: 'lte', value }),
    inc: value => ({ operator: 'inc', value })
  };
  function matches(record, filter) {
    return Object.entries(filter || {}).every(([field, expected]) => {
      const actual = field === '_id' ? record._id : record[field];
      if (expected && expected.__regex) return expected.__regex.test(actual);
      if (expected && expected.operator === 'lte') return actual <= expected.value;
      return actual === expected;
    });
  }
  function collection(name) {
    if (!rows[name]) rows[name] = {};
    function query(filter = {}, offset = 0, count = Infinity) {
      return {
        where(value) { return query(value, offset, count); },
        skip(value) { return query(filter, value, count); },
        limit(value) { return query(filter, offset, value); },
        async get() { return { data: clone(Object.values(rows[name]).filter(record => matches(record, filter)).slice(offset, offset + count)) }; },
        async count() { return { total: Object.values(rows[name]).filter(record => matches(record, filter)).length }; },
        async remove() {
          const selected = Object.values(rows[name]).filter(record => matches(record, filter));
          selected.forEach(record => delete rows[name][record._id]);
          return { stats: { removed: selected.length } };
        }
      };
    }
    return Object.assign(query(), {
      async add({ data }) {
        const id = 'id_' + Math.random().toString(36).slice(2);
        rows[name][id] = Object.assign(clone(data), { _id: id });
        return { _id: id };
      },
      doc(id) {
        return {
          async get() {
            if (!rows[name][id]) { const error = new Error('document not found'); error.code = 'DOCUMENT_NOT_FOUND'; throw error; }
            return { data: clone(rows[name][id]) };
          },
          async set({ data }) { rows[name][id] = Object.assign(clone(data), { _id: id }); return {}; },
          async update({ data }) {
            if (!rows[name][id]) { const error = new Error('document not found'); error.code = 'DOCUMENT_NOT_FOUND'; throw error; }
            Object.entries(data).forEach(([key, value]) => {
              if (key.includes('.')) {
                const [parent, child] = key.split('.');
                rows[name][id][parent] = rows[name][id][parent] || {};
                rows[name][id][parent][child] = value && value.operator === 'inc' ? (rows[name][id][parent][child] || 0) + value.value : value;
              } else if (value && value.operator === 'inc') rows[name][id][key] = (rows[name][id][key] || 0) + value.value;
              else rows[name][id][key] = clone(value);
            });
            return {};
          },
          async remove() { delete rows[name][id]; return {}; }
        };
      }
    });
  }
  return {
    command,
    RegExp: ({ regexp }) => ({ __regex: new RegExp(regexp) }),
    collection,
    dump(name) { return clone(Object.values(rows[name] || {})); }
  };
}

module.exports = { createAccountDatabase };

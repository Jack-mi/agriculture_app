function clone(value) { return JSON.parse(JSON.stringify(value)); }

function createAccountDatabase() {
  const rows = {};
  const command = {
    gt: value => ({ operator: 'gt', value }),
    lte: value => ({ operator: 'lte', value }),
    inc: value => ({ operator: 'inc', value })
  };
  function matches(record, filter) {
    return Object.entries(filter || {}).every(([field, expected]) => {
      if (field === 'attachments.fileID') return (record.attachments || []).some(item => item.fileID === expected);
      const actual = field === '_id' ? record._id : record[field];
      if (expected && expected.__regex) return expected.__regex.test(actual);
      if (expected && expected.operator === 'lte') return actual <= expected.value;
      if (expected && expected.operator === 'gt') return actual > expected.value;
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
        orderBy() { return query(filter, offset, count); },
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
  let lock = Promise.resolve();
  const database = {
    command,
    RegExp: ({ regexp }) => ({ __regex: new RegExp(regexp) }),
    collection,
    runTransaction(callback) {
      const job = lock.then(async () => {
        const before = clone(rows);
        try { return await callback(database); }
        catch (error) { Object.keys(rows).forEach(key => delete rows[key]); Object.assign(rows, before); throw error; }
      });
      lock = job.catch(() => {});
      return job;
    },
    dump(name) { return clone(Object.values(rows[name] || {})); }
  };
  return database;
}

function clientFixture() {
  const fs = require('node:fs'), vm = require('node:vm'), Module = require('node:module');
  const filename = require.resolve('../utils/auth');
  const module = { exports: {} };
  const wx = new Proxy({}, { get: (_, key) => global.wx && global.wx[key] });
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.acceptFixture = accept; module.exports.invalidateFixture = invalidate;', {
    module, wx, require: Module.createRequire(filename), Date, Promise, setTimeout, clearTimeout, Page: global.Page
  }, { filename });
  require.cache[filename] = { id: filename, filename, loaded: true, exports: module.exports };
  return module.exports;
}
function authenticate(owner = 'test-user', status = 'active') {
  const filename = require.resolve('../utils/auth');
  if (!require.cache[filename] || !require.cache[filename].exports.acceptFixture) clientFixture();
  const auth = require('../utils/auth');
  if (auth.state().openid && auth.state().openid !== owner) auth.invalidateFixture('checking');
  const now = Date.now();
  auth.acceptFixture({ ok: true, openid: owner, accountStatus: status, sessionToken: 'a'.repeat(64), expiresAt: now + 86400000, serverTime: now }, auth.state().generation);
  return auth;
}
module.exports = { createAccountDatabase, clientFixture, authenticate };

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domain = require('../utils/business-domain');

function harness() {
  const session = { openid: 'one', generation: 1, token: 'original' }, modals = [], writes = [];
  const record = { id: 'season', deletedAt: 1, plotId: 'plot' };
  const store = {
    businessDomain: domain,
    db: () => ({ seasons: [record], costs: [], logs: [], tasks: [] }),
    trash: { restore: (col, id) => { writes.push({ col, id }); return { ok: true }; } },
    executeBusiness: (type, payload) => { writes.push({ type, payload }); return { ok: true }; }
  };
  const auth = { requireSession: () => ({ ...session }), check: original => assert.deepEqual(original, session) };
  let definition;
  const filename = path.join(__dirname, '../subpackages/finance/trash/trash.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: value => { definition = value; },
    require: request => request.endsWith('/store.js') ? store : request.endsWith('/auth.js') ? auth : request.endsWith('/util.js') ? { toast() {} } : {},
    wx: { showModal: options => modals.push(options) }
  }, { filename });
  const page = Object.assign({}, definition, { data: structuredClone(definition.data), setData() {}, render() {} });
  return { page, record, session, modals, writes };
}

test('restore confirmation can cancel and rejects changed accounts or records', () => {
  let f = harness(); f.page.restore({ currentTarget: { dataset: { col: 'seasons', id: 'season' } } }); f.modals.at(-1).success({ confirm: false }); assert.equal(f.writes.length, 0);
  for (const change of [f => { f.session.openid = 'two'; }, f => { f.record.plotId = 'other'; }, f => { delete f.record.deletedAt; }]) {
    f = harness(); f.page.restore({ currentTarget: { dataset: { col: 'seasons', id: 'season' } } }); change(f); f.modals.at(-1).success({ confirm: true }); assert.equal(f.writes.length, 0);
  }
  f = harness(); f.page.restore({ currentTarget: { dataset: { col: 'seasons', id: 'season' } } }); f.modals.at(-1).success({ confirm: true });
  assert.deepEqual(f.writes, [{ col: 'seasons', id: 'season' }]);
});

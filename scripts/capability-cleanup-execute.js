'use strict';

const assert = require('node:assert/strict');
const { readPages } = require('./cloud-admin');
const domain = require('../miniprogram/utils/business-domain');

const tagFields = ['stock', 'stockMoves', 'accounts', 'recurring', 'templates', 'log'];
const tagId = row => String(row.id || row.key || row.name || domain.fingerprint(row));

function cleanTags(current, inventory, baseline) {
  if (!current) return current;
  const next = JSON.parse(JSON.stringify(current));
  for (const field of tagFields) {
    const additions = new Set(inventory.tags.additions.filter(row => row.field === field).map(row => row.id));
    if (additions.size) next[field] = (next[field] || []).filter(row => !additions.has(tagId(row)));
    for (const original of inventory.tags.originalObjects.filter(row => row.field === field)) {
      const rows = next[field] || (next[field] = []);
      const index = rows.findIndex(row => tagId(row) === original.id);
      if (index >= 0 && domain.version(rows[index]) !== original.fingerprint) rows[index] = JSON.parse(JSON.stringify(baseline[field].find(row => tagId(row) === original.id)));
    }
  }
  if (baseline.cost) next.cost = JSON.parse(JSON.stringify(baseline.cost));
  if (baseline.income) next.income = JSON.parse(JSON.stringify(baseline.income));
  return next;
}

async function executeInventory({ inventory, admin, evaluate, baselineTags, apply = false }) {
  const summary = { mode: apply && !inventory.blocked.length ? 'execute' : 'dry-run', owner: inventory.owner, business: inventory.business.length, config: inventory.config.length, requests: inventory.reqIds.length, actions: inventory.actionIds.length, threads: inventory.threadKeys.length, blocked: inventory.blocked.length };
  if (!apply || inventory.blocked.length) return summary;
  assert.ok(evaluate, 'AUTHENTICATED_RUNTIME_REQUIRED');
  const identity = await evaluate('function(){const a=require("utils/auth.js").state(),s=require("utils/store.js");return {owner:a.openid,status:a.status,pending:s.outbox().length,commands:s.business.pending().length};}');
  assert.equal(identity.owner, inventory.owner, 'CLEANUP_ACCOUNT_CHANGED');
  assert.equal(identity.status, 'authenticated', 'CLEANUP_AUTH_REQUIRED');
  assert.equal(identity.pending + identity.commands, 0, 'CLEANUP_PENDING_OPERATIONS');
  assert.ok(baselineTags, 'ORIGINAL_TAGS_BASELINE_REQUIRED');
  const baseline = JSON.parse(JSON.stringify(baselineTags));
  const cache = new Map();
  const collections = new Set([...inventory.business.map(row => row.collection), 'config', 'advisorRequests', 'advisorActions', 'advisorProgress', 'userEvents', 'advisorMessages', 'advisorThreads', 'tags']);
  for (const collection of collections) cache.set(collection, await readPages((offset, limit) => admin.query('db.collection(' + JSON.stringify(collection) + ').where(' + JSON.stringify({ _openid: inventory.owner }) + ').orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()'), row => row._id));
  const queryRows = (collection, filter) => (cache.get(collection) || []).filter(row => Object.entries(filter).every(([field, value]) => row[field] === value));
  const remove = async (collection, row) => {
    assert.equal(row._openid, inventory.owner, 'CLEANUP_OWNER_MISMATCH');
    const filter = { _id: row._id, _openid: inventory.owner, ...(row.updatedAt !== undefined ? { updatedAt: row.updatedAt } : {}) };
    await admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection(' + JSON.stringify(collection) + ').where(' + JSON.stringify(filter) + ').remove()' });
    cache.set(collection, cache.get(collection).filter(item => item._id !== row._id));
    assert.equal(queryRows(collection, { _id: row._id }).length, 0, 'CLEANUP_CONDITIONAL_DELETE_NOT_APPLIED:' + collection + ':' + row._id);
  };
  for (const action of queryRows('advisorActions', {}).filter(row => ['claimed', 'prepared', 'cloudClaimed'].includes(row.status))) {
    const result = await evaluate('async function(){return (await require("utils/auth.js").call({name:"userRecords",data:{action:"cancelBusinessAction",actionId:' + JSON.stringify(action.actionId) + ',claimToken:' + JSON.stringify(action.claimToken) + '}})).result;}');
    assert.equal(result.status, 'cancelled', 'CLEANUP_ACTION_NOT_CANCELLED:' + action.actionId);
  }
  for (const handle of inventory.business) for (const row of queryRows(handle.collection, { id: handle.id })) await remove(handle.collection, row);
  for (const handle of inventory.config) for (const row of queryRows('config', { commandId: handle.id })) await remove('config', row);
  for (const reqId of inventory.reqIds) for (const collection of ['advisorRequests', 'advisorActions', 'advisorProgress', 'userEvents']) for (const row of queryRows(collection, { reqId })) await remove(collection, row);
  for (const actionId of inventory.actionIds) for (const row of queryRows('advisorActions', { actionId })) await remove('advisorActions', row);
  for (const threadKey of inventory.threadKeys) for (const collection of ['advisorMessages', 'advisorThreads']) for (const row of queryRows(collection, { threadKey })) await remove(collection, row);
  const currentTags = queryRows('tags', {})[0];
  const cleanedTags = cleanTags(currentTags, inventory, baseline);
  if (currentTags && domain.fingerprint(cleanedTags) !== domain.fingerprint(currentTags)) {
    const patch = {};
    for (const field of [...tagFields, 'cost', 'income']) if (baseline[field] !== undefined || inventory.tags.additions.some(row => row.field === field)) patch[field] = cleanedTags[field];
    await admin.wx('/tcb/databaseupdate', { env: admin.env, query: 'db.collection("tags").where(' + JSON.stringify({ _id: currentTags._id, _openid: inventory.owner, updatedAt: currentTags.updatedAt }) + ').update({data:' + JSON.stringify(patch) + '})' });
  }
  const localTags = { ...cleanedTags }; delete localTags._id; delete localTags._openid;
  await evaluate('async function(){const s=require("utils/store.js"),created=new Set(' + JSON.stringify(inventory.business.map(row => row.collection + ':' + row.id)) + '),commandIds=new Set(' + JSON.stringify(inventory.commandIds) + '),reqIds=new Set(' + JSON.stringify(inventory.reqIds) + '),actionIds=new Set(' + JSON.stringify(inventory.actionIds) + '),threadKeys=new Set(' + JSON.stringify(inventory.threadKeys) + '),localKeys=' + JSON.stringify(inventory.localStorageKeys) + ';s.updateSync(data=>{for(const name of ' + JSON.stringify(domain.COLLECTIONS.filter(name => !['tags', 'weather'].includes(name))) + ')data[name]=(data[name]||[]).filter(row=>!created.has(name+":"+row.id));data._outbox=(data._outbox||[]).filter(entry=>!created.has(entry.col+":"+entry.id));data._commandJournal=(data._commandJournal||[]).filter(entry=>!commandIds.has(entry.command.commandId));data.tags=' + JSON.stringify(localTags) + ';return true;});const key=require("utils/chatlog.js").PREFIX+' + JSON.stringify(inventory.owner) + ',pack=wx.getStorageSync(key);if(pack){for(const threadKey of threadKeys){delete pack.threads[threadKey];if(pack.drafts)delete pack.drafts[threadKey];}for(const [actionId,receipt]of Object.entries(pack.actions||{}))if(actionIds.has(actionId)||commandIds.has(receipt.commandId))delete pack.actions[actionId];pack.outbox=(pack.outbox||[]).filter(entry=>!threadKeys.has(entry.threadKey)&&!reqIds.has(entry.reqId));wx.setStorageSync(key,pack);}for(const key of localKeys)wx.removeStorageSync(key);const eventKey="guyuji_activity_pending_v2_"+' + JSON.stringify(inventory.owner) + ';wx.setStorageSync(eventKey,(wx.getStorageSync(eventKey)||[]).filter(event=>!reqIds.has(event.reqId)));return true;}');
  const remaining = [];
  for (const handle of inventory.business) for (const row of queryRows(handle.collection, { id: handle.id })) remaining.push(handle.collection + ':' + row.id);
  for (const reqId of inventory.reqIds) for (const row of queryRows('advisorRequests', { reqId })) remaining.push('advisorRequests:' + row.reqId);
  for (const commandId of inventory.commandIds) for (const row of queryRows('config', { commandId })) remaining.push('config:' + row.commandId);
  assert.deepEqual(remaining, [], 'CLEANUP_TARGETS_REMAIN');
  const after = await evaluate('function(){const s=require("utils/store.js");return {pending:s.outbox().length,commands:s.business.pending().length};}');
  assert.equal(after.pending + after.commands, 0, 'CLEANUP_LOCAL_PENDING_REMAINS');
  return { ...summary, status: 'passed', cleanedAt: new Date().toISOString(), remaining };
}

module.exports = { executeInventory, cleanTags, tagId };

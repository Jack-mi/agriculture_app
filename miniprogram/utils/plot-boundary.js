const auth = require('./auth.js');
const U = require('./util.js');

const NEW = '@new';
function prefix(owner) { return 'guyuji_plot_boundary_' + owner + ':'; }
function key(session, plotId) { auth.check(session); return prefix(session.openid) + plotId; }
function draft(session, plotId) { return wx.getStorageSync(key(session, plotId)) || null; }
function write(session, plotId, value) {
  const storageKey = key(session, plotId);
  if (value) wx.setStorageSync(storageKey, value);
  else wx.removeStorageSync(storageKey);
}

function clearOwner(owner) {
  if (!owner || typeof wx.getStorageInfoSync !== 'function') return;
  wx.getStorageInfoSync().keys.filter(value => value.startsWith(prefix(owner))).forEach(value => wx.removeStorageSync(value));
}

async function request(session, data) {
  auth.check(session);
  const response = await auth.call({ name: 'userRecords', data: { ...data, expectedOpenid: session.openid } });
  auth.check(session);
  const result = response && response.result;
  if (!result || !result.ok) throw auth.error(result && result.reason || 'RESULT_UNKNOWN');
  return result;
}

function read(session, plotId) { return request(session, { action: 'getPlotBoundary', plotId }); }

function prepare(plotId, version, vertices, remove, source = 'manual', metadata = {}) {
  return { action: remove ? 'removePlotBoundary' : 'savePlotBoundary', plotId, commandId: U.uid('boundary'),
    expectedVersion: version, ...(remove ? {} : { vertices, source, ...(metadata.recognition ? { recognition: metadata.recognition } : {}),
      ...(metadata.quality ? { quality: metadata.quality } : {}) }) };
}

async function submit(session, plotId) {
  const pending = draft(session, plotId);
  if (!pending || !pending.command) return null;
  const result = await request(session, pending.command);
  const current = draft(session, plotId);
  if (current && current.command && current.command.commandId === pending.command.commandId) write(session, plotId, null);
  return result;
}

module.exports = { NEW, draft, write, clearOwner, read, prepare, submit };

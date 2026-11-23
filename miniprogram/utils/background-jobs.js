const sync = require('./sync.js');
const store = require('./store.js');
const auth = require('./auth.js');
const U = require('./util.js');

// One lifecycle coordinator for automatic saving and ownership recovery.
function createRunner(deps) {
  let initialized = false;
  let timer = null;
  let timerDue = 0;
  let running = null;
  let rerun = false;
  let attempt = 0;
  let ownershipRunning = false;
  let storageAlerted = false;
  const promptedConflicts = new Set();

  function delay() { return [60000, 300000, 900000, 3600000][Math.min(attempt++, 3)]; }
  function check(snapshot) {
    if (deps.auth.check) return deps.auth.check(snapshot);
    if (deps.auth.requireSession().openid !== snapshot.openid) throw Object.assign(new Error('account_changed'), { code: 'account_changed' });
  }

  function schedule(wait = 2500) {
    if (!deps.auth.isAuthenticated()) return Promise.resolve(null);
    if (running) { rerun = true; return running; }
    if (timer) {
      if (wait >= timerDue - Date.now()) return Promise.resolve(null);
      deps.clearTimeout(timer);
      timer = null;
    }
    timerDue = Date.now() + wait;
    timer = deps.setTimeout(() => {
      timer = null;
      timerDue = 0;
      running = execute();
    }, wait);
    // Node-based regression tests must not be kept alive by a native-app timer.
    if (timer && timer.unref) timer.unref();
    return Promise.resolve(null);
  }

  function modal(options) {
    return new Promise(resolve => deps.wx.showModal(Object.assign({}, options, {
      success: result => resolve(result),
      fail: () => resolve(null)
    })));
  }

  function notifyStorageFailure() {
    if (storageAlerted) return;
    storageAlerted = true;
    deps.wx.showModal({
      title: '内容暂时没保存好',
      content: '已输入的内容仍保留。请检查手机存储空间，不要清除应用数据；恢复后会自动继续保存。',
      confirmText: '知道了',
      showCancel: false
    });
  }

  function importPermission() {
    return modal({
      title: '带入之前的记录？',
      content: '发现之前在这台手机上记录的内容。带入当前账号前会保留副本，不会删除现有记录。',
      confirmText: '带入',
      cancelText: '暂不带入'
    }).then(result => !!(result && result.confirm));
  }

  function importConflictChoice() {
    return new Promise(resolve => {
      deps.wx.showActionSheet({
        alertText: '同一条记录有两份不同内容，请选择要保留的版本。两份原始内容都已保留。',
        itemList: ['保留当前版本', '使用旧记录版本'],
        success: result => resolve(result.tapIndex === 0 ? 'current' : 'source'),
        fail: () => resolve(null)
      });
    });
  }

  const recordKinds = { plots: '地块', seasons: '种植季', costs: '账目', logs: '农事记录', tasks: '待办', memory: '参谋记忆', weather: '天气记录', tags: '记账设置' };
  function recordSummary(record, col) {
    if (!record) return '已删除';
    if (col === 'tags') return '账户、库存或记账设置有修改';
    if (record.name || record.title) return String(record.name || record.title).slice(0, 60);
    if (record.amount !== undefined) return '金额 ¥' + U.money(record.amount) + (record.note ? ' · ' + String(record.note).slice(0, 30) : '');
    return String(record.text || record.date || record.crop || '内容有修改').slice(0, 60);
  }

  function syncConflictChoice(item) {
    const kind = recordKinds[item.col] || '记录';
    return new Promise(resolve => {
      deps.wx.showActionSheet({
        alertText: '同一条' + kind + '在两处修改不一致，请选择要保留的内容。\n当前设备：' + recordSummary(item.local, item.col) + '\n另一设备：' + recordSummary(item.remote, item.col) + '\n两份原始内容都已保留。',
        itemList: ['保留当前版本', '用另一版本'],
        success: result => resolve(result.tapIndex === 0 ? 'local' : result.tapIndex === 1 ? 'remote' : null),
        fail: () => resolve(null)
      });
    });
  }

  async function resolveConflicts(snapshot) {
    if (typeof deps.sync.conflicts !== 'function' || typeof deps.sync.resolveConflict !== 'function') return false;
    const items = deps.sync.conflicts().filter(item => !item.resolvedAt);
    let resolved = false;
    for (const item of items) {
      const signature = item.key + ':' + JSON.stringify([item.local, item.remote]);
      if (promptedConflicts.has(signature)) continue;
      promptedConflicts.add(signature);
      const choice = await syncConflictChoice(item);
      check(snapshot);
      if (!choice) return resolved;
      deps.sync.resolveConflict(item.key, choice);
      promptedConflicts.delete(signature);
      check(snapshot);
      resolved = true;
    }
    return resolved;
  }

  function trusted(source, owner) {
    const data = source.data || {};
    return source.key === 'account:' + owner || source.owner === owner || data._owner === owner || data.ownerOpenid === owner || data.openid === owner;
  }

  async function mergeSource(source, owner, snapshot) {
    check(snapshot);
    const preview = deps.store.previewLocalSource(source.key, owner);
    const choices = {};
    for (const conflict of preview.conflicts) {
      if (conflict.reason === 'duplicate') {
        choices[conflict.key] = 'current';
        continue;
      }
      const choice = await importConflictChoice();
      check(snapshot);
      if (!choice) {
        deps.store.keepLocal(owner, source.key);
        return { status: 'kept' };
      }
      choices[conflict.key] = choice;
    }
    check(snapshot);
    deps.store.mergeLocalSource(preview, choices);
    check(snapshot);
    const result = await deps.sync.syncAll();
    check(snapshot);
    return { status: 'merged', result };
  }

  async function recoverOwnership(existingSnapshot) {
    if (ownershipRunning || !deps.auth.isAuthenticated()) return null;
    ownershipRunning = true;
    try {
      const snapshot = existingSnapshot || deps.auth.requireSession();
      const owner = snapshot.openid;
      check(snapshot);
      const sources = deps.store.localSources().filter(source => !source.kept);
      const unowned = sources.filter(source => !trusted(source, owner));
      const approved = new Map();
      if (unowned.length) {
        // One plain-language decision covers all unowned sources in this recovery.
        const allow = await importPermission();
        check(snapshot);
        unowned.forEach(source => approved.set(source.key, allow));
      }
      const results = [];
      for (const source of sources) {
        check(snapshot);
        if (approved.get(source.key) === false) {
          deps.store.keepLocal(owner, source.key);
          results.push({ key: source.key, status: 'kept' });
          continue;
        }
        results.push(Object.assign({ key: source.key }, await mergeSource(source, owner, snapshot)));
      }
      return results;
    } catch (error) {
      return null;
    } finally {
      ownershipRunning = false;
    }
  }

  async function execute() {
    let result = null;
    let retry = false;
    try {
      const snapshot = deps.auth.requireSession();
      if (deps.sync.status().dead) deps.sync.retryDead();
      result = await deps.sync.syncAll();
      check(snapshot);
      if (result.conflicts && await resolveConflicts(snapshot)) {
        result = await deps.sync.syncAll();
        check(snapshot);
      }
      if (result.storageError) notifyStorageFailure();
      if (result.ok) {
        attempt = 0;
        storageAlerted = false;
        const recovered = await recoverOwnership(snapshot);
        if (recovered === null || recovered.some(item => item.result && !item.result.ok)) retry = true;
      } else if (!result.conflicts) {
        retry = true;
      }
    } catch (error) {
      if (error && (error.code === 'storage' || error.storageError)) notifyStorageFailure();
      result = null;
      retry = true;
    } finally {
      running = null;
    }
    if (rerun) {
      rerun = false;
      schedule(0);
    } else if (retry) schedule(delay());
    return result;
  }

  return {
    init() {
      if (initialized) return;
      initialized = true;
      deps.auth.subscribe(state => {
        if (state.status === 'authenticated') schedule(0);
        else {
          if (timer) deps.clearTimeout(timer);
          timer = null;
          timerDue = 0;
          rerun = false;
        }
      });
    },
    kick: schedule,
    recoverOwnership
  };
}

const runner = createRunner({ sync, store, auth, wx: typeof wx === 'object' ? wx : {}, setTimeout, clearTimeout });
module.exports = { init: runner.init, kick: runner.kick, recoverOwnership: runner.recoverOwnership, createRunner };

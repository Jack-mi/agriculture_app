const startupTrace = (() => { try { return require('./startup-trace.js'); } catch (error) { return { authStart() {}, authEnd() {}, pageLifecycle() {} }; } })();
const OPENID = 'guyuji_openid';
const LOGOUT = 'guyuji_manual_logout_v1';
const CONSENT = 'guyuji_login_consent_v1';
const REVOKE = 'guyuji_session_revocations_v1';
let current = { status: 'guest', generation: 0, expiresAt: 0, openid: '', token: '' };
let listeners = [];
let expiryTimer;
let loginTask;
let rawCall;
let online = true;
let renewalTimer;
let targetRoute;
let loginRequested = false;
let interactionsInstalled = false;

function error(code) { return Object.assign(new Error(code), { code }); }
function emit() { listeners.forEach(fn => fn(state())); }
function state() {
  if (current.token && Date.now() >= current.expiresAt) invalidate('error', 'session_expired');
  return { status: current.status, generation: current.generation, expiresAt: current.expiresAt, openid: current.openid, reason: current.reason || '', online };
}
function invalidate(status, reason) {
  clearTimeout(expiryTimer);
  clearTimeout(renewalTimer);
  current = { status, reason, generation: current.generation + 1, expiresAt: 0, openid: '', token: '' };
  emit();
}
function requireSession(lifecycle) {
  const s = state();
  if (!current.token || (!lifecycle && s.status !== 'authenticated')) throw error(s.reason || (s.status === 'closing' ? 'account_closing' : s.status === 'deleted' ? 'account_deleted' : 'noauth'));
  if (wx.getStorageSync(OPENID) !== current.openid) throw error('account_changed');
  return { openid: current.openid, generation: current.generation, token: current.token, expiresAt: current.expiresAt };
}
function requireView() {
  return requireSession();
}
function check(snapshot, lifecycle) {
  const s = requireSession(lifecycle);
  if (s.generation !== snapshot.generation || s.openid !== snapshot.openid || s.token !== snapshot.token) throw error('account_changed');
  return s;
}
function accept(result, generation) {
  if (generation !== current.generation) throw error('account_changed');
  if (!result || !result.ok || typeof result.openid !== 'string' || !result.openid || !['active', 'closing', 'deleted'].includes(result.accountStatus) || typeof result.sessionToken !== 'string' || !/^[a-f0-9]{64}$/.test(result.sessionToken) || !Number.isFinite(result.expiresAt) || !Number.isFinite(result.serverTime) || result.expiresAt <= result.serverTime) throw error(result && result.reason || 'noauth');
  if (current.openid && current.openid !== result.openid) throw error('account_changed');
  const expiresAt = Date.now() + Math.min(86400000, result.expiresAt - result.serverTime);
  wx.setStorageSync(OPENID, result.openid);
  wx.setStorageSync('guyuji_account_state_v1', { status: result.accountStatus, deletionScheduledAt: result.deletionScheduledAt || 0 });
  current = { status: result.accountStatus === 'active' ? 'authenticated' : result.accountStatus, generation, openid: result.openid, token: result.sessionToken, expiresAt };
  const epochKey = 'guyuji_account_epoch_' + result.openid;
  const epoch = result.accountEpoch || 1;
  const previousEpoch = wx.getStorageSync(epochKey);
  if (epoch > 1 && previousEpoch !== epoch) {
    require('./store.js').archiveAccount(result.openid);
    require('./plot-boundary.js').clearOwner(result.openid);
    ['guyuji_chat_v2_', 'guyuji_activity_pending_v2_', 'guyuji_activity_status_v2_', 'guyuji_sub_pending_', 'guyuji_user_cache_'].forEach(prefix => wx.removeStorageSync(prefix + result.openid));
  }
  if (result.accountStatus === 'deleted') require('./plot-boundary.js').clearOwner(result.openid);
  wx.setStorageSync(epochKey, epoch);
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => invalidate('error', 'session_expired'), expiresAt - Date.now());
  if (expiryTimer.unref) expiryTimer.unref();
  clearTimeout(renewalTimer);
  renewalTimer = setTimeout(() => { if (online) login().catch(() => null); }, Math.max(1000, expiresAt - Date.now() - 300000));
  if (renewalTimer.unref) renewalTimer.unref();
  emit();
}
function cacheUser(result) {
  if (!result.user || result.openid !== current.openid || !current.token) return;
  const key = 'guyuji_user_cache_' + result.openid;
  const previous = wx.getStorageSync(key) || {};
  if (!Number.isSafeInteger(result.version) || result.version < (previous.version || 0)) return;
  wx.setStorageSync(key, {
    version: result.version,
    profile: { nickName: result.user.nickName || '', avatarUrl: result.user.avatarUrl || '' },
    subs: result.user.subs || {},
    tutorial: { tutorialVersionSeen: result.user.tutorialVersionSeen || 0, tutorialShownAt: result.user.tutorialShownAt || 0, tutorialRequiredVersion: result.user.tutorialRequiredVersion || 0, tutorialResetAt: result.user.tutorialResetAt || 0 }
  });
  require('./tutorial.js').syncFromAccount(result);
  emit();
}
async function revocations() {
  const list = wx.getStorageSync(REVOKE) || [];
  for (const item of list) {
    try {
      const response = await rawCall({ name: 'login', data: { action: 'revoke', sessionToken: item.token, expectedOpenid: item.openid } });
      if (response.result && response.result.ok) wx.setStorageSync(REVOKE, (wx.getStorageSync(REVOKE) || []).filter(value => value.token !== item.token));
    } catch (ignored) { break; }
  }
}
function login(options) {
  if (loginTask) return loginTask;
  if (!rawCall || (wx.getStorageSync(LOGOUT) && !(options && options.reconnect))) { invalidate('logged_out'); startupTrace.authEnd(rawCall ? 'logged_out' : 'offline'); return Promise.resolve(null); }
  if (!(options && options.reconnect) && !wx.getStorageSync(CONSENT)) return Promise.resolve(null);
  startupTrace.authStart();
  const previous = Object.assign({}, current);
  if (!online) {
    const result = previous.token && previous.expiresAt > Date.now() ? Promise.resolve(previous.openid) : Promise.reject(error('offline'));
    result.then(() => startupTrace.authEnd('success'), () => startupTrace.authEnd('offline'));
    return result;
  }
  if (!previous.token || previous.expiresAt <= Date.now()) current.generation++;
  const generation = current.generation;
  if (!previous.token || previous.expiresAt <= Date.now()) { current.status = 'checking'; emit(); }
  const task = (async () => {
    try {
      await revocations();
      if (generation !== current.generation) throw error('account_changed');
      let deviceId = wx.getStorageSync('guyuji_device_v1');
      if (!deviceId) { deviceId = 'd_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2); wx.setStorageSync('guyuji_device_v1', deviceId); }
      const validPrevious = previous.token && previous.expiresAt > Date.now();
      const response = await rawCall({ name: 'login', data: { deviceId, sessionToken: validPrevious ? previous.token : undefined, expectedOpenid: validPrevious ? previous.openid : undefined } });
      if (!response.result || !response.result.ok) throw error(response.result && response.result.reason || 'noauth');
      accept(response.result, generation);
      cacheUser(response.result);
      if (options && options.reconnect) { wx.setStorageSync(CONSENT, 1); wx.removeStorageSync(LOGOUT); emit(); }
      startupTrace.authEnd('success');
      return current.openid;
    } catch (e) {
      if (generation === current.generation) {
        if (previous.token && previous.expiresAt > Date.now() && !['noauth', 'session_expired', 'session_revoked', 'account_changed', 'account_deleted', 'account_closing'].includes(e.code)) { current = Object.assign(previous, { generation }); emit(); }
        else invalidate(wx.getStorageSync(LOGOUT) ? 'logged_out' : 'error', e.code || 'offline');
        // Login failures cannot use the authenticated event uploader.
        try { require('./diagnostics.js').report('auth.login', e, { persist: false }); } catch (ignored) {}
      }
      startupTrace.authEnd(e.code || 'error');
      throw e;
    }
  })();
  loginTask = task;
  task.finally(() => { if (loginTask === task) loginTask = null; }).catch(() => null);
  return task;
}
function logout() {
  const session = current;
  loginTask = null;
  invalidate('logged_out');
  targetRoute = null;
  loginRequested = false;
  try {
    if (session.token) wx.setStorageSync(REVOKE, (wx.getStorageSync(REVOKE) || []).concat({ openid: session.openid, token: session.token }));
    wx.setStorageSync(LOGOUT, 1);
    wx.removeStorageSync(OPENID);
  } catch (e) { throw error('storage'); }
  if (rawCall) revocations().catch(() => null);
}
function call(options, lifecycle) {
  let snapshot;
  try {
    snapshot = requireSession(lifecycle);
    if (options.data && options.data.expectedOpenid && options.data.expectedOpenid !== snapshot.openid) throw error('account_changed');
    if (!online) throw error('offline');
  } catch (e) { return Promise.reject(e); }
  if (!rawCall) return Promise.reject(error('offline'));
  return rawCall(Object.assign({}, options, { success: undefined, fail: undefined, complete: undefined, data: Object.assign({}, options.data, { expectedOpenid: snapshot.openid, sessionToken: snapshot.token }) })).then(response => {
    check(snapshot, lifecycle);
    const result = response && response.result;
    if (result && !result.ok && ['noauth', 'session_expired', 'session_revoked', 'account_changed', 'account_closing', 'account_deleted'].includes(result.reason)) {
      if (['account_closing', 'account_deleted'].includes(result.reason)) {
        current.status = result.reason === 'account_closing' ? 'closing' : 'deleted'; current.generation++;
        wx.setStorageSync('guyuji_account_state_v1', { status: current.status }); emit();
      } else invalidate('error', result.reason);
      throw error(result.reason);
    }
    return response;
  });
}
function installCloud() {
  if (!wx.cloud || rawCall) return;
  rawCall = wx.cloud.callFunction.bind(wx.cloud);
  wx.cloud.callFunction = options => call(options);
}
function publicForecast(position) {
  if (!rawCall || !online) return Promise.reject(error('offline'));
  const data = { mode: 'current_location', lat: position.lat, lng: position.lng, coordinateSystem: position.coordinateSystem || 'wgs84' };
  if (position.includeCurrent === true) data.includeCurrent = true;
  if (position.resolvePlace === true) data.resolvePlace = true;
  if (position.placeOnly === true) data.placeOnly = true;
  if (!Number.isFinite(data.lat) || !Number.isFinite(data.lng) || Math.abs(data.lat) > 90 || Math.abs(data.lng) > 180 || !['wgs84', 'gcj02'].includes(data.coordinateSystem)) return Promise.reject(error('badargs'));
  return rawCall({ name: 'weatherForecast', data, config: { timeout: 12000 } });
}
function publicPlace(position) {
  return publicForecast({ ...position, includeCurrent: false, resolvePlace: true, placeOnly: true });
}
function lifecycle(result) {
  const previous = wx.getStorageSync('guyuji_user_cache_' + current.openid) || {};
  if (!Number.isSafeInteger(result.version) || result.version < (previous.version || 0)) throw error('stale_version');
  current.generation++;
  try { accept(result, current.generation); cacheUser(result); }
  catch (e) { invalidate('error', e.code || 'storage'); throw e; }
}
function installInteractions() {
  if (interactionsInstalled) return;
  interactionsInstalled = true;
  ['showModal', 'showActionSheet', 'chooseMedia', 'chooseLocation', 'getLocation'].forEach(name => {
    if (typeof wx[name] !== 'function') return;
    const original = wx[name].bind(wx);
    wx[name] = options => {
      const snapshot = Object.assign({}, current);
      const valid = () => {
        if (snapshot.generation !== current.generation) return false;
        if (!snapshot.token) return !current.token;
        try { check(snapshot, true); return true; } catch (e) { return false; }
      };
      const guarded = Object.assign({}, options);
      ['success', 'fail', 'complete'].forEach(key => {
        if (typeof options[key] === 'function') guarded[key] = (...args) => {
          if (valid()) return options[key](...args);
          // Settle promise-based dialogs as cancellation without applying an old intent.
          if ((key === 'success' || key === 'fail') && typeof options.fail === 'function') return options.fail(error('account_changed'));
        };
      });
      const result = original(guarded);
      return result && typeof result.then === 'function' ? result.then(value => {
        if (!valid()) throw error('account_changed');
        return value;
      }) : result;
    };
  });
}
function installPages() {
  installInteractions();
  const register = Page;
  const publicMine = ['onLoad', 'onShow', 'onReady', 'onHide', 'onUnload', 'relogin', 'continueBrowsing', 'logout', 'about', 'cancelDeletion', 'reactivateAccount', 'onShareAppMessage', 'showTutorial', 'goGuide', 'openGlobalHistory', 'closeGlobalHistory', 'selectGlobalHistory', 'startFreshSession', 'goAdvisorMemory', 'onProgressPillOpen', 'onDockDataChanged'];
  Page = definition => {
    const initial = JSON.parse(JSON.stringify(definition.data || {}));
    ['onLoad', 'onShow', 'onReady'].forEach(name => { if (typeof definition[name] !== 'function') definition[name] = function () {}; });
    Object.keys(definition).forEach(name => {
      if (typeof definition[name] !== 'function') return;
      const original = definition[name];
      definition[name] = function (...args) {
        const mine = this.route === 'pages/mine/mine';
        if (name === 'onLoad' || name === 'onShow') startupTrace.pageLifecycle(this.route, name, false);
        if (name === 'onLoad') this._authQuery = args[0] || {};
        if (['onHide', 'onUnload', 'stopThinkTimer', 'stopProgressPoll', 'stopPendingPoll', 'clearVoiceStartGuard', 'holdEnd', 'saveBatchDraft'].includes(name) || mine && publicMine.includes(name)) return original.apply(this, args);
        const guest = !isAuthenticated() && !['authenticated', 'closing', 'deleted'].includes(state().status);
        try {
          if (!(guest && canBrowse(this.route, name))) requireSession();
        } catch (e) {
          requestLogin(this.route, this._authQuery || this.options || {});
          return;
        }
        const snapshot = guest ? Object.assign({}, current) : requireSession();
        if (!mine && !this._authSetData && this.setData) {
          const setData = this.setData.bind(this);
          this._authSetData = setData;
          this.setData = (data, callback) => {
            const view = this._authSnapshot;
            try {
              if (view.token) check(view);
              else if (current.token || view.generation !== current.generation) return;
              setData(data, callback);
            } catch (ignored) {}
          };
        }
        if (!mine && this._authSnapshot && (this._authSnapshot.openid !== snapshot.openid || this._authSnapshot.generation !== snapshot.generation)) {
          this.clearAccountView();
          if (wx.reLaunch) wx.reLaunch({ url: pageURL(this.route, this._authQuery || {}) });
          return;
        }
        this._authSnapshot = snapshot;
        this._closed = false;
        const result = original.apply(this, args);
        if (name === 'onReady') startupTrace.pageLifecycle(this.route, name, !!snapshot.token);
        return result;
      };
    });
    definition.clearAccountView = function () {
      this._closed = true;
      ['stopThinkTimer', 'stopProgressPoll', 'stopRecord'].forEach(name => { try { if (this[name]) this[name](); } catch (ignored) {} });
      try { if (this.recorder && this.recorder.stop) this.recorder.stop(); } catch (ignored) {}
      try { if (this.rec && this.rec.stop) this.rec.stop(); } catch (ignored) {}
      Object.keys(this).forEach(name => { if (/timer|poll/i.test(name)) { clearTimeout(this[name]); clearInterval(this[name]); } });
      this.pending = null; this.cards = {}; this.history = [];
      const reset = {};
      Object.keys(this.data || {}).forEach(key => { reset[key] = null; });
      Object.assign(reset, JSON.parse(JSON.stringify(initial)));
      if (this._authSetData) this._authSetData(reset);
      else if (this.setData) this.setData(reset);
    };
    register(definition);
  };
}
const BROWSE_METHODS = {
  index: ['weatherPosition', 'toggleLater', 'toggleWeek', 'toggleHomeTasks', 'talk', 'goStock', 'goReport', 'goBudget', 'goDue', 'openGuide', 'peekSample', 'startMine', 'maybeStartTutorial', 'measureTutorialStep', 'onTutorialNext', 'onTutorialSkip', 'closeTutorial'],
  ledger: ['predicate', 'row', 'calOpt', 'rangeRows', 'groupDays', 'mondayCells', 'onQ', 'onSearch', 'clearSearch', 'toggleStatus', 'quickSettlement', 'setView', 'goReport', 'goDebt', 'goStock', 'goBudget', 'goFunds', 'goBalance', 'goRecurring', 'goDue', 'goAll', 'pickScope', 'calPrev', 'calNext', 'weekPrev', 'weekNext', 'openDay', 'closeDay', 'openFilter', 'closeSheet', 'toggleFilterSection', 'fPickDir', 'fPickCat', 'fToggleCat', 'fToggleSub', 'fAmt', 'fAmtPreset', 'fTime', 'fDate', 'fPlot', 'fFlag', 'fSettlement', 'fClear', 'pickAcct', 'fApply', 'dropChip'],
  plots: ['askAdvisor', 'askPlot', '_openPlotDock', 'goStock', 'setView', 'markPlot', 'openPlot', 'closeAdvisor', 'openGlobalHistory', 'closeGlobalHistory', 'selectGlobalHistory', 'startFreshSession', 'goAdvisorMemory', 'onProgressPillOpen', 'onDockDataChanged', 'maybeStartTutorial', 'onTutorialNext', 'onTutorialSkip', 'closeTutorial'],
  chat: ['setHello', 'toggleType', 'onInput', 'toggleThink', 'toggleReason', 'toggleSteps', 'goAdvisorMemory'],
  // 欠款并入报表页成为分段：原欠款页游客可用的 setTab / closeSheet 原样搬过来（改名为 setDebtTab），
  // 再加上分段切换 setView。销账、记赊账、打开详情、复制催款文案仍需登录。
  report: ['setScope', 'goLedger', 'goDebt', 'goBudget', 'goFunds', 'goBalance', 'setView', 'setDebtTab', 'closeSheet'],
  stock: ['setTab', 'closeSheet'],
  budget: [],
  funds: ['setScope'],
  balance: ['go'],
  recurring: ['closeSheet'],
  tags: ['pickCat', 'closeEdit', 'closeTpl'],
  'ledger-settings': ['goTrash'],
  keypanel: [],
  trash: ['setTab'],
  guide: ['back', 'go']
};
function canBrowse(route, method) {
  if (route === 'subpackages/legal/privacy' || route === 'subpackages/legal/terms' || route === 'subpackages/legal/voice') return ['onLoad', 'onShow', 'onReady'].includes(method);
  if (['pages/index/index', 'pages/plots/plots', 'pages/chat/chat', 'pages/ledger/ledger'].includes(route) && ['maybeStartTutorial', 'onTutorialNext', 'onTutorialSkip', 'closeTutorial', 'onResize'].includes(method)) return true;
  if (route === 'pages/index/index' && ['onHomeScroll', 'onHomeContextScroll', 'onHomeKeyboard', 'onAdvisorScrollAnchor', 'onAdvisorSessionChange', 'homeCapability', 'toggleHomeInsight', 'homeInsightPrimary', 'homeInsightFollow', 'openHomeHistory', 'closeHomeHistory', 'noopTap', 'selectHomeHistorySession', 'startFreshHomeSession', 'goAdvisorMemory', 'openActiveBgTask', 'dismissActiveBgTask', 'stopBgTaskPoll', 'syncActiveBgTask', 'onPulseWeather', 'onPulseTodos', 'onPulsePayable', 'onProgressPillOpen', 'onDockDataChanged'].includes(method)) return true;
  if (route === 'pages/chat/chat' && ['chooseScope', 'saveDraft', 'onKeyboardHeight', 'onInputBlur', 'toggleExpanded', 'onAdvisorTouchStart', 'onAdvisorTouchMove', 'onAdvisorTouchEnd', 'onAdvisorTouchCancel', 'closePanel', 'holdEnd', 'holdCancel', 'onVoiceTouchMove', 'closeAttachMenu', 'clearPendingAttachment', 'clearVoiceStartGuard', 'stopThinkTimer', 'stopProgressPoll', 'stopPendingPoll', 'onMessageScroll', 'returnToday', 'openVoiceAgreement', 'toggleVoiceConsentCheck', 'declineVoiceConsent', 'acceptVoiceConsent', 'openDockSheet', 'closeDockSheet', 'onDockSheetGestureEnd', 'onDockBodyScroll', 'expandToFullStream', 'toggleDockMore', 'tapDockIntent', 'tapDockQuickAction', 'cancelSettleItem', 'tapHomeInsightPrimary', 'tapHomeInsightFollow', 'refreshWidgets', '_formatMsgTime', '_buildDockIntents', '_syncDockView', '_decorateMessages'].includes(method)) return true;
  if (route === 'pages/ledger/ledger' && ['range', 'predicate', 'row', 'calOpt', 'rememberPosition', 'onScroll', 'askLedger', 'closeAdvisor', '_syncDockContext', 'openGlobalHistory', 'closeGlobalHistory', 'selectGlobalHistory', 'startFreshSession', 'goAdvisorMemory', 'onProgressPillOpen', 'onDockDataChanged'].includes(method)) return true;
  if (route === 'subpackages/guide/guide') {
    const methods = BROWSE_METHODS.guide;
    return ['onLoad', 'onShow', 'onReady', 'render', 'onPullDownRefresh', 'onShareAppMessage', 'onShareTimeline', 'noop'].includes(method) || methods.includes(method);
  }
  const page = route && (route.match(/^pages\/([^/]+)\/\1$/) || route.match(/^subpackages\/finance\/([^/]+)\/\1$/));
  const methods = page && BROWSE_METHODS[page[1]];
  return !!methods && (['onLoad', 'onShow', 'onReady', 'render', 'onPullDownRefresh', 'onShareAppMessage', 'onShareTimeline', 'noop'].includes(method) || methods.includes(method));
}
function requestLogin(route, query) {
  targetRoute = route ? { route, query: query || {} } : null;
  loginRequested = true;
  if (['closing', 'deleted'].includes(state().status)) {
    loginRequested = false;
    if (wx.showToast) wx.showToast({ title: state().status === 'closing' ? '注销处理中，请撤销后使用' : '账号已注销，请先处理账号状态', icon: 'none' });
  }
  if (wx.switchTab) wx.switchTab({ url: '/pages/mine/mine', success: () => {
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    const page = pages[pages.length - 1];
    if (page && page.route === 'pages/mine/mine' && consumeLoginRequest()) page.relogin();
  } });
}
function consumeLoginRequest() { const requested = loginRequested; loginRequested = false; return requested; }
function cancelLogin() { targetRoute = null; loginRequested = false; }
function canRestore() { return !!wx.getStorageSync(CONSENT) && !wx.getStorageSync(LOGOUT); }
function pageURL(route, query) {
  if (route === 'pages/chat/chat' && Object.values(query || {}).some(value => value && typeof value === 'object')) return '/' + route + '?context=' + encodeURIComponent(JSON.stringify(query));
  const params = Object.keys(query).map(key => encodeURIComponent(key) + '=' + encodeURIComponent(query[key])).join('&');
  return '/' + route + (params ? '?' + params : '');
}
function userCache() { const s = requireSession(); return wx.getStorageSync('guyuji_user_cache_' + s.openid) || {}; }
function subscribe(fn) { listeners.push(fn); return () => { listeners = listeners.filter(value => value !== fn); }; }
function setOnline(value) { online = value; }
function isAuthenticated() { try { return !!requireSession(); } catch (e) { return false; } }
function restoreRoute() {
  requireSession();
  const target = targetRoute; targetRoute = null;
  if (!target) return;
  const tabs = ['pages/index/index', 'pages/ledger/ledger', 'pages/plots/plots', 'pages/mine/mine'];
  const url = pageURL(target.route, target.query);
  if (tabs.includes(target.route)) wx.switchTab({ url: '/' + target.route }); else wx.navigateTo({ url });
}
module.exports = { state, authState: state, requireSession, requireView, check, login, logout, call, publicForecast, publicPlace, installCloud, installPages, cacheUser, userCache, lifecycle, subscribe, setOnline, isAuthenticated, error, restoreRoute, revocations, canBrowse, requestLogin, consumeLoginRequest, cancelLogin, canRestore, pageURL };

const runtime = require('../../utils/advisor-runtime.js');
const chatlog = require('../../utils/chatlog.js');
const entry = require('../../utils/advisor-entry.js');
const advisorHub = require('../../utils/advisor-hub.js');

const PROP_KEYS = new Set(['context', 'embedded', 'mode', 'page', 'homeInsight', 'panelHeight']);
function stripPropKeys(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  Object.keys(obj).forEach(k => {
    if (!PROP_KEYS.has(k)) out[k] = obj[k];
  });
  return out;
}

const methods = {};
Object.keys(runtime).filter(key => typeof runtime[key] === 'function' && !['onLoad', 'onUnload'].includes(key)).forEach(key => {
  methods[key] = function(...args) {
    if (!this._runtime && this._attached) this.setContext(this.properties.context);
    return this._runtime && this._runtime[key](...args);
  };
});

methods._resolvedMode = function() {
  if (this.properties.mode) return this.properties.mode;
  return this.properties.embedded ? 'stream' : 'standalone';
};

methods.setContext = function(context, forceReload) {
  if (!this._attached) return;
  const normalized = entry.normalizeContext(context);
  const auth = require('../../utils/auth.js');
  const session = auth.state();
  const authenticated = auth.isAuthenticated();
  if (normalized.ledgerRange && !normalized.rangeSnapshot && authenticated) normalized.rangeSnapshot = require('../../utils/ledger-range.js').snapshot(normalized.ledgerRange);
  const account = wx.getStorageSync('guyuji_openid') || '';
  const mode = this._resolvedMode();
  const page = this.properties.page || 'chat';
  if (!forceReload && this._runtime && this._runtime._account === account && this._runtime._generation === session.generation && this._runtime._authenticated === authenticated && chatlog.threadKey(this._runtime.ctx) === chatlog.threadKey(normalized)) {
    this._runtime.ctx = normalized;
    this._runtime.data.homeInsight = this.properties.homeInsight || null;
    this._runtime.setData({ contextLabel: entry.contextLabel(normalized), mode, page, dockIntents: this._runtime._buildDockIntents(page) });
    return;
  }
  if (this._runtime) this._runtime.onUnload();
  this.triggerEvent('keyboard', { height: 0 });
  const expanded = !!this.data.expanded;
  const sheetOpen = mode === 'dock' ? !!this.data.sheetOpen : false;
  const instance = Object.assign({}, runtime, {
    embedded: this.properties.embedded || mode === 'stream' || mode === 'dock',
    data: Object.assign(JSON.parse(JSON.stringify(runtime.data)), {
      expanded,
      embedded: this.properties.embedded || mode === 'stream' || mode === 'dock',
      mode,
      page,
      sheetOpen,
      dockSheetSnap: sheetOpen ? 'half' : 'closed',
      dockSheetState: {
        open: sheetOpen,
        snap: sheetOpen ? 'half' : 'closed',
        winH: runtime._dockWindowHeight(),
        seq: 0
      },
      dockBodyAtTop: true,
      homeInsight: this.properties.homeInsight || null
    }),
    setData: update => {
      Object.assign(instance.data, update);
      if (this._runtime === instance && this._attached) {
        const safe = stripPropKeys(update);
        if (Object.keys(safe).length) this.setData(safe);
      }
    },
    triggerEvent: (name, detail) => this.triggerEvent(name, detail),
    createSelectorQuery: () => this.createSelectorQuery()
  });
  this._runtime = instance;
  instance._generation = session.generation;
  instance._authenticated = authenticated;
  this.setData(stripPropKeys(instance.data));
  instance.onLoad(normalized);
};

methods.syncFromStorage = function() {
  if (!this._attached || !this._runtime) return;
  const auth = require('../../utils/auth.js');
  if (!auth.isAuthenticated()) return;
  if (this._runtime.data.sending) return;
  try {
    const local = chatlog.load(this._runtime.ctx);
    if (local && local.msgs && local.msgs.length) {
      this._runtime.applyPack(local);
    } else if ((this._runtime.data.msgs || []).length && !this._runtime.data.guest) {
      this._runtime.setHello();
    }
  } catch (ignored) {}
};

methods.switchAndOpenIntent = function(context, intent, options) {
  this.setContext(context);
  if (this._runtime && typeof this._runtime.openHomeIntent === 'function') {
    this._runtime.openHomeIntent(intent, options);
  }
};

methods.scrollToMessage = function(msgId) {
  if (!this._attached || !this._runtime || !msgId) return;
  this._runtime.setData({ scrollTo: msgId });
};

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    context: { type: Object, value: {} },
    embedded: { type: Boolean, value: false },
    mode: { type: String, value: '' },
    page: { type: String, value: 'chat' },
    homeInsight: { type: Object, value: null },
    panelHeight: { type: Number, value: 220 }
  },
  data: stripPropKeys(JSON.parse(JSON.stringify(runtime.data))),
  observers: {
    context(context) { this.setContext(context); },
    homeInsight(homeInsight) {
      if (this._runtime) this._runtime.data.homeInsight = homeInsight || null;
    },
    mode(val) {
      if (this._runtime) this._runtime.data.mode = val || this._resolvedMode();
    },
    page(val) {
      if (this._runtime) {
        const p = val || 'chat';
        this._runtime.data.page = p;
        this._runtime.setData({ dockIntents: this._runtime._buildDockIntents(p) });
      }
    },
    embedded(val) {
      if (this._runtime) {
        const emb = !!val || this._resolvedMode() === 'stream' || this._resolvedMode() === 'dock';
        this._runtime.embedded = emb;
        this._runtime.data.embedded = emb;
      }
    }
  },
  lifetimes: {
    attached() {
      this._attached = true;
      this.setContext(this.properties.context);
      this._unsubHub = advisorHub.subscribe(event => {
        if (!this._attached || !this._runtime || !event) return;
        const mode = this._resolvedMode();
        if (event.type === 'data_changed') {
          this._runtime.refreshWidgets();
        } else if (event.type === 'task_finished') {
          this.syncFromStorage();
          if (mode === 'stream' && event.payload && event.payload.task && event.payload.task.reqId) {
            advisorHub.markTaskSeen(event.payload.task.reqId);
          }
        } else if (event.type === 'open_sheet' && mode === 'dock') {
          const myScene = advisorHub.normalizeScene(this.properties.page);
          if (event.payload && event.payload.scene === myScene) {
            const consumed = advisorHub.consumePendingSheet(myScene);
            if (consumed) {
              this.syncFromStorage();
              this._runtime.openDockSheet(consumed.payload || {});
            }
          }
        }
      });
    },
    detached() {
      this._attached = false;
      if (this._unsubHub) { this._unsubHub(); this._unsubHub = null; }
      if (this._runtime) this._runtime.onUnload();
      this.triggerEvent('keyboard', { height: 0 });
    }
  },
  pageLifetimes: {
    show() {
      this.setContext(this.properties.context);
      const auth = require('../../utils/auth.js');
      if (this._runtime && auth.isAuthenticated()) {
        this.syncFromStorage();
        this._runtime.setData({ dockIntents: this._runtime._buildDockIntents(this.properties.page || 'chat') });
        this._runtime.updateSync();
        this._runtime.reconcileCards().catch(() => {});
        const running = advisorHub.getRunningTask();
        if (this._resolvedMode() === 'stream' && running && running.status === 'succeeded') {
          advisorHub.markTaskSeen(running.reqId);
        }
        if (!this._runtime.data.sending && (this._runtime._sent || (this._runtime.data.msgs || []).some(m => m.status === 'running') || (running && running.status === 'running' && running.threadKey === chatlog.threadKey(this._runtime.ctx)))) {
          this._runtime.recoverRequests().catch(() => {});
        }
      }
      if (this._resolvedMode() === 'dock') {
        const myScene = advisorHub.normalizeScene(this.properties.page);
        const pending = advisorHub.consumePendingSheet(myScene);
        if (pending && this._runtime) this._runtime.openDockSheet(pending.payload || {});
      }
    },
    hide() { if (this._runtime) this._runtime.onHide(); }
  },
  methods
});

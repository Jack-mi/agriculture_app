const runtime = require('../../utils/advisor-runtime.js');
const chatlog = require('../../utils/chatlog.js');
const entry = require('../../utils/advisor-entry.js');

const methods = {};
Object.keys(runtime).filter(key => typeof runtime[key] === 'function' && !['onLoad', 'onUnload'].includes(key)).forEach(key => {
  methods[key] = function(...args) { return this._runtime && this._runtime[key](...args); };
});
methods.setContext = function(context) {
  if (!this._attached) return;
  const normalized = entry.normalizeContext(context);
  const session = require('../../utils/auth.js').state();
  const authenticated = require('../../utils/auth.js').isAuthenticated();
  if (normalized.ledgerRange && !normalized.rangeSnapshot && authenticated) normalized.rangeSnapshot = require('../../utils/ledger-range.js').snapshot(normalized.ledgerRange);
  const account = wx.getStorageSync('guyuji_openid') || '';
  if (this._runtime && this._runtime._account === account && this._runtime._generation === session.generation && this._runtime._authenticated === authenticated && chatlog.threadKey(this._runtime.ctx) === chatlog.threadKey(normalized)) {
    if (normalized.homeConversation && this._runtime.ctx.homeConversation) return;
    this._runtime.ctx = normalized;
    this._runtime.setData({ contextLabel: entry.contextLabel(normalized) });
    return;
  }
  if (this._runtime) this._runtime.onUnload();
  this.triggerEvent('keyboard', { height: 0 });
  const expanded = !!this.data.expanded;
  const instance = Object.assign({}, runtime, { embedded: this.properties.embedded, data: Object.assign(JSON.parse(JSON.stringify(runtime.data)), { expanded, embedded: this.properties.embedded }),
    setData: update => {
      Object.assign(instance.data, update);
      if (this._runtime === instance && this._attached) this.setData(update);
    },
    triggerEvent: (name, detail) => this.triggerEvent(name, detail),
    createSelectorQuery: () => this.createSelectorQuery()
  });
  this._runtime = instance;
  instance._generation = session.generation;
  instance._authenticated = authenticated;
  this.setData(instance.data);
  instance.onLoad(normalized);
};

methods.switchAndOpenIntent = function(context, intent, options) {
  this.setContext(context);
  if (this._runtime && typeof this._runtime.openHomeIntent === 'function') {
    this._runtime.openHomeIntent(intent, options);
  }
};

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { context: { type: Object, value: {} }, embedded: { type: Boolean, value: false }, panelHeight: { type: Number, value: 220 } },
  data: JSON.parse(JSON.stringify(runtime.data)),
  observers: { context(context) { this.setContext(context); } },
  lifetimes: {
    attached() { this._attached = true; this.setContext(this.properties.context); },
    detached() { this._attached = false; if (this._runtime) this._runtime.onUnload(); this.triggerEvent('keyboard', { height: 0 }); }
  },
  pageLifetimes: {
    show() {
      this.setContext(this.properties.context);
      if (this._runtime && require('../../utils/auth.js').isAuthenticated()) {
        this._runtime.updateSync();
        this._runtime.reconcileCards().catch(() => {});
        if (!this._runtime.data.sending && (this._runtime._sent || (this._runtime.data.msgs || []).some(m => m.status === 'running'))) {
          this._runtime.recoverRequests().catch(() => {});
        }
      }
    },
    hide() { if (this._runtime) this._runtime.onHide(); }
  },
  methods
});

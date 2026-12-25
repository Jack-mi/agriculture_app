// 记账键盘设置（F22）：预设 / 左下功能键 / 金额显示
// 只影响本机（utils/pref.js），不同步云端，换手机回默认
const pref = require('../../../utils/pref.js');
const U = require('../../../utils/util.js');
const store = require('../../../utils/store.js');

const PRESETS = [
  { k: 'default', n: '默认', desc: '左下「再记」，开千分位和按键震动' },
  { k: 'entry', n: '连续录入', desc: '左下「清空」——一笔接一笔录的时候顺手' },
  { k: 'simple', n: '极简', desc: '关千分位和按键震动，界面最干净' }
];
const FN_KEYS = [
  { k: 'again', n: '再记' }, { k: 'clear', n: '清空' },
  { k: 'today', n: '今天' }, { k: 'tpl', n: '常用账' }, { k: 'attach', n: '附件' }
];
const PRESET_MAP = {
  default: { fnKey: 'again', recentCount: 4, recentSub: true, thousands: true, vibrate: true, longClear: true },
  entry: { fnKey: 'clear', recentCount: 6, recentSub: true, thousands: true, vibrate: true, longClear: true },
  simple: { fnKey: 'again', recentCount: 0, recentSub: false, thousands: false, vibrate: false, longClear: true }
};
function savePreferences(patch) {
  try {
    const result = store.executeBusiness('configuration.apply', { kind: 'keyboard', operation: 'update', values: patch });
    if (!result.ok) throw new Error('save_failed');
    return pref.set(patch);
  } catch (error) { U.toast('键盘设置未保存'); return null; }
}

Page({
  data: { p: {}, presets: PRESETS, fnKeys: FN_KEYS, sample: '' },

  onShow() {
    const synced = store.db().tags.keyboard || {};
    if (Object.keys(synced).length) pref.set(synced);
    this.setData({ p: pref.all(), sample: pref.all().thousands ? '15,120' : '15120' });
  },

  pickPreset(e) {
    const k = e.currentTarget.dataset.k;
    const p = savePreferences(Object.assign({ preset: k }, PRESET_MAP[k] || {}));
    if (!p) return;
    this.setData({ p, sample: p.thousands ? '15,120' : '15120' });
    U.toast('已套用「' + (PRESETS.find(x => x.k === k) || {}).n + '」');
  },
  pickFn(e) { const p = savePreferences({ fnKey: e.currentTarget.dataset.k, preset: 'custom' }); if (p) this.setData({ p }); },
  toggle(e) {
    const k = e.currentTarget.dataset.k;
    const p = savePreferences({ [k]: !this.data.p[k], preset: 'custom' });
    if (p) this.setData({ p, sample: p.thousands ? '15,120' : '15120' });
  },
  reset() {
    const p = savePreferences({ preset: 'default', ...PRESET_MAP.default });
    if (!p) return;
    this.setData({ p, sample: p.thousands ? '15,120' : '15120' });
    U.toast('已恢复默认');
  }
});

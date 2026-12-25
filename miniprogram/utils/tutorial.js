const VERSION = 3;
const KEY = 'guyuji_tutorial_state_v3';
const STEPS = [
  { id: 1, section: '首页', selector: '#tutorial-home', title: '先看天气和参谋解读', desc: '首页展示当前位置天气与参谋解读。四个入口分别是新增地块、巡田记一笔、记收支和 AI 种地决策；前三个先在下方对话里填必要信息，第四个直接开聊。', details: ['天气缺测会明确提示，可重新选择位置。', '解读可查看依据，接着问或处理待办。', '前三个填完交给参谋拟草稿，保存仍需确认。'], image: '/subpackages/guide/assets/step-1.jpg', marker: '天气和解读在这里', caption: '顶部看天气，下面看参谋解读。', action: '去首页看看', url: '/pages/index/index', method: 'switchTab' },
  { id: 2, section: '地块', selector: '#tutorial-plots', title: '按地块问，按种植季管', desc: '顶部可问参谋、查农资与粮食。添加地块后，从详情管理面积、位置和种植季；游客可先浏览，操作时再登录。', details: ['顶部问参谋与农资入口可直接打开。', '添加地块填写名称、亩数，位置可稍后补。', '从地块详情查看当前季、往季或开始新一季。'], image: '/subpackages/guide/assets/step-2.jpg', marker: '点这里添加地块', caption: '点“添加地块”，再进详情管种植季。', action: '去地块管理', url: '/pages/plots/plots', method: 'switchTab' },
  { id: 3, section: '参谋', selector: '#tutorial-input', title: '在真实输入框里说需求', desc: '先选范围，再输入问题、农事或收支。参谋使用同一个对话入口；涉及保存会先给草稿，核对并确认后才记录。', details: ['确认当前地块或账本范围。', '输入问题，或切换语音说一笔记录。', '检查草稿再保存；AI 建议仅供参考。'], image: '/subpackages/guide/assets/step-3.jpg', marker: '在这里输入或说话', caption: '在输入框提问或说一笔，保存前先核对。', action: '去问 AI 参谋', url: '/pages/chat/chat', method: 'navigateTo' },
  { id: 4, section: '账本', selector: '#tutorial-ledger', title: '先看范围，再查每笔收支', desc: '顶部显示账本范围与收支，搜索可找账目、地块和备注，底部记一笔。游客不展示私人账目，登录后再记账。', details: ['范围决定统计哪些种植季，不自动扩大到往季。', '搜索、筛选以及列表、月历、周历可回查账目。', '底部记一笔，保存前核对金额、用途和结款状态。'], image: '/subpackages/guide/assets/step-4.jpg', marker: '底部这里记一笔', caption: '点底部“记一笔”，搜索可找原账。', action: '去账本看看', url: '/pages/ledger/ledger', method: 'switchTab' }
];

function validVersion(value) { return Number.isSafeInteger(value) && value >= 0 ? value : 0; }
function timestamp(value) { return Number.isFinite(value) && value > 0 ? value : 0; }
function identity() {
  const state = require('./auth.js').state();
  return { owner: state.status === 'authenticated' ? state.openid : 'guest', generation: state.generation };
}
function storageKey(owner) { return KEY + '_' + encodeURIComponent(owner); }
function record(owner) {
  let value = {};
  try { value = wx.getStorageSync(storageKey(owner)) || {}; } catch (error) {}
  return value.owner === owner ? value : {};
}
function write(owner, value) {
  try { wx.setStorageSync(storageKey(owner), Object.assign({}, value, { owner })); } catch (error) {}
  return value;
}
function read() {
  const value = record(identity().owner);
  return { tutorialVersionSeen: validVersion(value.tutorialVersionSeen), tutorialShownAt: timestamp(value.tutorialShownAt) };
}
function markSeen() {
  const owner = identity().owner, current = record(owner);
  if (validVersion(current.tutorialVersionSeen) >= VERSION) return read();
  return write(owner, Object.assign({}, current, {
    tutorialVersionSeen: VERSION, tutorialShownAt: Date.now(), pending: owner !== 'guest'
  }));
}
function syncFromAccount(result) {
  const owner = identity().owner;
  if (owner === 'guest' || !result || result.openid !== owner || !result.user) return read();
  const user = result.user, current = record(owner);
  const required = validVersion(user.tutorialRequiredVersion), resetAt = timestamp(user.tutorialResetAt);
  if (resetAt < timestamp(current.tutorialResetAt) || required < validVersion(current.tutorialRequiredVersion)) return read();
  const sameGate = validVersion(current.tutorialRequiredVersion) === required && timestamp(current.tutorialResetAt) === resetAt;
  const pending = current.pending === true && current.tutorialVersionSeen === VERSION && timestamp(current.tutorialShownAt) > 0
    && sameGate;
  const remote = validVersion(user.tutorialVersionSeen);
  const keepFuture = sameGate && remote > 0 && validVersion(current.tutorialVersionSeen) > VERSION && current.tutorialVersionSeen > remote;
  write(owner, {
    tutorialVersionSeen: keepFuture ? current.tutorialVersionSeen : pending && remote < VERSION ? VERSION : remote,
    tutorialShownAt: keepFuture || pending && remote < VERSION ? timestamp(current.tutorialShownAt) : timestamp(user.tutorialShownAt),
    tutorialRequiredVersion: required, tutorialResetAt: resetAt, pending: pending && remote < VERSION
  });
  if (tour && (tour.required !== required || tour.resetAt !== resetAt)) cancel();
  if (!sameGate) stoppedIdentity = null;
  return read();
}
function completion() {
  const owner = identity().owner, value = record(owner);
  if (owner === 'guest' || !value.pending || value.tutorialVersionSeen !== VERSION || !timestamp(value.tutorialShownAt)
    || validVersion(value.tutorialRequiredVersion) > VERSION) return null;
  return { owner, tutorialVersion: VERSION, tutorialResetAt: timestamp(value.tutorialResetAt) };
}
function shouldShow() { return read().tutorialVersionSeen < VERSION; }
function steps() { return STEPS.map(step => Object.assign({}, step, { details: step.details.slice() })); }

let tour;
let activePage;
let stoppedIdentity;
let unsubscribe;
function sameIdentity(left, right) { return left && right && left.owner === right.owner && left.generation === right.generation; }
function hide(page) {
  if (page && page.data.tutorialModel && page.data.tutorialModel.visible) page.setData({ tutorialModel: { visible: false } });
}
function cancel() {
  if (tour) { clearTimeout(tour.timer); stoppedIdentity = tour.identity; }
  tour = null;
  hide(activePage);
}
function background() { cancel(); delete getApp().globalData.tutorialReplay; }
function replay() {
  const request = identity(), globalData = getApp().globalData;
  cancel();
  globalData.tutorialReplay = request;
  try { wx.switchTab({ url: STEPS[0].url, fail: () => { if (globalData.tutorialReplay === request) delete globalData.tutorialReplay; } }); }
  catch (error) { if (globalData.tutorialReplay === request) delete globalData.tutorialReplay; }
}
function layout(rect, height, info) {
  const width = info.windowWidth, windowHeight = info.windowHeight;
  if (![width, windowHeight, height, rect && rect.left, rect && rect.top, rect && rect.width, rect && rect.height].every(Number.isFinite)
    || width < 160 || height <= 0 || rect.width <= 0 || rect.height <= 0) return null;
  const safe = info.safeArea || {}, screenTop = info.screenTop || 0;
  const top = Math.max(12, (safe.top || 0) - screenTop), bottom = Math.min(windowHeight - 12, (safe.bottom || windowHeight) - screenTop);
  const left = Math.max(12, safe.left || 0), right = Math.min(width - 12, safe.right || width);
  const rectRight = rect.left + rect.width, rectBottom = rect.top + rect.height;
  if (rect.left >= right || rectRight <= left || rect.top >= bottom || rectBottom <= top || bottom - top < 120 || right - left < 120) return null;
  const popHeight = Math.min(height, bottom - top);
  const below = rectBottom + 12;
  const popTop = below + popHeight <= bottom ? below : Math.max(top, Math.min(rect.top - popHeight - 12, bottom - popHeight));
  const spotLeft = Math.max(left, rect.left - 6), spotTop = Math.max(top, rect.top - 6);
  return {
    rectStyle: 'left:' + spotLeft + 'px;top:' + spotTop + 'px;width:' + (Math.min(right, rectRight + 6) - spotLeft) + 'px;height:' + (Math.min(bottom, rectBottom + 6) - spotTop) + 'px;',
    popoverStyle: 'left:' + left + 'px;right:' + (width - right) + 'px;top:' + popTop + 'px;max-height:' + (bottom - top) + 'px;'
  };
}
function validTour(current, page) {
  return tour === current && activePage === page && page._tutorialActive && sameIdentity(current.identity, identity());
}
function show(page) {
  const current = tour, step = current && STEPS[current.index];
  if (!current || !step || !page._tutorialReady || !page._tutorialActive || current.phase === 'measuring' || current.phase === 'visible') return;
  if (!sameIdentity(current.identity, identity()) || '/' + page.route !== step.url) return cancel();
  if (current.phase === 'navigating' && !current.arrived) return;
  clearTimeout(current.timer);
  current.phase = 'measuring';
  current.timer = setTimeout(() => { if (tour === current) cancel(); }, 3000);
  if (!page.createSelectorQuery || !page.selectComponent) return cancel();
  page.createSelectorQuery().select(step.selector).boundingClientRect(rect => {
    if (!validTour(current, page)) return;
    if (!rect || rect.width <= 0 || rect.height <= 0) return cancel();
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    if (!layout(rect, 1, info)) return cancel();
    page.setData({ tutorialModel: Object.assign({}, step, { visible: true, ready: false, index: current.index, total: STEPS.length }) }, () => {
      if (!validTour(current, page)) return;
      const coach = page.selectComponent('#tutorial-coach');
      if (!coach || !coach.measure) return cancel();
      coach.measure(popover => {
        if (!validTour(current, page)) return;
        const geometry = layout(rect, popover && popover.height, info);
        if (!geometry) return cancel();
        clearTimeout(current.timer);
        current.phase = 'visible';
        page.setData({ tutorialModel: Object.assign({}, page.data.tutorialModel, geometry, { ready: true }) });
      });
    });
  }).exec();
}
function start(page, auto) {
  if (!page._tutorialActive || !page._tutorialReady) return;
  activePage = page;
  const globalData = getApp().globalData, replay = sameIdentity(globalData.tutorialReplay, identity());
  if (globalData.tutorialReplay && !replay) delete globalData.tutorialReplay;
  if (replay && page.route === 'pages/index/index') { cancel(); stoppedIdentity = null; delete globalData.tutorialReplay; }
  if (tour) return show(page);
  const auth = require('./auth.js');
  if (!auto || (!replay && (!shouldShow() || sameIdentity(stoppedIdentity, identity()))) || (!replay && !auth.isAuthenticated() && auth.canRestore())) return;
  const value = record(identity().owner);
  tour = { identity: identity(), index: 0, phase: 'starting', required: validVersion(value.tutorialRequiredVersion), resetAt: timestamp(value.tutorialResetAt) };
  show(page);
}
function finish(page) {
  if (!tour || tour.phase !== 'visible' || !validTour(tour, page) || !page.data.tutorialModel.ready) return cancel();
  markSeen();
  cancel();
  if (require('./auth.js').isAuthenticated()) require('./sync.js').syncTutorial().catch(() => null);
}
function next(page) {
  const current = tour;
  if (!current || current.phase !== 'visible') return;
  if (!validTour(current, page)) return cancel();
  if (current.index === STEPS.length - 1) return finish(page);
  current.index++;
  current.phase = 'navigating';
  current.source = page;
  current.arrived = false;
  hide(page);
  const step = STEPS[current.index];
  current.timer = setTimeout(() => { if (tour === current) cancel(); }, 5000);
  try {
    wx[step.method]({ url: step.url, success: () => {
      if (tour !== current) return;
      if (!sameIdentity(current.identity, identity())) return cancel();
      current.arrived = true;
      if (activePage && activePage._tutorialActive && '/' + activePage.route === step.url) show(activePage);
    }, fail: () => { if (tour === current) cancel(); } });
  } catch (error) { cancel(); }
}
function decorate(definition, route, auto) {
  definition.data = Object.assign({}, definition.data, { tutorialModel: { visible: false } });
  definition.maybeStartTutorial = function () { start(this, auto); };
  definition.onTutorialNext = function () { next(this); };
  definition.onTutorialSkip = function () { finish(this); };
  definition.closeTutorial = function () { cancel(); };
  ['onShow', 'onReady', 'onHide', 'onUnload', 'onResize'].forEach(name => {
    const original = definition[name];
    definition[name] = function (...args) {
      if (!this.route) this.route = route;
      if (name === 'onShow' || name === 'onReady') {
        this._tutorialActive = true;
        if (name === 'onReady') this._tutorialReady = true;
        if (!unsubscribe) unsubscribe = require('./auth.js').subscribe(() => {
          if (tour && !sameIdentity(tour.identity, identity())) cancel();
        });
        activePage = this;
      } else if (name === 'onResize') {
        if (activePage === this) cancel();
      } else {
        this._tutorialActive = false;
        hide(this);
        if (activePage === this && (!tour || tour.phase !== 'navigating' || tour.source !== this)) cancel();
      }
      const result = original && original.apply(this, args);
      if (name === 'onShow' || name === 'onReady') start(this, auto);
      return result;
    };
  });
  return definition;
}

module.exports = { VERSION, KEY, read, markSeen, syncFromAccount, shouldShow, steps, completion, decorate, background, layout, replay };

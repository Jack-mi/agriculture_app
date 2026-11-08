// 订阅消息 · 客户端侧
// 三类模板都是「一次性订阅」：用户点一次「允许」= 1 次推送额度，额度权威在云端
// users.subs（weatherDaily 发送成功时扣减）。本地只缓存一份副本，用来决定
// 「要不要提醒用户补订阅」——低于水位线就在首页露出开启横幅。
//
// 注意：wx.requestSubscribeMessage 必须由用户点击触发（基础库 2.8.2+），
// 所以这里只暴露 ask()，由横幅/设置项的 bindtap 调用，不做 onShow 自动弹。
const sync = require('./sync.js');
const auth = require('./auth.js');

const TMPL = {
  weather: 'uBHxIQ4wSvJUk3OlAjrc-6i9S2nCzsyVmz5AobkEY4o', // 天气提醒
  task: 'QMWy3vM6cTQ9047ntC71B3yon6V2QuI4YVLonHwx1eU',    // 日程提醒
  alert: '2Km2bGsLWsuTEYSU9cZ28SeZUEPJ_W-ey5dULONH6z0'    // 气象灾害预警
};
const KINDS = ['weather', 'alert', 'task'];
// 水位线：任一类额度低于这个数就提醒补订（一次弹窗可补三类）
const BUFFER = 3;
const ASK_KEY = 'guyuji_sub_lastask';

function credits() { return sync.subs(); }

// 需要补订的类目（纯函数，可单测）
function needKinds(subs, buffer) {
  const b = buffer === undefined ? BUFFER : buffer;
  return KINDS.filter(k => ((subs || {})[k] || 0) < b);
}

// 今天是否已经请用户订阅过（弹窗一天最多一次，不烦人；纯函数，可单测）
function askedToday(lastAsk, today) { return !!lastAsk && lastAsk === today; }

function markAsked(today) { wx.setStorageSync(ASK_KEY + '_' + auth.requireSession().openid, today); }
function lastAsk() { try { return wx.getStorageSync(ASK_KEY + '_' + auth.requireSession().openid) || ''; } catch (e) { return ''; } }

// 首页横幅是否该出现：有地在种 + 有类目低于水位 + 今天没弹过
function shouldShowBanner(hasPlots, today) {
  if (!auth.isAuthenticated() || !hasPlots) return false;
  if (askedToday(lastAsk(), today)) return false;
  return needKinds(credits()).length > 0;
}

// User gestures open the panel directly; all accepted templates share one receipt.
let asking;
function ask(kinds, today) {
  let snapshot;
  try { snapshot = auth.requireSession(); } catch (error) { return Promise.reject(error); }
  if (asking && asking.generation === snapshot.generation) return asking.promise;
  const list = Array.from(new Set((kinds && kinds.length ? kinds : KINDS).filter(k => TMPL[k])));
  const registrationId = 'sub_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
  const promise = new Promise(resolve => {
    wx.requestSubscribeMessage({
      tmplIds: list.map(k => TMPL[k]),
      success: async res => {
        const accepted = list.filter(k => res[TMPL[k]] === 'accept');
        const rejected = list.filter(k => res[TMPL[k]] !== 'accept');
        try {
          auth.check(snapshot);
          markAsked(today || new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10));
          if (accepted.length) await sync.registerSubscriptions(accepted, registrationId);
          auth.check(snapshot);
          resolve({ accepted, rejected, status: accepted.length ? 'registered' : 'rejected', schedulerEnabled: false });
        } catch (error) {
          resolve({ accepted, rejected, status: error.code === 'account_changed' ? 'failed' : 'pending', reason: error.code || 'storage', schedulerEnabled: false });
        }
      },
      fail: error => {
        try { auth.check(snapshot); } catch (changed) { return resolve({ accepted: [], rejected: [], status: 'failed', reason: 'account_changed', schedulerEnabled: false }); }
        require('./diagnostics.js').report('subscription.request', error);
        const reason = error.errCode === 20004 ? 'switch_off' : 'subscription_failed';
        resolve({ accepted: [], rejected: [], status: 'failed', reason, schedulerEnabled: false });
      }
    });
  });
  const operation = { generation: snapshot.generation, promise: null };
  operation.promise = promise.finally(() => { if (asking === operation) asking = null; });
  asking = operation;
  return operation.promise;
}

function feedback(result) {
  if (result.status === 'registered') return '授权已登记，自动推送暂未开启';
  if (result.status === 'pending') return '微信已授权，登记待重试';
  if (result.reason === 'switch_off') return '微信提醒总开关关闭，请在小程序设置中开启';
  if (result.status === 'failed') return '订阅调用失败，请重试';
  return '本次未允许提醒，不影响其他功能';
}

module.exports = { TMPL, KINDS, BUFFER, needKinds, askedToday, shouldShowBanner, ask, credits, feedback };

// 首页「一卡一会话」生命周期管理：生成独立 threadKey、提炼大白话标题、按今天/昨天/以前分组并合并本机+云端历史
const U = require('./util.js');

const INTENT_META = {
  photo: { icon: '/assets/icons/cam_green.svg', label: '拍照识别' },
  log:   { icon: '/assets/icons/home_log.svg', label: '记农活' },
  cost:  { icon: '/assets/icons/home_cost.svg', label: '记账' },
  ask:   { icon: '/assets/icons/message_green.svg', label: '问参谋' },
  voice: { icon: '/assets/icons/mic_green.svg', label: '语音提问' },
  plot:  { icon: '/assets/icons/home_land.svg', label: '新增地块' }
};

const PHOTO_SCENES = [
  {
    id: 'receipt',
    icon: '/assets/icons/receipt_text_green.svg',
    title: '拍农资小票 / 卖粮单',
    desc: '拍完自动帮你记账，不用手填',
    prompt: '请识别这张票据上的品名、数量、总金额和往来方，帮我拟成记账草稿，保存前给我核对'
  },
  {
    id: 'disease',
    icon: '/assets/icons/sprout_green.svg',
    title: '拍病叶 / 虫害',
    desc: '帮你看看啥毛病、该怎么治',
    prompt: '请帮我看看这张作物照片是什么病虫害或苗情问题，给出原因和防治建议'
  },
  {
    id: 'bottle',
    icon: '/assets/icons/flask_agri.svg',
    title: '拍药瓶 / 化肥袋',
    desc: '帮你看说明书、记农资用量',
    prompt: '请帮我看一下这个农资包装说明书的适用作物、常见亩用量和注意事项'
  }
];

function createSessionContext(intent, overrides) {
  const safeIntent = INTENT_META[intent] ? intent : 'ask';
  const key = 'hs_' + safeIntent + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  return Object.assign({
    sourcePage: 'index',
    scopeType: 'allPlots',
    homeConversation: true,
    threadKey: key,
    sessionIntent: safeIntent
  }, overrides || {});
}

function inferIntent(threadKey, explicitIntent) {
  if (explicitIntent && INTENT_META[explicitIntent]) return explicitIntent;
  const key = String(threadKey || '');
  const match = key.match(/^hs_(photo|log|cost|ask|voice|plot)_/);
  if (match) return match[1];
  return 'ask';
}

function cleanTitle(raw, intent) {
  let s = String(raw || '').trim()
    .replace(/。请(?:先)?拟(?:一份|成)(?:地块|农事记录|账目)草稿，保存前给我核对。?/g, '')
    .replace(/。?保存前给我核对。?/g, '')
    .replace(/^请识别这张票据上的.*?帮我拟成记账草稿$/g, '拍小票记账')
    .replace(/^请帮我看看这张作物照片.*$/g, '拍照识病')
    .replace(/^请帮我看一下这个农资包装.*$/g, '拍药瓶看说明')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s === '查看图片') return (INTENT_META[intent] && INTENT_META[intent].label) || '对话记录';
  return s.length > 22 ? s.slice(0, 22) + '…' : s;
}

function badgeForActionType(actionType) {
  const type = String(actionType || '');
  if (/^(cost|grainSale|debt)\./.test(type)) return '已记账';
  if (/^log\./.test(type)) return '已记农活';
  if (/^plot\./.test(type)) return '已建地块';
  if (/^task\./.test(type)) return '已设待办';
  return '已保存';
}

function iconForIntent(intent) {
  return (INTENT_META[intent] && INTENT_META[intent].icon) || '/assets/icons/message_green.svg';
}

function labelForIntent(intent) {
  return (INTENT_META[intent] && INTENT_META[intent].label) || '问参谋';
}

function dateStrOf(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const pad = n => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function timeLabelOf(ts, todayStr) {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const pad = n => (n < 10 ? '0' + n : '' + n);
  const day = dateStrOf(ts);
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
  if (day === todayStr) return hm;
  const yesterday = U.addDays(todayStr, -1);
  if (day === yesterday) return '昨天 ' + hm;
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

function groupOf(ts, todayStr) {
  const day = dateStrOf(ts);
  if (day === todayStr) return '今天';
  if (day === U.addDays(todayStr, -1)) return '昨天';
  return '以前';
}

function buildAskSuggestions(plots, growingSeasons, cropNameOf) {
  const seasons = Array.isArray(growingSeasons) ? growingSeasons : [];
  const plotList = Array.isArray(plots) ? plots : [];
  const firstSeason = seasons[0] || null;
  const firstPlot = (firstSeason && plotList.find(p => p.id === firstSeason.plotId)) || plotList[0] || null;
  const plotName = firstPlot && firstPlot.name ? firstPlot.name : '';
  const cropName = firstSeason && firstSeason.crop && typeof cropNameOf === 'function' ? cropNameOf(firstSeason.crop) : '';
  return [
    {
      id: 'cost',
      icon: '/assets/icons/wallet_green.svg',
      title: '今年一共花了多少钱、还欠谁？',
      desc: '直接翻账本，按地块给你算清楚',
      prompt: '今年一共花了多少钱、还欠谁？'
    },
    {
      id: 'weather',
      icon: '/assets/icons/cloud_sun_green.svg',
      title: plotName ? `明天${plotName}能不能下地打药？` : '明天能不能下地打药？',
      desc: '看明天风大小、温度和会不会下雨',
      prompt: plotName ? `明天${plotName}能不能下地打药？` : '明天能不能下地打药？'
    },
    {
      id: 'crop',
      icon: '/assets/icons/leaf_agri.svg',
      title: cropName ? `${cropName}发黄、长势慢怎么办？` : '庄稼发黄、长势慢怎么办？',
      desc: '直接告诉你原因和怎么处理',
      prompt: cropName ? `${cropName}发黄、长势慢怎么办？` : '庄稼发黄、长势慢怎么办？'
    }
  ];
}

function mergeAndGroupThreads(localThreads, remoteThreads, todayStr) {
  const today = todayStr || U.today();
  const byKey = new Map();
  const ingest = item => {
    if (!item || !item.threadKey) return;
    const key = String(item.threadKey);
    const prev = byKey.get(key) || {};
    const updatedAt = Math.max(Number(item.updatedAt) || 0, Number(prev.updatedAt) || 0);
    const createdAt = Math.min(
      Number(item.createdAt) || Number(item.updatedAt) || Infinity,
      Number(prev.createdAt) || Number(prev.updatedAt) || Infinity
    );
    const intent = inferIntent(key, item.intent || prev.intent);
    const rawTitle = item.title || prev.title || item.firstUserText || prev.firstUserText || item.preview || prev.preview || '';
    const title = key === 'home-advisor' && !item.title && !prev.title
      ? (rawTitle ? cleanTitle(rawTitle, intent) : '以前的历史对话')
      : cleanTitle(rawTitle, intent);
    byKey.set(key, {
      key,
      threadKey: key,
      intent,
      icon: iconForIntent(intent),
      title,
      badge: item.badge || prev.badge || '',
      count: Math.max(Number(item.count || item.messageCount) || 0, Number(prev.count) || 0),
      updatedAt,
      createdAt: Number.isFinite(createdAt) ? createdAt : updatedAt,
      timeLabel: timeLabelOf(updatedAt, today),
      group: groupOf(updatedAt, today),
      context: Object.assign({}, prev.context || {}, item.context || {})
    });
  };
  (remoteThreads || []).forEach(ingest);
  (localThreads || []).forEach(ingest);

  const flat = Array.from(byKey.values())
    .filter(item => item.count > 0 || item.title)
    .sort((a, b) => (b.updatedAt - a.updatedAt) || a.key.localeCompare(b.key));

  const groups = ['今天', '昨天', '以前']
    .map(label => ({ label, items: flat.filter(item => item.group === label) }))
    .filter(group => group.items.length > 0);

  return { flat, groups };
}

const ACTIVE_TASK_PREFIX = 'guyuji_active_home_task_';
const ACTIVE_TASK_TTL_MS = 15 * 60 * 1000;

function activeTaskKey(openid) {
  return openid ? ACTIVE_TASK_PREFIX + openid : '';
}

function saveActiveTask(openid, task) {
  const key = activeTaskKey(openid);
  if (!key || !task || !task.reqId || !task.threadKey) return null;
  const record = {
    reqId: String(task.reqId),
    threadKey: String(task.threadKey),
    title: cleanTitle(task.title || '', task.intent || 'ask'),
    intent: inferIntent(task.threadKey, task.intent),
    startedAt: Number(task.startedAt) || Date.now(),
    updatedAt: Date.now(),
    status: task.status || 'running'
  };
  try { wx.setStorageSync(key, record); } catch (e) {}
  return record;
}

function loadActiveTask(openid) {
  const key = activeTaskKey(openid);
  if (!key) return null;
  try {
    const raw = wx.getStorageSync(key);
    if (!raw || !raw.reqId || !raw.threadKey) return null;
    if (Date.now() - (Number(raw.updatedAt || raw.startedAt) || 0) > ACTIVE_TASK_TTL_MS) {
      wx.removeStorageSync(key);
      return null;
    }
    return raw;
  } catch (e) { return null; }
}

function clearActiveTask(openid, reqId) {
  const key = activeTaskKey(openid);
  if (!key) return;
  try {
    if (reqId) {
      const current = wx.getStorageSync(key);
      if (current && current.reqId && current.reqId !== reqId) return;
    }
    wx.removeStorageSync(key);
  } catch (e) {}
}

function guestHistoryGroups() {
  return [{
    label: '示例记录（登录后保存你的记录）',
    items: [
      { key: 'guest-sample-ask', icon: '/assets/icons/message_green.svg', title: '示例 · 东地小麦浇水建议', timeLabel: '示例', badge: '预览' },
      { key: 'guest-sample-cost', icon: '/assets/icons/home_cost.svg', title: '示例 · 买种子 ¥1,280', timeLabel: '示例', badge: '预览' }
    ]
  }];
}

module.exports = {
  INTENT_META,
  PHOTO_SCENES,
  createSessionContext,
  inferIntent,
  cleanTitle,
  badgeForActionType,
  iconForIntent,
  labelForIntent,
  buildAskSuggestions,
  mergeAndGroupThreads,
  guestHistoryGroups,
  saveActiveTask,
  loadActiveTask,
  clearActiveTask
};

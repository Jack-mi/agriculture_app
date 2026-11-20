const VERSION = 2;
const KEY = 'guyuji_tutorial_state_v1';

const STEPS = [
  { selector: '#tutorial-sample', title: '先看看田里的一天', desc: '用一块示例地，看看田祖记怎样把地块、农活、账目和参谋建议放在一起。', nextText: '去地块看看' },
  { selector: '#tutorial-add-plot', title: '添加地块，再开一季', desc: '在「地块」页点「＋ 添加」，填名称和亩数；建好后再开始新一季。', nextText: '回到今天' },
  { selector: '#tutorial-advisor', title: '不会点，就直接说', desc: '问建议、记一笔、改任务都可以先告诉参谋，保存前由你确认。' },
  { selector: '#tutorial-manual', title: '也可以手动记', desc: '账和农活分开记，之后可在本季和账本里查看。最后一步登录后，就能添加你的第一块地。' }
];

function validVersion(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function read() {
  let value = {};
  try { value = wx.getStorageSync(KEY) || {}; } catch (error) {}
  return {
    tutorialVersionSeen: validVersion(value.tutorialVersionSeen),
    tutorialShownAt: Number.isFinite(value.tutorialShownAt) && value.tutorialShownAt > 0 ? value.tutorialShownAt : 0
  };
}

function write(value) {
  try { wx.setStorageSync(KEY, value); } catch (error) {}
  return value;
}

function markSeen() {
  const current = read();
  if (current.tutorialVersionSeen >= VERSION) return current;
  return write({ tutorialVersionSeen: VERSION, tutorialShownAt: Date.now() });
}

function syncFromAccount(result) {
  const user = result && result.user || {};
  const version = validVersion(user.tutorialVersionSeen);
  const current = read();
  if (version <= current.tutorialVersionSeen) return current;
  return write({
    tutorialVersionSeen: version,
    tutorialShownAt: Number.isFinite(user.tutorialShownAt) && user.tutorialShownAt > 0 ? user.tutorialShownAt : Date.now()
  });
}

function shouldShow() { return read().tutorialVersionSeen < VERSION; }
function steps() { return STEPS.map(step => Object.assign({}, step)); }

module.exports = { VERSION, KEY, read, markSeen, syncFromAccount, shouldShow, steps };

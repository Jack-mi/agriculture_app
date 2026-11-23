Page({
  data: {
    steps: [
      { id: 1, section: '首页', title: '先看解读，再安排今天', desc: '首页把天气、地块和待办放在一起。先看参谋解读，再点待办或能力入口继续处理。', image: '/assets/guide/step-1.jpg', action: '去首页看看', url: '/pages/index/index', method: 'switchTab' },
      { id: 2, section: '地块', title: '先建地块，再开种植季', desc: '在地块页点「＋ 添加地块」，填名称和亩数；进入地块详情后，再选择作物开一季。', image: '/assets/guide/step-2.jpg', action: '去地块管理', url: '/pages/plots/plots', method: 'switchTab' },
      { id: 3, section: '参谋', title: '想问、想记，直接说', desc: '问建议、记一笔、改待办都可以直接说。涉及保存时，参谋会先给你草稿，确认后才写入。', image: '/assets/guide/step-3.jpg', action: '去问 AI 参谋', url: '/pages/chat/chat', method: 'navigateTo' },
      { id: 4, section: '账本', title: '每笔收支，都能回头查', desc: '账本可以搜账目、按地块筛选，也能切换列表、月历和周历；点底部「记一笔」开始记录。', image: '/assets/guide/step-4.jpg', action: '去账本看看', url: '/pages/ledger/ledger', method: 'switchTab' }
    ]
  },
  go(e) {
    const step = this.data.steps.find(item => item.id === Number(e.currentTarget.dataset.id));
    if (!step) return;
    wx[step.method]({ url: step.url });
  },
  back() { wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/index/index' }) }); }
});

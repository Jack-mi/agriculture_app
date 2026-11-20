Page({
  data: {
    steps: [
      { id: 1, title: '先看首页示例', desc: '首页集中展示地块、农事和账目。点「去地块看看」，继续了解怎么开始。', image: '/assets/guide/step-1.jpg' },
      { id: 2, title: '添加第一块地', desc: '在地块页点「＋ 添加」，填写名称和亩数，之后再选择作物开一季。', image: '/assets/guide/step-2.jpg' },
      { id: 3, title: '直接告诉参谋', desc: '问建议、记一笔、改任务都可以直接说，保存前会先让你确认。', image: '/assets/guide/step-3.jpg' },
      { id: 4, title: '也能手动记录', desc: '账和农活分开记录，之后可在种植季和账本里随时查看。', image: '/assets/guide/step-4.jpg' }
    ]
  },
  back() { wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/index/index' }) }); }
});

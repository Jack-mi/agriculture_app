// 任务详情：为什么 · 怎么做 · 依据 · 推荐用药（过登记校验）
// 底部：跟参谋说（带上这条任务）/ 去记一笔（日志预填，保存后任务自动完成）
const store = require('../../utils/store.js');
const advisor = require('../../utils/advisor.js');
const pesticide = require('../../utils/pesticide.js');
const C = require('../../utils/const.js');
const U = require('../../utils/util.js');

Page({
  data: { t: null, prods: [], blocked: [], lvName: '', lvCls: '' },

  onLoad(q) { this.id = decodeURIComponent(q.id || ''); },
  onShow() { this.render(); },

  render() {
    const t = advisor.taskDetail(this.id);
    if (!t) { U.toast('这条任务已不在了'); return setTimeout(() => wx.navigateBack(), 600); }
    const lv = { now: ['马上办', 'red'], week: ['这周', 'org'], later: ['往后', 'gry'], soft: ['提醒', 'gry'] }[t.bucket] || ['', ''];
    const prods = t.target ? pesticide.recommend(t.cropKey, t.target).map(p => Object.assign({}, p, { rateText: p.rate[0] + '–' + p.rate[1] + ' ' + p.unit })) : [];
    const statusText = { done: '已完成', dismissed: '已去掉', expired: '已过期' }[t.status] || '';
    this.setData({ t, prods, blocked: t.target ? pesticide.blocked(t.target) : [], lvName: lv[0], lvCls: lv[1], statusText });
    wx.setNavigationBarTitle({ title: '任务详情' });
  },

  openDoc() {
    const d = this.data.t.doc;
    if (!d) return;
    wx.showModal({ title: d.title, content: d.excerpt + '\n\n—— ' + d.org + ' · ' + d.year, showCancel: false, confirmText: '知道了' });
  },
  talk() { this.setData({ advisorOpen: true, advisorContext: { sourcePage: 'task', taskId: this.id, seasonId: this.data.t.seasonId, plotId: this.data.t.plotId } }); },
  closeAdvisor() { this.setData({ advisorOpen: false }); },
  complete() {
    wx.showModal({ title: '确认已完成', content: '只完成这条待办，不会自动生成农事或费用。', confirmText: '完成', success: result => {
      if (!result.confirm) return;
      try {
        if (store.executeBusiness) {
          const outcome = store.executeBusiness('task.complete', { taskId: this.id, date: U.today() });
          if (!outcome.ok) return U.toast('完成失败，原待办保留');
        } else store.tasks.complete(this.id, '', U.today());
        this.render(); U.toast('已存本机 · 待上传');
      } catch (error) { U.toast('完成失败，原待办保留'); }
    } });
  },
  changeDue(e) {
    const date = e.detail.value;
    wx.showModal({ title: '确认改期', content: '将「' + this.data.t.title + '」改到 ' + date + '，不修改农事记录。', confirmText: '改期', success: result => {
      if (!result.confirm) return;
      try {
        if (store.executeBusiness) {
          const outcome = store.executeBusiness('task.update', { taskId: this.id, patch: { dueStart: date, dueEnd: date } });
          if (!outcome.ok) return U.toast('改期失败，原日期保留');
        } else store.tasks.setDue(this.id, date, date);
        this.render(); U.toast('已改期');
      } catch (error) { U.toast('改期失败，原日期保留'); }
    } });
  },
  dismiss() {
    wx.showModal({ title: '这条不做了', editable: true, placeholderText: '写一下原因', confirmText: '不做', success: result => {
      if (!result.confirm || !(result.content || '').trim()) return;
      try {
        if (store.executeBusiness) {
          const outcome = store.executeBusiness('task.dismiss', { taskId: this.id, reason: result.content.trim() });
          if (!outcome.ok) return U.toast('未保存，请重试');
        } else store.tasks.dismiss(this.id, result.content.trim());
        this.render();
      } catch (error) { U.toast('未保存，请重试'); }
    } });
  },
  // 去记一笔：带上活的类型 + 推荐农资品类 + 面积，进入已有记事页；保存后回调完成任务
  goLog() {
    const t = this.data.t;
    const plot = store.plots.get(t.plotId) || {};
    const q = ['seasonId=' + t.seasonId, 'taskId=' + encodeURIComponent(t.id), 'ops=' + encodeURIComponent((t.ops || []).join(',')),
      'mat=' + encodeURIComponent(t.matType || ''), 'mu=' + (plot.area || '')];
    wx.navigateTo({ url: '/pages/log-edit/log-edit?' + q.join('&') });
  },
  reopen() { try { if (store.executeBusiness) store.executeBusiness('task.reopen', { taskId: this.id }); else store.tasks.reopen(this.id); this.render(); U.toast('已放回待办'); } catch (error) { U.toast('未完成，请核对原待办'); } }
});

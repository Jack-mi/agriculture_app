const store = require('../../utils/store.js');
const U = require('../../utils/util.js');
const auth = require('../../utils/auth.js');

function rows() {
  return store.memory.all().map(item => ({ id: item.id, text: item.userText || item.text || item.title || item.reason || '已保存的参谋记忆', scope: item.scope || item.plotId || '当前账号' }));
}

Page({
  data: { canUse: false, memoryRows: [] },
  onShow() { this.setData({ canUse: auth.isAuthenticated(), memoryRows: auth.isAuthenticated() ? rows() : [] }); },
  goHistory() { wx.navigateTo({ url: '/pages/chat/chat?history=1' }); },
  addMemory() {
    const session = auth.requireSession();
    wx.showModal({ title: '新增明确记忆', editable: true, placeholderText: '如：河边地不用某药', confirmText: '保存', success: result => {
      if (!result.confirm || !(result.content || '').trim()) return;
      const id = U.uid('memory');
      try {
        auth.check(session);
        const outcome = store.executeBusiness('memory.create', { id, userText: result.content.trim(), scope: {}, sourceMessageId: 'manual:' + id });
        if (!outcome.ok) return U.toast('记忆未保存');
        this.onShow();
      } catch (error) { U.toast('记忆未保存'); }
    } });
  },
  forgetMemory(e) {
    const id = e.currentTarget.dataset.id;
    const session = auth.requireSession(), version = store.businessDomain.version(store.memory.get(id));
    if (!version) return;
    wx.showModal({ title: '删除这条参谋记忆', content: '不会删除账目、农事或会话。', confirmText: '删除', success: result => {
      if (!result.confirm) return;
      try {
        auth.check(session);
        if (store.businessDomain.version(store.memory.get(id)) !== version) return U.toast('记忆已变化，请重新确认');
        const outcome = store.executeBusiness('memory.forget', { memoryId: id });
        if (!outcome.ok) return U.toast('未删除，请重试');
        this.setData({ memoryRows: this.data.memoryRows.filter(item => item.id !== id) });
      } catch (error) { U.toast('未删除，原记忆保留'); }
    } });
  },
  editMemory(e) {
    const id = e.currentTarget.dataset.id;
    const session = auth.requireSession();
    const original = store.memory.get(id);
    if (!original) return;
    const version = store.businessDomain.version(original);
    wx.showModal({ title: '修改明确记忆', editable: true, content: original.userText || original.text || '', confirmText: '保存', success: result => {
      if (!result.confirm || !(result.content || '').trim()) return;
      try {
        auth.check(session);
        if (store.businessDomain.version(store.memory.get(id)) !== version) return U.toast('记忆已变化，请重新确认');
        const outcome = store.executeBusiness('memory.update', { memoryId: id, userText: result.content.trim(), sourceMessageId: original.sourceMessageId || 'manual:' + id });
        if (!outcome.ok) return U.toast('记忆未保存，原值保留');
        this.setData({ memoryRows: this.data.memoryRows.map(item => item.id === id ? Object.assign({}, item, { text: result.content.trim() }) : item) });
      } catch (error) { U.toast('记忆未保存，原值保留'); }
    } });
  }
});

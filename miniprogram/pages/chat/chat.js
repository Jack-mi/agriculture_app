const tutorial = require('../../utils/tutorial.js');
const runtime = require('../../utils/advisor-runtime.js');
Page(tutorial.decorate(Object.assign({}, runtime, {
  data: JSON.parse(JSON.stringify(runtime.data)),
  onLoad(query) {
    let context = query || {};
    if (context.context) {
      try {
        try { context = JSON.parse(context.context); }
        catch (error) { context = JSON.parse(decodeURIComponent(context.context)); }
        if (!context || typeof context !== 'object' || Array.isArray(context)) throw new Error('invalid_context');
      } catch (error) {
        context = { sourcePage: 'index', ledgerRange: { filter: { currentGrowing: true }, version: 1 } };
        wx.showToast({ title: '范围未能读取，请重新选择', icon: 'none' });
      }
    }
    runtime.onLoad.call(this, context);
  }
}), 'pages/chat/chat', false));

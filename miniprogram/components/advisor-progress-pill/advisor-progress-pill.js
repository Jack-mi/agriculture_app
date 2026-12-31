const advisorHub = require('../../utils/advisor-hub.js');

Component({
  properties: {
    inPlace: { type: Boolean, value: false },
    hiddenWhenViewing: { type: Boolean, value: false }
  },
  data: {
    visible: false,
    done: false,
    line: '',
    stepBadge: '',
    reqId: '',
    threadKey: ''
  },
  lifetimes: {
    attached() {
      this._attached = true;
      this.syncTask();
      this._unsub = advisorHub.subscribe(() => this.syncTask());
    },
    detached() {
      this._attached = false;
      if (this._unsub) { this._unsub(); this._unsub = null; }
    }
  },
  pageLifetimes: {
    show() { this.syncTask(); }
  },
  observers: {
    hiddenWhenViewing() { this.syncTask(); }
  },
  methods: {
    syncTask() {
      if (!this._attached) return;
      const task = advisorHub.getRunningTask();
      if (!task || this.properties.hiddenWhenViewing || (task.status === 'succeeded' && task.seen)) {
        if (this.data.visible) this.setData({ visible: false });
        return;
      }
      if (task.status !== 'running' && task.status !== 'succeeded') {
        if (this.data.visible) this.setData({ visible: false });
        return;
      }
      const done = task.status === 'succeeded';
      const steps = Array.isArray(task.liveSteps) ? task.liveSteps : [];
      const latestStep = steps.length ? steps[steps.length - 1].text : '';
      const line = done
        ? (task.title ? '「' + task.title + '」办好了 · 点看' : '参谋办好了 · 点看')
        : (latestStep ? latestStep + '…' : (task.title ? '正在查「' + task.title + '」…' : '参谋正在查…'));
      const stepBadge = !done && steps.length ? (steps.length + ' 步') : '';
      this.setData({
        visible: true,
        done,
        line,
        stepBadge,
        reqId: task.reqId,
        threadKey: task.threadKey
      });
    },
    onTap() {
      const task = advisorHub.getRunningTask();
      if (!task) return;
      if (task.status === 'succeeded') advisorHub.markTaskSeen(task.reqId);
      this.triggerEvent('open', {
        inPlace: !!this.properties.inPlace,
        reqId: task.reqId,
        threadKey: task.threadKey,
        status: task.status
      });
    },
    onDismiss() {
      if (this.data.reqId) advisorHub.dismissTask(this.data.reqId);
      this.setData({ visible: false });
    }
  }
});

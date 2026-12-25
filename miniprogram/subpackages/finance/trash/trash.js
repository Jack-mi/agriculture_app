// 回收站：软删的账目/记事，30 天内可恢复
const store = require('../../../utils/store.js');
const U = require('../../../utils/util.js');
const auth = require('../../../utils/auth.js');

function deletionSnapshot(rows, reviewed) {
  if (reviewed && reviewed.serverValidated) return reviewed.impactHash;
  const db = store.db();
  const records = new Map();
  rows.forEach(row => {
    const record = (db[row.col] || []).find(item => item.id === row.id);
    if (!record || !record.deletedAt) throw new Error('trash_changed');
    records.set(row.col + ':' + row.id, record);
    if (row.col !== 'seasons') return;
    ['logs', 'tasks'].forEach(collection => db[collection].filter(item => item.deletedWithSeason === row.id).forEach(item => records.set(collection + ':' + item.id, item)));
    const sharedIds = new Set(((record.deletionInfo || {}).shares || []).map(share => share.costId));
    db.costs.filter(item => item.deletedWithSeason === row.id || sharedIds.has(item.id) || store.businessDomain.ledgerOf(item).some(allocation => allocation.originSeasonId === row.id)).forEach(item => records.set('costs:' + item.id, item));
  });
  return JSON.stringify([...records].sort(([first], [second]) => first.localeCompare(second)));
}

Page({
  data: { rows: [], count: 0, reviewChanges: [] },
  onLoad(query) { query = U.recordQuery(query); this._review = query.review || ''; this._reviewToken = query.reviewToken || ''; this._reviewTarget = query.col && query.id ? { col: query.col, id: query.id } : null; if (this._reviewToken) { try { this.setData({ reviewChanges: require('../../../utils/advisor-entry.js').reviewRows(this._reviewToken, this._review === 'empty' ? 'recycle.empty' : query.col === 'seasons' ? 'season.purge' : 'recycle.purge') }); } catch (error) { this._reviewOpened = true; U.toast('原确认范围已变化，请返回原草稿'); } } },
  onShow() {
    this.render();
    if (this._reviewOpened || !this._review) return;
    this._reviewOpened = true;
    if (this._review === 'empty') return this.empty();
    if (this._review === 'purge' && this._reviewTarget) {
      const target = this._reviewTarget;
      if (!store.trash.all().some(row => row.col === target.col && row.id === target.id)) return U.toast('目标已变化，请刷新后重新核对');
      return this.purge({ currentTarget: { dataset: target } });
    }
  },
  render() {
    const rows = store.trash.all().map(r => Object.assign({}, r, { key: r.col + ':' + r.id }));
    this.setData({ rows, count: rows.length });
  },
  restore(e) {
    const d = e.currentTarget.dataset, session = auth.requireSession(), record = (store.db()[d.col] || []).find(item => item.id === d.id), version = store.businessDomain.version(record);
    if (!record || !record.deletedAt || !version) return;
    wx.showModal({ title: '恢复这条记录', content: '恢复到原位置，关联记录按原关系恢复；没有改变就取消。', confirmText: '恢复', success: result => {
      if (!result.confirm) return;
      try {
        auth.check(session);
        const current = (store.db()[d.col] || []).find(item => item.id === d.id);
        if (store.businessDomain.version(current) !== version) return U.toast('记录已变化，请重新核对');
        const restored = d.col === 'seasons' ? store.trash.restore(d.col, d.id) : store.executeBusiness('recycle.restore', { collection: d.col, id: d.id });
        if (!restored || restored.ok === false) return U.toast('恢复未完成，请核对原记录');
      } catch (error) {
        const messages = { growing_season_conflict: '这块地已有在种季，不能同时恢复另一在种季', RESTORE_CONFLICT: '原地块、在种季或关联账目已变动，请核对后恢复', restore_expired: '已超过30天恢复期限', RESTORE_EXPIRED: '已过恢复期限，或需要先恢复所属种植季', restore_plot_missing: '原地块不存在，暂时不能恢复', RECORD_NOT_FOUND: '原记录或关联记录不存在，请核对', restore_cost_conflict: '关联账目已变动，请先核对', restore_allocation_conflict: '该季份额已存在，请先核对', restore_season_first: '请先恢复所属种植季' };
        return U.toast(messages[error.message] || '恢复失败，原数据未改动');
      }
      U.toast('已恢复', 'success');
      this.render();
    } });
  },
  purge(e) {
    const d = e.currentTarget.dataset;
    const session = auth.requireSession();
    const rows = [{ col: d.col, id: d.id }];
    let reviewed;
    try { if (this._reviewToken) reviewed = require('../../../utils/advisor-entry.js').readReview(this._reviewToken, d.col === 'seasons' ? 'season.purge' : 'recycle.purge'); }
    catch (error) { return U.toast('原确认范围已变化，请返回重新核对'); }
    if (reviewed && (reviewed.command.payload.seasonId || reviewed.command.payload.id) !== d.id) return U.toast('目标不在原确认范围');
    let expected;
    try { expected = deletionSnapshot(rows, reviewed); } catch (error) { return U.toast('记录已变化，请刷新后核对'); }
    const record = (store.db()[d.col] || []).find(item => item.id === d.id);
    const title = (store.trash.all().find(item => item.col === d.col && item.id === d.id) || {}).title || '这条记录';
    const impact = d.col === 'seasons' ? record.deletionInfo && record.deletionInfo.version === 2 ? '该季及随季删除的农事、任务不再恢复；真实原账和结款保留，该季份额转为未归属，其他季份额不动。' : '该季及随季删除的农事、任务和旧版专属账目不再恢复；其他季及共用账的其他份额不动。' : '这条记录将被永久删除，删除后不能恢复。';
    U.confirmIrreversible({
      title: '彻底删除', content: '删除「' + title + '」。' + impact,
      confirmText: '彻底删除', confirmColor: '#B3372B',
      success: async r => {
        if (!r.confirm) return;
        try {
          auth.check(session);
          if (deletionSnapshot(rows, reviewed) !== expected) return U.toast('记录或关联已变化，请重新核对后删除');
          if (this._reviewToken) require('../../../utils/advisor-entry.js').readReview(this._reviewToken, reviewed.command.commandType);
          const result = reviewed ? await require('../../../utils/advisor-entry.js').executeReview(this._reviewToken, reviewed.command.commandType) : d.col === 'seasons' ? store.trash.purge(d.col, d.id) : store.executeBusiness('recycle.purge', { collection: d.col, id: d.id });
          if (result && result.ok === false) return U.toast('删除未完成，请核对原记录');
          U.toast('已删除'); this.render();
        } catch (error) { if (error.code !== 'account_changed' && error.code !== 'noauth') U.toast('删除未完成，请刷新核对原记录'); }
      }
    }, () => { if (deletionSnapshot(rows, reviewed) !== expected) throw new Error('impact_changed'); });
  },
  empty() {
    if (!this.data.count) return U.toast('回收站是空的');
    const session = auth.requireSession();
    let reviewed;
    try { if (this._reviewToken) reviewed = require('../../../utils/advisor-entry.js').readReview(this._reviewToken, 'recycle.empty'); }
    catch (error) { return U.toast('原确认范围已变化，请返回重新核对'); }
    const rows = reviewed ? reviewed.command.payload.targets.map(row => ({ col: row.collection, id: row.id })) : store.trash.all().map(row => ({ col: row.col, id: row.id }));
    let expected;
    try { expected = deletionSnapshot(rows, reviewed); } catch (error) { return U.toast('回收站已变化，请刷新后核对'); }
    U.confirmIrreversible({
      title: '清空回收站', content: '已列出的 ' + rows.length + ' 条会彻底删除，找不回来。确认后新进回收站的记录不在本次范围内。',
      confirmText: '清空', confirmColor: '#B3372B',
      success: async r => {
        if (!r.confirm) return;
        try {
          auth.check(session);
          if (deletionSnapshot(rows, reviewed) !== expected) return U.toast('记录或关联已变化，请重新核对后清空');
          if (reviewed) {
            require('../../../utils/advisor-entry.js').readReview(this._reviewToken, 'recycle.empty');
            const result = await require('../../../utils/advisor-entry.js').executeReview(this._reviewToken, 'recycle.empty');
            if (!result.ok) throw new Error('purge_failed');
            U.toast('本次记录已删除'); this.render(); return;
          }
          rows.filter(row => row.col === 'seasons').forEach(row => { const result = store.trash.purge(row.col, row.id); if (result && result.ok === false) throw new Error('purge_failed'); });
          const records = rows.filter(row => row.col !== 'seasons');
          if (records.length) { const result = store.executeBusiness('recycle.empty', { targets: records.map(row => ({ collection: row.col, id: row.id })) }); if (!result.ok) throw new Error('purge_failed'); }
            U.toast('本次记录已删除'); this.render();
        } catch (error) { if (error.code !== 'account_changed' && error.code !== 'noauth') { U.toast('部分操作未完成，请查看原记录'); this.render(); } }
      }
    }, () => { if (deletionSnapshot(rows, reviewed) !== expected) throw new Error('impact_changed'); });
  }
});

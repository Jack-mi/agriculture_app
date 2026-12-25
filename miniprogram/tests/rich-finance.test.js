const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { authenticate } = require('./account-test-db');

const storage = {};
const state = { routes: [], messages: [], modals: [] };
global.wx = {
  getStorageSync: key => storage[key],
  setStorageSync: (key, value) => { storage[key] = value; },
  removeStorageSync: key => { delete storage[key]; },
  showToast: options => state.messages.push(options.title),
  setNavigationBarTitle: () => {},
  navigateBack: () => {},
  navigateTo: options => state.routes.push(options),
  switchTab: options => state.routes.push(options),
  showModal: options => state.modals.push(options),
  showActionSheet: options => { state.actionSheet = options; },
};
global.getApp = () => null;
authenticate();
const store = require('../utils/store');
const U = require('../utils/util');
const stats = require('../utils/stats');
const ledgerRange = require('../utils/ledger-range');
U.today = () => '2026-11-03';

function seed() {
  U.today = () => '2026-11-03';
  Object.keys(storage).forEach(key => delete storage[key]);
  Object.values(state).forEach(value => { if (Array.isArray(value)) value.length = 0; });
  authenticate();
  store.replaceAll({ _owner: wx.getStorageSync('guyuji_openid') });
  store.plots.save({ id: 'p1', name: '东地', area: 10 });
  store.plots.save({ id: 'p2', name: '西地', area: 20 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'corn', sowDate: '2026-10-01', yieldJin: 100 });
  store.seasons.save({ id: 's2', plotId: 'p2', crop: 'wheat', sowDate: '2026-10-01', yieldJin: 200 });
  store.costs.save({ id: 'split', date: '2026-11-01', cat: 'agri', sub: '化肥', note: '=SUM(1,2)\n"收据"', allocations: [{ seasonId: 's1', amount: 33.33 }, { seasonId: 's2', amount: 66.67 }], debt: { party: '供货商', paidAmount: 40, settled: false } });
  store.costs.save({ id: 'old', date: '2025-11-01', cat: 'mach', allocations: [{ seasonId: 's1', amount: 90 }] });
}

const FINANCE_PAGES = new Set(['report', 'stock', 'recurring', 'tags', 'trash', 'funds', 'budget', 'keypanel', 'balance', 'ledger-settings']);
function page(name, query = {}, events = {}) {
  const filename = name === 'plot-edit'
    ? path.join(__dirname, '../subpackages/plot/edit.js')
    : FINANCE_PAGES.has(name)
      ? path.join(__dirname, '../subpackages/finance', name, name + '.js')
      : path.join(__dirname, '../pages', name, name + '.js');
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: Module.createRequire(filename), wx: global.wx, getApp: global.getApp,
    Page: value => { definition = value; }, setTimeout: () => 0, clearTimeout
  }, { filename });
  const instance = Object.assign({}, definition, {
    data: JSON.parse(JSON.stringify(definition.data)),
    getOpenerEventChannel() { return { emit: (name, value) => { if (events[name]) events[name](value); } }; },
    setData(patch) {
      Object.entries(patch).forEach(([key, value]) => {
        const segments = key.split('.');
        let target = this.data;
        segments.slice(0, -1).forEach(segment => { target = target[segment]; });
        target[segments.at(-1)] = value;
      });
    }
  });
  if (instance.onLoad) instance.onLoad(query);
  if (instance.onShow) instance.onShow();
  return instance;
}

const event = dataset => ({ currentTarget: { dataset } });
const encodeRange = filter => encodeURIComponent(JSON.stringify(ledgerRange.normalize(filter)));
test('AI原记录ID含冒号时URL深链解码一次并保持原对象，不误跳空页', () => {
  seed();
  const id = 'ai_request:0:0';
  store.plots.save({ id, name: 'AI地块', area: 2 });
  assert.equal(page('plot-edit', { id: encodeURIComponent(id) }).data.id, id);
  store.seasons.save({ id, plotId: id, crop: 'wheat', sowDate: '2026-11-01' });
  assert.equal(page('season', { id: encodeURIComponent(id) }).data.id, id);
  store.costs.save({ id, seasonId: 's1', date: '2026-11-01', amount: 3, cat: 'agri' });
  assert.equal(page('cost-edit', { id: encodeURIComponent(id) }).data.id, id);
  assert.equal(U.recordQuery({ id: '%bad', seasonId: id }).id, '%bad');
});
test('AI清空回收站只执行原草稿目标，不扩大到同账号其他删除记录', async () => {
  seed();
  store.executeBusiness('cost.remove', { costId: 'split' });
  store.executeBusiness('cost.remove', { costId: 'old' });
  const entry = require('../utils/advisor-entry');
  const token = entry.putReview({ id: 'clear-one', reqId: 'fixture-request', actionId: 'clear-one', type: 'recycle.empty', payload: { targets: [{ collection: 'costs', id: 'split' }] } });
  const trash = page('trash', { review: 'empty', reviewToken: token });
  const confirmation = state.modals.at(-1);
  assert.match(confirmation.content, /已列出的 1 条/);
  confirmation.success({ confirm: true });
  assert.ok(store.costs.get('split'));
  assert.match(state.modals.at(-1).title, /最后确认/);
  const chat = require('../utils/chat'), original = chat.executeReviewed;
  chat.executeReviewed = async (received, command) => store.executeBusiness(command);
  try { await state.modals.at(-1).success({ confirm: true }); }
  finally { chat.executeReviewed = original; }
  assert.equal(store.costs.get('split'), undefined, state.messages.join(' / '));
  assert.ok(store.costs.get('old').deletedAt);
  assert.equal(trash.data.count, 1);
});

test('permanent deletion requires both confirmations and second-stage cancellation preserves the record', () => {
  seed(); store.executeBusiness('cost.remove', { costId: 'split' });
  const trash = page('trash'); trash.purge(event({ col: 'costs', id: 'split' }));
  const first = state.modals.at(-1); first.success({ confirm: true });
  assert.ok(store.costs.get('split'));
  const second = state.modals.at(-1); assert.match(second.title, /最后确认/);
  second.success({ confirm: false }); assert.ok(store.costs.get('split'));
  trash.purge(event({ col: 'costs', id: 'split' })); state.modals.at(-1).success({ confirm: true });
  const late = state.modals.at(-1);
  store.executeBusiness('cost.update', { id: 'split', patch: { note: '第二层期间改动' } });
  late.success({ confirm: true }); assert.ok(store.costs.get('split'));
  assert.match(state.messages.at(-1), /已变化/);
});

test('dedicated irreversible confirmation records the same command for the original AI card', async () => {
  seed(); store.executeBusiness('cost.remove', { costId: 'split' });
  const entry = require('../utils/advisor-entry'), chatlog = require('../utils/chatlog');
  const card = { id: 'purge-card', reqId: 'fixture-request', actionId: 'purge-card', type: 'recycle.purge', payload: { collection: 'costs', id: 'split' } };
  const token = entry.putReview(card);
  page('trash', { review: 'purge', col: 'costs', id: 'split', reviewToken: token });
  state.modals.at(-1).success({ confirm: true });
  assert.ok(store.costs.get('split'));
  const chat = require('../utils/chat'), original = chat.executeReviewed;
  chat.executeReviewed = async (received, command) => { assert.equal(received.actionId, card.actionId); return store.executeBusiness(command); };
  try { await state.modals.at(-1).success({ confirm: true }); }
  finally { chat.executeReviewed = original; }
  assert.equal(store.costs.get('split'), undefined);
  const receipt = chatlog.actionReceipt(card);
  assert.equal(receipt.commandId, 'review:purge-card');
  assert.equal(receipt.status, 'localSavedAwaitingSync');
  assert.equal(receipt.dedicatedReview, true);
});

test('AI keyboard preferences take effect immediately without visiting the settings page and isolate accounts', () => {
  seed();
  const pref = require('../utils/pref');
  store.executeBusiness('configuration.apply', { kind: 'keyboard', operation: 'update', values: { fnKey: 'clear', thousands: false } });
  assert.equal(pref.all().fnKey, 'clear'); assert.equal(pref.all().thousands, false);
  seed();
  assert.equal(pref.all().fnKey, 'again'); assert.equal(pref.all().thousands, true);
});

test('stock page can create an empty item and initialize it without an expense or duplicate movement', () => {
  seed(); const stock = page('stock'); stock.onShow();
  const beforeCosts = JSON.stringify(store.db().costs), beforeMoves = JSON.stringify(store.db().tags.stockMoves || []);
  // 用户入口：打开入库弹层，把「只建品项」开关打开
  stock.openMove(event({ dir: 'in' }));
  assert.equal(stock.data.move.itemOnly, false);
  stock.onField({ currentTarget: { dataset: { k: 'qty' } }, detail: { value: '3' } }); stock.onField({ currentTarget: { dataset: { k: 'price' } }, detail: { value: '2' } });
  stock.toggleItemOnly();
  assert.equal(stock.data.move.itemOnly, true);
  // 切到「只建品项」时清掉数量与单价，避免带着无效的入库数据保存
  assert.equal(stock.data.move.qty, ''); assert.equal(stock.data.move.price, '');
  stock.onField({ currentTarget: { dataset: { k: 'name' } }, detail: { value: '测试空品项' } }); stock.save();
  const item = store.stock.find('测试空品项'); assert.ok(item); assert.equal(JSON.stringify(store.db().costs), beforeCosts); assert.equal(JSON.stringify(store.db().tags.stockMoves || []), beforeMoves);
  stock.editItem(event({ n: item.name })); stock.initializeItem();
  stock.onField({ currentTarget: { dataset: { k: 'qty' } }, detail: { value: '5' } }); stock.save();
  assert.equal(store.stock.find(item.name).onHand, 5); assert.equal(JSON.stringify(store.db().costs), beforeCosts);
});

test('the stock sheet toggles between item-only and a real stock-in without losing the typed name', () => {
  seed(); const stock = page('stock'); stock.onShow();
  // 入库弹层默认是正常入库：能填数量，保存后是一条入库流水
  stock.openMove(event({ dir: 'in' }));
  assert.equal(stock.data.move.itemOnly, false);
  // 输到一半改成「只建品项」：品名保留，数量/单价清空，不产生流水
  stock.onField({ currentTarget: { dataset: { k: 'name' } }, detail: { value: '临时农资' } });
  stock.onField({ currentTarget: { dataset: { k: 'qty' } }, detail: { value: '4' } });
  stock.toggleItemOnly();
  assert.equal(stock.data.move.name, '临时农资');
  assert.equal(stock.data.move.qty, '');
  stock.save();
  assert.ok(store.stock.find('临时农资'));
  assert.equal(store.stock.find('临时农资').onHand, 0);
  assert.equal((store.db().tags.stockMoves || []).length, 0);
  // 再从「只建品项」切回入库：品名仍在，可以接着填数量入库
  stock.closeSheet();
  stock.openMove(event({ dir: 'in' }));
  stock.toggleItemOnly();
  stock.onField({ currentTarget: { dataset: { k: 'name' } }, detail: { value: '临时农资' } });
  stock.toggleItemOnly();
  assert.equal(stock.data.move.itemOnly, false);
  assert.equal(stock.data.move.name, '临时农资');
  stock.onField({ currentTarget: { dataset: { k: 'qty' } }, detail: { value: '6' } }); stock.save();
  assert.equal(store.stock.find('临时农资').onHand, 6);
  assert.equal((store.db().tags.stockMoves || []).length, 1);
});

test('report decodes the original season identifier before looking it up', () => {
  seed();
  store.executeBusiness('plot.create', { id: 'encoded-plot', name: '编码测试地', areaDecimal: '2' });
  store.executeBusiness('season.start', { id: 'ai_request:0:0', plotId: 'encoded-plot', crop: 'wheat', sowDate: '2026-11-01' });
  const report = page('report', { seasonId: encodeURIComponent('ai_request:0:0') });
  report.onShow();
  assert.equal(report.reportRange.filter.seasonId, 'ai_request:0:0');
  assert.equal(report.data.scope, 'season');
});
test('AI永久核对在导航前绑定版本，导航期间修改目标会阻断而不是重算授权', () => {
  seed(); store.executeBusiness('cost.remove', { costId: 'split' });
  const entry = require('../utils/advisor-entry');
  const token = entry.putReview({ id: 'delete-one', type: 'recycle.purge', payload: { collection: 'costs', id: 'split' } });
  store.executeBusiness('cost.update', { id: 'split', patch: { note: '目标已经变化' } });
  page('trash', { review: 'purge', col: 'costs', id: 'split', reviewToken: token });
  assert.equal(state.modals.length, 0);
  assert.ok(store.costs.get('split'));
  assert.match(state.messages.at(-1), /原确认范围已变化/);
});
test('回收站清空只消费弹窗已展示的目标，不删除确认期间新进记录', () => {
  seed();store.executeBusiness('cost.remove',{costId:'split'});
  const trash=page('trash');trash.empty();const confirmation=state.modals.at(-1);
  assert.match(confirmation.content,/已列出的 1 条/);
  store.executeBusiness('cost.remove',{costId:'old'});
  confirmation.success({confirm:true});
  state.modals.at(-1).success({confirm:true});
  assert.equal(store.costs.get('split'),undefined);assert.ok(store.costs.get('old').deletedAt);
  assert.equal(trash.data.rows.length,1);assert.equal(trash.data.rows[0].id,'old');
});
test('回收站永久删除确认后原账变化或已恢复，旧授权不再生效', () => {
  seed();store.executeBusiness('cost.remove',{costId:'split'});
  const trash=page('trash');trash.purge(event({col:'costs',id:'split'}));const confirmation=state.modals.at(-1);
  store.executeBusiness('cost.update',{id:'split',patch:{note:'确认期间核对备注'}});
  confirmation.success({confirm:true});assert.ok(store.costs.get('split'));assert.match(state.messages.at(-1),/已变化/);
  trash.purge(event({col:'costs',id:'split'}));const restoredConfirmation=state.modals.at(-1);
  store.executeBusiness('recycle.restore',{collection:'costs',id:'split'});
  restoredConfirmation.success({confirm:true});assert.ok(store.costs.get('split'));assert.equal(store.costs.get('split').deletedAt,undefined);
});
test('删季永久确认绑定共用账份额与关联农事，变动后不会执行', () => {
  seed();store.logs.save({id:'linked',seasonId:'s1',date:'2026-11-01',ops:['巡田'],text:'原记录'});
  store.executeBusiness('season.remove',{seasonId:'s1'});
  const trash=page('trash');trash.purge(event({col:'seasons',id:'s1'}));const confirmation=state.modals.at(-1);
  assert.match(confirmation.content,/东地/);assert.match(confirmation.content,/真实原账和结款保留/);assert.match(confirmation.content,/份额转为未归属/);
  store.executeBusiness('cost.update',{id:'split',patch:{note:'另一季修改共用账'}});
  confirmation.success({confirm:true});
  assert.ok(store.db().seasons.find(item=>item.id==='s1').deletedAt);assert.ok(store.logs.get('linked'));
  assert.match(state.messages.at(-1),/已变化/);
});
test('回收站取消和迟到账号确认不删除，恢复失败不显示已恢复', () => {
  seed();store.executeBusiness('cost.remove',{costId:'split'});
  const trash=page('trash');trash.purge(event({col:'costs',id:'split'}));state.modals.at(-1).success({confirm:false});assert.ok(store.costs.get('split'));
  trash.empty();const late=state.modals.at(-1);const before=JSON.stringify(store.db());
  wx.setStorageSync('guyuji_openid','other');late.success({confirm:true});wx.setStorageSync('guyuji_openid','test-user');
  assert.equal(JSON.stringify(store.db()),before);
  const original=store.executeBusiness;store.executeBusiness=()=>({ok:false});
  try{trash.restore(event({col:'costs',id:'split'}));state.modals.at(-1).success({confirm:true});assert.match(state.messages.at(-1),/恢复未完成/);assert.ok(store.costs.get('split').deletedAt);}finally{store.executeBusiness=original;}
});
test('回收站日期保留原格式，跨集合同ID具有稳定独立列表key', () => {
  seed();store.logs.save({id:'split',seasonId:'s1',date:'2026-11-01',ops:['巡田']});
  store.executeBusiness('cost.remove',{costId:'split'});store.executeBusiness('log.remove',{logId:'split'});
  const trash=page('trash');assert.equal(trash.data.rows.filter(item=>item.id==='split').length,2);
  assert.deepEqual(trash.data.rows.map(item=>item.key).sort(),['costs:split','logs:split']);
  assert.ok(trash.data.rows.every(item=>item.dateText&&!/NaN/.test(item.dateText)));
});
test('AI回收站深链弹出真实目标核对，取消不写且返回不重复弹', () => {
  seed();store.executeBusiness('cost.remove',{costId:'split'});
  const trash=page('trash',{review:'purge',col:'costs',id:'split'});
  assert.equal(state.modals.length,1);assert.match(state.modals[0].content,/删除/);
  state.modals[0].success({confirm:false});assert.ok(store.costs.get('split'));
  trash.onShow();assert.equal(state.modals.length,1);
});
test('AI期次释放深链核对原期，确认后只释放该期并进入原规则补记', () => {
  seed();
  store.executeBusiness('recurring.create',{id:'rule',name:'地租',dir:'out',category:'asset',frequency:'month',day:1,startAt:'2026-10-01',calc:{mode:'fixed',amount:100},enabled:true});
  const rule=store.recurring.get('rule'),occurrenceKey=store.businessDomain.occurrenceKey(rule,'2026-10-01');
  store.executeBusiness('recurring.recordOccurrence',{ruleId:'rule',occurrenceKey,date:'2026-10-01',costPayload:{id:'period',dir:'out',date:'2026-10-01',category:'asset',totalCents:10000,allocationLedger:[{seasonId:'s1',originSeasonId:'s1',amountCents:10000,attributionState:'active'}],settlement:{state:'unknown'}}});
  store.executeBusiness('cost.remove',{costId:'period'});store.executeBusiness('recycle.purge',{collection:'costs',id:'period'});
  page('recurring',{reviewRelease:1,ruleId:'rule',occurrenceKey});
  const confirmation=state.modals.at(-1);assert.match(confirmation.content,/2026-10-01/);assert.match(confirmation.content,/period/);
  confirmation.success({confirm:true});
  state.modals.at(-1).success({confirm:true});
  assert.ok(store.recurring.get('rule').occurrences[0].releasedAt);
  assert.match(state.routes.at(-1).url,/cost-edit.*recurring=rule.*recurringDate=2026-10-01/);
});
test('类型和模板页面通过配置命令保存，不产生无回执的旧写入', () => {
  seed();
  const tags=page('tags');
  tags.addCost();state.modals.at(-1).success({confirm:true,content:'叶面肥'});
  assert.ok(store.tags.cost('agri').includes('叶面肥'));
  assert.equal(store.business.pending().at(-1).command.commandType,'configuration.apply');
  tags.addTpl();tags.setData({'tpl.name':'飞防','tpl.amount':'12','tpl.mode':'fixed','tpl.cat':'mach','tpl.sub':'飞防'});tags.saveTpl();
  assert.equal(store.tags.templates()[0].name,'飞防');
  assert.equal(store.business.pending().at(-1).command.commandType,'configuration.apply');
  const season=page('season-new');season.addVariety();state.modals.at(-1).success({confirm:true,content:'验收麦1号'});
  assert.ok(store.db().tags.variety.wheat.includes('验收麦1号'));
  assert.equal(store.business.pending().at(-1).command.commandType,'configuration.apply');
});
test('记账只复用已有分类和模板，连续补账不额外展示模板入口', () => {
  seed();
  assert.deepEqual(Object.keys(page('cost-edit').data.templateDirs), []);
  store.executeBusiness('configuration.apply', { kind: 'subtype', operation: 'create', values: { category: 'agri', name: '叶面肥' } });
  store.executeBusiness('configuration.apply', { kind: 'template', operation: 'create', targetId: 'legacy-tpl', values: {
    name: '春季叶面肥', cat: 'agri', sub: '叶面肥', mode: 'fixed', amount: 36
  } });
  const editor = page('cost-edit');
  assert.ok(editor.data.subs.some(item => item.name === '叶面肥'));
  assert.deepEqual(Object.keys(editor.data.templateDirs), ['out']);
  editor.openTpl();
  editor.useTpl(event({ id: 'legacy-tpl' }));
  assert.equal(editor.data.sub, '叶面肥');
  assert.equal(editor.data.total, 36);
  assert.deepEqual(Object.keys(page('cost-edit', { batch: '1' }).data.templateDirs), []);
});
test('库存初始化偏好与移出品项都保留命令回执和历史流水', () => {
  seed();
  const stock=page('stock');stock.initLogOnly();
  assert.equal(store.db().tags.stockInit,true);assert.equal(store.db().tags.logStock,false);
  store.executeBusiness('stock.item.create',{id:'fert',name:'尿素',baseUnit:'袋'});
  store.executeBusiness('stock.move',{id:'in',itemId:'fert',direction:'in',quantityDecimal:'2',baseUnit:'袋',occurredOn:'2026-11-01',recordOnly:false});
  stock.removeItem(event({n:'尿素'}));state.modals.at(-1).success({confirm:true});
  assert.equal(store.stock.find('尿素'),undefined);
  assert.equal(store.db().tags.stockMoves.length,1);
  assert.equal(store.business.pending().at(-1).command.commandType,'stock.item.remove');
});

test('stock removal has a real page entry and cannot consume a replaced item after confirmation', () => {
  seed(); store.executeBusiness('stock.item.create', { id: 'fert', name: '尿素', baseUnit: '袋' });
  const stock = page('stock'); stock.removeItem(event({ n: '尿素' }));
  const confirmation = state.modals.at(-1);
  store.executeBusiness('stock.item.update', { itemId: 'fert', patch: { warnAt: 3 } });
  confirmation.success({ confirm: true });
  assert.ok(store.stock.find('尿素'));
  assert.match(fs.readFileSync(path.join(__dirname, '../subpackages/finance/stock/stock.wxml'), 'utf8'), /bindtap="removeItem"/);
});
test('手工新建待办和明确记忆都进入统一命令', () => {
  seed();
  const task=page('task',{create:1,seasonId:'s1'});task.setData({newTitle:'周五浇地',newDate:'2026-11-06'});task.createTask();
  assert.equal(store.tasks.all()[0].title,'周五浇地');assert.equal(store.business.pending().at(-1).command.commandType,'task.create');
  const settings=page('advisor-settings');settings.addMemory();state.modals.at(-1).success({confirm:true,content:'东地不用测试药'});
  assert.equal(store.memory.all()[0].text,'东地不用测试药');assert.equal(store.business.pending().at(-1).command.commandType,'memory.create');
});
test('键盘偏好先产生配置回执再更新本机显示', () => {
  seed();
  const panel=page('keypanel');panel.pickPreset(event({k:'simple'}));
  assert.equal(store.db().tags.keyboard.preset,'simple');
  assert.equal(store.db().tags.keyboard.thousands,false);
  assert.equal(store.business.pending().at(-1).command.commandType,'configuration.apply');
  assert.equal(panel.data.sample,'15120');
});
test('原农事按品项纠正实际扣量并保留原记录', () => {
  seed();
  store.executeBusiness('configuration.apply',{kind:'preference',operation:'update',values:{stockInit:true}});
  store.executeBusiness('stock.item.create',{id:'fert',name:'尿素',baseUnit:'袋'});
  store.executeBusiness('stock.initialize',{itemId:'fert',name:'尿素',baseUnit:'袋',openingQtyDecimal:'5',openingOn:'2026-11-01',quantityOnly:true});
  store.executeBusiness('log.create',{id:'log',seasonId:'s1',date:'2026-11-01',ops:['施肥'],stockChoice:'deduct',materials:[{type:'化肥',name:'尿素',quantityBasis:'total',quantityDecimal:'2',baseUnit:'袋'}]});
  assert.equal(store.stock.find('尿素').onHand,3);
  const editor=page('log-edit',{id:'log'});editor.correctApplied();state.actionSheet.success({tapIndex:0});state.modals.at(-1).success({confirm:true,content:'1'});
  assert.equal(store.stock.find('尿素').onHand,4);
  assert.equal(store.logs.get('log').stockApplied[0].consumedDecimal,'1');
  assert.equal(store.business.pending().at(-1).command.commandType,'log.correctAppliedUsage');
});
test('删地弹窗绑定展示时的影响快照，弹窗期间新增农事不被旧确认删除', () => {
  seed();
  const editor = page('plot-edit', { id: 'p1' });
  editor.del();
  const prompt = state.modals.at(-1);
  assert.match(prompt.content, /永久删除「东地」、地块边界及 1 个种植季/);
  assert.match(prompt.content, /真实交易保留/);
  store.logs.save({ id: 'late-log', seasonId: 's1', date: '2026-11-03', ops: ['巡田'], text: '确认期间新增' });
  prompt.success({ confirm: true });
  assert.ok(store.plots.get('p1'));
  assert.ok(store.logs.get('late-log'));
  assert.match(state.messages.at(-1), /已变化.*核对/);
  editor.del();
  state.modals.at(-1).success({ confirm: false });
  assert.ok(store.plots.get('p1'));
});

test('季详情保留按日收支、缺测及来源，并将欠款和原账导航约束到原季', () => {
  seed();
  store.seasons.save({ id: 's1', sowDate: '2026-11-01', harvestDate: '2026-11-02', status: 'done', yieldJin: 100 });
  store.costs.save({ id: 'season-sale', date: '2026-11-01', dir: 'in', cat: 'grain', allocations: [{ seasonId: 's1', amount: 50 }] });
  store.weather.setManual('p1', '2026-11-01', -2, null);
  const season = page('season', { id: 's1' });
  const day = season.data.costDays.find(row => row.date === '2026-11-01');
  assert.equal(day.incomeText, '50');
  assert.equal(day.expenseText, '33.33');
  const weather = season.data.logGroups.find(row => row.date === '2026-11-01').w;
  assert.match(weather, /-2℃/);
  assert.match(weather, /雨量缺测/);
  assert.match(weather, /手工修正/);
  assert.doesNotMatch(weather, /null|undefined/);
  season.goDebt();
  assert.match(state.routes.at(-1).url, /seasonId=s1/);
  season.openCost(event({ id: 'split' }));
  const query = Object.fromEntries(new URLSearchParams(state.routes.at(-1).url.split('?')[1]));
  assert.equal(JSON.parse(query.range).filter.seasonId, 's1');
});

test('季账本筛选在列表、月历、周历、日详情和参谋快照保持同一分摊范围', () => {
  seed();
  store.costs.save({id:'other',date:'2026-11-01',cat:'mach',sub:'飞防',allocations:[{seasonId:'s1',amount:20}]});
  const season=page('season',{id:'s1',tab:'cost'});
  season.setCostFilter(event({k:'agri|化肥'}));
  assert.deepEqual(season.data.costList.map(item=>item.id),['split']);
  assert.equal(season.data.cal.monthTotal,33.33);
  assert.equal(season.data.wk.expense,33.33);
  assert.equal(season.data.costFilterExpense,'33.33');
  season.setCostView(event({v:'cal'}));
  season.openDay(event({i:season.data.cal.cells.findIndex(item=>item.date==='2026-11-01')}));
  assert.deepEqual(season.data.daySheet.costs.map(item=>item.id),['split']);
  assert.equal(season.data.daySheet.expenseText,'33.33');
  season.talkSeason();
  const advisorContext=JSON.parse(decodeURIComponent(state.routes.at(-1).url.split('?context=')[1]));
  assert.deepEqual(advisorContext.ledgerRange.filter,{seasonId:'s1',cats:['agri'],subs:['化肥']});
  assert.deepEqual(advisorContext.rangeSnapshot.records.map(item=>item.id),['split']);
  assert.equal(advisorContext.rangeSnapshot.summary.expense,33.33);
  const markup=fs.readFileSync(path.join(__dirname,'../pages/season/season.wxml'),'utf8');
  assert.match(markup, /class="season-ledger-advisor"[^\n]*bindtap="talkSeason">问这些账/);
  season.openCost(event({id:'split'}));
  const query=Object.fromEntries(new URLSearchParams(state.routes.at(-1).url.split('?')[1]));
  assert.deepEqual(JSON.parse(query.range).filter,advisorContext.ledgerRange.filter);
});
test('季账本筛选收入及带分隔符细分，不混成支出或截掉细分', () => {
  seed();
  store.costs.save({id:'income',date:'2026-11-01',dir:'in',cat:'grain',sub:'卖粮',allocations:[{seasonId:'s1',amount:50}]});
  store.costs.save({id:'named',date:'2026-11-01',cat:'agri',sub:'化肥|复合',allocations:[{seasonId:'s1',amount:10}]});
  const season=page('season',{id:'s1',tab:'cost'});
  season.setCostFilter(event({k:'grain|卖粮'}));
  assert.equal(season.data.cal.monthIncome,50);assert.equal(season.data.cal.monthTotal,0);
  assert.equal(season.data.wk.income,50);assert.equal(season.data.wk.expense,0);
  assert.equal(season.data.costFilterIncome,'50');
  season.setCostView(event({v:'week'}));season.openDay(event({i:0}));
  assert.equal(season.data.daySheet.incomeText,'50');assert.equal(season.data.daySheet.expenseText,'0');
  season.setCostFilter(event({k:'agri|化肥|复合'}));
  assert.deepEqual(season.data.costList.map(item=>item.id),['named']);assert.equal(season.data.cal.monthTotal,10);
  season.setCostFilter(event({k:'agri|化肥|复合'}));assert.equal(season.data.cal.monthTotal,43.33);assert.equal(season.data.cal.monthIncome,50);
  const markup=fs.readFileSync(path.join(__dirname,'../pages/season/season.wxml'),'utf8');
  assert.match(markup,/wx:if="{{costSubs.length > 1 \|\| costFilter}}"/);
  assert.doesNotMatch(markup,/costView === 'list' && costSubs.length/);
});
test('删除筛选最后一笔后仍可清空条件，三视图和AI回到剩余原账', () => {
  seed();
  const season=page('season',{id:'s1',tab:'cost'});season.setCostFilter(event({k:'agri|化肥'}));
  store.executeBusiness('cost.remove',{costId:'split'});season.render();
  assert.equal(season.data.costFilter,'agri|化肥');assert.equal(season.data.costList.length,0);assert.ok(season.data.costSubs.length<=1);
  season.setCostFilter(event({k:''}));
  assert.equal(season.data.costFilter,'');assert.deepEqual(season.data.costList.map(item=>item.id),['old']);
  season.talkSeason();assert.deepEqual(JSON.parse(decodeURIComponent(state.routes.at(-1).url.split('?context=')[1])).rangeSnapshot.records.map(item=>item.id),['old']);
});
test('往季播前支出和收后收入可翻月查原账，不误改当前季或历史归属', () => {
  seed();
  store.seasons.save({id:'s1',status:'done',harvestDate:'2026-10-31'});
  store.costs.save({id:'post-sale',date:'2026-11-02',dir:'in',cat:'grain',sub:'卖粮',allocations:[{seasonId:'s1',amount:50}]});
  store.weather.ofPlot('p1');
  const before=JSON.stringify(store.db());
  const season=page('season',{id:'s1',tab:'cost'});
  assert.equal(season.data.cal.canNext,true);
  season.calNext();
  assert.equal(season.data.calYm,'2026-11');
  const afterHarvest=season.data.cal.cells.findIndex(item=>item.date==='2026-11-02');
  assert.equal(season.data.cal.cells[afterHarvest].inSeason,false);
  assert.equal(season.data.cal.cells[afterHarvest].hasRecord,true);
  season.setCostView(event({v:'cal'}));season.openDay(event({i:afterHarvest}));
  assert.equal(season.data.daySheet.phaseLabel,'收后记录');
  assert.deepEqual(season.data.daySheet.costs.map(item=>item.id),['post-sale']);
  season.closeDay();
  const blank=season.data.cal.cells.findIndex(item=>item.date==='2026-11-03');
  season.openDay(event({i:blank}));assert.equal(season.data.daySheet,null);
  season.setData({calYm:'2025-11'});season.render();
  const preSowing=season.data.cal.cells.findIndex(item=>item.date==='2025-11-01');
  season.openDay(event({i:preSowing}));
  assert.equal(season.data.daySheet.phaseLabel,'播前准备');assert.deepEqual(season.data.daySheet.costs.map(item=>item.id),['old']);
  assert.equal(season.data.costDays.find(item=>item.date==='2025-11-01').phaseLabel,'播前准备');
  assert.equal(store.seasons.get('s2').status,'growing');assert.equal(store.seasons.get('s1').status,'done');
  assert.equal(JSON.stringify(store.db()),before);
});
test('往季播前和收后农事在原季时间线可见，不延长天气区间', () => {
  seed();store.seasons.save({id:'s1',status:'done',harvestDate:'2026-10-31'});
  store.logs.save({id:'pre-log',seasonId:'s1',date:'2026-09-30',ops:['机械作业'],phase:'preSowing'});
  store.logs.save({id:'post-log',seasonId:'s1',date:'2026-11-02',ops:['巡田'],phase:'postHarvest'});
  const season=page('season',{id:'s1',tab:'log'});
  assert.equal(season.data.logGroups.find(item=>item.date==='2026-09-30').phaseLabel,'播前准备');
  assert.deepEqual(season.data.logGroups.find(item=>item.date==='2026-11-02').items.map(item=>item.id),['post-log']);
  assert.equal(season.data.logGroups.find(item=>item.date==='2026-11-02').phaseLabel,'收后记录');
  assert.ok(season.data.wxRows.every(item=>item.date>='2026-10-01'&&item.date<='2026-10-31'));
});
test('季顶部欠款只由实际剩款决定，结款全付和未知状态不挂虚假待付', () => {
  seed();
  store.costs.save(Object.assign({},store.costs.get('split'),{debt:{party:'供货商',paidAmount:100,settled:false}}));
  const season=page('season',{id:'s1'});
  assert.equal(season.data.sd.has,false);assert.equal(season.data.sd.pay,'0');
  store.costs.save(Object.assign({},store.costs.get('split'),{debt:{party:'供货商',paidAmount:40,settled:false}}));
  season.render();assert.equal(season.data.sd.has,true);assert.equal(season.data.sd.pay,'19.99');
  store.costs.save(Object.assign({},store.costs.get('split'),{debt:null,settlement:{state:'unknown'}}));
  season.render();assert.equal(season.data.sd.has,false);assert.equal(season.data.sd.pay,'0');
});
test('离开种植季后的异步render不能覆盖当前页导航标题', () => {
  seed();
  const original = wx.setNavigationBarTitle;
  const titles = [];
  wx.setNavigationBarTitle = options => titles.push(options.title);
  try {
    const season = page('season', { id: 's1' });
    assert.equal(titles.at(-1), '东地 · 种植季');
    wx.setNavigationBarTitle({ title: '田祖记' });
    season.render();
    assert.equal(titles.at(-1), '田祖记');
  } finally { wx.setNavigationBarTitle = original; }
});

test('种植季背景天气缺测不误报网络，也不在离页后弹提示', async () => {
  seed();
  const weather = require('../utils/weather');
  const original = weather.fillSeason;
  let complete;
  weather.fillSeason = () => new Promise(resolve => { complete = resolve; });
  try {
    const season = page('season', { id: 's1' });
    complete({ ok: false, reason: 'upstream' });
    await Promise.resolve(); await Promise.resolve();
    assert.match(season.data.wxMsg, /实况资料尚未完整返回/);
    assert.doesNotMatch(season.data.wxMsg, /网络不好/);
    assert.equal(state.messages.length, 0);
    season.loadWeather(true);
    season.onHide();
    complete({ ok: false, reason: 'upstream' });
    await Promise.resolve(); await Promise.resolve();
    assert.equal(state.messages.length, 0);
  } finally { weather.fillSeason = original; }
});

test('恢复天气只请求原季一次，失败明确自动来源且其余手工字段保留', async () => {
  seed();
  store.weather.putApi('p1',{'2026-11-01':{t:5,p:2,wind:3}});
  store.executeBusiness('weather.correct',{plotId:'p1',date:'2026-11-01',fields:{t:-5,p:null,wind:2}});
  const weather=require('../utils/weather'),original=weather.fillSeason;
  const calls=[];
  weather.fillSeason=async(season,options)=>{calls.push({id:season.id,options});return {ok:false,reason:'upstream'};};
  try {
    const season=page('season',{id:'s1',tab:'wx'});await Promise.resolve();await Promise.resolve();calls.length=0;
    season.editWx(event({i:season.data.wxRows.findIndex(item=>item.date==='2026-11-01')}));
    season.toggleResetField(event({k:'p'}));season.toggleResetField(event({k:'wind'}));
    await season.resetEdit();
    assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{id:'s1',options:{force:true}}]);
    const value=store.weather.get('p1','2026-11-01');
    assert.equal(value.t,5);assert.equal(value.p,null);assert.equal(value.wind,2);
    assert.deepEqual(value.manualOverlay,{p:null,wind:2});
    assert.match(state.messages.at(-1),/已恢复自动来源/);assert.equal(season.data.wxLoading,false);
  } finally {weather.fillSeason=original;}
});
test('天气旧请求晚返回、离页及账号变化不覆盖当前页面', async () => {
  seed();const weather=require('../utils/weather'),original=weather.fillSeason;
  const resolvers=[];weather.fillSeason=()=>new Promise(resolve=>resolvers.push(resolve));
  try {
    const season=page('season',{id:'s1'});
    const newer=season.loadWeather(true);resolvers[1]({ok:false,reason:'upstream'});await newer;
    const current=season.data.wxMsg;
    resolvers[0]({ok:false,reason:'nolocation'});await Promise.resolve();await Promise.resolve();
    assert.equal(season.data.wxMsg,current);
    const hidden=season.loadWeather(true);season.onHide();resolvers[2]({ok:false,reason:'nolocation'});await hidden;
    assert.equal(state.messages.length,1);
    season._visible=true;const changed=season.loadWeather(true);wx.setStorageSync('guyuji_openid','other-owner');
    const before=JSON.stringify(season.data);resolvers[3]({ok:false,reason:'nolocation'});await changed;
    assert.equal(JSON.stringify(season.data),before);assert.equal(state.messages.length,1);
  } finally {weather.fillSeason=original;}
});
test('重复恢复点击不重复执行，重新打开天气修正不沿用上日字段选择', async () => {
  seed();store.weather.setManual('p1','2026-11-01',-5,2);
  const weather=require('../utils/weather'),original=weather.fillSeason;
  let resolve;let calls=0;weather.fillSeason=()=>{calls++;return new Promise(done=>{resolve=done;});};
  try {
    const season=page('season',{id:'s1',tab:'wx'});resolve({ok:true});await Promise.resolve();await Promise.resolve();calls=0;
    const index=season.data.wxRows.findIndex(item=>item.date==='2026-11-01');season.editWx(event({i:index}));
    season.toggleResetField(event({k:'p'}));season.closeEdit();season.editWx(event({i:index}));
    assert.deepEqual(JSON.parse(JSON.stringify(season.data.resetFields)),{t:true,p:true,wind:true});
    const first=season.resetEdit();const second=season.resetEdit();
    assert.equal(calls,1);resolve({ok:false,reason:'upstream'});await first;await second;
    assert.equal(season._resettingWeather,false);
  } finally {weather.fillSeason=original;}
});
test('恢复自动值网络拒绝仍显示来源变化，未选择字段时不消耗手工值', async () => {
  seed();store.weather.setManual('p1','2026-11-01',-5,2);
  const weather=require('../utils/weather'),original=weather.fillSeason;
  weather.fillSeason=async()=>({ok:true});
  try {
    const season=page('season',{id:'s1',tab:'wx'});await Promise.resolve();await Promise.resolve();
    const index=season.data.wxRows.findIndex(item=>item.date==='2026-11-01');season.editWx(event({i:index}));
    season.setData({resetFields:{t:false,p:false,wind:false}});
    const before=JSON.stringify(store.weather.get('p1','2026-11-01'));
    await season.resetEdit();assert.equal(JSON.stringify(store.weather.get('p1','2026-11-01')),before);assert.ok(season.data.edit);
    season.setData({resetFields:{t:true,p:false,wind:false}});
    weather.fillSeason=async()=>{throw Error('network_rejected');};
    await season.resetEdit();
    assert.equal(season.data.edit,null);assert.equal(season.data.wxLoading,false);assert.equal(season._resettingWeather,false);
    assert.match(season.data.wxMsg,/已恢复自动来源.*实况暂未获取/);
    assert.equal(store.weather.get('p1','2026-11-01').p,2);
  } finally {weather.fillSeason=original;}
});
test('种植季日详情保留负温与雨量缺测，不显示nullmm', () => {
  const markup=fs.readFileSync(path.join(__dirname,'../pages/season/season.wxml'),'utf8');
  for (const [id,handler] of [['weather-temperature','onEditT'],['weather-rainfall','onEditP'],['weather-wind','onEditWind']]) assert.match(markup,new RegExp('id="'+id+'"[^>]*bindinput="'+handler+'"'));
  seed();
  store.weather.setManual('p1', '2026-11-01', -5, null);
  const season = page('season', { id: 's1', tab: 'cost' });
  season.setData({ costView: 'cal', calYm: '2026-11' }); season.render();
  const index = season.data.cal.cells.findIndex(cell => cell.date === '2026-11-01');
  season.openDay(event({ i: index }));
  assert.match(season.data.daySheet.w, /-5℃/);
  assert.match(season.data.daySheet.w, /雨量缺测/);
  assert.match(season.data.daySheet.w, /手工修正/);
  assert.doesNotMatch(season.data.daySheet.w, /null|undefined/);
});

test('往季连续补账截止收获日，上一天下一天保留账户和结款草稿', () => {
  seed();
  store.seasons.save({ id: 's1', sowDate: '2026-11-01', harvestDate: '2026-11-02', status: 'done' });
  const editor = page('cost-edit', { seasonId: 's1', batch: '1' });
  assert.equal(editor.data.batchTo, '2026-11-02');
  assert.ok(editor.data.batchDays.every(date => date <= '2026-11-02'));
  editor.initBatch({ seasonId: 's2' }, '2026-11-03');
  editor.setData({ account: 'cash', acctName: '现金', party: '供货方', dueTag: '月底', dueDate: '2026-11-30', amountExpr: '12', manual: { s2: '12' }, saleQty: { s2: '3' } });
  editor.switchBatchDay(1);
  assert.equal(editor.data.party, '');
  editor.setData({ account: 'wechat', acctName: '微信', party: '另一供货方' });
  editor.switchBatchDay(0);
  assert.equal(editor.data.account, 'cash');
  assert.equal(editor.data.party, '供货方');
  assert.equal(editor.data.dueDate, '2026-11-30');
  assert.equal(editor.data.saleQty.s2, '3');
});

test('资金账户排序随保存保留，非法目标不改顺序', () => {
  seed();
  const funds = page('funds');
  const first = funds.data.edit[0].key;
  funds.move(event({ i: 0, direction: 1 }));
  assert.equal(funds.data.edit[1].key, first);
  funds.save();
  assert.equal(store.accounts.items()[1].key, first);
  const before = funds.data.edit.map(row => row.key).join(',');
  funds.move(event({ i: 0, direction: -1 }));
  assert.equal(funds.data.edit.map(row => row.key).join(','), before);
});

test('adding a wallet leaves every untouched original wallet byte-identical', () => {
  seed();
  const before = structuredClone(store.db().tags.accounts), funds = page('funds');
  funds.add();
  funds.data.edit.at(-1).name = '新测试钱包'; funds.save();
  for (const original of before) assert.deepEqual(store.db().tags.accounts.find(row => row.key === original.key), original);
  const command = store.business.pending().at(-1).command;
  assert.equal(command.payload.listPatch.some(row => row.operation === 'update'), false);
});

test('新增钱包不把缺少时间戳的旧钱包改写成null更新', () => {
  seed();
  store.executeBusiness('accounts.update', { listPatch: [{ operation: 'create', accountKey: 'legacy-custom', values: { name: '旧钱包', openingKnown: true, openingCents: 10000, openingDate: '2026-01-01' } }] });
  const before = structuredClone(store.accounts.get('legacy-custom')), funds = page('funds');
  funds.add(); funds.data.edit.at(-1).name = '新钱包'; funds.save();
  assert.deepEqual(store.accounts.get('legacy-custom'), before);
  const command = store.business.pending().at(-1).command;
  assert.equal(command.payload.listPatch.some(row => row.operation === 'update' && row.accountKey === 'legacy-custom'), false);
});

test('地图选点进入自带定位页且不传旧位置，地块拒绝非有限或非数字面积', () => {
  seed();
  const editor = page('plot-edit');
  let locations = 0, picks = 0;
  wx.getLocation = options => { locations++; options.success({ latitude: 40.027, longitude: 116.47 }); };
  wx.chooseLocation = () => { picks++; };
  editor.pickLoc();
  assert.match(state.routes.at(-1).url, /^\/subpackages\/plot\/locate$/);
  assert.equal(locations, 0);
  const count = store.plots.all().length;
  for (const area of ['Infinity', '12亩', '-1']) {
    editor.setData({ name: '未保存地块', area });
    editor.save();
  }
  assert.equal(store.plots.all().length, count);
});

test('账面口径与回收季文案不误报利润、现金或首页提醒', () => {
  const season = fs.readFileSync(path.join(__dirname, '../pages/season/season.wxml'), 'utf8');
  const report = fs.readFileSync(path.join(__dirname, '../subpackages/finance/report/report.wxml'), 'utf8');
  const trash = fs.readFileSync(path.join(__dirname, '../subpackages/finance/trash/trash.wxml'), 'utf8');
  assert.doesNotMatch(season, /净收益|首页和账本都会提醒/);
  assert.match(season, /本季收获/);
  assert.match(report, /不是最终经营利润/);
  assert.match(trash, /种植季/);
  assert.doesNotMatch(trash, /不再弹/);
});

test('report opens a selected season using its complete records without a fifth filter mode', () => {
  seed();
  const report = page('report', { range: encodeRange({ seasonId: 's1', from: '2026-11-01', to: '2026-11-03' }) });
  assert.equal(report.data.scope, 'season');
  assert.equal(report.data.ov.expense, 123.33);
  assert.equal(report.data.st.total, 123.33);
  assert.equal(report.data.trend.at(-1).expense, 33.33);
  assert.equal(report.data.rows.length, 1);
  assert.equal(report.data.rows[0].id, 'p1');
  assert.equal(report.data.rows[0].expense, 123.33);
  assert.equal(report.data.debt.payable, 19.99);
  // 待收 / 待付不再跳页：留在报表页切到欠款分段的「还没付」，范围沿用当前报表范围
  const routesBefore = state.routes.length;
  report.goDebt(event({ dir: 'out' }));
  assert.equal(state.routes.length, routesBefore);
  assert.equal(report.data.view, 'debt');
  assert.equal(report.data.debtTab, 'out');
  assert.equal(report.data.debtOpen.length, 1);
  assert.equal(report.data.debtSum.total, '19.99');
  // 同一个页面只能有一个范围名：待收 / 待付跟随报表范围，不沿用入口自带范围的叫法
  assert.equal(report.data.debtScopeName, report.data.scopeName);
  assert.equal(report.debtRange, null);
  report.setBreakdown(event({ k: 'season' }));
  assert.equal(report.data.rows[0].id, 's1');
  report.setBreakdown(event({ k: 'plot' }));
  assert.equal(report.data.rows[0].id, 'p1');
  report.goDebt(event({ dir: 'in' }));
  assert.equal(report.data.debtTab, 'in');
  report.setView(event({ view: 'report' }));
  assert.equal(report.data.view, 'report');
});

test('every former debt entry reaches the report debt segment with its original scope and direction', () => {
  seed();
  // seed 里唯一的欠款 split 是支出（我欠别人），所以在「还没付」里；「还没收到」为空是正确行为
  // 种植季页：只带 seasonId → 默认落在「还没收到」
  const bySeason = page('report', { view: 'debt', seasonId: 's1' });
  assert.equal(bySeason.data.view, 'debt');
  assert.equal(bySeason.data.debtTab, 'in');
  assert.equal(bySeason.data.scope, 'season');
  assert.equal(bySeason.data.debtScoped, true);
  assert.equal(bySeason.data.debtOpen.length, 0);
  bySeason.setDebtTab(event({ k: 'out' }));
  assert.equal(bySeason.data.debtOpen.length, 1);
  assert.equal(bySeason.data.debtSum.total, '19.99');
  // 资产负债页：只带 dir
  assert.equal(page('report', { view: 'debt', dir: 'out' }).data.debtTab, 'out');
  assert.equal(page('report', { view: 'debt', dir: 'out' }).data.debtOpen.length, 1);
  assert.equal(page('report', { view: 'debt', dir: 'in' }).data.debtTab, 'in');
  // 周期账页：什么都不带，沿用报表默认范围（今年），默认「还没收到」
  const plain = page('report', { view: 'debt' });
  assert.equal(plain.data.view, 'debt');
  assert.equal(plain.data.scope, 'year');
  assert.equal(plain.data.debtTab, 'in');
  plain.setDebtTab(event({ k: 'out' }));
  assert.equal(plain.data.debtOpen.length, 1);
  assert.equal(plain.data.debtSum.total, '60');
  // 这笔账详情页 / 账本页：带完整 range
  const scoped = page('report', { view: 'debt', dir: 'out', range: encodeRange({ seasonId: 's1', from: '2026-11-01', to: '2026-11-03' }) });
  assert.equal(scoped.data.debtTab, 'out');
  assert.equal(scoped.data.debtOpen.length, 1);
  assert.equal(scoped.data.debtSum.total, '19.99');
  // 空范围对象（这笔账详情会带 range={} 过来）等于不筛选：当作没带，跟随报表范围，范围名与报表一致
  store.costs.save({ id: 'last-year', date: '2025-10-01', cat: 'agri', allocations: [{ seasonId: 's1', amount: 7 }], debt: { party: '去年供货商', settled: false } });
  const global = page('report', { view: 'debt', dir: 'out', range: encodeRange({}) });
  assert.equal(global.data.debtScoped, true);
  assert.equal(global.data.debtOpen.length, 1);
  assert.equal(global.data.debtSum.total, '60');
  assert.equal(global.data.debtScopeName, global.data.scopeName);
  global.setScope(event({ k: 'all' }));
  assert.equal(global.data.debtOpen.length, 2);
  assert.equal(global.data.debtSum.total, '67');
  // 不带 view 时不进欠款分段，报表页原来的入口行为不变
  assert.equal(page('report', { dir: 'out' }).data.view, 'report');
  assert.equal(page('report').data.view, 'report');
  // 调用方的目标地址
  const ledger = page('ledger');
  ledger.goDebt();
  assert.match(state.routes.at(-1).url, /^\/subpackages\/finance\/report\/report\?view=debt&range=/);
  ledger.goReport();
  assert.match(state.routes.at(-1).url, /^\/subpackages\/finance\/report\/report\?range=/);
  for (const [name, method, pattern] of [['balance', 'go', /^\/subpackages\/finance\/report\/report\?view=debt&dir=out$/], ['recurring', 'goDebt', /^\/subpackages\/finance\/report\/report\?view=debt$/], ['season', 'goDebt', /^\/subpackages\/finance\/report\/report\?view=debt&seasonId=/]]) {
    const target = page(name);
    target[method]({ currentTarget: { dataset: name === 'balance' ? { go: 'payable' } : {} } });
    assert.match(state.routes.at(-1).url, pattern, name);
  }
  // 资产负债页的「应收」落到「还没收到」
  const balance = page('balance');
  balance.go({ currentTarget: { dataset: { go: 'receivable' } } });
  assert.match(state.routes.at(-1).url, /^\/subpackages\/finance\/report\/report\?view=debt&dir=in$/);
  const detail = page('cost-edit', { id: 'split' });
  detail.range = { filter: { seasonId: 's1' } };
  detail.goDebt();
  assert.match(state.routes.at(-1).url, /^\/subpackages\/finance\/report\/report\?view=debt&dir=out&range=/);
});

test('report exposes four meaningful scopes and has no CSV export, preview, copy or share path', () => {
  seed();
  const report = page('report');
  assert.equal(report.data.detailsOpen, false);
  report.toggleDetails();
  assert.equal(report.data.detailsOpen, true);
  assert.equal(report.data.definitionsOpen, false);
  report.pickScope();
  assert.deepEqual(Array.from(state.actionSheet.itemList), ['今年', '指定季', '本月', '全部']);
  for (const method of ['exportCSV', 'copyCSV', 'shareCSV', 'closeExport']) assert.equal(report[method], undefined);
  report.setScope(event({ k: 'current' }));
  assert.equal(report.data.scope, 'year');
  const markup = fs.readFileSync(path.join(__dirname, '../subpackages/finance/report/report.wxml'), 'utf8');
  assert.doesNotMatch(markup, /CSV|exportCSV|shareCSV|copyCSV|exportOpen|当前筛选/);
  state.actionSheet.success({ tapIndex: 2 });
  assert.equal(report.data.scopeName, '2026 年 11 月');
  assert.equal(report.reportRange.filter.to, '2026-11-30');
});

test('legacy ledger filters cannot create a fifth report mode or silently hide records', () => {
  seed();
  const report = page('report', { range: encodeRange({ dir: 'out', from: '2025-01-01', to: '2025-12-31' }) });
  assert.equal(report.data.scope, 'year');
  assert.equal(report.data.ov.expense, 100);
  const direct = page('report', { seasonId: 's1' });
  assert.equal(direct.data.scope, 'season');
  assert.equal(direct.data.ov.expense, 123.33);
});

test('T26报表只累计已知产量，缺产季不补零也不显示确定每斤成本', () => {
  seed();
  const missing = store.db().seasons.find(record => record.id === 's2');
  delete missing.yieldJin;
  store.save();
  const report = page('report', {});
  report.setScope(event({ k: 'all' }));
  assert.equal(report.data.ov.yieldJin, 100);
  assert.equal(report.data.ov.yieldMissing, 1);
  assert.equal(report.data.ov.costPerJin, null);
  const markup = fs.readFileSync(path.join(__dirname, '../subpackages/finance/report/report.wxml'), 'utf8');
  assert.match(markup, /已知产量不等于总产量/);
});

test('编辑旧卖粮名称或已移出选项的收入不悄悄改分类', () => {
  seed();
  store.costs.save({ id: 'grain-old', dir: 'in', cat: 'grain', sub: '小麦', date: '2026-11-01', allocations: [{ seasonId: 's1', amount: 10 }] });
  const editor = page('cost-edit', { id: 'grain-old' });
  assert.equal(editor.data.cat, 'grain');
  assert.equal(editor.data.sub, '小麦');
  editor.onShow();
  editor.save(false);
  assert.equal(store.costs.get('grain-old').cat, 'grain');
  assert.equal(store.costs.get('grain-old').sub, '小麦');
  store.costs.save({ id: 'old-other', dir: 'in', cat: 'inother', sub: '旧自定义', date: '2026-11-01', allocations: [{ seasonId: 's1', amount: 12 }] });
  const other = page('cost-edit', { id: 'old-other' });
  assert.equal(other.data.cat, 'inother');
  assert.equal(other.data.sub, '旧自定义');
});

test('共用卖粮删一个季不把剩余季的明确售量变成歧义，恢复合并售量', () => {
  seed();
  store.costs.save({ id: 'sale-deletion', dir: 'in', cat: 'grain', date: '2026-11-01', allocations: [{ seasonId: 's1', amount: 40 }, { seasonId: 's2', amount: 60 }], calc: { mode: 'perJin', qty: 100, unitPrice: 1 }, saleQtyAllocations: [{ seasonId: 's1', qty: 40 }, { seasonId: 's2', qty: 60 }] });
  store.seasons.remove('s1');
  const stock = page('stock');
  assert.equal(stock.data.grain.find(row => row.id === 's2').sold, '60');
  assert.equal(stock.data.grain.find(row => row.id === 's2').ambiguous, false);
  store.seasons.restore('s1');
  stock.render();
  assert.equal(stock.data.grain.find(row => row.id === 's1').sold, '40');
  assert.equal(stock.data.grain.find(row => row.id === 's2').sold, '60');
});

test('同名库存不同单位的入库不会隐式改单位或合并数量', () => {
  seed();
  store.stock.upsert({ name: '复合肥', unit: '袋', onHand: 10 });
  const stock = page('stock');
  stock.startMove('in', '复合肥');
  stock.setData({ 'move.unit': '斤', 'move.qty': '40', 'move.price': '2' });
  stock.save();
  assert.equal(store.stock.find('复合肥').unit, '袋');
  assert.equal(store.stock.find('复合肥').onHand, 10);
});

test('report year/month/all and selected-season navigation retain the actual row sources', () => {
  seed();
  const report = page('report');
  assert.equal(report.data.ov.expense, 100);
  report.setScope(event({ k: 'month' }));
  assert.equal(report.data.ov.expense, 100);
  report.setScope(event({ k: 'all' }));
  assert.equal(report.data.ov.expense, 190);
  report.setScope(event({ k: 'season' }));
  const pick = state.actionSheet.itemList.findIndex(label => label.includes('西地'));
  state.actionSheet.success({ tapIndex: pick });
  assert.equal(report.data.rows.length, 1);
  assert.equal(report.data.rows[0].id, 'p2');
  assert.equal(report.data.ov.expense, 66.67);
  report.goBudget();
  assert.match(state.routes.at(-1).url, /seasonId=s2/);
  const invalid = page('report', { range: '%' });
  assert.equal(invalid.data.scope, 'year');
  assert.equal(invalid.data.ov.expense, 100);
});

test('debt shows scoped remainder but settles the original bill, rejects stale/oversized/nonfinite payments', () => {
  seed();
  const debt = page('report', { view: 'debt', dir: 'out', seasonId: 's1' });
  assert.equal(debt.data.debtOpen[0].remainText, '19.99');
  assert.equal(debt.data.debtOpen[0].paidText, '40');
  debt.openDetail(event({ id: 'split' }));
  assert.equal(debt.data.detail.remain, 60);
  assert.equal(debt.data.detail.scopeRemainText, '19.99');
  debt.setData({ 'settle.amount': '61' }); debt.doSettle();
  assert.equal(store.costs.get('split').debt.paidAmount, 40);
  debt.setData({ 'settle.amount': 'Infinity' }); debt.doSettle();
  assert.equal(store.costs.get('split').debt.paidAmount, 40);
  store.costs.settle('split', { amount: 50 });
  debt.setData({ 'settle.amount': '20' }); debt.doSettle();
  assert.equal(store.costs.get('split').debt.paidAmount, 90);
  debt.setData({ 'settle.amount': '10' }); debt.doSettle();
  assert.equal(store.costs.get('split').debt.settled, true);
  debt.doSettle();
  assert.equal(store.costs.get('split').debt.paidAmount, 100);
  assert.equal(debt.data.debtOpen.length, 0);
  assert.equal(debt.data.debtClosed[0].amountText, '33.33');
});

test('report debt segment follows the report scope unless the caller brought its own', () => {
  seed();
  // 没带 range：欠款范围跟随报表的范围选择
  // 补一笔去年的欠款，让「今年」和「全部」的欠款合计真正不同，范围是否生效才测得出来
  store.costs.save({ id: 'last-year', date: '2025-10-01', cat: 'agri', allocations: [{ seasonId: 's1', amount: 7 }], debt: { party: '去年供货商', settled: false } });
  const report = page('report', { view: 'debt', dir: 'out' });
  assert.equal(report.data.scope, 'year');
  assert.equal(report.data.debtSum.total, '60');
  report.setScope(event({ k: 'all' }));
  assert.equal(report.data.debtSum.total, '67');
  // 切回收支分段，报表本身的数据不受欠款分段影响
  report.setView(event({ view: 'report' }));
  assert.equal(report.data.scope, 'all');
  // 上面补的 last-year 是一笔 7 元支出，所以「全部」的支出是 190 + 7
  assert.equal(report.data.ov.expense, 197);
  // 带了 range 进来：初始范围就是入口带来的（指定季 s1 → 19.99）
  const fixed = page('report', { view: 'debt', dir: 'out', range: encodeRange({ seasonId: 's1', from: '2026-11-01', to: '2026-11-03' }) });
  assert.equal(fixed.data.debtSum.total, '19.99');
  // 但范围选择器是页面上唯一的范围控制点：用户一改，欠款就跟随报表，不再固定在入口带来的范围
  fixed.setScope(event({ k: 'all' }));
  assert.equal(fixed.data.debtSum.total, '67');
});

function sell(id, allocations, calc, quantities) {
  return store.costs.save({ id, date: '2026-11-03', dir: 'in', cat: 'grain', allocations, calc, saleQtyAllocations: quantities });
}

test('stock distinguishes explicit quantity allocations, ambiguity, negative overselling and zero harvest', () => {
  seed();
  sell('sale', [{ seasonId: 's1', amount: 30 }, { seasonId: 's2', amount: 70 }], { mode: 'perJin', qty: 60 }, [{ seasonId: 's1', qty: 40 }, { seasonId: 's2', qty: 20 }]);
  const stock = page('stock');
  assert.equal(stock.data.grain.find(row => row.id === 's1').onHandNum, 60);
  assert.equal(stock.data.grain.find(row => row.id === 's2').onHandNum, 180);
  sell('over', [{ seasonId: 's1', amount: 80 }], { mode: 'perJin', qty: 80 });
  stock.render();
  assert.equal(stock.data.grain.find(row => row.id === 's1').onHand, '-20');
  assert.equal(stock.data.grain.find(row => row.id === 's1').oversold, true);
  sell('unknown', [{ seasonId: 's2', amount: 90 }], null);
  stock.render();
  assert.equal(stock.data.grain.find(row => row.id === 's2').onHand, '待核对');
  store.seasons.save(Object.assign({}, store.seasons.get('s1'), { yieldJin: 0 }));
  stock.render();
  assert.equal(stock.data.grain.find(row => row.id === 's1').oversold, true);
});

test('stock does not treat duplicate/invalid quantity splits or kilograms as reliable jin', () => {
  seed();
  sell('dup', [{ seasonId: 's1', amount: 30 }, { seasonId: 's2', amount: 70 }], { mode: 'perJin', qty: 60 }, [{ seasonId: 's1', qty: 20 }, { seasonId: 's1', qty: 20 }, { seasonId: 's2', qty: 20 }]);
  const stock = page('stock');
  assert.ok(stock.data.grain.every(row => row.ambiguous));
  store.costs.remove('dup');
  sell('kg', [{ seasonId: 's1', amount: 30 }], { mode: 'perJin', qty: 10, unit: '公斤' });
  stock.render();
  assert.equal(stock.data.grain.find(row => row.id === 's1').ambiguous, true);
});

test('stock procurement carries amount and chooseSeason even with only historical seasons, without creating a bill', () => {
  seed();
  store.seasons.all().forEach(season => store.seasons.save(Object.assign({}, season, { status: 'done' })));
  const stock = page('stock');
  stock.startMove('in', '化肥');
  stock.setData({ 'move.qty': '2', 'move.price': '12.5' });
  assert.equal(stock.data.move.makeCost, false);
  stock.toggleCost();
  const count = store.costs.all().length;
  stock.save();
  assert.equal(store.stock.find('化肥').onHand, 2);
  assert.equal(store.costs.all().length, count);
  assert.match(state.routes.at(-1).url, /amount=25/);
  assert.match(state.routes.at(-1).url, /chooseSeason=1/);
  assert.doesNotMatch(state.routes.at(-1).url, /seasonId=/);
  const query = Object.fromEntries(new URLSearchParams(state.routes.at(-1).url.split('?')[1]));
  const editor = page('cost-edit', query);
  assert.equal(editor.data.total, 25);
  assert.equal(editor.data.picked.length, 0);
  editor.save(false);
  assert.equal(store.costs.all().length, count);
});

test('funds blocks references outside selected month, deleted bills, recurring references and last-account deletion', () => {
  seed();
  store.accounts.save([{ key: 'cash', name: '现金', init: 100 }, { key: 'bank', name: '银行', init: 0 }, { key: 'free', name: '备用', init: 0 }]);
  store.costs.save(Object.assign({}, store.costs.get('old'), { account: 'cash' }));
  store.costs.remove('old');
  store.recurring.save({ name: '租金', account: 'bank', amount: 10 });
  const funds = page('funds');
  funds.setScope(event({ k: 'month' }));
  funds.del(event({ i: funds.data.edit.findIndex(row => row.key === 'cash') }));
  funds.del(event({ i: funds.data.edit.findIndex(row => row.key === 'bank') }));
  assert.equal(state.modals.length, 0);
  funds.del(event({ i: funds.data.edit.findIndex(row => row.key === 'free') }));
  state.modals.at(-1).success({ cancel: true });
  assert.equal(funds.data.edit.length, 3);
  state.modals.at(-1).success({ confirm: true });
  assert.equal(funds.data.edit.length, 2);
  assert.equal(store.accounts.items().length, 3);
  funds.save();
  assert.equal(store.accounts.items().length, 2);
  funds.setData({ edit: [funds.data.edit[0]] });
  funds.del(event({ i: 0 }));
  assert.equal(funds.data.edit.length, 1);
});

test('budget validates amounts and balance links payable to the correct tab', () => {
  seed();
  const budget = page('budget', { seasonId: 's1' });
  budget.onIn({ currentTarget: { dataset: { k: 'total' } }, detail: { value: '50' } });
  budget.save();
  assert.equal(budget.data.prog.spent, 123.33);
  assert.equal(budget.data.prog.over, true);
  budget.onIn({ currentTarget: { dataset: { k: 'total' } }, detail: { value: '-1' } });
  budget.save();
  assert.equal(store.seasons.budget('s1').total, 50);
  const balance = page('balance');
  assert.equal(balance.data.bs.net, stats.balanceSheet().net);
  balance.go(event({ go: balance.data.bs.liabRows[0].go }));
  assert.match(state.routes.at(-1).url, /dir=out/);
});

test('recurring page previews real month-end and leap-year dates and persists Sunday unchanged', () => {
  seed();
  const recurring = page('recurring');
  recurring.openNew();
  recurring.setData({ 'edit.name': '月末', 'edit.amount': '10', 'edit.day': 31 });
  recurring.save();
  const monthly = store.recurring.items()[0];
  assert.equal(store.recurring.nextOn(monthly, '2027-02-01'), '2027-02-28');
  assert.equal(store.recurring.nextOn(monthly, '2028-02-01'), '2028-02-29');
  recurring.openNew();
  recurring.setData({ 'edit.name': '闰日', 'edit.amount': '10', 'edit.freq': 'year', 'edit.month': 2, 'edit.day': 29 });
  recurring.save();
  const yearly = store.recurring.items().find(row => row.name === '闰日');
  assert.equal(store.recurring.nextOn(yearly, '2028-01-01'), '2028-02-29');
  assert.equal(store.recurring.nextOn(yearly, '2027-01-01'), '2027-02-28');
  recurring.openNew();
  recurring.setData({ 'edit.name': '周日', 'edit.amount': '10', 'edit.freq': 'week', 'edit.day': 0 });
  recurring.save();
  assert.equal(store.recurring.items().find(row => row.name === '周日').day, 0);
});

test('recurring cancellation/navigation failure do not fire; verified save callback fires once and advances installment tail', () => {
  seed();
  const recurring = page('recurring');
  recurring.openNew();
  recurring.setData({ 'edit.name': '三期', 'edit.installTotal': '100', 'edit.installPeriods': '3', 'edit.day': 3 });
  recurring.save();
  const rec = store.recurring.items()[0];
  assert.equal(rec.amount, 33.33);
  const count = store.costs.all().length;
  recurring.record(event({ id: rec.id }));
  recurring.record(event({ id: rec.id }));
  assert.equal(state.routes.length, 1);
  assert.equal(store.recurring.get(rec.id).lastFiredAt, undefined);
  assert.equal(store.costs.all().length, count);
  state.routes[0].fail();
  recurring.record(event({ id: rec.id }));
  const callback = state.routes.at(-1).events.recurringSaved;
  callback({ costId: 'missing' });
  assert.equal(store.recurring.get(rec.id).lastFiredAt, undefined);
  const recordPeriod = (id, date, cents = 3333) => store.executeBusiness('recurring.recordOccurrence', { ruleId: rec.id, occurrenceKey: store.businessDomain.occurrenceKey(store.recurring.get(rec.id), date), date, costPayload: { id, dir: 'out', date, category: 'asset', totalCents: cents, allocationLedger: [{ seasonId: 's1', originSeasonId: 's1', amountCents: cents, attributionState: 'active' }], settlement: { state: 'unknown' }, recurringId: rec.id, recurringDate: date } });
  const costId = 'period-1';recordPeriod(costId, U.today());const cost = store.costs.get(costId);
  callback({ costId: cost.id }); callback({ costId: cost.id });
  assert.equal(store.recurring.get(rec.id).installment.index, 2);
  assert.equal(store.recurring.get(rec.id).lastFiredAt, U.today());
  U.today = () => '2026-12-03';
  recurring.onShow();
  recurring.record(event({ id: rec.id }));
  recordPeriod('period-2', U.today());const second = store.costs.get('period-2');
  state.routes.at(-1).events.recurringSaved({ costId: second.id });
  recurring.openEdit(event({ id: rec.id }));
  recurring.save();
  assert.equal(store.recurring.get(rec.id).amount, 33.34);
  assert.equal(store.recurring.get(rec.id).installment.index, 3);
  U.today = () => '2027-01-03';
  recurring.onShow();
  recurring.record(event({ id: rec.id }));
  recordPeriod('period-3', U.today(), 3334);const last = store.costs.get('period-3');
  state.routes.at(-1).events.recurringSaved({ costId: last.id });
  state.routes.at(-1).events.recurringSaved({ costId: last.id });
  assert.equal(store.recurring.get(rec.id).enabled, false);
  assert.equal(store.costs.all(row => row.recurringId === rec.id).reduce((cents, row) => cents + Math.round(store.allocTotal(row) * 100), 0), 10000);
});

test('recurring invalid installments do not save, edit without installments clears the old plan', () => {
  seed();
  const recurring = page('recurring');
  recurring.openNew();
  recurring.setData({ 'edit.name': '无效', 'edit.installTotal': '100', 'edit.installPeriods': '2.5' });
  recurring.save();
  assert.equal(store.recurring.items().length, 0);
  recurring.setData({ 'edit.installPeriods': '3' }); recurring.save();
  const id = store.recurring.items()[0].id;
  recurring.openEdit(event({ id }));
  assert.equal(recurring.data.edit.installTotal, '100');
  recurring.setData({ 'edit.installTotal': '', 'edit.installPeriods': '', 'edit.amount': '10' });
  recurring.save();
  assert.equal(store.recurring.get(id).installment, null);
});

test('real recurring cost editor cancellation leaves reminders pending and confirmed save completes the period', () => {
  seed();
  const rec = store.recurring.save({ name: '待接回执', dir: 'out', cat: 'asset', mode: 'fixed', amount: 10, freq: 'month', day: 3, startAt: '2026-01-01' });
  const recurring = page('recurring');
  const before = store.costs.all().length;
  recurring.record(event({ id: rec.id }));
  const query = Object.fromEntries(new URLSearchParams(state.routes.at(-1).url.split('?')[1]));
  page('cost-edit', query);
  recurring.onShow();
  assert.equal(store.costs.all().length, before);
  assert.equal(store.recurring.dueOn(store.recurring.get(rec.id), U.today()), true);
  const editor = page('cost-edit', query, state.routes.at(-1).events);
  assert.equal(editor.data.total, 10);
  assert.equal(editor.data.picked.length, 0);
  editor.toggleSeason(event({ id: 'p1' }));
  editor.save(false);
  assert.equal(store.costs.all().length, before + 1);
  const saved = store.costs.all().find(cost => !['old', 'split'].includes(cost.id));
  assert.equal(saved.recurringId, rec.id);
  assert.equal(store.recurring.get(rec.id).lastFiredAt, U.today());
});

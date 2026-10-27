const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(updateProfile) {
  let definition;
  const state = { loading: false, back: 0, messages: [] };
  const wx = {
    showLoading() { state.loading = true; },
    hideLoading() { state.loading = false; },
    showToast(message) { state.messages.push(message.title); },
    navigateBack() { state.back++; },
    switchTab() { state.back++; }
  };
  const filename = path.join(__dirname, '../pages/profile-setup/profile-setup.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Page(value) { definition = value; }, require() { return { updateProfile }; }, wx }, { filename });
  const page = Object.assign({}, definition, { data: { ...definition.data, nickName: '农户' }, setData(value) { Object.assign(this.data, value); } });
  return { page, state };
}

test('资料保存失败解除loading并保留输入，不返回上一页或提示成功', async () => {
  const { page, state } = setup(async () => { throw new Error('offline'); });
  await page.done();
  assert.equal(state.loading, false);
  assert.equal(page.data.saving, false);
  assert.equal(page.data.nickName, '农户');
  assert.equal(state.back, 0);
  assert.deepEqual(state.messages, ['保存未完成，请重试']);
});

test('连续点击保存及保存中跳过不能产生重复提交', async () => {
  let complete;
  let calls = 0;
  const { page, state } = setup(() => { calls++; return new Promise(resolve => { complete = resolve; }); });
  const first = page.done();
  await page.done();
  page.skip();
  assert.equal(calls, 1);
  assert.equal(state.back, 0);
  complete({ nickName: '农户' });
  await first;
  assert.equal(state.loading, false);
  assert.equal(state.back, 1);
});

test('没有资料输入时不调用保存，可正常返回', async () => {
  let calls = 0;
  const { page, state } = setup(async () => { calls++; });
  page.data.nickName = '';
  await page.done();
  assert.equal(calls, 0);
  assert.equal(state.back, 1);
});

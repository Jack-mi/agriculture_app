const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('feedback page is registered and exposes its controls', () => {
  const app = JSON.parse(read('app.json'));
  const wxml = read('subpackages/feedback/feedback.wxml');
  const js = read('subpackages/feedback/feedback.js');
  assert.ok((app.subpackages || []).some(pkg => pkg.root === 'subpackages/feedback' && pkg.pages.includes('feedback')));
  for (const name of ['pickCategory', 'onContent', 'chooseImages', 'removeImage', 'previewImage', 'submit']) assert.match(wxml, new RegExp(name));
  assert.match(wxml, /maxlength="500"/);
  assert.match(wxml, /最多 3 张/);
  assert.match(js, /name: 'feedback'/);
  assert.match(js, /submissionId/);
  assert.doesNotMatch(js, /collection\(/);
});

test('both entry points open the feedback page instead of the WeChat feedback page', () => {
  const mine = read('pages/mine/mine.wxml');
  const index = read('pages/index/index.wxml');
  assert.match(mine, /url="\/subpackages\/feedback\/feedback\?from=mine"/);
  assert.match(index, /url="\/subpackages\/feedback\/feedback\?from=index"/);
  assert.doesNotMatch(mine, /open-type="feedback"/);
  assert.doesNotMatch(index, /open-type="feedback"/);
});

test('feedback requires explicit agreement before uploading or submitting anything', async () => {
  let definition;
  const calls = [];
  const filename = path.join(root, 'subpackages/feedback/feedback.js');
  vm.runInNewContext(read('subpackages/feedback/feedback.js'), {
    Page: value => { definition = value; },
    require: () => '0.0.0',
    wx: {
      cloud: {
        callFunction: async options => { calls.push(options); return { result: { ok: true } }; },
        uploadFile: async () => { throw new Error('consent must be checked before upload'); }
      },
      showToast() {},
      navigateBack() {}
    },
    getCurrentPages: () => [],
    Date, Math, console,
    setTimeout: fn => fn()
  }, { filename });
  const page = Object.assign({}, definition, {
    data: { ...definition.data, content: '记账后金额不对', category: 'bug', images: [] },
    setData(value) { Object.assign(this.data, value); }
  });
  page._submissionId = '0123456789abcdef';
  await page.submit();
  assert.match(page.data.error, /用户服务协议/);
  assert.equal(calls.length, 0);
  page.toggleAgree();
  await page.submit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'feedback');
  assert.equal(calls[0].data.category, 'bug');
});

test('feedback consent links to both legal documents', () => {
  const wxml = read('subpackages/feedback/feedback.wxml');
  assert.match(wxml, /toggleAgree/);
  assert.match(wxml, /subpackages\/legal\/terms/);
  assert.match(wxml, /subpackages\/legal\/privacy/);
});

test('feedback page uses cream chrome and a soft selected chip instead of solid dark green', () => {
  const json = JSON.parse(read('subpackages/feedback/feedback.json'));
  assert.equal(json.navigationBarBackgroundColor, '#F4F1E8');
  assert.equal(json.navigationBarTextStyle, 'black');
  const wxss = read('subpackages/feedback/feedback.wxss');
  assert.match(wxss, /--paper:\s*#F4F1E8/);
  assert.match(wxss, /\.chip\.on\s*\{[^}]*background:\s*var\(--green-l\)/);
  assert.match(wxss, /\.btn\.fb-submit\s*\{[^}]*height:\s*96rpx/);
});

test('account cleanup removes feedback records and their screenshots', () => {
  const cleanup = fs.readFileSync(path.join(root, '..', 'cloudfunctions', 'accountCleanup', 'index.js'), 'utf8');
  assert.match(cleanup, /'feedback'/);
  assert.match(cleanup, /item\.images/);
});

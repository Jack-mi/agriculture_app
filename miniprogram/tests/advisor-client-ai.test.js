const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { authenticate, clientFixture } = require('./account-test-db');

clientFixture();
const chat = require('../utils/chat.js');
const store = require('../utils/store.js');
const chatlog = require('../utils/chatlog.js');
const runtime = require('../utils/advisor-runtime.js');
const { parseTrace } = require('../utils/trace.js');
const { correctVoiceText, VOICE_CORRECTIONS } = require('../utils/voice-correct.js');
const offlineAdvisor = require('../utils/offline-advisor.js');

let memory;
function reset() {
  memory = { guyuji_openid: 'client_ai_user' };
  global.wx = {
    getStorageSync: key => memory[key] === undefined ? undefined : JSON.parse(JSON.stringify(memory[key])),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    showToast() {},
    showModal() {}
  };
  global.getApp = () => ({ globalData: {} });
  authenticate('client_ai_user');
  store.replaceAll({});
}

function makePanel(def = runtime) {
  return Object.assign({}, def, {
    data: JSON.parse(JSON.stringify(def.data)),
    ctx: {},
    history: [],
    cards: {},
    _account: 'client_ai_user',
    _sessionGeneration: 1,
    setData(update) { Object.assign(this.data, update); }
  });
}

test('客户端调用 advisorAgent 超时对齐为 115000ms，askImage 支持随图文字与历史上下文', async () => {
  reset();
  const seen = [];
  wx.cloud = {
    callFunction: async opts => {
      seen.push(opts);
      return { result: { ok: true, reqId: opts.data.reqId, reply: '收到', actions: [] } };
    }
  };
  await chat.ask('查一下小麦生育期', {}, null, [{ role: 'user', content: '上一句' }], 'req-text');
  assert.equal(seen[0].name, 'advisorAgent');
  assert.equal(seen[0].config.timeout, 115000);

  const hist = [{ role: 'user', content: '东地小麦刚拔节' }, { role: 'assistant', content: '好的，发张叶片照片看看' }];
  await chat.askImage('叶片发黄是不是条锈病', 'BASE64_IMG', {}, 'req-img', hist);
  assert.equal(seen[1].name, 'advisorAgent');
  assert.equal(seen[1].config.timeout, 115000);
  assert.equal(seen[1].data.message, '叶片发黄是不是条锈病');
  assert.equal(seen[1].data.image, 'BASE64_IMG');
  assert.deepEqual(seen[1].data.history, hist);
});

test('voice-correct：覆盖 >=40 组农业专名纠错（病虫害、生育期、药肥与品种），正常文本不误改', () => {
  assert.ok(VOICE_CORRECTIONS.length >= 40, 'VOICE_CORRECTIONS 应不少于 40 组');

  const cases = [
    ['小麦得了吃霉病和条秀病，还有白分病', '小麦得了赤霉病和条锈病，还有白粉病'],
    ['玉米明和草地贪夜俄把叶子咬了，还有亚虫', '玉米螟和草地贪夜蛾把叶子咬了，还有蚜虫'],
    ['地里有文枯病、茎基服和全食病', '地里有纹枯病、茎基腐和全蚀病'],
    ['小麦分列期到八节期，返清期看商情，抽岁期和关浆期要注意', '小麦分蘖期到拔节期，返青期看墒情，抽穗期和灌浆期要注意'],
    ['大拉巴口期前浇越东水，冬前镇亚划除', '大喇叭口期前浇越冬水，冬前镇压划锄'],
    ['打比座迷菌脂配物座纯和青西菌脂', '打吡唑醚菌酯配戊唑醇和氰烯菌酯'],
    ['玉米用烟密黄龙、销黄草同、有去津和乙草安', '玉米用烟嘧磺隆、硝磺草酮、莠去津和乙草胺'],
    ['杀虫用比虫林和定虫咪，杀菌用苯醚甲环做', '杀虫用吡虫啉和啶虫脒，杀菌用苯醚甲环唑'],
    ['叶面喷零酸二轻甲，追尿速', '叶面喷磷酸二氢钾，追尿素'],
    ['今年种了季麦22、季麦44、烟农一二一二', '今年种了济麦22、济麦44、烟农1212'],
    ['玉米品种是灯海605、登海六零五、正单958和先玉三三五', '玉米品种是登海605、登海605、郑单958和先玉335']
  ];
  for (const [input, expected] of cases) {
    const res = correctVoiceText(input);
    assert.equal(res.text, expected);
    assert.equal(res.changed, true);
    assert.ok(res.fixes.length > 0);
  }

  const normal = '东大块今天浇水花了200元，明天看看天气';
  const intact = correctVoiceText(normal);
  assert.deepEqual(intact, { text: normal, changed: false, fixes: [] });
  assert.deepEqual(correctVoiceText(''), { text: '', changed: false, fixes: [] });
});

test('advisor-runtime：语音识别 onStop 自动纠错农业专名并保留 voiceReview 核对态', () => {
  reset();
  const filename = path.join(__dirname, '../utils/advisor-runtime.js');
  const recorder = { start() {}, stop() {} };
  const sandbox = {
    module: { exports: {} },
    require: name => require(path.resolve(path.dirname(filename), name)),
    requirePlugin: () => ({ getRecordRecognitionManager: () => recorder }),
    wx, setInterval, clearInterval
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  const page = makePanel(sandbox.module.exports);
  page.initVoice();
  recorder.onStop({ result: '季麦22抽岁期怕吃霉病，想打物座纯。' });
  assert.equal(page.data.text, '济麦22抽穗期怕赤霉病，想打戊唑醇');
  assert.equal(page.data.voiceReview, true);
  assert.equal(chatlog.loadDraft({}), '济麦22抽穗期怕赤霉病，想打戊唑醇');
});

test('photo()：图文同发携带输入框文案和历史、清空草稿，且 >500KB 自动压缩（失败回退原图）', async () => {
  reset();
  const originalAskImage = chat.askImage;
  try {
    // 场景 1：带输入框文字 + >500KB 成功压缩
    const page1 = makePanel();
    page1.data.text = '帮我看看这是不是条锈病';
    page1.history = [{ role: 'user', content: '东地小麦刚拔节' }];
    chatlog.saveDraft({}, '帮我看看这是不是条锈病');

    let compressCall = null;
    const readPaths = [];
    const asked = [];
    wx.chooseMedia = opts => opts.success({ tempFiles: [{ tempFilePath: '/tmp/big.jpg', size: 1200 * 1024 }] });
    wx.compressImage = opts => {
      compressCall = opts;
      opts.success({ tempFilePath: '/tmp/big_compressed.jpg' });
    };
    wx.getFileSystemManager = () => ({
      readFileSync: (filePath) => { readPaths.push(filePath); return 'B64_COMPRESSED'; }
    });
    chat.askImage = async (text, b64, ctx, reqId, history) => {
      asked.push({ text, b64, reqId, history });
      return { reply: '看起来像条锈病早期', cards: [], status: 'succeeded', reqId };
    };

    page1.photo();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(compressCall.src, '/tmp/big.jpg');
    assert.equal(compressCall.quality, 72);
    assert.deepEqual(readPaths, ['/tmp/big_compressed.jpg']);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].text, '帮我看看这是不是条锈病');
    assert.equal(asked[0].b64, 'B64_COMPRESSED');
    assert.deepEqual(asked[0].history, [{ role: 'user', content: '东地小麦刚拔节' }]);
    assert.equal(page1.data.text, '');
    assert.equal(chatlog.loadDraft({}), '');
    const userMsg = page1.data.msgs.find(m => m.role === 'me');
    assert.equal(userMsg.text, '帮我看看这是不是条锈病');
    assert.equal(userMsg.img, '/tmp/big.jpg');

    // 场景 2：>500KB 压缩失败自动回退原图路径 + 空输入框默认「查看图片」
    const page2 = makePanel();
    const readPaths2 = [];
    const asked2 = [];
    wx.chooseMedia = opts => opts.success({ tempFiles: [{ tempFilePath: '/tmp/raw.png', size: 800 * 1024 }] });
    wx.compressImage = opts => opts.fail({ errMsg: 'compressImage:fail' });
    wx.getFileSystemManager = () => ({
      readFileSync: (filePath) => { readPaths2.push(filePath); return 'B64_RAW'; }
    });
    chat.askImage = async (text, b64, ctx, reqId, history) => {
      asked2.push({ text, b64, reqId, history });
      return { reply: '已查看', cards: [], status: 'succeeded', reqId };
    };

    page2.photo();
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(readPaths2, ['/tmp/raw.png']);
    assert.equal(asked2[0].text, '查看图片');
    assert.equal(asked2[0].b64, 'B64_RAW');

    // 场景 3：<=500KB 不触发压缩
    const page3 = makePanel();
    let compressedSmall = false;
    wx.chooseMedia = opts => opts.success({ tempFiles: [{ tempFilePath: '/tmp/small.webp', size: 200 * 1024 }] });
    wx.compressImage = () => { compressedSmall = true; };
    wx.getFileSystemManager = () => ({ readFileSync: () => 'B64_SMALL' });
    chat.askImage = async (text, b64, ctx, reqId) => ({ reply: '收到', cards: [], status: 'succeeded', reqId });

    page3.photo();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(compressedSmall, false);
  } finally {
    chat.askImage = originalAskImage;
  }
});

test('trace.js：三个新工具翻译为农户易懂的中文步骤', () => {
  const steps = parseTrace([
    'ask_agronomist',
    '农事决策:query_growth_stage',
    '农事决策:agro_calc',
    'ask_bookkeeper',
    '记账:query_season_analytics'
  ]);
  assert.deepEqual(steps.map(s => s.text), [
    '叫来农事参谋',
    '算了生育期和积温',
    '算了农资用量',
    '叫来记账参谋',
    '对比了各季投入和产量'
  ]);
});

test('offline-advisor：断网时命中农药/农技/本地快照给出明确非AI速查，且不破坏原错误文案', async () => {
  reset();
  store.plots.save({ id: 'p1', name: '东大块', area: 15 });
  store.seasons.save({ id: 's1', plotId: 'p1', crop: 'wheat', variety: '济麦22', sowDate: '2026-10-10', status: 'growing' });
  store.costs.save({ seasonId: 's1', date: '2026-10-12', cat: 'agri', sub: '化肥', allocations: [{ seasonId: 's1', amount: 650 }] });

  // 1) 禁用药警告
  const blockedHint = offlineAdvisor.assist('地里草多，能不能打百草枯？', { seasonId: 's1' });
  assert.ok(blockedHint.startsWith('【当前离线 · 仅本机资料参考，非 AI 回答】'));
  assert.match(blockedHint, /百草枯/);
  assert.match(blockedHint, /禁用/);

  // 2) 登记农药
  const regHint = offlineAdvisor.assist('吡唑醚菌酯一亩用多少？', { seasonId: 's1' });
  assert.ok(regHint.startsWith('【当前离线 · 仅本机资料参考，非 AI 回答】'));
  assert.match(regHint, /吡唑醚菌酯/);
  assert.match(regHint, /30–40/);

  // 3) 农技关键词
  const docHint = offlineAdvisor.assist('小麦赤霉病什么时候打药？', { seasonId: 's1' });
  assert.ok(docHint.startsWith('【当前离线 · 仅本机资料参考，非 AI 回答】'));
  assert.match(docHint, /赤霉病/);

  // 4) 本地账本与生育期快照
  const costHint = offlineAdvisor.assist('东大块这季花了多少？', { seasonId: 's1' });
  assert.ok(costHint.startsWith('【当前离线 · 仅本机资料参考，非 AI 回答】'));
  assert.match(costHint, /650/);

  const stageHint = offlineAdvisor.assist('东大块现在啥生育期？', { seasonId: 's1' });
  assert.ok(stageHint.startsWith('【当前离线 · 仅本机资料参考，非 AI 回答】'));
  assert.match(stageHint, /东大块/);
  assert.match(stageHint, /积温/);

  // 5) 未命中返回 null
  assert.equal(offlineAdvisor.assist('今天天气真不错呀', { seasonId: 's1' }), null);

  // 6) chat.ask 断网时保留原诚实报错 + 拼接离线参考，绝不伪装成 succeeded 或写数据
  const beforeCount = store.costs.all().length;
  wx.cloud = { callFunction: () => Promise.reject(new Error('network down')) };
  const res = await chat.ask('小麦赤霉病打戊唑醇怎么用', { seasonId: 's1' }, null, []);
  assert.equal(res.status, 'running');
  assert.deepEqual(res.cards, []);
  assert.match(res.reply, /网络连接中断/);
  assert.match(res.reply, /【当前离线 · 仅本机资料参考，非 AI 回答】/);
  assert.match(res.reply, /戊唑醇/);
  assert.equal(store.costs.all().length, beforeCount);

  // 7) 无云能力 (!wx.cloud) 时也保留原提示并附离线参考
  delete wx.cloud;
  const resNoCloud = await chat.ask('百草枯能买吗', { seasonId: 's1' }, null, []);
  assert.equal(resNoCloud.status, 'running');
  assert.match(resNoCloud.reply, /暂时无法联网/);
  assert.match(resNoCloud.reply, /【当前离线 · 仅本机资料参考，非 AI 回答】/);
  assert.match(resNoCloud.reply, /百草枯/);
});

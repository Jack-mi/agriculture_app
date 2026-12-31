const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { authenticate, clientFixture } = require('./account-test-db');

clientFixture();
const store = require('../utils/store');
const chatlog = require('../utils/chatlog');
const homeSessions = require('../utils/home-sessions');
const voiceConsent = require('../utils/voice-consent');
const fileExtract = require('../../cloudfunctions/advisorAgent/file-extract');

function buildMinimalZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compBuf = entry.store ? rawBuf : zlib.deflateRawSync(rawBuf);
    const method = entry.store ? 0 : 8;
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localParts.push(localHeader, nameBuf, compBuf);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt32LE(compBuf.length, 20);
    cdHeader.writeUInt32LE(rawBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt32LE(offset, 42);
    cdParts.push(cdHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compBuf.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeEnv(recorderMock, extraWx) {
  const memory = { guyuji_openid: 'farmer1' };
  const toasts = [];
  const wx = Object.assign({
    getStorageSync: key => (memory[key] === undefined ? '' : JSON.parse(JSON.stringify(memory[key]))),
    setStorageSync: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    removeStorageSync: key => { delete memory[key]; },
    showToast: opts => toasts.push(opts && opts.title),
    showModal() {},
    navigateTo() {},
    getWindowInfo: () => ({ screenHeight: 852, windowHeight: 768 }),
    cloud: { callFunction: async () => ({ result: { ok: true } }) }
  }, extraWx || {});
  global.wx = wx;
  authenticate('farmer1');
  store.replaceAll({ _owner: 'farmer1' });
  const filename = path.join(__dirname, '../utils/advisor-runtime.js');
  const sandbox = {
    module: { exports: {} },
    require: name => require(path.resolve(path.dirname(filename), name)),
    requirePlugin: () => ({ getRecordRecognitionManager: () => recorderMock }),
    wx,
    setInterval: (...args) => global.setInterval(...args),
    clearInterval: (...args) => global.clearInterval(...args),
    setTimeout: (...args) => global.setTimeout(...args),
    clearTimeout: (...args) => global.clearTimeout(...args)
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  const runtime = sandbox.module.exports;
  const panel = Object.assign({}, runtime, {
    embedded: true,
    ctx: homeSessions.createSessionContext('ask', { blankHome: true }),
    data: JSON.parse(JSON.stringify(runtime.data)),
    history: [],
    cards: {},
    _account: 'farmer1',
    _closed: false,
    _sessionGeneration: 1
  });
  panel.setData = patch => { Object.assign(panel.data, patch); };
  panel.triggerEvent = () => {};
  panel.requireLogin = () => true;
  panel.saveDraft = () => {};
  return { panel, memory, toasts, wx };
}

test('embedded keyboard height preserves full height with hidden custom tabBar and toggleType clears homeFocus', () => {
  const { panel } = makeEnv({});
  panel.onKeyboardHeight({ detail: { height: 336 } });
  assert.equal(panel.data.keyboardHeight, 336);
  panel.onKeyboardHeight({ detail: { height: 0 } });
  assert.equal(panel.data.keyboardHeight, 0);

  panel.embedded = false;
  panel.onKeyboardHeight({ detail: { height: 336 } });
  assert.equal(panel.data.keyboardHeight, 336);

  panel.embedded = true;
  panel.data.typing = false;
  panel.toggleType();
  assert.equal(panel.data.typing, true);
  assert.equal(panel.data.homeFocus, true);
  panel.toggleType();
  assert.equal(panel.data.typing, false);
  assert.equal(panel.data.homeFocus, false);
  assert.equal(panel.data.keyboardHeight, 0);
});

test('attachment menu stages camera, album, and chat document before sending via sendText', () => {
  let sentImage = null;
  let sentDoc = null;
  const { panel } = makeEnv({}, {
    chooseMedia: opts => {
      if (opts.sourceType[0] === 'camera') opts.success({ tempFiles: [{ tempFilePath: '/tmp/cam.jpg', size: 120000 }] });
      else opts.success({ tempFiles: [{ tempFilePath: '/tmp/album.png', size: 240000 }] });
    },
    chooseMessageFile: opts => {
      opts.success({ tempFiles: [{ path: '/tmp/ledger.csv', name: '账本.csv', size: 4096 }] });
    }
  });
  panel._sendImageFile = (p, s, opts) => { sentImage = { p, s, opts }; };
  panel._sendDocumentFile = (att, caption) => { sentDoc = { att, caption }; };

  panel.openAttachMenu();
  assert.equal(panel.data.attachMenuOpen, true);
  panel.pickAttachCamera();
  assert.equal(panel.data.attachMenuOpen, false);
  assert.equal(panel.data.pendingAttachment.kind, 'image');
  assert.equal(panel.data.pendingAttachment.name, '拍摄的照片');
  panel.clearPendingAttachment();
  assert.equal(panel.data.pendingAttachment, null);

  panel.pickAttachAlbum();
  assert.equal(panel.data.pendingAttachment.kind, 'image');
  panel.data.text = '帮我看看这张图';
  panel.sendText();
  assert.equal(panel.data.pendingAttachment, null);
  assert.equal(sentImage.p, '/tmp/album.png');
  assert.equal(sentImage.opts.promptOverride, '帮我看看这张图');

  panel.pickAttachFile();
  assert.equal(panel.data.pendingAttachment.kind, 'file');
  assert.equal(panel.data.pendingAttachment.ext, 'csv');
  panel.data.text = '汇总一下费用';
  panel.sendText();
  assert.equal(panel.data.pendingAttachment, null);
  assert.equal(sentDoc.att.name, '账本.csv');
  assert.equal(sentDoc.caption, '汇总一下费用');
});

test('voice state machine prevents -30012 on early release, handles swipe-cancel silently, and keeps voice mode on error', () => {
  let startCalls = 0;
  let stopCalls = 0;
  const recorder = {
    start() { startCalls += 1; },
    stop() { stopCalls += 1; }
  };
  const { panel, toasts } = makeEnv(recorder);
  voiceConsent.grant('farmer1');
  panel._recordAuthGranted = true;
  panel.initVoice();

  // Early release before onStart must NOT call recorder.stop() (prevents -30012)
  panel.holdStart({ touches: [{ clientY: 700 }] });
  assert.equal(startCalls, 1);
  assert.equal(panel._voiceState, 'starting');
  panel.holdEnd();
  assert.equal(stopCalls, 0);
  // Once onStart fires late, it immediately stops safely
  recorder.onStart();
  assert.equal(stopCalls, 1);
  recorder.onStop({ result: '' });
  assert.equal(panel._voiceState, 'idle');
  assert.equal(toasts.length, 0);

  // Swipe up to cancel suppresses empty/error toast
  panel.holdStart({ touches: [{ clientY: 700 }] });
  recorder.onStart();
  panel.onVoiceTouchMove({ touches: [{ clientY: 600 }] });
  assert.equal(panel.data.voiceCanceling, true);
  panel.holdEnd();
  recorder.onError({ retcode: -30004, errMsg: 'no result' });
  assert.equal(panel.data.voiceCanceling, false);
  assert.equal(panel.data.typing, false);
  assert.equal(toasts.length, 0);

  // Normal -30004 shows friendly toast and stays in voice mode without popping keyboard
  panel.holdStart({ touches: [{ clientY: 700 }] });
  recorder.onStart();
  recorder.onError({ retcode: -30004, errMsg: 'no result' });
  assert.equal(panel.data.typing, false);
  assert.match(toasts.at(-1), /没听清/);
});

test('startPendingPoll and recoverRequests auto-deliver succeeded cloud jobs without manual tap', async () => {
  const { panel } = makeEnv({});
  const origCall = chatlog.call;
  const origInterval = global.setInterval;
  const origClear = global.clearInterval;
  let cleared = 0;
  let status = 'succeeded';
  chatlog.call = async () => ({
    request: {
      reqId: 'r-async-1',
      status,
      finishedAt: Date.now(),
      result: status === 'succeeded' ? { ok: true, reqId: 'r-async-1', reply: '云端已算好：一共花了 1280 元', actions: [], effectiveScope: { scopeDigest: 'abc', label: '全部地块' } } : null
    }
  });
  global.setInterval = fn => { fn(); return 99; };
  global.clearInterval = () => { cleared += 1; };
  try {
    panel.data.msgs = [
      { id: 'user:r-async-1', role: 'me', reqId: 'r-async-1', text: '花了多少钱' },
      { id: 'pending:r-async-1', role: 'ai', reqId: 'r-async-1', status: 'running', text: '处理中' }
    ];
    panel.startPendingPoll('r-async-1');
    await new Promise(resolve => setImmediate(resolve));
    const ai = panel.data.msgs.find(m => m.id === 'ai:r-async-1');
    assert.ok(ai);
    assert.match(ai.text, /1280 元/);
    assert.ok(cleared >= 1);
  } finally {
    chatlog.call = origCall;
    global.setInterval = origInterval;
    global.clearInterval = origClear;
  }
});

test('file-extract handles txt/csv, docx, xlsx, textless pdf, and rejects unsupported types', () => {
  const txtRes = fileExtract.extractAttachment({ name: '明细.csv', ext: 'csv', encoding: 'utf8', content: '日期,金额\n2026-12-29,360' });
  assert.equal(txtRes.ok, true);
  assert.match(txtRes.text, /360/);

  const docxBuf = buildMinimalZip([
    { name: 'word/document.xml', data: '<w:document><w:body><w:p><w:r><w:t>东大块施肥记录 &amp; 费用</w:t></w:r></w:p></w:body></w:document>' }
  ]);
  const docxRes = fileExtract.extractAttachment({ name: '农事.docx', encoding: 'base64', content: docxBuf.toString('base64') });
  assert.equal(docxRes.ok, true);
  assert.equal(docxRes.text, '东大块施肥记录 & 费用');

  const xlsxBuf = buildMinimalZip([
    { name: 'xl/sharedStrings.xml', data: '<sst><si><t>品名</t></si><si><t>尿素</t></si></sst>' },
    { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>360</v></c></row><row><c r="A2" t="s"><v>1</v></c><c r="B2"><v>500</v></c></row></sheetData></worksheet>' }
  ]);
  const xlsxRes = fileExtract.extractAttachment({ name: '账本.xlsx', encoding: 'base64', content: xlsxBuf.toString('base64') });
  assert.equal(xlsxRes.ok, true);
  assert.match(xlsxRes.text, /品名\t360/);
  assert.match(xlsxRes.text, /尿素\t500/);

  const emptyPdf = fileExtract.extractAttachment({ name: '扫描件.pdf', encoding: 'base64', content: Buffer.from('%PDF-1.4\n%%EOF').toString('base64') });
  assert.equal(emptyPdf.ok, false);
  assert.equal(emptyPdf.reason, 'pdf_no_text');

  const badType = fileExtract.extractAttachment({ name: '脚本.exe', encoding: 'base64', content: Buffer.from('abc').toString('base64') });
  assert.equal(badType.ok, false);
  assert.equal(badType.reason, 'unsupported_type');
});

test('taskFlow and userRecords preserve local_pending reason and file attachment metadata', async () => {
  const taskFlow = require('../../cloudfunctions/advisorAgent/task-flow');
  const { createDatabase, createAuthenticatedService } = require('./ai-records-db');
  assert.deepEqual(
    taskFlow.interaction({ kind: 'error', reason: 'local_pending' }),
    { kind: 'error', reason: 'local_pending' }
  );
  const db = createDatabase();
  const service = createAuthenticatedService(db);
  const now = Date.now();
  await service.dispatch('one', {
    action: 'putMessages',
    threadKey: 't_file_meta',
    messages: [
      { id: 'u1', role: 'user', kind: 'file', fileName: '2026账本.xlsx', text: '帮我汇总', at: now },
      { id: 'a1', role: 'assistant', text: '本机有资料还没同步', at: now + 1, interaction: { kind: 'error', reason: 'local_pending' } }
    ]
  });
  const got = await service.dispatch('one', { action: 'getMessages', threadKey: 't_file_meta', limit: 10 });
  const u1 = got.items.find(m => m.id === 'u1');
  const a1 = got.items.find(m => m.id === 'a1');
  assert.equal(u1.kind, 'file');
  assert.equal(u1.fileName, '2026账本.xlsx');
  assert.equal(a1.interaction.reason, 'local_pending');
});

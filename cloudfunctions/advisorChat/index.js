// 农事参谋 · BYOK 大模型代理（OpenAI 兼容协议，默认 DeepSeek）
// 为什么需要它：微信云开发 AI 的混元/DeepSeek 额度需要在腾讯云控制台开通（要管理员扫码）。
// 这条路径让用户直接在小程序里配自己的 API Key，Key 只存云端 config 集合，不下发客户端。
//
// 安全模型（2026-10-06 加固）：
//  · 所有 action 必须先取 OPENID，匿名调用一律拒绝
//  · 配置按用户隔离：config 集合文档 id = advisor_ai_<openid>，谁也改不了别人的 Key/baseUrl
//  · 历史全局文档 advisor_ai 只读兜底（老数据），setKey/setModel 只写 per-user 文档
//  · baseUrl 强制 https://（防明文泄露 Key）
//  · chat 按用户限流（每天 RL_CAP 次，config 集合 rl_ 文档计数）
// action: chat（默认）/ setKey / setModel / status
const cloud = require('wx-server-sdk');
const https = require('https');
const errorInfo = require('./error-info');
const auth = require('./auth');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const DEFAULT_BASE = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';
const LEGACY_DOC = 'advisor_ai';
const RL_CAP = 100; // 每用户每天 chat 上限
const CLOUDBASE_AI_MODELS = {
  hy3: 'hy4-flash',
  'deepseek-flash': 'deepseek-v4.1-flash',
  'deepseek-chat': 'deepseek-v4.1-flash'
};

function useCloudBaseAI(cfg) {
  if (!cfg || typeof cloud.createNewInstance !== 'function') return false;
  if (cfg.provider === 'cloudbase') return true;
  return typeof cfg.baseUrl === 'string' && /\.tcloudbasegateway\.com(?:\/|$)/i.test(cfg.baseUrl);
}

function resolveCloudBaseModel(model) {
  const raw = String(model || '').trim();
  if (!raw) return 'deepseek-v4.1-flash';
  return CLOUDBASE_AI_MODELS[raw] || raw;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function cfgDocId(openid) { return 'advisor_ai_' + openid; }

// 先查本人配置；没有则只读兜底历史全局配置（不允许写）
async function cfgDoc(openid) {
  const mine = await db.collection('config').doc(cfgDocId(openid)).get().then(r => r.data).catch(() => null);
  if (mine && mine.apiKey) return mine;
  return db.collection('config').doc(LEGACY_DOC).get().then(r => r.data).catch(() => null);
}

async function rateLimit(openid, action, cap, event) {
  const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const id = 'rl_' + action + '_' + openid + '_' + day;
  return db.runTransaction(async txn => {
    await auth.touch(txn, openid, event);
    const access = await auth.read(txn, 'config', 'advisor_test_access_' + openid);
    const unlimited = access && access._openid === openid && access.unlimitedDailyRequests === true;
    const previous = await auth.read(txn, 'config', id);
    const n = previous && previous.n || 0;
    if (!unlimited && n >= cap) return false;
    await txn.collection('config').doc(id).set({ data: { _openid: openid, n: n + 1, updatedAt: Date.now() } });
    return true;
  });
}

function validBase(u) {
  return /^https:\/\/[\w.-]+(:\d+)?(\/[\w./-]*)?$/.test(u);
}

function postJSON(url, headers, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, headers) }, res => {
      const chunks = []; // 中文跨 TCP 包切开时 buf += c 会解出永久的 �，必须拼完再解码
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('timeout')));
    req.write(body);
    req.end();
  });
}

async function handle(event, context) {
  const action = event.action || 'chat';
  const openid = (cloud.getWXContext() || {}).OPENID || '';
  if (!openid) return { ok: false, reason: 'noauth' };

  if (action === 'setKey') {
    const apiKey = String(event.apiKey || '').trim();
    if (apiKey.length < 10) return { ok: false, reason: 'badkey' };
    const baseUrl = String(event.baseUrl || '').trim() || DEFAULT_BASE;
    if (!validBase(baseUrl)) return { ok: false, reason: 'badbase' };
    await db.runTransaction(async txn => {
      await auth.touch(txn, openid, event);
      await txn.collection('config').doc(cfgDocId(openid)).set({
      data: {
        _openid: openid, apiKey,
        baseUrl,
        model: String(event.model || '').trim() || DEFAULT_MODEL,
        updatedAt: Date.now()
      }
      });
    });
    return { ok: true };
  }

  if (action === 'status') {
    const c = await cfgDoc(openid);
    return { ok: true, configured: !!(c && c.apiKey), model: c ? c.model : '', baseUrl: c ? c.baseUrl : '' };
  }

  if (action === 'setModel') {
    const c = await cfgDoc(openid);
    if (!c || !c.apiKey) return { ok: false, reason: 'nokey' };
    const model = String(event.model || '').trim();
    if (!model) return { ok: false, reason: 'badargs' };
    const baseUrl = c.baseUrl || DEFAULT_BASE;
    if (!validBase(baseUrl)) return { ok: false, reason: 'badbase' };
    await db.runTransaction(async txn => {
      await auth.touch(txn, openid, event);
      await txn.collection('config').doc(cfgDocId(openid)).set({ data: { _openid: openid, apiKey: c.apiKey, baseUrl, model, updatedAt: Date.now() } });
    });
    return { ok: true };
  }

  // progress：参谋干活实况（客户端思考期间每 2s 轮询，只读本用户自己的进度文档，不限流）
  if (action === 'progress') {
    const d = await db.collection('advisorProgress').doc(openid).get().then(r => r.data).catch(() => null);
    return { ok: true, reqId: (d && d.reqId) || '', trace: (d && d.trace) || [] };
  }

  // chat：messages 原样转发（系统提示由客户端组装），返回纯文本
  if (!(await rateLimit(openid, 'chat', RL_CAP, event))) return { ok: false, reason: 'ratelimit' };
  const c = await cfgDoc(openid);
  if (!c || (!c.apiKey && !useCloudBaseAI(c))) return { ok: false, reason: 'nokey' };
  if (!Array.isArray(event.messages) || !event.messages.length) return { ok: false, reason: 'badargs' };
  // 只保留最近 20 条、每条截断 4000 字，防超大 payload 烧额度
  const messages = event.messages.slice(-20).map(m => ({
    role: m && m.role, content: String((m && m.content) || '').slice(0, 4000)
  }));
  if (useCloudBaseAI(c)) {
    try {
      const userCloud = cloud.createNewInstance({
        env: cloud.DYNAMIC_CURRENT_ENV,
        user: { event, context: context || {} }
      });
      const res = await withTimeout(
        userCloud.ai().createModel('cloudbase').generateText({
          model: resolveCloudBaseModel(c.model),
          messages,
          maxSteps: 1
        }),
        30000
      );
      if (res && res.error) throw res.error instanceof Error ? res.error : new Error(String(res.error.message || res.error));
      const raw = res && Array.isArray(res.rawResponses) && res.rawResponses[0];
      const text = (raw && raw.choices && raw.choices[0] && raw.choices[0].message && raw.choices[0].message.content) || (res && res.text) || '';
      return { ok: true, text };
    } catch (e) {
      const diagnostic = errorInfo.build(e, 'ai.model');
      console.error(JSON.stringify(Object.assign({ event: 'agriculture.error' }, diagnostic)));
      return { ok: false, reason: 'network', diagnostic };
    }
  }
  const base = (c.baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  let r;
  try {
    r = await postJSON(base + '/chat/completions',
      { authorization: 'Bearer ' + c.apiKey },
      JSON.stringify({ model: c.model || DEFAULT_MODEL, messages, stream: false }));
  } catch (e) {
    const diagnostic = errorInfo.build(e, 'ai.model');
    console.error(JSON.stringify(Object.assign({ event: 'agriculture.error' }, diagnostic)));
    return { ok: false, reason: 'network', diagnostic };
  }
  if (r.status !== 200) {
    const diagnostic = errorInfo.build({ reason: 'upstream', httpStatus: r.status }, 'ai.model');
    console.error(JSON.stringify(Object.assign({ event: 'agriculture.error' }, diagnostic)));
    return { ok: false, reason: 'upstream', status: r.status, diagnostic };
  }
  try {
    const j = JSON.parse(r.body);
    const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return { ok: true, text: text || '' };
  } catch (e) {
    const diagnostic = errorInfo.build(e, 'ai.model');
    console.error(JSON.stringify(Object.assign({ event: 'agriculture.error' }, diagnostic)));
    return { ok: false, reason: 'parse', diagnostic };
  }
}

exports.main = async (event = {}, context = {}) => {
  const openid = (cloud.getWXContext() || {}).OPENID;
  try {
    await auth.verify(db, openid, event);
    const result = await handle(event, context);
    await auth.verify(db, openid, event);
    return result;
  } catch (error) {
    const code = (error && error.code) || 'storage';
    if (!['noauth', 'session_expired', 'session_revoked', 'account_changed', 'account_closing', 'account_deleted'].includes(code)) {
      const diagnostic = errorInfo.build(error, 'ai.model');
      console.error(JSON.stringify(Object.assign({ event: 'agriculture.error', fn: 'advisorChat' }, diagnostic)));
    }
    return { ok: false, reason: code };
  }
};

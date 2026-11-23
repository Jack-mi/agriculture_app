const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function readPages(getPage, identify, limit) {
  const rows = [];
  const ids = new Set();
  let expected;
  while (true) {
    const page = getPage(rows.length, limit || 100);
    if (!page || !Array.isArray(page.rows) || !Number.isSafeInteger(page.total) || page.total < 0 || page.total > 1000000) throw new Error('分页清单或总条数无效');
    if (expected === undefined) expected = page.total;
    if (expected !== page.total) throw new Error('分页期间总条数变化');
    for (const row of page.rows) {
      const identity = identify(row);
      if (typeof identity !== 'string' || !identity || ids.has(identity)) throw new Error('分页记录标识缺失或重复');
      ids.add(identity);
      rows.push(row);
    }
    if (rows.length > expected) throw new Error('分页条数超过清单总数');
    if (rows.length === expected) return rows;
    if (!page.rows.length) throw new Error('分页未完整返回');
  }
}

function settings() {
  const values = {};
  fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n').forEach(line => {
    const separator = line.indexOf('=');
    if (separator > 0 && !line.startsWith('#')) values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, '');
  });
  const source = fs.readFileSync(path.join(ROOT, 'miniprogram/app.js'), 'utf8');
  const match = source.match(/const CLOUD_ENV = '([^']+)'/);
  if (!match || !values.AppID || !values.AppSecret) throw new Error('缺少项目云环境或服务端凭据');
  return { appid: values.AppID, secret: values.AppSecret, env: match[1] };
}

function request(url, body, headers, binary) {
  const configuration = ['url = ' + JSON.stringify(url), 'max-time = 60', 'silent', 'show-error', 'fail'];
  Object.entries(headers || {}).forEach(([name, value]) => configuration.push('header = ' + JSON.stringify(name + ': ' + value)));
  if (body !== undefined) {
    configuration.push('request = "POST"');
    configuration.push('data = ' + JSON.stringify(JSON.stringify(body)));
  }
  let result;
  try {
    result = execFileSync('curl', ['--config', '-'], { input: configuration.join('\n'), maxBuffer: 128 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (error) {
    throw new Error('云接口请求失败: ' + new URL(url).hostname + new URL(url).pathname + ' (exit ' + error.status + ')');
  }
  return binary ? result : JSON.parse(result.toString('utf8'));
}

function createAdmin() {
  const configuration = settings();
  const cacheDirectory = path.join(os.homedir(), '.config/agriculture');
  const cacheFilename = path.join(cacheDirectory, 'cloud-credentials.json');
  let cache = {};
  if (fs.existsSync(cacheFilename)) {
    const info = fs.statSync(cacheFilename);
    if ((info.mode & 0o077) !== 0) throw new Error('云凭据缓存权限必须为600');
    cache = JSON.parse(fs.readFileSync(cacheFilename, 'utf8'));
  }
  if (cache.appid !== configuration.appid) cache = { appid: configuration.appid };
  function persistCache() {
    fs.mkdirSync(cacheDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(cacheFilename + '.tmp', JSON.stringify(cache), { mode: 0o600 });
    fs.renameSync(cacheFilename + '.tmp', cacheFilename);
  }
  if (!cache.auth || cache.auth.expiresAt < Date.now() + 60000) {
    const auth = request('https://api.weixin.qq.com/cgi-bin/stable_token', { grant_type: 'client_credential', appid: configuration.appid, secret: configuration.secret }, { 'Content-Type': 'application/json' });
    if (!auth.access_token) throw new Error('服务端认证失败: ' + auth.errcode + ' ' + auth.errmsg);
    cache.auth = { access_token: auth.access_token, expiresAt: Date.now() + auth.expires_in * 1000 };
    persistCache();
  }
  function wx(endpoint, body) {
    const result = request('https://api.weixin.qq.com' + endpoint + '?access_token=' + cache.auth.access_token, body, { 'Content-Type': 'application/json' });
    if (result.errcode) throw new Error(endpoint + ': ' + result.errcode + ' ' + result.errmsg);
    return result;
  }
  function credentials() {
    if (!cache.cloud || cache.cloud.expired_time * 1000 < Date.now() + 60000) {
      cache.cloud = wx('/tcb/getqcloudtoken', { lifespan: 7200 });
      persistCache();
    }
    return cache.cloud;
  }
  function cloud(service, action, body, version) {
    const identity = credentials();
    const host = service + '.tencentcloudapi.com';
    const timestamp = Math.floor(Date.now() / 1000);
    const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
    const scope = date + '/' + service + '/tc3_request';
    const hash = value => crypto.createHash('sha256').update(value).digest('hex');
    const sign = (key, value) => crypto.createHmac('sha256', key).update(value).digest();
    const canonical = 'POST\n/\n\ncontent-type:application/json\nhost:' + host + '\n\ncontent-type;host\n' + hash(JSON.stringify(body));
    const signingKey = sign(sign(sign('TC3' + identity.secretkey, date), service), 'tc3_request');
    const signature = crypto.createHmac('sha256', signingKey).update('TC3-HMAC-SHA256\n' + timestamp + '\n' + scope + '\n' + hash(canonical)).digest('hex');
    const result = request('https://' + host, body, {
      'Content-Type': 'application/json',
      Authorization: 'TC3-HMAC-SHA256 Credential=' + identity.secretid + '/' + scope + ', SignedHeaders=content-type;host, Signature=' + signature,
      'X-TC-Action': action, 'X-TC-Version': version || '2018-06-08', 'X-TC-Timestamp': String(timestamp), 'X-TC-Region': 'ap-shanghai', 'X-TC-Token': identity.token
    }).Response;
    if (!result || result.Error) throw new Error(action + ': ' + JSON.stringify(result && result.Error));
    return result;
  }
  function query(expression, env) {
    const result = wx('/tcb/databasequery', { env: env || configuration.env, query: expression });
    return { rows: (result.data || []).map(row => JSON.parse(row)), total: result.pager && result.pager.Total };
  }
  function all(collection, env, fields) {
    const target = 'db.collection(' + JSON.stringify(collection) + ')';
    const count = () => wx('/tcb/databasecount', { env: env || configuration.env, query: target + '.count()' }).count;
    const before = count();
    const projection = fields ? '.field(' + JSON.stringify(fields) + ')' : '';
    const rows = readPages((offset, limit) => query(target + projection + '.orderBy("_id","asc").skip(' + offset + ').limit(' + limit + ').get()', env), row => row._id);
    if (!Number.isSafeInteger(before) || rows.length !== before || count() !== before) throw new Error('集合读取条数不完整或读取期间变化: ' + collection);
    return rows;
  }
  function cos(bucket, region, key, params) {
    const identity = credentials();
    const host = bucket + '.cos.' + region + '.myqcloud.com';
    const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase());
    const pathname = '/' + (key || '').split('/').map(encode).join('/');
    const values = params || {};
    const names = Object.keys(values).sort();
    const queryText = names.map(name => encode(name.toLowerCase()) + '=' + encode(String(values[name]))).join('&');
    const keyTime = Math.floor(Date.now() / 1000 - 5) + ';' + Math.floor(Date.now() / 1000 + 900);
    const signKey = crypto.createHmac('sha1', identity.secretkey).update(keyTime).digest('hex');
    const canonical = 'get\n' + pathname + '\n' + queryText + '\nhost=' + encode(host) + '\n';
    const signature = crypto.createHmac('sha1', signKey).update('sha1\n' + keyTime + '\n' + crypto.createHash('sha1').update(canonical).digest('hex') + '\n').digest('hex');
    const authorization = 'q-sign-algorithm=sha1&q-ak=' + identity.secretid + '&q-sign-time=' + keyTime + '&q-key-time=' + keyTime + '&q-header-list=host&q-url-param-list=' + names.join(';').toLowerCase() + '&q-signature=' + signature;
    return request('https://' + host + pathname + (queryText ? '?' + queryText : ''), undefined, { host, Authorization: authorization, 'x-cos-security-token': identity.token }, true);
  }
  return { env: configuration.env, appid: configuration.appid, wx, cloud, query, all, cos };
}

module.exports = { ROOT, settings, request, createAdmin, readPages };

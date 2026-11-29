// 把本机 .env 里的 QWEATHER_* 同步到天气云函数的环境变量。
// 只做增量合并：先 GetFunction 读回现有变量，再整体写回，避免覆盖已配置的腾讯 LBS Key。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

const ROOT = path.resolve(__dirname, '..');
const NAMESPACE = 'cloud1-d5gzevmwkdff99eb5';
const REGION = 'ap-shanghai';
const TARGETS = ['weatherForecast', 'weatherDaily', 'weatherBackfill', 'advisorAgent'];
const KEYS = ['QWEATHER_API_HOST', 'QWEATHER_PROJECT_ID', 'QWEATHER_KEY_ID', 'QWEATHER_DEVELOPER_ID', 'QWEATHER_PRIVATE_KEY'];

function readEnv() {
  const values = {};
  fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n').forEach(line => {
    const index = line.indexOf('=');
    if (index > 0 && !line.startsWith('#')) values[line.slice(0, index).trim()] = line.slice(index + 1).trim().replace(/^['"]|['"]$/g, '');
  });
  return values;
}

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => crypto.createHmac('sha256', key).update(value).digest();

function tc3(action, params, secretId, secretKey) {
  const payload = JSON.stringify(params);
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const canonicalHeaders = 'content-type:application/json\nhost:scf.tencentcloudapi.com\n';
  const signedHeaders = 'content-type;host';
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, sha256(payload)].join('\n');
  const scope = date + '/scf/tc3_request';
  const stringToSign = ['TC3-HMAC-SHA256', timestamp, scope, sha256(canonicalRequest)].join('\n');
  const secret = hmac(hmac(hmac('TC3' + secretKey, date), 'scf'), 'tc3_request');
  const signature = crypto.createHmac('sha256', secret).update(stringToSign).digest('hex');
  const body = Buffer.from(payload);
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: 'scf.tencentcloudapi.com', method: 'POST', path: '/',
      headers: {
        'Content-Type': 'application/json', 'Content-Length': body.length,
        'Authorization': 'TC3-HMAC-SHA256 Credential=' + secretId + '/' + scope + ', SignedHeaders=' + signedHeaders + ', Signature=' + signature,
        'X-TC-Action': action, 'X-TC-Version': '2018-04-16', 'X-TC-Timestamp': String(timestamp), 'X-TC-Region': REGION
      }
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (error) { return reject(error); }
        const failure = parsed && parsed.Response && parsed.Response.Error;
        if (failure) return reject(new Error(action + ' ' + failure.Code + ': ' + failure.Message));
        resolve(parsed.Response);
      });
    });
    request.on('error', reject);
    request.write(body);
    request.end();
  });
}

(async () => {
  const env = readEnv();
  if (!env.TC_SECRET_ID || !env.TC_SECRET_KEY) throw new Error('缺少 TC_SECRET_ID / TC_SECRET_KEY');
  const additions = {};
  KEYS.forEach(key => {
    const value = (env[key] || '').replace(/\\n/g, '\n').trim();
    if (!value) throw new Error('缺少 ' + key);
    additions[key] = value;
  });
  for (const name of TARGETS) {
    const state = await tc3('GetFunction', { FunctionName: name, Namespace: NAMESPACE }, env.TC_SECRET_ID, env.TC_SECRET_KEY);
    const existing = (state.Environment && state.Environment.Variables) || [];
    const merged = existing.filter(variable => !additions[variable.Key]).concat(Object.entries(additions).map(([Key, Value]) => ({ Key, Value })));
    const before = existing.length;
    await tc3('UpdateFunctionConfiguration', { FunctionName: name, Namespace: NAMESPACE, Environment: { Variables: merged } }, env.TC_SECRET_ID, env.TC_SECRET_KEY);
    const readback = await tc3('GetFunction', { FunctionName: name, Namespace: NAMESPACE }, env.TC_SECRET_ID, env.TC_SECRET_KEY);
    const variables = (readback.Environment && readback.Environment.Variables) || [];
    const missing = KEYS.filter(key => !variables.some(variable => variable.Key === key && variable.Value));
    console.log('[sync-weather-env] ' + name + ': ' + before + ' -> ' + variables.length + ' vars, ' + (missing.length ? 'MISSING ' + missing.join(',') : 'QWeather 配置读回完整'));
    if (missing.length) process.exitCode = 1;
  }
})().catch(error => { console.error('[sync-weather-env] ' + error.message); process.exit(1); });

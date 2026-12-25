const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createAccountDatabase } = require('./account-test-db');

function loadAdvisorAgent(cloudStub, httpsStub) {
  const filename = path.join(__dirname, '../../cloudfunctions/advisorAgent/index.js');
  const nativeRequire = createRequire(filename);
  const exports = {};
  const sandbox = {
    exports,
    module: { exports },
    require: name => name === 'wx-server-sdk' ? cloudStub : name === 'https' ? httpsStub : nativeRequire(name),
    console, setTimeout, clearTimeout, Buffer, process, URL, Date
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports._callDS = callDS; exports._useCloudBaseAI = useCloudBaseAI; exports._resolveCloudBaseModel = resolveCloudBaseModel; exports._sessionContext = sessionContext;', sandbox, { filename });
  return sandbox.exports;
}

function loadAdvisorChat(cloudStub, httpsStub) {
  const filename = path.join(__dirname, '../../cloudfunctions/advisorChat/index.js');
  const nativeRequire = createRequire(filename);
  const exports = {};
  const sandbox = {
    exports,
    module: { exports },
    require: name => name === 'wx-server-sdk' ? cloudStub : name === 'https' ? httpsStub : nativeRequire(name),
    console, setTimeout, clearTimeout, Buffer, process, URL, Date
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  return sandbox.exports;
}

test('advisorAgent routes tcloudbasegateway config through user-scoped wx-server-sdk cloudbase AI with inspire model mapping', async () => {
  const sdkCalls = [];
  const httpCalls = [];
  const cloudStub = {
    DYNAMIC_CURRENT_ENV: 'cloud1-d5gzevmwkdff99eb5',
    init() {},
    database: () => createAccountDatabase(),
    getWXContext: () => ({ OPENID: 'owner' }),
    createNewInstance(opts) {
      sdkCalls.push({ kind: 'createNewInstance', opts });
      return {
        ai: () => ({
          createModel(provider) {
            sdkCalls.push({ kind: 'createModel', provider });
            return {
              async generateText(input) {
                sdkCalls.push({ kind: 'generateText', input });
                return {
                  text: '',
                  rawResponses: [{
                    model: input.model,
                    choices: [{
                      message: {
                        role: 'assistant',
                        content: '',
                        reasoning_content: 'checking plot',
                        tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'query_plots', arguments: '{}' } }]
                      }
                    }]
                  }]
                };
              }
            };
          }
        })
      };
    }
  };
  const httpsStub = { request() { httpCalls.push(1); throw new Error('should not hit raw HTTP for CloudBase gateway'); } };
  const mod = loadAdvisorAgent(cloudStub, httpsStub);

  assert.equal(mod._resolveCloudBaseModel('hy3'), 'hy4-flash');
  assert.equal(mod._resolveCloudBaseModel('deepseek-flash'), 'deepseek-v4.1-flash');
  assert.equal(mod._resolveCloudBaseModel('hy4'), 'hy4');
  assert.equal(mod._resolveCloudBaseModel('deepseek-v4.1-flash'), 'deepseek-v4.1-flash');

  const cfg = {
    baseUrl: 'https://cloud1-d5gzevmwkdff99eb5.api.tcloudbasegateway.com/v1/ai/cloudbase',
    model: 'hy3',
    apiKey: 'legacy-token',
    deadlineAt: Date.now() + 30000
  };
  const rawEvent = { message: '看看地块', sessionToken: 'tok' };
  const rawContext = { request_id: 'req-123' };
  const res = await mod._sessionContext.run({ openid: 'owner', event: rawEvent, rawEvent, context: rawContext, metrics: {} }, () =>
    mod._callDS(cfg, [{ role: 'user', content: '看看地块' }], [{ type: 'function', function: { name: 'query_plots', parameters: {} } }])
  );

  assert.equal(httpCalls.length, 0);
  assert.equal(sdkCalls[0].kind, 'createNewInstance');
  assert.equal(sdkCalls[0].opts.user.event, rawEvent);
  assert.equal(sdkCalls[0].opts.user.context, rawContext);
  assert.equal(sdkCalls[1].provider, 'cloudbase');
  assert.equal(sdkCalls[2].input.model, 'hy4-flash');
  assert.equal(sdkCalls[2].input.maxSteps, 1);
  assert.equal(res.choices[0].message.tool_calls[0].function.name, 'query_plots');
  assert.equal(cfg.actualModel, 'hy4-flash');
});

test('advisorChat routes tcloudbasegateway config through user-scoped cloudbase AI and preserves third-party BYOK', async () => {
  const db = createAccountDatabase();
  const authMod = require('../../cloudfunctions/advisorChat/auth');
  const sessionToken = 'a'.repeat(64);
  await db.collection('users').doc('owner').set({ data: { _openid: 'owner', status: 'active', accountEpoch: 1, authFence: 1 } });
  await db.collection('config').doc('session_' + authMod.digest(sessionToken)).set({
    data: { _openid: 'owner', userId: 'owner', deviceId: 'dev1', accountEpoch: 1, expiresAt: Date.now() + 3600000, revokedAt: 0 }
  });
  await db.collection('config').doc('advisor_ai').set({
    data: { baseUrl: 'https://cloud1-d5gzevmwkdff99eb5.api.tcloudbasegateway.com/v1/ai/cloudbase', model: 'hy3', apiKey: 'legacy-token' }
  });
  const captured = [];
  const cloudStub = {
    DYNAMIC_CURRENT_ENV: 'cloud1-d5gzevmwkdff99eb5',
    init() {},
    database: () => db,
    getWXContext: () => ({ OPENID: 'owner' }),
    createNewInstance(opts) {
      captured.push(opts);
      return {
        ai: () => ({
          createModel: provider => ({
            async generateText(input) {
              captured.push({ provider, input });
              return { text: '来自成长计划合规通道的回复', rawResponses: [] };
            }
          })
        })
      };
    }
  };
  const chat = loadAdvisorChat(cloudStub, { request() { throw new Error('must not call raw https'); } });
  const ev = { action: 'chat', expectedOpenid: 'owner', sessionToken, messages: [{ role: 'user', content: '你好' }] };
  const ctx = { function_name: 'advisorChat' };
  const res = await chat.main(ev, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.text, '来自成长计划合规通道的回复');
  assert.equal(captured[0].user.event, ev);
  assert.equal(captured[0].user.context, ctx);
  assert.equal(captured[1].provider, 'cloudbase');
  assert.equal(captured[1].input.model, 'hy4-flash');
});

test('advisorAgent and advisorChat declare wx-server-sdk >= 4.0.3 for user-scoped AI support', () => {
  for (const fn of ['advisorAgent', 'advisorChat']) {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../cloudfunctions', fn, 'package.json'), 'utf8'));
    assert.match(pkg.dependencies['wx-server-sdk'], /^(?:\^|~)?(?:4\.0\.[3-9]|4\.[1-9]\d*\.|[5-9]\.)/, fn);
  }
});

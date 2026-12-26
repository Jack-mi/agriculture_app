function clean(values, question, reply) {
  const seen = new Set();
  return (Array.isArray(values) ? values : []).map(value => String(value || '').trim()).filter(value => {
    if (value.length < 4 || value.length > 40 || value === question || value === reply || seen.has(value)) return false;
    seen.add(value);
    return true;
  }).slice(0, 3);
}

function parse(content, question, reply) {
  const text = String(content || '').trim();
  try {
    const value = JSON.parse(text.startsWith('```') ? text.replace(/^```(?:json)?\s*|\s*```$/g, '') : text);
    return clean(Array.isArray(value) ? value : value.suggestions, question, reply);
  } catch (error) { return []; }
}

function fallback(context) {
  if (context && context.scopeType === 'ledger') return ['把刚才的汇总按类别展开', '当前账本还有哪些未结款', '这笔收支算到哪个种植季'];
  if (context && (context.plotId || context.currentSeasonId)) return ['这块地下一步先做什么', '结合天气看看最近能干什么', '这季目前投入了多少'];
  return ['接着刚才的建议细化下一步', '当前范围内哪件事最着急', '把刚才的内容整理成待办'];
}

function isConfigured(cfg) {
  return !!(cfg && (cfg.apiKey || cfg.provider === 'cloudbase' || (typeof cfg.baseUrl === 'string' && /\.tcloudbasegateway\.com(?:\/|$)/i.test(cfg.baseUrl))));
}

async function generate(event, result, cfg, callDS) {
  const context = event.context || {};
  const backup = fallback(context);
  if (!result || !result.ok || !result.reply || result.route === 'deterministic' || !isConfigured(cfg) || typeof callDS !== 'function') return backup;
  const remaining = (cfg.deadlineAt || 0) - Date.now();
  if (remaining < 4000) return backup;
  const question = String(event.message || '看图继续追问').slice(0, 1200);
  const reply = String(result.reply).slice(0, 4000);
  const subCfg = Object.assign({}, cfg, { modelCallTimeoutMs: Math.min(4000, remaining - 500) });
  try {
    const response = await callDS(subCfg, [
      { role: 'system', content: '你负责为农事参谋生成追问。只输出JSON对象{"suggestions":["...","...","..."]}，恰好3条。每条4-30个汉字，必须紧扣用户本轮问题和参谋回答，能延伸细节、核对依据或推进下一步，不重复问题，不泛泛打招呼，不编造新事实，不输出其他文字。' },
      { role: 'user', content: '用户问题：' + question + '\n参谋回答：' + reply + '\n当前范围：' + JSON.stringify({ scopeType: context.scopeType || '', plotId: context.plotId || '', currentSeasonId: context.currentSeasonId || '' }) }
    ], []);
    const content = response.choices && response.choices[0] && response.choices[0].message && response.choices[0].message.content;
    const parsed = parse(content, question, reply);
    return parsed.length === 3 ? parsed : backup;
  } catch (error) { return backup; }
}

module.exports = { generate, parse, fallback, isConfigured };

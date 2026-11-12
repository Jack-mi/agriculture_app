const STAGES = ['app.init', 'app.error', 'app.unhandled', 'auth.login', 'profile.save', 'local.save', 'sync.push', 'sync.pull', 'sync.reconcile', 'sync.conflict', 'attach.upload', 'chat.storage', 'chat.request', 'chat.action', 'ai.request', 'ai.progress', 'ai.model', 'ai.tool', 'ai.admit', 'ai.finish', 'ai.quota', 'records.write', 'voice.recognize', 'weather.fill', 'subscription.request'];
const CODES = ['conflict', 'timeout', 'offline', 'network', 'permission', 'quota', 'storage', 'configuration', 'bad_response', 'bad_arguments', 'not_found', 'upstream', 'unknown'];
const NATIVE_CODES = ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EACCES', 'ENOSPC', 'SYNC_CONFLICT', 'SYNC_RACE', 'DOCUMENT_NOT_FOUND', 'DATABASE_DOCUMENT_NOT_EXIST'];
const ERROR_TYPES = ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError'];
const FIELDS = ['stage', 'code', 'nativeCode', 'httpStatus', 'location', 'errorType'];
const LOCATION = /^(?:app\.js|appservice\.js|utils\/[a-z][a-z0-9-]*\.js|pages\/[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\.js|cloudfunctions\/(?:advisorAgent|advisorChat|userRecords)\/[a-z][a-z0-9-]*\.js):[0-9]{1,7}(?::[0-9]{1,7})?$/;

function nativeCode(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 10000000) return String(value);
  if (typeof value === 'string' && (/^-?[0-9]{1,7}$/.test(value) || NATIVE_CODES.includes(value))) return value;
  return '';
}
function errorCode(error) {
  if (!error || typeof error !== 'object') return '';
  for (const field of ['errCode', 'errcode', 'retcode', 'code']) {
    const value = nativeCode(error[field]);
    if (value) return value;
  }
  return '';
}
function location(error) {
  const stack = typeof error === 'string' ? error : error && error.stack || '';
  const frames = String(stack).split('\n');
  for (const frame of frames) {
    const match = frame.match(/(?:^|[\s(/])((?:cloudfunctions\/(?:advisorAgent|advisorChat|userRecords)\/|utils\/|pages\/[a-z][a-z0-9-]*\/)?[a-z][a-zA-Z0-9-]*\.js:[0-9]{1,7}(?::[0-9]{1,7})?)(?=[)\s]|$)/);
    if (match && LOCATION.test(match[1])) return match[1];
  }
  return '';
}
function classify(error, stage) {
  const value = error && (error.errMsg || error.message || error.reason || error.code) || error || '';
  const text = String(value).slice(0, 4000);
  const native = errorCode(error);
  if (/SYNC_(?:CONFLICT|RACE)/.test(native) || /conflict|another device|冲突/i.test(text)) return 'conflict';
  if (/timeout|timed.?out|deadline|超时/i.test(text) || native === 'ETIMEDOUT') return 'timeout';
  if (/offline|无网络|断网/i.test(text)) return 'offline';
  if (/permission|forbidden|denied|unauthori|权限/i.test(text) || native === 'EACCES') return 'permission';
  if (/quota|ratelimit|limit exceeded|ENOSPC|空间不足/i.test(text) || native === 'ENOSPC') return 'quota';
  if (/^(nokey|badkey|badbase)$/.test(text)) return 'configuration';
  if (/network|connection|socket|fetch|云接口请求失败/i.test(text) || ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(native)) return 'network';
  if (/not.?found|not.?exist|不存在/i.test(text)) return 'not_found';
  if (/badargs|bad.arguments|invalid parameters/i.test(text)) return 'bad_arguments';
  if (/upstream/i.test(text) || error && error.httpStatus >= 400) return 'upstream';
  if (/parse|JSON|pagination|snapshot|response|Missing.*(?:count|ID|fileID)|not_accepted|empty/i.test(text)) return 'bad_response';
  if (/storage|保存失败/i.test(text) || ['local.save', 'chat.storage', 'ai.admit', 'ai.finish', 'records.write'].includes(stage)) return 'storage';
  return 'unknown';
}
function build(error, stage) {
  if (!STAGES.includes(stage)) return null;
  const result = { stage, code: classify(error, stage) };
  const native = errorCode(error);
  if (native) result.nativeCode = native;
  const status = error && (error.httpStatus || error.statusCode);
  if (Number.isInteger(status) && status >= 100 && status <= 599) result.httpStatus = status;
  const position = location(error);
  if (position) result.location = position;
  if (error && ERROR_TYPES.includes(error.name)) result.errorType = error.name;
  else if (typeof error === 'string') {
    const type = error.match(/^(TypeError|ReferenceError|RangeError|SyntaxError|URIError|Error):/);
    if (type) result.errorType = type[1];
  }
  return result;
}
function valid(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(field => FIELDS.includes(field)) &&
    STAGES.includes(value.stage) && CODES.includes(value.code) &&
    (value.nativeCode === undefined || nativeCode(value.nativeCode) === value.nativeCode) &&
    (value.httpStatus === undefined || Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599) &&
    (value.location === undefined || typeof value.location === 'string' && LOCATION.test(value.location)) &&
    (value.errorType === undefined || ERROR_TYPES.includes(value.errorType));
}

module.exports = { build, valid };

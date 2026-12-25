const auth = require('../../../utils/auth.js');

async function recognize(input) {
  const session = auth.requireSession();
  const response = await auth.call({ name: 'plotRecognition', data: { ...input, expectedOpenid: session.openid }, config: { timeout: 10000 } });
  auth.check(session);
  const result = response && response.result;
  if (!result || !result.ok) throw auth.error(result && result.reason || 'recognition_failed');
  return result.candidate;
}

module.exports = { recognize };

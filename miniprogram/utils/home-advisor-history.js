function transcript(messages) {
  const replies = new Map(messages.filter(message => message.role === 'ai' && message.reqId && message.status === 'succeeded').map(message => [message.reqId, message]));
  let effectiveScope;
  let history = [];
  let latestRequest = '';
  const questions = messages.filter(message => message.role === 'me' && message.reqId);
  for (const [index, question] of questions.entries()) {
    latestRequest = question.reqId;
    const answer = replies.get(question.reqId);
    if (!answer) continue;
    if (questions[index + 1] && answer.at > questions[index + 1].at) continue;
    if (answer.effectiveScope?.scopeDigest) {
      if (answer.effectiveScope.scopeDigest !== effectiveScope?.scopeDigest) history = [];
      effectiveScope = answer.effectiveScope;
    } else if (!answer.originScene || answer.originScene === 'home') {
      continue;
    }
    if (question.kind === 'image' || ['clarify', 'error'].includes(answer.interaction?.kind)) continue;
    if (question.text) history.push({ role: 'user', content: question.text });
    if (answer.text) history.push({ role: 'assistant', content: answer.text });
  }
  return { effectiveScope, history: history.slice(-12), latestRequest, latestReply: replies.get(latestRequest) };
}

module.exports = { transcript };

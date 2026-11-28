import type { OutcomeNode } from './types.ts';

export function developOutcome(nodes: OutcomeNode[]) {
  const plan = nodes.find(n => n.node_id === 'plan__investigator');
  const build = nodes.find(n => n.node_id === 'build__build-outcome');
  const review = nodes.find(n => n.node_id === 'review__settle');
  for (const node of [plan, build]) {
    if (!node || node.state !== 'completed') return { outcome: 'blocked', summary: 'plan/build 未完成，请恢复原 run，不重复写入。' };
    const status = String(node.output?.status ?? '');
    if (status !== 'completed') return {
      outcome: status === 'awaiting_human' ? 'needs_human' : status === 'needs_changes' ? 'verification_failed' : 'blocked',
      summary: String(node.output?.summary ?? '前置阶段未完成'),
    };
  }
  const verdict = review?.state === 'completed' ? String(review.output?.verdict ?? '') : '';
  return {
    outcome: verdict === 'passed' ? 'local_verified' :
      ['invalidated', 'blocked', 'needs_human'].includes(verdict) ? verdict : 'verification_failed',
    summary: String(review?.output?.summary ?? '复核未完成；没有自动 repair，请核对原 run。'),
  };
}

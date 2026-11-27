// outcome：agri-develop 的终态脚本。第二轮复核完成就用它的结论，否则用第一轮的；
// 调查、实现、修复节点若停在「需要人」或「证据不足」，原样带出，不压成一句「被跳过」。
import { ownNode } from './lib.ts';

const second = ownNode('settle', 'review2');
const first = ownNode('settle', 'review');
const used = second && second.state === 'completed' ? second : first;

function held(id: string): { outcome: string; summary: string } | undefined {
  const node = ownNode(id);
  if (!node || node.state !== 'completed') return undefined;
  const status = String(node.output?.status ?? '');
  if (status !== 'awaiting_human' && status !== 'blocked') return undefined;
  return {
    outcome: status === 'awaiting_human' ? 'needs_human' : 'blocked',
    summary: `${id} 停在「${status === 'awaiting_human' ? '需要人' : '证据不足'}」：${String(node.output?.summary ?? '')} 下一步：${String(node.output?.next_action ?? '')}`,
  };
}

let outcome = 'verification_failed';
let summary = '复核没有给出结论。';
const hold = held('investigator') ?? held('builder') ?? held('repair');
if (hold) {
  outcome = hold.outcome;
  summary = hold.summary;
} else if (used && used.state === 'completed' && used.output) {
  const verdict = String(used.output.verdict ?? '');
  const text = String(used.output.summary ?? '');
  const secondRound = used.node_id.startsWith('review2__');
  summary = secondRound ? `修复一轮后：${text}` : text;
  if (verdict === 'passed') outcome = 'local_verified';
  else if (verdict === 'invalidated') outcome = 'invalidated';
  else if (verdict === 'blocked' || verdict === 'needs_human') outcome = verdict;
  else if (verdict === 'nothing_to_review') summary = 'Builder 没有改动任何文件，目标未实现。';
  else if (verdict === 'needs_changes' || verdict === 'gate_failed') {
    summary = secondRound ? `修复一轮后仍未通过：${text}` : `第一轮复核未通过且没有进入修复：${text}`;
  }
} else if (used && used.state === 'skipped') {
  summary = '复核被跳过，结论未知。';
}

console.log(JSON.stringify({ outcome, summary: summary.slice(0, 2000) }));

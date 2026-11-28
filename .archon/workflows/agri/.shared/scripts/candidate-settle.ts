// candidate-settle：G2 候选验收的结论。候选在 IDE 验收期间变了就作废。
import { existsSync, readFileSync } from 'node:fs';
import { candidateHash, roots } from './lib.ts';

const { root } = roots();
// 上游节点可能失败或被跳过：从节点结果里读，绑定到失败节点的 with: 会让本节点也失败。
const file = process.env.NODE_OUTCOMES_FILE;
interface OutcomeNode { node_id: string; state: string; output?: { hash?: string; status?: string; note?: string; ui_changed?: number; decision?: string } }
const nodes: OutcomeNode[] =
  file && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { nodes: OutcomeNode[] }).nodes : [];
const bare = (id: string): string => (id.includes('__') ? (id.split('__').pop() as string) : id);
const outputOf = (id: string) => nodes.find(node => bare(node.node_id) === id && node.state === 'completed')?.output;
const before = outputOf('hash-in')?.hash ?? '';
const after = outputOf('hash-out')?.hash ?? '';
const status = outputOf('ide_status')?.status ?? '';
const note = String(outputOf('ide_status')?.note ?? '');

let outcome: string;
let summary: string;
if (status !== 'passed') {
  outcome = status === 'blocked' ? 'blocked' : 'failed';
  const fallback =
    status === 'blocked'
      ? 'IDE 不可用或前置条件不满足，验收没有执行。'
      : status === 'failed'
        ? '本地检查或 IDE 验收未通过。'
        : 'IDE 验收节点没有给出结论。';
  // ide_status 的说明更具体（例如 R2 已通过、被阻塞的是 R2 之外的场景），有就优先用它。
  summary = note || `${fallback}回执见 agri/ide.log。`;
} else if (!before || !after || before !== after) {
  outcome = 'invalidated';
  summary = '候选在验收期间发生了变化，这次回执不能作为当前候选的证据。';
} else if (candidateHash(root) !== after) {
  outcome = 'invalidated';
  summary = '候选在汇总前又发生了变化，这次回执已过期。';
} else if ((outputOf('hash-in')?.ui_changed ?? 0) > 0 && outputOf('ui_check')?.decision !== 'approve') {
  outcome = outputOf('ui_check')?.decision === 'reject' ? 'failed' : 'blocked';
  summary = 'UI 改动未获人工核图通过，不把编译成功当作完整候选通过。';
} else {
  outcome = 'passed';
  summary = `本地检查、IDE 真实编译与四 TAB 冒烟通过，候选在过程中未变。${note}`;
}

console.log(JSON.stringify({ outcome, summary }));

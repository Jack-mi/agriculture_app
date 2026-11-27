// pick：从本次 run 的节点结果里，取最后一个完成的 verdict 节点的结论。
import { existsSync, readFileSync } from 'node:fs';

interface OutcomeNode {
  node_id: string;
  state: string;
  output?: { verdict?: string; summary?: string };
}

const file = process.env.NODE_OUTCOMES_FILE;
const nodes: OutcomeNode[] =
  file && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { nodes: OutcomeNode[] }).nodes : [];

const picked = nodes
  .filter(node => /(^|__)verdict\d+$/.test(node.node_id) && node.state === 'completed' && node.output)
  .map(node => ({ ...node.output!, id: node.node_id }))
  .pop();

console.log(
  JSON.stringify({
    outcome: picked?.verdict ?? 'blocked',
    summary: picked ? (picked.id.includes('verdict2') ? '人工操作后：' : '') + picked.summary : '诊断没有给出结论。',
  }),
);

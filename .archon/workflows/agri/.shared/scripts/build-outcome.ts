import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { roots } from './common.ts';
import { outcomeNodes } from './selection.ts';
import { checkoutSnapshot } from './checkout.ts';

const { root, artifactsDir } = roots();
const nodes = outcomeNodes();
const builder = nodes.find(n => n.node_id.endsWith('builder'));
const guard = nodes.find(n => n.node_id.endsWith('head-guard'));
const after = checkoutSnapshot(root);
const before = JSON.parse(readFileSync(join(artifactsDir, 'agri', 'build-before.json'), 'utf8'));
const changed_files = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(p => before[p] !== after[p]).sort();
const guarded = guard?.state === 'completed' && guard.output?.ok === true;
const completed = builder?.state === 'completed' && builder.output?.status === 'completed';
console.log(JSON.stringify({
  status: !guarded ? 'blocked' : completed ? 'completed' : String(builder?.output?.status ?? 'blocked'),
  summary: !guarded ? 'HEAD 守卫没有通过，不能接受实现结果。' : String(builder?.output?.summary ?? 'Builder 未完成'),
  changed_files,
  next_action: String(builder?.output?.next_action ?? '核对原 run；没有自动复核或修复。'),
}));

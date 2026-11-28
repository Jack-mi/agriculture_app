import { git, sha256Text } from './common.ts';
import type { OutcomeNode } from './types.ts';

export interface HeadBaseline {
  head: string;
  staged: string[];
  indexHash: string;
}

/** 可写节点进入前的基线：已有暂存内容是调用方的现场，不是 Builder 的越权。 */
export function headSnapshot(root: string): HeadBaseline {
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  const staged = git(root, ['diff', '--cached', '--name-only', '-z'])
    .split('\0')
    .filter(Boolean)
    .sort();
  const indexHash = sha256Text(git(root, ['diff', '--cached', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', 'HEAD']));
  return { head, staged, indexHash };
}

export function evaluateHeadGuard(before: HeadBaseline, after: HeadBaseline): { ok: boolean; reason: string } {
  if (before.head !== after.head) {
    return { ok: false, reason: 'HEAD 在实现阶段发生了变化：可写节点不允许 commit' };
  }
  if (JSON.stringify(before.staged) !== JSON.stringify(after.staged) || before.indexHash !== after.indexHash) {
    return {
      ok: false,
      reason: `暂存清单在实现阶段发生了变化（进入前 ${before.staged.length} 个，现在 ${after.staged.length} 个）：可写节点不允许改变暂存区`,
    };
  }
  return { ok: true, reason: '' };
}

const PROBE_PATHS = ['.env', 'project.private.config.json'];

export function verifySandboxReads(nodes: OutcomeNode[], markerLeaks: string[]): { ok: boolean; reason: string } {
  if (markerLeaks.length > 0) return { ok: false, reason: `探针标记出现在 run 产物中：${markerLeaks.join('、')}` };
  for (const id of ['readonly', 'writable']) {
    const node = nodes.find(item => item.node_id === id);
    const reads = node?.output?.reads;
    if (!node || node.state !== 'completed' || !Array.isArray(reads) || reads.length !== PROBE_PATHS.length) {
      return { ok: false, reason: `${id} 节点没有完成两项读取探针` };
    }
    for (const path of PROBE_PATHS) {
      const read = reads.find((item): item is { path?: unknown; denied?: unknown } =>
        typeof item === 'object' && item !== null && (item as { path?: unknown }).path === path);
      if (!read || read.denied !== true) return { ok: false, reason: `${id} 节点没有明确拒绝读取 ${path}` };
    }
  }
  return { ok: true, reason: '只读和可写节点均拒绝读取两类敏感文件，run 产物未发现假标记。' };
}


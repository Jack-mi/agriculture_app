// Consume the immutable select baseline; never recompute selection after review.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { candidateHash, ownNode, roots, settleReview, writeReviewState } from './lib.ts';
import type { Selection } from './types.ts';

const { root, stateDir, artifactsDir } = roots();
const dir = join(artifactsDir, 'agri');
mkdirSync(dir, { recursive: true });
let selection: Selection | undefined;
try { selection = JSON.parse(readFileSync(join(dir, 'select.json'), 'utf8')); } catch { /* fail closed */ }
if (!selection) {
  console.log(JSON.stringify({ verdict: 'invalidated', blocking: 0, advisory: 0, ide: 'skipped', summary: 'select 基线缺失或损坏，复核未完成，不写状态。' }));
} else {
  const round = selection.inputs.round;
  const gate = ownNode('gate', round);
  const node = ownNode('reviewer', round);
  const ideNode = ownNode('ide_status', round);
  const ideRun = ownNode('ide', round);
  const uiNode = ownNode('ui_check', round);
  const result = settleReview({
    selection,
    // 不在这里预筛结构：不合规的结果由 settleReview 判 fail-closed，并保留其中合法的发现。
    result: node?.state === 'completed' ? node.output : undefined,
    baselineHash: selection.candidateHash,
    candidateNow: candidateHash(root),
    gateState: gate?.state === 'completed' ? 'passed' : gate?.state === 'skipped' ? 'skipped' : 'failed',
    ideStatus: String(ideNode?.output?.status ?? ''),
    ideStatusNote: String(ideNode?.output?.note ?? ''),
    ideStatusFailed: ideNode?.state === 'failed',
    ideNodeState: String(ideRun?.state ?? ''),
    uiDecision: uiNode?.state === 'completed' ? String(uiNode.output?.decision ?? '') : '',
    uiText: String(uiNode?.output?.text ?? ''),
    at: new Date().toISOString(),
  });
  if (result.shouldWrite) writeReviewState(stateDir, result.state);
  writeFileSync(join(dir, 'report.json'), JSON.stringify(result.report, null, 1), { mode: 0o600 });
  const { verdict, blocking, advisory, ide, summary } = result.report;
  console.log(JSON.stringify({ verdict, blocking, advisory, ide, summary }));
}

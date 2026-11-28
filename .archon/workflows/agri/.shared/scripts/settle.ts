// review-settle：读取本轮节点与 select 基线，调用纯函数汇总；只有候选未失效才写台账。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LENSES,
  buildSelection,
  candidateHash,
  lensOutputs,
  ownNode,
  policyPath,
  readLedger,
  roots,
  settleReview,
  sha256File,
  writeLedger,
} from './lib.ts';
import type { PolicyHashes } from './lib.ts';

const { packDir, stateDir, artifactsDir } = roots();
const selection = buildSelection();
const round = selection.inputs.round;

function gateStateOf(): 'passed' | 'failed' | 'skipped' {
  const gate = ownNode('gate', round);
  if (!gate || gate.state === 'skipped') return 'skipped';
  return gate.state === 'completed' ? 'passed' : 'failed';
}

const outputOf = (id: string) => {
  const node = ownNode(id, round);
  return node && node.state === 'completed' ? node.output : undefined;
};
const ideStatusNode = ownNode('ide_status', round);

let baselineHash = '';
const selectHashes: Record<string, string> = {};
try {
  const select = JSON.parse(readFileSync(join(artifactsDir, 'agri', 'select.json'), 'utf8')) as {
    candidateHash?: string;
    files?: { path: string; hash: string }[];
  };
  baselineHash = String(select.candidateHash ?? '');
  for (const file of select.files ?? []) selectHashes[file.path] = file.hash;
} catch {
  // 没有 select 基线时纯函数会判 invalidated，且不会写台账。
}

const result = settleReview({
  selection,
  outputs: lensOutputs(round),
  ledger: readLedger(stateDir),
  policyHashes: Object.fromEntries(LENSES.map(lens => [lens, sha256File(policyPath(packDir, lens))])) as PolicyHashes,
  selectHashes,
  baselineHash,
  candidateNow: candidateHash(selection.root),
  gateState: gateStateOf(),
  ideStatus: String(outputOf('ide_status')?.status ?? ''),
  ideStatusNote: String(outputOf('ide_status')?.note ?? ''),
  ideStatusFailed: !!ideStatusNode && ideStatusNode.state === 'failed',
  uiDecision: String(outputOf('ui_check')?.decision ?? ''),
  uiText: String(outputOf('ui_check')?.text ?? ''),
  at: new Date().toISOString(),
});

if (result.shouldWrite) writeLedger(stateDir, result.ledger);
mkdirSync(join(artifactsDir, 'agri'), { recursive: true });
writeFileSync(join(artifactsDir, 'agri', 'report.json'), JSON.stringify(result.report, null, 1));
console.log(JSON.stringify({
  verdict: result.report.verdict,
  blocking: result.report.blocking,
  advisory: result.report.advisory,
  ide: result.report.ide,
  summary: result.report.summary,
}));

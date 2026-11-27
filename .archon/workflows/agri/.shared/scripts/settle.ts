// review-settle：把本轮各 lens 的结论写入 review 记录，按严重度汇总，给出本次 review 的结论。
// 汇总不经模型：P0–P2 阻断，P3 记为待办。只消费本轮（同一个 include 前缀）的节点结果。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BLOCKING,
  LENSES,
  buildSelection,
  candidateHash,
  lensOutputs,
  looseFindings,
  ownNode,
  policyPath,
  readLedger,
  roots,
  sha256File,
  writeLedger,
} from './lib.ts';
import type { Finding, LedgerEntry, Lens } from './lib.ts';

const { packDir, stateDir, artifactsDir } = roots();
const selection = buildSelection();
const round = selection.inputs.round;
const outputs = lensOutputs(round);
const ledger = readLedger(stateDir);

/** gate 是 bash 节点：完成才算过；没有改动被跳过时也算过。 */
function gateStateOf(): 'passed' | 'failed' | 'skipped' {
  const gate = ownNode('gate', round);
  if (!gate || gate.state === 'skipped') return 'skipped';
  return gate.state === 'completed' ? 'passed' : 'failed';
}

const gateState = gateStateOf();
// R2 的状态节点自己失败（不是被跳过）：不能当成「主动跳过」放过，按门禁失败处理。
const ideStatusNode = ownNode('ide_status', round);
const ideStatusFailed = !!ideStatusNode && ideStatusNode.state === 'failed';
// ui_check 和 ide_status 可能被跳过：从本轮节点结果里读，而不是用 with: 绑定（绑定到被跳过的节点会让本节点失败）。
const outputOf = (id: string) => {
  const node = ownNode(id, round);
  return node && node.state === 'completed' ? node.output : undefined;
};
const uiDecision = String(outputOf('ui_check')?.decision ?? '');
const uiText = String(outputOf('ui_check')?.text ?? '');
const ideStatus = String(outputOf('ide_status')?.status ?? '');

// 候选基线取本轮 select 写下的值：复核期间文件变了，这里的结论就不能作为当前候选的证据。
let baselineHash = '';
try {
  baselineHash = String(
    (JSON.parse(readFileSync(join(artifactsDir, 'agri', 'select.json'), 'utf8')) as { candidateHash?: string })
      .candidateHash ?? '',
  );
} catch {
  // select 没有留下记录时按「没有基线」处理，下面会给出 invalidated。
}

// select 阶段的逐文件 hash；候选在复核期间变过的文件，其记录一个都不写。
const selectHashes = new Map<string, string>();
try {
  const select = JSON.parse(readFileSync(join(artifactsDir, 'agri', 'select.json'), 'utf8')) as { files?: { path: string; hash: string }[] };
  for (const file of select.files ?? []) selectHashes.set(file.path, file.hash);
} catch {
  // select 没有留下记录：下面每个文件的 hash 都是空串，currentEntry 不会认，等于全部重审。
}

const findings: Finding[] = [];
const reviewedNow: string[] = [];
const humanHold = uiDecision === 'reject';
// 记录里绑定的 hash 取 select 阶段写下的值。汇总时重新读文件，会把「审的是 A、记录的是 B」这件事洗白。
const fileHashes = new Map(selection.files.map(file => [file.path, selectHashes.get(file.path) ?? '']));

for (const lens of LENSES) {
  const paths = selection.pending[lens];
  if (paths.length === 0) continue;
  const result = outputs[lens];
  if (!result) continue; // 没跑或没给出结构化输出：不写记录，下次再审。
  const policyHash = sha256File(policyPath(packDir, lens));
  for (const path of paths) {
    const own = result.findings.filter(finding => finding.file === path);
    if (!fileHashes.get(path)) continue; // select 之后才出现的文件：这一轮没审过它
    const entry: LedgerEntry = {
      hash: fileHashes.get(path) ?? '',
      policy: policyHash,
      status: result.status,
      findings: own,
      summary: result.summary,
      at: new Date().toISOString(),
    };
    ledger.entries[`${lens}|${path}`] = entry;
    reviewedNow.push(`${lens}:${path}`);
    findings.push(...own);
  }
  // 不指向本次待审文件的发现（例如路径笔误、指向范围外文件）挂在 lens 的伪条目上：
  // 这一轮计数，也写进 review 记录，否则下一轮文件没变时它就消失了。
  const loose = result.findings.filter(finding => !finding.file || !paths.includes(finding.file));
  {
    const key = `${lens}|*`;
    const previous = ledger.entries[key];
    // 这个 lens 本轮重新审过：它的旧「游离发现」由本轮结果替换（修复者的申辩也是在这里被裁决的）。
    ledger.entries[key] = {
      hash: selection.candidateHash,
      policy: sha256File(policyPath(packDir, lens)),
      status: result.status,
      findings: loose,
      summary: result.summary,
      at: new Date().toISOString(),
    };
  }
  findings.push(...loose);
}

// 上一轮留下的「游离发现」（没有归属文件）在同一候选下沿用，直到候选变了或被明确裁决。
findings.push(...looseFindings(ledger, selection.candidateHash));

// 上次审过、这次内容没变的文件：沿用记录里的发现。有 focus 时只看 focus 内的文件：
// 工作区里此前就有的其他未提交改动不属于本次目标，它们的旧发现不能让本次目标判为不通过。
for (const lens of LENSES) {
  for (const file of selection.files) {
    if (selection.inputs.focus.length > 0 && !selection.inputs.focus.includes(file.path)) continue;
    if (selection.pending[lens].includes(file.path)) continue;
    const entry = ledger.entries[`${lens}|${file.path}`];
    if (entry && entry.hash === file.hash) findings.push(...entry.findings);
  }
}

const blocking = findings.filter(finding => BLOCKING.includes(finding.severity));
const advisory = findings.filter(finding => finding.severity === 'P3');
const lensesPending = LENSES.filter((lens: Lens) => selection.pending[lens].length > 0);
const lensesRan = lensesPending.filter(lens => outputs[lens]);
const ide = ['passed', 'failed', 'blocked'].includes(ideStatus)
  ? ideStatus
  : selection.counts.miniprogram_changed > 0
    ? 'skipped'
    : 'not_needed';
const candidateNow = candidateHash(selection.root);
const ideNote =
  ideStatus === 'blocked' || ideStatus === 'skipped'
    ? ' R2（IDE 真实编译与四 TAB）没有执行，结论只覆盖 R0 和 R1。'
    : '';
const lensBlocked = lensesRan.filter(lens => outputs[lens]?.status === 'blocked');
const lensNeedsHuman = lensesRan.filter(lens => outputs[lens]?.status === 'awaiting_human');

let verdict: string;
let summary: string;
if (selection.counts.changed_total === 0) {
  verdict = 'nothing_to_review';
  summary = '工作区没有改动，没有可复核的内容。';
} else if (!baselineHash || candidateNow !== baselineHash) {
  verdict = 'invalidated';
  summary = '复核期间候选发生了变化，这次的结论不能作为当前候选的证据。';
} else if (humanHold) {
  verdict = 'needs_changes';
  summary = `人工核图未通过：${uiText || '（未填写原因）'}。模型复核另有 ${blocking.length} 条阻断发现。`;
} else if (gateState === 'failed') {
  verdict = 'gate_failed';
  summary = '机械静态门（regression.js --mode dev）未通过，先修门禁，再看复核发现。';
} else if (ideStatus === 'failed' || ideStatusFailed) {
  verdict = 'gate_failed';
  summary = ideStatusFailed
    ? 'R2 的状态没有判定出来（ide_status 节点失败），不能当作通过。见 agri/ide.log。'
    : `IDE 真实编译或四 TAB 冒烟未通过（回执见 agri/ide.log）。模型复核另有 ${blocking.length} 条阻断发现。`;
} else if (lensBlocked.length > 0) {
  verdict = 'blocked';
  summary = `${lensBlocked.join('、')} 没有拿到足够证据：${outputs[lensBlocked[0]]?.summary || '未说明原因。'}`;
} else if (lensNeedsHuman.length > 0) {
  verdict = 'needs_human';
  summary = `${lensNeedsHuman.join('、')} 需要人先做决定或操作：${outputs[lensNeedsHuman[0]]?.summary || '未说明原因。'}`;
} else if (lensesPending.length !== lensesRan.length) {
  verdict = 'gate_failed';
  summary = `有 ${lensesPending.length - lensesRan.length} 个 lens 没有给出结构化结论，复核未完成。`;
} else if (blocking.length > 0) {
  verdict = 'needs_changes';
  summary = `${blocking.length} 条阻断发现（P0–P2），${advisory.length} 条 P3 待办。${ideNote}`;
} else {
  verdict = 'passed';
  summary = `复核通过：本次新审 ${reviewedNow.length} 项，沿用 ${selection.counts.reviewed_reused} 个未变文件的结论，${advisory.length} 条 P3 待办。${ideNote}`;
}

// 候选在复核期间变了：这次的结论不能绑定到新的内容上，记录一个字都不写。
if (verdict !== 'invalidated') writeLedger(stateDir, ledger);
const report = {
  verdict,
  summary,
  blocking: blocking.length,
  advisory: advisory.length,
  ide,
  gate: gateState,
  uiDecision,
  uiText,
  candidateHash: baselineHash || candidateNow,
  reviewedNow,
  reusedFiles: selection.counts.reviewed_reused,
  findings,
};
mkdirSync(join(artifactsDir, 'agri'), { recursive: true });
writeFileSync(join(artifactsDir, 'agri', 'report.json'), JSON.stringify(report, null, 1));

console.log(JSON.stringify({ verdict, blocking: blocking.length, advisory: advisory.length, ide, summary }));

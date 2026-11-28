import { BLOCKING } from './common.ts';
import { findingId, uniqueLoose, validFinding } from './state.ts';
import type { Finding, ReviewerResult, ReviewState, ReviewVerdict, Selection } from './types.ts';

export interface SettleReviewInput {
  selection: Selection;
  result?: ReviewerResult;
  baselineHash: string;
  candidateNow: string;
  gateState: 'passed' | 'failed' | 'skipped';
  ideStatus: string;
  ideStatusNote: string;
  ideStatusFailed: boolean;
  /** ide bash 节点自身的状态；--ide auto 时它失败或超时会让 ide_status 被跳过。 */
  ideNodeState?: string;
  uiDecision: string;
  uiText: string;
  at: string;
}

export function validResult(value: unknown): value is ReviewerResult {
  const r = value as ReviewerResult | null;
  return !!r && ['completed', 'needs_changes', 'awaiting_human', 'blocked'].includes(r.status) &&
    typeof r.summary === 'string' && typeof r.next_action === 'string' &&
    Array.isArray(r.findings) && r.findings.every(validFinding) &&
    Array.isArray(r.loose_decisions) && r.loose_decisions.every(d => d && typeof d.id === 'string' &&
      ['keep', 'resolved', 'invalid'].includes(d.verdict) && typeof d.reason === 'string' && d.reason.trim());
}

export function settleReview(input: SettleReviewInput) {
  const { selection: s } = input;
  const state: ReviewState = {
    ...s.previous, entries: { ...s.previous.entries }, loose_findings: [...s.previous.loose_findings],
  };
  const raw = input.result as ReviewerResult | null | undefined;
  const result = validResult(raw) ? raw : undefined;
  const complete = result && ['completed', 'needs_changes'].includes(result.status);
  // A blocked/incomplete reviewer must not replace a previously recorded finding.
  if (complete) {
    for (const path of s.pending) {
      const file = s.files.find(item => item.path === path)!;
      const findings = result.findings.filter(f => f.file === path);
      state.entries[path] = {
        hash: file.hash, policy: s.policyHash,
        status: findings.some(f => BLOCKING.includes(f.severity)) ||
          result.status === 'needs_changes' && !result.findings.some(f => BLOCKING.includes(f.severity)) ? 'needs_changes' : 'completed',
        findings, summary: result.summary, at: input.at,
      };
    }
    const incoming = result.findings.filter(f => !s.pending.includes(f.file));
    state.loose_findings = uniqueLoose([
      ...state.loose_findings.filter(previous => {
        // Repeated reporting wins over a contradictory "resolved" decision.
        if (result.findings.some(f => findingId(f) === findingId(previous.finding))) return true;
        const decisions = result.loose_decisions.filter(d => d.id === previous.id);
        return decisions.length !== 1 || !['resolved', 'invalid'].includes(decisions[0].verdict);
      }),
      ...incoming.map(finding => ({ id: findingId(finding), finding })),
    ]);
  } else {
    // blocked/awaiting_human 或整体不合规（如某条裁决 reason 为空）都按未完成 reviewer 处理：
    // 结论 fail-closed，但 reviewer 已经报出的合法发现不能随之丢失。
    const reported = result ? result.findings : Array.isArray(raw?.findings) ? raw.findings.filter(validFinding) : [];
    state.loose_findings = uniqueLoose([
      ...state.loose_findings, ...reported.map(finding => ({ id: findingId(finding), finding })),
    ]);
  }
  const findings: Finding[] = [
    ...s.files.flatMap(file => {
      const cached = state.entries[file.path];
      return cached?.hash === file.hash ? cached.findings : [];
    }),
    ...state.loose_findings.map(item => item.finding),
  ];
  const unique = [...new Map(findings.map(f => [findingId(f), f])).values()];
  const blocking = unique.filter(f => BLOCKING.includes(f.severity)).length;
  const advisory = unique.filter(f => f.severity === 'P3').length;
  const hasWork = s.files.length > 0 || s.previous.loose_findings.length > 0;
  const needsReviewer = s.pending.length > 0 || s.previous.loose_findings.length > 0;
  // 显式要了 IDE 验证，但 ide 节点本身没跑完（失败/超时）时 ide_status 会被跳过：
  // 这不能当成用户主动关掉 IDE 的 skipped，R2 结论未知要 fail-closed。
  const ideRunMissing = s.counts.miniprogram_changed > 0 && input.ideNodeState !== 'completed';
  const ideStatus = ideRunMissing ? 'failed' : input.ideStatus;
  const ideStatusNote = ideRunMissing ? 'IDE 节点未完成（失败或超时），R2 结论未知。' : input.ideStatusNote;
  // ide 节点只在 miniprogram_changed > 0 时运行；没运行时 ide_status 也会给 skipped，这里按实际需要区分 not_needed。
  const ide = ideStatus && ideStatus !== 'skipped' ? ideStatus
    : s.counts.miniprogram_changed > 0 ? 'skipped' : 'not_needed';
  let verdict: ReviewVerdict;
  let summary: string;
  if (!input.baselineHash || input.candidateNow !== input.baselineHash) {
    verdict = 'invalidated'; summary = '候选在复核期间变化或缺少基线，不写入复核记录。';
  } else if (!hasWork) {
    verdict = 'nothing_to_review'; summary = '没有待审改动或未裁决发现。';
  } else if (input.gateState !== 'passed') {
    verdict = 'gate_failed'; summary = '机械静态门未通过或未完成；模型发现单独保留，不能当作门禁通过。';
  } else if (input.ideStatusFailed || ide === 'failed') {
    verdict = 'gate_failed'; summary = input.ideStatusFailed ? 'ide_status 节点失败，R2 结论未知。' : ideStatusNote || 'IDE 真实编译或四 TAB 冒烟未通过。';
  } else if (input.uiDecision === 'reject') {
    verdict = 'needs_changes'; summary = `人工核图未通过：${input.uiText || '未填写原因'}`;
  } else if (needsReviewer && !result) {
    verdict = 'gate_failed'; summary = 'reviewer 没有有效结构化结论；已有发现保留，请恢复原 run 或重新复核。';
  } else if (needsReviewer && result?.status === 'blocked') {
    verdict = 'blocked'; summary = result.summary;
  } else if (needsReviewer && result?.status === 'awaiting_human') {
    verdict = 'needs_human'; summary = result.summary;
  } else if (blocking > 0 || needsReviewer && result?.status === 'needs_changes') {
    verdict = 'needs_changes'; summary = `${blocking} 条 P0–P2 阻断发现，${advisory} 条 P3 待办。${result?.summary ?? ''}`;
  } else if (ide === 'blocked') {
    verdict = 'blocked'; summary = ideStatusNote || 'R2 环境阻塞，未完成 IDE 验收。';
  } else if (s.counts.ui_changed > 0 && (ide !== 'passed' || input.uiDecision !== 'approve')) {
    verdict = 'needs_human'; summary = 'UI 改动尚缺 IDE 编译或人工核图。请运行 candidate，或 review --ide auto 后核图；本次只完成本地复核。';
  } else {
    verdict = 'passed'; summary = `R0/R1 通过，新审 ${s.pending.length} 个文件，复用 ${s.counts.reviewed_reused} 个；R2=${ide}。`;
  }
  const report = {
    ...state, verdict, summary, blocking, advisory, gate: input.gateState, ide,
    uiDecision: input.uiDecision, uiText: input.uiText, candidateHash: input.baselineHash,
    findings: unique, reviewedNow: s.pending, reusedFiles: s.counts.reviewed_reused, at: input.at,
  };
  return { state: report, report, shouldWrite: verdict !== 'invalidated' };
}

// One atomic report owns the file cache and unresolved loose findings. No second loose ledger.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BLOCKING, sha256Text } from './common.ts';
import type { Finding, LooseFinding, ReviewState } from './types.ts';

export const emptyState = (root = ''): ReviewState => ({ version: 2, root, entries: {}, loose_findings: [] });
export const findingId = (finding: Finding): string => sha256Text(JSON.stringify([
  finding.severity, finding.kind, finding.file, finding.line, finding.detail,
])).slice(0, 16);
export const validFinding = (value: unknown): value is Finding => {
  const f = value as Finding | null;
  return !!f && ['P0', 'P1', 'P2', 'P3'].includes(f.severity) &&
    ['code', 'test', 'evidence', 'environment'].includes(f.kind) &&
    typeof f.file === 'string' && Number.isInteger(f.line) && f.line >= 0 &&
    typeof f.detail === 'string' && f.detail.trim().length > 0;
};

export function uniqueLoose(items: LooseFinding[]): LooseFinding[] {
  const byFinding = new Map<string, LooseFinding>();
  for (const item of items) {
    const canonical = findingId(item.finding);
    if (!byFinding.has(canonical)) byFinding.set(canonical, item);
  }
  return [...byFinding.values()];
}

export function readReviewState(stateDir: string, root: string): ReviewState {
  const report = join(stateDir, 'agri', 'report.json');
  if (existsSync(report)) {
    const state = JSON.parse(readFileSync(report, 'utf8')) as ReviewState;
    if (state.version !== 2 || state.root !== root || !state.entries || Array.isArray(state.entries) ||
        typeof state.entries !== 'object' || !Array.isArray(state.loose_findings) ||
        state.loose_findings.some(item => !item || typeof item.id !== 'string' || !item.id || !validFinding(item.finding))) {
      throw new Error('review report 损坏或属于另一个检出；保留原件，不自动清空发现。');
    }
    for (const value of Object.values(state.entries)) {
      if (!value || typeof value.hash !== 'string' || typeof value.policy !== 'string' ||
          !['completed', 'needs_changes', 'blocked', 'awaiting_human'].includes(value.status) ||
          !Array.isArray(value.findings) || !value.findings.every(validFinding)) {
        throw new Error('review 文件缓存损坏；保留原件，请人工核对。');
      }
    }
    return state;
  }
  const legacy = join(stateDir, 'agri', 'ledger.json');
  const next = emptyState(root);
  if (!existsSync(legacy)) return next;
  const old = JSON.parse(readFileSync(legacy, 'utf8'));
  if (old.version !== 1 || !old.entries || typeof old.entries !== 'object' || Array.isArray(old.entries)) {
    throw new Error('旧 review 台账损坏，无法安全迁移。');
  }
  // Do not reuse old approvals. Carry every old finding into explicit adjudication,
  // including findings on files that are no longer in the working diff.
  for (const [key, raw] of Object.entries(old.entries)) {
    const entry = raw as { findings?: unknown };
    if (!entry || !Array.isArray(entry.findings) || !entry.findings.every(validFinding)) {
      throw new Error(`旧 review 条目 ${key} 损坏，停止迁移。`);
    }
    for (const finding of entry.findings as Finding[]) {
      next.loose_findings.push({ id: findingId(finding), finding });
    }
  }
  next.loose_findings = uniqueLoose(next.loose_findings);
  return next;
}

export function writeReviewState(stateDir: string, state: ReviewState): void {
  const file = join(stateDir, 'agri', 'report.json');
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 1), { mode: 0o600 });
  renameSync(tmp, file);
}

export function computePending(
  files: { path: string; hash: string }[], state: ReviewState, policy: string, fresh = false,
): string[] {
  return files.filter(file => {
    const cached = state.entries[file.path];
    return fresh || !cached || cached.hash !== file.hash || cached.policy !== policy ||
      cached.status !== 'completed' || cached.findings.some(f => BLOCKING.includes(f.severity));
  }).map(file => file.path).sort();
}

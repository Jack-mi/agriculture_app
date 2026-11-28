export type Lens = 'scope' | 'ledger' | 'sync' | 'lifecycle' | 'claims';
export interface Finding {
  severity: 'P0' | 'P1' | 'P2' | 'P3';
  kind: string;
  file: string;
  line: number;
  detail: string;
}
export interface LooseFinding { id: string; finding: Finding }
export interface LooseDecision { id: string; verdict: 'keep' | 'resolved' | 'invalid'; reason: string }
export interface ReviewerResult {
  status: 'completed' | 'needs_changes' | 'awaiting_human' | 'blocked';
  summary: string;
  findings: Finding[];
  loose_decisions: LooseDecision[];
  next_action: string;
}
export interface ChangedFile { path: string; status: string; hash: string; category: string }
export interface FileReview {
  hash: string;
  policy: string;
  status: string;
  findings: Finding[];
  summary: string;
  at: string;
}
export interface ReviewState {
  version: 2;
  root: string;
  entries: Record<string, FileReview>;
  loose_findings: LooseFinding[];
}
export interface ReviewInputs { focus: string[]; focusProvided: boolean; fresh: boolean; round: string }
export interface Selection {
  root: string;
  files: ChangedFile[];
  pending: string[];
  previous: ReviewState;
  policyHash: string;
  candidateHash: string;
  inputs: ReviewInputs;
  counts: Record<string, number>;
}
export interface OutcomeNode { node_id: string; state: string; output?: Record<string, unknown> }
export type ReviewVerdict = 'passed' | 'needs_changes' | 'gate_failed' | 'invalidated' | 'blocked' | 'needs_human' | 'nothing_to_review';

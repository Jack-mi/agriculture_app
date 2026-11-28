import { createRequire } from 'node:module';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { categoryOf, changedFiles, git, LENSES, roots, sha256File, sha256Text } from './common.ts';
import { computePending, findingId, readReviewState, uniqueLoose } from './state.ts';
import { checkoutSnapshot, sensitivePath } from './checkout.ts';
import type { OutcomeNode, ReviewInputs, Selection } from './types.ts';

export function candidateHash(root: string): string {
  const require = createRequire(join(root, 'package.json'));
  return sha256Text(JSON.stringify([
    require(join(root, 'scripts', 'regression.js')).captureManifest(root).manifest.hash,
    checkoutSnapshot(root),
    git(root, ['rev-parse', 'HEAD']).trim(),
    changedFiles(root).map(file => [file.path, file.status, sourceHash(root, file)]),
    git(root, ['diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv']),
  ]));
}

export function sourceHash(root: string, file: { path: string; status: string }): string {
  if (sensitivePath(file.path)) {
    throw new Error(`敏感文件不应进入复核改动集：${file.path}；请先移出候选，不向模型输出内容。`);
  }
  if (file.status === 'D') return 'deleted';
  if (!lstatSync(join(root, file.path)).isFile()) throw new Error(`不跟随复核候选中的非普通文件：${file.path}`);
  return sha256File(join(root, file.path));
}

export function reviewInputs(): ReviewInputs {
  const raw = (process.env.INPUTS_FOCUS ?? '').trim();
  let focus: string[] = [];
  if (raw) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.some(p => typeof p !== 'string' || !p ||
        p.startsWith('/') || p.split('/').includes('..') || /[\0\r\n\\]/.test(p))) {
      throw new Error('focus 必须是仓库相对路径的 JSON 数组，不接受目录穿越或隐式扩大范围。');
    }
    focus = [...new Set(parsed)] as string[];
  }
  const fresh = process.env.INPUTS_FRESH ?? 'false';
  if (!['true', 'false'].includes(fresh)) throw new Error('fresh 必须是 true 或 false');
  const round = (process.env.INPUTS_ROUND ?? '').trim();
  if (round && !/^[a-z][a-z0-9_-]*$/.test(round)) throw new Error('round 格式无效');
  return { focus, focusProvided: !!raw, fresh: fresh === 'true', round };
}

export function scopedChangedFiles<T extends { path: string }>(files: T[], inputs: ReviewInputs): T[] {
  return files.filter(file => !inputs.focusProvided || inputs.focus.includes(file.path));
}

export function buildSelection(): Selection {
  const { root, packDir, stateDir } = roots();
  const inputs = reviewInputs();
  const previous = readReviewState(stateDir, root);
  const policyFiles = [
    ...LENSES.map(lens => `.shared/policy/${lens}.md`),
    '.shared/roles/verifier.md', 'review/commands/review.md',
    ...['types', 'common', 'state', 'selection', 'artifacts', 'review', 'settle', 'checkout'].map(name => `.shared/scripts/${name}.ts`),
  ];
  const policyHash = sha256Text(JSON.stringify([
    2, git(root, ['rev-parse', 'HEAD']).trim(), process.env.INPUTS_GOAL ?? '',
    ...policyFiles.map(file => [file, sha256File(join(packDir, file))]),
  ]));
  const files = scopedChangedFiles(changedFiles(root), inputs).map(file => ({
    ...file, hash: sourceHash(root, file), category: categoryOf(file.path),
  }));
  if (!inputs.focusProvided) {
    const paths = new Set(files.map(f => f.path));
    for (const [path, cached] of Object.entries(previous.entries)) {
      if (!paths.has(path)) {
        for (const finding of cached.findings) previous.loose_findings.push({ id: findingId(finding), finding });
        delete previous.entries[path];
      }
    }
    previous.loose_findings = uniqueLoose(previous.loose_findings);
  }
  const pending = computePending(files, previous, policyHash, inputs.fresh);
  return {
    root, files, pending, previous, policyHash, candidateHash: candidateHash(root), inputs,
    counts: {
      changed_total: files.length, pending: pending.length,
      loose_pending: previous.loose_findings.length, reviewed_reused: files.length - pending.length,
      miniprogram_changed: files.filter(f => f.path.startsWith('miniprogram/') && !f.path.startsWith('miniprogram/tests/')).length,
      ui_changed: files.filter(f => f.category === 'ui').length,
    },
  };
}

export function outcomeNodes(): OutcomeNode[] {
  const file = process.env.NODE_OUTCOMES_FILE;
  if (!file) throw new Error('NODE_OUTCOMES_FILE 未设置');
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed.nodes)) throw new Error('节点结果无效');
  return parsed.nodes;
}

export function ownNode(id: string, round = ''): OutcomeNode | undefined {
  return outcomeNodes().find(node => node.node_id === (round ? `${round}__${id}` : id));
}

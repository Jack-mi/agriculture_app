import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, lensesFor, roots } from './common.ts';
import type { Selection } from './types.ts';

export function writeArtifacts(selection: Selection): void {
  const { root, artifactsDir } = roots();
  const dir = join(artifactsDir, 'agri');
  mkdirSync(dir, { recursive: true });
  let diff = '';
  for (const path of selection.pending) {
    const file = selection.files.find(item => item.path === path)!;
    let tracked = file.status === 'D';
    if (!tracked) {
      try { git(root, ['ls-files', '--error-unmatch', '--', path]); tracked = true; } catch { /* new file */ }
    }
    if (tracked) diff += git(root, ['diff', 'HEAD', '--', path]);
    else if (statSync(join(root, path)).size > 256 * 1024) diff += `\n新文件过大，请直接阅读：${path}\n`;
    else {
      try { diff += git(root, ['diff', '--no-index', '--', '/dev/null', path]); }
      catch (error) {
        const result = error as { status?: number; stdout?: string };
        if (result.status !== 1) throw error;
        diff += result.stdout ?? '';
      }
    }
  }
  if (Buffer.byteLength(diff) > 512 * 1024) diff = Buffer.from(diff).subarray(0, 512 * 1024).toString('utf8') + '\n[diff 截断，其余文件请直接阅读]\n';
  writeFileSync(join(dir, 'select.json'), JSON.stringify(selection, null, 1), { mode: 0o600 });
  writeFileSync(join(dir, 'review.diff'), diff, { mode: 0o600 });
  writeFileSync(join(dir, 'review.json'), JSON.stringify({
    goal: process.env.INPUTS_GOAL ?? '',
    read_budget: Math.min(96, 12 + selection.pending.length + selection.previous.loose_findings.length),
    files: selection.files.filter(file => selection.pending.includes(file.path)).map(file => ({
      path: file.path, status: file.status, category: file.category, checks: lensesFor(file.path),
      previous_findings: selection.previous.entries[file.path]?.findings ?? [],
    })),
    loose_findings: selection.previous.loose_findings,
    instruction: '一次完成全部相关 policy；loose_findings 逐条返回同 ID 的 keep/resolved/invalid，漏答不会清除旧发现。',
  }, null, 1), { mode: 0o600 });
}

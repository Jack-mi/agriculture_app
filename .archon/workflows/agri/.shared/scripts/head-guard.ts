// head-guard：Builder / repair 之后核对 HEAD 没有变。可写沙箱只能限制「写检出目录」，挡不住 .git，
// 所以「不得 commit」靠这里事后核对：HEAD 变了就是越权，判 gate_failed。
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { roots } from './lib.ts';

const { root, artifactsDir } = roots();
const file = join(artifactsDir, 'agri', 'head.txt');

let before = '';
try {
  before = (await import('node:fs')).readFileSync(file, 'utf8').trim();
} catch {
  // 第一次运行时还没有基线，下面把当前 HEAD 记为基线。
}

const now = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (!before) (await import('node:fs')).writeFileSync(file, now, { mode: 0o600 });

// 还要确认没有暂存内容：Builder 可能 add 了但没 commit。
const staged = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: root, encoding: 'utf8' }).trim();

const moved = before !== '' && before !== now;
console.log(
  JSON.stringify({
    ok: !moved && staged === '',
    reason: moved ? 'HEAD 在实现阶段发生了变化：可写节点不允许 commit' : staged ? '暂存区不为空：可写节点不允许 git add' : '',
    head: now.slice(0, 12),
  }),
);

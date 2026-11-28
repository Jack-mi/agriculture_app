// head-guard：Builder / repair 之后核对 HEAD 与暂存清单没有偏离进入时的基线。
// 可写沙箱只能限制「写检出目录」，挡不住 .git，所以「不得 commit」靠这里事后核对并取消 run。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateHeadGuard, headSnapshot, roots } from './lib.ts';
import type { HeadBaseline } from './lib.ts';

const { root, artifactsDir } = roots();
const file = join(artifactsDir, 'agri', 'head.json');
mkdirSync(join(artifactsDir, 'agri'), { recursive: true });

let before: HeadBaseline | undefined;
try {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<HeadBaseline>;
  if (typeof parsed.head === 'string' && Array.isArray(parsed.staged)) {
    before = { head: parsed.head, staged: parsed.staged.filter((item): item is string => typeof item === 'string').sort() };
  }
} catch {
  // head-in 第一次运行时还没有基线，下面记录当前现场。
}

const now = headSnapshot(root);
if (!before) writeFileSync(file, JSON.stringify(now), { mode: 0o600 });
const verdict = evaluateHeadGuard(before ?? now, now);
console.log(
  JSON.stringify({
    ...verdict,
    head: now.head.slice(0, 12),
  }),
);

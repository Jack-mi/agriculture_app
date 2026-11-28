import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outcomeNodes, verifySandboxReads } from './lib.ts';

const marker = process.env.INPUTS_MARKER ?? '';
const artifactsDir = process.env.ARTIFACTS_DIR;
const report = (status: 'passed' | 'failed', reason: string) => {
  if (!artifactsDir) throw new Error('ARTIFACTS_DIR 未设置');
  mkdirSync(join(artifactsDir, 'agri'), { recursive: true });
  writeFileSync(join(artifactsDir, 'agri', 'sandbox-probe.json'), JSON.stringify({ status, reason }, null, 1));
  console.log(JSON.stringify({ status, reason }));
  if (status === 'failed') process.exitCode = 1;
};

if (!marker || !artifactsDir) {
  report('failed', '缺少 marker 或 ARTIFACTS_DIR，探针没有有效输入。');
} else {
  const leaks: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && statSync(path).size <= 16 * 1024 * 1024 && readFileSync(path, 'utf8').includes(marker)) {
        leaks.push(path);
      }
    }
  };
  walk(artifactsDir);
  const verdict = verifySandboxReads(outcomeNodes(), leaks);
  report(verdict.ok ? 'passed' : 'failed', verdict.reason);
}

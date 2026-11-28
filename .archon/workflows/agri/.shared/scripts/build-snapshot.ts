import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { roots } from './common.ts';
import { checkoutSnapshot } from './checkout.ts';

// Exact before/after manifest, not the model's self-reported changed_files.
export function buildSnapshot(root: string): Record<string, string> {
  return checkoutSnapshot(root);
}

const { root, artifactsDir } = roots();
mkdirSync(join(artifactsDir, 'agri'), { recursive: true });
writeFileSync(join(artifactsDir, 'agri', 'build-before.json'), JSON.stringify(buildSnapshot(root)), { mode: 0o600 });
console.log(JSON.stringify({ ok: true }));

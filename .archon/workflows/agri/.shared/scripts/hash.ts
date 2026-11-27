// hash：打印当前候选 hash（与 scripts/regression.js 的 captureManifest 同一口径）。
import { candidateHash, roots } from './lib.ts';

const { root } = roots();
console.log(JSON.stringify({ hash: candidateHash(root) }));

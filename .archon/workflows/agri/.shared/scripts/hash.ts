// hash：打印当前候选 hash（与 scripts/regression.js 的 captureManifest 同一口径）。
import { candidateHash, categoryOf, changedFiles, roots } from './lib.ts';

const { root } = roots();
console.log(JSON.stringify({ hash: candidateHash(root), ui_changed: changedFiles(root).filter(f => categoryOf(f.path) === 'ui').length }));

import { lstatSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { git, sha256File, sha256Text } from './common.ts';

export const sensitivePath = (path: string): boolean =>
  /(^|\/)(?:\.env(?:\.[^/]*)?|(?:secrets?|credentials?|tokens?)(?:\.json|\.ya?ml)?|\.wechatide-token)$|^project\.private\.config\.json$/i.test(path);

// Include tracked files outside regression.roots (e.g. project skills), without
// following symlinks or reading excluded credentials.
export function checkoutSnapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const paths = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  for (const path of [...new Set(paths)].sort()) {
    if (sensitivePath(path)) continue;
    const full = join(root, path);
    let stat;
    try { stat = lstatSync(full); } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') continue;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      files[path] = 'symlink:' + sha256Text(readlinkSync(full));
      continue;
    }
    if (!stat.isFile()) throw new Error(`不跟随候选中的非普通文件：${path}`);
    files[path] = sha256File(full);
  }
  return files;
}

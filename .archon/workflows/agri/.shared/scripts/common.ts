import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ChangedFile, Lens } from './types.ts';

export const LENSES = ['scope', 'ledger', 'sync', 'lifecycle', 'claims'] as const;
export const BLOCKING = ['P0', 'P1', 'P2'];

export function roots(): { root: string; packDir: string; stateDir: string; artifactsDir: string } {
  const packDir = process.env.PACK_DIR;
  if (!packDir) throw new Error('PACK_DIR 未设置：该脚本只能在 agri 包的 workflow 节点里运行');
  if (!process.env.STATE_DIR || !process.env.ARTIFACTS_DIR) {
    throw new Error('STATE_DIR / ARTIFACTS_DIR 未设置');
  }
  // Archon 把包拷贝到本次 run 的源码快照里再执行，所以不能从 PACK_DIR 反推仓库根目录：
  // 仓库根是进程的工作目录（原地运行时就是检出目录），退路才是 <root>/.archon/workflows/agri。
  const fromPack = resolve(packDir, '..', '..', '..');
  const isRepo = (dir: string) => existsSync(join(dir, 'scripts', 'regression.js')) && existsSync(join(dir, '.git'));
  const root = isRepo(process.cwd()) ? process.cwd() : fromPack;
  if (!isRepo(root)) throw new Error(`找不到仓库根目录（cwd=${process.cwd()}，pack=${packDir}）`);
  return {
    root,
    packDir,
    stateDir: process.env.STATE_DIR,
    artifactsDir: process.env.ARTIFACTS_DIR,
  };
}

export function git(root: string, args: string[]): string {
  return execFileSync('git', ['--no-pager', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** 相对 HEAD 的改动加未跟踪文件；删除也保留在待审清单里。 */
export function changedFiles(root: string): Omit<ChangedFile, 'hash' | 'category'>[] {
  const out = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const records = out.split('\0').filter(Boolean);
  const files: Omit<ChangedFile, 'hash' | 'category'>[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const code = record.slice(0, 2);
    let path = record.slice(3);
    if (code[0] === 'R' || code[0] === 'C') {
      const previous = records[++index];
      if (code[0] === 'R' && previous) files.push({ path: previous, status: 'D' });
    }
    // --porcelain -z reports literal names, including quote characters.
    // 删除的文件保留在清单里（status 以 D 开头，hash 记为 deleted）：删掉一个测试同样是需要复核的改动。
    if (code.includes('D')) { files.push({ path, status: 'D' }); continue; }
    if (!existsSync(join(root, path))) continue;
    // Claude Code 在沙箱里执行过 Bash 后会在项目根预建 .claude/.cc-writes（空的原子写暂存目录）。
    // git 不报告空目录，这里通常看不到它；万一里面有文件，它在候选 hash 里（roots 覆盖这些目录），
    // 是真实的待审内容，不能跳过。所以这条规则只排除「目录条目本身」，不排除文件。
    if (TOOL_SCRATCH(path)) continue;
    files.push({ path, status: code.trim() || 'M' });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** 工具自己留下的暂存目录条目本身（不含目录下的文件）：git 只在目录里有文件时才报告路径，所以它实际不会命中文件。 */
export const TOOL_SCRATCH = (path: string): boolean => /(^|\/)\.claude\/\.cc-writes\/?$/.test(path);

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function categoryOf(path: string): string {
  if (path.startsWith('.archon/') || path.startsWith('tooling/')) return 'factory';
  if (path.includes('/tests/') || path.includes('.test.')) return 'tests';
  if (path.startsWith('cloudfunctions/')) return 'cloud';
  if (path.startsWith('docs/') || path.endsWith('.md')) return 'docs';
  if (path.startsWith('scripts/')) return 'scripts';
  if (path.startsWith('miniprogram/')) {
    if (/\.(wxml|wxss)$/.test(path) || path.endsWith('app.json') || /\.json$/.test(path)) {
      return 'ui';
    }
    if (path.startsWith('miniprogram/kb/') || path.startsWith('miniprogram/assets/')) return 'asset';
    return 'mp';
  }
  if (path.endsWith('.js')) return 'mp';
  return 'other';
}

const LENS_RULES: Record<Exclude<Lens, 'scope'>, RegExp> = {
  // 账本与金额：整数分、分摊求和、历史口径。
  ledger:
    /^miniprogram\/(utils\/(business-domain|ledger-range|util|money|rich-finance)[^/]*\.js|pages\/(cost|report|finance|inventory|recurring|budget|stock)[^/]*\/)/,
  // 离线优先与账号隔离：outbox、水位、晚到回调、本地归属。
  sync: /^miniprogram\/utils\/(sync|store|local-ownership|data-status|backup|auth|account)[^/]*\.js$/,
  // 页面生命周期：onUnload 后的晚到回调、会话切换守卫。
  lifecycle: /^miniprogram\/(pages|components)\/.*\.js$/,
  // 声明一致性：矩阵行、文档与实现。
  claims: /^(docs\/|scripts\/capability-matrix\.js$|miniprogram\/app\.json$|PRD\.md$|MVP-PRD\.md$)/,
};

export function lensesFor(path: string): Lens[] {
  const category = categoryOf(path);
  // 「范围与测试」看每一处改动（含 factory 自身）：只改目标范围、不弱化断言、不削弱沙箱。
  const lenses: Lens[] = ['scope'];
  for (const lens of Object.keys(LENS_RULES) as Exclude<Lens, 'scope'>[]) {
    if (LENS_RULES[lens].test(path)) lenses.push(lens);
  }
  if (category === 'cloud' && !lenses.includes('sync')) {
    // 云端写链关系到账号隔离与软删，按同一标准审。
    lenses.push('sync');
  }
  return lenses;
}

export function policyPath(packDir: string, lens: Lens): string {
  return join(packDir, '.shared', 'policy', `${lens}.md`);
}


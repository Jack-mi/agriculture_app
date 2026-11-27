// agri 包共用的确定性逻辑：改动集、文件分类、lens 归属、review 记录（台账）。
// 只做计算和读写 $STATE_DIR / $ARTIFACTS_DIR，不调用模型，不写检出目录。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const LENSES = ['scope', 'ledger', 'sync', 'lifecycle', 'claims'] as const;
export type Lens = (typeof LENSES)[number];

export interface Finding {
  severity: 'P0' | 'P1' | 'P2' | 'P3';
  kind: string;
  file: string;
  line: number;
  detail: string;
}

export interface LensResult {
  status: string;
  summary: string;
  findings: Finding[];
}

export interface ChangedFile {
  path: string;
  status: string;
  hash: string;
  category: string;
}

export interface Selection {
  root: string;
  inputs: ReviewInputs;
  files: ChangedFile[];
  /** key: `${lens}|${path}` */
  pending: Record<Lens, string[]>;
  counts: Record<string, number>;
  candidateHash: string;
}

export interface LedgerEntry {
  hash: string;
  policy: string;
  status: string;
  findings: Finding[];
  summary: string;
  at: string;
}

export interface Ledger {
  version: 1;
  entries: Record<string, LedgerEntry>;
}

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
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** 相对 HEAD 的改动加未跟踪文件；已删除的文件不算待审对象。 */
export function changedFiles(root: string): Omit<ChangedFile, 'hash' | 'category'>[] {
  const out = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const records = out.split('\0').filter(Boolean);
  const files: Omit<ChangedFile, 'hash' | 'category'>[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const code = record.slice(0, 2);
    let path = record.slice(3);
    if (code[0] === 'R' || code[0] === 'C') index += 1; // 重命名/复制的第二个路径是旧路径
    if (path.startsWith('"') && path.endsWith('"')) path = JSON.parse(path) as string;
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

// ---------------------------------------------------------------------------
// review 记录
// ---------------------------------------------------------------------------

function ledgerPath(stateDir: string): string {
  return join(stateDir, 'agri', 'ledger.json');
}

export function readLedger(stateDir: string): Ledger {
  const file = ledgerPath(stateDir);
  if (!existsSync(file)) return { version: 1, entries: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Ledger;
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
      return parsed;
    }
  } catch {
    // 损坏的记录当作空记录：最多多审一次，不会漏审。
  }
  return { version: 1, entries: {} };
}

export function writeLedger(stateDir: string, ledger: Ledger): void {
  const file = ledgerPath(stateDir);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(ledger, null, 1), { mode: 0o600 });
  renameSync(tmp, file);
}

export const ledgerKey = (lens: Lens, path: string): string => `${lens}|${path}`;

/** 当前内容 hash 与 policy hash 都匹配的记录才算有效。 */
const SETTLED_STATUSES = ['completed', 'needs_changes'];

/** 当前内容 hash 与 policy hash 都匹配、且结论是「审完了」的记录才算有效；blocked / awaiting_human 下次必须再审。 */
export function currentEntry(ledger: Ledger, lens: Lens, path: string, fileHash: string, policyHash: string) {
  const entry = ledger.entries[ledgerKey(lens, path)];
  if (!entry || entry.hash !== fileHash || entry.policy !== policyHash) return undefined;
  return SETTLED_STATUSES.includes(entry.status) ? entry : undefined;
}

// ---------------------------------------------------------------------------
// 选择
// ---------------------------------------------------------------------------

export function candidateHash(root: string): string {
  const require = createRequire(join(root, 'package.json'));
  const { captureManifest } = require(join(root, 'scripts', 'regression.js')) as {
    captureManifest: (root: string) => { manifest: { hash: string } };
  };
  return captureManifest(root).manifest.hash;
}

/** 读取 with: 绑定进来的输入：数组以 JSON 文本到达；没绑定或为空返回 []。 */
export function inputList(name: string): string[] {
  const raw = process.env[`INPUTS_${name}`] ?? '';
  if (!raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return raw.split('\n').map(item => item.trim()).filter(Boolean);
  }
}

export interface OutcomeNode {
  node_id: string;
  state: string;
  output?: Record<string, unknown>;
}

/** 本次 run 的节点结果；node_id 在 include 之后形如 `<include>__<node>`。 */
export function outcomeNodes(): OutcomeNode[] {
  const file = process.env.NODE_OUTCOMES_FILE;
  if (!file || !existsSync(file)) return [];
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { nodes: OutcomeNode[] }).nodes ?? [];
  } catch {
    return [];
  }
}

/** with: 绑定是否提供了这个输入（提供了但解析为空数组，与没提供是两回事）。 */
export function inputProvided(name: string): boolean {
  return (process.env[`INPUTS_${name}`] ?? '').trim().length > 0;
}

export interface ReviewInputs {
  /** 非空时只审这些文件（agri-develop 传入 Builder 的 changed_files），工作区里其余未提交改动不进 lens。 */
  focus: string[];
  /** 调用方指定了范围（哪怕 Builder 一个文件都没改）：此时「没有待审文件」意味着目标没有落地。 */
  focusProvided: boolean;
  /** 非空时这些 lens 要重审「记录里仍有阻断发现」的文件，用来裁决修复者的申辩。 */
  recheck: Lens[];
  /** 修复者对上一轮发现的申辩，写给复核者裁决。 */
  rebuttal: unknown[];
  /** 本块在父 workflow 里的 include 节点 id（review / review2）；单独运行时为空。 */
  round: string;
}

export function reviewInputs(): ReviewInputs {
  const focus = [...new Set([...inputList('FOCUS'), ...inputList('FOCUS_MORE')])];
  const recheck = inputList('RECHECK').filter((item): item is Lens => (LENSES as readonly string[]).includes(item));
  const raw = process.env.INPUTS_REBUTTAL ?? '';
  let rebuttal: unknown[] = [];
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) rebuttal = parsed;
  } catch {
    // 申辩不是数组就当没有。
  }
  const round = (process.env.INPUTS_ROUND ?? '').trim();
  const focusProvided = inputProvided('FOCUS') || inputProvided('FOCUS_MORE');
  return { focus, recheck, rebuttal, round, focusProvided };
}

export function buildSelection(): Selection {
  const { root, packDir, stateDir } = roots();
  const inputs = reviewInputs();
  const ledger = readLedger(stateDir);
  const policyHashes = Object.fromEntries(
    LENSES.map(lens => [lens, sha256File(policyPath(packDir, lens))]),
  ) as PolicyHashes;

  const files: ChangedFile[] = changedFiles(root).map(file => ({
    ...file,
    hash: file.status === 'D' ? 'deleted' : sha256File(join(root, file.path)),
    category: categoryOf(file.path),
  }));

  const pending = computePending(files, ledger, policyHashes, inputs);

  const count = (category: string): number => files.filter(file => file.category === category).length;
  const counts: Record<string, number> = {
    changed_total: files.length,
    pending_scope: pending.scope.length,
    pending_ledger: pending.ledger.length,
    pending_sync: pending.sync.length,
    pending_lifecycle: pending.lifecycle.length,
    pending_claims: pending.claims.length,
    miniprogram_changed: files.filter(file => file.path.startsWith('miniprogram/')).length,
    ui_changed: files.filter(file => file.category === 'ui').length,
    cloud_changed: count('cloud'),
    docs_changed: count('docs'),
    reviewed_reused: files.filter(file => lensesFor(file.path).length > 0).length,
  };
  // 调用方指定了范围时，「改动总数」只数范围内的文件：Builder 一个文件都没改就是没有可复核的内容。
  if (inputs.focusProvided) {
    const inScope = new Set(inputs.focus);
    counts.changed_total = files.filter(file => inScope.has(file.path)).length;
  }
  // reviewed_reused = 范围内完全不需要再审的文件数（其所有 lens 都有「审完了」的有效记录）。
  counts.reviewed_reused = reusedCount(files, pending, ledger, policyHashes, inputs);

  return { root, files, pending, counts, candidateHash: candidateHash(root), inputs };
}

export type PolicyHashes = Record<Lens, string>;

// ---------------------------------------------------------------------------
// 选择（纯函数，便于在 miniprogram/tests 里直接验证行为）
// ---------------------------------------------------------------------------

/** 调用方是否把路径划进了本次范围：没指定 focus 时全部在范围内；指定了（哪怕是空数组）就只看 focus。 */
export const inScope = (inputs: ReviewInputs, path: string): boolean =>
  !inputs.focusProvided || inputs.focus.includes(path);

/**
 * 算出每个 lens 的待审文件：
 * 1. 范围内、且没有「审完了」的有效记录的文件；
 * 2. 定向重审：调用方点名的 lens 里，记录仍有阻断发现的文件（文件没变也要再审，用来裁决修复者的申辩）；
 * 3. 发现传播：一条发现正文里点名了本轮待审的文件，这条发现所在的文件也重审。
 * 三步都不越过范围边界。
 */
export function computePending(
  files: ChangedFile[],
  ledger: Ledger,
  policyHashes: PolicyHashes,
  inputs: ReviewInputs,
): Record<Lens, string[]> {
  const pending = Object.fromEntries(LENSES.map(lens => [lens, [] as string[]])) as Record<Lens, string[]>;
  const scoped = files.filter(file => inScope(inputs, file.path));
  const validEntry = (lens: Lens, file: ChangedFile) => {
    const entry = ledger.entries[ledgerKey(lens, file.path)];
    return entry && entry.hash === file.hash && entry.policy === policyHashes[lens] ? entry : undefined;
  };

  for (const file of scoped) {
    for (const lens of lensesFor(file.path)) {
      if (!currentEntry(ledger, lens, file.path, file.hash, policyHashes[lens])) pending[lens].push(file.path);
    }
  }

  for (const lens of inputs.recheck) {
    for (const file of scoped) {
      if (pending[lens].includes(file.path) || !lensesFor(file.path).includes(lens)) continue;
      const entry = validEntry(lens, file);
      if (entry && entry.findings.some(finding => BLOCKING.includes(finding.severity))) pending[lens].push(file.path);
    }
  }

  // 例如「超时表宣称是唯一取值来源，但某个脚本里还写死数值」这条发现挂在表的名下，修的却是那个脚本。
  // 只按发现正文里出现的路径传播，不按依赖图扩散；范围外文件的记录不更新、不阻断当前目标。
  const changedNow = new Set(LENSES.flatMap(lens => pending[lens]));
  if (changedNow.size > 0) {
    const mentionsChanged = (detail: string) => [...changedNow].some(path => detail.includes(path));
    for (const lens of LENSES) {
      for (const file of scoped) {
        if (pending[lens].includes(file.path)) continue;
        const entry = validEntry(lens, file);
        if (entry && entry.findings.some(finding => BLOCKING.includes(finding.severity) && mentionsChanged(finding.detail))) {
          pending[lens].push(file.path);
        }
      }
    }
  }

  for (const lens of LENSES) pending[lens] = [...new Set(pending[lens])].sort();
  return pending;
}

/** 范围内完全不需要再审的文件数：它的每个 lens 都有待审之外的有效记录。范围外的文件不算。 */
/** 上一轮留下的「游离发现」：没有归属文件，只在同一候选下沿用。 */
export function looseFindings(ledger: Ledger, candidateHash: string): Finding[] {
  return LENSES.flatMap(lens => {
    const entry = ledger.entries[`${lens}|*`];
    return entry && entry.hash === candidateHash && entry.status !== 'completed' ? entry.findings : [];
  });
}

export function reusedCount(
  files: ChangedFile[],
  pending: Record<Lens, string[]>,
  ledger: Ledger,
  policyHashes: PolicyHashes,
  inputs: ReviewInputs,
): number {
  return files.filter(file => {
    if (!inScope(inputs, file.path)) return false;
    const lenses = lensesFor(file.path);
    return lenses.length > 0 && lenses.every(lens => !pending[lens].includes(file.path) && !!currentEntry(ledger, lens, file.path, file.hash, policyHashes[lens]));
  }).length;
}

// ---------------------------------------------------------------------------
// R2 状态判定（纯函数）
// ---------------------------------------------------------------------------

export interface IdeSummary {
  status?: string;
  gates?: Record<string, string>;
  pendingScenarios?: string[];
  scenarios?: { scenarioId: string; status?: string }[];
  planScenarios?: { scenarioId: string; status?: string }[];
}

export type IdeStatus = 'passed' | 'failed' | 'blocked' | 'skipped';

/** 回执文件里 R2 实际做了什么；读不到回执时不编造，返回空串。 */
export function r2Work(summary?: IdeSummary & { receipt?: string }): string {
  if (!summary?.receipt) return '';
  try {
    const receipt = JSON.parse(readFileSync(summary.receipt, 'utf8')) as { scenarios?: { scenarioId: string; status?: string }[] };
    const scenarios = receipt.scenarios ?? [];
    const compiled = scenarios.filter(item => item.scenarioId.startsWith('compile:'));
    const tabs = scenarios.find(item => item.scenarioId === 'startup-tabs');
    if (compiled.length === 0 && !tabs) return '';
    return `本次编译 ${compiled.length} 个页面与组件，四 TAB ${tabs?.status === 'reused' ? '复用了同一输入的既有证据' : tabs ? '实际导航并截图' : '未执行'}。`;
  } catch {
    return '';
  }
}

/** R2 里由 regression-ide.js 自动执行的两类场景；其余必需场景没有自动化执行器，要靠业务证据。 */
export const isR2Scenario = (id: string) => id === 'startup-tabs' || id.startsWith('compile:');

/**
 * 把 regression.js --ide 的退出码和回执翻译成 R2 的状态。
 * 整次候选验收因 G3（真机、真实模型）或「没有自动化执行器的必需场景」被阻塞时退出码是 2，
 * 但编译与四 TAB 其实已经跑完；本地检查没全过时 IDE 根本不会执行（G1 failed、G2 blocked、退出码 1）。
 * 顺序：主动跳过 → 成功 → 本地检查失败 → R2 自己的场景是否留在待办里 → G2 → 退出码兜底。
 */
export function classifyIde(code: string, summary?: IdeSummary): { status: IdeStatus; note: string } {
  if (code === '' || code === 'skipped') {
    return { status: 'skipped', note: 'R2 被主动跳过（--ide off），结论只覆盖 R0 和 R1。' };
  }
  if (code === '0') return { status: 'passed', note: '' };
  const gates = summary?.gates ?? {};
  const pending = summary?.pendingScenarios ?? [];
  const r2Pending = pending.filter(isR2Scenario);
  const others = pending.filter(id => !isR2Scenario(id));
  const g2 = gates.G2;
  const overall = String(summary?.status ?? '');

  if (overall === 'invalidated' || gates.G1 === 'invalidated' || g2 === 'invalidated') {
    return { status: 'failed', note: '候选在 IDE 验收期间发生了变化，这次回执不能作为当前候选的证据。见 agri/ide.log。' };
  }
  if (gates.G1 === 'failed') {
    return { status: 'failed', note: '本地检查未通过（G1 failed），IDE 验收没有执行。见 agri/ide.log。' };
  }
  if (g2 === 'failed' || overall === 'failed') {
    return { status: 'failed', note: 'IDE 真实编译或四 TAB 冒烟未通过（G2 failed）。见 agri/ide.log。' };
  }
  if (r2Pending.length === 0 && summary && (g2 === 'passed' || g2 === 'blocked')) {
    const tail = `${others.slice(0, 4).join('、')}${others.length > 4 ? '…' : ''}`;
    // 如实说明这次 R2 实际做了什么：编译了多少页面与组件、四 TAB 是新跑的还是复用旧证据。
    // regression.js 的汇总里没有逐场景状态，这些从它指向的回执文件里读。
    const work = r2Work(summary);
    const rest = others.length > 0
      ? ` 整次候选验收为 ${overall || 'blocked'}：另有 ${others.length} 个必需场景没有自动化执行器，需要业务证据（${tail}）。`
      : '';
    return { status: 'passed', note: `R2 通过。${work}${rest}` };
  }
  if (g2 === 'failed') return { status: 'failed', note: 'IDE 真实编译或四 TAB 冒烟未通过。见 agri/ide.log。' };
  if (g2 === 'blocked' || code === '2') {
    return {
      status: 'blocked',
      note: `R2 没有执行完：${r2Pending.slice(0, 3).join('、') || 'IDE 不可用或前置条件不满足'}。见 agri/ide.log。`,
    };
  }
  return { status: 'failed', note: 'IDE 真实编译或四 TAB 冒烟未通过。见 agri/ide.log。' };
}

export function writeArtifacts(selection: Selection): void {
  const { root, artifactsDir } = roots();
  const dir = join(artifactsDir, 'agri');
  mkdirSync(dir, { recursive: true });

  // 已暂存的删除在当前索引里查不到（git ls-files 失败），但 HEAD 里还有：按删除状态走 git diff HEAD。
  const deleted = new Set(selection.files.filter(file => file.status === 'D').map(file => file.path));
  const tracked = (paths: string[]): string[] =>
    paths.filter(path => {
      if (deleted.has(path)) return true;
      try {
        git(root, ['ls-files', '--error-unmatch', '--', path]);
        return true;
      } catch {
        return false;
      }
    });

  const diffOf = (paths: string[]): string => {
    const known = tracked(paths);
    const fresh = paths.filter(path => !known.includes(path));
    let diff = '';
    if (known.length) diff += git(root, ['diff', 'HEAD', '--', ...known]);
    for (const path of fresh) {
      const size = statSync(join(root, path)).size;
      if (size > 256 * 1024) {
        diff += `\n--- 新文件（${size} 字节，超出复核 diff 上限，请直接阅读）\n+++ ${path}\n`;
        continue;
      }
      try {
        diff += git(root, ['diff', '--no-index', '--', '/dev/null', path]);
      } catch (error) {
        // git diff --no-index 在有差异时退出码为 1，输出已在 error.stdout。
        diff += (error as { stdout?: string }).stdout ?? '';
      }
    }
    return diff;
  };

  writeFileSync(join(dir, 'select.json'), JSON.stringify(selection, null, 1));
  for (const lens of LENSES) {
    const paths = selection.pending[lens];
    const subset = selection.files.filter(file => paths.includes(file.path));
    let diff = diffOf(paths);
    if (Buffer.byteLength(diff) > 512 * 1024) {
      diff = `${diff.slice(0, 512 * 1024)}\n\n[diff 已截断：超出 512KB，其余文件请直接阅读]\n`;
    }
    writeFileSync(join(dir, `${lens}.diff`), diff);
    const rechecking = selection.inputs.recheck.includes(lens) && selection.inputs.rebuttal.length > 0;
    writeFileSync(
      join(dir, `${lens}.json`),
      JSON.stringify(
        {
          lens,
          instruction: `只审下面列出的文件。diff 在同目录的 ${lens}.diff；未列入的文件不在本次范围。`,
          goal: process.env.INPUTS_GOAL ?? '',
          // 定向重审：带上修复者的申辩，由复核者逐条裁决
          ...(rechecking
            ? {
                recheck: '这是对上一轮发现的定向重审。rebuttal 是修复者对每条发现的申辩：逐条裁决。申辩成立就不再列那条发现；不成立就在 findings 里用 kind: evidence 重申并写明新证据。',
                rebuttal: selection.inputs.rebuttal,
              }
            : {}),
          files: subset.map(file => ({ path: file.path, status: file.status, category: file.category })),
        },
        null,
        1,
      ),
    );
  }
}

/** 只取本轮（同一个 include 前缀）里某个节点的结果。第二轮不能消费第一轮的 gate、IDE 或 lens 输出。 */
export function ownNode(id: string, round = ''): OutcomeNode | undefined {
  const full = round ? `${round}__${id}` : id;
  return outcomeNodes().find(node => node.node_id === full);
}

/** 从本轮的节点结果里取各 lens 的结构化输出；节点 id 在 include 之后形如 `<include>__<lens>`。 */
export function lensOutputs(round = ''): Partial<Record<Lens, LensResult>> {
  const prefix = round ? `${round}__` : '';
  const outputs: Partial<Record<Lens, LensResult>> = {};
  for (const node of outcomeNodes()) {
    if (!node.node_id.startsWith(prefix)) continue;
    const bare = node.node_id.slice(prefix.length);
    if (node.state !== 'completed' || !bare || !(LENSES as readonly string[]).includes(bare)) continue;
    const output = node.output as Partial<LensResult> | undefined;
    if (!output || typeof output !== 'object' || !Array.isArray(output.findings)) continue;
    outputs[bare as Lens] = {
      status: typeof output.status === 'string' ? output.status : 'completed',
      summary: typeof output.summary === 'string' ? output.summary : '',
      findings: output.findings.filter(finding => finding && typeof finding.detail === 'string'),
    };
  }
  return outputs;
}

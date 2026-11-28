import { readFileSync } from 'node:fs';

export interface IdeSummary {
  status?: string;
  gates?: Record<string, string>;
  pendingScenarios?: string[];
  scenarios?: { scenarioId: string; status?: string }[];
  planScenarios?: { scenarioId: string; status?: string }[];
}

export type IdeStatus = 'passed' | 'failed' | 'blocked' | 'skipped';

export interface R2Failure {
  scenarioId: string;
  failureKind: string;
  reason: string;
}

/** 回执里 R2 自己的场景中状态为 failed 的那些，连同脚本记下的 failureKind 和 reason。读不到回执返回 null：不知道原因就不编造。 */
export function r2Failures(summary?: IdeSummary & { receipt?: string }): R2Failure[] | null {
  if (!summary?.receipt) return null;
  try {
    const receipt = JSON.parse(readFileSync(summary.receipt, 'utf8')) as { scenarios?: unknown } | null;
    if (!Array.isArray(receipt?.scenarios)) return null;
    return receipt.scenarios.flatMap((item: { scenarioId?: unknown; status?: unknown; failureKind?: unknown; reason?: unknown }) => {
      if (!item || typeof item !== 'object' || item.status !== 'failed' || !isR2Scenario(String(item.scenarioId ?? ''))) return [];
      return [{
        scenarioId: String(item.scenarioId),
        failureKind: typeof item.failureKind === 'string' ? item.failureKind : '',
        reason: typeof item.reason === 'string' ? item.reason : '',
      }];
    });
  } catch {
    return null;
  }
}

const R2_PAGE_KINDS = ['product-assertion'];

/**
 * 回执里没有结构化字段能分开「页面断言失败」和「验收被取消、页面检查期间登录账号或业务数据变化」：
 * regression-ide.js 的 failureKind 是按 error.code 兜底映射的，没有 code 的 Error 一律记成 product-assertion。
 * 这里只能按脚本写死的错误文案识别，所以每条文案要在 scripts/regression-ide.js 里原样存在，
 * 由 miniprogram/tests/agri-factory-select.test.js 守着：脚本改了文案，测试会失败，不会悄悄把取消说成页面问题。
 */
export const R2_NOT_PAGE_MARKS = ['本轮已取消', '已停止', '账号变化', '业务输入或待传在页面检查期间变化'];
const isNotPage = (item: R2Failure) => R2_NOT_PAGE_MARKS.some(mark => item.reason.trim().startsWith(mark));

/**
 * tool-failure 里也混着两种：工具没在限时内返回（「调用未完成」「响应不完整」）才是 IDE 卡顿；
 * 「微信工具拒绝或失败」是 IDE 明确拒绝或报错，重跑不一定能过，不能说成「不是页面断言失败」。
 * 同样按脚本写死的文案识别，由同一个测试守着。
 */
export const R2_TOOL_NO_RETURN_MARKS = ['微信工具调用未完成', '微信工具响应不完整'];
const isToolNoReturn = (item: R2Failure) => R2_TOOL_NO_RETURN_MARKS.some(mark => item.reason.trim().startsWith(mark));

/**
 * G2 failed 时按回执说明原因：只改说明，不改结论，几种都是 failed。
 * tool-failure 是 IDE 工具调用的问题，不是页面断言失败：脚本按设计不重试，代码没变时可以等 IDE 稳定后重跑一次。
 *   其中「调用未完成 / 响应不完整」是超时或没有返回；「拒绝或失败」是 IDE 明确报错，重跑仍失败要按页面问题查。
 * product-assertion 且不是取消/数据变化的，是页面断言失败；test-script/PAGE_TIMEOUT 可能来自 waitPage 吸收的工具失败，不能直接归责页面。
 * 其余（验收被取消、账号或业务数据变化、外部中断、没记 kind）如实列出：不是页面问题，也不是工具问题，回执不能当作页面证据。
 */
export function g2FailedNote(failures: R2Failure[] | null, notRun: string[] = []): string {
  const head = 'IDE 真实编译或四 TAB 冒烟未通过（G2 failed）。';
  if (!failures?.length) return `${head}见 agri/ide.log。`;
  // 原因可能很长，说明会进复核摘要：压缩空白、每条最多 100 字，超出加省略号。
  const listed = (items: R2Failure[]) => items.slice(0, 3)
    .map(item => {
      const reason = item.reason.replace(/\s+/g, ' ').trim();
      return `${item.scenarioId}：${reason ? reason.slice(0, 100) + (reason.length > 100 ? '…' : '') : '未说明原因'}`;
    })
    .join('；') + (items.length > 3 ? ` 等 ${items.length} 个场景` : '');
  const tools = failures.filter(item => item.failureKind === 'tool-failure');
  const noReturn = tools.filter(isToolNoReturn);
  const rejected = tools.filter(item => !isToolNoReturn(item));
  const pages = failures.filter(item => R2_PAGE_KINDS.includes(item.failureKind) && !isNotPage(item));
  const uncertain = failures.filter(item => item.failureKind === 'test-script' && !isNotPage(item));
  const rest = failures.filter(item => !tools.includes(item) && !pages.includes(item) && !uncertain.includes(item));
  // 工具失败后脚本会停住，排在后面的 R2 场景根本没跑，留在待办里。
  // 待办只写一次：两类工具失败同时出现时挂在第一句上。
  const notRunNote = (first: boolean) => (first && notRun.length > 0 ? `${notRun.slice(0, 3).join('、')} 因此没有执行。` : '');
  const parts = [
    noReturn.length > 0
      ? `IDE 工具调用超时或没有返回（${listed(noReturn)}），不是页面断言失败。回归脚本按设计不重试；代码没变时可在 IDE 稳定后重跑一次，仍失败再按页面问题查。${notRunNote(true)}`
      : '',
    rejected.length > 0
      ? `IDE 工具明确拒绝或报错（${listed(rejected)}），不是超时。代码没变时可在 IDE 稳定后重跑一次，仍失败再按页面问题查（编译工具的拒绝可能就是编译错误）。${notRunNote(noReturn.length === 0)}`
      : '',
    pages.length > 0 ? `页面没有打开或断言失败（${listed(pages)}），先修页面。` : '',
    uncertain.length > 0 ? `页面就绪或测试脚本未完成（${listed(uncertain)}）。waitPage 可能吸收过一次工具失败，不能据此断定页面代码有错；先核对 IDE 工具状态与原回执，再决定重跑或修页面。` : '',
    rest.length > 0
      ? `${listed(rest)} 不是页面断言失败，也不是 IDE 工具调用的问题（验收被取消或外部中断，或页面检查期间登录账号、业务数据发生了变化）；这次回执不能当作页面证据，原因排除后重跑一次。`
      : '',
  ].filter(Boolean);
  // 不止一类时先说工具那部分，并用「其中」标明它只对应一部分场景。
  return `${head}${tools.length > 0 && parts.length > 1 ? '其中 ' : ''}${parts.join('')}见 agri/ide.log。`;
}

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
    return { status: 'failed', note: '本地检查未通过（G1 failed），R2 验收没有执行。见 agri/ide.log。' };
  }
  if (g2 === 'failed' || overall === 'failed') {
    // 回执里能区分 IDE 工具调用超时和页面真的没打开时，在说明里写明；读不到回执就保留通用文案。结论不变。
    return { status: 'failed', note: g2FailedNote(r2Failures(summary), r2Pending) };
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


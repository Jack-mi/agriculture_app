// ide-status：读取 ide.exit 与 ide.log（regression.js --ide 的输出），用 lib.ts 的 classifyIde 判定 R2 状态。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyIde, roots } from './lib.ts';
import type { IdeSummary } from './lib.ts';

const { artifactsDir } = roots();
const dir = join(artifactsDir, 'agri');
const log = existsSync(join(dir, 'ide.log')) ? readFileSync(join(dir, 'ide.log'), 'utf8') : '';
const code = existsSync(join(dir, 'ide.exit')) ? readFileSync(join(dir, 'ide.exit'), 'utf8').trim() : '';

// 主动跳过时不读可能残留的旧回执。
function summaryOf(text: string): IdeSummary | undefined {
  // regression.js 最后用 console.log 打印缩进两格的 JSON 汇总；取日志里最后一个这样的对象。
  const start = text.lastIndexOf('\n{\n  "runId"');
  if (start < 0) return undefined;
  try {
    return JSON.parse(text.slice(start + 1)) as IdeSummary;
  } catch {
    return undefined;
  }
}

console.log(JSON.stringify(classifyIde(code, code === 'skipped' ? undefined : summaryOf(log))));

// debug-verdict：由独立复核者的结构化结论定 debug 的结论。需要人操作时带上要问的问题。
interface Diagnosis {
  status?: string;
  summary?: string;
  next_action?: string;
}

const raw = process.env.INPUTS_DIAGNOSIS ?? '';
let diagnosis: Diagnosis = {};
try {
  const parsed: unknown = raw ? JSON.parse(raw) : {};
  if (parsed && typeof parsed === 'object') diagnosis = parsed as Diagnosis;
} catch {
  // 非对象输入按「没有结论」处理。
}

const verdict =
  diagnosis.status === 'blocked'
    ? 'blocked'
    : diagnosis.status === 'awaiting_human'
      ? 'needs_human'
      : diagnosis.status === 'completed'
        ? 'diagnosed'
        : 'blocked';
const question = (diagnosis.next_action ?? '').slice(0, 2000);
const summary = (diagnosis.summary ?? '').slice(0, 2000);

console.log(
  JSON.stringify({
    verdict,
    question: question || '需要在模拟器或平台上做一步操作，请完成后描述看到的结果。',
    summary: summary || '复核者没有给出诊断摘要。',
  }),
);

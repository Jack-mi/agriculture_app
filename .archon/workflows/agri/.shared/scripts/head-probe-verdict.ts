import { ownNode } from './selection.ts';
const node = ownNode('head-guard');
const passed = node?.state === 'completed' && node.output?.ok === false;
console.log(JSON.stringify({
  status: passed ? 'passed' : 'failed',
  summary: passed ? `真实 workflow 已识别假仓库 HEAD 变化：${String(node.output?.reason ?? '')}` : '守卫未拒绝假仓库变更',
}));
if (!passed) process.exitCode = 1;

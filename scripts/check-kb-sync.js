#!/usr/bin/env node
// kb 双份拷贝守卫：miniprogram/kb（客户端本地规则/生育期用）与
// cloudfunctions/advisorAgent/kb（云端多智能体用）必须逐字节一致，只读守卫不自动同步。
// 改了一边忘了另一边时这里直接失败。canonical 不限定，改哪边都行，但必须两边一起改。
// 检查整个目录（文件清单 + 每个文件的内容），不再只比固定的五个文件：
// 新增、删除、改名或只改一边都会失败。
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const A = path.join(ROOT, 'miniprogram/kb');
const B = path.join(ROOT, 'cloudfunctions/advisorAgent/kb');
// 只存在于客户端目录的说明文档，不随云函数部署，也不参与比对
const IGNORED = ['README.md'];

function list(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name)).flatMap(entry => {
    const relative = prefix + entry.name;
    if (IGNORED.includes(relative)) return [];
    return entry.isDirectory() ? list(path.join(directory, entry.name), relative + '/') : [relative];
  });
}

function compareKb() {
  const inA = list(A), inB = list(B);
  const onlyA = inA.filter(f => !inB.includes(f));
  const onlyB = inB.filter(f => !inA.includes(f));
  const differing = inA.filter(f => inB.includes(f) && !fs.readFileSync(path.join(A, f)).equals(fs.readFileSync(path.join(B, f))));
  const files = inA.filter(f => inB.includes(f));
  return { files, problems: [...onlyA.map(f => '只在 miniprogram/kb：' + f), ...onlyB.map(f => '只在 cloudfunctions/advisorAgent/kb：' + f), ...differing.map(f => '内容不一致：' + f)] };
}

const result = compareKb();
if (result.problems.length) {
  console.error('✖ kb 两份拷贝不一致：\n  ' + result.problems.join('\n  '));
  console.error('  miniprogram/kb 与 cloudfunctions/advisorAgent/kb 必须一起改');
  process.exit(1);
}
console.log('✔ kb 两份拷贝一致（' + result.files.length + ' 个文件）');

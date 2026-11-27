// review-select：算出改动集，按「文件内容 hash + lens policy hash」判断哪些文件需要进哪个 lens，
// 把每个 lens 的清单和 diff 写进 $ARTIFACTS_DIR/agri/，供只读复核节点读取。
import { buildSelection, writeArtifacts } from './lib.ts';

const selection = buildSelection();
writeArtifacts(selection);
console.log(JSON.stringify(selection.counts));

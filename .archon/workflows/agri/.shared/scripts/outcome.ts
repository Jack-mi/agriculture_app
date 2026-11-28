// outcome：agri-develop 的终态脚本；判定在 lib.ts 纯函数里，入口只读节点结果并输出。
import { developOutcome, outcomeNodes } from './lib.ts';

console.log(JSON.stringify(developOutcome(outcomeNodes())));

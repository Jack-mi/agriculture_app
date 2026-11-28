# Agri Factory 精简与迭代方案

整理时间：2026-11-28。依据是 2026-11-27 到 28 两天在本仓库的真实运行记录，以及在此基础上对 `lib.ts`（1001 行）、`settle.ts`、`develop.yaml`、`review.yaml` 和 `agri.sh` 的通读。

## 一、这次跑下来暴露的问题

### 1. 成本和等待时间明显超过改动本身

本次 6 次真实 run 的记录（来自 Archon 日志，按 `cost_usd` 求和）：

| run | 类型 | 时长 | 花费 | 结果 |
| --- | --- | --- | --- | --- |
| `0e23ac50` | develop | 38.8 分钟 | $12.78 | 两轮复核后 `needs_human`，只剩 IDE 环境阻塞 |
| `8e83d85e` | develop | 9.7 分钟 | $3.52 | 两轮后 `verification_failed`（夹具 commit 触发静态断言） |
| `5ededb27` | develop | 3.8 分钟 | $1.31 | `head-in` 缺目录 + builder 传输错误 |
| `60e1341d` | develop | 2.4 分钟 | $0.58 | investigator 传输错误 |
| `35886721` | candidate | 4.3 分钟 | $0 | 37 个 IDE 场景全过 |
| `c2dd89a8` | candidate | 0.6 分钟 | $0 | 技能文件缺失，全部 blocked |

4 次 develop 里有 2 次死在模型“工具参数不是完整 JSON 对象”，和代码无关。改一个 `config.json` 的超时值、补一条静态断言，也要走 investigator → builder → head-guard → R0 → R1 → R2 → settle 的完整链路。

### 2. 模型调用次数太多，且每次都是一次失败机会

一次 develop 至少 3 个 agent 节点，复核阶段再起 2 个 lens；repair 一轮后第二轮复核再起一遍。一次成功的 develop 要 20 多个节点、十几次模型往返。任何一次返回不完整 JSON，整条链就断，前面的工作全部作废（resume 能力有，但体验上等于重来）。

### 3. 状态机本身成了维护负担

`lib.ts` 1001 行，里面同时放着：改动集选择、HEAD 基线、R2 分类、review 台账、游离发现生命周期、`settleReview`、`developOutcome`、R2 回执解析。`settle.ts` 和 `outcome.ts` 已经抽成纯函数，但规则本身仍有：focus / focus_more / recheck / rebuttal / round / loose / candidateHash / invalidated / needs_human / blocked / verification_failed / nothing_to_review。

这些规则每一条都有真实来源（这次确实挡住了游离发现丢失、候选失效仍写记录等问题），但叠在一起，理解成本已经超过它保护的价值。

### 4. 为了验证工具，花在工具上的功夫超过了业务改动

这次为了验证 factory 自己：重建 Archon 引擎、改 pin、写沙箱探针、给探针夹具开 commit 豁免、修 `probe_source` 变量名冲突、修 `head-in` 缺目录。这些都是必要的，但也说明 factory 的“自举成本”很高。

### 5. 但复杂度不是白来的

这次确实抓到了几个真问题：

- 相对路径 `denyRead` 真的读得到 `.env`，改成绝对路径才挡住。
- head-guard 真的会把已有暂存误判为越权。
- 游离发现真的会因为候选 hash 变化而无声消失。
- 本地检查失败真的会被汇总成“IDE 失败”。

所以精简的方向不是“推倒重来”，而是**保留能抓真问题的部分，砍掉只是增加往返的部分**。

## 二、精简原则

1. **脚本优先，模型其次。** 能用脚本确定性判断的，不交给模型。
2. **一次只做一件事。** 一个 run 只回答一个问题，不把“调查 + 实现 + 复核 + 修复”打包。
3. **失败要能局部重来。** 一个节点失败，不整条链作废。
4. **默认轻，按需重。** 小改动走轻路径，大改动或高风险才走重路径。
5. **每条规则都要有“它挡住过什么”的证据。** 没有的，降级或删除。

## 三、分阶段方案

### 阶段 A：立即可做，不动架构（1-2 天）

**A1. 拆分 develop，改成三个独立入口**

当前 `agri-develop` 把调查、实现、复核、修复绑在一起。改成：

```bash
agri.sh plan "<目标>"      # 只调查，输出有界结论，不改代码
agri.sh build "<目标>"     # 只实现，跑定向测试，不复核
agri.sh review             # 只复核，当前工作区
```

三者可以单独跑，也可以由人决定是否串起来。这样一次 JSON 传输错误只影响一个节点，不用整条链重来。`agri.sh develop` 保留为三者的薄封装，但不再默认使用。

**A2. R1 从 5 个 lens 合成 1 个 reviewer**

5 个 lens（scope / ledger / sync / lifecycle / claims）各起一个模型调用。实际这次跑下来，大多数改动只命中 scope + claims 两个，ledger/sync/lifecycle 常驻空转。

改成一个 reviewer，任务清单里把当前改动按类别分组（“账本相关”“同步相关”等），让它一次看完。policy 文件保留，作为 reviewer 的检查清单，而不是各自起节点。

预期：R1 模型调用从 5 次降到 1 次，单次复核时间从 5-10 分钟降到 2-3 分钟。

**A3. 默认关闭 R2，显式开启**

R2（IDE 编译/冒烟）这次每次 candidate 都跑 37 个场景，4 分钟，但它只在改了 `miniprogram/` 时才有意义。改成：

- `agri.sh review` 默认 `--ide off`
- 改了 `miniprogram/` 且人明确要求时，`agri.sh candidate` 单独跑
- 保留“改了 UI 必须人工核图”的硬门

**A4. 去掉 repair 自动循环**

当前 review 不通过会自动进 repair，再跑第二轮 review。这次 `0e23ac50` 的 repair 花了 11 分钟，第二轮又 15 分钟，最后结论和第一轮差不多。

改成：review 不通过就停，报告 findings，由人决定是修了再 review，还是直接接受。去掉自动 repair，也去掉 `review2` 和 `head-guard-2`。要保留“修了再审”的能力，由人手动再跑一次 `agri.sh review` 即可。

**A5. 静态门禁和模型复核解耦**

当前 R0 失败就不起 lens，但 R0 本身是全量 `node --test`（这次 1421 项，约 20 秒）。小改动跑全量不划算。

改成：R0 按 `regression-config.js` 的 `staticGuards` 选测（这个能力已有），全量留给 candidate。

### 阶段 B：简化状态机（3-5 天）

**B1. 台账从“文件 × lens”改成“文件”**

当前台账 key 是 `<lens>|<path>`，5 个 lens 各存一份。A2 合成单 reviewer 后，台账改成 `<path>` 即可，一条记录存该文件的所有 findings。

**B2. 游离发现从“持久状态机”改成“report 里的一个 section”**

当前游离发现要跨候选保留、稳定 ID、`keep/resolved/invalid` 显式裁决、`forget` 清除。这套机制保护的是“真发现因为候选变了而丢失”。

改成：review report 里固定一个 `loose_findings` section，下次 review 把上一份 report 的这个 section 原样喂给 reviewer，要求它逐条回应“仍成立 / 已解决 / 不成立”。不再写进台账，不再有跨候选状态，不再需要 `forget`。

这样“真发现不丢”保住了，“状态机”没了。

**B3. 去掉 `focus_more` / `recheck` / `rebuttal` 三个输入**

A4 去掉 repair 后，这三个输入就没有来源了。`focus` 保留（develop 传 builder 的 changed_files），其他删掉。

**B4. `lib.ts` 拆文件**

1001 行按职责拆：

- `head-guard.ts`：HEAD 基线（已有）
- `select.ts`：改动集 + 分类 + 台账（现 `buildSelection` / `computePending` / `reusedCount`）
- `r2.ts`：R2 分类（现 `classifyIde` / `g2FailedNote` / `r2Work`）
- `settle.ts`：汇总纯函数（现 `settleReview` / `developOutcome`）
- `lib.ts`：只留 `roots` / `git` / `sha256` / `categoryOf` / `lensesFor` 这些真正的公共函数

目标：单文件不超过 300 行。

### 阶段 C：降低自举成本（看情况）

**C1. Archon 引擎补丁推上游，或者放弃自 pin**

当前 `.agri/archon` 是 fork 的本地分支，pin 在 `archon.env`。补丁只有 79 行（`codex.sandbox` 字段），值得提 PR 给上游。合了之后就不需要自己 pin。

如果上游不合，考虑退回用轻量脚本直接调 Claude/Codex SDK，不再依赖 Archon。但这是大改，放最后。

**C2. 沙箱探针保留，但降低频率**

`agri.sh probe-sandbox` 是这次最有价值的验证之一（抓到了 `denyRead` 失效）。但它不需要每次跑。改成：

- 引擎换 pin 时必须跑一次
- `.archon/workflows/agri/**` 里 sandbox 配置变了必须跑一次
- 其他时候不跑

用 `regression-config.js` 的 `staticGuards` 挂上这个条件。

**C3. 夹具脚本和豁免规则保留**

`sandbox-probe-fixture.sh` 的 commit 豁免是合理的：它只在 `/tmp` 假仓库里提交假标记，不碰真实项目。这条规则和实现都要留着，并在 `agri-factory.test.js` 里继续守着。

## 四、预期收益

| 指标 | 现状 | 阶段 A 后 | 阶段 B 后 |
| --- | --- | --- | --- |
| 一次 develop 模型调用 | 10+ 次 | 3-4 次 | 2-3 次 |
| 一次 develop 时长 | 10-39 分钟 | 3-8 分钟 | 2-5 分钟 |
| 一次 develop 花费 | $1.3-12.8 | $0.5-2 | $0.3-1 |
| `lib.ts` 行数 | 1001 | 1001 | < 300（拆成 5 个文件） |
| workflow 数 | 5 | 5（plan/build/review/candidate/probe） | 5 |
| 失败后重来成本 | 整条链 | 单节点 | 单节点 |

## 五、不做什么

- **不砍 R0 机械门禁**：它是唯一确定性的部分，20 秒跑 1421 项测试，性价比最高。
- **不砍 R2 真实编译**：它是唯一能发现 WXML/WXSS 编译问题的地方，这次 37 个场景全过就是它跑的。
- **不砍沙箱探针**：它抓到了真问题。
- **不砍人工核图硬门**：UI 改动必须有人看过。
- **不重新设计 Archon**：它是引擎，不是这次要改的东西。

## 六、执行顺序

1. 先做 A3（R2 默认关）和 A4（去 repair）：改动最小，收益最直接。
2. 再做 A1（拆 develop）和 A2（单 reviewer）：需要改 workflow 和 prompt。
3. 最后做 B1-B4（状态机简化）：依赖 A2 的单 reviewer 落地。
4. C1-C3 看上游反馈和实际需要。

每一步做完跑一次 `agri.sh review`，结果记在本文档的“迭代记录”里，不另开文档。

## 七、迭代记录

### 2026-11-28：方案建立

- 基于本次 6 次真实 run 的数据建立了成本基线。
- 尚未执行任何精简改动。

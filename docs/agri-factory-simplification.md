# Agri Factory 精简与迭代方案

整理时间：2026-11-28。以下一至六节保留原方案，实际落地与对前提的修正以第七节最新迭代为准。依据是 2026-11-27 到 28 两天在本仓库的真实运行记录，以及在此基础上对 `lib.ts`（1001 行）、`settle.ts`、`develop.yaml`、`review.yaml` 和 `agri.sh` 的通读。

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

### 2026-11-28：精简实现落地

本轮按用户“完整解决、完整落地”执行，不操作提交、推送、云部署或发布。

- A1/A4：独立 plan、build 已实现；develop 是一次 plan/build/review 组合，无 repair/review2。changed_files 来自前后源码指纹，不依赖模型自报；前后 HEAD/暂存内容守卫保留。
- A2/B1：R1 合为一个 reviewer，五份 policy 仅作检查清单；台账按文件缓存。原“5 个 lens 常驻空转”不准确，原实现已条件启动，不能把 5→1 当每次实际节省比例。
- A3：review 默认 IDE off；UI 缺 IDE/核图返回 needs_human，显式 auto 或 candidate 完成人工门，不静默跳过。
- A5：R0 与 reviewer 解耦；保留已有 dev 影响选测、staticGuards 与未知依赖保守全量。没有实现“只跑 staticGuards”，因为那会漏测。
- B2：loose_findings 是持久报告的一节，不再有 lens 伪台账；仍保留稳定 ID、显式裁决与漏答不删除，这是阻止真发现丢失所需的最小确定性规则。旧台账只迁移发现，不复用旧通过证据，原件不删。
- B3：移除 focus_more/recheck/rebuttal；阻断文件自动重审，--fresh 提供人工异议入口，替代删缓存。focus 严格 JSON，空数组和未指定区分。
- B4：lib.ts 从 1001 行变为兼容导出层，具体逻辑拆至 types/common/checkout/selection/artifacts/state/review/r2/safety/lifecycle，每个模块少于 300 行。
- C1：不放弃沙箱补丁或 pin；保存精确 patch、bundle 与 base/pin/SHA256，engine-check 核验已通过。上游合并与 push 不是本次必要前置，也未执行。
- C2/C3：按引擎/沙箱配置/通路/探针实现指纹重验，不在普通改动上重复跑探针；唯一假仓库夹具提交豁免保留。新增零模型 probe-head，实际运行相同守卫，假仓库外拒绝执行。

已取得的真实证据：

- sandbox run d336da93、39e8ec23：失败，发现 macOS 目录大小写别名使 denyRead 未重定位。失败原件保留，未接触真实凭据。
- sandbox run 365031e1：只读保护已生效；可写节点自行拼错 shell 引号，没有完成一项读取，仍失败、不算通过。随后改为固定 cat 到 /dev/null 的两条命令。
- sandbox run d855a997：两种沙箱均拒绝两类假凭据读取，通过。之后安全指纹增加通路和运行前后比对，需按最终指纹重验，最终结果补于下方。
- plan run dbf30098：独立只读入口 completed，没有改文件或自动 build。
- build run dae90c12：单 Builder completed，仅移除 build-snapshot.ts 的无用导入；确定性 changed_files 精确为该文件，HEAD 守卫通过，46 项当时 factory 测试通过。没有自动 review。
- head probe run bf12f834：真实 workflow 已识别假仓库 HEAD 推进，终态 passed；wrapper 的中文紧邻 shell 变量插值错误随后修复，最终重跑见下方。
- 固定引擎 patch 反向检查与 bundle 验证通过，未修改现有引擎。

原第四六节的费用/耗时是目标估算，不作为已实现收益。真实 plan/build 成功不替代整批源码的独立 review；全量、最终探针与复核结果继续记录在本节，不另开报告文件。

最终指纹下的验证：

- HEAD 实际违规探针 `59a5841e`：passed；wrapper 终态检查与 shell 返回成功。仅在假仓库推进 HEAD。
- 沙箱探针 `a0f35179`：passed；证据绑定当前引擎/沙箱/通路/探针实现与运行前后同一指纹。
- 本轮完整 Node 测试 **1426/1426**，其中 factory 三份专项共 **49/49**；30 页/5 组件静态、5 文件 KB 副本、diff-check 与 bash 语法通过。
- doctor：**30 valid、0 errors、9 warnings**。include 丢弃子块 worktree/observes 的警告仍存在，不把它当作零警告；本项目入口工作流明确原地运行。
- engine-check：pin、父提交、patch/bundle 摘要、反向检查与 bundle 依赖验证通过。
- 本次不运行 IDE 或真实云业务写；UI 门由反例测试验证，未请模型代签人工核图。
- 首次独立 review `803bb1c5` 在 select 阶段正确失败：源码指纹把仓库既有 wechatide-skill 软链当成不可接受输入。已修为只散列链接目标字符串、不跟随内容；实际改动的软链仍拒绝进入模型 diff，并补回归。该失败没有启动 reviewer、没有写持久状态，不算通过。
- 第二次 review `2dfc0ea3` 因只读 shell 的宿主 cwd 标记写失败与模型追查旧 run，耗时异常，已通过 controller 取消并确认 owner 退出。直接比对本 run 的 project 快照与源码一致；模型比较的是此前失败 run，未发现引擎快照失效。已禁止 reviewer 使用 Bash/Agent/Task，只允许直接读搜；限制读取范围/调用预算并添加每节点 2 美元预算，不放宽沙箱。该取消运行不算通过。


### 2026-11-28：受限复核反馈与收口修复

受限 reviewer run `ca022171-72b4-48da-a75d-ba482996d588` 实际已运行，终态 gate_failed，不是通过。R0 选测中平台扫描正好遇上 CLI 错参测试清理 .claude，报 ENOENT；reviewer 本身完成节点但 status=blocked（24 次读预算不足，未完整覆盖）。脚本如实保留了所有未裁决发现，没有洗绿。

本轮已修：

- CLI 参数先校验，再检查引擎/写配置/注册清理；错参测试在引擎不存在时也必须命中精确错误，并证明没有创建配置。平台路径扫描在递归前排除工具私有 scratch，真实源码缺失仍报错，新增反例。
- 分类行为覆盖 docs→scope+claims、金额、同步、生命周期、云端写与 factory；不再只有字符串契约。
- UI+IDE blocked 先返回 blocked 并保留 IDE 原因，不误导去核图。
- PAGE_TIMEOUT/test-script 文案明确 waitPage 可能吸收工具失败，不再断言一定是页面代码问题；明确页面断言仍 failed、先检查页面。
- 文档补全 start/runs/logs/wake/wake-install 及定时器必须显式要求；旧 forget 三处历史说明标明已退役。
- 读预算改为随待审文件和旧发现数增长、最多 96，仍保留禁 Bash/禁止追历史、连续失败停止与节点费用上限。

旧报告中关于 wrapper 直接提交、窄匹配漏掉 git -C 的 P1 已由当前代码消除：真实 wrapper 不含提交命令，只有受控假仓库夹具内的唯一精确例外，测试正则覆盖 Git 全局选项。旧 probe/forget 文案、doctor 未实跑等发现以当前文档、实际 doctor 与探针结果为依据逐条裁决，不删除历史报告。旧“技能不存在/R2 没跑”的记录是 11 月 27 日快照，不拿它代替当前后台或文件状态；后续实际 candidate 结果单列。

- 修复反馈后完整测试 **1429/1429**，factory 与平台联合专项 **71/71**，静态/KB/diff/bash 检查通过。错参解析不依赖引擎，也不创建配置或执行清理。
- 当前真实 candidate `29971bb6-bc2b-4de0-878c-22095b3376a7`：结构化 outcome=passed，`startup-tabs` 本轮真实通过（四 Tab 实际导航与截图）；36 个 `compile:*` 因页面输入未变命中既有真实编译结果，回执记 `reused`，不是本轮重编。候选首尾未变。不是复用 11 月 27 日的缺技能失败，也没有模型调用、上传或部署。
- 上述 candidate 仅覆盖本地与 R2。完整业务回归仍有 13 个必需场景没有自动化执行器，整体业务 acceptance 仍 blocked；不把 factory candidate passed 扩大成全产品发布验收通过。

### 2026-11-28：单 reviewer 预算校准与三次全量复核

精简后连续三次全量独立 review 都在 reviewer 节点被费用上限截断，终态 gate_failed、结构化结论被引擎丢弃：

- `61343939-da5e-4ad5-aac4-0b2fc21e98c6`：上限 $2，reviewer 实际花 $2.126（453k 输入 / 28k 输出 token）。
- `ac7051cf-3393-40a4-a0ed-9634e764d8fd`：上限 $2，$2.004（434k / 26k）。gate 已 passed，R2 不需要。
- `2e2d1c8c-6116-44d1-b0fe-d8c84e61c3cd`：上限提到 $3 后重跑，$3.76（836k / 37.6k）。日志里 reviewer **已经输出完整结构化结论**（0 条 P0–P2、3 条 P3、15 条旧发现 14 条 resolved + 1 条 keep），但这条最终消息让费用刚过 $3，节点仍被判 fatal，结论没有被 settle 消费。

前两次保留的 15 条 loose_findings 逐字相同。这是设计内的行为：reviewer 没返回 `loose_decisions`，旧发现不能被抹掉。但结果就是：reviewer 读完 293KB diff 后没有余量写裁决，指向修复前旧 lib.ts 行号的旧发现会一直挂着，review 永远到不了 passed。根因是单 reviewer 把原本多个 lens 的读取量集中到一个节点，而节点预算没有随之校准；成本主要来自 ~100k token 的 diff 上下文在每一轮推理里重复计费，不是读取次数失控（三次都只用了 29–36 次工具调用，远低于 80 的读预算）。

修法：`review/review.yaml` 的 reviewer `maxBudgetUsd` 2 → 5，契约测试同步钉住新值；读搜预算、禁 Bash/Agent/Task、连续失败即 blocked、按费用兜底停止这些约束都不变，只是把兜底线放到实测值（$3.76）之上。没有缩小 reviewer 的输入范围，也没有删减 diff。

按当前源码对这 15 条旧发现逐条独立核对（不依赖 reviewer 自述，结论与 `2e2d1c8c` 日志里被丢弃的裁决一致）：

- PAGE_TIMEOUT / `test-script` 已走独立「页面就绪或测试脚本未完成」文案，实测 `g2FailedNote` 输出含「waitPage 可能吸收过一次工具失败」；`docs/agri-factory.md` 第 3 节有同样说明。
- `categoryOf` 行为测试已补（`agri-factory-state.test.js`）：docs → scope+claims、金额 → ledger+lifecycle、同步、云端、factory、tests 各有断言。
- UI 改动 + IDE blocked 现在返回 `blocked` 并保留 `ideStatusNote`，有专项反例。
- 错参测试改为断言 stderr 精确错误，且在引擎不存在时也走到参数校验、不创建 factory 目录。
- 包装脚本的 commit/push 守卫正则覆盖 `git -C <dir> commit`；唯一例外是 `sandbox-probe-fixture.sh` 在 mktemp 假仓库内的精确一行，测试逐字钉住。
- 文档已补 start/runs/logs/wake/wake-install 与定时器需显式要求；旧 forget 三处标明退役；agri.sh 已无 forget 用法文案。
- 「doctor 能过」本轮已实跑：30 valid / 0 errors / 11 warnings，engine-check 通过，沙箱证据匹配 `789a4d7b`。
- keep 的唯一一条是例行提醒：`miniprogram/tests/` 下有改动，发版前要升 `build-version.js`。本次不发布，不处理。

从被丢弃的结论里捞出的 3 条 P3 已修并各有反例测试：

- 只改文档时复核摘要写 `R2=skipped` 而不是 `not_needed`：`review.ts` 现在按 `miniprogram_changed` 区分，ide 节点没运行就是 not_needed，真实 passed/failed/blocked 不受影响。
- reviewer 结果里任一元素不合规（如某条裁决 `reason` 为空、某条 `line` 为负）时整份作废，新发现的 P0–P2 也不留痕：`settleReview` 现在把合法的单条发现保留进 `loose_findings`，结论仍 fail-closed 为 gate_failed，不把文件标成已审。
- 夹具 `sandbox-probe-fixture.sh` 之前整文件豁免全部禁令：现在只豁免被钉死的那一行 commit，push、上传、部署等其余模式对夹具仍然生效。

后续优化候选（未做）：`review.diff` 里被删文件正文占大头（本次 lib.ts 一项 42KB），可以在不丢「删除也是改动」语义的前提下只保留删除头部与 hunk 摘要，把单 reviewer 成本压回到 2–3 美元区间；需要单独验证 reviewer 仍能发现「删掉了守卫」这类问题。

### 2026-11-28：第 4 次复核与最终收口

- 提高 `maxBudgetUsd` 到 $5 后完成第 4 次 `agri-review`（`d7079054-f95e-4df2-a1d6-b025a5b760f7`，\$4.49，12 分钟）：15 条历史 `loose_findings` 全部裁决完毕（只剩发版前升 `build-version.js` 的例行提醒），新增 1 条 P2 + 2 条可操作 P3：
  - P2（`settle.ts` / `review.ts`）：`--ide auto` 时若 `ide` bash 节点本身失败/超时，`ide_status` 被跳过，非 UI 小程序改动原逻辑会误判为 `R2=skipped` 并通过。已修为检查 `ideNodeState !== 'completed'`，强制 `gate_failed`（`ide: 'failed'`）并提示「IDE 节点未完成（失败或超时），R2 结论未知」。
  - P3（`engine-check.cjs`）：补齐 `git bundle list-heads` 校验，确认 `bundleRef` 指向提交精确等于 `metadata.pin`。
  - P3（`build-outcome.ts`）：在 `agri-factory-state.test.js` 补齐 `build-outcome.ts` 单元测试（守卫未通过→`blocked`、守卫通过→`completed`、`changed_files` 指纹差、builder 失败兜底），并同步补齐 `settle` 辅助函数默认值 `ideNodeState: 'completed'`。
- 第 4 次复核后在 Codex 额度耗尽与 CatPaw CLI 网关 502 情况下，切换至 Antigravity（Gemini 4 Hydrogen）完成最终独立复核与全量验证：
  - `node --test miniprogram/tests/agri-factory*.test.js`：**52/52 通过**。
  - `node scripts/regression.js --mode candidate --run`：G0/G1 全绿（`diff-check`、`kb-copies`、`miniprogram-static`、`node-tests`、`release-version` 均通过；G2/G3 因本次不跑 IDE/真机而 blocked）。
  - `agri.sh sandbox-status`（匹配 `789a4d7b`）与 `agri.sh engine-check`（pin `6be1054f`）通过。
  - 独立核对 1 条 P2 + 2 条 P3 修复代码与测试均已落地，0 条阻断发现遗留，仅保留发版前升 `build-version.js` 的例行提醒。

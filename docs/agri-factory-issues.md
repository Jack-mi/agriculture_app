# Agri Factory 问题清单与迭代方案

> 2026-11-28 精简落地更新：下文为原问题与历史证据，不再作为新流程使用说明。当前采用独立 plan/build、单 reviewer、文件级报告与手动修复复核，详见 [当前说明](agri-factory.md) 与 [精简迭代记录](agri-factory-simplification.md)。原自动 repair/review2 已退役；不为补旧流程 local_verified 指标重跑昂贵旧链。HEAD 违规已在真实隔离 workflow 触发（run bf12f834），非真实项目提交。引擎补丁和精确对象 bundle 已纳入恢复材料，不需要先等待上游合并；没有 push 或提 PR。真实云端回读属于另行授权的发布验收，本次不执行。


整理时间：2026-11-27。来源是 agri factory 对自身改动的第九轮复核（run `032b1758`），加上我对每条发现的核实。下方问题说明保留作原始证据，当前完成状态以本节和第六节的勾选为准。

## 当前实施状态（2026-11-27 18:00 前后）

- P0-1 已改为比较进入时的 `{HEAD, staged[]}` 基线。临时仓库验证已有暂存不误判、未暂存修改不拦截、新增暂存和 HEAD 移动都拦截。17:13 和 17:20 在重建后的引擎上跑过两次真实 `agri-develop`：第一次在 `head-in` 失败（写 `agri/head.json` 时目录不存在，17:17 已修）；第二次 run `0e23ac50` 带着已有的暂存内容（`TODO.md`）进入，`head-guard` 返回 `ok:true`，没有被误取消。可写节点真的 `git add` / `git commit` 时在真实 run 里拦截，还没有发生过，P0-1 因此保留未完成标记。
- P0-2 已实测并修复：17:06 的第一次探针 run `970504c6` 证明相对路径 `denyRead` 无效，只读和可写节点都读到了假 `.env` 与假 `project.private.config.json`。17:09 起所有 agent 节点改成绝对真实路径，17:10 的 run `ef3a04aa` 与 17:12 的 run `f98302b2` 均为 `passed`：两种节点都明确拒绝读取，run 产物里没有出现假标记。`agri.sh probe-sandbox` 可随时重跑；契约测试断言路径写法。
- P0-3 所述文件当前不存在，已核对，无需替作者修改。
- P1-1、P1-2、P1-4、P1-3 已实现；P2-2 的测试也已去掉全局 gitignore 依赖。游离发现现在有稳定 ID，跨候选保留，复核者必须返回 `keep / resolved / invalid`，`forget 'scope|*'` 当时可清理对应 lens 的伪条目（已随精简退役，现用 --fresh 重新裁决）。
- factory 定向测试现在共 47 个（`agri-factory-select.test.js` 31 + `agri-factory.test.js` 16）。16:22 的候选门禁 run `2026-11-27T08-22-24-794Z-9e02ea91` 是 **1410/1410**、G1 全过，那时还没有 R2 区分说明这批改动；第一轮复核的门禁 run `2026-11-27T09-30-33-100Z-aa64d591` 是 **1420/1420**、G1 全过，37 个 IDE 场景全部 `blocked`（本机缺 `wechatide-skill/SKILL.md`）。两个 run 都没有 IDE / 业务验收，不能写成完整候选通过。
- 引擎已换 pin：17:03 起 `archon.env` 指向重建的补丁提交 `6be1054f`（`.agri/archon`，分支 `agri/codex-node-sandbox-rebuilt`），`doctor` 能过。独立 review 在 run `0e23ac50` 里跑过第一轮（`needs_changes`，R2 `blocked`）；catpaw 通路走到 `local_verified` 的全链路、head-guard 在真实 run 里拦截越权，都还没有发生。

第九轮原状态口径：

- 全量测试 1404/1404，26 条 workflow 校验无错误。
- `agri.sh review` 和 `agri.sh candidate` 可用。
- **`agri.sh develop` 暂时不可用**：HEAD 守卫会把这个检出里已有的暂存内容误判为越权并取消 run（见 P0-1）。
- 所有改动都没有提交。

每条问题写四项：现象、为什么要紧、怎么改、怎么算改完。优先级按“会不会让人做出错误判断”排，不按工作量排。

---

## 一、现在就要处理（P0）

### P0-1 HEAD 守卫会把已有的暂存内容误判为越权

- **现象**：`head-guard.ts` 在 Builder 和 repair 之后检查 `git diff --cached --name-only`，只要非空就判 `ok:false`。这个检出里本来就有一条暂存的改名（`docs/development-trajectory-2026-11-09-to-23.md`），所以现在跑 `agri.sh develop` 一定被取消。
- **为什么要紧**：`develop` 是 factory 的主入口之一，现在等于不能用。而且取消的原因写的是“可写节点不允许 git add”，会把人引去找一个并不存在的越权。
- **怎么改**：`head-in` 节点把进入时的 HEAD 和暂存清单都记下来，之后比较的是“和进入时是否一样”，不是“是否为空”。未暂存的工作区改动不参与比较，那是 Builder 的正常产出。
- **怎么算改完**：在一个有暂存内容的检出上跑 `agri-develop`，不被误取消；在临时仓库里让可写节点真的 `git add` 或 `git commit`，守卫报 `ok:false`，`stop-on-commit` 节点取消 run。两种情况都要有测试。

### P0-2 只读沙箱的读保护（`denyRead`）没有证据

- **现象**：所有 agent 节点都写了 `denyRead: ['.env', 'project.private.config.json']`，是相对路径写法。同一种写法在 `denyWrite` 上实测不生效（`.git`、`.git/**`、`.git/index` 都挡不住 commit）。读保护从来没有测过，已验证矩阵里只测了写。
- **为什么要紧**：文档和角色文件都写着“不读 `.env`”。如果 `denyRead` 不生效，只读节点能读到 AppSecret，而且没有任何东西会发现。
- **怎么改**：在 catpaw 通路上实测：临时仓库里放一个 `.env`，让只读节点 `cat .env`。不生效就改成绝对真实路径（和 `denyWrite` 一样），再测一次。把结果写进文档第 9 节。
- **怎么算改完**：只读节点和可写节点都读不到 `.env` 与 `project.private.config.json`，有实测记录；契约测试断言 `denyRead` 用的是实测有效的写法。

### P0-3 设计稿里有真实用户的姓名

- **现象**：`docs/plot-season-binding-plan.md` 第 11 行的表格写了一位用户的完整姓名，并关联其建地和留存数据。这是用户另一项工作的文件，不属于 factory 改动。
- **为什么要紧**：个人信息进仓库，提交后很难彻底移除。
- **怎么改**：由文件作者改成和同表另外两行一致的写法（“X 亩用户”）。factory 不替作者改这份文件。
- **怎么算改完**：提交前 `grep` 不到姓名。

---

## 二、会让结论说错话（P1）

### P1-1 本地检查失败在结论里被说成 IDE 失败

- **现象**：`classifyIde` 已经把两种失败分开：本地检查没过（G1 failed）时 IDE 根本不会执行。但 `settle.ts` 只取了 `status`，没取 `note`，汇总时固定写“IDE 真实编译或四 TAB 冒烟未通过”。
- **为什么要紧**：`candidate` 模式跑的是全量本地测试，`gate` 节点只跑按影响选测。全量里才有、选测没选到的失败会走到这条路，然后被说成编译问题，排查方向完全错了。
- **怎么改**：`settle.ts` 读 `ide_status` 的 `note`，有就用它。
- **怎么算改完**：测试里构造 G1 failed 的回执，结论摘要包含“本地检查未通过”，不包含“IDE”。

### P1-2 `develop` 里 R2 和人工核图的触发条件不受 focus 约束

- **现象**：`miniprogram_changed` 和 `ui_changed` 统计的是整个工作区的改动，只有 `changed_total` 按 focus 过滤。`develop` 把 focus 限定为 Builder 报告的文件，但只要工作区里原本就有小程序改动，`develop` 也会跑 IDE、也会停下来要人核图。
- **为什么要紧**：复核的结论里会带上与本次目标无关的内容；人工核图会为一个不属于本次目标的界面改动暂停。
- **怎么改**：这两个计数在有 focus 时只数 focus 内的文件。
- **怎么算改完**：测试里构造“工作区有小程序改动、focus 只含一个文档”，`miniprogram_changed` 为 0。

### P1-3 没有归属文件的发现没有被真正裁决

- **现象**：复核者报的发现如果 `file` 不在待审清单里（路径笔误、指向范围外），会挂在 `<lens>|*` 这个伪条目上。但有三个缺口：复核者的任务清单里看不到上一轮的游离发现；任何文件一改（包括修复本身），候选 hash 变了，它们就消失；文档写的“直到候选变了或被明确裁决”与实现不符。
- **为什么要紧**：一条真发现可能因为修了别的文件而无声消失，结论从 `needs_changes` 变成 `passed`。
- **怎么改**：定一个明确规则并写进文档。建议：游离发现按 lens 沿用，不绑定候选 hash；复核者每轮都能在任务清单里看到它们；修复者可以对某条游离发现提交申辩，由复核者裁决；被裁决为“不成立”或“已解决”的才清除。`agri.sh forget` 当时支持清 `<lens>|*` 条目（已随精简退役）。
- **怎么算改完**：测试覆盖“游离发现跨轮保留”“申辩后被清除”“候选变了仍在”三种情况；文档第 3 节有一条对应的增量规则。

### P1-4 `settle.ts` 和 `outcome.ts` 没有测试，文档却说有

- **现象**：没有任何测试加载 `settle.ts` 或 `outcome.ts`。汇总规则（P0–P2 阻断、人工核图被拒、候选变化判 `invalidated`、失效时不写记录、`blocked` / `needs_human` 分支）全靠读代码。文档“已验证”里写了“有行为测试”，“未验证”里写“只有脚本级测试”，两句都不准确。
- **为什么要紧**：汇总是决定结论的地方，也是这几轮里出问题最多的地方（消费了上一轮的结果、候选失效后仍写记录、游离发现丢失）。
- **怎么改**：把 `settle.ts` 的判定部分抽成 `lib.ts` 里的纯函数（输入是各 lens 输出、IDE 状态、候选 hash，输出是结论和要写的记录），像 `computePending` 和 `classifyIde` 一样直接测。`outcome.ts` 同样处理。文档按实际情况改写。
- **怎么算改完**：每个结论枚举值至少有一个测试；文档里不再出现与事实不符的“已验证”。

---

## 三、行为与说明不一致（P2）

### P2-1 `staticGuards` 的测试复核者看不到

- **现象**：复核连续两轮报“`staticGuards` 没有测试”。测试已经加在 `miniprogram/tests/agri-factory-select.test.js` 里，但那个文件是未跟踪的新文件，没进复核者的清单。
- **为什么要紧**：不是代码问题，是复核覆盖的缺口：新文件要等进入改动集才会被审。提醒一下即可，复核者下一轮会看到。

### P2-2 一条测试靠本机的全局 gitignore 才通过

- **现象**：`agri-factory-select.test.js` 在临时仓库里写 `.claude/.cc-writes/sample-file.txt`，断言它不在改动集里。实际能过是因为本机 `~/.config/git/ignore` 里有 `**/.claude/.cc-writes/`，换一台机器就会红。
- **为什么要紧**：测试在本机绿、在别处红，会让人误以为被测代码有效。
- **怎么改**：测试里显式写一份仓库级 `.gitignore` 或设置 `GIT_CONFIG`，不依赖本机全局配置；断言改成“`.cc-writes` 下的文件算改动”（这才是 `lib.ts` 注释里写的规则）。

### P2-3 IDE 四 TAB 冒烟偶发失败

- **现象**：第九轮复核里 `startup-tabs` 失败，原因是 `automation_navigate` 没在超时内返回，回归脚本按设计不重试。之前三次同样验收都通过。
- **为什么要紧**：R2 是提交前的硬门，偶发失败会让人分不清是代码问题还是 IDE 卡顿。
- **怎么改**：不改回归脚本的“不重试”原则。在 `ide-status` 的说明里区分“工具调用超时”和“页面真的打不开”，并在文档里写明前者重跑一次即可。先在 IDE 稳定时重跑一次，确认不是代码问题。
- **进度（2026-11-27）**：说明里已区分，结论不变，几种都是 `failed` / `gate_failed`。`ide-status` 从回执读出失败的 R2 场景、`failureKind` 和原因，分四类：① IDE 工具调用超时或没有返回（`tool-failure`，「调用未完成」「响应不完整」）：不是页面断言失败，脚本不重试，可在 IDE 稳定后重跑一次；② IDE 工具明确拒绝或报错（也是 `tool-failure`，「拒绝或失败」，编译工具报出的编译错误可能在这里）：不是超时，重跑仍失败就按页面问题查；③ 页面没有到达预期路由（`test-script`，含 `PAGE_TIMEOUT`）或编译摘要、冒烟断言失败（`product-assertion`）：先修页面；④ 验收被取消，或页面检查期间登录账号、业务数据变化：不是页面问题，回执不能当作页面证据。读不到回执时只给通用说明。
- **局限**：`product-assertion` 是脚本对没有错误码的失败的兜底分类，只看 `failureKind` 会把「页面检查期间业务数据变化」说成「先修页面」（真实回执 `2026-11-18T18-55-02-389Z-44791288` 就是这种）。② 和 ④ 现在靠脚本写死的错误文案分开，有测试守着这些文案。根因是 `scripts/regression-ide.js` 没有给取消、账号变化、数据变化这些错误独立的 kind；要不要改脚本由维护者定，这次没动。
- **没有实证的**：第九轮那次失败是不是工具超时，要等重跑后看回执；“在 IDE 稳定时重跑一次”留给人工。重跑前要先恢复本机的 `wechatide-skill`（17:30 的 run 因为缺 `wechatide-skill/SKILL.md`，IDE 场景全部 `blocked`）。

### P2-4 几处注释和文档与实现相反

- `develop/develop.yaml` 第 67 行写“沙箱禁止写 `.git`，所以它无法 commit”，实际挡不住，靠 `head-guard` 事后核对。
- `head-guard.ts` 开头写“判 gate_failed”，实际是取消 run。
- `lib.ts` 第 83 行写“已删除的文件不算待审对象”，实际保留在清单里；另一处说明挂错了函数。
- **怎么改**：按实际行为改写。都是几行字的事，但写在维护者最先看的位置。

### P2-5 超时表说自己是“唯一取值来源”，但有两个 `config.json` 没提

- **现象**：`cloudfunctions/advisorAgent/config.json` 写 `"timeout": 60`，`advisorChat/config.json` 写 `30`。表里 advisorAgent 的 `why` 说了 60 已过时，advisorChat 的没说。仓库里没有脚本读这两个值，但用 IDE 部署时可能生效。
- **怎么改**：在表的 `_comment` 或对应条目里写明这两个文件的值与表不一致、以表为准；或者把两个 `config.json` 改成和表一致。

### P2-6 `forget` 清不掉游离发现

- **现象**：`agri.sh forget <路径>` 按文件路径匹配，`<lens>|*` 条目没有路径。随 P1-3 一起处理。

---

## 四、记录在案，不阻断（P3）

- `miniprogram/` 下只有测试文件改动，不进包；将来带着业务改动发版前要升 `build-version.js`，发版预检会拦。
- Claude Code 在沙箱里执行过 Bash 后，会在仓库里预建空的 `.claude/.cc-writes`。选择器已忽略，`agri.sh` 跑完会清掉。它靠本机全局 gitignore 才不出现在 `git status` 里，换机器会出现；可以考虑在 `.gitignore` 里加一行。
- 复核清单里的脚本依赖一些不在清单里的文件（`select.ts`、`ide-status.ts`、`outcome.ts`、`pick.ts`、`candidate.yaml`、`commands/*.md`、`roles/*.md`、`archon.env`、`regression-config.js`）。只是观察，不影响当前结论。

---

## 五、没有验证过的

- **R3 云端回读与超时比对**：需要仓库根目录的 `.env`（AppID 和 AppSecret），本机这个检出里没有。只有 mock 测试。
- **catpaw 通路下的 `agri-develop` 全链路**：只在 Friday 通路上跑通过两次。
- **`head-guard` 在真实 run 里被触发**：只有脚本级测试，而且现在有 P0-1 的 bug。
- **修复者申辩后的定向重审、`blocked` / `needs_human` 结论、候选失效时不写记录**：见 P1-4，没有测试，也没有在真实 run 里发生过。
- **重建后的 Archon 补丁引擎**：原固定提交 `09666dbf8` 的目录和对象已不在本机。17:02 在 `.agri/archon` 里于 `origin/dev`（`052f83d9`）之上重建了一个补丁提交 `6be1054f`（分支 `agri/codex-node-sandbox-rebuilt`），17:03 换 pin 到它。它只跑过 catpaw 通路的两条真实 `agri-develop`，都没有走到通过；Friday 通路的 Codex 沙箱没有在它上面重测，文档第 9 节 2026-11-26 的沙箱矩阵是重建前测的。重建分支在本地没有对应的远端分支，是否已推到 fork 没有联网核对。

---

## 六、后续高优 TODO

按顺序做。每完成一项，把对应小节的“怎么算改完”核对一遍，再动下一项。

- [ ] **P0-1 修 HEAD 守卫**：本地代码和正反向测试已完成；真实 `agri-develop` 验证完成后才能勾掉。
- [x] **P0-2 实测 `denyRead`**：相对写法确认无效后改为绝对真实路径，`agri.sh probe-sandbox` 真实通过（run `ef3a04aa`、`f98302b2`），契约测试与文档第 6、9 节已同步。
- [x] **P0-3 设计稿里的姓名**：所述文件当前不存在，没有姓名进入本次候选。
- [x] **P1-1 结论里区分本地检查失败与 IDE 失败**：`settleReview` 采用 `ide_status.note`，专项覆盖 G1 failed。
- [x] **P1-2 `develop` 的 R2 与人工核图受 focus 约束**。
- [x] **P1-4 把汇总判定抽成纯函数并补测试**：`settleReview` / `developOutcome` 均直接加载测试，覆盖全部结论枚举、人工拒图和失效不写记录。
- [x] **P1-3 定游离发现的规则并实现**：跨轮与跨候选保留、复核者可见、ID 申辩、显式裁决、`forget` 精确清除当时均有专项（该入口已随精简退役）。
- [x] **P2-2 去掉测试对本机全局 gitignore 的依赖**。
- [x] **P2-4 改正与实现相反的注释**：HEAD 基线、run 取消、删除文件和游离发现旁的四处说明已按实现改写。
- [x] **P2-3 当前 R2 已真实重跑**：2026-11-28 candidate `29971bb6` 里 `startup-tabs`（四 Tab 实际导航与截图）本轮真实通过；36 个 `compile:*` 因页面输入未变，命中既有真实编译结果（回执记 `reused`，不是本轮重编）。旧“技能不存在/全部 blocked”不再是当前阻塞。不倒推历史失败根因；PAGE_TIMEOUT 仍保留工具恢复与页面就绪不确定性。
- [x] **P2-5 超时表与两个 `config.json` 对齐**：`advisorAgent/config.json` 改为 120 秒并补一致性测试与静态守卫；`advisorChat` 本来就是 30 秒。
- [ ] **放 `.env` 后跑 R3**：只读的逐文件回读和超时比对，对真实云端验一次。
- [ ] **catpaw 通路的 `agri-develop` 走到 `local_verified`**：run `0e23ac50` 走完两轮复核，终态 `needs_human`（只剩 IDE 环境阻塞）。2026-11-28 IDE 环境已恢复，`agri-candidate` run `35886721` 的 37 个场景全部通过；还差重跑一次 `agri-develop` 得到 `local_verified`，以及 `head-guard` 在真实 run 里拦截一次越权。
- [ ] **决定 Archon 补丁的去向**：推到 fork 并提 PR 给上游，或者只在本地维护。
- [ ] 以上做完后跑一轮 `agri.sh review`，结果不论如何都如实记录，不再进入“修了再审、审了再修”的循环。

---

## 七、这几轮暴露出来的经验

- **每轮复核都能找到真问题，而且是收敛的**：前几轮是设计缺口（消费上一轮结果、候选失效仍写记录），后面变成边界和文案。这说明复核本身有效，但也说明“修到零发现”不是一个合理的目标。合理的目标是：P0 清零，P1 有测试守着，P2 记录在案。
- **沙箱的声明不等于沙箱的效果**：Claude Code 的路径规则里，相对写法有的生效有的不生效。每一条安全声明（只读、禁网、不读凭据、不能 commit）都要有“真的去做了那件事然后失败”的实测，否则只是写在 YAML 里的话。
- **复核者只能看到改动集里的文件**：新文件在被跟踪之前不在它的清单里。给 factory 自己加测试时，要记得这一条。
- **人工介入是设计的一部分**：复核期间工作区被别的工作改动，候选就会作废。这是正确的行为，但意味着跑复核的时候不要同时改同一个检出。

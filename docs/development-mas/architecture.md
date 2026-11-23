# Agriculture Development MAS 架构

## 1. 目标与边界

目标：让 debug、开发和迭代在 Codex 与 OpenCode 中使用同一份角色、权限、状态和证据协议，同时复用 Agriculture 已有回归与发版资产。

包含：只读诊断、限定范围实现、独立验收、最多一轮修复、可恢复运行记录、人工暂停、候选失效检测。

不包含：自动部署、上传、提审、生产发布、真实用户写操作、手机自动操作、长期常驻 Agent、多写入者并发、替代产品内农事参谋 MAS。

## 2. 为什么不是“多开几个 Agent”

两周轨迹证明单 Agent 已经能写大量代码，32 个子会话也证明按任务派工可行。缺口是共享状态与权威边界：

- 子 Agent 的回答不等于命令执行结果。
- 测试通过不等于原生/云端/平台通过。
- 模型协调器不能自行增加工具、预算、写入范围或发布权限。
- 多 Agent 并发不能共享一个微信 IDE、真实账号或发布任务。

因此第一版采用固定、可审计的 bounded worker workflow。只有未来评测证明单一调查经常漏掉竞争性根因，才增加只读假设分支；不直接上 adaptive team portfolio。

## 3. 角色

| 角色 | 上下文 | 权限 | 必须返回 | 禁止 |
| --- | --- | --- | --- | --- |
| Harness | 非模型状态机 | 创建私有运行记录、调用 SDK、执行本地门禁 | 状态、候选、证据索引、下一动作 | 部署、上传、发布、替人确认 |
| Investigator | 目标、必要文件、失败边界 | `read-only`，无网络 | 首个失真边界、证据、最小修复建议 | 改文件、泛读全仓、直接宣布根因 |
| Builder | Investigator 结论与限定范围 | `workspace-write`，无网络 | 变更文件、测试、未完成边界 | 提交、部署、上传、扩大范围 |
| Verifier | 当前 diff、证据、测试摘要；新会话 | `read-only`，无网络 | 分级 findings、证据判断、覆盖缺口 | 修改代码、沿用 Builder 结论代替检查 |
| Release Skill | 另行明确调用 | 按现有 release 流程 | 上传/审核/线上各自回执 | 由 Runner 隐式触发 |

Harness 是确定性控制面，不再增加一个“总管模型”投票。这样 Codex SDK 与 OpenCode 调用的是同一套状态转换，而不是各自解释一套团队协作话术。

## 4. 标准流程

### Debug

```text
用户症状/失败证据
  -> Investigator 只读定界
  -> Verifier 独立复核诊断
  -> diagnosed | awaiting_human | blocked | failed
```

Debug 默认不修代码。若后续要修，使用同一个 run 进入 develop 或新建 develop run，并保留诊断引用。

### Develop / Iterate

```text
目标与范围
  -> Investigator 读取影响与既有证据
  -> Builder 唯一写入者
  -> 候选 hash 重算
  -> regression.js --mode dev --run 本地机械门禁
  -> Verifier 新会话只读检查
       -> local_verified
       -> repair 1（Builder 原线程）
       -> awaiting_human / blocked / verification_failed / invalidated
```

`local_verified` 只表示本地实现与独立复核通过，不表示 G2/G3、部署、体验版或生产发布完成。

## 5. 权限模型

| 操作 | Debug | Develop | Verifier | 额外条件 |
| --- | --- | --- | --- | --- |
| 读源码/文档 | 允许 | 允许 | 允许 | 不读凭据和无关私人数据 |
| 本地只读探测 | 允许 | 允许 | 允许 | 有界输出、固定 cwd |
| 改业务文件 | 禁止 | Builder 允许 | 禁止 | 仅任务范围 |
| 执行本地 Node 门禁 | 按需 | Harness 执行 | 可复核 | 不写业务数据 |
| 网络工具 | 默认关闭 | 默认关闭 | 默认关闭 | 另行显式开启，不等于部署授权 |
| 微信 IDE 操作 | 不自动执行 | 不自动执行 | 不自动执行 | 走专用验收任务与 IDE 锁 |
| 云部署/真实云写 | 禁止 | 禁止 | 禁止 | 独立授权与隔离夹具 |
| commit/push | 禁止 | 禁止 | 禁止 | 另行明确任务授权 |
| 上传/提审/发布 | 禁止 | 禁止 | 禁止 | 仅 release skill |

SDK 使用 `approvalPolicy:"never"` 不是扩大权限，而是因为实际权限已由 `read-only` 或 `workspace-write`、禁用网络、固定 cwd 和禁止外部动作约束。宿主不能用 `danger-full-access` 作为默认便利选项。

## 6. 状态机

```text
planned
  -> investigating
  -> building（develop）
  -> local_gate
  -> verifying
  -> local_verified | verification_failed | awaiting_human | blocked | invalidated | interrupted | failed
```

- `awaiting_human`：原生键盘、QR、人工核图、权限、平台表单或用户决策。不是失败。
- `blocked`：前置资源、账号、锁、必要证据或环境缺失。
- `verification_failed`：本地门禁或独立验收未通过，修复额度已用完。
- `invalidated`：候选输入在阶段间变化，旧输出不得作为当前证据。
- `interrupted`：模型流、宿主或进程中断；保留线程和当前工作区，先核对再恢复。
- `local_verified` / `diagnosed`：只完成本 MAS 声明的层级，不自动推进发布。

## 7. 数据与恢复

默认根目录：

```text
~/.local/share/agriculture/mas/runs/<runId>/
  plan.json
  state.json
  results/<step>.json
  events.jsonl
```

私有目录 0700、文件 0600，原子替换状态文件。保存目标、模式、角色、SDK 模型选项、候选 hash、线程 ID、结构化结果、usage、错误类别和下一动作。不保存完整 reasoning、整份会话、凭据或无界工具输出。

恢复规则：

1. 同候选、已完成步骤复用，不因进程重启重跑。
2. `interrupted` 先检查工作区与原线程，不假设写操作未发生。
3. `awaiting_human` 通过 `--note` 提供人工完成说明，恢复原角色线程。
4. 候选 hash 变化使依赖旧候选的结果失效；Builder 的正当修改会形成新候选，Verifier 必须绑定新 hash。
5. 幂等键只防止重复执行，不替代当前状态与权限复核。

## 8. 证据模型

每条结果包含：

```json
{
  "status": "completed | needs_changes | awaiting_human | blocked",
  "summary": "bounded text",
  "findings": [{ "severity": "P0-P3", "kind": "code|test|evidence|environment", "file": "relative/path", "line": 1, "detail": "..." }],
  "evidence": [{ "kind": "file|command|receipt|manual", "ref": "bounded ref", "status": "passed|failed|blocked|unverified", "note": "..." }],
  "changed_files": ["relative/path"],
  "next_action": "one safe next action"
}
```

Verifier 的判断必须同时参考机械门禁和当前 diff。模型生成的 `evidence.status=passed` 只是声明；Harness 只把自身执行的门禁标为机械通过。云端/IDE/平台证据仍需对应专用 runner 的原始回执。

## 9. 预算与停止

- 每次 run 默认 1 个 Investigator、1 个 Builder（develop）、1 个 Verifier，最多 1 次修复回路。
- 单角色只返回有界结构化结果；完整日志留在原 Codex 会话，运行目录只存引用与摘要。
- 不自动创建额外子 Agent，不自动换模型重试，不自动把“再跑一次”当修复。
- 网络、模型、外部写、部署、发布任何范围升级都中止当前计划并要求新授权。
- 预计超出上下文时新建有界角色线程并携带结构化状态，不复制整段历史。

## 10. Codex 与 OpenCode 调用

### 共享入口

```bash
node tooling/mas/runner.mjs plan --mode debug --goal "定位账本保存后的待同步问题"
node tooling/mas/runner.mjs run --mode debug --goal "定位账本保存后的待同步问题" --execute
node tooling/mas/runner.mjs run --mode develop --goal "修复缺日不再触发连雨预警" --execute
node tooling/mas/runner.mjs status --run <runId>
```

### Codex

项目 Skill `.codex/skills/agriculture-mas/SKILL.md` 把用户请求转成上述命令。子线程由 `@openai/codex-sdk` 创建，保留 thread ID 和结构化输出。

### OpenCode

`.opencode/commands/agri.md` 提供 `/agri`，`.opencode/agents/agriculture-orchestrator.md` 只允许计划/状态命令自动执行，实际 `run --execute` 需要权限确认。OpenCode 主 Agent 负责呈现状态，不另造一套角色协议。

两端都调用同一个 SDK Runner，所以“在 OpenCode 里驱动”不意味着必须使用 OpenCode 私有 subagent API，也不意味着同时运行两个协调器。

## 11. 后续专用角色（按需，不在首版自动启动）

| 角色 | 何时增加 | 约束 |
| --- | --- | --- |
| IDE Acceptance | 相关原生页面/键盘/导航变化 | 单实例 IDE 锁；人工暂停是一等状态 |
| Cloud Verifier | 云函数、真实模型或业务写链变化 | 隔离 owner/runId；部署 Active、字节、timeout、清理读回 |
| Visual Reviewer | 视觉候选需要核图 | 只接收少量当前截图和 hash，不批量塞图 |
| Release Operator | 用户明确要求上传/提审/发布 | 只调用现有 release skill，阶段分别授权 |

新增角色必须复用同一 run/evidence 协议，不能绕过 Harness 自行扩大权限。


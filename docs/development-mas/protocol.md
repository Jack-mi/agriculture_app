# Agriculture MAS 运行协议

## 1. Run

| 字段 | 含义 |
| --- | --- |
| `schema` | 协议版本，当前为 1 |
| `runId` | 宿主生成的唯一身份，不由模型选择 |
| `mode` | `debug` 或 `develop` |
| `goal` | 一个可验收目标 |
| `root` | Agriculture 工作区真实路径 |
| `status` | 状态机当前状态 |
| `candidateStartHash` | 由现有 `captureManifest()` 计算的初始候选 |
| `maxRepairs` | 默认 1，不允许无限修复 |
| `steps` | 每个角色/机械门禁的独立记录 |

## 2. Step

| 字段 | 约束 |
| --- | --- |
| `id` | `investigator`、`builder`、`local-gate`、`verifier`、`repair-1` 等 |
| `role` | 预注册角色，不能由模型创造新权限角色 |
| `status` | `pending/running/completed/awaiting_human/blocked/interrupted/invalidated/failed` |
| `threadId` | SDK `thread.started` 到达时立即持久化 |
| `candidateBefore/After` | 阶段前后候选 hash；非 Builder 变化即失效 |
| `resultPath` | 有界结构化输出，不保存完整推理 |
| `usage` | SDK 返回的 token 使用，不做价格猜测 |
| `nextAction` | 恢复或人工操作的唯一下一步 |

## 3. 角色输出 Schema

SDK `outputSchema` 与宿主解析后校验同时使用。即使模型返回合法 JSON，字段、路径、状态或大小不符合协议也拒绝。

```json
{
  "status": "completed",
  "summary": "不超过 4000 字",
  "findings": [
    {
      "severity": "P0 | P1 | P2 | P3",
      "kind": "code | test | evidence | environment",
      "file": "relative/path/or/empty",
      "line": 1,
      "detail": "可核对的问题"
    }
  ],
  "evidence": [
    {
      "kind": "file | command | receipt | manual",
      "ref": "有界引用",
      "status": "passed | failed | blocked | unverified",
      "note": "该证据能证明什么、不能证明什么"
    }
  ],
  "changed_files": ["relative/path"],
  "next_action": "唯一下一动作"
}
```

## 4. 状态语义

| 状态 | 含义 | 下一步 |
| --- | --- | --- |
| `diagnosed` | 只读诊断及复核完成 | 可另开 develop，不自动修 |
| `local_verified` | 本地门禁和独立验收通过 | 按影响走 candidate/IDE/cloud |
| `awaiting_human` | 等人工操作或决定 | 人工完成后 `--note` 恢复 |
| `blocked` | 环境、证据、资源或权限不足 | 补前置，不盲目重试 |
| `verification_failed` | 修复额度内未通过 | 新计划或明确增加额度 |
| `invalidated` | 阶段间候选变化 | 绑定新候选重新验证 |
| `interrupted` | 流/进程中断，结果未知 | 先核对线程与工作区再恢复 |
| `failed` | 协议、SDK 或不可恢复执行错误 | 保留证据，修 Runner/环境 |

## 5. 人工接管

以下情况必须暂停，不得反复执行同一命令：

- 原生数字键盘、模态框、真实确认按钮需要人工输入/点击。
- 公众平台管理员 QR、权限、隐私、地理位置或安全表单。
- 需要用户选择业务口径、验收范围、是否提交/发布。
- IDE/云端任务状态未知，需要读取原任务而非重新发起。

恢复输入是事实说明和证据引用，不是新的 blanket authorization。例如“已在模拟器输入 50 并点击完成，页面仍在费用编辑”可以恢复；“继续随便处理”不可以扩大范围。

## 6. 候选与证据

- Builder 前的 hash 是修改基线，Builder 后的新 hash 是验收对象。
- Investigator、Verifier 和本地门禁期间 hash 变化会使当前结果 invalidated。
- 本地 `regression.js` 的机械回执优先于模型自述。
- 只有原始 IDE/cloud/platform 回执能证明相应层级；Verifier 不得把文件存在或截图存在改写成业务通过。
- 同一输入的已完成步骤可复用，不同候选不能靠目标文字相同复用。

## 7. 重试与修复

- 模型流中断：恢复原线程，先检查当前状态，最多按 Runner 的有界策略恢复。
- 测试失败：Builder 原线程接收 Verifier findings，默认一轮修复。
- 人工暂停：不消耗修复次数，不计为代码失败。
- 网络/API/模型限流：不自动换模型、换账号或扩大网络权限。
- 额度耗尽：首个额度耗尽回复或错误立即取消 SDK 流并终止进程，记录 `blocked / quota_exhausted`；不重试、不继续下一角色、不重复展示报错。共享 `quota-stop.json` 门禁阻止同一 Runner 的新建和恢复调用；仅在用户确认额度恢复后，显式使用 `--resume <runId> --note "额度已恢复，继续"` 清除门禁，不自动等待次日重置。
- 部署/上传/审核结果未知：退出 MAS Runner，交给原专用流程查原任务。

## 8. 跨宿主一致性

Codex Skill 与 OpenCode Command 都只是入口。它们不得自行添加第二套状态、角色权限或“自动发布”逻辑。实际执行、状态、线程、候选和结果只由 `tooling/mas/runner.mjs` 管理。


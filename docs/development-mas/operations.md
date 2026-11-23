# Agriculture MAS 使用与验收

## 1. 当前交付状态

本目录已于 2026-11-23 接入 Agriculture 主工作区。Runner 已实际完成新版功能介绍的 Investigator、Builder、本地门禁、独立 Verifier 和一轮修复，终态 local_verified；完整业务本地测试 1203/1203。真实云部署、模拟器和提审由主控另行执行，不能把 local_verified 等同于正式上线。MAS 自身契约及 SDK 伪 CLI 测试 17/17 通过，不消耗模型额度。

主仓库接入时应只新增以下路径，不覆盖已有业务文件：

```text
docs/development-mas/
tooling/mas/
.codex/skills/agriculture-mas/
.opencode/agents/agriculture-orchestrator.md
.opencode/commands/agri.md
```

## 2. 安装依赖

在 Agriculture 根目录：

```bash
npm ci --prefix tooling/mas
```

包固定 `@openai/codex-sdk@0.171.0`，需要 Node.js 18+；本项目当前 Node.js 26.7.0 满足。SDK 调用本机 Codex CLI，可用 `CODEX_PATH_OVERRIDE` 指定 CLI；未指定模型时继承当前 Codex 配置，不改全局模型。

## 3. 先做只读计划

```bash
node tooling/mas/runner.mjs plan --mode debug --goal "定位录支出后账本未更新的问题"
node tooling/mas/runner.mjs plan --mode develop --goal "修复天气缺日被误判为连续降雨"
```

`plan` 不创建运行目录、不调用模型、不写业务文件。检查角色、权限、工作目录和禁止动作后再执行。

## 4. Debug

```bash
node tooling/mas/runner.mjs run \
  --mode debug \
  --goal "根据当前失败日志定位原生键盘等待是产品失败还是人工暂停" \
  --execute
```

流程为 Investigator → Verifier，全程只读。结束状态：

- `diagnosed`：诊断和独立复核完成。
- `awaiting_human`：需要人工页面操作、账号/权限或业务决策。
- `blocked`：证据或环境不足。
- `interrupted`：线程中断，保留恢复信息。

## 5. Develop / Iterate

```bash
node tooling/mas/runner.mjs run \
  --mode develop \
  --goal "在不改变既有连雨门槛的前提下修复缺日判断，并补回归" \
  --execute
```

流程为 Investigator → Builder → 本地 regression → Verifier。Verifier 要求修改时，默认最多一次 Builder 修复回路。

`local_verified` 后仍应根据影响运行现有 candidate/full/IDE/cloud 流程：

```bash
node scripts/regression.js --mode candidate --run --ide
```

该命令属于 Agriculture 原有验收，不由 MAS 自动隐式执行。上传、提审、发布继续使用 `agriculture-release`，需要各自的授权与状态核验。

## 6. 状态与恢复

```bash
node tooling/mas/runner.mjs status --run <runId>
node tooling/mas/runner.mjs run --resume <runId> --note "已在原生键盘输入 50 并点击完成" --execute
```

恢复会复用已完成步骤和 Codex thread ID。不要删除原 run、切换候选或重新发起外部写来“简化恢复”。

## 7. Codex 调用

安装项目 Skill 后，直接说：

```text
$agriculture-mas debug 定位账本保存与回读不一致
$agriculture-mas develop 修复天气缺日判断并补回归
```

Skill 先运行 `plan`，再按用户请求执行。不能把开发请求自动扩展为部署、上传或发布。

## 8. OpenCode 调用

安装 OpenCode 适配后：

```text
/agri debug 定位账本保存与回读不一致
/agri develop 修复天气缺日判断并补回归
```

也可以用 CLI：

```bash
opencode run --agent agriculture-orchestrator "debug 定位账本保存与回读不一致"
```

主 Agent 只调用共享 Runner。`plan/status` 可自动执行，`run --execute` 由 OpenCode 权限规则询问；不要用 `--auto` 绕过。

## 9. 验证交付包

```bash
npm test --prefix tooling/mas
npm run test:opencode --prefix tooling/mas
node tooling/mas/runner.mjs plan --mode develop --goal "契约测试：只打印计划"
```

真实 SDK 的伪 CLI 验证只检查事件、结构化输出和参数传递，不产生模型费用，不证明真实模型质量。

## 10. 运营规则

- 同一工作区只运行一个 develop Runner；debug 可只读并行，但共享 IDE/云仍走原锁。
- 每次只指定一个可验收目标，不把“首页改版 + 全业务修 bug + 发版”塞给一个 packet。
- 失败先看 `state.json` 的下一动作，不直接重复 `run --execute`。
- 发生候选变化时保留 invalidated 结果，用新 run 或修复回路重新验证。
- 私有 run 目录可能含路径与业务摘要，不提交 Git，不公开发送。


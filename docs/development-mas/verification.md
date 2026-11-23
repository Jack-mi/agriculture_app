# Staging 验证记录

验证时间：2026-11-23。范围仅为独立 staging 包，不是 Agriculture 业务验收。

## 已执行

### Runner 与官方 SDK

```bash
npm ci --ignore-scripts
npm test
```

结果：13/13 通过。

覆盖：计划权限、只读 Debug、单 Writer Develop、机械门禁、独立 Verifier、一轮修复、人工暂停/恢复、候选失效、非 JSON 中断、CLI 无副作用、历史修复恢复、锁冲突与释放、SDK 初始化失败，以及官方 `@openai/codex-sdk@0.171.0` 驱动伪 CLI 的 JSONL、结构化输出和参数传递。

### OpenCode

```bash
npm run test:opencode
```

结果：1/1 通过。OpenCode 2.3.2 的 `debug agents` 实际发现 `agriculture-orchestrator`，并读取到 edit deny、run ask 等权限；`agri.md` 的 agent 与 `$ARGUMENTS` 模板检查通过。

### 无副作用计划

使用 Agriculture 根目录执行 `plan`，只输出角色与权限，不创建 run、不调用模型。

### 安全检查

- staging 文档与代码未写入本机 OpenCode 配置中的 API key、MCP token 或其他凭据。
- 测试使用临时根目录与私有 run 目录，不修改 Agriculture 业务文件。
- OpenCode 本地诊断服务已关闭；没有保留本次启动的服务进程。

## 未执行/不能据此声称

- 没有真实模型 debug 或 develop 评测。
- 没有真实 OpenCode `/agri` 交互式权限弹窗验收。
- 没有把 staging 包安装进 Agriculture 主工作区。
- 没有微信 IDE、真实云、真实业务写、真机、上传、提审或生产发布验证。
- 没有证明多 Agent 比单循环更好；需要按 `evaluation.md` 做同任务对照。


---
description: Review, develop or debug Agriculture through the agri factory
agent: agriculture-orchestrator
---

Drive the agri factory for this request:

$ARGUMENTS

- 复核当前改动 → `tooling/factory/agri.sh review "<目标>"`（不动 IDE 加 `--ide off`）
- 实现一个有界目标 → `tooling/factory/agri.sh develop "<目标>"`
- 只读诊断 → `tooling/factory/agri.sh debug "<症状>"`
- IDE 候选验收 → `tooling/factory/agri.sh candidate`

先跑 `tooling/factory/agri.sh doctor`，再只执行请求对应的那一条。不要另起一套编排或子代理团队。

---
name: agriculture-mas
description: >-
  Use Agriculture's agri factory for bounded plan/build/review, read-only debugging,
  candidate acceptance and resuming runs. Separate implementation from review;
  never commit, push, deploy, upload, submit public review or publish implicitly.
---

# Agriculture agri factory

唯一控制器是 `tooling/factory/agri.sh`。不创建临时多代理团队、不维护第二套 run 状态、不放宽节点沙箱。当前操作说明见 `docs/agri-factory.md`；精简实施与真实证据见 `docs/agri-factory-simplification.md`。

## 运行前

首次使用先 `agri.sh doctor`；失败先处理原因。`agri.sh sandbox-status` 检查当前引擎/沙箱/通路证据，缺失或过期先 `agri.sh probe-sandbox`。不要因额度或传输错误自动切换通路；需要用户同意。普通代码改动不反复运行安全探针。

## 按意图选择独立入口

- 只读梳理、调查：`agri.sh plan "一个有界目标"`。纯使用说明问题可以只读文档，不必花模型额度。
- 实现：`agri.sh build "一个可验收目标"`。只实现并跑定向测试，不自动复核。
- 提交前复核：`agri.sh review "目标"`。单 reviewer + 独立 R0，默认 IDE off。
- 对旧发现有异议、需重审未变文件：`review "目标" --fresh`，不要清报告。
- 限定文件：`review "目标" --focus '["path/file.js"]'`；空数组不代表全量。
- 明确需要 IDE：`review "目标" --ide auto`，或单独 `agri.sh candidate`。
- 完整单次组合：`agri.sh develop "目标"` 兼容 plan/build/review，没有自动 repair 或第二轮。不默认用它代替独立入口。
- 症状诊断：`agri.sh debug "症状与证据"`，只读。
- 假仓库实测 HEAD 守卫：`agri.sh probe-head`；引擎材料核验：`agri.sh engine-check`。

## 读取结构化 outcome

`build` 的 completed 只表示实现阶段完成，不是独立复核/IDE/发布通过。review 的 passed 仅覆盖摘要中列出的门；UI 改动未编译或未人工核图会 needs_human，不能代人 approve。

- needs_changes：读取 run 的 `artifacts/agri/report.json`，修完手动再 review；不循环到绿。
- gate_failed：R0、R2 或 reviewer 结构化结果没有完成，分别排查，不混称 IDE 失败。
- invalidated：候选变化，不写复核状态，重新审当前候选。
- blocked/needs_human：缺环境/证据或需要实际操作，保留原 run，不能自造证据。
- nothing_to_review：没有当前待审改动；不是目标已经实现。

持久状态只有 Archon 项目 state 下的 `agri/report.json`：文件级内容/规则缓存与 loose_findings。旧台账保守迁移，漏答不清除发现；损坏状态不当空记录。`forget` 已退役，使用 --fresh 重新裁决。

## 恢复与边界

`agri.sh status`、`attention`、`get <id> --json` 看原 run；`answer <id> approve|reject|<选项> [说明]` 回答真实问题，`resume <id>` 恢复。读 outcome，不以 shell 退出 0 自证成功，不重复未知写操作。

每 run 一个目标，保留无关未提交现场。HEAD/暂存内容守卫与读保护必须保留。禁止传 `AGRICULTURE_UPLOAD_GATE=0`、调用上传/部署脚本或把复核当作提交/发布授权；这些都需要用户明确指令。

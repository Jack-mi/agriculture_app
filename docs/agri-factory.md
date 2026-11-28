# Agri Factory

2026-11-28 精简版。唯一入口 `tooling/factory/agri.sh`；引擎仍是固定版本 Archon。factory 不提交、不推送、不部署、不上传、不提审、不发布，不清用户数据。

## 1. 推荐入口

- `agri.sh plan "目标"`：一次只读调查，不改代码。
- `agri.sh build "目标"`：单 Builder 实现及定向测试，不自动复核；保留已有未提交现场。
- `agri.sh review "目标"`：机械门与单 reviewer 独立执行，默认 `--ide off`。
- `agri.sh review "目标" --fresh`：强制重审；不删除未解决发现。
- `agri.sh review "目标" --focus '["docs/a.md"]'`：严格文件范围，空数组表示没有文件，不回落全工作区。
- `agri.sh review "目标" --ide auto`：小程序运行文件变化时跑真实 IDE；UI 改动等待人核图。
- `agri.sh candidate`：全量本地检查、IDE 编译/四 Tab、UI 改动人工核图；零模型调用。
- `agri.sh develop "目标"`：兼容 plan → build → review 的单次组合，无 repair/第二轮；默认也关闭 IDE。
- `agri.sh debug "症状与证据"`：保留只读诊断流程。

目标之间由人决定是否串联。review 不通过就停，修完手动再审。`forget` 已退役，避免通过删发现把结果洗绿。

## 2. 首次运行与安全重验

先跑 `agri.sh doctor` 检查引擎、通路额度和工作流；首次使用或安全指纹变化时跑 `agri.sh probe-sandbox`，之后 `agri.sh sandbox-status` 查看证据。普通代码/policy 修改不会重复跑模型探针。

安全指纹包括引擎 pin、所有节点的 Claude/Codex 沙箱配置、当前模型通路，以及探针命令/判定实现。切换 catpaw/friday 后也必须重验，不沿用另一通路的证据。探针开始与结束的指纹必须一致。

`probe-sandbox` 在唯一临时假仓库中创建假凭据，仅允许固定的 `/bin/cat <路径> >/dev/null`，实际验证读拒绝。规则先重定位到假仓库，无法重定位就停止；macOS 路径大小写别名按同一根目录处理。失败原件留存，不碰真实 `.env`。主通路只读/可写节点分别受只读/工作区写沙箱约束；模型只允许经本地网关出站。

`agri.sh probe-head` 不调用模型，在临时假仓库使用同一受控夹具推进 HEAD，再运行真实 HEAD 守卫。夹具是唯一允许在假仓库提交假标记的脚本，业务仓库没有提交豁免。workflow 自己检查目录必须是系统临时目录下的 `agri-head-probe.*`。

## 3. R0、R1、R2 与核图

R0 使用 `node scripts/regression.js --mode dev --run`：已有可信依赖基线时影响选测，并补 staticGuards；无可信基线、未解析依赖等情况保守全量。没有把 staticGuards 当作唯一测试清单。R0 与 reviewer 解耦，任何一边失败都不能被另一边的成功覆盖。

R1 只有一个只读 reviewer。原 scope/ledger/sync/lifecycle/claims 五份 policy 保留，选择器为每个文件提供所需检查类别，不再各起一个模型节点。P0–P2 阻断，P3 为待办。缺结构化结果、blocked、需要人或明确拒绝都不会变成通过。

reviewer 禁止 Bash/Agent/Task，只做直接读搜；不追查历史 run，连续工具失败停止为 blocked。读搜预算按 `12 + 待审文件数 + 旧发现数` 计算、最多 96，节点另设 5 美元预算（以 provider 支持为边界）。预算按实测校准：286KB diff 的单轮完整复核实际花 $3.76，原 2 美元两次、3 美元一次都在写最终裁决时被截断，reviewer 的结论被整体丢弃、旧发现因此无法被裁决；实测见精简迭代记录。小改动远低于此。不靠放宽临时目录写权限解决只读 shell 的宿主 cwd 标记错误。

R2 显式开启，继续使用 candidate 模式真实编译和四 Tab。编译/工具超时/页面断言/取消/账号或业务数据变化的诊断保持独立，整次 G3 阻塞不冒充 R2 失败。candidate 本身不代表全部真实业务链或云端验收通过。

`test-script/PAGE_TIMEOUT` 可能由 waitPage 吸收一次工具失败后产生，不能直接断言页面代码有错。先核对工具与原回执，再决定重跑或修页面；明确 product-assertion 才提示检查页面。review 中 R2 失败为 gate_failed，candidate 对应 failed；IDE 环境阻塞统一保留 blocked 及具体原因。

UI 改动在 `--ide off` 下最多得到 `needs_human`，不假装已核图。`--ide auto` 的 UI 改动必须在 IDE passed 后经 attention，由人实际看过再 approve；candidate 同样保留这个门。模型不能代签。

云端部署/回读和发版预检仍由发布流程显式调用，不属于这些 workflow 的自动动作。factory 运行不能传上传门绕过开关。

## 4. 文件缓存与发现承接

唯一持久文件为 Archon 项目 state 下的 `agri/report.json`，version=2，包含按文件索引的 `entries` 与 `loose_findings`。每轮副本仍在该 run 的 `artifacts/agri/report.json`。没有第二套调度状态。

文件缓存绑定文件内容、当前 HEAD、目标、全部复核 policy/命令/核心判定代码摘要。只复用审完且没有阻断发现的文件；blocked/需要人/有阻断发现的文件会再审，`--fresh` 可手动强制重审。

`loose_findings` 原样交给下轮 reviewer，稳定 ID 对应 keep/resolved/invalid。漏答、错误 ID、空理由、重复/矛盾裁决、未完成 reviewer 均不会抹去旧发现；未完成 reviewer 已看到的新发现也会保留。候选变化不写持久报告。

旧 `ledger.json` 原件保留。首次迁移不复用旧通过结论，旧文件发现与游离发现全部进入待裁决 section，重复发现去重。损坏报告不当空记录，明确失败等待核对。非 focus 复核时，已退出当前 diff 的缓存发现转入 loose section，避免靠提交/恢复文件漏掉问题。

选择器包含修改、新文件、删除。敏感文件和非普通文件拒绝进入模型 diff。候选指纹覆盖回归清单、HEAD/暂存区以及 Git 跟踪/未忽略文件，包括回归 roots 外的项目 skill；删除和新建同样使证据失效。

## 5. build 与恢复

build 在 Builder 前记录 HEAD、暂存路径与暂存内容摘要。已有暂存不是越权；新增/移除暂存、同名暂存内容变化或 HEAD 改变都被拒绝。verify 缺基线不能拿当前状态自证通过。Builder 失败后仍执行守卫。

changed_files 由前后完整源码指纹计算，不只相信模型自报；删除/新增及项目指引也包含在内。build 成功只表示实现阶段完成，未独立复核。develop 仅一次组合，不因失败自动反复修复。

保留 Archon `status`、`attention`、`get <id> --json`、`answer <id> <选项> [说明]`、`resume <id>`。先读取原 run 再恢复，不重复提交未知任务。读结构化 outcome，不拿 wait 的进程退出 0 当业务通过。

`runs` 查看历史，`logs <id>` 看日志，`start <workflow> [目标]` 只启动不等待。`wake-install` 会安装本机续跑定时器，只有用户明确要求后台自动续跑时才执行，不是 doctor/build/review 的隐式步骤；`wake` 查询原生续跑状态。本次没有安装或恢复任何定时器。

## 6. 固定引擎与恢复材料

`tooling/factory/archon.env` 保持 pin `6be1054f2712c6f685df70d9cf5de6a60575b53e`，父提交 `052f83d9820c78948c75427ce0f57dc9022fae40`。补丁为每节点 Codex 沙箱控制，不恢复上游默认的无限制执行。

仓库保存 `archon-sandbox.patch`、`archon-sandbox.bundle`、`archon-patch.json`。bundle 保存原提交对象，避免用普通 patch 重建时提交身份/时间变化导致 pin 不同。`agri.sh engine-check` 核对当前 pin/父提交、两个材料的 SHA256、反向 apply 检查和 bundle 完整性，不改引擎。

恢复时在新的独立引擎目录克隆 `archon-patch.json` 指定的仓库，先取得指定 base，再 fetch 本项目 bundle 内 `bundleRef`，checkout 元信息的 pin，按引擎自己的锁文件/构建说明安装和构建。不要覆盖现有 dirty 引擎，不重新发明补丁或切到未验证分支；准备好后通过 `AGRI_ARCHON_DIR` 指向它，运行 engine-check、doctor、probe-sandbox。当前会话没有替用户 push fork 或向上游创建 PR。

## 7. 模块与交付证据

公共兼容导出 `lib.ts` 只转发模块；types/common/checkout/selection/artifacts/state/review/r2/safety/lifecycle 分责，入口脚本只读写 run 产物。每个逻辑模块不超过 300 行，契约测试会守住。

测试入口是 `node --test miniprogram/tests/agri-factory*.test.js`。完整验证与真实 run、首次失败和修复记录统一放在 `docs/agri-factory-simplification.md` 的迭代记录；旧问题历史留在 `docs/agri-factory-issues.md`。不把预期耗时/费用当作实测收益。

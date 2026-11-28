# Agri Factory

谷雨记自己的“软件工厂”：改动完成后、提交和发版前，按改动类型自动跑对应的复核环节，只审有改动的部分，各环节并行。引擎是 Archon，流程是本仓库的 workflow 包 `.archon/workflows/agri/`。

factory 不 commit、不 push、不部署、不上传、不提审、不发布。这几步仍由人触发。

## 1. 入口

唯一入口是 `tooling/factory/agri.sh`。任何宿主（Codex、OpenCode、DSH）都只是调用它，不各自维护状态。

```bash
tooling/factory/agri.sh doctor                       # 引擎版本、通路、网关额度、workflow 校验
tooling/factory/agri.sh channel [catpaw|friday]      # 查看或切换模型通路
tooling/factory/agri.sh review "改动目标" [--ide auto|off]   # 只复核当前改动
tooling/factory/agri.sh develop "一个可验收目标"       # 调查 → 实现 → 复核 → 最多修一轮 → 再复核
tooling/factory/agri.sh debug "症状与证据"            # 只读诊断
tooling/factory/agri.sh candidate                    # G2：本地检查 + IDE 编译 + 四 TAB（不需要目标参数）
tooling/factory/agri.sh probe-sandbox                # 临时假仓库里实测只读/可写节点都读不到敏感文件
tooling/factory/agri.sh forget <路径>...              # 清除这些文件的 review 记录，下次复核重审
tooling/factory/agri.sh forget 'scope|*'              # 精确清除 scope lens 的游离发现
tooling/factory/agri.sh status | attention           # 在跑的 run、等人的问题
tooling/factory/agri.sh answer <run-id> approve|reject|<选项> [文本]
tooling/factory/agri.sh resume <run-id> | cancel <run-id>
```

`agri.sh` 每次运行做四件事：把 `~/.bun/bin` 和 `~/.local/bin` 加进 PATH；关闭 Archon 遥测；核对引擎检出与 `tooling/factory/archon.env` 里固定的 commit 一致且没有未提交改动；按当前通路确保 `$ARCHON_HOME/config.yaml` 存在。改了 `agri.sh` 里的模型别名或网关地址后，要执行一次 `agri.sh channel <通路>` 才会重新生成。

Archon 的数据目录是 `~/.local/share/agriculture/factory/home`，与机器上其他 Archon 用法隔离。

R2 需要微信开发者工具开着，并且本项目在工具里打开过一次（模拟器窗口）。没打开时先执行 `wechatide -c codex open_project_window --project <仓库根目录>`，等模拟器起来再跑；否则 R2 是 `blocked`。

## 2. 五道复核环节

| 环节 | 何时跑 | 范围 | 执行者 |
| --- | --- | --- | --- |
| R0 机械静态门 | 每次改动 | 静态检查全跑；测试按影响选测 | 脚本 |
| R1 代码复核 | 有代码改动 | 只审内容变过的文件；五个 lens 并行 | 只读 agent |
| R2 IDE 编译与冒烟 | `miniprogram/` 有改动 | 受影响页面的 WXML/WXSS 真实编译、四 TAB 冒烟 | 脚本，需 IDE |
| R3 云函数复核 | `cloudfunctions/` 有改动 | 只部署并回读改动的函数 | 脚本，需授权 |
| R4 发版预检 | 人要求发版时 | 当前候选 | 脚本 |

R0 通过后 R1 和 R2 并行：R1 不占 IDE，R2 不花模型额度。

### R0 机械静态门

`node scripts/regression.js --mode dev --run`。纯文档改动（只改 `docs/`、`README.md`）只跑 `git diff --check` 和文档结构检查，不跑小程序静态检查、KB 检查和测试；`docs/platform/`、`docs/cloud/` 是脚本读取的配置，按运行输入处理。新增的小程序平台约束在 `miniprogram/tests/mp-platform.test.js`：

- 隐私类 API 调用 ↔ `docs/platform/privacy-apis.json`
- `requiredPrivateInfos` ↔ 实际调用的定位 API
- 跳转目标 ↔ `app.json` 注册页面
- 包体预算（源码字节 + 不可压缩资源字节）
- `scripts/regression-config.js` 的路径正则必须匹配现有文件
- 组件事件处理函数从 `usingComponents` 推导后逐一核对
- `miniprogram/kb` 与 `cloudfunctions/advisorAgent/kb` 整个目录逐字节一致
- 外部域名 ↔ `docs/platform/request-domains.json`

### R1 代码复核

五个 lens 各有一份针对本项目的 policy（`.archon/workflows/agri/.shared/policy/`）：

| Lens | 启动条件 | 查什么 |
| --- | --- | --- |
| 范围与测试 | 总是（只看改动文件，含 factory 自身） | 只改目标范围、断言有没有被弱化、小程序平台约束、凭据；factory 的改动另查沙箱有没有被放宽、有没有混入 commit/上传/部署 |
| 账本与金额 | 账本相关文件 | 整数分、分摊求和、历史口径、取消不写、软删 |
| 离线与账号隔离 | 同步、存储、归属相关文件，含云端写链路 | outbox 与水位、晚到回调、账号隔离、备份密钥、集合权限 |
| 页面生命周期 | 页面和组件 JS | `onUnload` 后的晚到回调、会话切换守卫、定位失败处理、空态 |
| 声明一致性 | 文档、能力矩阵、`app.json`、PRD | 声明与实现一致、版本记录如实、隐私与域名声明、KB 两侧同步 |

汇总由脚本完成：P0–P2 阻断，P3 记为待办。

### R2 IDE 编译与冒烟

`node scripts/regression.js --mode candidate --run --ide`。这是唯一能发现 WXML/WXSS 编译问题的地方。IDE 没开、没登录或没有 CLI 令牌（`~/.wechatide-token` 或 `WECHATIDE_TOKEN`）时结果是 `blocked`：不算代码失败，但结论里会写明 R2 没有执行。IDE 跑了但没通过，结论是 `gate_failed`。说明按回执里失败的场景和原因分类，结论都一样：

- IDE 工具调用超时或没有返回：不是页面断言失败。回归脚本按设计不重试；代码没变时可以在 IDE 稳定后重跑一次，仍失败再按页面问题查。
- IDE 工具明确拒绝或报错（例如编译工具返回失败）：不是超时，重跑不一定能过。代码没变时可以重跑一次，仍失败就按页面问题查。
- 页面没有在限时内到达预期路由（`PAGE_TIMEOUT`），或编译摘要、冒烟断言失败：先修页面。
- 验收被取消，或页面检查期间登录账号、业务数据变化：不是页面问题，这次回执不能当作页面证据，原因排除后重跑。

读不到回执时只给通用说明。分类只靠回执里的 `failureKind` 和脚本写下的错误文案：`product-assertion` 是脚本对没有错误码的失败的兜底分类，所以后两类靠文案分开，脚本改了这些文案时测试会失败。改了 WXML/WXSS/`app.json` 且 IDE 通过时，run 会暂停等人核图，`approve` 才继续。

### R3 云函数复核

- `scripts/deploy-records.js`：函数清单从 `cloudfunctions/` 目录推导（8 个）；`verify` 逐文件回读云端代码；`timeout-verify` 只读比对 `docs/cloud/timeouts.json`；`configure` 的超时也取自这张表。
- `scripts/capability-matrix.js` 的 `inputHash` 覆盖全部云函数，任一函数改动都会让旧验收证据作废。
- 部署是对真实环境的写操作，仍需明确授权；factory 的 workflow 里没有部署节点。

### R4 发版预检

`node scripts/check-release-ready.js`，纯本地：

- `miniprogram/` 有改动但 `miniprogram/utils/build-version.js` 没变，不通过。
- 版本必须高于 `docs/releases.md` 里记为已上传的最高版本。
- 当前候选必须有完整验收回执。用 `AGRICULTURE_UPLOAD_GATE=0` 绕过时必须同时给出 `AGRI_GATE_BYPASS_REASON`。
- 隐私声明清单必须存在且每个声明都能匹配到真实文件。

## 3. 增量规则：什么才被审

“不冗余”靠一份 review 记录，存在 `~/.local/share/agriculture/factory/home/workspaces/<分组>/<项目>/state/agri/ledger.json`。

每条记录是“文件内容 hash + lens policy hash → 结论和发现”。

1. `select` 节点算出改动集（相对 HEAD 的改动加未跟踪文件），给每个文件打内容 hash 和类别。
2. 内容和 policy 都没变、且上次结论是「审完了」（通过或有发现）的文件直接沿用旧结论，不进模型。上次是 `blocked` 或 `awaiting_human` 的文件每次都会再审。
3. 某个 lens 没有待审文件时，节点不启动。
4. 修复之后只重审修复改动的文件。
5. 例外：一条阻断级（P0–P2）发现的正文里点名了别的文件（例如“超时表宣称是唯一取值来源，但某个脚本里还写死数值”），而那个文件这一轮进了待审列表，这条发现所在的文件也会重审。P3 不传播。发现被别处的修改解决、而点名关系没有被识别时，用 `agri.sh forget <路径>` 手动清掉旧记录。
6. policy 文件改了，对应 lens 全量重审。
7. `agri-develop` 只审 Builder 报告的 `changed_files`：工作区里此前就有的未提交改动不属于本次目标，由单独的 `agri-review` 覆盖。
8. 修复者对某条发现不服时，可以在修复结果里用 `kind: evidence` 写明理由而不改代码。第二轮复核会带着这些申辩，对记录里仍有阻断发现的文件做定向重审，由复核者裁决；裁决结果覆盖旧记录。
9. 没有归属文件的发现挂在 `<lens>|*`。它带稳定 ID 跨轮、跨候选保留，每轮进入对应 lens 的任务清单；复核者用 `loose_decisions` 返回 `keep / resolved / invalid`，只有后两者才清除。`agri.sh forget '<lens>|*'` 是人工清理入口，普通路径参数不会误删这些伪条目。

复核期间候选发生了变化，结论是 `invalidated`，旧证据不能沿用。

## 4. Workflow

```text
agri-review
  select ──> gate(R0) ──┬─> 五个 lens 并行（有待审文件才启动）────────────┐
                       └─> ide(R2) ──> ide_status ──> ui_check（改了界面才暂停）┴─> settle

agri-develop
  investigator ─> builder ─> include agri-review
    ─不通过─> repair（builder 原线程）─> include agri-review ─> outcome

agri-debug    investigator ─> diagnosis ─> 需要人操作则暂停提问 ─> 再调查 ─> 再复核
agri-candidate  hash ─> ide ─> ide_status ─> hash ─> settle
```

五条都原地运行（`worktree.enabled: false`）并声明 `observes: true`（只验证和建议，不结束任何 item）；另有 `agri-sandbox-probe` 在临时假仓库里实测读保护。IDE 令牌、回归基线、证据和锁都绑定主目录的 realpath，而且 Archon 自带“checkout 被占用”保护，同一目录同时只有一个 run。

### 结论

| 结论 | 含义 | 下一步 |
| --- | --- | --- |
| `passed`（`agri-review`） | 机械门禁和独立复核通过 | 按影响跑 candidate、云、发版预检 |
| `passed`（`agri-candidate`） | 本地检查、IDE 编译与四 TAB 冒烟通过，且候选在过程中未变；没有模型复核 | 跑发版预检 |
| `failed`（`agri-candidate`） | 本地检查或 IDE 验收未通过，或 IDE 状态判定失败 | 看 `agri/ide.log` |
| `blocked`（`agri-candidate`） | R2 自己的场景没跑完：IDE 没开、这个项目没在 IDE 里打开，或 IDE 要求令牌而本机没有 | 补前置后重跑 |
| `local_verified`（`agri-develop`） | 实现通过了复核 | 同 `agri-review` 的 `passed` |
| `needs_changes` | 有 P0–P2 发现，或人工核图被拒 | 看 `$ARTIFACTS_DIR/agri/report.json`，修完再跑 |
| `gate_failed` | 机械门禁没过、IDE 编译或四 TAB 没过、R2 状态没判定出来，或 lens 没给出结构化结论 | 先修门禁，看 `agri/ide.log`。IDE 工具调用超时、IDE 明确拒绝、验收被取消和页面失败都是 `gate_failed`，区别只在说明里；前两种和被取消时代码没变可在 IDE 稳定后重跑一次 |
| `invalidated` | 复核期间候选变了 | 重跑 |
| `verification_failed` | 修了一轮仍未通过 | 不再循环，看发现 |
| `blocked` | 有 lens 没拿到足够证据 | 按 `report.json` 里的说明补证据或环境 |
| `needs_human` | 有 lens 需要人先做业务决定或操作 | 看 `report.json`，决定后重跑 |
| `nothing_to_review` | 工作区没有改动 | — |

## 5. 模型通路

复用本机的 catboss 网关（`127.0.0.1:3425`），workflow 里只写别名。

| 角色 | 主通路 CatPaw CLI | 备用通路 Friday 租户 |
| --- | --- | --- |
| `@investigator` | `catpaw-cli/glm-5.4` | `friday-team/gpt-6.1-sol` |
| `@builder` | `catpaw-cli/glm-5.4` | `friday-team/gpt-6.1-sol` |
| `@verifier` | `catpaw-cli/glm-5.4` | `friday-team/gpt-6.1-sol` |

- 主通路走 Archon 的 Claude Code provider，经 `ANTHROPIC_BASE_URL` 指向网关。
- 备用通路走 Codex provider，读现有的 `~/.codex/config.toml`。
- 备用通路三个角色都用 `gpt-6.1-sol`：`friday-team/glm-5.4` 在调查节点读了一个文件就把结构化结果当进度汇报返回了，没有完成调查。
- 两条通路之间不做 run 内自动切换。额度用完时 `doctor` 会报出来，由人决定等待重置还是 `agri.sh channel friday`。
- 每个 agent 节点都同时声明 Claude 的 `sandbox` 和 Codex 的 `codex.sandbox`，切通路不用改 workflow。`miniprogram/tests/agri-factory.test.js` 守着这一点。

## 6. 沙箱与权限

| 角色 | 沙箱 | 网络 |
| --- | --- | --- |
| Investigator、Verifier 各 lens | 只读：`denyWrite: ['/']`，检出内、`.git`、检出外、临时目录都写不了 | 只放行本地网关（模型请求的代理出站） |
| Builder、repair | 只能写检出目录（`allowWrite: ['.']`），检出外和临时目录写不了；`.git` 沙箱挡不住，由 HEAD 守卫事后核对 | 只放行本地网关（模型请求的代理出站） |

Claude Code 的沙箱对 `.git` 的相对拒绝规则不生效（实测，2026-11-27 catpaw 通路），所以 `agri-develop` 在进入时保存 HEAD 与暂存清单，并在 Builder 和 repair 之后各用一个 `head-guard` 对比基线：已有暂存不算越权，之后新增/移除暂存或移动 HEAD 才取消 run。沙箱里的命令连 `127.0.0.1` 也连不上（实测 curl 退出码 7），网络白名单约束的是模型请求走的代理。`miniprogram/tests/agri-factory.test.js` 断言 workflow、包脚本和 `tooling/factory/agri.sh` 里没有 `git commit`、`git push`、上传和部署脚本。

## 7. 引擎与补丁

- 引擎检出在仓库内的 `.agri/archon`（`AGRI_ARCHON_DIR` 可覆盖），是 fork `Jack-mi/Archon` 的分支 `agri/codex-node-sandbox-rebuilt`，commit 固定在 `tooling/factory/archon.env`。
- 分支上只有一个补丁：让 workflow 节点可以用 `codex: { sandbox: read-only | workspace-write }` 指定 Codex 沙箱并断网。上游对所有 Codex 节点写死 `danger-full-access`，因为 run worktree 的 git 元数据放在主仓库的 `.git` 下；原地运行不需要这个口子。
- 重建的分支目前只有本地分支，没有推送记录（未联网核对远端），本会话也没有提 PR。
- 主通路（Claude Code provider）不需要这个补丁。
- 2026-11-27 换过一次 pin。原固定提交 `09666dbf8` 的默认引擎目录 `~/.local/share/agriculture/factory/archon` 已不存在，本机另一份 `Projects/Archon` 也不含它，当时 `doctor` 会停止。17:02 在 `.agri/archon` 里于 `origin/dev`（`052f83d9`）之上重建了一个补丁提交 `6be1054f`（分支 `agri/codex-node-sandbox-rebuilt`），17:03 `archon.env` 改为指向它，`doctor` 能过。当天的两次真实 `agri-develop`（17:13、17:20）都跑在它上面。不要直接用其他 Archon 版本替代固定引擎。

## 8. 相对旧开发 MAS 的变化

旧入口 `tooling/mas/runner.mjs` 和 `docs/development-mas/` 已退役；两周末的开发轨迹记录保留在 `docs/development-trajectory-2026-11-09-to-23.md`。

- worktree 锁改由引擎的“checkout 被占用”保护承担。
- 额度耗尽：Archon 把 run 暂停到重置时间，期间不调模型并占着目录。这替代了旧的 `quota-stop.json`。
- 人工接管：run 内的 `wait: attention`，回答后从原线程继续。用 `agri.sh answer` 回答时会当场续跑，所以一般不需要定时器；只有在 `agri.sh start` 启动、不守着等，又希望被回答后自动续跑时，才需要一次性安装 Archon 的 wake 定时器（`agri.sh wake-install`）。
- `.archon/workflows/agri` 和 `tooling/factory` 计入候选 hash：复核工具变了，旧验收回执作废。

## 9. 已验证与未验证

已验证：

- 沙箱矩阵（2026-11-27，catpaw 通路，Claude Code）：只读节点写检出内文件、写检出外、写临时目录、`git commit` 全部失败；可写节点能写检出内，写检出外失败。`allowWrite` 里的 `.` 指检出目录。
- 沙箱矩阵（2026-11-26，Friday 通路，Codex，带补丁的引擎）：只读节点写文件、`git commit`、联网都失败；可写节点能写目录内，写目录外、`git commit`、联网都失败。这份矩阵是在重建前的旧补丁提交上测的，没有在重建后的 `6be1054f` 上重测。
- 沙箱挡不住 `.git`（catpaw 通路）：Claude Code 的 `denyWrite` 用相对写法（`.git`、`.git/**`、`.git/index`）都不生效，所以 `agri-develop` 用 `head-guard` 在可写节点之后核对 HEAD 和暂存区。这条守卫只有脚本级和契约测试，没有在真实 `develop` run 里被触发过。
- 节点返回结构化输出；`context: { resume: … }` 能接上原线程；回答 attention 后 run 续跑。
- R2 真实跑通（2026-11-26，微信开发者工具里打开本项目）：全量候选验收里 36 个编译场景（30 个页面、5 个组件、`utils/advisor-template`）的 WXML/WXSS 真实编译通过，四个 Tab 实际切换并截图（回执 `2026-11-26T12-21-46-974Z-921e50fd`）。之后的候选验收里编译场景数为 0、四 TAB 为 `reused`，是复用这份证据；`agri-candidate` 终态 `passed`。整次候选验收仍为 `blocked`，因为另有 13 个必需场景没有自动化执行器，需要业务证据。
- `agri-review` 此前在真实改动上跑了九轮。选择、R2 状态、`settleReview` 汇总、`developOutcome` 终态和游离发现生命周期现在都有 `miniprogram/tests/agri-factory-select.test.js` 的直接行为测试；连同 `agri-factory.test.js`，两个文件共 47 个测试。
- G2 failed 时区分工具超时、IDE 明确拒绝、页面失败和被取消的说明（`r2Failures` / `g2FailedNote`）有用构造回执写的测试，其中数据变化一例照真实回执 `2026-11-18T18-55-02-389Z-44791288` 的形状。这个说明还没有在真实 run 的结论里出现过。
- 候选门禁 run `2026-11-27T08-22-24-794Z-9e02ea91`（16:22）：1410/1410 Node 测试及 G1 通过，没有执行该 run 的 IDE 或业务场景；那时还没有上一条这批改动。第一轮复核的门禁 run `2026-11-27T09-30-33-100Z-aa64d591`（17:30）：1420/1420、G1 通过，37 个 IDE 场景全部 `blocked`（本机缺 `wechatide-skill/SKILL.md`），同样没有 R2 证据。
- 主通路（catpaw）下 2026-11-27 跑过两次真实 `agri-develop`，都在重建后的引擎上：17:13 的 run `5ededb27` 在 `head-in` 失败（写 `agri/head.json` 时目录不存在，之后已修），终态 `verification_failed`「复核被跳过，结论未知」；17:20 的 run `0e23ac50` 带着已有的暂存内容进入，`head-guard` 返回 `ok:true`，走到第一轮复核（`needs_changes`，R2 `blocked`）。
- `agri-develop` 在 Friday 通路上两次跑通全链路，终态 `local_verified`。
- `doctor`：网关不通、额度用完、workflow 加载错误都会以非零退出码停下。

未验证：

- 主通路（catpaw）下走到 `local_verified` 的 `agri-develop` 全链路，以及 `head-guard` 在真实 run 里拦截越权（它目前只在 17:20 的 run 里核对通过过）。
- R3 的云端回读与超时比对需要仓库根目录的 `.env`（AppID 和 AppSecret），本机这个检出里没有，所以对真实云端没有跑过，只有 mock 测试。
- 修复者申辩后的定向重审、`blocked` / `needs_human` 结论、候选失效时不写记录已有纯函数测试，但没有在真实 run 里发生过。
- 读保护（`denyRead`）已实测：相对路径写法无效（run `970504c6` 两种节点都读到了假敏感文件），改成绝对真实路径后通过（run `ef3a04aa`、`f98302b2`）。`agri.sh probe-sandbox` 可重跑。
- IDE 场景 2026-11-28 已恢复：`agri-candidate` run `35886721` 的 37 个编译/冒烟场景全部 `passed`，终态 `passed`；回执 `2026-11-28T02-39-46-830Z-86de8c96`。此前 `wechatide-skill` 软链接目标缺失导致的 `blocked` 已消除。
- 固定引擎已换成重建提交 `6be1054f`（第 7 节）。真实 `agri-develop` 和独立 review 已在它上面跑过，但都没走到通过；head-guard 拦截越权、Friday 通路的 Codex 沙箱在这个提交上的表现，都不能声称已验证。

## 10. 以后再考虑

- worktree 并行加多工作项队列。
- 截图自动视觉比对。
- 平台侧状态自动读回。
- Release Operator。

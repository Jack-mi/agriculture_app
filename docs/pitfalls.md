# 田祖记踩坑清单与流程护栏（Single Source of Truth）

本文档沉淀本项目历史上导致线上故障、审核驳回、数据风险或发布受阻的 **12 条核心踩坑记录**（`PF-001`–`PF-012`），并通过四层可执行护栏嵌入日常开发、提交、部署与发版全链路：

1. **统一检查引擎**：[`scripts/pitfall-guard.js`](../scripts/pitfall-guard.js)（单一真源，被其余三层复用）
2. **Antigravity 工具前实时拦截（PreToolUse Hook）**：[`.agents/hooks.json`](../.agents/hooks.json) + [`.agents/hooks/pitfall-pretool.js`](../.agents/hooks/pitfall-pretool.js)
3. **Git 提交前自动校验（pre-commit Hook）**：[`.githooks/pre-commit`](../.githooks/pre-commit)（通过 `git config core.hooksPath .githooks` 启用）
4. **部署 / 发版 / 回归门禁**：[`scripts/deploy-records.js`](../scripts/deploy-records.js)、[`scripts/check-release-ready.js`](../scripts/check-release-ready.js)、[`scripts/check-shared-sync.js`](../scripts/check-shared-sync.js)、[`scripts/regression-config.js`](../scripts/regression-config.js)

> 其他专项说明保持互补：云函数与数据安全细则见 [`docs/data-safety.md`](./data-safety.md)，发布历史与回执见 [`docs/releases.md`](./releases.md)，知识库冲突核对见 [`docs/kb-conflicts.md`](./kb-conflicts.md)。

---

## 一、快速索引（按环节对照）

| 环节（`--stage`） | 涉及编号 | 执行命令 |
| --- | --- | --- |
| 云函数修改 / 部署（`cloud-deploy`） | `PF-001` `PF-002` `PF-003` `PF-004` `PF-005` | `node scripts/pitfall-guard.js check --stage cloud-deploy` |
| 前端代码 / 合规修改（`frontend-compliance`） | `PF-006` `PF-007` `PF-008` | `node scripts/pitfall-guard.js check --stage frontend-compliance` |
| 天气 / 积温 / 离线数据（`data-weather`） | `PF-009` `PF-010` | `node scripts/pitfall-guard.js list --stage data-weather` |
| 上传 / 提审 / 复核（`release-upload-review` / `mp-upload`） | `PF-011` `PF-012`（叠加前端与云端） | `node scripts/pitfall-guard.js check --stage mp-upload` |
| 全量校验（`all`） | `PF-001`–`PF-012` | `node scripts/pitfall-guard.js check --stage all` |

---

## 二、云函数与部署（`cloud-deploy`）

### PF-001：旧版 SDK 在云端 `Nodejs16.13` 重装依赖拉入 `sax@2.0.0` 导致冷启动崩溃（`145`）

- **发生日期 / 版本**：2026-12-25～12-29（影响 `0.16.25` / `0.16.26` 线上 `weatherBackfill`、`userRecords`、`feedback`）
- **涉及环节与文件**：`cloudfunctions/*/package.json`、`cloudfunctions/*/package-lock.json`、`scripts/deploy-records.js`
- **现象与根因**：`deploy-records.js` 传 `InstallDependency: 'TRUE'` 在云端 `Nodejs16.13` 重装依赖；旧版 `wx-server-sdk@~2.6.3` / `@cloudbase/node-sdk@2.9.1` 经 `xml2js` 的未锁范围 `"sax": ">=0.6.0"` 自动拉取了要求 `node >= 22` 的 `sax@2.0.0`，函数冷启动即报 **`145 code exit unexpected`**，导致天气回补、同步拉取和意见反馈全部中断。当时只看了 `Active` 和 sha256 回读，漏了真实 `Invoke` 冒烟。
- **硬性规则**：
  1. 全部 10 个云函数必须声明 `wx-server-sdk >= 4.0.3`（无 `sax` 依赖）；`userRecords` 必须声明 `@cloudbase/node-sdk >= 3.19.1`。
  2. 部署任意云函数后，等状态变为 `Active` 后必须依次通过：`verify <fn>`（含云端 `node_modules` `engines.node` 检查）→ `smoke`（全部 10 函数真实 `scf:Invoke` `{}` 冒烟）→ `timeout-verify` → 环境变量键名核对。
- **自动化护栏位置**：`scripts/check-shared-sync.js`（`checkCloudSdkVersions`）、`scripts/deploy-records.js`（`inspectRuntimeDeps` / `smoke` / `deploy` 前置校验）、`scripts/pitfall-guard.js`（`PF-001`）、`.agents/hooks/pitfall-pretool.js`（拦截回退编辑与未过校验部署）、`.githooks/pre-commit`。

### PF-002：`@cloudbase/node-sdk@3.x` `getUploadMetadata` 默认 `method: 'put'` 破坏 `wx.uploadFile`

- **发生日期 / 版本**：2026-12-29（升级 `userRecords` 至 `@cloudbase/node-sdk@3.20.0` 时发现并修复）
- **涉及环节与文件**：`cloudfunctions/userRecords/index.js`、`miniprogram/tests/cloud-runtime-fixes.test.js`
- **现象与根因**：`@cloudbase/node-sdk@3.19.1+` 的 `storage.getUploadMetadata({ cloudPath })` 默认向后端传 `method: 'put'`，生成的签名不适用于小程序 `wx.uploadFile` 的 **multipart POST** 上传。
- **硬性规则**：`cloudfunctions/userRecords/index.js` 必须保留 `storage.getUploadMetadata` 的 POST 签名兼容层（经 `@cloudbase/node-sdk/dist/utils/tcbapirequester` 显式发 `method: 'post'`、`action: 'storage.getUploadMetadata'`），严禁直接透传 `rawStorage.getUploadMetadata`。
- **自动化护栏位置**：`scripts/pitfall-guard.js`（`PF-002`）、`.agents/hooks/pitfall-pretool.js`（拦截删除兼容层）、`miniprogram/tests/cloud-runtime-fixes.test.js`。

### PF-003：跨端共享模块、`kb/` 双副本与 `config.json` 超时漂移

- **发生日期 / 版本**：2026-11～12（多轮重构中多次出现 `qweather.js` / `config.json` 单边修改）
- **涉及环节与文件**：9 组共 35 个共享副本（`auth.js`、`business-defaults.js`、`business-domain.js`、`error-info.js`、`weather-position.js`、`qweather.js`、`plot-geodesic.js`、`plot-geometry.js`、`weather-alerts.js`）、`miniprogram/kb/` 与 `cloudfunctions/advisorAgent/kb/`、`cloudfunctions/*/config.json`、`docs/cloud/timeouts.json`
- **现象与根因**：微信云函数目录各自独立打包，无法相对引用仓库公共目录；只改一端会导致线上与客户端口径不一致，或本地改了 `config.json` 但线上未生效。
- **硬性规则**：修改任何共享模块或 `kb/` 文件必须同步全部副本；`config.json` 的 `timeout` 必须与 `docs/cloud/timeouts.json` 严格一致，并以 `timeout-verify` 读回线上实际值为准。
- **自动化护栏位置**：`scripts/check-shared-sync.js`、`scripts/check-kb-sync.js`、`scripts/pitfall-guard.js`（`PF-003`）、`scripts/deploy-records.js`（`timeout-verify`）、`.githooks/pre-commit`。

### PF-004：CloudBase `openapi` `-501001` 与成长计划 AI 通道适配

- **发生日期 / 版本**：2026-11～12（`0.16.25` 适配成长计划 AI 公告）
- **涉及环节与文件**：`cloudfunctions/weatherDaily/`、`cloudfunctions/advisorAgent/`、`cloudfunctions/advisorChat/`
- **现象与根因**：定时触发器等无用户态上下文调用 `cloud.openapi` 易触发 `-501001`；旧版 `hy3` 模型配置在成长计划下无法抵扣，需通过用户态实例调用。
- **硬性规则**：订阅消息发送统一走 `stable_token` + `subscribe/send` 并强制 10 秒超时；CloudBase AI 网关调用统一走 `cloud.createNewInstance({ env, user }).ai().createModel('cloudbase')`（自动映射 `hy3` → `hy4-flash`），同时保留第三方 BYOK 直连兼容。
- **自动化护栏位置**：`miniprogram/tests/cloud-runtime-fixes.test.js`、`miniprogram/tests/advisor-cloud-ai.test.js`、本文档 `cloud-deploy` 人工/评审清单。

### PF-005：环境变量键名与 `weatherDaily` 定时触发器 `daily0830` 保护

- **发生日期 / 版本**：2026-12（生产环境长期运维约定）
- **涉及环节与文件**：`weatherDaily`、`weatherBackfill`、`weatherForecast`、`advisorAgent` 云端环境变量与 `daily0830` 触发器
- **现象与根因**：重构或重建云函数时容易漏配 `QWEATHER_*`、`TENCENT_LBS_WEB_SERVICE_KEY` 或丢失 `0 30 8 * * * *` 定时触发器，导致静默停更天气。
- **硬性规则**：每次部署后只读核对上述环境变量键名无丢失（不打印变量值）；`weatherDaily` 变更后用 `ListTriggers` 确认 `daily0830` 处于 `enable: 1`。
- **自动化护栏位置**：`AGENTS.md`、`.codex/skills/agriculture-release/SKILL.md` 部署四步门禁清单。

---

## 三、前端与审核合规（`frontend-compliance`）

### PF-006：首页新增事件漏加游客白名单导致审核驳回（`0.16.26`）

- **发生日期 / 版本**：2026-12-26（`0.16.26` 被驳回；`0.16.27` / `0.16.28` 修复并上线）
- **涉及环节与文件**：`miniprogram/utils/auth.js`、`miniprogram/pages/index/index.wxml`
- **现象与根因**：`auth.installPages()` 会包裹所有 `Page` 方法，未列入 `canBrowse()` 的事件在游客态触发时会被直接拦截跳转「我的」页并自动弹登录框。`0.16.26` 新增的 `onHomeContextScroll` 等事件漏加白名单，导致审核员刚滑 1 像素即弹登录框被驳回；同时「我的」页 `publicMine` 缺 `'onReady'` 也会误弹登录。
- **硬性规则**：`publicMine` 必须包含 `'onLoad'`、`'onShow'`、`'onReady'`；首页 `<brand-nav>`、主内容区及历史抽屉里的所有非写入 `bind*`/`catch*` 事件必须纳入 `auth.canBrowse('pages/index/index', method)`；游客态浏览只允许展示带明确标识的示例预览，不得强制登录。
- **自动化护栏位置**：`scripts/pitfall-guard.js`（`PF-006` 自动扫描 `index.wxml` 绑定事件并核对 `auth.canBrowse`）、`miniprogram/tests/guest-browsing.test.js`、`miniprogram/tests/home-session-ux.test.js`、`.githooks/pre-commit`。

### PF-007：语音采集须有独立《声纹授权协议》与前置勾选门禁（`0.16.27`）

- **发生日期 / 版本**：2026-12-28（`0.16.27` 被驳回；`0.16.28` 补齐并通过审核于 `2026-12-28 12:47:02` 正式上线）
- **涉及环节与文件**：`miniprogram/app.json`、`miniprogram/subpackages/legal/voice.*`、`miniprogram/utils/auth.js`、`miniprogram/utils/voice-consent.js`、`miniprogram/utils/advisor-runtime.js`
- **现象与根因**：小程序使用 `WechatSI` 插件与 `scope.record` 进行按住说话转文字，微信审核认定须提供独立的《声纹授权协议》，并在取得用户明示同意后才可调用录音接口。
- **硬性规则**：
  1. `app.json` `subpackages/legal` 必须注册 `voice` 页面，且 `auth.canBrowse('subpackages/legal/voice', 'onShow') === true`。
  2. `voice-consent.js` 授权状态按 `openid` 隔离，默认不勾选；`advisor-runtime.js` `holdStart()` 必须在申请麦克风权限与启动 `WechatSI` 前校验 `voiceConsent.hasConsented`。
  3. 协议页支持用户随时撤回授权。
- **自动化护栏位置**：`scripts/pitfall-guard.js`（`PF-007`）、`miniprogram/tests/privacy-ui.test.js`、`miniprogram/tests/rich-advisor-ui.test.js`、`.githooks/pre-commit`。

### PF-008：原生 `wx.showModal` 按钮字数限制与主包 2MB 体积预算

- **发生日期 / 版本**：2026-10～12（多次发版治理，`0.16.1` 曾因 2221KB 超限上传失败）
- **涉及环节与文件**：`miniprogram/app.json`、`miniprogram/**/*.js`、`scripts/check-miniprogram.js`
- **现象与根因**：微信原生 `wx.showModal` 的 `confirmText` / `cancelText` 超过 4 个汉字会被真机/库截断或报错；主包超过 2MB 会直接阻断开发包上传。
- **硬性规则**：原生弹窗按钮文案 ≤ 4 个字；非首屏页面、教学截图与专用库放进分包，持续通过 `check-miniprogram.js` 主包预算与相对路径/字面量路由检查。
- **自动化护栏位置**：`scripts/check-miniprogram.js`、`miniprogram/tests/mp-platform.test.js`。

---

## 四、天气、积温与核心业务数据（`data-weather`）

### PF-009：GCJ-02 / WGS84 坐标转换、和风历史窗口与有效积温口径

- **发生日期 / 版本**：2026-11～12（多轮天气验证与 `0.16.13` 定位对齐）
- **涉及环节与文件**：`miniprogram/utils/weather-position.js` 及各云函数同名副本、`cloudfunctions/weatherDaily/`、`cloudfunctions/weatherBackfill/`
- **现象与根因**：重复转换 GCJ-02/WGS84 会偏移数百米；和风历史天气仅覆盖近 10 天且不含当天；把缺测值当 `0` 会污染均温与积温；日均温 `≤ 0℃` 时有效积温增量应为 `0` 而非负数。
- **硬性规则**：坐标系转换只经单一真源 `weather-position.js` 执行一次；严禁把缺测写为 `0`；负温/零温下有效积温增量严格钳制为 `0`；无坐标地块单独提示不伪造天气。
- **自动化护栏位置**：`scripts/check-shared-sync.js`（`weather-position.js`、`qweather.js`）、`miniprogram/tests/weather-p0.test.js`、`miniprogram/tests/cloud-runtime-fixes.test.js`。

### PF-010：离线优先账本保护与 `openid + generation` 账号隔离

- **发生日期 / 版本**：2026-10～12（项目核心数据安全红线）
- **涉及环节与文件**：`miniprogram/utils/store.js`、`miniprogram/utils/sync.js`、`miniprogram/utils/auth.js`、`miniprogram/utils/background-jobs.js`
- **现象与根因**：清理本地缓存、静默认领 `legacy` 数据或在异步回调里漏校验账号代次（`generation`），会导致农户多年账本丢失或跨号串写。
- **硬性规则**：`guyuji_db_v1`、`_outbox`、`_commandJournal`、`_sync.dead`、`legacy` 严禁在测试/修复/发布中清空或静默认领；一切异步回写与 UI 更新须通过 `openid + generation` 双重校验。
- **自动化护栏位置**：`docs/data-safety.md`、`miniprogram/tests/account-isolation.test.js`、`miniprogram/tests/sync-*.test.js`（以实际测试文件为准）。

---

## 五、上传、提审与复核（`release-upload-review`）

### PF-011：官方 `cli upload -i` 禁止使用 macOS `/tmp` 软链路径与 `wxrun.sh` 卡住回退

- **发生日期 / 版本**：2026-12-25（`0.16.25` 上传验证）
- **涉及环节与文件**：`scripts/wxrun.sh`、`.codex/skills/agriculture-release/SKILL.md`
- **现象与根因**：macOS 上 `/tmp` 是指向 `/private/tmp` 的软链，微信开发者工具官方 `cli upload -i /tmp/...` 会触发错误码 `17` / `10`；同时 `wxrun.sh` 的 IDE 自动确认在 macOS `universalAccessAuthWarn` 下可能停留在 `pending`。
- **硬性规则**：`cli upload` 传 `-i` 参数时必须使用仓库内路径 `$PWD/tmp/...`，读取体积信息后立即删除；`wxrun.sh` 因系统辅助功能弹窗卡 `pending` 时改走官方 `cli upload` 并以 `WECHAT_DEVTOOLS_CLI_TOKEN` 环境变量鉴权。
- **自动化护栏位置**：`.agents/hooks/pitfall-pretool.js`（拦截 `-i /tmp/...`）、`scripts/pitfall-guard.js`（`inspectCommand`）、`.codex/skills/agriculture-release/SKILL.md`。

### PF-012：`ego-browser` 提审弹窗必须真实点击、`selfCheck` 判读与凭据防泄露

- **发生日期 / 版本**：2026-12-25～12-28（`0.16.25` / `0.16.27` / `0.16.28` 三次提审验证）
- **涉及环节与文件**：`.codex/skills/agriculture-release/SKILL.md`、`AGENTS.md`、`.agents/hooks/pitfall-pretool.js`
- **现象与根因**：
  1. 在 `page.evaluate()` 内调 `btn.click()` 触发「继续提交」属于非可信脚本事件，会被浏览器弹窗拦截器静默吞掉 `newWindowOpen`，导致 `/wxamp/wadevelopcode/get_class` 新标签页无法打开。
  2. 微信审核须知弹窗的原生 `<input type="checkbox">` 被 WeUI 隐藏到屏幕外，必须点可见文字 `text=已阅读并了解平台审核规则`。
  3. `/wxamp/cgi/category/selfCheck` 返回 `{ success: false, isGrayUser: false }` 仅表示未灰度类目自检，**不是阻断报错**；真正门禁是 `CheckPrivacyApiAuth` 返回 `ret: 0, taskStatus: 1`。
  4. 驳回原因以通知中心 `/wxamp/tools/wasysnotify` 原文为准。
  5. 严禁打印、回显或落盘 `.env`、`~/.wechatide-token`、Cookie 或带 token 的 URL。
- **自动化护栏位置**：`.agents/hooks/pitfall-pretool.js`（拦截 `evaluate` 脚本点击提审按钮与直接打印 `.env`/`.wechatide-token`）、`scripts/pitfall-guard.js`（`inspectCommand`）、`AGENTS.md`、`.codex/skills/agriculture-release/SKILL.md`。

---

## 六、如何新增一条踩坑记录

1. 在本文对应环节追加 `PF-0XX`（按统一字段写清日期/版本、涉及文件、现象与根因、硬性规则、自动化护栏位置）。
2. 在 [`scripts/pitfall-guard.js`](../scripts/pitfall-guard.js) 的 `PITFALLS` 注册同一编号与 `stages`；能静态或正则拦截的规则优先补可执行函数，不要只停留在文字提醒。
3. 在 [`miniprogram/tests/pitfall-guard.test.js`](../miniprogram/tests/pitfall-guard.test.js) 补正/负用例，跑通 `node scripts/pitfall-guard.js check --stage all` 与全量单测。

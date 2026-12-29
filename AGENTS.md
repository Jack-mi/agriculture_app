# Agriculture 项目补充规则

以下只补充本项目，不覆盖全局 `~/.codex/AGENTS.md` 和现有发布 skill。

## 一键发版

当用户只输入「发版」「一键发版」「上传体验版」「上传开发包」「ship」时，直接按
`.codex/skills/agriculture-ship/SKILL.md` 执行：提交当前全部本地改动、按需升版本、
跑门禁、上传微信开发包/体验版、把回执写入 `docs/releases.md`、提交并 push `main`。

不要提交公众审核，不要发布线上版本；提审和发布仍由用户自己在公众平台操作。

## 提审与发布

当用户明确要求「提审」「提交审核」「端到端部署提交/提审」时，直接复用
`.codex/skills/agriculture-release/SKILL.md` 第 3–5 节沉淀的 `ego-browser` 提审链路：

1. 在微信公众平台 `版本管理`（`/wxamp/wacodepage/getcodepage`）对目标开发版本用**真实点击（`page.click`）**点「提交审核」。
2. 审核须知弹窗点可见文字标签 `text=已阅读并了解平台审核规则`（WeUI 隐藏了原生 checkbox），再点「下一步」。
3. 安全测试提醒弹窗必须用**真实点击（`page.click`）**点「继续提交」，**严禁**在 `evaluate` 里调 `btn.click()`（`CheckPrivacyApiAuth` 通过后会调 `newWindowOpen` 在新标签页打开 `/wxamp/wadevelopcode/get_class`，非可信脚本点击会被浏览器弹窗拦截静默吞掉）。
4. `selfCheck` 返回 `{ success: false, isGrayUser: false }` 不是报错，仅表示类目自检未灰度，不作为阻断条件；真正门禁是 `CheckPrivacyApiAuth` 返回 `ret: 0, taskStatus: 1`。
5. 切到新标签页核对版本描述（≤200 字）、无需登录即可使用、仅在企业微信运行=否、采集用户隐私与审核速度（默认普通审核，不擅自消耗免费/付费加急），点「提交审核」后刷新版本管理页回读三态（线上 / 审核中+提交时间 / 开发版&体验版），再关闭 `ego-browser` 任务空间并将回执写入 `docs/releases.md`。

## 云函数依赖与部署红线（2026-12-29 事故复盘）

**事故教训**：`2026-12-25` / `12-26` 部署 `weatherBackfill`、`userRecords`、`feedback` 时，`deploy-records.js` 传 `InstallDependency: 'TRUE'` 在云端 `Nodejs16.13` 重装依赖。旧版 `wx-server-sdk@~2.6.3` / `@cloudbase/node-sdk@2.9.1` 经 `xml2js` 未锁版本的 `"sax": ">=0.6.0"` 自动拉取了要求 `node >= 22` 的 `sax@2.0.0`，导致线上这 3 个核心云函数冷启动即报 **`145 code exit unexpected`** 退出（天气回补、同步拉取和意见反馈全部受阻，而当时只看了 `Active` 和 sha256 回读，漏了 `Invoke` 冒烟）。

后续所有改动必须严守：

1. **禁止回退旧 SDK**：全部 10 个云函数必须声明 `wx-server-sdk >= 4.0.3`（无 `sax` 依赖）；`userRecords` 必须声明 `@cloudbase/node-sdk >= 3.19.1`，且 `cloudfunctions/userRecords/index.js` 必须保留 `storage.getUploadMetadata` 的 **POST** 签名兼容层（`node-sdk@3.x` 默认带 `method: 'put'`，直接透传会破坏小程序 `wx.uploadFile` multipart POST 上传）。由 `scripts/check-shared-sync.js` 的 `checkCloudSdkVersions()` 自动拦截。
2. **部署四步必做门禁**：每次部署任意云函数后，必须等状态变为 `Active`，再依次执行并通过：
   - `node scripts/deploy-records.js verify <fn>`（逐文件 sha256 一致 + 云端 `node_modules` `engines.node` 兼容 `Nodejs16.13`）；
   - `node scripts/deploy-records.js smoke`（全部 10 个函数真实 `scf:Invoke` 空对象 `{}` 冒烟，必须返回合法业务 JSON 且无 `errorCode` / `145`）；
   - `node scripts/deploy-records.js timeout-verify`（10 个函数超时与 `docs/cloud/timeouts.json` 一致）；
   - 只读核对 `weatherDaily` / `weatherBackfill` / `weatherForecast` / `advisorAgent` 环境变量键名（`QWEATHER_*`、`TENCENT_LBS_WEB_SERVICE_KEY`）无丢失。
3. **关键数据保护**：`weatherBackfill` 与 `userRecords` 是积温与账本同步生命线；任何涉及 `cloudfunctions/` 依赖或部署脚本的修改，不得只看 `Status: Active` 或静态单测就宣告上线成功。

## 踩坑文档与四层护栏（Single Source of Truth）

本项目踩坑记录统一维护在 [`docs/pitfalls.md`](docs/pitfalls.md)（`PF-001`–`PF-012`），并通过以下四层护栏自动执行：

1. **统一引擎**：`node scripts/pitfall-guard.js check --stage <cloud-deploy|frontend-compliance|data-weather|mp-upload|all>`（`list --stage <stage>` 查看该环节对应条款）。
2. **工具前实时拦截（PreToolUse Hook）**：`.agents/hooks.json` + `.agents/hooks/pitfall-pretool.js`，自动拦截旧 SDK 回退、删除 `userRecords` POST 签名兼容层、`cli upload -i /tmp/...`、`evaluate` 脚本点击提审按钮、直接打印 `.env`/`.wechatide-token` 以及未过校验的部署。
3. **提交前校验（Git Hook）**：`.githooks/pre-commit`（通过 `git config core.hooksPath .githooks` 启用），每次提交自动跑 `git diff --cached --check` 与 `pitfall-guard.js check --stage commit`。
4. **部署与发版门禁**：已接入 `scripts/deploy-records.js`、`scripts/check-release-ready.js`（规则 5 `pitfall-guard`）与 `scripts/regression-config.js`。

任何环节开始改动或发布前，先跑对应环节的 `pitfall-guard.js`；踩到新坑时按 `docs/pitfalls.md` 第六节同步补录文档、检查函数与回归单测。

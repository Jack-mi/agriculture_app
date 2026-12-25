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

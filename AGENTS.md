# Agriculture 项目补充规则

以下只补充本项目，不覆盖全局 `~/.codex/AGENTS.md` 和现有发布 skill。

## 一键发版

当用户只输入「发版」「一键发版」「上传体验版」「上传开发包」「ship」时，直接按
`.codex/skills/agriculture-ship/SKILL.md` 执行：提交当前全部本地改动、按需升版本、
跑门禁、上传微信开发包/体验版、把回执写入 `docs/releases.md`、提交并 push `main`。

不要提交公众审核，不要发布线上版本；提审和发布仍由用户自己在公众平台操作。

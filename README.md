# 谷雨记 · 种粮大户的农田电子账本

微信小程序（唯一形态）+ 微信云开发后台。离线优先：本地先写，联网后分集合逐条同步；
`wx.login` openid 静默建档，零注册；天气由云函数统一拉取（Open-Meteo，免 Key）。

## 目录

```
miniprogram/      小程序前端（原生 WXML/WXSS/JS，设计已定稿，UI 不改动）
cloudfunctions/   login（建档）/ weatherDaily（每日定时拉天气）/ weatherBackfill（回补）
docs/deploy.md    部署文档：AppID、云环境、集合、云函数、隐私配置、验收 checklist
docs/releases.md  唯一版本入口、跨会话上传顺序、审核与线上状态边界
docs/data-safety.md 用户数据、AI历史、加密备份与隔离恢复说明
docs/data-safety-status.md 已验证和未完成的交付状态
docs/logging.md    最小日志字段、数据库索引、查询清理与交付边界
docs/agri-factory.md agri factory：独立 plan/build、单 reviewer 增量复核，入口 tooling/factory/agri.sh
docs/agri-factory-issues.md agri factory 的已知问题、迭代方案与高优 TODO
design_handoff/   设计交付留档（高保真原型 + 说明）
PRD.md / MVP-PRD.md
```

## 快速开始

1. 按 `docs/deploy.md` 完成前置（真实 AppID + 开通云开发 + 建集合 + 部署云函数）。
2. 微信开发者工具导入本目录（根 `project.config.json` 已配 `miniprogramRoot` / `cloudfunctionRoot`）。
3. `miniprogram/app.js` 填入云环境 ID 后即完成接入。

用户数据按微信账号分集合同步；AI最终问答、请求、确认回执通过 `advisorAgent` / `userRecords` 保存。完整独立备份与真实发布状态请查数据安全文档，不把本机保存或代码检查当作已上云。

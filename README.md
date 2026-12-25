# 田祖记 · 种粮大户的 AI 参谋与农田电子账本

微信小程序（唯一形态）+ 微信云开发后台。离线优先：本地先写、按账号隔离、联网后分集合逐条同步；`wx.login` openid 静默建档（支持游客浏览与按需登录）；天气与实时预报走和风天气（预报 v1 + 时光机 v7 最近 10 天），逆地址解析走腾讯位置服务。

## 目录

```
miniprogram/                  小程序前端（原生 WXML/WXSS/JS，主包 + 5 个分包）
  pages/                      主包核心页面（参谋/地块/账本/我的、种植季/记账/农事/对话等）
  subpackages/plot/           圈地分包（手绘/边中点/绕地/教学/选点 + lib/ 专用模块）
  subpackages/finance/        财务二级页分包（报表/库存/周期/标签/回收站/账户/预算/负债等）
  subpackages/guide/          使用教程分包（guide 页 + 4 张教学截图）
  subpackages/feedback/       意见反馈分包
  subpackages/legal/          用户服务协议与隐私政策分包
  kb/                         内置农技知识库（与 advisorAgent/kb 保持逐字节一致）
cloudfunctions/               10 个云函数
  login/                      openid 建档、会话、资料、注销与教程重置门槛
  userRecords/                业务命令事务、AI 问答记录与地块边界事务
  advisorAgent/               多智能体参谋运行时（DeepSeek tool-calling）
  advisorChat/                自带 Key（BYOK）大模型代理
  weatherForecast/            10 天天气预报 / 逐小时 / 实时 / 腾讯地名解析
  weatherBackfill/            开季与手动历史天气回补（和风时光机近 10 天）
  weatherDaily/               每日 08:30 定时天气回补与订阅消息推送
  plotRecognition/            智能描线识别代理（未配置供应商时返回 not_configured）
  feedback/                   意见反馈写入（会话校验 + 北京自然日限频）
  accountCleanup/             每日定时清理到期注销账号及关联附件
docs/deploy.md                部署文档：AppID、云环境、集合、云函数、隐私配置
docs/releases.md              唯一版本入口、上传顺序、审核与线上状态边界
docs/cloud/timeouts.json      云函数 SCF 超时唯一真源（与各函数 config.json 对齐）
docs/data-safety.md           用户数据、AI 历史、加密备份与隔离恢复说明
docs/logging.md               最小日志字段、数据库索引与查询清理
docs/plot-boundary-plan.md    圈地产品、技术与验收方案
docs/agri-factory.md          agri factory 自动化研发流程说明
```

## 常用本地门禁

```bash
node scripts/check-miniprogram.js       # 页面/组件/路由/require/主包预算 + 共享模块与云配置守卫
node scripts/check-shared-sync.js       # 跨端/跨云 8 组共享副本 + 云函数 config.json 一致性
node scripts/check-kb-sync.js           # 知识库双份拷贝一致性
node --test miniprogram/tests/*.test.js # 全量 Node 单元测试
git diff --check                        # 空白与冲突标记检查
```

## 快速开始

1. 按 `docs/deploy.md` 完成前置（真实 AppID + 开通云开发 + 建集合 + 配置和风/腾讯 LBS 环境变量 + 部署云函数）。
2. 微信开发者工具导入本目录（根 `project.config.json` 已配 `miniprogramRoot` / `cloudfunctionRoot` 与 `packOptions.ignore`）。
3. 首次运行或更新依赖后执行「工具 → 构建 npm」（`geographiclib-geodesic`）。
4. `miniprogram/app.js` 已配置生产云环境 ID；本地修改未授权部署/上传前不自动触碰线上环境。

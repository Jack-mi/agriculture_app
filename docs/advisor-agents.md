# 农事参谋 · 多智能体系统设计

> 原则：**问答走大模型与确定性工具，核心数据零臆造**。简单记账/记活/待办槽位收集可走确定性零模型快路径（不消耗 AI 每日配额），专业问答与复杂分析走云函数多智能体运行时。架构参照 agent loop 语义（propose → validate → permission → execute → observe）。

## 运行时

生产环境是云函数 `advisorAgent`。支持单域直达（`bookkeeper` / `logger` / `agronomist`）与跨域总管编排（`orchestrator`）。总管只带 3 个子代理工具：`ask_bookkeeper`、`ask_logger`、`ask_agronomist`。三个子代理在同一次云函数里各跑自己的工具循环，不把全部工具塞进总管的上下文。

- **只读并发加速**：跨域只读查询（显式只读 `masHarness.eligible` 或隐式查询意图且无写意图 `masHarness.isImplicitReadOnly`）自动以 `readOnly: true`、`maxParallel: 2` 并行调度专家；含写入/起草意图的跨域任务仍以 `maxParallel: 1` 串行受控执行。
- **单轮多草稿与解释**：专家在起草成功且剩余预算与时间充足（`> 5s`）时，允许继续模型轮次以补充后续草稿或给出清晰核对说明。
- **多通道与韧性**：同时支持微信云开发 CloudBase AI 通道（`provider: 'cloudbase'` 或 `.tcloudbasegateway.com`，无需额外 `apiKey`）与外部 BYOK 通道；`callDS` 采集 `promptTokens` / `completionTokens` / `totalTokens` 到 `stageDurations`，对瞬时网络错误（`ECONNRESET` / `ETIMEDOUT` / `aborted`，排除主动超时与 4xx）支持最多 1 次短暂重试；追问建议 `suggestions.js` 在确定性路由或剩余预算不足时直接走上下文降级模板，模型调用子超时上限 4 秒。
- **拍照多模态**：支持田间病虫害/苗情识别（症状描述 + `kb_search`/`pesticide_check` 核验）、农资小票/过磅单/结算单提取起草、农药/化肥包装袋标签成分核查与 `agro_calc` 核算三类场景。

| 子代理 | 只管 | 工具 |
|---|---|---|
| 记账 | 收支记账（收入/支出）、赚了花了、财务报表、跨季投入产出复盘、农资换算、欠款销账、账户、库存、周期账、常用账、预算、记账/收入类型 | `query_costs`、`query_summary`、`query_finance`、`query_season_analytics`、`agro_calc`、`query_accounts`、`query_debts`、`query_recurring`、`query_templates`、`query_stock`、`query_stock_movements`、`query_budget`、`query_recycle`、`query_configuration`、`read_record`、`draft_cost`、`draft_grain_sale`、`draft_log_cost`、`draft_cost_update`、`draft_cost_remove`、`draft_cost_tag`、`draft_income_tag`、`draft_debt_settle`、`draft_recurring*`、`draft_stock_adjust`、`draft_preference` 及地块/种植季查询 |
| 记事 | 农活（含编辑已有日志）、记事类型、提醒和待办 | `query_logs`、`query_tasks`、`query_stock`、`query_stock_movements`、`query_recycle`、`read_record`、`draft_log`、`draft_log_cost`、`draft_log_update`、`draft_log_remove`、`draft_log_tag`、`draft_task*` |
| 农事决策 | 能不能打药、技术依据、生育期与有效积温、配药/施肥/播量核算、跨季农情复盘、开季收获、改播种时间/播量/整地、地块、选位置、改正某一天天气 | `kb_search`、`pesticide_check`、`query_growth_stage`、`agro_calc`、`query_season_analytics`、`query_weather`、`weather_forecast`、`query_recycle`、`read_record`、`draft_stage`、`draft_locate`、`draft_weather`、`draft_season*`、`draft_harvest`、`draft_plot*`、`memory_*` |

地图选点：子代理只起草确认卡，确认后手机打开地图，点一下才写入经纬度。云函数拿不到定位。自定义类型和手工改天气也是确认后由小程序写入。

模型调用次数单域最多 6 次、跨域共用最多 10 次（`MODEL_BUDGET = 10`），单次请求共享统一墙钟截止时间。

## 工具契约（云函数内实现，schema 校验）

- **只读**：`query_plots`、`query_seasons`、`query_logs`、`query_costs`、`query_tasks`、`query_weather`、`weather_forecast`、`kb_search`、`pesticide_check`、`query_growth_stage`、`agro_calc`、`query_season_analytics`、`memory_search`、`query_summary`、`query_finance`、`query_accounts`、`query_debts`、`query_recurring`、`query_templates`、`query_stock`、`query_stock_movements`、`query_budget`、`query_recycle`、`query_configuration`、`read_record`
  - `query_growth_stage`：基于 `kb/stages.js` + `weather`（支持 ≤3 天短缺口前后均值插值，返回 `missingDays`/`interpolatedDays`/`unfilledDays`）+ `stageCalib` 实时计算当前生育期、累计有效积温、距下一阶段积温及近 7 天天气概览。
  - `agro_calc`：确定性核算配药总量与兑水桶数（`pesticide`）、化肥袋数与折纯氮（`fertilizer`）、播量（`seed`）。
  - `query_season_analytics`：严格按冻结作用域汇总跨季/跨地块投入、每亩投入、分类占比、农事频次、产量、亩产、每斤成本、全季降雨与有效积温及同作物对比。
- **起草（权限门，农户在 App 里点确认才落库）**：`draft_*` 与 `memory_save`、`memory_forget`。模型永远没有直接写权限。删除类起草在客户端一律软删（进回收站 30 天可恢复），与手动删除同口径。
- **护栏（`guardReply`）**：严格拦截与地块证据不一致的面积及未核准用量；支持多块地合计总面积、`agro_calc` 核算面积、通用「每亩/1亩」单位换算语境以及已查知识库/核算依据匹配的化肥/播量/兑水用量白名单，避免误杀合法专业回复。

## 数据与隐私

- 云函数按 `_openid` 与冻结作用域过滤，农户只读自己授权范围内的数据；首页上下文（`home-scope.js`）仅注入允许范围内的地块、种植季（含品种、播量、生育期校准）与最多 10 条作用域过滤后的记忆，绝不泄露范围外信息；知识库（`kb/`）随包内置，不走库。
- 对话按微信账户存在本机，并同步到云端集合 `advisorThreads`（按 `threadKey` 查询，权限是仅创建者可读写）。模型上下文只带最近 12 条文本，不含工具轨迹。
- 提示词明确将用户自定义备注与历史记忆视为纯数据，防间接提示词注入。

## 失败语义

- 模型/网络失败：直说"参谋暂时连不上"，**不回落伪造回答**；已完成的权威汇总或草稿在后续解释超时时予以保留并显式标注 `recoveredFrom`。
- 确定性槽位快路径不扣减每日 AI 模型配额（`rateLimit` 仅在真正调用大模型前触发）。

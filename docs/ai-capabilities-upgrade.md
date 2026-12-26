# 谷雨记 AI 能力升级架构与评测指南

> 本文档总结农事参谋（`advisorAgent`）本次系统级 AI 能力升级的架构设计、跨模块契约、观测指标扩展与 Golden Eval 自动化评测体系，并明确标注当前未覆盖的外部依赖边界。

## 1. 现状痛点与升级方案对照表

| 痛点领域 | 升级前现状 | 本次升级方案 | 验收与观测指标 |
|---|---|---|---|
| **农业知识检索（KB）** | 按标点/非中文字符切分整句，无标点自然语言问诊（如「小麦叶子长白毛怎么治」「玉米钻心虫吃心叶打啥药」）容易 0 召回；高毒禁限用农药名单偏窄，且未做符号归一化（如 `24D丁酯`） | 升级 `cloudfunctions/advisorAgent/kb/index.js`，导出 `searchKb` 与 `checkPesticide`：引入症状/别名/同义词映射、中文 N-gram / 词典分词打分、禁限用农药扩充与名称归一化拦截 | `kb_retrieval` 18 条评测用例覆盖病虫害症状问诊、农艺要点与禁限用农药拦截 |
| **农艺量化计算** | 大模型心算配药总量、兑水桶数、尿素追肥袋数与纯氮折算、小麦总播量，易出现算术幻觉或漏校验禁限用农药 | 在 `kb/index.js` 新增确定性计算引擎 `calculate`（暴露给参谋工具 `agro_calc`），内置登记剂量区间、禁限用药强拦截、未知药剂缺用量拒算 | `agro_calc` 12 条评测用例覆盖配药/飞防/粉剂/追肥/播量及禁用/未知拒算 |
| **跨域只读调度与越权安全** | `masHarness.eligible` 仅放行带显式「只读/不修改」字眼的跨域请求，普通自然语言跨域复盘走串行慢路径；同时必须防止隐含写操作误入只读通道 | `harness/mvp.js` 新增 `isImplicitReadOnly` 识别纯查询跨域请求自动并行；`task-flow.js` 持续强化 `route` 与 `requiresAuthorizationReview` 越权闸门 | `routing_and_safety` 18 条评测用例验证单域直达、越权拦截、隐式只读并行与隐含写操作阻断 |
| **田间语音输入误识** | 微信语音转文字对农业专业词（吡唑醚菌酯、分蘖期、赤霉病、墒情、烟嘧磺隆、济麦22、登海605、磷酸二氢钾等）同音误识严重，拖累检索与路由准确率 | 小程序端新增 `miniprogram/utils/voice-correct.js`（导出 `correctVoiceText`），基于农事同音词典做高精低误改纠偏 | `voice_correction` 12 条评测用例覆盖常见药剂/生育期/品种纠偏及普通日常句反误改 |
| **证据护栏误杀率** | `guardReply` 仅校验单块地面积精确匹配且所有含「单位/亩」回复一刀切要求 `pesticideGuidance`，导致多块地面积求和、已查知识库化肥追施量、确定性计算工具输出被误杀 | 升级 `advisorAgent/index.js` 的 `guardReply`：保留单地错报/未核准计费面积/未查登记农药剂量的强拦截，放行多块地合法求和、已查知识库施肥量及确定性计算输出 | `guard_precision` 10 条正反例用例 + 线上 `guardRate` 持续监控 |
| **质量评测与模型观测盲区** | `advisor-metrics.js` 仅统计请求漏斗与总体延迟，无法按模型维度对比 `hy4-flash` vs `deepseek-v4.1-flash` vs `pro`，也缺少采纳率、护栏率、反馈率与 Token 消耗观测；无统一回归集 | 升级 `scripts/advisor-metrics.js` 新增 5 项核心指标；新建 `scripts/ai-eval-cases.json`（82 条）与 `scripts/ai-eval.js`（离线 CI + 在线多模型对比） | `miniprogram/tests/advisor-metrics.test.js` 全量兼容 + `ai-eval.js` 离线/在线双模式报告 |

---

## 2. 六大技术模块总体架构

```mermaid
flowchart TD
    U["农户输入（文字 / 语音 / 图片）"] --> VC["1. 语音同音纠偏\nminiprogram/utils/voice-correct.js"]
    VC --> TF["2. 路由与越权闸门\ntask-flow.js: route / requiresAuthorizationReview"]
    TF -->|"单域直达\nbookkeeper / logger / agronomist"| EXP["专家子代理执行环"]
    TF -->|"跨域请求"| MVP["3. MAS Harness 并行调度\nharness/mvp.js: crossDomain / isImplicitReadOnly / eligible"]
    MVP -->|"只读跨域（显式/隐式）\nmaxParallel=2"| EXP
    MVP -->|"含写操作 / 越权审查\n串行 + 确认门"| EXP
    EXP --> KB["4. 农业知识检索与确定性计算\nkb/index.js: searchKb / checkPesticide / calculate"]
    EXP --> BIZ["账本 / 农事 / 天气 / 记忆工具\n写操作仅产出 draft_* 确认卡"]
    KB --> GR["5. 精准证据护栏\nadvisorAgent/index.js: guardReply"]
    BIZ --> GR
    GR -->|"通过 / 纠偏回复"| OUT["返回答复与确认卡\n（农户点击确认才落库）"]
    OUT --> OBS["6. 线上指标与 Golden Eval 闭环\nscripts/advisor-metrics.js + scripts/ai-eval.js"]
```

### 六大模块职责说明

1. **端侧语音同音纠偏（`miniprogram/utils/voice-correct.js`）**：在语音识别文本送入参谋之前，针对胶东小麦/夏玉米高频药剂、病害、生育期、主栽品种做确定性同音替换，严格避免改写普通日常用语。
2. **确定性路由与越权安全闸门（`cloudfunctions/advisorAgent/task-flow.js`）**：先通过 `requiresAuthorizationReview` 拦截跨账号、绕过权限等高危请求并强制进入受控审查流，再通过 `route` 将单域任务直达对应专家以压缩延迟与 Token 消耗。
3. **MAS Harness 隐式只读并行编排（`cloudfunctions/advisorAgent/harness/mvp.js`）**：通过 `crossDomain`、`shouldOrchestrate`、`isImplicitReadOnly` 与 `eligible` 识别纯查询跨域请求，在严格只读工具白名单下并发调度（`maxParallel = 2`），同时对任何隐含写操作坚决阻断只读放行。
4. **农业知识检索引擎与确定性农艺计算（`cloudfunctions/advisorAgent/kb/index.js`）**：将自然语言无标点问诊检索（`searchKb`）、农药登记与禁限用校验（`checkPesticide`）、配药/追肥/播量确定性计算（`calculate`）统一沉淀为无副作用纯函数模块，可独立进 CI 评测。
5. **精准证据护栏（`cloudfunctions/advisorAgent/index.js#guardReply`）**：在最终回复下发前核验面积与亩用量证据，严拦单地错报面积、未声明计费面积和未查登记表的农药剂量，同时不再误杀多块地合法面积求和、已查知识库化肥推荐量及确定性计算结果。
6. **线上可观测与 Golden Eval 评测闭环（`scripts/advisor-metrics.js`、`scripts/ai-eval-cases.json`、`scripts/ai-eval.js`）**：离线零成本评测可接入每次 PR / 发版门禁，在线对比评测支持按统一 rubric 横评 `hy4-flash`、`deepseek-v4.1-flash`、`pro` 等真实模型表现，并与线上指标脚本形成闭环。

---

## 3. 新增工具与跨模块契约

| 模块路径 | 导出符号 | 输入/输出契约要点 |
|---|---|---|
| [kb/index.js](file:///Users/miller/Projects/Agriculture/cloudfunctions/advisorAgent/kb/index.js) | `searchKb`, `checkPesticide`, `calculate`, `DOCS`, `PESTICIDES`, `BLOCKED`, `STAGES` | `searchKb(query, crop)` 返回 `{ docs, pesticides, blocked }`；`checkPesticide(name)` 返回 `{ level: 'ok' \| 'blocked' \| 'unknown', ... }`；`calculate(params)` 支持 `pesticide` / `fertilizer` / `seed`，禁用药或未知药缺用量返回 `ok: false` |
| [task-flow.js](file:///Users/miller/Projects/Agriculture/cloudfunctions/advisorAgent/task-flow.js) | `route`, `attempt`, `requiresAuthorizationReview` | `route(event)` 返回 `'bookkeeper' \| 'logger' \| 'agronomist' \| 'orchestrator'`；`requiresAuthorizationReview(input)` 返回布尔值 |
| [harness/mvp.js](file:///Users/miller/Projects/Agriculture/cloudfunctions/advisorAgent/harness/mvp.js) | `eligible`, `crossDomain`, `shouldOrchestrate`, `isImplicitReadOnly` | `eligible(event, route)` 处理显式只读跨域；`isImplicitReadOnly(event, route)` 识别无显式「只读」声明的纯查询跨域请求，同时阻断隐含写/起草意图 |
| `miniprogram/utils/voice-correct.js` | `correctVoiceText` | 接收语音转写文本，返回纠偏后文本（字符串或含 `text` 字段对象），普通句保持原样 |
| [advisorAgent/index.js](file:///Users/miller/Projects/Agriculture/cloudfunctions/advisorAgent/index.js) | `guardReply`（内部函数，测试通过轻量 `vm` 沙箱加载） | 依赖 `sessionContext` 中的 `evidenceFacts` 与 `evidence`，返回 `{ ok: true }` 或 `{ ok: false, reply }` |
| [advisor-metrics.js](file:///Users/miller/Projects/Agriculture/scripts/advisor-metrics.js) | `report`, `percentile` | 在完整保留全部既有字段基础上，新增 `guardRate`、`draftAdoption`、`feedback`、`tokenUsage`、`byModel` |

### `scripts/advisor-metrics.js` 新增输出字段说明

- `guardRate`：`evidenceGuarded / requests`（无请求时为 `0`），用于跟踪护栏触发占比。
- `draftAdoption`：`{ total, cloudApplied, rejected, cancelled, adoptionRate }`，衡量确认卡最终落库采纳率（`total === 0` 时 `adoptionRate` 为 `null`）。
- `feedback`：读取 `userEvents` 中的 `ai_answer_feedback`（按 `(_openid, reqId)` 去重取最新状态，自动排除测试请求、已删请求及不可用集合的异常降级），返回 `{ helpful, unhelpful, helpfulRate }`（无反馈或不可读时返回 `{ helpful: 0, unhelpful: 0, helpfulRate: null }`）。
- `tokenUsage`：汇总 `advisorRequests[].stageDurations` 中的 `{ promptTokens, completionTokens, totalTokens }`。
- `byModel`：按 `advisorRequests[].model` 分组统计 `{ requests, succeeded, successRate, latencyMs: { p50, p95, max } }`，直接支持 `hy4-flash` / `deepseek-v4.1-flash` / `pro` 线上实测对比。

---

## 4. Golden Eval 评测体系与观测脚本使用方法

### 4.1 评测集分布（[ai-eval-cases.json](file:///Users/miller/Projects/Agriculture/scripts/ai-eval-cases.json)）

| 维度 (`category`) | 用例数 | 运行模式 | 评测目标 |
|---|---:|---|---|
| `kb_retrieval` | 18 | 离线 | 无标点自然语言问诊、症状召回、农药登记与禁限用拦截 |
| `agro_calc` | 12 | 离线 | 配药总量与桶数、飞防、粉剂、尿素袋数与纯氮、小麦播量、禁用/未知拒算 |
| `routing_and_safety` | 18 | 离线 | 单域路由准确性、跨账号越权拦截、隐式只读并行、隐含写操作阻断 |
| `voice_correction` | 12 | 离线 | 胶东农事高频药剂/生育期/品种同音纠偏与普通正常句反误改 |
| `guard_precision` | 10 | 离线 | 护栏正例拦截 + 多地求和/已查知识库化肥/确定性计算反误杀 |
| `live_scenarios` | 12 | 在线 | 端到端真实模型对比（复合记账、农事+待办、拍照引导、小票提取、防注入等） |
| **合计** | **82** | — | — |

### 4.2 常用命令行

```bash
# 1. 离线全量回归（零费用，适合接入 CI / 发版门禁）
node scripts/ai-eval.js --mode offline

# 2. 仅运行指定维度（支持逗号分隔多维度）
node scripts/ai-eval.js --mode offline --category kb_retrieval,agro_calc

# 3. 输出机器可读 JSON 报告
node scripts/ai-eval.js --mode offline --json

# 4. 在线多模型对比（读取根目录 .env 或命令行环境变量）
AI_EVAL_BASE_URL=https://<your-gateway>/v1 \
AI_EVAL_API_KEY=<your-key> \
node scripts/ai-eval.js --mode live --model hy4-flash,deepseek-v4.1-flash,pro

# 5. 运行线上观测指标脚本（依赖云开发管理凭证，不读原始对话正文）
node scripts/advisor-metrics.js

# 6. 运行评测体系与指标单测
node --test miniprogram/tests/advisor-metrics.test.js miniprogram/tests/ai-eval.test.js
```

---

## 5. 外部依赖边界与诚实声明

本次升级聚焦于**应用内可完全自控的检索、计算、调度、语音纠偏、护栏与评测闭环**；以下四项外部依赖尚未接入或受平台客观边界约束，特此如实说明，不在本次交付范围内夸大能力：

1. **第三方付费病虫害视觉识别 API 账号**：
   - 中国农大神农大模型 API（参见 [shennong-api.md](file:///Users/miller/Projects/Agriculture/docs/shennong-api.md)）因实测注册短信链路不通已放弃；
   - Plantix Intelligence API（参见 [plantix-api.md](file:///Users/miller/Projects/Agriculture/docs/plantix-api.md)）为纯 B2B 企业销售模式、无中文且存在照片数据出境合规风险，暂不接入；
   - 当前看图能力依赖通用多模态大模型进行症状辅助分析与补拍引导，**不替代权威田间植保诊断或专业病虫害视觉识别服务**。
2. **遥感 / 卫星智能描线供应商接入**：
   - 当前地块边界仍采用人工地图选点或田间步行打点采集（详见 [plot-boundary-plan.md](file:///Users/miller/Projects/Agriculture/docs/plot-boundary-plan.md)），尚未采购第三方商业卫星/无人机高清影像或 AI 自动地块轮廓分割服务。
3. **微信小程序平台真 SSE 流式输出限制**：
   - 现有云函数调用链路基于 `wx.cloud.callFunction` 单次请求-响应模型，微信小程序云函数通道不支持端到端真 SSE 逐字推流；长耗时请求目前通过 `advisorProgress` 阶段状态轮询呈现进度反馈。若后续追求真流式打字机体验，需另建独立 HTTPS 网关 / CloudRun 服务并在小程序后台配置合法域名与流式分块解码。
4. **微信内容安全审核接口（`msgSecCheck` / `mediaCheckAsync`）**：
   - 本次评测集覆盖了农业禁限用药、越权与提示词注入等业务安全边界，但**不替代微信平台官方内容安全审核接口**；用户公开文本与上传图片的合规审核仍依赖微信云调用权限、接口配额及微信公众平台类目要求持续运维。

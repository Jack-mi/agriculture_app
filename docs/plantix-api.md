# Plantix Intelligence API（PEAT GmbH）接入调研 · 2026-10-13

> **状态：技术可行、商务不建议现在接入**。契约与我们 advisorAgent 外援工具槽位同构，但只走企业销售（无自助注册/无公开定价）、不支持中文、照片数据出境德国，三项叠加对现阶段不划算。文档建档备查。
> 来源：plantix.net 官方 Plantix Intelligence 页与公开 OpenAPI 规范（b2b.plantix.net/openapi.json，2026-10-13 实测抓取）。
> 起因：小红书《挑战拆解100个AI项目 No.30 Plantix》（347聊AI）拆解笔记，用户批注「我们能接入吗」。

## 1. 平台提供什么

Plantix Intelligence = API Toolkit + Crop Insights + Demand Creation 三支柱，我们只看 API Toolkit：

| 端点（base `https://b2b.plantix.net`） | 能力 | 与谷雨记的关系 |
|---|---|---|
| `POST /v1/image-analysis` | 作物病虫害图片诊断：multipart 传图，返回诊断列表+置信度+症状/ taxonomy/对比图 | ★ 直接命中「拍照识病虫害」空缺；81 种作物含 wheat/maize/rice/soybean |
| `GET /v1/pathogens` | 病原库（按国家/作物/类别过滤） | ▲ 可做 kb 补充，但我们 kb_search 已有 |
| `GET /v1/library-recommendations` | 治疗建议库，支持 `legality_country` 按国家合法性过滤 | ▲ 与 pesticide_check 定位重叠；中国是否覆盖未知（需 Key 实测） |
| `GET /v1/fertilizers/calculation(-bags)` | NPK 用量/购肥袋数计算 | △ 纯计算，本地几十行代码可复刻，不值得买 |

## 2. 接入契约（OpenAPI 实测要点）

- **鉴权**：header `x-api-key`（无自助申请入口，官网仅「Book a demo」企业销售通道；公开资料提到 3 档 licencing 定价，无价格表）
- **调用**：multipart/form-data 传图 + 可选 `crop`（81 种枚举）过滤；响应为诊断 JSON（falconV2Analysis schema）
- **语言**：`Accept-Language` 支持 ar/bn/de/en/es/fr/gu/hi/id/kn/ml/mr/or/pa/pl/pt/ta/te/ur/vi 共 20 种——**无中文**，诊断与建议文案需经混元翻译/转述一层
- **官方自述精度**：真实田间图 ~73–74%，精选测试集 ~95%
- **错误语义**：非作物图片/图片质量问题有自定义错误；enum 会扩，客户端需容忍未知值

## 3. 接入评估（对照神农调研的同一张表）

技术面与神农结论一致：若接入走「参谋外援工具」方案（混元编排不变，诊断做成 advisorAgent 新工具），不动深度合成类目材料。但四个实际障碍：

1. **账号**：纯 sales-led，需商务谈判+跨境合同，体量不匹配；神农至少理论上有自助注册（虽实测走不通）。
2. **语言**：无中文，所有返回内容要二次加工，错误率与话术口径风险转嫁给我们。
3. **数据合规**：农户田间照片（可能带位置）传德国服务器 = 数据出境，个人信息保护法出境评估/告知同意成本高，小程序主体难承接。
4. **病害谱适配**：模型主训练集为印度田间数据；中国小麦/玉米主病害（赤霉病、条锈、草地贪夜蛾等）覆盖情况无法在无 Key 情况下验证。

## 4. 竞品能力地图（Plantix/Agrio/Nuru/xarvio/Cropwise → 谷雨记要不要）

| 能力 | 来源标杆 | 我们现状 | 判断 |
|---|---|---|---|
| 拍照识病虫害 | Plantix / Nuru | **真空缺**（参谋只能文字问诊；神农放弃后无供应） | 要，第一优先；继续找国内可自助接入的供应（百度/阿里植物病虫害 API、神农修复后再试） |
| 建议→执行→效果闭环 | Plantix 短板（官方承认建议到效果缺闭环） | **我们的结构性优势**：账本+农事日志+产量都在库内 | 要主动做成卖点：诊断→打药记录→成本→产量回升，跨季验证建议有效性 |
| 区域病害预警 | Crop Insights / xarvio | 有地块位置+每日天气，无预警 | 轻量做：基于气象规则的单点预警（如小麦扬花期连阴雨→赤霉病风险提醒），不买数据 |
| 施肥计算器 | Plantix fertilizer API | 无 | 本地复刻 NPK 计算即可，零采购 |
| 离线边缘推理 | Nuru | 小程序做不到端侧大模型；账本已离线优先 | 诊断走云端+失败重试即可，不追端侧 |
| 卫星/遥感监测 | Agrio / Cropwise | 无 | 规模不匹配，不做 |
| 农资需求触达变现 | Demand Creation | 无商业化 | 记录备查，等留存验证后再谈 |

## 5. 下一步（如需推进）

- [ ] 国内供应盘点：百度智能云/阿里云病虫害识别 API 的自助接入与价格实测
- [ ] 气象规则预警原型：小麦赤霉病一条规则走通「天气数据→参谋提醒」
- [ ] （低优先）若真要试 Plantix：官网 Book a demo 询价，实测中国作物诊断质量与 `legality_country=CN` 覆盖

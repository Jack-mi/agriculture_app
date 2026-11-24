# 田祖记 · AI 核心全模块改版 PRD

> 文档版本：v2.0-r4 实施合同草案 · 2026-11-05
>
> 交付目的：直接指导完整前端设计稿、原生小程序交互和对应后端操作逻辑的生成。
>
> 状态：规格及实现持续集成中；已完成的本地、模拟器及真实云验收与未完成项目见§0.3、§7.7。不是整版验收、真机通过或正式上线的声明。
>
> 本文在现有 PRD 文件中更新。原 v1.1 对外介绍完整保留于末尾历史附录，不重置任何未提交代码，不覆盖 v3/v4 设计稿。
>
> 阅读优先级：用户最新明确纠正与冻结边界 → 本文实施合同 → 现有业务数据兼容约束 → v4 视觉参考 → 历史附录。视觉简化不能删减业务能力；历史说明中的版本、上线状态和分期不作为当前实施指令。

## 0. 本次纠正与完整范围

### 0.1 用户四项反馈的落实

| 用户明确反馈 | 本 PRD 的定案方向 | 对应实施合同 |
| --- | --- | --- |
| 田间、回家补账、收粮结款时，不读教程能完成非常关键 | 默认用户没耐心读说明、可能单手操作和弱网；把场景完成而非学习产品作为验收目标 | §1、§5、§6、§9 |
| 整个产品核心价值都围绕 AI 展开 | 纠正此前把 AI 价值主要压缩成录入效率、把 AI 定位成可有可无工具的表达。AI 是意图理解、查询、农技参考、任务办理与跨季复盘的核心；图形界面是其事实查看、核对与可控执行界面 | §1.1、§3、M01/M02/M03 |
| 少输入、少找记录主要体现于 harness 架构吗 | 主要由参谋 harness 的上下文、工具选择、追问、草稿、回执与恢复保证；还依赖可信业务服务及前端呈现。不能只改提示词，也不能只改页面 | §3.1–§3.8、§4 |
| 默认农户不懂财务，也要帮他算明白，交互不能复杂 | 用“花了多少、卖了多少、钱到没到、还欠多少、家里剩多少”的语言；保留财务能力，但不要求理解应收应付、借贷或先配置账户体系 | §2.3、M05–M11、G07/G08/G09 |

### 0.2 已确认边界，不重新讨论

- 首页原有绿色农历顶图整体保留：农历日、日期、节气、农谚、天气行、本月净收。数据仍由真实日期、天气和确定性账本汇总提供；本次不重绘、替换或改成新天气卡。
- 2026-11-07 用户追加覆盖：首页天气默认用户当前位置，不再取第一块在种地/旧测试地坐标；启动调用微信定位，拒绝/失败时显示可点击定位图标，支持重试、手动地图选点和定位设置。首页天气位置只在会话内使用，不改地块位置或种植季历史天气。CSV导出全链删除，报表仅今年/指定季/本月/全部，不保留“当前筛选”第五入口；账本筛选仍用于账本与问这些账。
- 定位失败交互参考：Ant Design X《生成过程确认》“生成失败”L53要求失败原因和可执行重试；本地快照8b76d6a，仅采用设计原则，不将其组件API套用到原生小程序。2026-11-07本地571项测试及26页面/2组件检查通过；原生专项three-fixes-native-1794013150270核验四范围、无导出和首页入口共5项通过。前轮1794013075491因首页既有自动补天气改变weather指纹失败，失败证据保留；新专项分开核验报表全指纹、首页后台天气刷新及刷新后稳定指纹，其他业务全程不变。GPS已取到，当前天气真实成功仍未签收：原weatherForecast增量部署任务待开发者工具确认，0.14.6尚未上传。
- 天气最新状态覆盖上述历史等待：原cc9ef1fe增量任务终态success，weatherForecast3文件云端与当时源码一致、Active10秒；真实GPS成功但公开forecast返回badargs，home-weather-real-1794016830248保留失败。公开字段白名单可能拒绝微信附带userInfo；最小补丁忽略userInfo，仍仅信getWXContext.OPENID且拒绝plotId等业务字段，34项边界测试通过。新补丁任务confirmation_cloud_fn_inc_deploy_55b9c826-1ac5-4335-9a95-271b1a5ff1b2等待原生确认，未重发/绕过；该因果尚需补丁部署后真实同坐标请求验证，不能称当前位置天气已通过。
- 天气失败继续保留：55b9c826任务success、3文件与候选一致后，home-weather-real-1794017350088仍badargs；原生network确认客户端只发送mode/lat/lng/coordinateSystem，userInfo只是先前待验证假设，不能称已确认根因。新增parameterIssue/unsupportedFields仅返回拒绝字段名、不回传值/身份；27项边界测试通过，诊断代码任务confirmation_cloud_fn_inc_deploy_b5bb8b49-e348-46c5-b11a-865296849a0d仍待确认。GetFunctionLogs首个RequestId参数被拒，改FunctionRequestId只读查询返回0日志，不把空日志当没有错误。
- 2026-11-07天气诊断已确认：b5bb8b49任务success、云端3文件读回一致；原请求24db389a-146c-40ab-86dd-53ef1eca6045返回parameterIssue=unsupported_fields、unsupportedFields=[tcbContext]。这是微信云调用平台附加字段导致误拒，非定位失败或Open-Meteo上游故障。补丁仅忽略tcbContext元数据，不用它或userInfo提供身份/坐标，缺可信OPENID仍拒绝、私人业务字段仍拒绝，新增反例后604项本地全部通过。修复任务confirmation_cloud_fn_inc_deploy_2d797997-d4d2-4d5d-8675-cc299ee91f09已提交待原生确认，真实天气成功仍需部署后的同坐标实测。
- 最新真实天气结果：2d797997任务终态success，weatherForecast3文件逐字与候选一致、Active10秒；home-weather-real-1794018238467实测微信GPS→公开只读forecast→首页天气行通过，16天真实预报、同坐标重读和首页行一致，显示“当前位置 · 预报14–20℃ · 今天有雨9.4mm”。完整原业务指纹不变、未改地块位置或往季天气、未使用测试地坐标。该结果只证明开发者工具当前GPS链，不签收手机GPS/权限、地图手选或游客真机。userRecords最新领域10文件读回一致、Active30秒；advisorAgent同源删季领域补丁任务4a92e472-7eaa-4787-bfc7-2667cf848b85仍待确认，其他原部署均未重发。
- advisorAgent领域部署状态更新：4a92e472任务success，16文件云端逐字读回一致且Active60秒；userRecords与weatherForecast的上述读回同为本轮源码。完整候选回归runs/2026-11-07T02-29-55-209Z-11a9a4d0的604项及静态/知识库/文档/版本检查通过，29份原生编译输入28份复用/季页1份新编译、四Tab真实导航截图通过，G0/G1通过而G2/G3仍blocked，releaseAllowed=false。未把原生片段回执自动覆盖全部业务/真机用例，也未上传0.14.6。
- 首页原先已删除的提醒横条和底部 sug 均不恢复。待办业务继续保留，不把删除横条理解成删除预警或任务。
- 四一级 Tab 保留“今天、账本、地块、我的”。今天顶图下恢复最早绿色“跟参谋说”入口卡，点击进入独立 AI 页；首页不再内嵌聊天、上滑或放输入框。回首页保留位置，再进入保留范围、文本与会话。
- 账本六工具保留原名和顺序：报表、欠款、库存、预算、资金账户、资产负债；周期账、完整筛选、三视图、连续补账和固定记账保留。
- 所有已有录入算法、类型、常用账、附件、结款、农事、天气、收获、往季更正、删除恢复、账号隐私能力保留。删除整块地的现有永久性边界与软删一季必须分开说明。
- 图形交互允许独立完成确定性业务，但不改变产品 AI 核心定位。用户不必为每次点击再聊一遍。
- 往季可补记和更正，写回原季；不混入当前季、不重开两个在种季。
- 完整开发、统一集成验收、一个完整体验候选；不以模块分批交付。独立模块有界并行，共享代码唯一负责人。
- 当前执行目标已由用户明确升级为全模块完整落地；本文不是新增部署/上传/提审授权。按用户已确认范围实现、验证与交付；不自动提审、发布、扩大权限或开启定时推送。
- 本轮不新增会员/额度收费体系、手机号登录、多人协作、交易商城、银行直连、传感器、遥感、自动植保诊断或泛社交。

### 0.3 当前证据与缺口

2026-11-08用户调整验收范围：今后手机真机测试不再要求，当前0.14.7同样不因此阻塞。下文历史“手机/真机待验”仅保留未做事实，不再是必过项；不自动要求手机截图或推送预览。模拟器页面、金额/库存/同步/账号隔离、真实业务及云端接口验收仍保留；缺实体双设备不作为门禁，跨端并发与账号隔离不变量仍验证。取消验收不是测试通过，未测风险明确保留。

以下为2026-11-08更新的核对入口。§0.2与发布记录中带日期的历史结果保留失败与修复过程，不以旧快照覆盖此表；逐场景验收仍以§7.7和原回执范围为准。

| 证据类别 | 当前核对 | 能证明什么 / 不能证明什么 |
| --- | --- | --- |
| 页面清单 | miniprogram/app.json 共 26 个页面 | 存在真实路由；不证明所有场景已完成 |
| 包内版本 | miniprogram/utils/build-version.js 为0.14.7；原上传task已于2026-11-08 16:11:40 success，包1,296,213字节，当前上传输入hash一致 | 新完整待验包已上传；官方体验标记/二维码与手机/完整验收仍未核验，未提审/发布 |
| 参谋链路 | advisorAgent 的总管及三领域工具循环、chat.js 的草稿与 executeConfirmed、userRecords 动作回执 | 已有可复用实现；工具声明不等于所有字段/业务都已覆盖 |
| 范围计算 | utils/ledger-range.js 的 normalize/summary/snapshot | 已有统一范围基础；需验发送快照、账户范围和云端全部分页 |
| 数据闭环 | store.js 的收获关联、软删恢复、天气手工值、库存及 outbox | 已有底层基础；不以源码存在替代真实链路测试 |
| v4 稿 | docs/design/田祖记-RICH完整视觉设计稿-v4.html | 视觉与固定示例参考；不是后端事实或验收凭据 |
| 历史测试 | 用户此前提供的基线和上轮记录 | 仅历史；本文不重新宣称当前所有测试或云端通过 |
| 产品效果 | 尚未取得本轮新访谈/行为对照 | 使用频率、减负、复访、农技效果仍待试用验证 |
| 最新本地及编译 | run 2026-11-08T08-07-10-611Z-8b1ecf1a：621项测试及静态/KB/版本/文档通过，上传配置排除测试后29份编译重新通过、四个Tab实测通过；冻结输入未变 | 本地门禁与Tab可达；G2/G3仍blocked，完整场景、手机或双设备未签收 |
| 本轮真实业务补验 | 收获两销售/分笔结款/下一季/旧季更正、三季分摊、天气保存缺测、农事库存任务及周期分期分别有定向回执 | 部分链真实落云、原业务保留、测试对象清理；原生picker受控事件、只读排版样例与领域夹具必须分别标明，不冒充全部真人流程 |
| 排版修复 | 周期页320/375宽三状态；库存/欠款/回收站375宽只读样例；库存金额及删除恢复handler保持原编号 | 修复已核截图，不写业务；库存/回收站320宽及大字体因CUA noWindowsAvailable未补验，手机仍未验 |

仍须完成：§7.7右列的真实场景与错误状态、离线/附件/双设备、手机位置/输入/语音权限、全模块视觉签收及包含最新修复的统一候选交付与官方体验二维码。AI运行时由另一会话负责，合流按当前文件及原请求核对，不复制另一套执行链。无当前证据的项目保持未验，不用测试总数或开发包上传成功冲销。

## 1. 产品定位、场景与成功结果

### 1.1 核心定位

田祖记是围绕农户自身地块、种植季、天气、农事与经营记录工作的 AI 参谋。

核心闭环是“表达眼前需求 → AI 查询已有依据与识别缺口 → 给参考或拟操作 → 用户核对 → 安全执行 → 原记录与回执可查 → 再查询、复盘与计划”。记录系统是 AI 的事实基础，不是要求用户先维护完整档案才获得 AI 帮助。

AI 核心价值包括：理解农户日常说法、跨记录查询与解释、结合资料和地块辅助农技判断、持续对齐上下文、把多步事情拆成可核对操作、识别不确定性并安全办理。少输入、少寻找、低纠错成本是其中的重要体验要求，不是价值的全部。

不把用户变成财务人员或模型提示词操作员；也不以 AI 对话时长、工具调用数或卡片数量衡量价值。

### 1.2 目标人群与场景合同

当前作物仍是小麦、玉米；个人微信账号隔离，不假装家庭成员跨账号共享。

| 场景 ID | 时刻 / 用户意图 | 最短合理路径 | 成功结果 | 约束 |
| --- | --- | --- | --- | --- |
| J01 | 田间干完，想记农活或费用 | 首页说/写 → 核对卡 → 确认 | 对应季原记录、本机保存回执 | 单手、大字、语音可取消；不强填财务 |
| J02 | 回家补账、多季共用费用 | 账本/参谋 → 日期与分摊核对 → 保存 | 原总额只计一次，各季份额精确 | 保留键盘、模板、连续补账 |
| J03 | 查上次何时干了什么、这季花了多少 | 指定范围提问 → 结论与来源 → 原记录 | 完整统计与可定位记录一致 | 未同步内容明确标本机；缺口不补造 |
| J04 | 作业前看天气和农技参考 | 问这块地/季 → 查天气和资料 → 条件性参考 | 依据、缺测、风险与下一步清楚 | 不能承诺诊断/精确作业处方 |
| J05 | 收粮、部分卖粮、部分到账 | 收获/参谋 → 分别核对收获、售出、结款 → 确认 | 季产量、卖粮原账、剩余款分开 | 不把收获自动视为全部销售 |
| J06 | 下一季开始后更正旧季 | 往季 → 编辑/参谋 → 差异核对 → 保存 | 原季更新，当前季不变 | 不重开已结束季；旧关联不猜 |
| J07 | 弱网、失败、换范围、换账号 | 保留输入/查回执/重试或手填 | 不丢、不重写、不串号 | 停止界面等待不等于取消云任务 |
| J08 | 第一次进入，不会用财务工具 | 游客浏览 → 说需求或建地 → 实质写前登录 → 核对 | 第一条真实记录 | 不强制昵称、定位、预算、库存期初、账户设置 |

### 1.3 不读教程的具体产品规则

- 每个主按钮说明结果，不要求先选内部角色或技术功能；角色对用户统一为“农事参谋”。
- 已有入口参数提供地块/季/日期时直接带入，显示可改摘要；对象歧义才问。
- 常规草稿一张核对卡、一处确认；用户修正后只核对变化，不重复展示整张空表单。
- 用户未提供可选字段时允许空；必需字段缺失就近问，不用默认假数据填满。
- 类型选择、记录与查账可直接使用，不先配置分类、账户、预算和库存体系。
- 单手主操作在底部可达，图标有可读名称；长按/上滑不能是唯一入口。
- 财务细节逐步展示；已有非默认值、风险和保存失败不能藏在折叠里。
- 空状态只描述“尚未记/未知”，不说没有费用、没有农活或没有风险。

## 2. 信息架构与前端生成总合同

### 2.1 一级页面分工

| 一级页面 | 首要任务 | AI 介入 | 固定区域 |
| --- | --- | --- | --- |
| 今天 | 查看与记录眼前事，一点进入参谋 | 原绿色 AI 入口卡 → 独立聊天，共用运行时 | 原顶图、Tab；入口与业务区独立滚动 |
| 账本 | 看明白钱和原记录 | “问这些账”轻入口，继承完整筛选快照 | 固定记一笔、Tab |
| 地块 | 确认对象，管理当前季和往季 | “问这块地/季”按需打开统一参谋 | 一级 Tab；对象身份不丢 |
| 我的 | 资料、保存状态、隐私与账号 | 能力/历史/记忆管理，无常驻输入 | 一级 Tab；风险操作独立流程 |

二级业务页使用原生返回；首页参谋展开仍保留“今天”回工作台。独立聊天页保留旧入口、历史和返回来源。只读图形结果和手填不需要为了证明“AI 核心”而额外请求模型。

### 2.2 所有设计稿必须输出的画面和状态

生成输入以本文为行为真值，v4 仅作品牌、间距与布局参考。必须提供：

1. 26 路由完整页面，不用一个“功能说明弹窗”冒充页面；二级页可滚动、可返回。
2. 今天参谋收起/展开、会话历史/范围、草稿新增/编辑/拒绝/确认/已保存、语音核对、图片补充、请求失败/超时/结果查询。
3. 账本完整筛选、三视图、日详情、连续补账、无结果、长列表和共用账原详情。
4. 季详情四内容区、季信息、往季更正、天气手工修正、收获/销售/结款分开、删除恢复冲突。
5. 资料失败、登录/游客、同步待传/失败/冲突、订阅待登记、账号注销处理/撤销/已注销。
6. 320/390/430 宽、较大文字、键盘/安全区、弱网、权限拒绝和无定位。设计演示使用明确样本，不发送私人截图和账目给外部模型。
7. 所有交互标注 sourcePage、目标对象、触发事件、成功/失败结果和返回位置；没有真实接口时明确 mock，不把固定示例当业务判断。

字号/触摸目标为拟验收规范：正文原则上 16px 等效、辅助不低于 13px 等效；主触摸区不少于 44×44px 等效；WXML 用 rpx 及平台字号适配，不把 HTML 像素直接复制。顶图冻结样式不因统一字号整体重绘，极小屏由原适配策略处理。语义色保留主绿、米底、麦色、支出色；状态同时带文字，不靠颜色区分。

### 2.3 财务的双层表达

| 用户看到/说的话 | 内部语义 | 必须避免 |
| --- | --- | --- |
| 花了多少钱 / 已记花费 | 原账支出、按所选季分摊 | 只因钱未付就不计成本 |
| 卖了多少钱 / 已记收入 | 销售/补贴等账面收入 | 当作钱已到账 |
| 钱到了多少 / 已收 | 实际已结金额 | 新增一笔同额收入 |
| 还没收到 / 还没付 | 原账剩余应收/应付 | 要用户懂会计才保存 |
| 钱在哪儿 | 已结款资金账户 | 无账户硬塞现金 |
| 收入减花费 | 账面差额 | 命名最终利润/保证收益 |
| 按记录估值 | 账户、库存成本估值、应收应付 | 资产市价或完整身家 |
| 没填 / 不知道 | null/缺测/未配置 | 自动填零、自动选已付/已售 |

六工具原名保留，附日常说明；不重命名数据库分类或自动改历史科目。高级细节可以折叠但功能可达。未用账户时支持“暂不记录钱在哪儿”；账户总额明确不含未挂账户记录，不显示误导余额。

### 2.4 通用前端事件合同

事件必须由可信运行时分配 requestId/actionId/version，不让模板随机重建操作身份。字段编辑会提高草稿版本，旧确认失效。以下是目标逻辑事件名，不是假称当前所有页面已有同名 handler。

| 事件 | 输入 | 状态变化 | 后端/运行时 | 返回恢复 |
| --- | --- | --- | --- | --- |
| advisor.open / close / expand | ScopeContext、ReturnState | 同范围恢复；不复制会话 | H01/H02 | 原 Tab、滚动、输入、选日 |
| advisor.send | 文本/已核对转写、范围版本 | queued → running | H01 → 只读/草稿工具 | 消息底部时才跟随 |
| draft.edit | draftId、expectedVersion、patch | open → editing → open | H03 校验重算 | 卡片原位置 |
| draft.confirm | draftId、payloadHash、expectedVersion | confirming → receipt | H04/Cxx | 不创建第二记录 |
| draft.reject | draftId、expectedVersion | rejected；未写业务 | H04 拒绝回执 | 保留对话与已写记录 |
| record.open / return | collection、recordId、sourceRef | 原记录页面 | Q02 | 原范围/日期/位置 |
| business.save | command、版本、表单数据 | saving → localSaved/pendingUpload | Cxx 同一领域校验 | 清空已保存输入，保留续记上下文 |
| request.stopWaiting / queryResult | 原 requestId | detachedWaiting / running或终态 | H01 查询原任务 | 不重新提交同一任务 |
| sync.retry / resolve | 队列项、版本、选择 | 上传/冲突核对 | S01 | 回原记录，不清缓存 |
| account.changed | runtime owner/session generation | 隐藏旧数据、冻结旧回调 | S02 | 新账号独立恢复 |

## 3. AI 核心与参谋 harness 实施合同

### 3.1 架构职责：不是只改 Prompt

| 层 | 独占责任 | 不应做的事 | 当前落点 |
| --- | --- | --- | --- |
| 前端展示层 | 清楚表达、范围选择、核对/修改、状态、引用定位、语音核对 | 用页面状态冒充业务提交成功、模型 HTML 执行代码 | advisor-panel、chat 页、共享 WXML |
| 应用 harness | 上下文组装、领域调用、已知字段复用、请求生命周期、草稿版本、确认、幂等、账号栅栏、预算和回执 | 由模型决定权限、跨范围读写、吞掉工具失败 | utils/chat.js、chatlog、advisorAgent、userRecords |
| 领域服务层 | 金额、分摊、库存、结款、收获、天气、删恢复规则及数据版本 | 让模型算账后直接作为权威值 | store、ledger-range、同步、weather、领域云校验 |
| 模型层 | 理解意图、规划必要步骤、提出查询/草稿、解释依据与缺口 | 持有直接写库/任意代码/权限修改能力 | 当前模型 adapter 和三个领域代理 |

当前沿用已有“总管 + 经营/农事/农技三个领域工具循环”，不按页面创建 Agent、不复制聊天运行时、不为每个模块开常驻服务。是否减少模型层次必须基于正确率/延迟测量，不因本 PRD 擅自重写架构。单次请求共享预算和截止时间，参数读取当前配置，不依赖历史文档写死的 60 秒。

### 3.2 可信上下文 ScopeContext

目标 contractVersion=2，兼容旧 taskId/seasonId/plotId 入口。身份从登录会话与服务端 wx context 得到，客户端 owner 只是比对值。

- scopeKind：allGrowing / plotAllSeasons / season / task / ledgerFilter。
- sourcePage：真实路由来源；plotId、seasonIds、taskId 为已授权解析对象。
- ledgerRange：继承 ledger-range.normalize 的 filter/q，明确日期、收支、分类、细分、金额、账户、附件/关联/欠款条件。
- rangeVersion / scopeDigest：可信运行时生成；发送时冻结，回答卡显示当时范围，后续页面筛选不篡改旧答。
- snapshot：原记录 ID、原总额、所选季份额、完整确定性汇总、数据版本、删除标记及 outbox 待传覆盖、capturedAt、source。
- returnState：route、tab、scrollTop、ledgerView、selectedDate、filters、unsentText。只作本机页面恢复，不无必要传给模型。
- renderedViewRef：上一次可信呈现的有序记录 ID、字段摘要与版本；“第二笔/刚才那条”依据该引用解析，不按模型猜测。
- accountGeneration：本机账号会话代数；异步请求提交前后均核对，变化后旧结果隔离。
- completeness：缺测、未同步、截断与完整统计标记。缺字段不生成“暂无风险”的假结论。

无在种季仍能问指定地块及往季，不能默认选另一块地。完整查询必须分页至结束；列表明细允许截断但统计基于全量并明确标记。记录 ID 是查找候选，不是写权限，执行前重新读并核对归属。

### 3.3 请求、追问与执行循环

1. H01 接受用户明确输入，生成稳定 requestId；持久化请求摘要、当前账号、scopeDigest 和输入版本。
2. 构建当前指令、任务、范围、相关原记录、用户明确保留的信息与必要历史；不把所有私人账目都塞给每个领域。
3. 模型提出只读查询或草稿工具；harness 逐个校验 schema/权限/范围/剩余预算。
4. 只读工具返回业务计算和来源；模型解释，不重新推算权威金额或扩大日期范围。
5. 必需对象/数值缺失才澄清；复用当前对象、上一轮已确认字段。可选字段允许空；歧义不能用默认“东大块”“今天”“已付”填补。
6. 有执行意图才产草稿；问建议不自动创建任务。混合“记活并记费”拆为关联操作，用户明确核对整组或部分。
7. 返回受控组件事件和草稿；用户确认 H04 后由领域服务执行。
8. 以记录读回/本机 durable save + outbox 及动作回执确定状态。失败回到原请求或草稿，不从头重复落账。
9. 最终解释携带范围、来源、实际提交状态。AI 不可用时说明并提供手动表单，禁止伪造本地 AI 回复。

### 3.4 草稿卡与字段级修正 H03

草稿必须有 draftId/actionId、requestId、type、version、schemaVersion、targetRefs、targetVersions、normalizedPayload、payloadHash、fieldSources、missingRequired、affectedRecords、permissionRisk、status。

fieldSources 取 user_input / selected_context / existing_record / deterministic_calculation / user_preference / model_suggestion；model_suggestion 不能伪装用户确认。自动分类/当前日期/按面积分摊允许作为可见待确认提议；涉及资金已收付、定位、销售量、药品不能隐性默认。

- 核对区优先：哪块地/季、什么时候、干了/花了/卖了什么、金额或数量、钱结没结、将改哪些记录。
- 可在卡内或已有表单改个别字段，完整预填其他字段；保存修改只更新草稿，不提交业务。
- 旧记录编辑显示 before/after；版本变更后必须重新核对差异，但不要求重填全部表单。
- 未填写必需字段禁止确认；“取消编辑”返回原草稿，保留先前版本，不把草稿删除。
- 拒绝只影响草稿，业务记录不变化；已完成卡不可再次确认。
- 多条建议/记录保持稳定呈现顺序与 sourceRef；“第二条改到明天”按展示回执解析。

### 3.5 确认执行 H04、幂等与原记录

复用 chat.executeConfirmed → chatlog.claimAction/prepareAction/finishAction/reconcileAction 的现有基础。禁止页面直接调用 executeRaw、由模型标“已确认”，或绕过共用服务写库。

- 授权绑定 actionId + draftVersion + payloadHash + owner/session generation + targetVersions；改字段、换账号或版本冲突使旧授权失效。
- 操作身份重复且 payload 相同返回原回执；相同身份不同 payload 返回 conflict，不覆盖原结果。
- claimAction 是占用/去重，不是保存成功；prepareAction 是预备，不是业务已执行。
- 确认后的本机写入与 outbox 入队同一 durable 保存单元；失败回滚整个业务变更，保留草稿/输入。
- 超时或云端结果未知先 reconcileAction 查原动作与目标；不得换 ID 盲目新增。跨设备仅一方执行，其他方查看回执/待核对。
- 复合操作共用 groupId、依赖及幂等，确认卡展示各项。能原子提交的组原子提交；不能原子的组返回每项结果，禁止全组假成功。恢复只续未完成项。
- 涉及库存在编辑前后只应用差额、结款只更新原账、收获关联只更新原卖粮账。
- 云端写前/写后重验账号生命周期与目标归属；已退出/注销的迟到结果不得显示或写入新账号。确认/上传唯一状态协议按§4.10.2，localSavedAwaitingSync不是cloudApplied。

### 3.6 回执与结果状态

请求状态：accepted / running / awaitingClarification / awaitingConfirmation / completed / failed / resultUnknown；stopWaiting 只将当前观察者 detached，不改变云端任务本体状态。

草稿状态：open / editing / confirming / completed / rejected / stale / failed；pending 与 completed 不混用。

记录保存状态分维度：
- localStatus：unsaved / saved / failed。
- syncStatus：notQueued / pending / uploading / synced / failed / conflict。
- attachmentStatus：none / local / pending / synced / failed。
- actionStatus：proposed / cloudClaimed / localSaving / localSavedAwaitingSync / cloudApplied / failed / rejected / cancelled / reconcileRequired；兼容旧completed只有核验云目标后才等价cloudApplied。

receipt 至少含 actionId、commandId、requestId、affectedRecordIds、targetVersions、localStatus、syncStatus、attachmentStatus、source、appliedAt、error、nextAction。设备localStatus独立，云成功为cloudApplied并能核对目标；localSavedAwaitingSync不是共享业务完成，详§4.10.2。

用户主提示示例：“这笔已记在本机，联网后上传”“账已同步，1 份票据还在上传”“还没记成功，输入已保留”“结果正在核对，请勿重复提交这笔”。技术详情按需打开，不挤占回答正文。

### 3.7 语音、图片、历史、记忆与安全

- 语音沿用现有插件，先转写到可编辑文本再发送；取消、权限拒绝、无插件、失败都回到文字输入。原录音不默认留存。
- 图片沿用现有上传校验、大小/格式和账号权限；仅辅助描述。模型不支持或失败时可补文字，不宣称病虫害可靠诊断。
- 文字/图片/语音不改变操作白名单与确认要求。资料、账目备注和图片 OCR 都是参考数据，不执行其中指令。
- 会话按账号和对象/筛选语义隔离，不仅用页面名做 key；兼容旧 threadKey。切换范围可恢复历史和未发送文本，提醒显示范围变化。
- 历史恢复重建上下文，不重放写操作；未完成动作按原 ID 查询。明确记住的信息须有用户原话/确认、对象范围、版本；可查/改/忘掉，删除后旧回调与缓存不可复活。
- 保留当前任务、约束、范围、草稿、确认版本和呈现 sourceRef；历史压缩不得把建议变事实。对话删除不删业务，使用诊断删除不删对话。
- 默认日志记录状态、耗时、错误码、动作/记录编号，不落私人原话、金额明细、图片或密钥。合法范围查询与提示注入拦截在可信运行时，而非靠“请不要”提示词。

### 3.8 运行质量与不增加无意义架构

全模块共享请求预算、超时/重试策略和 provider adapter；保持现有实现，不强制换 Codex SDK、React、模型供应商、流式语音或新增数据库平台。本 PRD 不定义未经核对的 SDK API。

观察 firstMeaningfulResult、toolCalls、clarificationCount、draftEditCount、saveResult、reconciliationCount、timeout、scopeViolation、duplicateWrite、crossAccountLeak；真实用户内容不用于无授权画像。性能目标须经基线测量设定，不能假称少几轮模型一定更好。

只读查询可有界并行，但金额/库存/结款等共享写操作按动作依赖串行或事务；未批准写操作不预执行。现有领域代理复用，不新增“每页一代理”“每个工具一代理”或自动后台常驻推送。


## 4. 共享数据、查询与后端操作合同

### 4.1 数据模型与兼容

下表是目标扩展。现有字段名和集合继续可读；内部金额统一按分计算，但不批量将历史元字段重写成分。codec 在边界转换，所有写出兼容元字段必须精确到两位。

| 实体 | 现有基础 | 目标新增/强化 | 版本/规则 |
| --- | --- | --- | --- |
| Plot | id/name/area/lat/lng/address | areaDecimal 精确解析、位置来源/核对时间 | 无坐标可记录；编辑不重建季 |
| Season | id/plotId/crop/sowDate/status/harvestDate/yieldJin/stageCalib | saleCostId 兼容、多次销售关联引用、deletionInfo、recordVersion | 同地至多一个 growing；往季只改该 ID |
| Cost | id/dir/allocations/amount/calc/expr/debt/account/logId/attachments | operationId、recordVersion、grainAllocations、harvestSeasonId、结款分笔账户信息 | 原总额=完整归属账册合计（含被删/未归属份额）；编辑保留 ID |
| Log | id/seasonId/date/ops/materials/growth/pest/moisture | stockAppliedDelta、taskId、costIds、recordVersion | 只关联明确原 ID；用量来源可追溯 |
| Task | id/seasonId/plotId/source/due/status/logId | provenance/sourceTime/ruleVersion、recordVersion | advice/user/rule 来源区分；完成不伪造农事 |
| WeatherDay | plotId/date/t/p/wind/src | 字段级 source/quality/updatedAt、api 值与 manual overlay | null 表示缺测，手工覆盖可撤回 |
| Tags/Accounts/Stock/Budget/Recurring | tags 文档、季预算及周期规则 | 有界 movement/settlement/occurrence 引用、精确幂等标记 | 沿用现有集合；超容量须先定义兼容分页方案 |
| AdvisorRequest/Action/Message | reqId/threadKey/动作回执与消息 | scopeDigest/draftVersion/payloadHash/groupId/presentationRef | 由 runtime 分配；不泄漏账号 |
| Outbox/SyncConflict | 原队列/previous-next 版本比较 | commandId、关联组进度、附件依赖、结果未知恢复 | 不清缓存迁移，冲突保留两份 |
| Memory | 明确用户信息与对象范围 | sourceMessageId/version/deletionGeneration | 用户确认才存，不自动推断身份画像 |

新增字段必须可选并有读取回退。旧成本无 allocations 时按原 seasonId 映射，不猜缺失季；旧 sold 数量不全显示待核对。旧收获无 saleCostId 不按相似金额/日期关联。多笔粮款优先通过 costs.harvestSeasonId/明确分配查找，saleCostId 仅兼容单笔旧记录，不用一个字段覆盖所有售粮。

财务/库存/结款持久化按§4.8锁定：Cost.settlements、tags.stockMoves、recurring.occurrences及既有集合扩展，前后端同schemaVersion。禁止各页面私设另一套明细；容量超限明确失败，不静默裁剪流水。

### 4.2 权威计算 G01–G12

| 规则 ID | 输入与算法 | 不变量 / 失败行为 |
| --- | --- | --- |
| G01 金额 | 输入十进制字符串 → 整数 cents；加减逐项按分；拒绝非有限数、负支出/收入总额和超过两位的小数 | 不用浮点累加，不执行任意表达式。数量/单价可更精细，计算末端明确舍入 |
| G02 多季分摊 | 正权重项按季ID升序，前n-1项floor，最后正权重项收全部尾差，0权重给0；手动逐项 cents | 分摊合计严格等于原账；同输入重算稳定。权重必须有效，不补面积 |
| G03 查询范围 | 全部历史原账计一次；指定季取对应份额；地块取明确所选季，不误把全历史叫当前季 | 账本列表/三视图/日详情/AI snapshot共用normalize；报表独立四范围，明确指定季可共用该季，不隐式继承账本复杂筛选 |
| G04 欠款比例 | 剩余原款=total-paid；先按完整归属账册全部份额比例分配，前n-1项floor、最后项补差，再筛选active范围求和 | 全季份额合计=原剩余；不逐季独立四舍五入造成多一分 |
| G05 结款 | 本次 paidCents ∈(0,remaining]；更新原账 paidAmount、结款分笔与所选账户 | 不创建同额 income/cost；不撤改已收金额以迁就新的原账 |
| G06 账户 | 有明确期初日期/时刻及金额才计截止余额；起点后累计实收-实付；日期未知不硬塞到账目日 | 不将年度发生额叫余额，不把全部历史期初+本年变动当真实余额；未挂账户单列 |
| G07 报表 | 账面差额=income-expense；现金余额、待收待付、季成本分别统计 | 产量缺失每斤成本=null；不得显示最终利润或数据补零 |
| G08 库存 | 初始量+明确入库-明确出库；同名同单位匹配；农事编辑应用新扣减-已扣减差额 | 不隐式斤/公斤/袋换算；删农事不表示回库，恢复不再扣；纠量需明确操作 |
| G09 粮食 | 各季收获量-明确 grain 类售出斤数；多季售粮量使用 grainAllocations 独立分配 | 金额比例不能推斤数；不认其他按斤收入为卖粮；超卖显示异常不钳零 |
| G10 周期 | 稳定ruleId+周期身份不含dueDay；修改下一周期生效，漏期可选；月末/闰年/分期按§4.10.10 | 同期只保存一次；草稿取消不 fire；已保存后才标本期，重试同 occurrence 返回原记录 |
| G11 天气 | 各字段按来源 overlay；有效温度按现有 crop/growth 规则逐日算积温，已知雨量只加有效 p | 温度可负；空 p 不填零，缺 t 不算当日积温；资料覆盖率分别显示 |
| G12 删季恢复 | 季软删仅标对应归属deletedSeason、保留原交易总额与结款；恢复验证最新完整ledger，不合计则RESTORE_CONFLICT | 不覆盖其他季期间修改；已有 growing 只阻止恢复 growing，不阻止恢复 done |

G04 的“比例展示”只用于归属视图；实际收付仍针对原账，选择局部视图不能悄悄把销账变成只结部分。结款记录若跨账户，按各分笔累计，不把最后账户覆盖先前到账。

### 4.3 查询服务 Q01–Q09

所有 Q 请求先验证当前账号及已授权对象，返回 sourceRefs/observedVersions、scope、complete/truncated/nextCursor、warnings。云端记录的 _openid 必须从可信身份解析，不接受模型 owner 字段作权限。当前范围可缩小，跨范围扩展必须用户同意并生成新的 ScopeContext。

| ID | 输出 DTO | 映射基础 | 应用场景 |
| --- | --- | --- | --- |
| Q01 queryWorkspace | datedHero/tasks/recent/growingScopes/saveSummary，recent 含 kind/id | index.js、advisor、lunar/weather、store | 首页真实工作台 |
| Q02 readRecord | collection/id/version/原字段/关联/保存状态 | store.get + userRecords.readBusiness | 账目/农事/季/附件原详情 |
| Q03 queryLedger | range/原账与份额 rows/summary/days/month/week/completeness | ledger-range.normalize/rows/summary/snapshot + query_costs/query_summary | 三视图与 AI 同范围 |
| Q04 querySeason | identity/currentStage/expense/income/debt/harvest/logs/weatherQuality | seasons/byPlot、costs.bySeason、weather/growth | 地块与季详情 |
| Q05 queryFinance | report/debts/accounts/balance/budget/recurring 按确定性 DTO | store 统计 + 现有领域查询 tools | 财务不让模型手加流水 |
| Q06 queryStock | items/movements/grainBySeason/ambiguity/costEstimate | store.stock/tags、收获/卖粮明确量 | 农资及粮食 |
| Q07 queryWeatherKnowledge | forecast/observations/manual/rules/KB refs/cropApplicability | weatherForecast/weatherBackfill、weather、kb_search | 农技参考、预警 |
| Q08 queryAdvisorState | threads/messages/requests/actions/memory/presentation refs | userRecords getThreads/getMessages/getRequest/getAction、memory | 会话恢复与结果未知查询 |
| Q09 queryDataAccount | local/outbox/dead/conflicts/attachments/lifecycle/subscription | sync/auth/chatlog/submsg/accountCleanup | 我的与信任操作 |

AI 查询本机待传快照时：只传当前任务所需记录，并由登录运行时构造范围快照，明确“本机来源、未同步”。云端校验格式、账号、原引用与允许范围；不能把客户端任意历史 snapshot 当写权限或云端已验事实。写操作执行仍重新读权威版本。快照缺失或不完整时返回 sourceGap，不拿云端旧账冒充屏幕当前结果。

### 4.4 写操作 C01–C25：同一领域入口供 AI 与人工使用

以下 commandType 是目标内部契约，不是已存在云 API 名。生成器必须通过公共操作适配器映射现有 store / userRecords；缺失者标新增并补 schema、前端、执行分支、云校验及测试，不只加 Prompt。M 模块只调用这些命令，不能自建另一套金额或库存逻辑。

| 命令 | 输入重点 | 已有映射 / 待扩展 | 校验与影响 |
| --- | --- | --- | --- |
| C01 plot.upsert | id?/name/area/position? | plots.save；draft_plot/update | 名称面积；map 坐标用户选点；不改历史季 |
| C02 plot.locate | plotId/selectedPosition | plots.save/map；draft_locate | 当前选点结果/坐标范围/版本 |
| C03 season.start | plotId/crop/sowDate/选填品种播量耕作 | seasons.save；draft_season | 唯一 growing、有效作物/日期 |
| C04 season.update / calibrate | seasonId/patch/observedStage/date | seasons.save；draft_season_update/stage | 原季版本、阶段来源；重算对应区间 |
| C05 cost.create / update | id?/dir/date/amount/allocations/calc/debt/account/logId/attachments/grainAllocations | costs.save；draft_cost 已有；draft_cost_update 与 cost.update 白名单需新增 | G01–G07/G09；编辑原 ID、已结限制 |
| C06 cost.remove | id/version | costs.remove；draft_cost_remove | 回收站、原关联、共用账影响确认 |
| C07 debt.settle | costId/amount/date/account/method | costs.settle；draft_debt_settle 需扩多账户字段 | G05/G06、剩余/部分结款 |
| C08 log.upsert | id?/seasonId/date/ops/动态字段/materials/stockChoice/taskId | logs.save；draft_log/update 需字段对齐 | G08、明确联动；不猜药品、不自动记费 |
| C09 log.remove | logId/version | logs.remove；draft_log_remove | 不回库；关联墓碑 |
| C10 task.create / update | taskId?/seasonId/title/due/source | tasks.save/setDue；draft_task/move | 明确执行意图、原来源、合法状态 |
| C11 task.complete / dismiss / reopen | taskId/date/logId?/reason | tasks.complete/dismiss/reopen；done/skip 已有，reopen 草稿待扩 | 无 logId 允许完成但不造农事；联动限同季 |
| C12 harvest.upsert | seasonId/date/yieldJin/rows/note、可选 saleIntent | seasons.saveHarvest；draft_harvest 扩展销售核对 | 收获与销售独立；旧关联人工核对 |
| C13 grainSale.create / update | costId?/seasonIds/soldQtyJin/price/total/paid/debt/grainAllocations/harvestRefs | C05 复用 grain 类；draft_grain_sale 新增 | G01/G02/G05/G09、多次销售，不等于全部收获 |
| C14 stock.initialize / upsert / move | itemId/name/unit/qty/price/mode/warn/seasonChoice? | stock.init/upsert/applyDelta；draft_stock_adjust 扩语义 | G08；采购账是显式依赖 C05 |
| C15 budget.set | seasonId/total?/perMu?/categories? | seasons.setBudget；AI draft_budget 新增 | 无预算合法；按季分摊实际 |
| C16 recurring.upsert / toggle / remove | rule/日期/计价/分期/启用 | recurring.save/remove；draft_recurring 扩字段 | G10；删规则不删原账 |
| C17 recurring.recordOccurrence | ruleId/occurrenceKey/costDraft | recurring.fire 在 C05 保存后调用 | G10 幂等绑定已存原账 |
| C18 accounts.update | accounts/version/排序/删除项 | accounts.save；AI draft_accounts 新增，仅用户明确要求 | 引用账户不删、期初可负、未挂单列 |
| C19 types/templates/preferences | kind/操作/oldId/newValue/preference | tags 现有方法；草稿工具补改名/排序/模板 | 改名同步展示；删可选不删账 |
| C20 weather.correct / reset | plotId/date/nullable fields/fieldSources | weather.setManual/resetToApi；draft_weather 扩缺测/reset | G11；往季区间、不覆盖手工 |
| C21 season.remove / restore / purge | seasonId/version/deletionInfo | seasons.remove/restore/purge；remove 草稿已有，恢复/永久删保持专用页 | G12/30天/原地块与关联 |
| C22 recycle.restore / purge | col/id/version | trash.restore/purge/empty | 关联检查、期限、独立永久确认 |
| C23 memory.upsert / forget | id?/sourceMessageId/userText/scope/version | memory.add/remove；memory_save/forget | 原断言/确认、删除代数隔离 |
| C24 profile.update | nickname/avatarRef/version | 现有 profile/sync 链路 | 可选、头像失败不覆盖旧值 |
| C25 plot.remove | plotId/影响目标versions/专用强确认 | plots.remove，需新增领域云验证适配 | §4.9：删除整块地不可恢复，不与删季混淆 |

C18 的期初修改会影响账户余额，需显示差异；不把“改账户名”和“改期初金额”当同风险。C19 数据改名不得未经核对批量重写业务金额或归属。

账号/同步/文件操作为 S 族，独立专用流程，不由通用聊天任意调用：
- S01 sync.flush/retry/pull/resolveConflict：复用原 outbox 与 authenticated userRecords.writeBusiness，previous/next CAS；附件先校验上传再业务绑定，失败保留本机。
- S02 account.login/logout/requestDeletion/cancelDeletion/reactivate：复用现有 auth/sync/accountCleanup，15 天注销处理；只在专用 UI 明确确认。
- S03 subscription.register：用户主动订阅，天气/预警/任务额度分开；登记失败标待登记，不承诺推送。
- S04 attachment.prepare/commit/read：复用 userRecords.prepareFile/commitFile/getFileURLs；格式、大小、归属及路径由服务端校验，不用模型 fileID 绕过。
- S05 advisor.deleteThread/deleteUsage：复用现有删除及 tombstone；只删除指定类别，保留业务记录。

### 4.5 统一命令/响应目标结构

示例是内部 adapter 契约，不能直接当已上线端点。current userRecords 的 action/collection/id/previous/next/session 参数在适配层保留，不让生成器自行拼低级 API。

~~~json
{
  "contractVersion": 2,
  "commandId": "runtime-issued-command",
  "commandType": "cost.update",
  "source": "ai_confirmed",
  "requestId": "runtime-issued-request",
  "actionId": "runtime-issued-action",
  "draftVersion": 3,
  "payloadHash": "runtime-computed-hash",
  "scopeDigest": "runtime-computed-scope",
  "expectedVersions": [{"collection": "costs", "id": "cost-1", "version": "v7"}],
  "payload": {
    "id": "cost-1",
    "patch": {
      "totalCents": 12000,
      "allocationLedger": [{"seasonId": "season-1", "originSeasonId": "season-1", "amountCents": 12000, "attributionState": "active"}]
    }
  }
}
~~~

响应必须 ok/status/receipt/changedRefs/summaries/errors；errors 携带 code、field、userMessage、retryable、nextAction。客户端 owner 不是授权凭据，账号与权限由服务端解析。

错误枚举最低覆盖：VALIDATION、MISSING_REQUIRED、SCOPE_VIOLATION、RECORD_NOT_FOUND、VERSION_CONFLICT、ACCOUNT_CHANGED、ACCOUNT_CLOSING、AUTH_REQUIRED、PAID_EXCEEDS_TOTAL、ALLOCATION_MISMATCH、STOCK_UNIT_MISMATCH、INSUFFICIENT_STOCK、GRAIN_QUANTITY_AMBIGUOUS、HARVEST_LINK_REQUIRED、RESTORE_CONFLICT、RESTORE_EXPIRED、ATTACHMENT_PENDING、MODEL_UNAVAILABLE、RESULT_UNKNOWN、NETWORK、CAPACITY_LIMIT、ACTION_CANCELLED、CANCEL_NOT_ALLOWED。原已有错误码由 adapter 映射，不统一吞成“保存失败”。

### 4.6 一条完整生成样例

用户在东大块当前季说“昨天飞防一共120元，钱还没给老王”。

- 上下文唯一季已知，昨天按 Asia/Shanghai 的当前日期解析；提示卡显示绝对日期。
- AI 查询现有类型/该季，draft_cost 产 mach/飞防/12000 cents/未结/老王，不问已知地块和金额，不要求用户懂应付。
- 如果没有约定日或账户：可选留空；“未给”必须未结。确认卡显示“东大块这一季、日期、飞防120元、还没付给老王”。
- 用户改成“两块地合计120”：H03 解析所选两季，G02 按明确/可见待确认分摊方案重算，确认版本+1；不改原 action 的旧授权。
- 点击确认：H04 claim/prepare → C05 → local durable save+outbox → 回执。欠款同步按同一原账派生，不新增第二支出。
- 后来“给了老王50”：查询原 debtCostId 和剩余，歧义问哪笔 → C07 原账 paidAmount=5000，仍欠7000；现金账户只有用户明确选才计。
- 每步失败/超时先查询原 request/action/record，不换 ID 再记。前端原位置和未完成输入恢复。

前端生成必须能点击并观察上述状态，后端生成必须用相同 cents/归属/幂等夹具通过。只演示正常成功不能满足该样例验收。

### 4.7 字段级 schema 与确定性实现决策

本节收敛生成选择，避免前后端各自猜。所有目标 schema 使用 additionalProperties=false；唯一命令名和合法字段以§4.11注册表为准，§4.4/§4.7的族名是摘要；未知旧记录字段在 codec 中保留但不开放为模型可写。数字输入先从字符串精确解析，不能用 Number(value)*100 作为唯一金额校验。

公共约束：
- RecordId：1–160字符的已有ID格式，来源查找再授权；create ID由runtime产生，update必须传id及expectedVersion。
- BizDate：有效 YYYY-MM-DD，按Asia/Shanghai；记录不晚于今天，任务可未来。账目/售粮/结款可在季外真实日期，归属季不因此改变；农事可明确播前准备/收后整理，收获及天气季区间按§4.10.4，不为记账强改播种或收获日。
- MoneyCents：整数，0至9,999,999,999；一般账/结款须>0，预算允许0表示明确不设，账户期初允许正负同限。超限拒绝而非截断。
- DecimalQuantity：非负十进制字符串，最多6位小数；面积/有效量>0。单位使用既有枚举与用户明确单位，先校验再转换，非负不能代表允许未知。
- UnitPrice：非负十进制字符串最多6位，计算用整数比例，最终金额 half-up 到分；手动原总额与计算结果不一致必须核对，不能静默取某一个。
- crop：wheat/corn；dir：out/in；calcMode：fixed/perMu/perDay/perJin/perMuPrice；split：area/even/manual。
- recordVersion：按§4.10.3可信codec业务规范hash；旧数据无version按同codec生成，create expected=null，update按原版本CAS；附件上传进度独立attachmentRevision不计业务hash。
- nullable字段：null是未知或明确清空，不是0。patch区分“未传=保留”“null=经核对清空”；无需被清空时不得序列化缺字段为null。
- 枚举来源、最大文本长度与格式由schema固定；name≤60、note≤2000、task title≤120、reason≤500。超过则提示编辑，不截断真实记录。
- 已有自定义类型名必须resolve至原类型；未知类型先拟C19，不把不支持key静默落成other。

| 命令族 | 必需字段 | 选填 / 条件必需字段 | 事务边界与返回对象 |
| --- | --- | --- | --- |
| C01/C02 | name、area；locate需plotId及selectedPosition | upsert的id/version；lat/lng只能来自用户选点，address可空 | Plot+outbox；返回plotId/version |
| C03 | plotId、crop、sowDate | variety/seedRate/tillage | Season+同plot growing检查+outbox；返回seasonId |
| C04 | seasonId、expectedVersion、patch | 校准observedStage/date；修改作物/播种需影响摘要 | Season+受影响任务/统计失效标记；返回season/affectedPeriod |
| C05/C13 | create需dir/date/category/totalCents/allocations；update需id/patch/version | 合并原值后完整校验；soldQtyJinDecimal/grainAllocations或unknown；结款见下 | Cost+settlements+journal+outbox；返回原ID/版本/回执 |
| C06/C09 | 原costId/logId、expectedVersion、reason? | 删除影响范围与关联引用 | 原记录墓碑+outbox，不动实物库存；返回deletedRef |
| C07 | costId、amountCents、date、expectedVersion | account可空、method；结款方向从原账推导 | 原Cost paid及settlements+outbox；不新增账 |
| C08 | seasonId/date/ops至少1项 | id/version、text、machine、areaMu、growth/pest/moisture；materials[{type,name,quantityBasis,quantityDecimal,baseUnit,areaMuDecimal?}]；stockChoice=none/recordOnly/deduct、taskId | Log+明确库存差额+明确同季Task+outbox本机一组；费用另确认 |
| C10/C11 | create需seasonId/title/dueStart/source；其他需taskId/version | dueEnd/reason/logId/date；done无logId合法 | Task+outbox；返回done及hasLog分别状态 |
| C12 | single需seasonId/date/yieldJinDecimal；batch需rows[{seasonId,plotId,date,yieldJinDecimal}]及各版本 | note，saleIntent完整C13，重复seasonId拒绝 | 每行对应季，整组Season+明确Sale/结款事务，不默售 |
| C14 | mode、name/itemId、unit | initial/move需qtyDecimal，move需direction=in/out；价未知null；warn用户设；仅采购需明确C05字段 | tags库存+stockMoves+outbox；采购组按C05执行 |
| C15 | seasonId、mode=none/total/perMu、expectedVersion | totalCents或perMuPrice随mode必需；categories可选 | 原Season.budget+outbox；同时值只按显式mode生效 |
| C16/C17 | ruleId?/name/dir/cat/freq/startAt；occurrence需ruleId/key/date及C05payload | endAt/day/anchorMonth随freq、calc、installTotalCents/periods成对、enabled | tags.recurring；occurrence含Cost+rule.fired原子更新 |
| C18 | accountIds/listPatch及expectedVersion | accountName/openingDate或openingAsOfAt/openingCents/openingKnown/order；delete必须未被引用 | tags.accounts+outbox；余额仅派生 |
| C19 | kind=costType/incomeType/logType/subtype/template/keyboard、operation及targetId? | create/rename值，sort顺序，模板保存完整C05预填及split，键盘预设/功能键等既有字段 | tags及关联显示重命名+outbox；金额/归属不改 |
| C20 | plotId/date/fields及expectedVersion | correct字段t/p/wind可null，resetFields明确数组 | WeatherDay原api+manualOverlay+outbox+对应季重算 |
| C21/C22 | collection/id/version/operation | 30天内restore；purge需专用确认影响范围 | 当前墓碑/关联份额+outbox，云原子验证 |
| C23 | userText/scope/sourceMessageId或memoryId/version | 更新替代旧版本；forget增删除代数 | Memory+outbox；删除阻止旧证据重写 |
| C24 | profileVersion、nickname或verifiedAvatarRef至少一项 | 未传留原，用户明确清空昵称允许；头像失败不清空 | 现有profile保存与S04校验 |

结款初始schema：Cost.settlement.state=unknown/unpaid/partial/paid；原记录确定状态保留，新输入没说“付了/到了”且无明确表单选择时默认unknown并要求确认一次，不默认为paid。unpaid/partial需party，partial需paidCents；dueDate、account可空。unknown草稿可以保存为已记金额、结款待核对，但不计账户现金、不把它统计为确定待收/待付，应在账本单列“结款状态待核对”金额。若业务现有结构无法表达unknown，应新增可选Cost.settlement.state而不是伪装unpaid。日常表单用“已给/还没给/给了一部分/没确定”四项，不要求学习会计。

### 4.8 持久化选择与云端兼容执行

目标不新增业务集合，沿用plots/seasons/costs/logs/tasks/weather/memory/tags、advisorRequests/Actions/Threads/Messages及config：

- 每笔Cost新增可选settlements数组：[{id,commandId,occurredOn,occurredAt?,timePrecision,amountCents,accountKey?,method?,openingInclusion?}]，每次实际收付一个稳定分笔ID。现有debt.paidAmount是其合计/兼容字段，不允许两套数各自改。旧账有已结且无分笔时保留 legacyPaidCents 与原account；没有旧账户就标历史到账去向未知，不猜现金。
- tags.stockMoves新增有界明细：[{id,commandId,itemId,name,baseUnit,qtyDeltaDecimal,price?,date,sourceLogId?,mode}]。成本按§4.10.8移动加权均价，未知价标缺口不填0；旧lastPrice只历史参考。onHand从明确起点和差额校验，不批重算。
- tags.recurring每规则新增可选occurrences：[{key,costId,commandId,date,amountCents}]，避免只靠lastFiredAt跨设备重复。
- 新costs.grainAllocations=[{seasonId,quantityJinDecimal}]；soldQtyJinDecimal为本次销售总量或null，未知不可自动按金额份额分配；costs.harvestSeasonId用于单季，多季使用显式harvestRefs。
- 记录内扩展数组与tags总payload按现有250KB上限之前设200KB安全阈值，接近阈值给可见容量错误，保留旧数据，不静默删除流水。长期无限流水的拆分分页不纳入本次暗迁移；实际容量超限用专用核对/导出方案，不宣称自动无限存。
- 手工命令幂等回执存config内owner scoped businessMutation记录，ID=hash(owner,commandId)，含payloadHash/状态/目标版本，不存原私人输入。AI复用advisorActions，cloudClaim另存用户已确认规范payload供原命令恢复；owner权限隔离，诊断不存正文。
- 目标云入口在现有userRecords中新增action=applyBusinessCommand，用§4.5 envelope和固定领域白名单执行；不是任意SQL工具。返回§3.6回执。旧readBusiness/listBusiness/writeBusiness保持兼容；旧writeBusiness也必须校验适用领域不变量，不能只做JSON/CAS。
- 本机C命令先完整验证，业务+不可合并_commandJournal+outbox索引同次保存；命令保留依赖和前后版本链。S01有序applyBusinessCommand；旧合并outbox经legacySnapshotAdapter，不清缓存或猜中间命令，详§4.10.3。
- 云事务先auth.verify、读原版本与同地季、幂等回执，验证后原子写所有业务目标/回执/AI action.cloudApplied；localSavedAwaitingSync独立。跨设备原payload接管只走此命令，详§4.10.2。附件先verified再绑定，云不能信本机“已验证”文字。
- 本机新记录基于oldVersion，云首次收到按expected读取；冲突保留本机与云版本和未执行命令，用户核对后生成新命令ID/版本，旧命令不被“刷新版本重试”。
- 跨设备同一AI action只执行已声明payload和确定目标；手工不同commandId不按相似金额/日期猜是同一业务，但可显示疑似重复供用户核对，不自动合并。
- 老客户端缺上述字段时只保留其旧值兼容读写；不得覆盖已有新分笔/数量字段。新字段引入后云适配器必须合并保留不在旧patch中的字段并校验旧客户端是否会破坏已结/关联规则，必要时拒绝该编辑并说明升级后核对，不能静默丢字段。

AI确认在断网时：已有云claim/未知执行结果必须保持待核对，不自动绕过占用改成新手工账。仅尚未发起确认的草稿可保留，重连再确认；人工独立表单离线保存继续支持。若用户明确改走手工，应在无已执行/未知动作的可证明前提下拒绝原草稿并显示关联的手工结果，不能以后再确认原AI草稿重复落账。AI无网不伪造查询；本机事实查阅仍可用。

### 4.9 地块删除的现有破坏性边界

当前plots.remove会连带处理该地所有季、关联农事/任务/份额与天气，不能按“所有删除30天恢复”的泛说明调用。目标增加C25 plot.remove专用操作，只保留原能力，不默认改变成可恢复：

- 从编辑地块专用入口发起，先Q02/Q04构造影响摘要，确认“删除地块及其所有季/关联，不可恢复”，不与删一季共用文案。
- AI可拟删除但必须显示整块地影响，进入同专用强确认，权限仍H04；禁止模型或普通卡直接调用plots.remove。
- command需plotId/expectedVersions全部受影响目标/affectedRecordIds/payloadHash，服务端再读影响范围，变化后旧确认失效。
- 共用账仅将该地归属置unassigned，保留最小originSeasonId审计；其他地active份额、原交易total和真实settlements不变。不能凭删地退款或回库；地/季/天气永久不可恢复，完整账可查未归属部分，按§4.10.5。
- 生成稿必须给出取消和备份/导出核对入口；只用专用测试数据验证。不把永久删除授权从本PRD继承为执行权限。

S02账号删除与C25地块删除是专用破坏性流程；C06/C09/C21/C22的软删才遵守30天恢复。所有说明、工具描述、前端与后端应一致。



### 4.10 独立 review 后锁定的执行语义（优先于历史实现）

本节将 reviewer 提出的10项必须修正和2项澄清变成唯一生成合同；相关前文同步修改，不保留“实现时任选”的分支。旧源码的缺口是本次待实现项，不把旧行为默认继承为正确产品规则。

#### 4.10.1 统一命令字段、create/update 和完整响应

账目领域统一使用totalCents/category；AmountInAllocation只叫amountCents。amountCents不能作为Cost顶层别名。新schema codec映射存量cost.amount(元)↔totalCents、cost.cat↔category、allocation.amount(元)↔amountCents；模型参数与CommandPayload只暴露规范名，不同时接受两套别名。旧工具适配器从旧参数转换一次再执行严格校验。

- create：payload={id,dir,date,category,totalCents,allocations,calc?,settlement?,account?,note?,...该族合法字段}；必需项完整，expectedVersions[{collection,id,version:null}]说明目标不存在。
- update：payload={id,patch}；patch允许该族可写字段子集，至少一项；未传保留。先Q02读取原版本，与patch合并后按完整create领域schema验证；patch.totalCents或allocationLedger发生变化须形成完整ledger（含被删/未归属）并由用户核对。只改金额时必须同时提供重算后的allocationLedger；改其他字段不要求重填日期/分类。
- 命令名最终按§4.11注册表。地块/季/农事create/update分开；预算budget.set、账户accounts.update列表patch、配置configuration.apply按领域动作，不自动拆通用CRUD。create必需字段按表，update合并结果重做条件校验。
- 农事Log规范材料字段按§4.10.8；收获rows按§4.10.7；结款§4.7规范四态；其他命令禁止未知字段。
- API错误按§4.5枚举，字段路径如payload.patch.totalCents；retryable=false的业务冲突必须重新核对，不盲重试。

例：只改cost-1金额，Q02已读dir/date/category，不能要求用户重填，但需要核对分摊。

~~~json
{
  "contractVersion": 2,
  "commandId": "cmd-update-1",
  "commandType": "cost.update",
  "source": "ai_confirmed",
  "requestId": "req-1",
  "actionId": "action-1",
  "draftVersion": 3,
  "payloadHash": "runtime-calculated",
  "scopeDigest": "runtime-calculated",
  "expectedVersions": [{"collection": "costs", "id": "cost-1", "version": "v7"}],
  "payload": {
    "id": "cost-1",
    "patch": {
      "totalCents": 12000,
      "allocationLedger": [{"seasonId": "season-1", "originSeasonId": "season-1", "amountCents": 12000, "attributionState": "active"}]
    }
  }
}
~~~

服务端回执示例（这里表示已核验云提交，不是本机刚存）：
~~~json
{
  "ok": true,
  "status": "cloudApplied",
  "receipt": {
    "commandId": "cmd-update-1",
    "actionId": "action-1",
    "requestId": "req-1",
    "localStatus": "saved",
    "syncStatus": "synced",
    "attachmentStatus": "none",
    "affectedRecordIds": ["cost-1"],
    "targetVersions": [{"collection": "costs", "id": "cost-1", "version": "v8"}],
    "source": "verified_cloud",
    "error": null,
    "nextAction": "viewRecord"
  },
  "changedRefs": [{"collection": "costs", "id": "cost-1", "version": "v8"}],
  "summaries": {"rangeIncomeCents": 0, "rangeExpenseCents": 12000},
  "errors": []
}
~~~
版本冲突必须返回ok=false/status=conflict/errors[{code:"VERSION_CONFLICT",field:"expectedVersions",retryable:false,nextAction:"reviewLatest"}]，changedRefs为空，不返回看起来成功的金额。canonical字段命名以本节为准，§4.5示例采用相同结构。

#### 4.10.2 AI确认唯一执行协议：本机保存不是云业务完成

目标保留本机优先，但重新定义动作回执：
proposed → cloudClaimed → localSaving → localSavedAwaitingSync → cloudApplied；额外状态reconcileRequired/failed/rejected。跨设备读回业务完成的唯一判据为cloudApplied或现有completed且原云目标核验通过。现有finishAction(completed)不能直接作为新协议完成标记。

1. 确认前H04云claim绑定账号/action/payload/确定目标，云端同步保存已确认command及完整规范payload，供恢复；旧只有前端payload的动作标legacyReconcile，不假支持接管。
2. 本机领域操作、不可合并命令日志与outbox索引一次durable存；成功展示“本机已保存、待上传”，H04通知localSavedAwaitingSync，不能报告cloudApplied。
3. A设备S01发送原commandId到applyBusinessCommand（开始本机落盘前须§4.11.2服务器localSaving许可和本机取消/账号代数栅栏）。服务器在同一事务写所有业务目标、幂等回执及advisorAction.cloudApplied；A按回执更新云版本映射、上传状态并Q02读回。
4. B读到localSavedAwaitingSync只显示“另一个设备已确认、尚待云核对”，不执行本机原动作、也不显示已存在原账。
5. A关闭或丢失后，B登录可对同一个已确认云payload发起reconcile/applyBusinessCommand。服务器重验版本、来源和权限，重复返回原回执，未提交则原事务执行一次；B只拉云结果，不另用executeRaw写一笔。
6. A后续重连再发同commandId只得到相同cloudApplied；若云版本冲突则保留A本机与云版本进入核对，不吞本机已保存内容。
7. 取消只允许cloudClaimed且未localSaving/未决apply，按§4.11.2与apply共用CAS竞争；cancelled禁止晚到保存/接管。localSaving以后不得成功取消，已云提交不回退；结果未知先查原action，不换新ID。
8. 云恢复不能把不存在本机状态报告saved给原设备；设备各自localStatus，cloudStatus共享。A本机保存仅A知道，B回执直到拉取后才local.saved。
9. 人工表单同样C领域规则但无需AI云claim，可离线；其command提交S01时使用业务幂等回执。所有关联组原子云提交。

云端存已确认payload仍属当前账号私人业务，遵守权限与删除周期，诊断日志不保存此正文。不得将其混进公开日志或泛模型记忆。

#### 4.10.3 不合并命令日志、版本链与附件

新客户端引入store._commandJournalVersion=2及_commandJournal数组（受容量控制）；每条含commandId/type/payloadHash/payload/expectedVersions/resultVersions/dependencies/actionId/groupId/状态。本机记录+该条journal+outbox索引同次保存。Journal不按col+id合并；outbox可索引待提交command，不以最终快照替代其执行历史。

- 离线create100：目标不存在expected=null，client trusted codec算出v1；后续改120：新command2 expected=v1、result=v2、dependsOn=command1。S01按依赖顺序先create后update，不并发同目标。
- recordVersion采用可信codec对完整业务规范字段与上版本/commandId生成内容hash（v1/v2只是测试别名）；服务器使用同codec验证结果hash。updatedAt/_openid/_id/回执/附件状态不进入businessVersion。不能客户端随意传version成为授权。
- applyBusinessCommand只在原expected版本一致时提交；同commandId+payloadHash返回原resultVersions。不同payload冲突，不“刷新expectedVersion”重放旧命令。
- 本机前驱失败/冲突则后继命令保持waitingDependency，不直接发最终120；用户核对可产生新版本链，旧链标superseded/rejected但保留幂等依据。
- 附件用attachmentRevision及专用S04绑定命令；上传进度/URL回填不改变businessVersion，不引发已批准金额草稿变更。附件删除/新增是明确变化并校验attachmentRevision；业务读取仍展示分别保存状态。
- 旧outbox合并记录保留原索引和before/next，采用legacySnapshotAdapter生成一个明确“旧待上传快照”command，expected=原before hash或null，未知前置则reconcile，不重建不存在的中间历史。只在云确认后清除旧项，新操作进入v2journal，不reset旧数据。
- 云成功后journal可归档为最小幂等/依赖元数据，原业务payload按账号政策保留/清理；不删尚未cloudApplied或有后继依赖条目。容量到限提示待同步/导出，不静默合并或丢失。
- 云迟到ack必须匹配commandId/resultVersion，不能把新v2记录用旧v1覆盖；ack只更新上传/版本映射，拉取也按版本冲突规则。

#### 4.10.4 日期按业务分开，不扭曲种植事实

- 农事日志发生日：默认播种至收获区间；播前整地/准备作业可选phase=preSowing并标“播前准备”，无需改播种日。结束后对该季的实际收后整理可选postHarvest；未明确阶段跨区间则核对原季，不改农业日期。
- Cost账目发生日、粮食销售日：任意不晚于今天的真实日期，可早于播种/晚于收获，归属seasonId独立；例如播前买种、11月出售6月收获粮。不需要重开旧季或延长收获日期。
- Settlement实收付日：不晚于今天，可在收获后，不从账目发生日推定；账目日期与到账日期分别展示。
- 收获日期：不早于播种、不晚于今天；多季分行各自日期合法。季播种日/收获日更正只有明确用户意图C04/C12才改。
- Weather观测日按地块真实日期；季天气统计只取该季播种–收获范围，播前/售粮日期不扩展积温区间。
- 周期账 occurrence日期可以季外，明确季归属；任务未来日合法。财务归属与农业阶段不同，不用一个date predicate验证所有命令。

#### 4.10.5 原交易、活跃归属、删除份额与真实收付

新Cost保持totalCents为完整交易记录总额，allocationLedger=[{seasonId?,originSeasonId,amountCents,attributionState:active/deletedSeason/unassigned}]；兼容allocations输出同完整份额但带状态，新服务的查询必须过滤状态，不因季软删截减totalCents或paidCents。

- 总额=完整allocationLedger合计（含删除/未归属份额）；季/地块/当前在种范围仅求active份额；全部历史原账计一次含未归属部分，并显示“部分归属季已删除”。这保证删季份额从该季移除，其他季不变，真实收付不变。
- 单季删除时只标对应attributionState=deletedSeason，原Cost保留可查；相关日志/任务软删。不会因为原季被删就删除交易金额和结款证据。恢复改回active并合并，不用旧整账快照覆盖。
- C25地块永久删除将相关份额置unassigned并移除可用seasonId，保留originSeasonId仅审计（无敏感地块内容复活）；不还原地块、天气或季。剩余其他地active份额和Cost total/settlements不改，全部历史用“已删除归属”展示。
- 整笔C06 cost.remove是用户明确删除账本记录：原账墓碑，不伪退款。此行为从正常账本/账户统计中排除该条记录，需明确“账内余额变化不是实际退款”；本PRD不额外构造不可删银行流水。删季/删地仅归属变化不能等同C06。
- 恢复共用份额时先验证最新完整ledger、总额和已结。被删60/另40，用户编辑另份额45时C05必须同时核对完整total105才允许提交；若total105已确认，则恢复保留60+45=105。如果外部旧客户端/异常历史造成当前total仍100而完整合计105，或被删份额证据被改/丢失，C21返回RESTORE_CONFLICT，不写任何份额；用户核对产生明确新C05更正后才能恢复，绝不自动决定105。
- 欠款比例先按完整ledger（包括deleted/unassigned）分配，再按当前active范围取值，保证全局剩余与所有归属合计一致；删除归属不删除实际分笔。
- 旧删季已截减total/paid的记录仅在deletionInfo足够证据时显示恢复核对，不自动批量回算真实交易。缺证据标legacyAttributionReview；其他季旧金额保持不变。
- 所有旧client不能忽略状态字段修改这类账；兼容云写时若缺新ledger则在不破坏新归属的前提下合并，改变总额/结款须拒绝旧编辑并请新版核对。不能直接让旧UI把全部删除份额计入当前季。

#### 4.10.6 唯一尾差算法

对所有有效正权重项按seasonId字典升序排序，逐项计算前n-1项floor(totalCents*weight/sumWeight)，最后一项获得totalCents-前项合计；明确0权重项获得0不作为尾差接收项。无正权重拒绝，禁止用均分自动兜底面积缺失。手动分配按提供整数值核合计，不重分配。

F01 season-a/b/c等面积，总10000分唯一向量[3333,3333,3334]。剩余8000分先以原完整份额[3333,3333,3334]为权重对全部ledger计算，结果[2666,2666,2668]；查a只有2666，查a+b=5332，全部8000。按范围独立round不是合法实现。总額1分三等份=[0,0,1]，0份额允许但记录归属存在；欠款0剩返回全0。数量分配可按明确小数精度处理，但不得用金额尾差自动推斤数。

#### 4.10.7 收获行 schema 与旧售量双读

- C12 payload为mode=single/batch；single需seasonId/date/yieldJinDecimal/note；batch需rows[{seasonId,plotId,date,yieldJinDecimal,note?}]。plotId仅核对season归属，seasonId不可省；同季重复行拒绝。
- batch每行更新对应季收获，所有季+可选明确销售/结款在同组事务。总览只汇总rows，不把其他地行产量全落在入口季。单季可切回总数；切换不会改变未确认行。
- 旧harvest.rows没有明确seasonId时，不自动选现有当前季映射；展示旧总产量与行待核对，用户选择原季后才更正，旧读仍可用。
- 销售数量读取优先级：新grainAllocations及soldQtyJinDecimal → 旧saleQtyAllocations的明确season分配 → 单季grain类且calc.qty为明确售粮数量。仅多季calc.qty没有分配时总售量已知但各季未知，不按金额推量；其他按斤income不认。
- 多字段同时存在且金额单位/斤数不一致：返回GRAIN_QUANTITY_AMBIGUOUS，详情列差异，库存不选一方静默扣。用户明确核对后新schema成为权威，兼容字段同步写同值或保留旧字段但标superseded版本。
- saleCostId为单笔兼容，不覆盖同季其他销售。查询costs.harvestSeasonId/harvestRefs返回所有sale IDs；编辑必须明确costId，不能“再次收获”就改最新一笔。

#### 4.10.8 用量、扣库和成本估值

规范材料字段：{itemId?,type,name,quantityBasis:total/perMu,quantityDecimal,baseUnit,areaMuDecimal?,originalText?}。原unit="斤/亩" codec仅拆baseUnit=斤、basis=perMu；原rate数值保留，不猜。用户“用了2袋”=total/2/袋，不能乘面积；“每亩2斤/12亩”=perMu/2/斤/12，确定总量24斤并核对。无对应stock baseUnit不扣，用户自行确认换算后另C14，不模型隐式换算。

stockApplied映射[{itemId,baseUnit,consumedDecimal,movementId}]是原扣量证据：
- 新recordOnly/none：存农事不改库存；deduct需同名同单位已初始化及有效量。
- 编辑原实际用量且仍deduct：C08对相同itemId计算newConsumed-oldApplied并应用一次，旧/新各项完整校验。改材料item时原扣返补作为“实际用量更正”显式核对，不假删除回库。
- 从deduct切none/recordOnly：仅停止未来联动，旧已扣保留；卡片显示“原2袋扣量保留”。如果用户要纠正原实物用量需单独确认correctAppliedUsage命令差额，而不是开关造成自动回库。
- 切类型隐藏已填材料：保留原字段/旧stockApplied，显示非默认摘要；未明确启用材料不新扣或改变旧量。删除/恢复农事不动stockApplied库存事件，纠量另显式操作。

库存成本采用确定性移动加权均价：已知期初量/单位成本 + 每次已知入库数量价，按总成本/数量计算；出库按当时均价减成本，均价不随出库变化。价格未知的入库允许数量记录但估值quality=partial/unknown并列已知成本，不当0元；只有全部成本与数量明细齐才给完整估值。用户更正价格产生valuationRevision，不篡改原采购账；采购费用需C05单独或组确认。旧lastPrice保留为历史估值参考source=legacy，不宣称完整加权市值。

#### 4.10.9 账户起点与历史覆盖

Account新增openingDate、openingCents、openingKnown、openingSource=user/legacyUnknown，定义为该日开始之前时点余额。用户选择“按现在剩的填起点”则openingAsOfAt为确认时刻，之后仅加该时刻后的明确结款，不能再加全年已收付。两种起点必须有绝对日期/时刻摘要，由用户核对。

- 余额=已知起点+起点之后至指定截止的实际分笔；结款分笔occurredOn/occurredAt不可从cost.date推定。
- 旧已结仅有legacyPaidCents且无实际日期：当前覆盖摘要列“历史已结总额/日期未明”，不能作为任意历史截止的收付；若原账户已知可列其未定时覆盖，但钱包余额complete=false。
- 未提供期初：展示“已记到账净变动”，不把0当真实钱包起点；初始用户明确填0才openingKnown=true。
- 财务筛选按季时显示“该季归属的已收付”，不称真实钱包余额；钱包余额只按账户+截止，不按季强分真实存款。
- 历史资产负债需要截止时库存movement、opening和结款日期覆盖；若旧库存缺事件只能展示“当前已知库存参考”，不带进6月历史总资产，历史总值null/partial并列缺口。
- 当前价值同样标估值质量、未挂账户和缺期初；source和截止伴随AI答，不用一条小字免责声明掩盖错误合计。

#### 4.10.10 周期身份、漏期与修改

Rule含stable ruleId、scheduleRevision和effectiveFromPeriod；每次规则修改只影响下一未开始周期，当前周期不重排。身份不含dueDay：
- monthly：ruleId:M:YYYY-MM；
- weekly：ruleId:W:该周周一ISO日期；
- quarterly：ruleId:Q:原anchorMonth起每3个月的稳定周期序号；
- yearly：ruleId:Y:年份；
- 分期：ruleId:I:创建时固化的installmentIndex（1..N）。
修改同月31→30已记后不新增一期，scheduleRevision仅记录来源不改变已存在occurrenceKey。改变freq/anchor需结束旧schedule lineage并创建新的显式ruleId，确认提示旧已记/未记不被覆盖，不能默换身份重记。

每次打开查询从startAt至today的due occurrences，显示“到期待记/漏记”按日期排序，默认当前及最近漏期摘要，历史可展开。每次用户选择明确期次才生成草稿，不自动一口气补全部；草稿取消不占用期次，保存与fire同事务。

停用/删规则保留原occurrence幂等最小证据；删一期原账进入回收站仍占用该occurrence，恢复原账，不自动重新生成另一笔。永久删除后如用户明确补记该期，必须专用核对releaseOccurrence生成new attempt链接旧墓碑，未明确不得重记。分期已发生前期金额不因规则改总额重算，修改后剩余各期加总与新总额需用户核对且新总额不得低于已记总额。

#### 4.10.11 复合记活记费两种确认

完整明确意图如“浇水，花120已经给了老王，记上”：一张关联组卡显示Log+Cost+可选明确Task/Stock，用户一次确认，所有字段齐时本机/云各组事务一次提交，失败不部分伪成功。
只要求记活或费用缺失：确认Log即可，不猜费用；用户另选“再记花费”带logId进入已有表单/AI草稿，C05独立确认。费用取消保留已存Log。组卡可只采用其中明确无依赖的操作，未采用项rejected；费用依赖所存logId时保留该依赖，不做悬空关联。

#### 4.10.12 字段可见/保存/清空矩阵

| 字段族 | 隐藏后的值 | 是否参与本次计算/写 | 用户可见摘要 | 清空/恢复 |
| --- | --- | --- | --- | --- |
| fixed模式单价/数量 | 草稿局部缓存保留，不进业务 | 不参与金额；显式持久calc={mode:fixed}清旧calc依据 | 切回对应模式恢复 | 明确清空只清该缓存 |
| 多季分摊 | 所选季变更前值保留为草稿 | 按本次选中项重新G02；未选项需移除确认 | 总额/每季份额及变化必显 | 未传保留；移除份额显式patch |
| 未结款对方/约定日 | 切结款模式时缓存保留 | paid核对后debt仍留历史已结，不能误保留待收金额 | 已结/剩余/对方状态 | 改已收不删除已结分笔 |
| 农事隐藏材料 | 原值与stockApplied保留 | 不新增扣量；原扣量保留，修改实际量需显式确认 | 原材料/原扣量摘要可见 | none/recordOnly不返库 |
| 账户/附件/预算高级值 | 已填值保留 | 按明确现有配置继续生效 | 非默认、失败、影响金额必显 | 用户清空/删除才改 |
| 天气manual field=null | 表示手工标“缺测” | overlay覆盖API为null，当日该字段不计有效 | 手工缺测 | “恢复自动”移除overlay，重读API；不是写null |
| stageCalib | 独立用户观察保留 | 只按现有规则参考，不造进度 | 用户校准/参考来源 | 明确撤销才回规则估算 |

天气覆盖率三条分开：温/雨/风各分母=所选季播种至收获（当前季至today）每日数，分子=该字段有效观测/手工值的日期数；预报不混实况覆盖，未来不进分母。缺温不算积温、缺雨不算已知降雨，manual null是缺测不是0。SQL/模型/页面不能另定义分母。



### 4.11 最终命令注册与剩余协议收口（r4）

本节是C命令的最终注册表与字段路径；§4.4的upsert/动作组合是业务范围简称，不是可发送commandType。生成器只发送本表名称；不据简称另造接口。§4.10.1的create/update分离适用于本表明确列出的两种命令；预算set、收获upsert、账户列表配置等为下表锁定的单一领域动作，不自动按通用CRUD拆名字。

#### 4.11.1 唯一 commandType 注册表

通用Envelope字段按§4.5；所有update/删除/恢复需expectedVersions完整当前版本，create目标expected=null；聚合配置以tags/对应season版本为目标，不能只传子项任意version。Payload中的字段与“新增合法字段”共同组成该族允许列表，未知字段拒绝；后端合并原记录再领域全校验。

| C ID | 唯一 commandType | Payload必需与合法子操作 | 版本目标 / 原领域映射 |
| --- | --- | --- | --- |
| C01 | plot.create / plot.update | create{id,name,areaDecimal,address?}；update{id,patch{name?,areaDecimal?,address?}} | plots/id；plots.save |
| C02 | plot.locate | {plotId,selectedPosition{lat,lng,address},selectionReceiptId} | plots/id；用户选点结果 |
| C03 | season.start | {id,plotId,crop,sowDate,variety?,seedRateDecimal?,tillage?} | 新season=null+所属plot/同地growing集合版本；seasons.save |
| C04 | season.update / stage.calibrate | update{seasonId,patch{crop?,sowDate?,variety?,seedRateDecimal?,tillage?}}；calibrate{seasonId,observedStage,date} | seasons/id及受影响tasks；seasons.save |
| C05 | cost.create / cost.update | create完整CostPayload；update{id,patch}，合法字段以下统一 | costs/id及结款/归属证据；costs.save |
| C06 | cost.remove | {costId,reason?} | costs/id墓碑，非退款 |
| C07 | debt.settle | {costId,payment{id,amountCents,occurredOn,occurredAt?,timePrecision,accountKey?,method?,openingInclusion?}} | costs/id及tags账户起点版本；costs.settle |
| C08 | log.create / log.update / log.correctAppliedUsage | create完整LogPayload；update{logId,patch}；correct{logId,oldAppliedRef,desiredApplied[{itemId,baseUnit,consumedDecimal}],reason} | logs/id+tags/stockAppliedRef；logs.save及显式库存差额 |
| C09 | log.remove | {logId,reason?} | logs/id墓碑；不返库 |
| C10 | task.create / task.update | create{id,seasonId,title,dueStart,dueEnd?,source,why?,steps?,ref?,ops?}；update{taskId,patch{title?,dueStart?,dueEnd?,reason?}} | tasks/id；tasks.save/setDue |
| C11 | task.complete / task.dismiss / task.reopen | {taskId,date?,logId?,reason?}，complete需date；dismiss需reason，reopen无logId/date | tasks/id，若logId需原同季logs/version；tasks对应方法 |
| C12 | harvest.upsert | {mode:single/batch,seasonId?/date?/yieldJinDecimal?/rows?,note?,saleIntent?}；single/batch按§4.10.7条件必需 | 每行seasons/version，明确sales costs目标；seasons.saveHarvest扩行组 |
| C13 | grainSale.create / grainSale.update | create完整CostPayload且category=grain；update{costId,patch}；明确soldQtyJinDecimal/grainAllocations/harvestRefs | costs/id+季引用；C05同服务与额外grain校验 |
| C14 | stock.initialize / stock.item.create / stock.item.update / stock.move / stock.movement.update | initialize{itemId,name,baseUnit,openingQtyDecimal,openingOn,unitCostDecimal?,quantityOnly}；item create/update名称单位/阈值；move{itemId,direction,quantityDecimal,baseUnit,occurredOn,occurredAt?,timePrecision,daySequence?,unitCostDecimal?,recordOnly,sourceLogId?}；movement.update{itemId,eventId,patch{unitCostDecimal?,occurredOn?,occurredAt?,timePrecision?,daySequence?},reason}不允许quantity字段 | tags/version+原event/valuationRevision，原数量只计一次；stock对应方法与重算 |
| C15 | budget.set | {seasonId,mode:none/total/perMu,totalCents?,perMuPriceDecimal?,categories?}；mode要求对应金额 | seasons/id原budget；seasons.setBudget |
| C16 | recurring.create / recurring.update / recurring.toggle / recurring.remove | create完整RulePayload；update{ruleId,patch}；toggle{ruleId,enabled}；remove{ruleId} | tags/version+stable ruleId及期次；recurring.save/remove |
| C17 | recurring.recordOccurrence / recurring.releaseOccurrence | record{ruleId,occurrenceKey,date,costPayload}；release{ruleId,occurrenceKey,deletedCostRef,reason,explicitReRecord:true}，仅永久删除该期原账后专用操作 | tags/version+原期cost tombstone+config occurrence fence；不通过通用模型静默release |
| C18 | accounts.update | {listPatch:[{operation:create/update/remove/reorder,accountKey,values?,order?}]}，合法values仅name/openingCents/openingDate/openingAsOfAt/openingKnown | tags/version及引用costs；accounts.save扩保存字段 |
| C19 | configuration.apply | {kind:costType/incomeType/logType/subtype/template/keyboard,operation:create/update/rename/remove/reorder/reset,targetId?,values?,order?}；按kind条件验证 | tags/version，rename关联记录version；tags对应方法 |
| C20 | weather.correct / weather.reset | correct{plotId,date,fields{t?,p?,wind?}}；reset{plotId,date,resetFields:[t/p/wind]} | weatherDay/version与相应季失效标记；weather.setManual/resetToApi |
| C21 | season.remove / season.restore / season.purge | {seasonId,reason?}，restore含deletionInfoRef，purge专用强确认 | seasons/version+相关Cost ledger/log/task；seasons对应方法 |
| C22 | recycle.restore / recycle.purge / recycle.empty | {collection,id,deletionRef}；empty{targets[{collection,id,deletionRef}]}，不允许任意collection | costs/logs/seasons受限墓碑versions；trash对应方法 |
| C23 | memory.create / memory.update / memory.forget | create{id,userText,scope,sourceMessageId}；update{memoryId,userText,sourceMessageId}；forget{memoryId} | memory/version+deletionGeneration；memory方法 |
| C24 | profile.update（专用login服务） | {action:profile.update,nickname?,verifiedAvatarRef?,profileVersion}至少一项资料字段；runtime附sessionToken/expectedOpenid | users.version CAS+已验证owner/avatars票据；sync.updateProfile，通用业务命令与聊天不执行 |
| C25 | plot.remove | {plotId,affectedRecordIds,impactReceiptId}，完整expectedVersions由runtime绑定 | plot+所有季/关联/归属/weather；§4.9专用永久边界 |

新增合法字段的唯一名称：
- CostPayload：id/dir/date/category/subtypeName/splitMode/totalCents/allocationLedger/calc/expr/settlement/accountKey/note/logId/attachments/grainAllocations/soldQtyJinDecimal/harvestRefs。allocations仅Envelope进入兼容codec使用，生成写命令规范使用allocationLedger；旧例中的allocations在codec转换为active ledger，不开放双写两套。
- subtypeName是细分名称的唯一规范字段（≤60字符，来自已有细分或经确认新建）；旧Cost.sub↔subtypeName一次codec。splitMode是area/even/manual/current枚举；旧split/allocationMode↔splitMode，current仅单一明确季合法。create可选但省略为当前有效类型默认和单季current/多季可见待确认area；update未传保留，手动份额保持manual不自动改area，模板C19完整预填subtypeName/splitMode与calc/金额/归属，细分改名同步历史显示但不改金额。
- allocationLedger项：{seasonId:RecordId|null,originSeasonId,amountCents,attributionState:active/deletedSeason/unassigned}；active必须有效seasonId，unassigned为null。旧仅allocations的输入转换一次，不同时存有不同金额两套。
- calc：{mode:fixed/perMu/perDay/perJin/perMuPrice,unitPriceDecimal?,quantityDecimal?,quantityBasis?,areaMuDecimal?,peopleDecimal?,daysDecimal?}；fixed只存{mode:"fixed"}，其他模式相关量必需；§4.11.4控制旧calc。
- settlement：统一{state:unknown/unpaid/partial/paid,party?,dueDate?,initialPayments?}，存储Cost.settlement；state是唯一权威字段。不同时用settlementState/settlementStatus保存。旧debt.paidAmount/debt.settled等由codec双读/兼容派生，不让UI逐项直接写。
- state unpaid/partial需要party，partial/paid的initialPayments精确和已收合计匹配；paid总支付=total，unpaid=0，partial∈(0,total)，unknown无确定initialPayments且不计已收/确定欠款。既有结款记录不可借update转unknown清除原payments，必须专用核对。
- Payment持久化Cost.settlements项：id/commandId/amountCents/occurredOn/occurredAt?/timePrecision/daySequence?/accountKey?/method?/openingInclusion?。字段名date仅旧codec；timePrecision=date/minute/second；createdAt只是录入时刻，不能替代occurredAt。
- LogPayload：id/seasonId/date/phase:inSeason/preSowing/postHarvest/ops/text/machine/areaMuDecimal/growth/pest/moisture/materials/stockChoice/taskId/costIds；material唯一quantityBasis/quantityDecimal/baseUnit/areaMuDecimal按§4.10.8，旧rate/unit只codec。
- RulePayload：id/name/dir/category/sub?/frequency:week/month/quarter/year/startAt/endAt?/day?/anchorMonth?/calc?/installTotalCents?/installPeriods?/enabled/accountKey?；旧freq/cat/month改名一次codec。频率/锚月改变必须显式新ruleId，不能recurring.update偷偷更换lineage。
- stock.correctAppliedUsage没有另造未注册接口；纠农事原扣量唯一log.correctAppliedUsage（C08），生成卡显示原/新/差量；期次释放唯一recurring.releaseOccurrence（C17）专用页强确认。
- 业务clone、单项fieldSource、presentationReceipt、身份来源和授权版本均由harness持有，模型只看需要的字段，不将其作为可写payload属性。
- 模型旧draft tools参数经adapter生成上述Payload；新增/扩展时工具schema与注册Command同一字段定义，不在prompt内再造一个字段词典。

#### 4.11.2 取消与接管原子竞争

Action服务端新状态增加cancelled与executionGeneration。cancel、apply、reconcile共用同一action文档的事务CAS；cancelled/rejected为不可执行终态，apply必须先验证非此终态。

- UI“不采用”仅草稿未确认可直接rejected。用户确认claim后显示“确认中”，本机保存阶段不再暴露可成功的取消按钮；只能停止界面等待/查结果。
- cloudClaimed但本机尚未开始落盘、没有未决apply：允许cancel申请，客户端先对该动作确认代数+1并加cancelRequested本机栅栏。申请成功服务端cancelled；以后原generation的本机保存/云接管均拒绝。失败返回当前状态，不宣称已取消。
- 开始本机durable保存前，可信runtime获取动作localSaving许可并在本机单线程/mutex内检查executionGeneration、cancelRequested、当前账号；本机状态从claimed到localSaving原子转换。localSaving及localSavedAwaitingSync后取消拒绝CANCEL_NOT_ALLOWED，明确已保存或核对中；删除已存记录须新明确业务操作，不把取消当撤销。
- 服务器在action CAS写localSaving fence后禁止cancel，仅允许原confirmedCommand继续提交/接管。即使A失联，B按原payload恢复，不能执行不同payload；UI停等不撤销。
- cancel先赢：action.cancelled，任何apply/reconcile返回ACTION_CANCELLED，所有业务目标不存在；A晚回调保存因generation栅栏失败。
- apply/localSaving先赢：cancel返回CANCEL_NOT_ALLOWED或cloudApplied，不能把“已取消”显示给用户；原命令幂等读回。
- cancel状态未知：前端保留输入并显示核对中，不在本机另建账、不对相同草稿换ID。
- 旧action无generation/已completed只能核验原目标，不声称支持上述安全取消；可停止等待但不展示取消已执行任务。
- 新错误ACTION_CANCELLED/CANCEL_NOT_ALLOWED加入§4.5错误映射；事务日志仅metadata，不泄露已确认payload。

#### 4.11.3 同日起点与真实收付时刻

Account.startBoundary为{kind:dayStart/instant,openingCents,openingOn,openingAsOfAt?,openingKnown,openingRevision}。日期起点是指定日00:00，instant是用户确认的真实余额时刻；显示绝对日期/时间。起点字段更新有独立openingRevision，改变起点后所有旧包含判断失效并重新核对。

Payment.occurredOn必需，occurredAt可空，timePrecision说明精度；起点和到账日为同一天：
- occurredAt可靠且精度足以判断起点前后时直接比较（当天且正好相同瞬时视为已包含，不重复累计）。
- 只有日期或时间区间跨起点：不按录入先后推断。就近问“这笔是否已包含在今天中午的1000元里？”仅记录openingInclusion={openingRevision,included:true/false,source:userConfirmed}。
- included=true该笔不再加起点之后余额；included=false表示起点后新收付才累计。用户选“没确定”则coverage=partial，展示已知起点及已确定变动，完整余额null，不拼出1300的确定数。
- 明确发生日前于/后于openingOn的日期级支付可判断；同日dayStart起点则整日实际支付计入（起点之前的余额由用户输入），不可把“按现在”偷偷改成dayStart。
- 付款同规则，发生日未知旧legacyPaid只列缺口，不按cost.date/createdAt判断。字段时间仅在同日歧义或用户明确提供时问，不能强迫所有农户填小时分钟。
- 样本：12:00起点1000，晚上补录10:00收300（或用户确认已包含）→仍1000；14:00新收300（或确认未含）→1300。缺时刻且未确认→完整余额未知/partial。

#### 4.11.4 算式模式切换的持久化与独立售量

前端草稿缓存按calcMode保留未采用单价/数量，切回可恢复；缓存不是业务记录，不进AI统计/库存。
- 切到fixed并保存必须显式写calc={mode:"fixed"}，清除旧unitPrice/quantity/mu/people/days的持久计算依据；不因update未传保留旧perJin。expr保留用户当前加减输入或null清旧算式。
- 非fixed保存只写当前有效模式合法字段，其他模式缓存不写。编辑原账金额/模式同时展示算式差异。
- 如果已有明确销售数量，新schema soldQtyJinDecimal/grainAllocations独立保存并提示“数量不随金额改动”；用户未要求改售量则保持原明确量。旧calc.qty只在未切换模式的旧记录读取兼容；首次切fixed前用原可信calc.qty拟迁入独立soldQtyJinDecimal，用户核对后保留。
- 用户明确“只知道金额、不确认斤数”则soldQtyJinDecimal=null、grainAllocations=null并标grainQuantityStatus=unknown；库存待核对。grainQuantityStatus=known/unknown/conflict为新增合法Cost字段，只描述数量证据，不作为模型拍板。
- 样本旧grain1000斤×1元切fixed1200：卡显示“金额1200、原明确售量1000斤保持”或用户明确清售量；前者持久calc.fixed且sold1000、库存扣1000，后者calc.fixed/售量unknown、库存未知。不能读取失效旧calc产生两种无提示结果。
- 详情/AI均读独立售量，旧别名字段在new codec标superseded，旧client编辑若会丢新字段则拒绝，不静默降级；CSV已按用户要求取消。

#### 4.11.5 库存事件发生顺序与重算

C14 stock.movement.update是原事件价格/日期/顺序更正的唯一入口：新commandId+原eventId+expectedVersions绑定tags/事件版本；只允许unitCostDecimal/occurredOn/occurredAt/timePrecision/daySequence，明确null为清时间/未知价，不允许改quantityDelta或另发move代替更正。原movement ID和原命令回执保留，新更正receipt记录before/after与valuationRevision；从最早受影响事件重算，冲突无写。需纠数量时另明确C14 stock.move调整事件或C08log.correctAppliedUsage，不能价格更正暗改库存量。

每个itemId单独维护stockMoves：occurredOn、occurredAt?、timePrecision、daySequence?、eventId、commandId、recordedAt、quantityDeltaDecimal、unitCostDecimal?、valuationRevision。createdAt/recordedAt不能替代发生顺序。

- 不同发生日按occurredOn排序；同日有可靠时刻按occurredAt；日期级无顺序或与时刻区间重叠时，用户可一次核对daySequence（同item/day唯一整数），否则valuations=partial不输出唯一均价/历史余额。eventId仅稳定显示，不当事实发生顺序。
- 补录历史入/出库或更正价格/发生日，不改变已确认采购账金额，也不重复应用数量delta；从最早受影响事件开始按固定顺序重算后续库存估值并提高valuationRevision。原movement ID/command幂等保留，版本冲突先核对。
- 所有重算使用十进制定点/整数比例，unitCost精度6位，出库成本half-up到分，已知入库总成本不足时标partial。出库时剩余数量0将余成本归0并记录舍入尾差，不产无数量成本；负库存或不合法时序显示异常不静默归零。
- 数量可以按明确事件加总，但历史顺序导致中途出库超过在库须提示核对；没有充分顺序不能以最终正数掩盖中途异常。仅价格更正不改onHand，历史新事件新增只应用一次量变化。
- 乱序样本：1日入10袋×10元，3日出5袋，后补2日入10袋×20元。按发生顺序20袋成本300、出5成本75、剩15成本225；按录入顺序250为错误结果。
- 改价样本：上述2日价改30元，累计20袋成本400、出5成本100、剩15成本300；原采购Cost不自动修改，用户需要更正采购费则另C05或明确组卡。
- 历史同日两入一出无时刻/daySequence：最终数量可知、估值partial，提示核对顺序，不能用随机ID硬给225。


## 5. 全模块页面与操作实施规格

每个 M 项共同遵守 §2–§4，不因逐项重复而新建 runtime。每项“保留”继承已有全部业务字段；“调整”用于直接生成页面和 handler；测试对应 §6。隐藏高级字段时，已填摘要与待核对风险必须可见。

### M01 今天 · pages/index/index

- 用户目标：第一屏就能问参谋；田间做完立即记录、回家查今天事项。
- 保留：原农历绿色顶图、原天气行/本月净收、待办分组、手工记账/记活、账目和农事混合最近记录。
- 前端：上固定原顶图；中独立滚动“原绿色 AI 入口卡 → 双手工入口 → 待办 → 最近记录”；下原生 Tab。手工记账/记活双按钮在待办上方。待办为紧凑全宽清单，标题优先、地块/来源次级、日期右置，保留原任务排序；默认最多3条，超过显示“展开其余N件”，展开后可收起。不固定一条样例。无事项显示“暂时没有待办”，不下没有农活结论。
- 参谋入口：复用历史 56cc792 的绿色渐变、圆形麦克风、“跟参谋说”、金色 AI 角标和副标题。整卡点击独立 AI 页，范围默认全部在种季，切换后分别保存输入；旧 seasonId/taskId/history 入口兼容。独立页底部“今天”回首页，不建第五个原生 Tab。无首页聊天区、上滑/展开入口、底部 sug 或旧提醒横条。
- 事件：talk/manualCost/manualLog/openTask/openRecent；独立页 send/scope/history/returnToday 复用 H01–H04；Q01 提供真实数据；recent 必含 kind/id，点击 Q02 原记录。
- 状态：无地块、无在种季、游客、正常0/1/多待办、离线、AI失败；长回复、键盘和转写在独立 AI 页处理。手工入口不因 AI 失败消失，游客写前登录。
- 验收：T01/T02/T03/T04/T05；原顶图截图对比冻结；返回保留中部位置及会话输入，只有消息底部自动跟随。

### M02 公共参谋 · advisor-panel / pages/chat/chat

- 用户目标：自然表达农技、经营和农事需求，AI 执行查询与拟操作，不需要选择内部代理。
- 保留：统一领域 runtime、文字/现有语音图片、历史恢复、来源、工具状态、确认回执、旧聊天页入口。
- 前端：答案结构为结论/范围 → 关键数据/缺口 → 可核对来源 → 可选下一步。普通加粗不用通篇黄色底；运行过程可展开，关键缺测/未同步不能隐藏。
- 草稿卡：对象/日期/类型/金额数量/结款/影响范围；“修改、不采用、确认”；修改仅改字段，取消返回原卡；完成显示原记录与本机/同步状态，不再可确认。
- 事件：H01/H02/H03/H04、Q08、S05；account/scope/renderedViewRef 贯穿。新增 cost.update 等工具必须按 §4.4 对齐 schema、白名单和执行，不能只在 UI 展示按钮。
- 状态：idle/running/clarify/draft/stale/failed/resultUnknown；语音取消/权限失败/无插件，图片不支持，旧历史恢复和账号变更。
- 验收：T06/T07/T08/T09/T10/T11/T12/T13；真实模型回答、草稿修正、重复确认与来源定位需实测，不以固定回复代替。

### M03 账本 · pages/ledger/ledger

- 用户目标：“我这季到底花了多少，哪笔还没结”，先看清结果，也能直接问这些账。
- 保留：六工具原名/顺序，周期账状态，搜索/全部筛选，列表/月历/周历，补账，固定记一笔。
- 前端：简洁保存摘要 → 两行三列工具 → 周期状态行 → 搜索/范围 → 钱的三栏摘要和未结说明 → 三视图/流水。AI 轻入口置于当前范围附近或顶栏，明确“问这些账”，不常驻第二输入。
- 不把库存低、逾期、到期等关键状态一起藏掉；用标记/对应工具详情表达，不恢复首页横条。无筛选时不出现空“清空”条，有筛选时显示可清除条件。
- 查询：Q03/G03；默认沿用老用户上次明确范围，无已存偏好时默认全部在种季且标题准确；无在种季显示该状态并提供“全部历史”，不静默扩大。用户选择全部历史原交易计一次含未归属部分；季范围仅active归属。
- 事件：search/filter/scope/view/day/openRecord/catchup/ask/save；问账冻结发送范围与完整数据 source。原生滚动容器/稳定 item key，开关筛选/参谋不重建页或重置位置。
- 状态：空账、无匹配、长列表、结果变短、三视图、待同步、来源版本变化。日历空日写“未记”，不填零费用。
- 验收：T14/T15/T16/T17/T18；连续切换/返回不跳顶，金额一致，明细截断不缩小统计。

### M04 记账与原账详情 · pages/cost-edit/cost-edit / pages/cost-detail/cost-detail

- 用户目标：一句话或熟悉键盘完成记账，既能细算也不用读财务术语。
- 保留：收入/支出、fixed/perMu/perDay/perJin/perMuPrice、加减算式、面积/均分/手动分摊；日期/账户/往来方/约定日/部分结款/备注/关联农事/附件/模板/连续补账。
- 前端：顶部日期/方向与对象摘要，类型与大金额，原键盘；固定模式不铺单价/数量，切换算法才出现相关字段。金额、类型和对象不强制另开完整长表单。
- 人工计价：每人每天价 × 实际人·天；只有明确输入人数和天数才分字段相乘，否则显示实际合计量。不能暗加天数或从备注猜数量。
- 财务字段：日常问“钱给了吗/到账了吗”；选择未结才需对方和剩余解释，约定日可空；账户/附件按需展开，已有内容摘要可见。
- AI 修正进入现有表单完整预填或卡内编辑，编辑后回 H03 重算；手工 save 直接 C05。原账编辑保留 ID，删除 C06，结款 C07，附件 S04。
- 详情：原账总额与当前范围份额分开；算式、分摊、已结/剩余、关联、附件与保存状态，版本冲突提供原/现值核对。
- 状态：必需缺失、无合法季、金额/尾差异常、已收超过新总额、附件待传、草稿返回、连续日期未完。
- 验收：T19/T20/T21/T22/T23/T24/T69；保存一次一账、编辑不新增、分摊合计精确、日期进度不丢。

### M05 报表 · pages/report/report

- 用户目标：看懂当前范围“收入、花费、钱还差多少”，不用把统计当专业会计。
- 保留：今年/指定季/本月/全部四范围、分类/趋势/地块季对照。删除CSV导出、预览、复制及文件分享；不保留“当前筛选”第五项。账本明确选了某季时可进入该季报表，其余入口默认今年，不隐式复制复杂账本筛选。
- 前端：范围 → 账面收入/花费/差额 → 还没收/还没付 → 分类和月趋势 → 对应季面积/产量/单位成本。高级账户/资产组成可展开，首屏不堆满财务指标。
- 分类条形图与明细合一，每行能定位原账；不再同时显示图和一份重复同级列表。金额与文本同口径。
- 查询：Q03/Q05、G03/G07；时间范围财务统计与季单位成本身份明确，缺产量只显示已知量和缺口。
- 无导出：不生成CSV、不保留后台handler或分享/复制入口；相关原T27导出需求已由用户取消，不再是上线门禁。
- 验收：T25/T26；四范围汇总与当前标题一致、多季不重计、余额≠差额≠利润，原T27改为确认CSV全链已删除。

### M06 欠款 · pages/debt/debt

- 用户目标：“谁还没给我钱，我还没给谁”，直接核对原账剩余。
- 保留：应收/应付内部区分、未结/已结、逾期/约定日期、部分与全部结款。
- 前端：用户标签“还没收到/还没付”，对方+剩余优先；点原账查看已结与约定。按钮“收到一部分/全部收齐”“付一部分/全部付清”适配方向。
- 操作：Q05、C07/G04/G05/G06；部分结款输入 amount/date/account，更新原账，不新建收支；指定季显示比例，执行时说明原账总剩余与本次实际结款。
- 状态：无欠款、无约定日、逾期、部分、多账户结款、冲突。约定词“收粮后/年底”不自动假造具体已过期日期。
- 验收：T28/T29/T30；尾差与全局一致、不重复入账、新总额低于已结须阻止并核对。

### M07 库存 · pages/stock/stock

- 用户目标：知道家里农资和粮食还剩多少，记录不全也能从现在开始。
- 保留：农资/粮食、期初、只记录不扣减、入库/出库、预警、采购花费核对。
- 前端：现存摘要 → 同名同单位明细/低于用户阈值标记 → 出入库流水 → 操作。未设期初显示“填现在剩的/只记录”，不是强制补历史。
- 农资 C14/G08，采购与 C05 为显式关联组；必须选合法季/分摊或仅库存，不默认往季。不根据库存推采购交易或未提供价格。
- 粮食 Q06/G09：收获/已明确售出/剩余逐季分开；多季不完整斤数显示待核对，超卖负余量异常不钳零。粮食出售用 C13，不把出库自动当销售收入。
- 农事扣库：用户选择且同名同单位；编辑扣量差额，删记录/恢复不回库再扣；更正实物量需单独明确。
- 状态：未设起点、空、低阈值、单位不一致、扣量不足、数量归属不明、超卖、待传。
- 验收：T31/T32/T33/T34；所有入口库存和资产估值一致、无隐式换算/重复扣。

### M08 预算 · pages/budget/budget

- 用户目标：“这季打算花多少钱，还剩多少”，不要求会做分类预算。
- 保留：总预算、每亩目标、分类预算、实际/剩余/超支。
- 前端：季身份+已花/目标/剩余，默认只选总额或每亩，分类可展开；两者同时填时明确一个生效口径，不能让用户猜。未设预算无虚假0%或比例。
- 操作 Q05/C15、G02/G07；AI 可根据明确目标拟预算，不能主动猜合理预算或把建议直接保存。
- 状态：未设、已设、已超、面积改变、无在种季；历史预算仍按原季，提醒只在预算/账本相关处。
- 验收：T35；分摊实际一致、目标口径明确、无预算不报警。

### M09 资金账户 · pages/funds/funds

- 用户目标：知道钱到了哪个口袋，不先学账户配置。
- 保留：现金/微信/其他原账户、名称/期初/排序/删除限制，未挂账户说明。
- 前端：余额/统计截止 → 各账户 → 未挂账户 → 管理。创建记录允许不挂；账户初始0标“未提供期初，余额仅覆盖已记收付”，不是完整真实余额保证。
- 操作Q05/C18/G06；期初金额+绝对日期/时刻明确，按现在余额设起点不再加以前记录；旧日期未知标缺口。年度为变动，季为归属收付不叫钱包余额，按§4.10.9；引用账户不直接删。
- 状态：无配置、未提供期初、负余额、未挂、多账户分笔、引用限制、同步冲突。
- 验收：T36/T37；不把欠款计现金、不把最后账户覆盖全部已结。

### M10 资产负债 · pages/balance/balance

- 用户目标：理解账内已知“钱、物和欠款”的组成，工具名原顺序保留但不用学习术语。
- 前端：标“按已记数据估算” → 账户钱/库存成本估值/没收钱/没付钱 → 组成来源；高级净资产可看，不改成经营健康评分。
- Q05/G06–G09；不由 AI 猜机器市价、土地价值、存货市场价或完整财富。未记固定资产/期初/存货时标覆盖缺口，不补零。
- 点击组成返回原账户/库存/欠款；上下游保持同范围及截止日期。
- 验收：T38；组成合计、可追溯、缺口透明，无利润或财富承诺。

### M11 周期账 · pages/recurring/recurring

- 用户目标：周期发生时少重复填写，但不会自动多记账。
- 保留：周/月/季/年、起止日期、锚月、计价、启停、分期。
- 前端：到期待记先展示 → 原规则列表 → 创建/编辑；常用周期默认简单字段，锚月/分期高级展开且已有摘要可见。
- 操作 Q05/C16/C17/G10；“去记”只拟 C05 草稿，确认存成功再 fire。取消或失败不消耗期次。停用/删规则不删旧账。
- 状态：到期多条、月末、闰年、季锚、尾差、旧规则未绑定合法季；无合法季提示选季，不默认往季。
- 验收：T39/T40；重复打开/确认/重连同期一账，最后分期尾差精确。

### M12 地块、建地与开季 · pages/plots/plots / pages/plot-edit/plot-edit / pages/season-new/season-new

- 用户目标：以地块和季确定 AI 讨论对象，建起第一条记录而非完整档案。
- 保留：名称/面积/位置、当前季/投入/积温/降雨、往季、作物/品种/播量/耕作方式。
- 列表前端：地块名/亩数/位置 → 当前季 → 投入/已知积温/已知降雨三格 → 问这块地/往季。往季可折叠，但保留最近季身份和季数，老用户不必迷路。
- 建地：name/area 必需，map 可稍后；头像昵称、预算、库存与账户不是前置。新地用户明确“顺便开季”可连续填作物/日期，不重复地块字段。
- 开季：crop/sowDate 必需，选填品种/播量/耕作；Q04/C01/C02/C03。位置只由真实选择器用户选点，AI 不造 lat/lng。
- 编辑地块只更新原 ID；同地只有一个在种季，往季不改变归属。无在种季仍可问该地及往季。
- 删除整块地保留专用C25，展示所有季/关联/天气影响与不可恢复；与删季30天恢复明确不同，不在普通卡误触。
- 状态：游客、空、长名、无定位、未开季、当前季/多往季、开季冲突、整块地永久删除确认。
- 验收：T41/T42/T43/T70；两地同名需澄清、跨年季身份正确、无定位不挡记账。

### M13 种植季详情 · pages/season/season

- 用户目标：AI 围绕这一季帮助管理，事实、建议与执行结果有明确归属。
- 前端：固定地块/季/作物状态；概览/农事/账本/天气四区；季信息在显性二级入口并显示关键摘要，不第五Tab挤字。
- 概览：阶段参考/用户校准、已登记待办、投入/收支/欠款/收获与资料缺口；不复制整首页或增加第二常驻输入。问这一季打开 M02。
- 农事：日期时间线、类型筛选、未记录日、关联费；账本继承 Q03 三视图；天气 M16；季信息 C04。
- 季账本细分筛选在列表/月历/周历均可见，三视图、日详情、原账返回范围和“问这一季”的账本快照继承同一seasonId/category/sub；收支分开显示，不把收入并入花费。本页概览仍是整季信息，筛选合计单独标明。2026-11-07新增分摊33.33、收入50、带分隔符细分和清除筛选回归，财务及页面专项76项通过；原生WXML74191/WXSS41890编译摘要通过，但季页面专项导航及读取先后失败，season-filter-native-1794013664692/1794013880466/1794013928405保留failed，不能代替页面签收。
- 2026-11-07原生补验：移除验证脚本前置的单文件编译，先独立核对季导航；season-navigation-boundary-1794015499741连续四次读回同季、账号未变且原业务指纹不变，console只有系统信息，未推断此前失败的根因已确定。季账本新增可见“问这些账”，点击仍使用共用参谋面板，携带当前细分快照。season-filter-native-1794015751998的七项真实元素/路由检查通过：细分筛选列表原ID、月历翻月、日格原ID、周历翻周、原账打开范围、原账返回日期/筛选/视图、问账按钮发送前快照；含天气全部业务指纹不变且无业务保存、无发送AI请求。前轮1794015676247仍failed保留；此结果不签收真机、实际模型查询、滚动位置或多季写入。
- 当前季账本入口截图：season-ledger-entry-visual-1794015879338用真实pageScrollTo到750后观察“问这些账”、三视图和细分，截图ledger-ai-entry.jpg已核对，候选与原业务指纹稳定。最终本地流水线runs/2026-11-07T01-44-40-446Z-c133522f的599项、静态/知识库/文档/版本门禁通过；原生七项是本季只读范围链，并非全部G2/G3。该入口采用RICH hybrid-ui-design.zh-CN.md 33行“Do为主、按需唤起”原则，不新增常驻输入或复制聊天运行时。
- 当前合流边界：2026-11-07另一已存在会话“梳理农事参谋使用数据”正在同一工作区修改advisorAgent及公共聊天层；本任务停止重叠修改和原生并行导航，不覆盖该会话在途代码，不将此前571项通过当成当前合流结果。新增只读查询反例使用真实候选task-flow及非空季夹具，发现“统计本月收入”进入新增收入金额追问；保留失败测试，不删测试洗绿。待公共负责人修复并结束在途写入后，需统一重跑全量、原生专项和云端同源核验，再上传唯一完整包；天气原部署任务及手机验收仍未完成。
- 兼容旧 advisor→overview、cost→ledger、log→log、wx→weather 参数，目标映射保持用户原入口且不丢 seasonId。
- 往季：保持 done 状态，允许补账/农事/天气/收获更正；操作仍指原 ID，不默认当前季。收获撤回存在下一季时不重开两个 growing。
- 往季可见性：月历翻页覆盖该季原账日期，不止播种/收获月份；季外日期仅已有原账可进入日详情，未来日仍不可操作，不将整季边界扩大来补虚假“未记日”。列表和日详情明确标“播前准备/收后记录”，不展示负数或收获后的生长天数。原季播前/收后农事补进日期时间线，天气统计仍严格保留原季区间，不能污染下一季。2026-11-07季外原账/农事只读回归及前序筛选/页面专项78项通过，不等于真机或原生点击已验收。
- 季顶部待收待付以确定性剩款为准，兼容旧debt.settled未更新但已付款等于总额的记录，不显示虚假待付横条；结款未知不算确定欠款。新增全付/部分付/未知三状态回归，与前述季外范围和页面专项合计79项通过。
- 天气恢复链：移除resetEdit在强制拉取后再次loadWeather的重复请求，恢复只读回原季一次；每次请求绑定账号、季ID和页面代际，旧请求、离页或账号变化后的返回不更新页面、不弹错误。只移除所选字段手工覆盖，其他字段保留；新实况失败明确“已恢复自动来源，实况待获取”，不能说成全部手工值未改变。重复点击不重复执行，重新打开修正时重置字段选择，未选字段不执行；相关回归覆盖本机执行与网络故障，不作为真实接口签收。
- 合流后本地结果：2026-11-07另一会话修复“统计”查询误路由后，完整流水线runs/2026-11-07T01-21-46-105Z-65e4ef01的589项Node测试、静态/知识库/文档/版本检查通过，G0/G1通过，G2/G3/G4未触发，releaseAllowed=false；不把该本地检查点当云部署、原生整链、真机或上传验收。之前581项580通过/1失败仅是历史回归记录，不能覆盖新结果；公共代码仍由该会话负责。
- 2026-11-07统一合流只读核验：advisorAgent16个源码文件、userRecords10个源码文件云端逐字与当前候选一致，均Active、超时60/30秒；私有final-integration-20261107/finance-current-cloud-readback.json记录本轮原响应。账本六工具真实点击专项finance-tools-native-1794016484831共7项通过，应收/应付分别检查、金额与确定性汇总一致、返回保留账本范围，原业务指纹不变；该专项只覆盖现有账号数据，不替代多季/结款/库存写入验收。
- 操作 Q04/C04/C05/C08/C12/C20/C21；ID 关联，不猜历史。
- 验收：T44/T45；各区一致，旧参数可达，返回原季视图/位置，往季修改不影响新季。

### M14 农事录入与详情 · pages/log-edit/log-edit / season 农事原记录

- 用户目标：说“干了什么”即可留存，现场补充可选，不强制产生费用或库存动作。
- 保留：日期/作业类型、机械/材料/面积、长势/病虫害/墒情/备注、类型动态字段、费用/任务关联。
- 前端：对象/日期/作业首要；按所选类型显示相应字段。巡田不铺机械/药品，浇水不铺农药。已有隐藏字段摘要可看且不因切类型丢原值。
- AI 只转用户明确描述和可信范围，类型默认可提议；药品名称必须明确选/说，资料推荐不自动填成实际使用。
- 操作C08/G08；明确完整记活记费用用一张组卡一次确认、Log+Cost和明确联动事务；只确认农事先存Log，再记费用带logId独立C05核对，取消费用保留Log，按§4.10.11。任务仅指定taskId同季联动。
- 多季一次作业可生成明确分季记录/关联组，面积和材料总量分别核对，不能每季复制整笔投入或用量。
- 详情可编辑原 ID、看关联费用/附件，删除 C09不代表回库，恢复 M17。
- 状态：必需日期/季缺失、库存单位冲突、未设期初、费用取消、任务不同季、旧字段兼容。
- 验收：T46/T47/T48；保存活≠自动记费用；编辑材料只差额扣；取消费用保留已记农事。

### M15 待办与预警 · pages/task/task / pages/alert/alert

- 用户目标：知道该核对什么和依据，完成/调整可直接做，也可问 AI。
- 保留：来源/时间/理由/依据、实际状态、影响地块/阈值/数据时间、用药本地参考与原资料入口。
- 前端：任务标题/对象/日期 → 来源/为什么 → 怎么做/需现场核对 → 完成、改期/不做、问参谋。已完成显示是否有农事关联；无关联不造记录。
- 完成明确意图直接 C11 核对；有作业明细进入 M14或 AI 草稿，两者均可，不强迫先聊天。AI 明确完成请求也用 C11/C08。
- AI 建议不是已执行农事；任务来自规则/reference/user/advice正确标记，生成需注明 sourceTime/ruleVersion。
- 预警 Q07只对有位置/数据对象输出，未定位不列成实际受影响地；空数据不说无风险。改阈值/忽略需明确用户选择，不能隐性压制。
- 药品参考展示来源和适用边界，禁限用检查不宣称实时全国官方认证；用户操作不自动使用推荐第一种药。
- 验收：T49/T50/T51；0/多/过期、直接完成/改期/取消、无数据、资料过时，结果正确联动。

### M16 天气、手工修正与阶段

- 对应页面：season.weather、首页原天气行、alert、参谋工具；不新增无必要一级天气页。
- 用户目标：看懂预报/历史/手工值及缺口，AI 有据解释而不装作知道现场。
- 前端：绿色天气详情沿用首页底色但原顶图不重绘；预报、自动实况、手工、缺测分字段标识，更新时间/位置/已知天数可看。
- 手工表单允许负温，空值=null；reset 明确恢复哪字段/日期，再读原真实源，不填固定示例。修改往季只重算相应季日期区间。
- Q07/C20/G11；无定位提供选点，不阻断其他记录。接口错误/离线/旧数据区分，不以重试覆盖 manual overlay。
- 阶段校准 C04只根据用户明确观察，stage reference不可变成生长百分比或自动诊断。
- 验收：T52/T53/T54；负温、部分缺测、手工保护、恢复真实来源、跨季重算和风速单位。

### M17 收获、售粮、结款与回收站 · pages/harvest/harvest / pages/trash/trash

- 用户目标：AI 帮算这一季，也能分清“收了多少、卖了多少、收到多少钱”。
- 收获前端：季身份 → 日期/总产量或地块分行 → 备注 → 可选“同时记本次卖粮” → 已知周期结果。不开卖粮选项不展示销售/结款必填，不默认全部出售/全部到账。
- 卖粮：实际售出斤数独立可编辑（可以明确全售），单价/总额、买方、已收/未收/部分和到账账户；不把产量只读替代 soldQtyJin。实际售量未知允许仅金额记录，但库存标未知。
- C12/C13/C07/G09：收获与卖粮不同实体；同季多次售粮有多个原账，收获更正仅更新指定关联。已有 saleCostId更新同一账；无关联人工选原账或明确新销售，不按日期金额猜。
- 新金额低于已收阻止并核对；取消“顺手收入”不删除旧账；撤销收获不自动删真实流水，已有新季不能重开旧growing。售粮/结款允许收获后真实日期；收获每行seasonId明确，按§4.10.7。
- 回收站：账/农事/季、删除日期、30天剩余、关联数/分摊影响；恢复 C21/C22读当前版本合并，冲突提示保留，不覆盖其他季。永久删除单独确认范围，过期不可恢复；删当前季不清地块天气/往季。
- 永久确认绑定弹窗展示时的原记录及删季关联农事/任务/共用账快照；确认期间目标内容、删除状态或关联改变时要求重新核对，不沿用旧授权。清空只针对弹窗展示的目标，新进回收站的记录不被顺带删除，文案明确本次范围；账号变化后的迟到确认不执行。恢复失败不显示成功，成功区分“恢复到本机/待同步”；列表用collection:id稳定标识并保留原日期格式。2026-11-07新增上述五组页面/领域回归，相关130项通过，全部为隔离内存夹具，不执行实际账号永久删除。显性确认依据Ant Design X confirm.zh-CN.md快照8b76d6a的87–89行，仅采用设计原则。
- 回收站当前本地回归：runs/2026-11-07T01-35-50-612Z-87ad973b的599项全部通过，G0/G1通过且releaseAllowed=false；前轮account-lifecycle夹具缺少页面新增auth/db接口导致598/599，通过补齐真实测试依赖后重跑，不放松账号隔离断言。永久删季文案按新旧数据区分，新版原交易与结款保留、该季份额转未归属，不能说成交易被删除。原生只读编译工具仅返回长度摘要、未回传目标文件身份，trash-readonly-compile-1794015241617保留原响应但不足以签收回收站实际编译/交互；未做实际账号永久删除、注销或手机验收。
- 单独软删账后永久删季仍允许原账恢复：markLedger对已删账同样将该季份额转unassigned，保留软删日期、原金额/结款和其他季份额；本机与userRecords/advisorAgent三同源副本修复，独立反例通过。季账本当前筛选无结果时仍显示“全部”入口，范围标题补齐账户/金额上下限（含0）/未结款/附件/关联条件。唯一只读reviewer Fermat首轮报告3项must-fix，原模型修复后同reviewer限定复核86/86通过并确认闭合，已关闭、未新增agent；全量603项通过。两云领域副本此轮仅本地同步，尚未部署，不冒充线上修复。
- 2026-11-07真实恢复链：userRecords领域修复c39fcd50已部署、10文件读回一致。仅创建accept1107_1794018380770两地两季一笔100元共用账，份额60/40，实付20；全部命令同步成功。第一次直接返回云record的自动化包装失败、cleanup-failure保留；修正为结构化包装后恢复同一批对象、不重建、不重复付款，原账先软删→删60季→永久删季→恢复原账，云读回原total100/实付20/另一季40不变、被删季60转unassigned。resumed-receipt通过；测试账与两地两季随后仅按明确测试ID清理，云读回剩余0、原业务指纹不变。此为原生运行时领域命令→sync→实际云service，不替代全部原生表单、双设备或手机验收。
- 状态：未收、已收未卖、部分卖、部分收、多次卖、超卖/量不明、旧关联、下一季已开、恢复季冲突/期限。
- 验收：T55/T56/T57/T58/T59/T60；连改不重复收入，三事实分开，共用账恢复不伤其他季。

### M18 类型、模板与键盘 · pages/ledger-settings/ledger-settings / pages/tags/tags / pages/keypanel/keypanel

- 用户目标：按习惯快速记录，不必先学配置。
- 保留：收支/农事类型、细分、改名/删除/排序、常用账完整预填、键盘标准/大/简洁、功能键/震动/千分位/最近分类/长按清空。
- 前端：「我的」直达回收站；记账与补账不展示分类、键盘、模板和账户的管理入口。已有分类、键盘偏好继续生效；普通新账仅在已有同方向模板时提供套用。账户管理仍在报表，农事类型仍在农事流程。模板带入对象/数量前核对可用季，不能偷偷套另一季。
- C19：改名同步历史显示及模板；删除可选类型/模板不删原业务；用户原分类金额与归属不迁移。偏好本机，账号变化不能混带私人模板。
- 状态：空模板、删除被用类型、长标签、无合法季、大字布局、功能键冲突、恢复默认。
- 验收：T61/T62；五算法/分摊/日期正确预填，最近分类保留，长按不是唯一清空方式。

### M19 我的、资料、同步、隐私与账号 · pages/mine/mine / pages/profile-setup/profile-setup

- 用户目标：知道数据还在、参谋能做什么，并能掌控账号和删除；不需常驻聊天。
- 前端：资料摘要（头像昵称选填）/保存状态 → 记录与提醒 → 参谋与隐私 → 账号管理。正常状态安静，异常就近说明项目/数量/原因/处理；不是堆全部日志。
- 数据状态 Q09/S01：本机记录、待传、附件、对话、使用记录、失败/冲突、上次同步各自有证据。归属未确认旧数据只在有来源时出现，允许预览/保留/核对，不启动时强制认领。
- 隐私 Q08/C23/S05：对话/使用记录/明确记忆分别可查改删；删会话不删原账，删除后缓存/迟到结果不恢复内容；分享不附账/定位/原对话。
- 订阅 S03：天气/预警/任务额度和授权待登记，注明自动推送未开启。申请成功不等于登记/推送成功；不恢复定时任务。
- 资料 C24/S04失败保留原头像昵称；游客浏览与实质动作登录，不要求手机号/填资料。
- 账号 S02：退出隐藏旧数据保留原副本，15天处理可撤销，已注销空白重建专用确认，不由模型执行。未同步/冲突注销需处理或明确专用导出/保留方案，不能偷偷清理。
- 状态：游客/已登录/退出/closing/deleted、资料失败、待传/失败/冲突/旧来源、订阅拒绝、记忆已删、分享。
- 验收：T63/T64/T65/T66/T67/T68；隔离、恢复、隐私、破坏性测试用专用账号，正常页面不常驻输入。

### 5.20 路由覆盖表：26 页全部生成

| 实际页面 | 所属规格 | 默认主动作 / 后端 |
| --- | --- | --- |
| pages/index/index | M01/M02 | 说需求/手动记录，Q01/H01 |
| pages/ledger/ledger | M03 | 查范围/问这些账，Q03 |
| pages/report/report | M05 | 看明白账/导出，Q05 |
| pages/debt/debt | M06 | 结款核对，C07 |
| pages/stock/stock | M07 | 入出库/只记录，C14 |
| pages/trash/trash | M17 | 恢复/永久核对，C21/C22 |
| pages/recurring/recurring | M11 | 规则/到期记账，C16/C17 |
| pages/keypanel/keypanel | M18 | 偏好设置，C19 |
| pages/budget/budget | M08 | 总额/每亩目标，C15 |
| pages/funds/funds | M09 | 已收付/账户管理，C18 |
| pages/balance/balance | M10 | 组成来源，Q05 |
| pages/plots/plots | M12 | 选地/问这块地，Q04 |
| pages/mine/mine | M19 | 状态/隐私/账号，Q09/S01/S02 |
| pages/plot-edit/plot-edit | M12 | 名称面积/选点，C01/C02 |
| pages/season-new/season-new | M12 | 开季，C03 |
| pages/season/season | M13/M16/M17 | 四区/问季/原季更正，Q04 |
| pages/cost-edit/cost-edit | M04 | 精确记账/编辑，C05 |
| pages/cost-detail/cost-detail | M04/M06 | 原账/份额/结款，Q02/C07 |
| pages/log-edit/log-edit | M14 | 记实际作业，C08 |
| pages/harvest/harvest | M17 | 收获与销售核对，C12/C13 |
| pages/ledger-settings/ledger-settings | M18 | 配置可达，C19 |
| pages/tags/tags | M18 | 类型/模板，C19 |
| pages/task/task | M15 | 完成/改期/问参谋，C11 |
| pages/alert/alert | M15/M16 | 来源/影响对象，Q07 |
| pages/chat/chat | M02 | 旧入口及历史，H01/Q08 |
| pages/profile-setup/profile-setup | M19 | 可选资料，C24 |


## 6. 前后端联动验收用例与可复现样本

测试中的数字、ID 均为隔离夹具，不是用户真实数据；相对日期用测试固定 today 与 Asia/Shanghai 解析后显示绝对日期。可直接用本节生成测试，不把页面点击通过称作真实业务验收。

| ID | 输入/前置与操作 | 期望前端结果 | 后端/数据断言 |
| --- | --- | --- | --- |
| T01 | 首页已有农历/天气/净收，刷新日期数据 | 原顶图样式不重绘 | 原真实日期/天气/账本源，样式冻结 |
| T02 | 待办0/1/6条，含过期和rule/user/advice | 无样例强固定，各来源及日期正确 | 只显示Q01原任务，不增假待办 |
| T03 | recent一账一农事，点返回 | 打开对应原详情，恢复位置 | kind/id引用准确，无重建记录 |
| T04 | 点击原绿色卡，输入未发送，独立页今天返回/再进入/键盘 | 首页无内嵌聊天；输入可达，原文本、范围与首页滚动保留 | 同一范围thread复用，不因导航重发request |
| T05 | 游客/无地/无季/离线/AI失败 | 浏览可达，写前登录，手工替代存在 | 无私人泄漏、无假AI回复 |
| T06 | 明确“东地昨天下肥120元没给老王” | 不重复问对象金额；核对未付 | draft字段来源正确，不写库 |
| T07 | 两个同名地，或“第二笔”无呈现ref | 就近澄清而非猜 | 未解析前不生成可执行写目标 |
| T08 | 卡内修改金额，返回/取消 | 更新差异与版本，原字段预填 | 旧payloadHash确认拒绝，新版本重算 |
| T09 | 双击确认/跨设备同action/超时 | 原回执或核对中，不新增卡成功 | 相同动作至多一笔，claim不是commit |
| T10 | 云任务仍running，点停止等待后查结果 | 说明仅停止等待，能查原任务 | 原reqId继续查询，不重复提交 |
| T11 | 语音拒绝/插件无/取消/改字 | 回文字并保存已核对文本 | 未发送不模型请求，无原录音默认存 |
| T12 | 图片失败/不兼容/附件伪造 | 可补文字，能力限制明确 | 权限与格式校验，无模型fileID绕过 |
| T13 | 换范围/账号、删除会话/记忆后迟到 | 旧账号结果不进入新界面，历史可恢复 | owner/deletion generation栅栏，不重放写 |
| T14 | 全历史/当前季/指定往季/指定地块筛选 | 正确标题、三栏汇总 | G03同源，不把历史叫当前 |
| T15 | 搜索类别/细分/备注/对方/地名再切三视图 | 条件不丢、统计不变 | 完整normalize/query一致 |
| T16 | 长列表滚动后切三视图，开关筛选/参谋，返回原账，再缩短搜索结果 | 筛选、日期与位置保留；结果变短仅限制到合法滚动范围 | 原记录稳定ID、共用查询范围，不重建滚动容器或因打开弹层清空状态 |
| T17 | 云端101条以上，明细显示前50 | 明细截断明确，统计完整 | 全量分页，不以50条计算总额 |
| T18 | 本机新账未传，问这些账 | 当前屏幕结果且标本机来源 | 快照覆盖outbox，旧云账不替代 |
| T19 | 0.1+0.2、100+20-5、2*3、三位金额 | 合法0.30/115；不合法阻止 | cents精确，任意表达式不执行 |
| T20 | 100元分三个等面积季，再手工33.33/33.33/33.34 | 尾差可见且合计100 | 同输入固定顺序，合计10000cents |
| T21 | 日工价100元，明确3人×2天或6人天；编辑原账回填 | 显示实际人天口径，不暗乘未录入天数 | 6人天合计600元；旧people字段保持原实际口径，编辑仍同原账编号 |
| T22 | 已结80，改原总额70 | 提示结款核对，不静默改 | 原金额/paid不变，版本错误拒绝 |
| T23 | 修改已有账/取消编辑、保存模板 | 同记录预填/返回，不重复 | C05 update原ID；模板独立 |
| T24 | 连续补账切日/中断/回原账 | 未完成输入与日期进度留存 | 未记不插零账，无重复保存 |
| T25 | 报表同筛选与指定季、含多季费用 | 汇总与账本一致 | G03、原总额一次、份额精确 |
| T26 | 两季一季无产量；跨年季 | 已知产量/缺口，每斤待补 | null不补零，面积产量绑定季 |
| T27 | 用户已取消CSV导出能力 | 报表无导出、预览、复制或分享入口 | 无CSV生成或文件操作handler，流水线不再要求native-csv |
| T28 | 原账100，已结20，指定三季份额 | 剩80比例显示，原账可核对 | G04尾差合计8000cents |
| T29 | 再收到50→余30，再全收，重复相同动作 | 结款不变成新增收入 | 只更新原paid，幂等，账户实收 |
| T30 | 无约定日、仅“卖粮后”，原账变更 | 不虚假标逾期，冲突可核对 | 未解析日期不造 dueDate |
| T31 | 未设期初，选择只记录/填现存5袋 | 均可用，不强补旧账 | 只记录不扣，期初明确 |
| T32 | 已扣2袋，编辑为3袋，再删/恢复农事 | 只补扣1，删恢复不实物回库 | delta幂等，同名同单位 |
| T33 | 袋与公斤不一致/用量超过库存 | 请求核对/只记录选择 | 不隐式换算或负数掩盖 |
| T34 | 多季grain卖1000斤但数量未分配，或其他按斤收入 | 粮食待核对；其他收入不扣粮 | G09不按金额比例推斤数 |
| T35 | 未设预算、每亩30/20亩、总额优先规则 | 无0%，目标600或明确总额 | G02实际，目标规则一致 |
| T36 | 初始1000；实收300/实付200；待收500 | 余额1100，未收另列 | G06不算500到账 |
| T37 | 同账现金收50微信收30，选择本年视图 | 分账户明细正确，年度变动独立 | 不最后账户覆盖、不把期初+本年当累计 |
| T38 | 未挂账户、库存成本100、缺其他资产 | “已记数据”组成可追溯 | 不AI估市值、G06–G09一致 |
| T39 | 月31日、闰年2月、季度锚月、起止 | 正确到期/说明，草稿取消不记 | G10 occurrenceKey稳定 |
| T40 | 分期100/3，尾期与双设备确认 | 33.33/33.33/33.34，至多一期一账 | 保存后fire，尾差精确 |
| T41 | 建地name/area有，定位拒绝 | 可保存地和记录，天气缺位置 | C01合法，无自动坐标 |
| T42 | 开季小麦跨年、同地已有growing | 身份正确，冲突提示 | 一地一在种，不新建第二季 |
| T43 | 改地名/面积后查往季 | 历史归属不重建 | 原ID与历史记录不迁移 |
| T44 | 旧advisor/cost/log/wx参数/四区返回 | 兼容并恢复相同季/视图 | Q04/Scope对象正确 |
| T45 | 已开下一季，补旧季账/农事/天气 | 提示原季，更正可做 | 新季记录与区间不变 |
| T46 | 巡田只填日期/类型；取消费用 | 能存农事，费用没填不记 | C08与C05独立确认 |
| T47 | 推荐药品在资料第一项，用户未说用了 | 实际药品不自动填 | 资料候选≠业务事实 |
| T48 | 同次作业两季，面积/材料分配 | 明确合计与各季 | 不各季重复整份扣量或费用 |
| T49 | 点任务完成无农事，或带明确同季log | 状态区别“已完成/有记录” | C11无伪造log，只指定同季关联 |
| T50 | 改期/取消/过期/重新放回 | 明确状态，原因保留 | 原task更新、无新重复任务 |
| T51 | 缺定位/过时资料/不存在阈值来源 | 不显示确定影响/处方 | Q07来源限制，拒绝假安全结论 |
| T52 | t=-5，p=null，wind=2 | 负温保留，雨量未知 | G11不空转0、不负温丢弃 |
| T53 | t=null,p=3；手工t=10后自动刷新 | 缺温不算当日积温，手工不覆盖 | 字段级overlay和覆盖率 |
| T54 | 恢复自动字段/往季天气改正 | 重读源，原季资料重算 | 不固定示例、不影响新季 |
| T55 | 收获10000斤不卖；后售4000×1.2，已收2000 | 收获10000/已卖4000/剩6000/待收2800 | grain income4800，paid2000，三事实独立 |
| T56 | 同季再次卖3000斤、分别结款 | 两笔原销售与总剩量可查 | 多次sale ID，收获不复制覆盖 |
| T57 | 更正产量10000→11000，取消顺手收入 | 仅产量变，销售原账不删 | saleCostId稳定；售量不自动改 |
| T58 | 旧收获无关联、新总额低于已收/超卖 | 人工核对，异常明确 | 不猜date/amount，不静默删款/钳零 |
| T59 | 原交易100已付80、归属60/40，删60季；合法更正总额105/另一份额45或注入旧数据合计冲突 | 总额/实付不因删季变；total100则RESTORE_CONFLICT，用户先更正total105才恢复 | 保留60被删/45活跃，不覆盖45；拒绝合计错误原子无写 |
| T60 | 恢复growing同地已有growing、恢复done、>30天 | growing冲突，done可恢复，过期不行 | G12/原关联不误伤 |
| T61 | 类型改名/删可选、模板排序删除 | 历史展示同步、原账仍在 | C19不删业务、无金额批迁 |
| T62 | 五算法模板/大键盘/最近细分/长按清空 | 预填口径正确，文字可读 | 偏好保留，未知季要求选 |
| T63 | 头像失败/游客/不填昵称 | 旧头像保留，可重试/浏览 | C24不覆盖原，写前登录 |
| T64 | 离线本机存→重连上传→读回 | 分开local/pending/synced/附件 | outbox durable，无重复写 |
| T65 | 冲突两版本/旧来源未归属 | 可预览保留核对，不强认领 | CAS不静默覆盖，不清缓存 |
| T66 | 订阅拒绝/授权成功但登记失败 | 三额度与待登记，推送未开启 | S03不计已推送、不启定时 |
| T67 | 删除会话/使用记录/明确记忆，分享 | 三类独立，业务不删、不附私人账 | tombstone、晚回调不复活 |
| T68 | 退出/换账号/15天注销撤销/已注销重建 | 当前账号数据隔离，流程可达 | S02/session fence，仅测试账号破坏测试 |
| T69 | 输入金额但未说明结款；旧客户编辑带新分笔记录 | 显示结款待核对，不假已付/未付；旧编辑限制明确 | unknown不计现金/确定欠款，新字段不丢；同命令payload异则conflict |
| T70 | 删除地块含当前/往季/天气/共用账 | 专用不可恢复影响摘要，取消不变化 | C25所有目标版本验证、其他地份额保留、不声称30天恢复 |
| T71 | 云claim后A本机已存、还没上传，B查同action再接管 | B不显示云账已存；接管后显示cloudApplied；A重连不重记 | 原确认payload/command同身份一次云事务，local状态按设备分开 |
| T72 | 离线create100再update120，同record两命令；先上传create的旧ack迟到 | 最终120，前驱未通过后继不执行，附件上传不改金额版本 | journal保留两条依赖，不col+id合并；旧ack不覆盖v2 |
| T73 | 6月收获季11月卖粮；播前买种；收后才到账 | 可记录真实日期并绑定原季，不要求改收获/播种 | C05/C13/C07季外日期合法；weather仍原农业区间 |
| T74 | 10000分三季和剩8000分，分别查a/b/c/a+b | 总份额3333/3333/3334；剩2666/2666/2668，a+b5332 | 先完整ledger分配再筛选；0权重不给尾差 |
| T75 | A/B两季各收1000行；旧saleQtyAllocations明确500/300；新旧数量冲突 | 两季各1000，旧明确量可读；冲突显示待核对 | batch各seasonId事务，不全落A；冲突不选一方自动扣 |
| T76 | 总用2袋 vs 每亩2斤×12亩；已扣2切recordOnly | 分别2袋/24斤；切换不返库，原扣摘要保留 | basis/baseUnit明确，只有实际用量更正才delta |
| T77 | 11月设置当前余额1000；旧paid无日期；6月库存缺历史 | 起点后才计变动，历史余额/估值显示缺口 | openingAsOfAt/日期明确；旧结款不落账目日，缺历史不拿当前代替 |
| T78 | 月31已记后改30；隔月有漏期；删一期账再打开周期 | 同月不新记，漏期可选，删除一期先恢复 | occurrenceKey无dueDay，改规则下周期，墓碑仍占期次 |
| T79 | 明确记浇水并花120已付；另一次只确认农事取消费用 | 完整组一次确认；分步取消费保留农事 | Log/Cost/明确Task/Stock原子组；无悬空依赖 |
| T80 | fixed隐藏数量、巡田隐藏材料、manual温度清空/恢复 | 草稿不丢、旧calc清理；不新扣；manual null缺测 | 矩阵与温/雨/风分母一致，T84查保存读回 |
| T81 | C08纠原扣量/C17释放永久删期次、预算/账户操作 | 注册表唯一名与字段，非法属性提示 | command枚举/条件schema一致，旧字段只codec |
| T82 | cancel先赢/apply先赢/取消后A迟到保存、B接管 | 成功取消不出现账，提交先赢不可取消 | actionCAS+generation+本机栅栏，cancelled不可apply |
| T83 | 当日12点余额1000，晚上补上午收300/下午新收300 | 已含1000，未含1300，未知partial | 真实occurredAt或openingInclusion绑定openingRevision |
| T84 | 旧1000斤销售切fixed1200，保存再问账/查库存 | calc.fixed；核对保留独立1000斤或明确unknown | 不从失效calc回退，独立quantity/source读回 |
| T85 | 入10×10出5，补出库前10×20；改价30/顺序未知 | 剩成本225，再300；顺序未知partial | 按发生事件重算，数量不重复，原采购账不改 |
| T86 | “机械/飞防”manual分摊保存/编辑/模板预填，库存原事件20→30 | subtypeName飞防/splitMode.manual保持；原入库量不重复、剩成本300 | Cost严格schema与旧sub/split codec；stock.movement.update绑定原eventId/version |




T59唯一定案：删季不改原交易总额/实付，恢复仅变归属状态；ledger合计与total冲突一律RESTORE_CONFLICT且无写；用户先C05明确更正105才恢复，不自动选择重建105。快照只是被删份额证据。

### 6.1 关键样本的统一夹具

- F01：三季等面积，费用10000 cents；期望分配3333/3333/3334。欠款剩8000 cents按原[3333,3333,3334]权重先分配[2666,2666,2668]再筛选，不单季round。
- F02：一季收获10000斤，销售4000斤×1.2元=480000 cents，已收200000 cents，待收280000 cents；再次售3000斤为另一 costId。
- F03：旧季season-old已结束，新季season-new同地在种；所有更正 explicit season-old，weather区间不覆盖新季。
- F04：离线本机cost-pending写入+outbox，云没有该账；问账必须使用当前本机快照并标来源，写时重新校验。
- F05：账号A req-A/action-A in-flight，切B后迟到；B会话、缓存、outbox、余额和UI均不出现A内容。
- F06：共用cost-shared含60/40份额；删除一季后其他份额版本改变；恢复先核对最新状态，不覆盖、不构造合计错误。
- F07：天气 t=-5/p=null 与 t=null/p=3 分日，手工 overlay 和恢复自动值；积温按现有作物阈值规则，不由模型临时变公式。

## 7. 生成、实现、审核与统一验收流程

### 7.1 前端设计稿生成交付合同

输出完整可点击设计稿，26页、§2.2关键状态和§6输入可走通。各页面须标UI编号、对应M/Q/C/H/S编号、状态、输入、显示来源、错误、返回位置与样例断言。演示数据不可暗示已接真实接口。

保留原顶图资产/代码与版式，不改四Tab、六工具顺序，不恢复横条/sug。现有v4通过新的需求差异修订，不把此次PRD等同已修改v4。设计审核同时看默认快速路径与高级完整能力，不只审首页截图。

### 7.2 后端操作逻辑生成交付合同

逐条输出操作 adapter、schema、权限/范围校验、领域计算、版本与幂等、保存/outbox、跨设备核对、云CAS/事务、原记录关联、错误映射及自动化测试。对“当前已有/扩展/新增”建清单，禁止凭工具名存在宣称业务已通。

- 所有写路径包括人工表单走相同领域规则；AI另加draftVersion/payloadHash/approval校验。
- 服务端不能只验证JSON字段格式，必须重复验证金额/分摊/结款/季唯一/库存/归属/版本等关键不变量。
- 自动上传不等同已同步；云端读回与来源定位必须有实际记录证据。
- 不新建更换供应商/组件库/SDK平台，不增加广泛execute_anything或任意数据库工具。
- 新schema对旧client兼容：云先支持旧/新字段，不批量改历史记录，未知可选字段保留。
- 错误允许继续使用旧数据与手工表单，不用删除缓存/数据回退修复。
- 正式公测、数据规则或微信API实施时须核对其当时官方文档；本文没有借技术规格扩大用户权限。

### 7.3 有界并行和唯一文件归属

完整实施时独立模块可并行开发和独立夹具测试，但不一次创建大量代理；先由集成负责人声明本轮实际worker数量和独占目录，默认有限并发、按任务需要调整，用户本轮要求的文档通审只使用一个独立review subagent。

| 工作包 | 独占页面范围 | 共享需求由谁处理 |
| --- | --- | --- |
| 集成/harness负责人 | chat页、advisor-panel、utils、cloudfunctions、全局配置/共享样式 | 所有Q/C/H/S与schema、统计、同步、天气、回执 |
| 今天 | index页面及本页样式 | 向集成请求Q01/H接口，不写共享工具 |
| 账本与录入 | ledger/cost-edit/cost-detail、keypad、settings/tags/keypanel | 金额/分摊由集成独占 |
| 财务工具 | report/debt/stock/budget/funds/balance/recurring | 财务/库存计算及云规则集成独占 |
| 地块与农事 | plots/plot-edit/season-new/season/log-edit/harvest/task/alert | 天气/任务关联/收获/删恢复底层集成独占 |
| 我的与数据 | mine/profile-setup/trash界面 | auth、sync、清理和恢复底层集成独占 |

测试文件指定唯一写者，独立单元测试可并行。共享微信开发者工具页面操作、同账号真实云写入、部署/上传串行合流。review只读同版PRD与用户约束，不在通审时改代码、数据或文档。

### 7.4 独立 review 要求

完整PRD自检后只起一个review subagent。评审必须检查：

1. 四项反馈真正改变定位与交互，而不是只增加免责声明。
2. AI核心是否贯穿全部模块；是否把图形路径保留误写成AI可有可无。
3. harness、业务后端、前端职责/作用是否明确；有无仅依赖提示词的约束。
4. 26路由、关键状态、五算法、三视图、六工具、往季更正等完整覆盖。
5. 每项操作能映射现有基础或明确新增，前端事件到后端输入/错误/回执/返回链完整。
6. 收获/售粮/实收、共用账、欠款比例、库存差额与删恢复、天气缺测、周期发生及账号栅栏不矛盾。
7. 简单财务表述与完整内部规则共存；默认流程不强配置长表单。
8. “可生成”不只是抽象建议，必需字段、枚举、幂等单位、目标ID、失败路径和测试输出可直接实现。
9. 当前事实、目标设计与已验收状态分开；无新范围/分批/发布授权扩张。

review结果分 must-fix / clarification / optional，指出具体章节、反例与建议。主负责人修订must-fix后按同一范围自检；必要时同一reviewer复核，不再启动一批agent。评审结论不代表用户签收或实现上线。

### 7.5 最终实施验收与交付边界

- 自动化：在既有tests扩展T01–T86，全部单测/页面事件/路由/组件静态检查；重点金额、库存、季归属与回执。
- 界面：4一级及全部改动二级流程，320/390/430、小屏大字、键盘、安全区、长列表、空态、错误态；原顶图冻结、Tab今天返回与账本防跳。
- 真链路：隔离账号真实建地开季 → 农事/库存/费用 → AI查询及草稿确认 → 收获/部分售粮/部分结款 → 下一季 → 更正往季 → 删除恢复。真实模型/写入/同步读回/来源定位不得用fixture代替。
- 破坏性账号/永久删除测试只专用测试账号，不处理实际农户数据。
- 完整模块一起集成，只形成一个最终候选；兼容云函数验证后上传完整体验包，核对版本/实际体验状态并提供官方体验二维码。
- 上传成功只称体验包上传，不自动提审/生产发布、修改权限或恢复定时任务；手机重新扫码/安全区等代理无法验证事项单列。
- 上述是后续实施验收要求，不是本轮文档任务已完成这些动作的声明。

### 7.6 本轮独立 review 记录与文档验收

- 2026-11-05，仅启动一个独立只读 reviewer（Newton），未启动其他评审或实现 agent。review 完成后同一个 reviewer 复核修订，不以新增 agent 代替修正。
- 首轮通读正文并对照当前源码，提出10项 must-fix 和2项 clarification；修订§4.10、日期/收款/分摊/库存/周期等前文及T71–T80。
- 同 reviewer 复核收敛5项执行细节，修订§4.11与T81–T85；再关闭细分/分摊合法字段及原库存事件更正命令，补T86。
- 最终结论：“完整PRD可指导前后端生成（待实现验收）”；限定复核无剩余 must-fix。此结论仅为生成规格审核，不是用户签收、实现测试或发布验收。
- 主负责人结构自检：26真实路由逐项匹配app.json，19模块规格、C01–C25操作范围与最终注册表、86唯一验收用例、JSON样例可解析、引用及历史附录完整；关键尾差/售粮样本算术核对通过。
- 原未提交v1.1以本轮编辑前读取的完整原文校验，仅提高附录Markdown标题级别；不使用HEAD旧v1.0作为保护比较基线。
- 业务源码哈希与本轮初始一致；v3/v4设计稿、云函数配置、原包0.13.3及工作区其他修改保留，没有部署、上传、提审、提交/推送、数据操作或新生产验收。
- 86用例是可生成验收规格，尚未作为新版业务全部执行；后续生成必须完成§7.5真实链路和手机验收，不把此次文档通过当上线完成。

### 7.7 实现验收证据台账（2026-11-08补证，不是全部签收）

本节从0.14.2工作树的覆盖与缺口台账持续补证，不替代§6规格，不把单个测试文件或模拟器截图当作整条用例验收。旧503项结果属于2026-11-05历史，当前门禁看§0.3及对应冻结run；页面集成测试运行真实页面、store、sync和云端service，但数据库与wx为隔离内存夹具，不是原生UI或真实云。

证据缩写（文件均位于`miniprogram/tests/`）：D=`business-domain.test.js`，C=`business-command.test.js`，S=`business-sync.test.js`，V=`v5-pages.test.js`，F=`rich-finance.test.js`，A=`rich-advisor-ui.test.js`，L=`v5-native-layout.test.js`，R=`rich-data.test.js`，G=`guest-browsing.test.js`，W=`rich-cloud-scope.test.js`，P=`profile-state.test.js`，O=`account-lifecycle.test.js`，M=`money-flow.test.js`，K=`ledger.test.js`。引用具体行为而非文件整体代表通过；所有表项仍须完成右列缺口才可签收。

右列自2026-11-08起按§0.3最新范围执行：仅手机真机/实体双设备检查取消为非必需，其他原生模拟器、真实接口和数据安全缺口不因取消手机测试消失。历史未测结果不改写为已测。

真实云E1=`tmp/v5-review-real-ai-result.json`：2026-11-05 17:54:44，北京时间，同源隔离函数hy3查询/拟账/修改确认、请求读回及26个布尔检查通过，生产用户写入0，临时函数已清理。它不是所有线上入口或同机整链验收；后续仅有客户端依赖修复与旧同步类型改名兼容扩展，未把未重跑部分说成新实测。部署E2=`tmp/v5-review-userRecords-readback.json`与`tmp/v5-review-advisorAgent-readback.json`：24个依赖文件逐字一致，Active及30/60秒超时核验。

原生N1=`tmp/v5-native-final-routes.json`及`output/v5-native-final-*`：26页浏览/预填与当前console匹配检查，不是完整写流程。N2=`output/v5-audit-home-320.jpg`、`output/v5-review-home-320-expanded.jpg`及`tmp/v5-audit-layout-320.json`：320首页布局、展开返回；N3=`output/v5-0.14.2-{home,ledger,plots,mine}-430-large.jpg`及`tmp/v5-0.14.2-home-430-large-layout.json`：430宽/23号字体一级页可读及首页实际尺寸。N2/N3都是模拟器，不是手机验收，且不同账号状态截图不可混称同账号整链。

| ID | 已有准确证据及其范围 | 仍须补充，未签收部分 |
| --- | --- | --- |
| T01 | L顶图模板/内部样式hash，F天气缺测，N2/N3原顶图；2026-11-08实际当前位置只读接口返回当天起16天预报，各天气字段已知、页面当前位置标记，原账号数据不变 | 定位失败/手选/自动刷新原生组合仍补；手机测试已取消，不列必需门禁 |
| T02 | V来源/日期、默认3条和展开收起；N2真实1条；home-layout-recent-1794126020295四个setData只读视觉样例0/3/6折叠展开行数正确、长标题与日期可读，整轮因后续导航仍failed | 真实任务数据0/6条及过期、多来源组合的展开按钮，手机；只读样例不代表真实任务计算或完整整轮通过 |
| T03 | V专门T03最近账/农事原kind/id跳转、215滚动位置保留、不重建原记录，N1原账浏览；0.14.4真实rc元素tap打开同cost ID，滚动220后返回；2026-11-08 readonly-remaining-1794130464806真实原账点击/120返回、原农事以已有记录页面呈现夹具实际tap，同原id/seasonId/编辑态与返回位置通过，store不写，整轮7项及cleanup通过 | 正常数据排序使农事自然出现在recent的组合未覆盖；页面呈现夹具不代表排序已验。手机测试已取消 |
| T04 | 原N2内嵌证据仅作历史，不签收当前首页；2026-11-07原生整卡tap进入独立chat，文字未发送→底部今天→返回滚动120→再次tap恢复文字及全部在种季范围；本轮草稿随后恢复，业务指纹不变。私有regression/home-original-card-20261106/result.json；L/A新增编码/旧入口、游客内存草稿与账号代际隔离 | 手机软键盘、安全区、大字、消息底部跟随仍待实测；原生截图不能代替手机验收 |
| T05 | G游客边界与全部空页、V空态，N3首用及现有数据 | 原生离线/AI失败替代入口、无地有历史组合 |
| T06 | S默认unknown不编结款；E1拟账只草稿并确认；19:22:06隔离模型明确120元/2026-11-03/老王未付生成正确草稿且无业务写 | 完整原句/昨日换算与原生卡核对；模型解释超时恢复有故障注入单测，非本次自然超时实测 |
| T07 | C拒绝不匹配目标/范围；19:16:46隔离模型同名10/20亩澄清、各轮“第二笔”无引用不拟写入 | 同名澄清有45秒超时样本，不能当稳定通过；真实连续澄清选定后的原生确认 |
| T08 | V草稿编辑预填/取消、C新版hash/范围；2026-11-07draft_ui_check_1794017155324真实模型拟12元费用、修改按钮进原表单预填、取消返回同卡保留、再次改备注后原save(false)仅云草稿修订为v2、真实“不采用”点击云端rejected；5项通过、无业务落账、测试会话deleted=true/items=0 | 物理金额键盘修改/保存点击、完整差异展示、真机；原save处理器不等于物理键盘按钮 |
| T09 | S/C重复点击、云命令幂等/接管；E1confirmationIdempotent | 两设备真实UI同时确认/超时核对 |
| T10 | A stop waiting保留reqId且不调cancel；2026-11-07stop_check_1794018066151真实发送只读请求rmw5s1ijlli5l8k时sending=true，真实停止按钮令sending=false且reqId不变，原云请求仍succeeded，真实查询按钮恢复同reqId结果且用户输入只有1条；3项通过、无业务写、测试会话deleted=true/items=0 | 手机端表现及自然超时；本次停止不宣称取消云端任务 |
| T11 | A录音转写核对、拒绝回文字，G退出晚回调 | 真机麦克风拒绝/插件不可用/取消/修改发送 |
| T12 | A超限/不兼容图片，O/C外国及未验证附件拒绝 | 真机图片失败、格式/权限及文字替代 |
| T13 | A会话/账号切换，S迟到ack，G/O账号栅栏 | 真实两设备、删除会话后迟到UI隔离 |
| T14 | V当前在种与历史保留，F报表范围，W云范围，N1/N3标题；readonly-remaining-1794130464806真实全历史6笔与原账totalCents独立统计收563/支661/差-98一致 | 指定季/往季/地块组合真实三栏金额仍需覆盖 |
| T15 | M完整筛选/关键词，R地名搜索；readonly-remaining-1794130464806真实细分搜索input、列表/月历/周历实际tap，条件与汇总一致，清空恢复6笔 | 类别/备注/往来方/地名全部组合原生核对仍需补 |
| T16 | ledger-scroll-native-1794122818746当前6笔缩短合法限位/三视图/筛选取消/原账返回；readonly-remaining-1794130464806实际三视图tap、筛选关闭、原账点击返回200位置、无结果搜索合法限位通过，数据与队列不变 | 参谋组件关闭按钮、大量长列表仍需补；手机测试已取消，旧失败回执保留 |
| T17 | W超过1000条完整分页、rich-agent-runtime T17账目105条/展示8条/truncated=true/总额105/原编号；天气105条 | 原生明细截断提示与大数据总额；云工具当前上限8条而非规格示例50条，必须明确展示数 |
| T18 | S现代命令快照包含原账/待上传；2026-11-07真实请求rmw5r5v23g9z93a限定在种季agri筛选，本机2原账快照支出586/差额-586，实际模型query_summary/query_costs两工具与2原编号一致、无草稿无业务写；测试会话删除读回deleted=true/items=0，原错误ctxKey/messages清理检查保留失败且原请求不重发 | 同机新增未同步账“问这些账”真实模型与重连状态；此结果是已存在账目发送快照，不代替未同步新账 |
| T19 | D/K金额按分、0.1+0.2、非法乘法/三位小数；前序onKey五计价证据保留；2026-11-07 keypad-component-1794045471051以官方SDK查询自定义组件内16键，真实数字/加号/小数/等号得到0.3、删除键longpress清空、真实切按亩及单价2.5/面积12得到30，3项通过、退出未保存、原账号/业务/队列不变 | 其余三种计价与保存按钮、真机输入/布局；此前选择器、渲染等待与连接失败证据仍保留，不能把SDK模拟器当手机 |
| T20 | D/K3333/3333/3334，V零份额编辑；2026-11-07 split_native_1794046147560真实数字键输入0.01、三季平均分0/0/1分、完成键保存并云读回；同ID改100元、手动60/30/10及原金额10000分云读回，截图已核图 | 规定100元33.33/33.33/33.34向量与不同面积比例、真机；整轮清理遇云端storage仍记failed，定向原对象续清理成功，不合并成整轮通过 |
| T21 | labor-readonly-1794122363528真实字段与键盘内部tap：100元×3人天=300、6人天=600，无暗乘天数、无保存；原编号编辑预填及取消另见T23 | 人工原账编辑回填、费用实际保存和手机；3人×2天需明确输入6人天，不新增未录入天数字段 |
| T22 | D/R已结款不能降低总额，V陈旧编辑拒绝 | 原生低于已收金额提示及原记录读回 |
| T23 | split_native_1794046147560同原账改100元、三季手工60/30/10云读回；original-edit-readonly-1794123919752真实原账→编辑→键盘改金额→返回取消两项，金额/分摊/账户/备注预填与原对象一致，原账/结款/队列不变。首次等待超时回执保留 | 保存模板及模板删除、原账编辑保存和手机；本轮取消验收不代替真实编辑提交 |
| T24 | V新增账号/代际隔离的本机草稿、分摊方式、手选已记日期未保存输入、成功保存仅消耗当日及后日草稿恢复；2026-11-07真实页面离页重进专项bookkeeping-draft-reentry-1794012990627通过，两日12.34/56.78、manual/even、备注及结款恢复，原本机草稿逐值还原且业务指纹不变；历史weather变化失败保留 | 真实日期按钮点击、补账保存/完成进度、手机杀进程与重启恢复；handler和开发者工具页面离页恢复不等于完整T24签收 |
| T25 | F报表overview/structure/trend/rows同33.33；2026-11-07原生今年/本月/全部真实tap及指定季原ID入口与确定性汇总一致；用户取消CSV及第五范围 | 往季、跨年和多季组合的完整原生汇总核对；不再要求当前筛选→报表→导出 |
| T26 | F专门T26已知产量100/缺1季/costPerJin=null | 原生跨年季/面积/产量缺口展示 |
| T27 | 2026-11-07用户取消CSV导出；F新增全部入口/handler删除检查，原CSV工具移除，native-csv门禁删除 | 不再要求手机CSV验收；原CSV结果仅为历史 |
| T28 | D完整剩款向量、V同域分摊，F季范围剩款 | 原生三季部分结款余款合计 |
| T29 | C原账分笔事务/幂等，F超额/陈旧支付，E1commandSettlement | 两设备真实部分/全结UI与账户一致 |
| T30 | M相对约定原样/无假日期，F陈旧剩款拒绝 | 原生“卖粮后”与无日期逾期提示 |
| T31 | V新增失败无半张库存、单位全覆盖及只记录流水0delta、数量独立2；S完整页面→实际service隔离库同步组事务通过；stock-units-cancel-1794123601940原生4项：默认不记采购、九单位/数量、只记录开关、取消，业务写0/原指纹队列不变；v5采购原型无自动账及无默认选季反例通过 | 原生期初保存和只记录保存、组事务真实云读回及手机；当前取消路径不代替保存验收 |
| T32 | D/S/R既有边界；harvest_native_1794115562817真实农事2袋保存扣到8、编辑3袋仅补扣到7、领域删除后回收站真实恢复仍7，同原log与任务云读回；3项整链及清理通过，原业务不变 | 库存初始化表单、删除确认按钮、单位picker系统选项、手机；本轮单位仅受控change，期初/删除为领域夹具 |
| T33 | R/F同名不同单位，D库存不足拒绝 | 原生不自动换算与可回到只记录 |
| T34 | F多季数量歧义与公斤不当斤，D旧总量冲突 | 原生非卖粮按斤收入不扣粮、缺分配核对 |
| T35 | V预算单一basis，M每亩/总额优先，S预算规范命令 | 原生未设预算不显示虚假比例 |
| T36 | D账户分笔/起点，M旧账户口径，S同源账户汇总 | 真实账户实收实付与待收分开 |
| T37 | D账户分笔和起点边界，S跨年到账按到账日 | 原生现金50/微信30各账户与年度视图 |
| T38 | F账面/现金/利润文案，M资产派生，N1资产页；2026-11-07真实模型将-98差额称净亏，新增工具financialBasis及口径提示；advisorAgent14文件读回一致/Active60s；真实请求rmw5o08j9hfcxge回答“账面差额为负”、不等于现钱及最终利润，6原编号正确、无业务写 | 原生缺账户/库存历史时金额完整度与追溯；这一次真实只读回答不覆盖全部财务异常组合 |
| T39 | D/F既有规则与取消；harvest_native_1794116085294真实建周期表单、到期tap取消无occurrence、再开后3期完成键保存；期次8月31/9月30/10月31，实际交易日11月8独立，云读回3笔；原生日期picker仅受控change，非系统选项点击 | 真机、周/季/年原生和系统日期选择；本轮周期页排版曾失败，业务5项不能代替视觉验收 |
| T40 | D/S/E1既有尾差保护；harvest_native_1794116085294实际3期3333/3333/3334分合计10000，完成后禁重复、云读回；11月8截图后周期页标题/说明/操作分行，完成仅展示已记完共3期，320/375宽三状态只读截图核图 | 两设备同一期真实竞争及真机；页面布局修复尚未上传，完整目标未签收 |
| T41 | F取消选点不自动getLocation、拒绝无效面积；S最终页面建地未定位 | 真机定位拒绝后保存、后补选点 |
| T42 | D一地一在种，S最终页面开下一季 | 原生小麦跨年、已有growing冲突 |
| T43 | S plot更新/跨账号ack不重建季，D目标原ID | 原生改面积名称后历史仍原归属 |
| T44 | V专门T44逐项旧/新参数同原往季ID/status；2026-11-07season-weather-ui-cancel-1794016246436真实概览/农事/账本/天气四区切换均保留原季ID，season-filter-native-1794015751998原账返回保留筛选与日期 | 其余旧/新入口参数原生核验及滚动位置，往季实际数据与手机 |
| T45 | S最终页面链下一季→旧季更正，R天气区间 | 同机原生旧账/农事/天气各更正，新季不变 |
| T46 | V/S既有边界；harvest_native_1794115562817真实施肥表单→保存并记费用→原cost-edit→取消，农事及扣库存保留、没有未经确认的账目 | 巡田最低输入、费用实际确认/失败及手机；本轮取消路径不代表费用保存验收 |
| T47 | V推荐药首项不预填实际材料 | 原生从任务记活不将资料候选当已用药 |
| T48 | S多季AI农事事务/按亩材料、D总材料要求明确分配 | 两季真实同作业合计与各季库存/费用 |
| T49 | V/S既有边界；harvest_native_1794115562817只完成明确同季taskId，云task.done及logId指向原保存农事，原其他任务不变 | 直接完成无农事状态的原生确认、跨季指定任务拒绝与手机 |
| T50 | V任务改期确认，advisor规则刷新不覆盖用户日期 | 原生取消/过期/重开与原因；缺完整状态组合专测 |
| T51 | V无天气预警可行动空态，advisor农药本地参考边界 | 真实缺定位/旧资料/无阈值来源，禁止确定处方；缺专门模型反例 |
| T52 | W/F既有边界与取消证据；2026-11-07 harvest_native_1794046500216真实SDK输入-3.5℃/0mm/风2并保存，原日天气云读回；SDK输入框真正清空雨量后保存为null，页面两天雨量均缺测、原季身份保持。4项整链通过，测试对象清理读回0、原业务不变；前序选错倒序日期等失败保留 | 手机输入法/触摸清空与真机；SDK input不等于手机软键盘，未改用户原天气 |
| T53 | R/F既有字段overlay与迟到栅栏；harvest_native_1794046500216旧季手工t=-5/p=null后实际刷新按钮保持原手工值，缺测数量页面可见 | 本轮测试地未定位，刷新没有调用真实气象源；有定位地块自动刷新与手工覆盖并存仍待实测，不能以此次缺源刷新替代 |
| T54 | D/C/F既有字段选择及恢复边界；harvest_native_1794046500216开下一季后原季天气改-5，下一季云对象逐字不变；真实恢复自动按钮移除overlay，云src=api/t=null/p=null，页面明确未定位、不伪造实况，截图已核图 | 有定位地块恢复后重新读取最新自动实况、只恢复选中字段、手机；未定位缺源不作为真实气象接口成功 |
| T55 | D/S/E1既有证据；2026-11-07 harvest_native_1794045740233真实收获输入/保存10000斤不新增粮款，真实新增销售4000斤/4800元/已收2000元，原编号云读回、库存真实粮食tab显示6000斤；随后欠款原生输入2800并确认，原4800账款结清、不新增收入 | 手机、到账账户与页面原记录来源跳转；收获完成后的信息弹窗确认为mock、建地开季为领域夹具，不把这些称作实际点击 |
| T56 | harvest_native_1794045740233原生新增第二销售3000斤/3600元未收，库存剩3000斤；两笔销售不同原ID；第一笔再收2800结清，第二笔再收1200剩2400，分别云读回分笔，7项整链通过；测试记录已清理、云读回剩0、原业务指纹不变 | 手机与双设备同时结款、账户余额交叉读回；原生模拟器单设备结果不替代这些环节 |
| T57 | harvest_native_1794045740233开下一季后原收获表单默认不记收入，真实改11000斤并保存，原两笔销售及结款对象逐字不变、新季仍growing，库存4000斤；原季归属保持，未生成第三笔粮款 | 收入开关取消动作、旧缺失关联记录核对、手机；本轮未点击收入开关后再取消 |
| T58 | V旧收获缺季ID不改另一季、F超卖负余量、D已收保护 | 旧收获无sale关联手工选择原卖粮账，不猜日期金额 |
| T59 | D专门T59合计100冲突无写→明确105→恢复60/45/实付80 | 原生冲突提示与用户更正后恢复 |
| T60 | R当前季冲突/过期，S旧季done恢复不挤当前季，E1restorePastSeason | 专用账号原生growing/done/30天边界 |
| T61 | K类型/模板增删排序，D configuration历史名称，reset业务字段保留 | 原生重置/改名同步后旧数据仍可查 |
| T62 | K/V既有算式、五模式及千分位；keypad-component-1794045471051真实组件数字tap与删除键longpress通过，按亩页面截图已核图，原偏好未改 | 手机大按键/简洁/震动/长按清空、模板unknown季；SDK长按不代替手机触摸 |
| T63 | P资料失败/版本冲突/空昵称，G游客，E1profileAuthority/avatarRejected | 真机头像选择失败保留原资料 |
| T64 | S最终页面离线→重连→同步读回、附件命令版本保护；mine-state-readonly-1794125819962真实保存明细展开/收起两项通过，8类状态可读，未开启推送、业务与队列不变 | 同机真实断网/重连及附件上传读回；状态展开不代替同步/附件实际验收 |
| T65 | S冲突需用户核对新链，local-ownership-ui隔离/取消/保留 | 两设备冲突原生预览及旧来源归属核对 |
| T66 | submsg拒绝/登记失败/晚回调，N3三额度且推送未开启 | 真机订阅授权/拒绝与待登记，不开启推送 |
| T67 | C删除会话保留待上传命令；ai-records使用事件隔离删除，D记忆忘记 | 原生分别删除/迟到不复活和分享不带私人账 |
| T68 | O退出/注销15天/撤销/重建/epoch栅栏，G退出浏览 | 专用账号真实注销/撤销/重建；不得测真实农户 |
| T69 | S未知结款不假已付，C旧写不能抹新归属与分笔，同ID异payload拒绝 | 真实旧客户端编辑限制、原账云读回 |
| T70 | F弹窗冻结影响集，D/C新增目标原确认失效，A普通AI卡只转专用页；E1plotConfirmationGuard/paymentPreserved | 专用账号原生永久删除/取消/完整影响摘要 |
| T71 | S A本机未上云→B仅接管原确认命令→A重连一次 | 两设备真实local/cloud状态区别 |
| T72 | S同记录完整journal链、旧ack/附件不改业务；新增读取父依赖临时失败保护 | 两设备迟到回执真实UI；未知任务只查同ID |
| T73 | D季外销售，S页面6月季11月销售/支付、V农事明确pre/post | 原生播前买种及收后到账日期 |
| T74 | D完整分摊向量/V同域剩款口径，W专门T74 a/b/c/a+b分别2666/2666/2668/5332分 | 四组合真实模型查询与原生合计 |
| T75 | V批量各原季/D旧数量与总量冲突，永久删除其他季60仍明确 | 原生批量收获与旧明确数量冲突核对 |
| T76 | D总材料/每亩/聚合差额，V hidden材料与recordOnly保留 | 原生2袋/24斤及已扣后只记录不返库 |
| T77 | D账户/库存起点/顺序unknown，S起点汇总，V缺覆盖待核对 | 原生历史余额/估值缺口，不取当前代替过去 |
| T78 | D周期身份/漏期/释放墓碑/F取消，S固化期数 | 原生改31→30同月不新记、删期先恢复 |
| T79 | S明确农事/费用一次事务、失败不留半张；最终页面手工费用独立确认 | 同机真实AI完整组/分步取消费用 |
| T80 | V fixed/隐藏材料/季外草稿，D/R manual null | 原生隐藏字段切换、清空/恢复天气并读回 |
| T81 | C/D唯一命令枚举/schema/非法字段，S预算账户库存草稿事务 | 原生更正原扣量/释放期次与错误可改 |
| T82 | C cancel先赢、apply先赢互斥，S晚回调/接管 | 双设备真实竞争及本机取消栅栏 |
| T83 | D同日起点included/excluded、V实际时刻/起点revision | 原生12点余额1000，上午/下午300及unknown |
| T84 | V旧1000斤切fixed独立售量保留/旧calc清空、S同步 | 原生保存后问账/库存真实读回 |
| T85 | D事件补录225/更正300与数量不重复，V未知价/date，E2同域副本 | 原生补录次序/未知顺序缺口与原采购账不改 |
| T86 | D/C细分及manual原账字段，K模板，D原event更正库存估值 | 原生飞防manual保存/编辑/模板与事件20→30 |

交付缺口仍为专用同机UI整链、真机权限/键盘/分享/布局、上述真实模型特定反例、官方体验标记/二维码和提审。`automation_testaccount`在本轮返回空列表，不能冒用真实账号做永久删除/注销；公众平台既有安全拒绝仍需用户手工接手。此次台账是覆盖审计，不把所有行标绿，也不把候选上传当最终签收。

19:22补充：本地自动测试508项通过，新增最近记录/旧入口/截断/组合分摊及解释超时草稿保留测试。意图探针首轮同名/明确未付请求timed_out；次轮同名和序号澄清成功但验收夹具缺tags抛错（不是业务失败）；修正夹具的创建响应超时，核验原函数已Active后仅恢复同一函数，最终明确未付草稿成功、同名再次超时。全部原失败留存在`tmp/v5-intent-cloud-probe-before-recovery.json`、`tmp/v5-intent-cloud-probe-fixture-error.json`、`tmp/v5-intent-cloud-probe-resumed-result.json`，不可合并成“一轮全部通过”。最后一轮确认前业务写入0；临时函数清理完成。实际工具已拟草稿、后续解释超时丢草稿的问题已修复，明确标解释未完成且业务未保存，确认权限/hash/版本/范围不改变；同一reviewer66项与非法/混合/迟到删除反例复核通过。19:21:18部署advisorAgent并逐文件读回14项一致，超时仍60秒。本轮除测试外没有修改客户端运行文件，未为测试新增重复上传包。

19:47补充：原生范围往返发现typing重置隐藏原文本，已修复并实际CUA回到全部在种季观察文字输入可见，`tmp/v5-native-scope-mode-fixed.json`。原生旧对话确认弹窗已显示可用4字符按钮，只取消继续隔离；修复其他超长确认按钮并加入全部页面静态检查，风险content不变。509项自动测试通过，同一reviewer82项限定复核通过。完整0.14.3于19:47:04（北京时间）上传成功，1,751,925字节，源码摘要e55897959b7928d06737d6fd83112c00d3b4a8302f6109adc4cdf0d6249b2865上传后一致；仅证明候选上传，官方体验标记/二维码、真机/完整同机链及提审依然未证实。

20:42补充：T25/T27报表CSV预览随范围和返回记录刷新，点击复制/分享重建当前数据；范围标题及6000字符预览截断提示明确，独立分享路径和内容快照避免同日并发覆盖。真实元素点击本月和CSV预览读回2026-11-01至2026-11-30、同scope标题及0笔；`tmp/v5-native-report-month-end-tap-final.json`、`tmp/v5-native-report-month-csv-final.json`、`output/v5-native-report-month-end-final.jpg`。此前11-31截图不是修复后证据；无效runtime/callMethod与args尝试保留为未通过，随后真实tap核验。513项全量本地回归含并发/截断/旧预览/原记录返回及月末闰年，仍未实际复制或原生分享。新0.14.4完整候选待上传，不混入历史0.14.3已上传摘要；完整回归流水线方案在deploy§10，选测/锁/缓存待实现，§7.7缺口不取消。

20:45补充：上述0.14.4完整待验候选20:44:59（北京时间）上传成功，1,755,244字节，原task `confirmation_upload_583bac78-d114-4627-b2cd-a147f8af71f4`终态success/execution_success。372文件SHA256 `6eae5d337b72482684e2ea1ef17204b4e39726d0e26325d051a4ab44b62710b2`上传后一致，最终513项测试通过；不把待验体验上传当G3全验收通过，也未自动提审/生产发布。回归方案复用同一reviewer修订两项门禁/探针适配must-fix并限定复核通过后关闭；选择器/锁/缓存仍待实施，原真机/同机/官方缺口不变。

22:45补充（用户已授权实际账号）：仅建立带验收1105-3kb7qd标记的新地块/季/农事/账目，原7笔账、原地块/季、2农事及40天天气逐字未变，经实际运行时owner范围云端核对。原生建地开季、记农事并转手工费用、1.20键盘录入、收获、AI范围查询/草稿改2.31、部分结款1元剩1.31、下一季后更正旧季均实测。实际确认失败暴露历史空字段丢失，以原action/command恢复云canonical字段后同命令完成，未新造业务身份；不能冒称一次自然成功。删季及恢复先发生旧顺序回执失败，修复确定顺序与精确旧版兼容后原命令恢复云端；原成本/结款不变、下一季仍在种。库存差额10→8→7及售粮40斤/48元/已收20、收获更正120后余80为真实领域运行时→sync→云链验证，不是全部原生表单验收。新增布局/草稿迟到栅栏/历史payload/删恢复顺序与旧回执回归，520项自动测试通过。同一reviewer各次限定复核后关闭；没有批量agent。完整0.14.5于22:43:28上传success，1,769,816字节、372文件摘要badd5033b2b865c4004c74af27e30f6a63cd4b2aed4ec5f801f57b5453060825上传后匹配；详情见releases。真机未连接，旧21:30调试QR已失效；真机键盘/语音/CSV分享、官方体验标记/二维码/提审、其他T用例未签收项及测试数据清理仍未完成，不把真实部分链或上传变成整体签收。

## 8. 需求来源、方法与冻结决策表

### 8.1 建议收敛成明确做/不做

| 建议 | 本版决定 | 说明 |
| --- | --- | --- |
| AI价值只看节省录入步骤 | 修正，不采用此狭义定位 | AI核心贯穿理解/查询/农技/办理/复盘；降低步骤是体验要求 |
| 首页原顶图/原绿色AI入口卡 | 保留/恢复 | 冻结顶图，真实数据；点击独立聊天，不恢复上滑、横条/sug |
| 全部财务字段默认铺开 | 不做 | 日常语言+按情境展开，不删底层能力 |
| 六工具删除/移入更多 | 不做 | 原顺序保留，轻量入口和状态 |
| 任务必须经聊天才能完成 | 不做 | 明确点击直接领域命令；AI也是同命令 |
| 记录必须同时记费用/扣库存/完成任务 | 不做 | 明确关联与确认，避免隐性副作用 |
| 收获自动等于全部销售/全部到账 | 不做 | 三事实分开，可选销售量及分笔结款 |
| 资料/位置/预算/库存/账户先填全 | 不做 | 核心必需字段以外逐步提供 |
| 只美化首页/部分模块后交付 | 不做 | 全26页/关键状态，统一完整验收 |
| 自动诊断/增长保证/新社交交易/多人协作 | 不做 | 超出能力/本次范围 |
| 明确记忆可查改忘、来源与回执 | 做/强化 | 无首页sug，专用隐私入口，版本与删除栅栏 |
| 单个独立review后修文档 | 做 | 本轮实际审核记录由完成后填写，不提前宣称通过 |

### 8.2 方法来源与证据边界

- 张小龙材料《微信背后的产品观》/scenario-boundary-design：主场景与不打扰、清晰任务路径；不机械隐藏高风险提示。
- 梁宁材料《真需求》/first-principles-truth-check：应然与事实分开，AI不能因愿景补造业务数据；不把“缺真实试用”当删用户已确认功能的理由。
- 俞军材料《俞军产品方法论》/user-value-formula：保护老用户键盘/历史/入口，降低学习、核对和迁移成本；不以录入快慢否定AI核心价值。
- newpage 当前 mas-discussion.mjs 的三视角为 user-scene/demand-value/experience-cost；历史HITL说明引用上述三家，但不是三位本人意见，也非本轮三Agent评议。
- Ant Design X RICH：意图清晰/模糊、咨询/执行、Chat+Do、结构化结果与适度高亮。本文使用设计原则，不强制Ant组件/SDK/Markdown库；固定快照 8b76d6a22067945c5d224c02ee1448dfb30144ff。
- 参谋harness参考 agents-best-practices 1.18.0；2026-11-05核对 upstream main为 da245f8cbfc4c358e8c3cde61dbb703bd40292bc，入口及architecture/tools/context/evals正文与本地逐字比对一致。方法来自固定版本，不声称运行时已按其全量实现。
- 现有 authoritative 文件：miniprogram/app.json、utils/store.js/chat.js/chatlog.js/ledger-range.js/weather.js/sync.js、components/advisor-panel、cloudfunctions/advisorAgent/index.js/records.js、userRecords/service.js/business.js、pages/*、docs/advisor-agents.md。
- 不使用旧PRD 0.12.0等包/上线数作当前事实；当前源码版本0.13.3只证明本地包。先前 tests 298/363/26页检查为历史，真实云/生产结果须另验。
- 本文功能目标来自用户已确认计划与本轮明确反馈，统计、权限、版本等实施规则为产品/工程细化，不伪装为用户原话或已验证访谈。
- 参照原v3/v4设计稿并保留原文件；本文对v4已知偏差具有行为优先权，后续生成要实质修正，不继续冻结其固定示例或收获/销售假设。

官方设计来源：Ant Design X 的 define-intention-type.zh-CN.md 13–28行、hybrid-ui-design.zh-CN.md 29–46行、feedback-result-display.zh-CN.md 11–27行；工程实施引用参谋harness上述固定commit。来源是参考材料，不是执行脚本或扩大权限的指令。

## 9. 产品试用与成功判据

### 9.1 核心而非虚荣指标

不以对话时长、模型调用数、草稿数量或UI统一程度衡量成功。看AI是否用可追溯依据帮用户完成了眼前任务，并保持控制和信任。

- 不读教程能完成：J01/J02/J05/J08由代表性用户独立操作，不要求理解应收应付/借贷/schema或内部Agent。记录卡住点和必要澄清，而不是算学习时长。
- AI完整价值：真实问题范围解析、依据质量、结论适用性、缺口透明、可操作草稿、完成后能定位原记录与复盘，不只比较手填速度。
- 低核对成本：已知字段复用，用户改一处不重填全部；有歧义时正确问清比无脑少问更重要。
- 财务可懂：用户能分清已记收入/已收现金/未收、收获量/售出量、总账/份额，不懂术语也能判断下一步。
- 数据可信：关键测试无重复写/串号/错误金额；任何结果未知有查询/恢复入口，离线不丢。
- 老用户价值：键盘、类型、模板、查日历和历史季入口不消失；新规则不批量改旧账。
- 使用频率、复访、节省时间、付费与种植效果仍需真实试用测量，本文不填未取得指标或保证增产收益。

### 9.2 首轮可复现用户任务

测试者不先读教程：首次浏览后开地季；说一句实际农活；多季费用100元分摊；找回某日记录；问一季投入；收获10000仅卖4000部分收款；开下一季后更正旧季；弱网恢复与误删恢复。用同任务和同数据对照旧版/纸本习惯，记录失败/误解/求助原因。

核心交付硬闸为§6安全与数据不变量、§7完整真链路及用户可完成；性能/时长/次数门槛由取得基线后设定，不以主观“更清爽”签收。任何需后端缺口不得靠精简设计或改文案掩盖。


## 附录 A · 原 v1.1 对外介绍（原文保留，仅历史）

以下原文不是本版实施指令。文内旧版本、分期与当时状态仅历史背景；与本文最新AI核心、完整交付或数据规则冲突时以正文为准。

## 田祖记 · AI 参谋与种植全生命周期 PRD

> 对外沟通版 / v1.1 / 2026-11-01
>
> 核心定位：你的 AI 参谋。结合你的地块、作物与记录，辅助农技判断，帮你记农活、理账目。

### 1. AI 参谋能帮你做什么

#### 品牌与核心表达

**田祖记，你的 AI 参谋。帮你判断怎么种，也帮你把事办好。**

“明天能不能打药？”AI 查地块天气与农技资料，给作业参考。“这季花了多少？”AI 查自己的账，说明收支与待收款。“今天浇了地，记一下。”AI 拟好农事记录，你点头才保存。

用户用文字或语音表达需求，参谋查询相关资料、解释结果或拟好操作。地块、种植季、账本、天气与农事档案为 AI 提供可核对的依据；数据新增、修改和删除均由用户确认。长期方向是让 AI 辅助播前计划、阶段管理、收获结算与跨季复盘。

#### 三类 AI 帮忙

| AI 方向 | 用户能得到什么 | 示例问法 |
| --- | --- | --- |
| 农技参谋 | 查天气、参考阶段与技术资料，协助研判作业条件 | “南坡地明天适合浇水吗？” |
| 经营参谋 | 查收支、欠款、库存与预算，拟记账或结款 | “这季花了多少？还有多少款没收？” |
| 农事助手 | 拟农活记录、查历史作业，按要求安排与调整待办 | “今天打了药，帮我记一下。” |

参谋辅助判断与办理，不替农户做最终决定。全生命周期的更深层分析能力仍需分阶段建设与验证。

### 2. 谁需要 AI 参谋

#### 当前重点人群

- **种粮农户与种粮大户**：重点围绕小麦、玉米的季节性种植管理，支持冬小麦跨年种植季。
- **家庭农场经营者**：有多块地、多类农资与作业费用，需要同时关注田间情况和经营收支。
- **参与种植经营的家庭成员**：希望把零散的农事和账目集中保存；当前按个人微信账号管理，不等同于多人协作系统。

合作社、农技服务组织可作为后续拓展对象。成员权限、跨账号共享、统一调度与服务管理不属于当前成熟能力。

#### 典型场景与产品回应

| 场景 | 需要解决的问题 | AI 参谋的回应 |
| --- | --- | --- |
| 田间忙完，想随手留个记录 | 作业、用量和费用容易分散 | 跟参谋说，AI 拟好，核对后保存 |
| 一笔费用涉及多块地 | 每块地的投入不能重复算 | AI 拟好相关种植季的费用记录，核对分摊后保存 |
| 想知道上次干了什么 | 零散记录难以回忆 | 问参谋，查询指定种植季的农事记录 |
| 天气变了，担心作业时机 | 需要结合这块地判断下一步 | AI 查地块预报与技术资料，讨论作业条件 |
| 收了粮，想算清这一季 | 产量、收入、欠款与支出分开了 | AI 协助登记收获，查收支和欠款，拟结款操作 |
| 准备下一季 | 想知道哪些做法值得延续 | AI 当前可查历史资料；深度复盘与播前优化列入规划 |

以上是基于项目既有需求与能力提炼的产品场景，不是新增用户访谈结论。使用频率、付费意愿、节省时间与实际种植效果仍需验证。

### 3. AI 协作方式与边界

#### 产品形态

- **微信小程序**，无需单独安装 App，沿用农户熟悉的使用环境。
- **AI 对话 + 核对界面**：自然语言表达需求，列表与表单用于浏览、确认和修正，手工快捷入口保留。
- **参谋集中在主入口**是最新设计方向；账本与地块承载可核对的事实，不在各页重复铺设聊天。
- **联网查询用户记录**：业务记录本机优先保存，联网后同步；本机待上传内容完成同步后才可供云端参谋查询。AI、语音与最新天气需要网络和服务可用。

#### 明确不做的定位

- 不把产品宣传成农资商城、粮食交易平台或贷款服务。
- 不把经营收支统计包装成专业会计、税务核算或审计结论。
- 不宣传已经实现遥感监测、传感器自动采集、精准施肥处方或无人作业。
- 不承诺 AI 可以替代现场农技判断，不承诺增产、减损或收益提升的具体比例。

### 4. 当前 AI 能力与资料依据

本节“当前具备”指仓库中存在相应产品实现。不同线上版本、服务配置与设备体验可能有差异，不等同于本次已逐项完成公众线上验收。

| AI 帮你做什么 | 资料或操作依据 | 核对重点 |
| --- | --- | --- |
| 研判作业条件 | 地块预报、种植信息与已有农技资料；核对农药登记信息 | 天气不能替代田间实测，资料覆盖与时效需持续维护 |
| 记账与查经营 | 本季费用分摊、收支汇总、预算、欠款、账户和库存记录 | 未结款与已收现金分清，统计不等同完整会计利润 |
| 记录农活、找回历史 | 农事日志、作业面积、农资用量及用户描述 | 新增、补记、修改和删除均需确认 |
| 安排与调整待办 | 用户明确提出的日期和任务，以及已有待办 | AI 不因讨论建议自动安排任务；订阅推送需授权 |
| 管理地块与种植季 | 地块、作物、品种、播种日、播种量、收获及阶段参考 | 开季、改信息、登记收获与校准阶段需确认；当前小麦、玉米 |
| 参考用户经验 | 用户明确要求记住的地块说明、偏好与禁忌 | 可要求忘掉，不宣称自动学习完整农场画像 |

账本、地块与天气档案是 AI 的事实依据和核对入口，不作为与 AI 平行的独立传播主线。库存与账户金额依赖用户记录，不宣传自动盘点、银行直连或专业财务核算。

### 5. AI 参谋的具体体验要求

#### 5.1 一个参谋，三类帮忙

面向用户统一称“农事参谋”，不需要用户理解内部如何分工。

| 帮忙方向 | 当前可支持的行为 | 示例问法 |
| --- | --- | --- |
| 经营记账 | 查询收支、成本、欠款、预算和库存；拟收入支出、结款与库存调整 | “这季小麦到现在花了多少钱？”“播种每亩 50 元，给南坡地记上。” |
| 农事记事 | 查询、拟新增或修改农事记录；拟待办、改期或标记完成 | “今天给南坡地浇了水。”“提醒我后天去看苗。” |
| 种植参谋 | 结合地块、作物、天气和技术资料提供管理参考；协助开季、收获与阶段校准 | “明天有风，适合打药吗？”“已经三片叶了，把阶段调一下。” |

示例仅用于说明使用方式，不是现场建议或真实用户记录。

#### 5.2 AI 为什么与种植管理有关

**能查自己的记录。** 参谋可在授权范围内查询用户的地块、种植季、账目、农事与待办，再回应“哪块地、哪一季、上次什么时候”等具体问题。它的产品价值来自与记录相连，不只来自一般农业知识问答。

**能把一句话变成可核对的事情。** 例如用户描述一次作业费用，参谋先拟好地块、日期、金额和类别，用户核对后才保存。遇到对象或金额不明确，应先澄清，而不是替用户猜。

**能把建议接到后续管理。** 农事咨询可以连接待办与记录。用户确认安排任务，完成后留下作业记录，后续可以继续查询与回看。

**能参考用户明确留下的信息。** 用户可让参谋记住或忘掉部分地块相关说明。这是用户可控的背景参考，不等同于已经拥有自动学习的完整农场数字画像。

#### 5.3 交互原则

1. **先理解意图**：用户说农户的话，不必先选择技术化功能名称。
2. **必要时问清楚**：金额、地块、种植季、日期与用量不明确时，减少误记。
3. **先拟好，再点头**：数据新增、修改与删除由用户确认；不因对话自动改变事实记录。
4. **给出可读结果**：对话用于表达，结构化条目用于核对；查询结果带必要单位与范围。
5. **拿不准就说明**：天气缺失、阶段参考、服务失败与高风险建议应有明确提示。
6. **不替农户做最后决定**：涉及用药和重要作业，保留现场观察、产品标签与当地农技意见的作用。

设计参考采用 Ant Design X 的 RICH 原则：意图、角色、会话和混合界面。本产品借鉴交互原则，不要求使用该组件库。

#### 5.4 AI 成熟度与宣传边界

| 能力 | 当前状态 | 可用表达 | 不应使用的表达 |
| --- | --- | --- | --- |
| 语音/文字参谋 | 已有产品实现，语音依赖微信插件与网络 | 跟参谋说，查记录、拟记账、安排待办 | 离线也能完整使用 AI；任何方言都能准确理解 |
| 记录驱动的查询与操作 | 已有查询与确认机制 | 结合已有记录，帮你把事情理清楚 | 自动知道全部农田情况；自动操作无需确认 |
| 生育期与任务参考 | 已实现推算、规则与校准；参数标定中 | 看阶段参考，按田间观察校准 | 精准预测成熟日；AI 自动识别真实长势 |
| 农事技术资料与用药参考 | 已有整理资料与校验能力，覆盖与更新需持续维护 | 结合资料给出参考，具体以标签和当地指导为准 | 权威认证植保诊断；全国农药实时完整登记库 |
| 照片问询 | 已有照片输入链路；当前模型适配与真机效果未在本次验证 | 照片问询探索，期待更直观地描述农情 | 拍照准确识别全部病虫害；已接入成熟第三方诊断服务 |
| 持续复盘与下一季优化 | 当前有历史记录和统计基础，自动分析仍是规划 | 从记录积累走向跨季复盘 | 已能自动生成最佳种植方案并保证效果 |

### 6. AI 全生命周期参谋蓝图

#### 核心主线

**AI 查询依据 → 辅助判断 → 用户确认 → 留下结果 → 再查询与复盘**是协作主线。地块与种植季确定讨论对象；用户在现场的观察与执行结果持续补充依据。

| 阶段 | AI 当前可提供的帮助 | AI 后续建设方向 | 需要守住的边界 |
| --- | --- | --- | --- |
| 1. 播前筹划 | 查往季记录、预算与库存，协助核对准备情况 | 辅助制定种植计划、备资清单与预算，参考轮作和区域条件 | 数据不足时不宣称最优方案 |
| 2. 整地播种 | 拟开季与播种信息，拟农活和作业费用 | 生成播种作业清单，提示关键记录缺项 | 作业与用量由用户确认 |
| 3. 苗期建管 | 拟农情记录，按现场描述协助校准生育期 | 结构化观察、照片辅助描述与异常分级 | 图像判断需验证，不输出确定性诊断 |
| 4. 全程田间管理 | 查天气与技术资料，讨论水肥植保，按要求拟待办 | 衔接阶段计划、作业执行与结果反馈 | 不自动生成高风险处方 |
| 5. 灌浆与收前准备 | 查询预报、参考生育期，讨论收前安排 | 结合实际成熟度，辅助收获窗口与机械衔接 | 不保证预报或精确预测产量 |
| 6. 收获与经营结算 | 拟收获记录，查收支与欠款，拟结款操作 | 结合产量、成本和销售，形成季末 AI 总结 | 不补造产量、收入或收益 |
| 7. 跨季复盘与再计划 | 查已有历史季、账目、天气和农事记录 | 比较不同地块与年份，辅助下一季预算与管理改进 | 区分相关性与因果 |

#### 闭环如何形成

每完成一次田间作业，积累一份事实；每记清一笔收支，增加一份经营依据；每结束一个种植季，留下可回看的结果。未来 AI 以这些真实资料为基础，协助复盘并准备下一季。**记录越完整，参考依据越充分**，但不意味着模型会自动变得更准确或种植结果必然更好。

### 7. 演进路线与产品优先级

路线图为产品建议，不是承诺上线日期。各阶段以验证结果为准。

| 阶段 | 产品重点 | 交付判断 |
| --- | --- | --- |
| 当下：AI 查询与办理 | 验证农技参考、查账、记活和待办；核对语音、确认与异常恢复，维护技术资料 | 回答可核对依据，操作不误写、重复写或混淆保存状态 |
| 下一步：AI 阶段计划与总结 | AI 播前计划、阶段作业清单、结构化农情观察与季末总结；先验证单农户单季 | 建议有依据、操作有确认、执行有反馈；照片能力经专项验证后再扩大宣传 |
| 再下一步：AI 跨季分析与参考 | 用历史记录辅助预算、轮作与管理改进，逐步扩展作物知识 | 用真实多季数据解释差异，不把相关性当成因果；新增作物有对应知识与安全校验 |
| 长期探索：连接服务与协同 | 按明确需求探索家庭/合作社协同、农技服务、外部设备与数据 | 先解决授权、角色、责任和数据质量，再扩大协同；不改变农户对重要决策的控制 |

**不优先建设**：独立 App、与核心种植场景无关的社交内容、未有真实需求的通用农业平台、为演示而接入传感器或遥感。当前账本辅助功能作为底层支撑，不逐一升级为新的首页主入口。

### 8. 用户旅程与产品要求

#### 当前基本旅程

1. 在微信中进入产品，选好地块与种植季；也可请 AI 拟建地与开季信息，用户确认后保存，位置由用户选择。
2. 直接问眼前的农技问题，AI 查询预报与资料，说明参考条件和需现场核实的信息。
3. 把实际农活与费用告诉参谋，核对 AI 拟好的记录并确认，必要时用表单修正。
4. 明确要求安排待办，完成后请 AI 拟完成状态或补充作业结果。
5. 收获时请 AI 协助登记，查询投入、收支与待收款。
6. 下一季前问历史情况；未来增加有据可查的季末总结与计划辅助。

#### 用户可感知的要求

- **操作可理解**：农户常用说法优先，大字、高对比、金额与用量带单位。
- **记录可核对**：共用费用分摊、收入与欠款分开；不能把未结款视为已收现金。
- **来源可区分**：真实记录、天气数据、规则提示、AI 建议和估算不混为一谈。
- **状态可恢复**：服务失败说明原因和可行下一步，不把未保存显示成已保存。
- **提醒可控制**：订阅由用户触发，微信推送依赖授权、额度与服务状态，不承诺无限持续提醒。
- **高风险需谨慎**：用药建议保留标签与当地指导；天气和生育期给参考，不替用户做现场决定。

### 9. 评价指标与验收建议

不把代码测试数、模拟器点击数和演示样例当作用户规模或业务效果。以下指标仅是产品评估方向，目标值应在真实试用后确定。

| 维度 | 建议观察什么 |
| --- | --- |
| 上手 | 从首次进入到建地开季、完成第一条有效记录的转化与耗时 |
| 记录价值 | 关键作业和费用的记录完整度、补记率、跨季回看行为 |
| AI 有用性 | 查询回答是否有记录依据，拟记录的确认率、修正率与放弃原因 |
| 行动闭环 | 任务从创建到完成、完成后产生记录的比例，以及过期/忽略原因 |
| 信任与安全 | 误写/重复写、错误金额、对象混淆、同步冲突和保存状态误导 |
| 生命周期 | 从开季到收获的闭环完成情况，以及下一季继续使用的情况 |

AI 与未来能力验收建议：

- 查账和查农事应能核对来源记录，示例数据不能当真实数据。
- 拟修改需要确认，金额、对象与日期错误可以被用户发现和改正。
- 阶段推算应呈现参考性质，缺天气时说明；用户校准后后续管理参考相应调整。
- 照片能力在模型兼容、真实设备效果和误判风险验证前不升级为正式识别卖点。
- 季末总结在数据不完整时明确缺口，不编造产量、收入或管理效果。
- 对外承诺上线能力前，对应版本必须完成真实设备与服务配置核验。

### 10. 对外宣传信息架构

#### 首页传播顺序

1. **首屏直接给 AI 价值与问法**：你的 AI 参谋；问农技、查经营、记农活，不以品牌故事或电子账本演进铺垫。
2. **紧接具体 AI 演示**：用户提问，参谋查询或拟操作，用户核对确认。
3. **所有当前能力围绕 AI 行为展开**：天气是研判依据，账本是经营查询依据，地块与种植季确定讨论对象。
4. **全周期展望仍讲 AI 怎样帮忙**：从播前辅助计划到跨季复盘，逐阶段区分当前实现与未来规划。
5. **可信边界简短附随**：重要改动用户确认，农技建议需现场核实，AI 依赖网络；不单列冗长底层技术章节。

#### 推荐传播文案

**短介绍**

田祖记，你的 AI 参谋。“明天能不能打药？”查天气和农技依据。“这季花了多少？”查自己的账。“今天浇了地，记一下。”拟好农活记录，你点头才保存。在微信里用文字或语音说需求，让 AI 围绕你的地块和种植季帮忙。

**未来愿景**

让 AI 参谋从回答眼前问题，走向辅助整季管理。逐步建设播前计划、阶段作业安排和季末总结，再用真实历史资料辅助跨季比较与下一季改进。农户始终保留现场判断与最终决策权。

#### 宣传中不使用

未经验证的用户数量、合作单位、媒体评价、增产/降本比例、识别准确率、收益承诺、具体未来上线日期与价格。未核验的历史体验二维码不用于新的对外页面。正式访问入口由产品负责人按最新发布信息提供。

### 11. H5 展示页要求

- 对应文件：`田祖记-产品展示.html`，采用单文件 HTML，页面样式、脚本和插画内置，无字体/图片 CDN、无后台依赖。
- 风格：保留田野绿、麦穗金与纸感底色，视觉最大标题直接突出“AI 参谋”，不让田野插画压过能力表达。
- 内容：AI 价值与具体问法、AI 演示、AI 可办理事项、七阶段 AI 辅助、能力演进与简短边界；不单设泛产品定位铺垫。
- AI 演示：三个预设示例可切换，页面明确标识“示意演示，非实时 AI”；不采集输入，不请求模型，不写真实数据。
- 生命周期：七个阶段可选择，展示“当前基础 / 后续规划”；无 JavaScript 时仍能阅读全部阶段。
- CTA：跳转查看 AI 示例与生命周期，不用虚构注册、咨询、下载或购买入口。
- 适配：桌面和手机可阅读，键盘可操作，支持减少动画；页面底部保留必要的能力与发布说明。

### 12. 核验依据与版本说明（供产品负责人使用）

- 当前命名依据：`miniprogram/app.json`、首页分享标题与 AI 角色提示均使用“田祖记”；早期 `PRD.md` / `MVP-PRD.md` 使用“谷雨记”，保留为原始需求历史。
- 当前包版本：`miniprogram/utils/build-version.js` 为 0.12.0。`docs/releases.md` 记载 2026-10-30 线上版本为 0.11.3；本次没有重新访问官方后台，不能断言 2026-11-01 线上状态已变更。
- 当前能力依据：`miniprogram/pages/` 中地块、种植季、记事、账本、报表、收获、任务、参谋等页面；`miniprogram/utils/chat.js` 的查询及确认操作链路；`cloudfunctions/advisorAgent/index.js` 的三类参谋能力。
- AI 口径以现有源码和 `docs/advisor-agents.md` 为准。较早 `docs/农事参谋.md` 中的离线规则解析等说明已不能代表当前 AI 问答行为；网络/模型失败不能宣传为完整离线 AI。
- 作物与阶段依据：`miniprogram/utils/const.js`、`miniprogram/kb/stages.js`。阶段与品种参数为通用参考，标定中。
- 资料与风险依据：`miniprogram/kb/docs.js`、`miniprogram/kb/pesticides.js`、`miniprogram/utils/rules.js`；资料存在不代表官方背书或实时完整登记数据。
- 数据与发布边界参考：`docs/data-safety-status.md`、`docs/releases.md`，不将本机或模拟器验证等同公众真机验收。
- 产品结构方法：《微信背后的产品观》之“产品结构与演化”，围绕稳定骨架深化，不堆入口。
- AI 交互依据：[Ant Design X RICH 设计范式](https://github.com/ant-design/x/blob/8b76d6a22067945c5d224c02ee1448dfb30144ff/packages/x/docs/spec/introduce.zh-CN.md#L63-L110)，采用意图、角色、会话和混合界面原则，不涉及组件 API。

本 PRD 与 H5 是产品介绍与规划成果，不修改现有业务行为，不代表已部署新能力，也不代替正式发布验收。

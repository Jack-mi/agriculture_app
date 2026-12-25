# 项目 TODO

## 工程体检与治理迭代（2026-12-24，本地完成，未部署/未上传）

- [x] **P0 修复**：修复 `cloud-runtime-fixes.test.js` 日期漂移红灯（`meteo.fetchRange` 支持注入 `options.today`）；同步 `advisorAgent/qweather.js` 消除与天气云函数的漂移；清理 `meteo.js` 废弃 Open-Meteo `toMap()` 死代码；`feedback` 兼容 `subpackages/*` 来源页、改用 `Asia/Shanghai` 自然日限频并接入 `auth.verify`；`weatherDaily` `postJSON` 补 10s 超时；`advisorChat` SCF 超时升至 40s 留出余量并补非鉴权异常诊断日志。
- [x] **门禁与配置治理**：新增 `scripts/check-shared-sync.js` 与 `shared-and-config-sync.test.js`，覆盖 8 组 34 个跨端/跨云共享副本及全部 10 个云函数 `config.json` ↔ `docs/cloud/timeouts.json`；补齐 5 个缺失 `config.json` 并同步 `weatherDaily/config.json` 触发器声明（`daily0830`）。
- [x] **主包瘦身（原始体积 2,328.8 KB → 1,544.8 KB）**：精简替代 `vendor/lunar.js`（307 KB → 8.4 KB，1950–2050 全部 36,890 天逐日 0 差异）；新建 `subpackages/guide`（含 4 张教学图，229 KB）、`subpackages/finance`（10 个财务二级页，192 KB）；12 个圈地专用 utils 下沉 `subpackages/plot/lib/`；清理 0 引用组件 `advisor-launcher`、9 个未引用 SVG 及 `index.js` 无效计算；`packOptions.ignore` 排除 `README.md`/`package*.json`/`project.config.json`；`check-miniprogram.js` 接入相对 `require`、字面量路由、主包字节预算守卫。
- [x] **权限口径刷新**：确认 `wx.startLocationUpdate` / `wx.onLocationChange` 公众平台接口权限已开通，已同步更新 `docs/plot-boundary-plan.md`。
- [ ] **待你授权后推进**：Wave 1 涉及的云函数（`advisorAgent/qweather.js`、`feedback`、`weatherDaily`、`advisorChat`、`weatherBackfill`）尚待增量部署上线；本轮分包瘦身候选包尚待真机/开发者工具编译核验并决定是否发版。
- [ ] **可选后续（Wave 3 / Wave 4 剩余项）**：`store.js` / `cost-edit.js` / `advisor-runtime.js` 局部拆分、预警规则前后端单一真源、冷启动 `-404006` 时序收敛、`scripts/` 中 11 个无引用历史探针脚本归档/清理。

## 0.16.20–0.16.24 圈地与定位迭代（2026-12-02 ~ 12-04，开发包已上传）

- [x] `0.16.20` 圈地采集、自动选地与识别云端底座（`subpackages/plot`）；`0.16.21` 定位链路与手绘编辑修正；`0.16.22` 手机绕地开始/暂停/结束交互；`0.16.23` 定位入口统一重定位与地块详情地图修正；`0.16.24` 手绘边中点、教学页、定位图层与地块总览简化。详见 [发布记录](docs/releases.md)。
- [ ] 待完成：智能描线供应商接入、BLE-NMEA 真实设备验收、真机/真田精度验收与完整 59 项回归矩阵复核。

## agri factory（2026-11-28）· 精简落地与验证

- [x] 独立 plan/build/review，develop 保留一次组合，无自动 repair 或第二轮。
- [x] 单 reviewer 保留五份检查标准，文件级缓存、--fresh 和严格 focus。
- [x] 报告承接游离发现、旧台账保守迁移、漏答保留、候选失效不写；损坏状态不洗绿。
- [x] 默认 IDE off，但 UI 缺编译/人工核图返回 needs_human；candidate 同样保留人工门。
- [x] HEAD 与暂存内容守卫、真实隔离 HEAD 违规验证；读保护探针已抓到并修复 macOS 路径别名问题。
- [x] 固定 Archon pin 不变，补丁/bundle/摘要和 engine-check 已落地，不再只依赖本地未推送对象。
- 真实运行、专项和全量检查最终结果统一见 [精简迭代记录](docs/agri-factory-simplification.md)。本轮精简与修复已提交推送；未操作云端部署、小程序上传或发布。

## 0.16.13 线上最新版（2026-11-26）

- [x] 国内腾讯定位已真正配置并在小程序端验证：北京/德州均 `source:TencentLBS`，约 0.4 秒；首页 `placeFailed:false`。境外地名兜底已删除，地名不再等待天气。
- [x] 全应用地图坐标展示对齐：已知 WGS84 只转换显示副本、GCJ-02 原样、未知基准明确待核验；重选点不沿用旧地址/精度/时间。保留原地块、账目、农事、种植季，未猜测迁移旧坐标。
- [x] 1333/1333 全量测试、静态/KB/版本门、真实四 Tab/地块分支与业务指纹通过。三个相关云文件增量部署成功。
- [x] 0.16.13 已上传并上线为最新正式版（包体 2,056,704 字节，详见 [发布记录](docs/releases.md)）。
- [x] 天气源迁移已完成（2026-11-29）：预报/实时/逐小时改和风天气 v1，历史回补仍走 Open-Meteo archive；详见下方「天气源接入」。

## 0.16.12 开发包与体验版（2026-11-26，已被 0.16.13 候选取代）· 本会话提审预检查未通过

- [x] 0.16.12 开发包上传成功（任务 `confirmation_upload_53b98bbf-3e40-43fd-80bb-0025d8bbf7a2`，2,050,804 字节），开发版本与体验版为 0.16.12。含欠款并入收支报表（`pages/debt` 删除，页面 31→30）与库存「新增品项」并入入库。详见 [发布记录](docs/releases.md)。
- [ ] **提审未成功：平台预检查 `selfCheck` 返回 `success:false`，响应不含原因。** 与 2026-11-24 的 0.16.0 完全相同。已核对并排除接口权限（`chooseLocation`/`getLocation` 已开通，代码未调用任何「审核不通过」的定位接口）。历史记录显示同一账号同类代码时过时不过（0.15.1、0.15.4、0.16.10 过了；0.15.2、0.15.3、0.15.6、0.16.0 没过），**原因未定位**，需平台侧或账号本人确认。审核版本当前为无，线上仍为 0.16.10（发布于 2026-11-24 17:55:19）。
- [ ] 0.16.12 未经完整 59 项真实验收即成为体验版；下方「云函数访问 Open-Meteo 超时」的线上问题在本版依然存在。天气源用户决定暂缓。

## 0.16.11 开发包（2026-11-26，已被 0.16.12 取代）

- [x] 0.16.11 开发包上传成功（任务 `confirmation_upload_36b5b7aa-31f2-42bb-9273-9326701e7d3c`，2,028,054 字节），随上传切换体验版；`weatherForecast/index.js` 已增量部署，Active、10 秒。详见 [发布记录](docs/releases.md)。
- [x] 拦下并修复 `8a42a61` 的回归：无已保存边界的地块进入详情后地图被关闭。补「有定位无边界」「无定位无边界」两个用例，模拟器实证两条分支。
- [ ] 0.16.11 未提审、未发布；线上仍为 0.16.10。
- [x] **线上问题：云函数访问 Open-Meteo 预报接口稳定超时。** `weatherForecast` 调 `api.open-meteo.com` 稳定在 8 秒超时上限返回 `{ok:false, reason:"upstream", days:[]}`；首页当前位置天气、地块逐小时预报均取不到，回退已存天气。2026-11-26 08:11 线上正式版 0.16.10 真实设备也记录了 `weather.fill` 失败，早于 11-25 22:00 的任何部署，与本次改动无关。`archive-api.open-meteo.com`（历史回补）慢但部分可通。需决定：换天气源、加代理/缓存，或调整超时与降级。
- [x] 逆地址解析问题已由 0.16.13 解决：腾讯 Key 已配置并在云端运行验证，BigDataCloud/Nominatim 境外兜底已删除，地名独立快速返回。
- [x] `weatherForecast` 已有不含 Key/完整坐标的地名与天气原因日志；新增独立地名路径返回受控失败原因。
- [x] `weatherBackfill` 已补充不含敏感信息的脱敏结构化日志（`evt: 'weatherBackfill'`，待下次云函数部署生效）。
- [ ] 冷启动曾观察到 `getMessages` / `weatherBackfill` 在登录完成前失败并上报 `-404006`，之后恢复。具体原因未核实，不能仅按耗时或日志先后断言凭证已过期，更不能把不到 24 小时误算成过期；需要单独验证登录/请求顺序与会话有效期。
- [x] `scripts/wxrun.sh` 已改为令牌可选（`TOKEN_ARGS`），支持 IDE `cliTokenRequired:false` 时不带 `--token` 直接运行。
- [ ] 本次只增量部署了 `weatherForecast/index.js`，未逐文件回读云端代码；其余 7 个函数只核对了状态与超时。
- [ ] 既有定位记录缺坐标系且 1 条命令仍待核对；保留旧记录，不自动认领、选版本或清队列。

原「0.16.0 正式提审阻塞」的线上部分已不成立：用户 2026-11-25 确认线上即 0.16.10，公众平台读回发布时间 2026-11-24 17:55:19。**但 `selfCheck success:false` 的问题并未消失**——0.16.12 提审时原样复现，见上。

## 功能介绍 v3 · 本次验收

- [x] 统一介绍/使用教程目录，四页真实注册路由、米白/深绿两按钮，移除强制 preview、旧截图和末步登录。
- [x] 完成记录按 guest/账号隔离，旧 v2 不上传；离线重试绑定账号和重置门槛，后台/失败/缺锚点不偷标完成，手动重播保留。
- [x] 本地假 admin 重置脚本与分页/权限字段/隐私/部分失败重跑测试；login 门槛兼容、鉴权、事务和幂等回归。
- [x] 开发 MAS 本地门禁与独立 verifier 通过；最终候选完整回归 1203/1203，通过介绍进行中收到新重置后的自动恢复测试。此前 Builder 的沙箱 ps 失败未通过弱化断言绕过。
- [x] 根据主控账本截图修正共享 coach 按钮，显式居中、字号/行高、固定最小高度和内边距，四页共用且有定向回归。
- [x] 2026-11-23 主控按用户授权 preview/执行全用户 reset：55/55 成功，0 失败，最终读回 55 个未看过状态；仅修改介绍相关字段。必要的 login 版本/重置门槛已部署并核对云端代码；真实调用拒绝旧 v2 和旧重置时间，重新登录返回 v3 门槛与未看过状态。未上传、送审或发布小程序。
- [x] 模拟器四步、末步下一步、各步跳过与“我的”重播通过；使用教程四个入口跳转到真实首页/地块/参谋/账本。账本弹窗按钮居中已截图复核。
- [ ] 人工真机验收四页首播/重播、切页失败/后台/窄屏/大字/安全区，按 [重置说明](docs/tutorial-reset.md) 保留实际结果。

## P0 · 第一优先级：修复天气坐标、连续降雨和缺测处理

> **下次提交前务必完成这个改动**

状态：本地实现与指定回归已完成（2026-11-23）；云端部署、真机和生产数据验收另计。以下三项作为同一批完成，没有拆到后续版本。依据：[天气验证结果](docs/weather-verification-results.md)的 V0 部分。

### 问题与迭代方案

- [x] **统一天气请求的坐标系。** 首页与地块逐小时预报会转换 GCJ-02，但历史回填、定时回填和预警、参谋日预报及 Agent 地块天气存在原样透传。公开点 A/B 已复现换格，单日降雨最大差 3.7 mm。所有天气入口显式携带坐标基准，在出站边界将已知 GCJ-02 转为 WGS84 一次；WGS84 原样传递，来源不明的老数据保留并明确降级策略，不猜测、不批量改。天气点仍沿用原位置，不改圈地几何、不自动迁移到多边形质心、不重算旧账。
- [x] **连续降雨按日历判断。** 小程序参谋和云端预警都必须检查 `Asia/Shanghai` 日期是否相邻。缺日、雨量缺测或低于门槛要中断，不得把数组下标相邻当成日期连续。保留现有连雨门槛（连续至少 3 天、每日 ≥5 mm、累计 ≥30 mm）和单日暴雨门槛（≥50 mm），本轮不调整抢收策略或扩大推送范围。
- [x] **区分缺测和无雨。** `weatherDaily` 订阅卡片遇到 `null`、缺字段或无效雨量时显示「雨量缺测」；明确的 `0 mm` 才能当作无雨，已知微量雨保留其含义。首页、地块和历史统计继续保持零值与空值的区别，回填不得覆盖农户手录。

### 提交前验收

- [x] 用隔离测试拦截各入口的出站请求：同一已知地点归一后等价，GCJ-02 不漏转、WGS84 不二次转，未知基准不被静默猜测；覆盖 D−31/D−30 拼接、北京时间午夜与原天气点不漂移。
- [x] 客户端和云端用同组用例回归：2、4、5 日各 11 mm 且 3 日缺失，不出连雨预警、不生成雨前抢收任务；2、3、4 日各 11 mm 仍触发连雨；单日 ≥50 mm 跨过缺日仍可按现有独立暴雨规则触发。验证已完成、已忽略、已屏蔽与人工改期状态不受影响。
- [x] 订阅卡片覆盖 `null`、缺字段、非有限值、`0 mm`、已知小雨；账本和历史回填覆盖零值、缺测及手工记录保护。运行天气、参谋、云端数据边界相关测试，保留输出和新旧证据对比，再勾选完成。

现阶段历史气温和积温仅作估算，降雨仅作区域参考。修完 P0 不等于通过抢收提醒验收；后续需用产品在决策时刻实际出站的预报、明确日界的观测和农户作业记录做影子验证，再决定是否升级。

本地复验证据：`output/weather-verification/v0-routing-after.json` 和 `output/weather-verification/v0-tests-after.tap`。未知基准现在返回 `coordinate_unverified` 并停止新的上游请求；有可靠微信选点来源的旧记录按 GCJ-02 处理，新选点写入显式 `coordinateSystem:'gcj02'`。这不等于已部署或已通过生产天气精度验收。

## 天气源接入（2026-11-29）

- [x] 和风天气免费版已接入：项目「农事宝典」`3G2D5H9CEH`，凭据 `K9PRENHB3R`，API Host `mv57rpk2fr.re.qweatherapi.com`，JWT(Ed25519) 鉴权，只启用「天气预报 / 时光机 / 天气预警」三类有免费额度的 API。凭据只存在本机 `.env` 与云函数环境变量。
- [x] 适配层 `cloudfunctions/*/qweather.js`（零依赖）：daily/hourly/current 三个端点，输出仍是 `{date,t,tmax,tmin,p,wind,weatherCode,precipProbabilityPct}`，调用方未改。
- [x] 天气现象码在服务端归一化成 WMO：线上老客户端按 WMO 解析，不需要等发版才不乱码；客户端码表保持 WMO 不变。
- [x] 预报链路换源：`weatherForecast`（首页当前天气、参谋 10 天预报、地块逐小时）、`advisorAgent` 的 `weather_forecast` 工具与 `weatherDaily` 的 `fetchForecast` 走和风；`weatherBackfill` / `weatherDaily` 的 `fetchRange` 改为 Open-Meteo archive 单次区间请求，去掉 `past_days=31` 的整月浪费与 D−30 拆分。
- [x] 线上实测：`weatherForecast` 返回 10 天 + 24 小时 + 实时（源 `QWeather`），`weatherBackfill` 回补 2026-11-27/28 成功，模拟器首页显示「晴 0–9℃ · 和风天气」。本地 `node --test miniprogram/tests/*.test.js` 1438/1438。
- [ ] 客户端包尚未上传：署名文案、「未来 10 天」文案与 `weather-scene.js`（已回退为 WMO，无需发版）都在工作区，下次上传时一并带上。上线前 `selfCheck success:false` 的历史问题仍在。
- [ ] 历史口径变化：`weather` 文档里的 `wind` 现在来自和风「白天/夜间持续风速较大值」，与 Open-Meteo 的 `wind_speed_10m_max` 不是同一口径，大风预警阈值需要用真实数据复核。
- [x] **订阅消息已灰度开启**：`config/wx_msgs` 已加 `enabled:true` 与 `allowOpenids`，只给主账户和耕海牧牛发。定时触发器 `daily0830`（每天 08:30，Enable=1）一直都在，仓库 `config.json` 的 `triggers: []` 不代表云端没有。
- [x] 和风「时光机」已启用：历史走时光机（最近 10 天，不含今天），GeoAPI 把经纬度换成 LocationID 并按坐标缓存。

## 历史天气数据处置（2026-11-29）

- [x] **Open-Meteo 已彻底移除**：`weather` 集合删除 `provider != qweather` 的 218 条，剩 145 条全部为和风数据（备份在本机 `/tmp/weather_before_delete.json`）。云端四个函数 `weatherForecast / weatherDaily / weatherBackfill / advisorAgent` 已无任何 open-meteo 引用，`docs/platform/request-domains.json` 同步去掉 archive 域名。
- [x] **近 10 天已用和风替换**：15 个有坐标地块、145 个「地块×日」，窗口 `2026-11-19 ~ 2026-11-28`（关帝庙地块 11-24 起算 5 天），字段带 `provider:"qweather"`。
- [x] **历史窗口硬截断为 10 天**：和风时光机只保留最近 10 天（不含今天），`fetchRange` 在服务端截断，客户端 `fillSeason` 同步只补最近 10 天，避免每次打开都请求整季。
- [ ] **精度代价**：时光机按 LocationID（城市级），15 块地里 12 块落在荣成，这 12 块近 10 天数值完全相同；播种超过 10 天的季，10 天前的历史永远空缺，积温只从最近 10 天起算。
- [ ] **客户端发版**：`miniprogram/utils/weather.js` 的 10 天截断已在工作区，但上传被 `check-release-version.js` 的全业务验收门禁挡住。线上老包每次打开仍会请求整季回补（服务端截断后返回空 → 客户端报 upstream 并重试），不写坏数据，但有一次无效请求。
- [x] **订阅消息灰度**：`config/wx_msgs` 已加 `enabled:true` 和 `allowOpenids`（主账户 `o_AM146…`、耕海牧牛 `o_AM148yD…`），`pushAll` 只给名单内的人发。耕海牧牛 `subs` 为空，需先在小程序点一次「允许订阅」。

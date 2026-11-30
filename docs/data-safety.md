# 用户数据、AI 记录与恢复

核验日期：2026-10-27。代码已实现不等于客户端已发布；当前验收状态见 `docs/data-safety-status.md`。

## 数据到底存在哪里

- 生产云环境：`cloud1-d5gzevmwkdff99eb5`，上海；AppID：`wxd63b1265355b0538`。
- `users` 保存账号档案；`plots`、`seasons`、`costs`、`logs`、`tasks`、`weather`、`memory` 保存业务记录；`tags` 保存账户、库存、预算等记账配置。
- 业务集合采用创建者私有权限，按 `_openid` 归属；服务端业务查询仍须显式带 `_openid`。切勿把管理员能看到全部数据误认为客户端可跨账号访问。
- `feedback` 保存用户主动提交的意见反馈（分类、正文、选填联系方式、截图 fileID、机型版本），仅 `feedback` 云函数可写、权限 ADMINONLY；账号注销时记录与截图由 `accountCleanup` 一并删除。
- 图片与账目附件保存在云存储；记录中的 `fileID` 是恢复依据。本机临时路径不是已经上传的证明。
- 本机 `guyuji_db_v1` 的版本2容器按账号保存离线业务副本、`_owner`、待传 `_outbox` 和同步水位／冲突；一次Storage写入原子保存。退出登录隐藏原账号副本而不删除，重新登录同账号恢复；其他账号使用独立副本，不共享待传队列或旧同步时间。本机持久化失败必须报错，不能只更新内存后显示已保存。
- 无可信归属的旧账本／旧待传／死信留在 `legacy`，未登录时新建数据留在 `guest`。不因为当前已登录就认领旧数据；首页提示原账本仍在，「我的 → 本机待认领数据」明确确认后才能导入，或者先分开存、同步当前账号。确认时保留原副本、清除旧水位并补齐待传；目标已有本机记录则拒绝覆盖。原副本并不是另一个设备上的安全备份。

## AI 与使用记录

新记录集合均为 `ADMINONLY`，前端不得直写。`userRecords` 从微信运行时取 `OPENID`，忽略客户端指定的身份；`expectedOpenid` 仅作账号切换一致性检查。

| 集合 | 内容 |
| --- | --- |
| `advisorThreads` | 会话目录、摘要、删除墓碑 |
| `advisorMessages` | 用户问题、最终回答、确认卡片、时间、请求编号 |
| `advisorRequests` | 请求状态、最终结果、工具名称、模型、耗时、失败原因 |
| `advisorActions` | 领用、准备、确认／拒绝、目标记录编号与去重回执 |
| `userEvents` | 白名单操作类型、记录编号、时间、来源和状态 |

不保存原始语音、图片 base64、内部推理全文或模型 API 密钥。已配置密钥在首次问答持久化及客户端补传前脱敏。`advisorProgress` 是旧版进度快照，**不是历史对话数据库**。

用户问题和最终回答使用 `user:<reqId>` / `ai:<reqId>`。重试先查询原请求：服务器已经收到时只恢复已有状态／最终结果，不再推理；服务器没收到时允许明确点击“重试原问题”，首次启动该问题的推理。原问题、发送时的文本历史及轻量业务上下文按账号保存在本机，不用后来变化的上下文重建同一请求；保存失败时不调用模型。图片原始内容不加入待重试存储，未收到图片时引导重新选择照片。“只重试保存”不调用模型。查询过期运行中请求返回 `timed_out`。

确认操作使用 `claimAction → prepareAction → 本机业务写入 → finishAction`。原设备中断时先核对目标 ID 和回执；另一设备没找到尚未上传的账目，不构成重新记账的依据。

## 账号退出与注销（2026-10-30）

- 本机退出使用 `guyuji_manual_logout_v1` 持久标记：退出后隐藏账号副本并停止登录、拉取和上传，重启仍保持退出；只有主动重连才恢复。`login.isNew` 仅用于一次账号创建提示。
- 注销采用 `active → closing → deleted`：`login` 云函数负责申请、撤销和重新激活；15 天处理期可撤销，到期由每日 04:00 的 `accountCleanupDaily` 触发 `accountCleanup`。
- 清理覆盖业务与 AI 集合、个人 AI 配置、限流文档、进度快照、账目附件和头像；全局 `advisor_ai` 不动。失败保留 `closing` 并重试，读回不完整不能进入 `deleted`。
- `deleted` 是账号墓碑，不自动重建空白账号。同一微信再次使用必须明确选择重新开始并清空本机旧副本，避免已删除数据重新上传。
- 加密备份与微信平台日志沿用各自保留策略，不随在线注销即时消失；云端注销不等于各手机缓存自动删除。

断网恢复沿用 Ant Design X 的生成失败／终止设计原则：原因和可采取动作就地显示、保留已有内容；只参考交互原则，仍使用原生微信组件。来源：官方仓库 `8b76d6a22067945c5d224c02ee1448dfb30144ff`，`packages/x/docs/spec/confirm-generation-process.zh-CN.md` 第53、61行；旧账本认领采用同版本 `packages/x/docs/spec/confirm.zh-CN.md` 第23、25、27行的显性确认原则。《简约至上》的隐藏策略仅用于按失败上下文显示恢复入口，不隐藏数据安全提示。

行为埋点不采集完整点击轨迹、账目备注或问答正文。模拟器操作自动标记 `source=test`；`scripts/activity-report.js` 不读取问答正文且排除测试来源。上线之前没有采集的历史打开、点击、失败行为不能补造为真实行为日志。

2026-10-30补齐最小错误诊断：复用 `userEvents.runtime_error` 与 `advisorRequests.diagnostic`，仅记录受控错误码、环节、原生错误码、HTTP状态、单个代码位置和版本，去重、限速、按账号留待传。新诊断14天查询窗口，上传时有界清理；长期不活跃账号由管理员显式清理，不承诺已配置TTL或定时删除。微信实时日志/CLS保留规则独立，删除使用记录不能撤回平台日志副本。数据库索引、查询清理脚本和已上线/未验证边界见 `docs/logging.md`。

## 旧对话与删除

- 旧版 `guyuji_chat_threads` 可能只有本机副本；已经清缓存或删小程序的设备，不能保证找回原先未上云的对话。
- 新版按账号使用 `guyuji_chat_v2_<openid>`。旧数据无可信 owner 时隔离保留，页面提示用户确认归属；不自动认领、上传至当前账号。
- 用户确认归属后，完整消息进入可靠待传队列；上传成功后清理已迁移的旧明文副本。不要在迁移／同步完成前清缓存。
- 对话页删除会话：清除本机及在线正文、禁止迟到回答复活；保留最少动作去重和目标回执，账本不受影响。
- 我的 → 数据与隐私 → 删除使用记录：删除此账号截至删除时的使用记录。云端保留 cutoff，旧设备补传也不会复活已经删除的历史事件。
- 在线删除不即时抹除保留中的加密备份；备份文件保留30天，在之后成功运行的清理中到期删除。调度停止时不能承诺自动到期清理已发生。

## 同步与换设备恢复

- 分集合水位、20条客户端分页、两次计数核对；未拉全不推进水位，不据此删除本机数据。20条是当前项目真实基础库的已验证读取限制。
- 本机待传／失败记录保护原值；并发修改保存 local/base/remote 三份证据，用户明确选择本机或云端版本。关闭选择器不自动选择任何版本。
- `tags` 按完整远端快照传播字段删除；只保护明确待传字段，不用旧默认或已删除动作标记覆盖云端。
- 附件上传失败留待传；上传回填本机存储失败也必须报错。
- 附件去重按账号隔离，业务读写及头像／登录／订阅异步回包检查发起账号。账号变化时停止旧同步，不把旧回包写入当前账本／资料／队列；未登录或旧数据归属尚待核对时不启动业务云同步。旧账本归属未确认时仍可编辑头像昵称，不与账本认领绑在一起。当前有本机账号生命周期回归测试，但不等于已完成真实双账号／双设备迁移验收。
- 我的页汇总业务、附件、对话、使用记录及拉取失败状态；“已同步”不能仅根据一次云函数成功决定。
- 账目和农事软删除保留30天，未确认上传的到期记录不清理。恢复不等于管理员回档：手机恢复使用原微信账号拉取云端；管理员回档必须另行授权、先隔离演练。

## 独立加密备份

备份不进 Git，不上传公开服务：

- 目录：`/Users/miller/.local/share/agriculture/backups/`。
- 原密钥：`/Users/miller/.config/agriculture/backup.key`，32字节、权限600；丢失后不能用新密钥解密旧备份。
- 最近回执：`/Users/miller/.local/share/agriculture/backup-status.json`。
- 演练回执：`/Users/miller/.local/share/agriculture/restore-drill-status.json`。
- 完整备份包含业务数据、配置、集合结构／权限及云存储内容，AES-256-GCM 加密，逐集合／逐文件哈希及解密回读校验后原子发布。分页按实际返回长度继续读、独立count核对，漏页／重复ID／总数变化均失败；下载长度和文件引用核对，末尾再核验集合／文件清单／索引定义／权限，变化时拒绝发布。

```sh
node /Users/miller/Projects/Agriculture/scripts/data-backup.js capture
node /Users/miller/Projects/Agriculture/scripts/data-backup-from-wechatide.js
node /Users/miller/Projects/Agriculture/scripts/data-backup.js verify <备份绝对路径>
node /Users/miller/Projects/Agriculture/scripts/data-backup.js restore-check <备份绝对路径>
node /Users/miller/Projects/Agriculture/scripts/data-restore-drill.js <备份绝对路径>
```

`restore-check` 只在内存重建并核对金额、关联；`data-restore-drill` 在唯一随机 `verify_restore_` 集合中真正重建文档及完整索引定义，隔离权限始终ADMINONLY，不放开至原业务权限。创建回包丢失仍跟踪本次目标，核对后只清理自己创建的集合，清理清单回读通过才报告成功；独立回执在 `restore-drill-receipts/` 保留每次成功／失败证据。附件文件重建在私有临时目录，不冒充已上传回云存储。生产回档工具未自动执行。

完整环境鉴权被微信限流时，`data-backup-from-wechatide.js` 可使用已登录工具备份当前全集合、已管理云存储目录和现有引用文件。它实时读取索引，但权限／环境资料保留明确的旧核验日期，回执标记 `fullEnvironmentBackup:false`，不假称完成全存储桶及权限复核。不完整分页、附件缺失或导出期间数据变化均拒绝发布。

已创建 Codex 本机自动化：每日03:30加密备份、每月1日04:30恢复演练；正常时安静，仅失败／需处理时通知。**依赖这台电脑、Codex 调度、网络和可用凭据，不是腾讯云上的无机器依赖任务。** 微信自动备份鉴权接口报45009时，不能用网页登录成功代替接口可用性验证，任务必须明确失败；2026-10-27 12:22实测接口恢复并再次完成完整备份，不代表过去失败的调度已成功。

原密钥与至少一份加密备份应分别保存到用户控制的独立安全介质。当前只有本机独立备份，未擅自上传异地服务；同一台电脑整盘丢失仍是风险，不能声称“绝不会丢”。恢复前先恢复原密钥并验证旧备份，不得生成替代密钥掩盖丢失。

## 模拟器离线副本备份

云备份不能包含尚未上传的账本／对话／动作待传。`scripts/local-data-backup.js` 单独读取当前项目已打开模拟器的Storage及其中引用的待传附件，以原备份密钥AES-256-GCM加密至 `/Users/miller/.local/share/agriculture/local-backups/`。按块读取大值，前后核对Storage清单／内容／文件实体，缺失、变化或错项目不发布；凭据和问答不出现在输出回执。它不是其他用户手机备份，也不能找回已经清除的手机缓存。

```sh
node /Users/miller/Projects/Agriculture/scripts/local-data-backup.js capture
node /Users/miller/Projects/Agriculture/scripts/local-data-backup.js verify <备份绝对路径>
node /Users/miller/Projects/Agriculture/scripts/local-data-backup.js restore-drill <备份绝对路径>
```

隔离演练真正重建私有临时Storage文件和附件，再在无云服务的隔离运行时加载现有store／chatlog模块，检查按账号副本、待传、冲突、水位及旧问答不被擅自改写；最后只删除自己的临时目录。不是往真实手机导入，不写真实模拟器Storage，不替用户认领历史。最新回执为 `local-backup-status.json`／`local-restore-status.json`；演练独立历史在 `local-restore-receipts/`。新工具只在成功发布后清理自己目录内超过30天的本格式备份；先前人工保存的旧格式快照不被它删除。现有每日自动化只运行云备份，不能称其已包含这项模拟器备份。

## 部署与验收

1. 建立五个记录集合及分页索引，核实权限；`policy.json` 只是契约，不会自动设置线上权限。
2. 部署 `advisorAgent/index.js`、`advisorAgent/records.js`、`userRecords/`；读回函数 `Active` 及超时60／30秒。IDE确认弹窗须实际成功。
3. 跑本地测试与页面检查，再运行 `scripts/verify-live-records.js`；只写唯一测试线程和测试天气文档，结束清理，不写真实业务。
4. 发布体验版需要用户明确授权；不要提交公众审核，不要要求用户删小程序重扫。
5. 真机更新后先完成旧历史归属确认、队列上传，再用第二设备拉取同账号数据。未做真机双设备验收必须标“未验证”。

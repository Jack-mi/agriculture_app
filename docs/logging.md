# 最小日志方案

截至2026-10-30。原则是定位故障所需的最小信息，不收集整段业务请求，不做全量点击追踪，不保存内部推理，也不新建第三方监控平台。

## 数据分工

| 数据 | 存储与职责 | 不重复记录的内容 |
| --- | --- | --- |
| 使用行为 | 现有 `userEvents`，打开、记账等白名单事件 | 不把错误次数算活跃次数，不记录全量点击 |
| 客户端错误 | 同一 `userEvents` 的 `runtime_error`；失败时按账号留本机待传；微信实时日志仅为故障时旁路 | 不新建错误集合，不上传错误原文、整个堆栈、请求正文 |
| AI最终状态 | 现有 `advisorRequests.diagnostic` / `result.diagnostic`，关联 `reqId` | 模型最终失败不再另写一条客户端错误，已有问答不复制进日志 |
| AI工具与服务端异常 | 请求内 `advisorRequests.diagnostics` 最多5项、去重保存；单行JSON `console.error`，CLS为可选出口 | CLS未开通时工具失败仍随请求可查；不逐token、逐轮成功打印 |
| 操作去重 | 现有 `advisorActions` 的动作与目标回执 | 不因日志过期删除防重复写入的回执 |

业务集合内已有审计和同步冲突副本保留原功能；诊断只记录关联编号，不复制账目金额、备注、地址或冲突三份内容。天气、订阅、头像上传、语音识别等客户端失败走同一个诊断入口。

## 日志数据库

复用已存在的 `userEvents`，权限必须保持 `ADMINONLY`。客户端不能直接写库；`userRecords` 只用运行时 `OPENID`，`expectedOpenid` 仅核对账号变化。客户端提交的每个字段在服务端验证，整个批次验证完成才逐项写入。

```json
{
  "id": "e_fixture",
  "name": "runtime_error",
  "at": 1793347200000,
  "status": "failed",
  "source": "test",
  "version": "1",
  "envVersion": "trial",
  "appVersion": "0.11.1",
  "entityType": "cost",
  "entityId": "fixture_cost",
  "reqId": "",
  "diagnostic": {
    "stage": "attach.upload",
    "code": "timeout",
    "nativeCode": "ETIMEDOUT",
    "location": "utils/attach.js:23:8",
    "errorType": "Error"
  }
}
```

该JSON为契约示例，不是真实用户数据。当前交付版本为0.11.2；`appVersion` 来自包内 `utils/build-version.js`，避免体验/开发运行时version为空导致无法定位版本。数据库另外由服务端生成 `_id=SHA256(OPENID + '\0' + id)`、`_openid`、`orderKey`、`receivedAt`、`expiresAt`，客户端不得提交或修改。重试使用相同事件ID，不累加重复文档；不同内容复用相同ID拒绝。

必要诊断字段：
- `stage`：受控出错边界，如 `sync.push`、`voice.recognize`、`ai.model`。
- `code`：冲突、超时、网络、权限、额度、存储、配置、无效回包等有限分类；不能识别则 `unknown`。
- `nativeCode`：仅数值平台错误码或白名单系统代码；识别 `errCode`／`errcode`／WechatSI的 `retcode`。语音 `-30003` 可以直接查，不上传插件返回对象或 `msg`。
- `httpStatus`：可选100–599整数。保留模型503/429等状态，不保留响应正文。
- `location`：可选单个项目相对JS位置与行列；不保留绝对路径、URL参数或整个调用栈。
- `errorType`：仅有限JS异常类型，不保留任意异常名称。

不能提供自由文本 `message`／`stack`／`body`／`metadata`：错误对象可能含API Key、手机号、坐标、账目和模型回显；截断不是脱敏。错误字符串只在本机临时分类，分类完成后不进入诊断记录。未知错误仍能用环节、原生错误码、代码位置定位，但不能从日志重建其原文。

### 索引

| 索引 | 字段 | 用途 |
| --- | --- | --- |
| 现有 `owner_order` | `_openid ASC, orderKey DESC` | 当前账号查看/删除/分页 |
| `error_time` | `name ASC, at DESC, _id ASC` | 按时间查错误，稳定分页 |
| `owner_error_expiry` | `_openid ASC, name ASC, expiresAt ASC` | 仅清理当前账号过期诊断 |

`records-schema.js --logs-only` 只检查原有ADMINONLY权限并添加缺少的两条索引；不改变ACL，不删除或自动替换不匹配的现有索引。索引定义须回读确认，不能用提交成功冒充已生效。

## 防冗余与保留

- 同账号、环节、错误码、记录或请求，5分钟内仅一条；每账号每分钟最多20条诊断，去重表最多200项。
- 复用原事件待传队列，两秒合并上传，一次最多50条；本机队列最多500条，满时淘汰最旧的使用/诊断事件，不碰业务或问答待传。
- 相同冲突在不同同步入口不重复上报；常规取消、退出导致的账号变化、待认领旧库不当故障上传。
- 打开事件30秒内按账号去重，避免启动与onShow记两次；历史无版本标签事件仍可查看，但不称真实农户活跃。模拟器自动标 `test`。
- 错误上报失败仅写平台旁路，不再给自己的队列追加“日志上传失败”，防递归/循环膨胀；所有日志路径失败都不得覆盖业务异常或阻断保存。
- 新诊断的数据库保留窗口14天，以服务端接收时间计算 `expiresAt`，只读查询也排除过期项；本机超过14天未送达的诊断不再发送。
- 每批事件上传尝试懒清理当前账号最多100条过期诊断。失败不阻断业务上传；长期不活跃账号不会自动触发清理，需要管理员运行 `error-retention.js --apply`。没有TTL或每日自动调度，不承诺14天一到全部物理删除。
- 用户“删除使用记录”清理行为与诊断，但不删除账本、问答或动作幂等回执。微信实时日志、CLS与加密备份各自保留周期独立，不能宣称该按钮能撤回所有副本。
- AI请求诊断是用户控制的请求记录的一部分，不自动按14天删除整条请求。已存在的业务审计保留策略不变。

## 采集覆盖

`diagnostics.report` 覆盖：App未处理异常/rejection，初始化/登录，头像与资料保存，本机账本/对话存储，同步上传/拉取/删除核对/冲突，附件上传，AI传输失败及无法持久化的失败，对话查询与动作协议，语音识别，天气回填和订阅调起。

`advisorAgent` 记录模型HTTP状态、工具失败、进度写入失败、请求接收与最终写入失败；最终失败诊断跟随原请求保存。`advisorChat` 旧代理同样去掉响应正文和原始异常，返回受控诊断。`userRecords` 验证或写库失败返回诊断并输出单行JSON。

尚不覆盖：客户端尚未执行时的崩溃、平台强杀函数、已经清除且未上报的本机日志；服务端天气批处理内部被旧代码吞掉的每个细分错误仍需平台日志/后续针对故障定位，不能声称本次已全面改写所有后台任务。

## 查询与清理

```sh
node /Users/miller/Projects/Agriculture/scripts/error-report.js --days 7
node /Users/miller/Projects/Agriculture/scripts/error-report.js --days 7 --account <10位账号别名>
node /Users/miller/Projects/Agriculture/scripts/error-report.js --include-test
node /Users/miller/Projects/Agriculture/scripts/error-retention.js
node /Users/miller/Projects/Agriculture/scripts/error-retention.js --apply
node /Users/miller/Projects/Agriculture/scripts/cloud-error-report.js advisorAgent
```

`error-report` 合并 `userEvents` 客户端诊断和 `advisorRequests` 最終/工具错误摘要；只有最小字段投影，不读取input/result/问答；过期运行中请求可按截止时间推断timeout而不修改其状态。完整分页、重复ID/条数变化即失败，默认排除测试/开发来源；账号转为与原行为报告一致的哈希别名。原始openid和问答不输出。详细报告仅保存 `~/.local/share/agriculture/error-reports/`，目录700/文件600；终端只打印报告路径和错误分类数量。

清理默认只读列出过期数，`--apply` 仅条件删除 `name=runtime_error AND expiresAt<=截止时间` 的本格式记录，删除后count回读且总数核对。它不动业务事件、请求、动作、地块或账目。

微信实时日志查平台运营后台；云函数输出查绑定的CLS主题。`GetFunctionLogs` 官方已标记下线，返回0不能判断没有报错。`cloud-error-report` 先核对该函数 `ClsTopicId`，没有绑定明确返回 `cls_not_configured`；不会创建计费资源、开启全量日志或绕过权限。SearchLog完成游标分页，原始日志只在进程内解析，再次投影受控字段输出。

## 当前交付与验证

- 2026-10-30，`userEvents` 两个日志索引真实创建并回读通过，ACL仍ADMINONLY。
- `userRecords`／`advisorAgent`／`advisorChat` 最终日志补丁真实部署，Active、超时30／60／30秒；最新更新时间17:16:17–17:16:19。
- 隔离云探针8项全部通过：持久化、幂等、原生错误码、服务端保留期、账号隔离、敏感字段拒绝、过期清理和AI工具失败摘要持久化；测试记录和临时函数清理，真实用户业务写入0。私有回执 `log-probe-status.json`。
- 本地全量回归219项、26页面＋keypad、知识库拷贝一致、JavaScript语法及敏感凭据扫描通过；新增WechatSI实际retcode字段、包内版本与AI工具错误摘要测试。
- 模拟器端到端实测本机留待传→模拟断网保留→恢复上传→管理员查回；只产生一个test事件，原业务及旧问答hash不变，测试清理回读通过。回执 `client-log-verification.json`。
- 真实WechatSI 0.3.10模拟器错误触发 `retcode=-30003`，已从0.11.2客户端采集并云端查回，随后只清理本次test记录；未读取录音识别正文、不发起模型调用。回执 `voice-log-verification.json`。不是手机识别成功验收。
- 真查询当前新诊断0条，过期清理dry-run为0；这不表示用户没有故障，只表示新采集尚未开始。
- 三个函数当前 `ClsTopicId`／`ClsLogsetId` 为空，环境LogServices/CustomLogServices为空；只读列CLS主题返回 `OperationDenied.AccountNotExists`。没有绕过权限或创建新计费资源。用户数据库内的客户端诊断及AI请求摘要不依赖CLS，仍可查。
- 新客户端0.11.2于2026-10-30 17:17:47上传成功，1099593字节，原任务 `confirmation_upload_86bd49db-5d84-444d-9014-49035556a010` 为success。先前0.11.1被0.11.2取代；0.11.1最终实测发现WechatSI retcode漏项后已修复并重新测试/发布，不冒充第一次即完整。
- 官方后台版本标记/新官方体验二维码尚未重新核验：此前工具明确禁止访问该后台页面，不通过其他浏览器、CDP、截图或同源接口绕过。不能用上传成功冒充官方二维码已交付，也不复用旧二维码。微信实时日志真机上报/后台可查和手机识别仍未验收。
- 未commit/push、未公众提审，未清缓存。保留其他在途的WechatSI与部署文档改动。每日备份已经用户取消，本次没有重建任何定时任务；此次目标“端到端落地并发布新版本”仍active，官方二维码/发布页核验缺口未满足不能称全目标完成。

## 官方契约来源

- 微信 `wx.getRealtimeLogManager`：`https://developers.weixin.qq.com/miniprogram/dev/api/base/debug/wx.getRealtimeLogManager.html`，基础库2.7.1起支持；`RealtimeLogManager.error` 支持对象/数组等参数。2026-10-30读取，运行时仍做存在性检查。
- App异常生命周期：`https://developers.weixin.qq.com/miniprogram/dev/reference/api/App.html`，`onError` / `onUnhandledRejection`。
- 腾讯云SCF旧日志API：`https://cloud.tencent.com/document/product/583/18583`，明确GetFunctionLogs已下线，迁移CLS SearchLog。
- CLS字段依据官方SDK当前 `cls/v20201016/cls_models.ts` 的SearchLogRequest/Response，`QueryString`、`QuerySyntax`、`Context`、`ListOver`；不沿用旧参数名。
- Agents Best Practices 1.18.0，已核对上游commit `da245f8cbfc4c358e8c3cde61dbb703bd40292bc`，`references/security-observability.md`：记录运行事件、不记录私有推理、保留有界脱敏证据。未证明安装包无本机定制，本任务使用隔离上游快照，不覆盖原安装包。

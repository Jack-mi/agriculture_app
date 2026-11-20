# 冷启动性能日志

## 口径

- 每次冷启动只生成一条 `startup_perf`，事件 ID 在本次进程内保持不变，重试幂等。
- `performance.native` 保存 `wx.getPerformance()` 的原始口径：`appLaunch`、首次渲染、脚本注入、包下载、路由和绘制条目。各阶段可能并行，不能相加推导总启动耗时。
- `performance.custom` 保存业务自定义链路。`firstReady` 是首个页面 `onReady`，`usableReady` 是登录恢复和可能的 `reLaunch` 后真正可用的页面；两套时钟不互相换算。
- 可用首屏后最多等待 `appLaunch` 1 秒，开发工具等缺条目的环境不阻塞事件；业务链路 30 秒未完成或进入后台时分别记录 `partial_timeout`、`partial_background`，避免慢启动没有数据。

## 字段边界

- 原生条目最多保存：8 条渲染、20 条脚本、10 条下载包、8 条路由、8 条绘制；资源加载只保存次数、总耗时和最大耗时。
- 自定义 span 覆盖 App 启动、首页计算、账本初始化、登录、同步和天气；marks/spans 各最多 64 条。
- 设备维度包含平台、机型、系统、微信/基础库版本和设备档位；不包含设备唯一标识。
- 数据规模只包含地块、种植季、账目、农事和任务数量，不包含账本内容、位置、URI、文件清单或凭据。
- 游客事件只保留在本次内存中，登录后可补报；不写跨启动、跨账号的本地暂存。慢启动（原生启动或可用时间达到 3 秒）另外写微信实时日志。

## 性能约束

- `startup-trace.js` 无业务依赖，在 `app.js` 其他重型模块前启动。
- 首屏前只做 observer 和内存时间戳，不写 Storage、不逐条 console、不发网络请求。
- 设备信息读取、事件复制和上传延后到可用首屏后的空闲回调；后台中断例外。
- 服务端只接受固定性能 schema，单条性能 JSON 最大 30,000 字符，保留 30 天。

## 报表

```bash
node scripts/startup-performance-report.js --from 2026-11-20 --to 2026-11-20
```

- 默认排除 `source=test`，`--include-tests` 可显式包含。
- 日期按北京时间解释，`--to` 包含当天。
- 输出均值、P50/P90/P95、最大值和样本数，按平台、版本、设备档位、入口页、是否观察到下载、是否二次渲染分组；机型单独汇总。
- 脚本、渲染、下载按原生 entry 粒度统计，不将一次启动中的各阶段求和。

## 本地检查

```bash
node --test miniprogram/tests/startup-performance.test.js \
  miniprogram/tests/activity.test.js \
  miniprogram/tests/diagnostics.test.js \
  miniprogram/tests/guest-browsing.test.js \
  miniprogram/tests/home-weather.test.js \
  miniprogram/tests/sync.test.js
```

客户端和服务端代码落地不等于已产生线上数据。需要另行部署 `userRecords` 并上传体验/正式版本后，才能用真实启动事件核对报表。

# 功能介绍 v3 · 本地交付与云重置边界

## 2026-11-23 实际执行结果

- 开发 MAS 最终本地门禁与独立复核通过，完整回归 1203/1203。模拟器四步、跳过/下一步、重播和使用教程四个真实跳转已检查；不等同于手机真机验收。
- 主控按用户授权执行全用户介绍重置，55/55 成功、0 失败，最终云端读回 55 个 `tutorialVersionSeen:0` / `tutorialShownAt:0`。只更新介绍字段，保留账号及业务记录。
- 主控部署本次必要的 login 介绍校验，云函数状态 Active，下载代码与本地候选一致。真实鉴权调用分别返回 `tutorial_version_required` 与 `tutorial_reset_required`，拒绝旧版本/旧重置请求；重新登录返回 v3 门槛和未看过状态。
- 未上传、送审或发布小程序；手机用户须在取得新版小程序后才能看到新版介绍。以下 Builder 边界说明记录的是其离线权限，不代表主控未执行上述授权操作。

首页、地块、统一参谋、账本和使用教程共用 `miniprogram/utils/tutorial.js` 的内容/注册路由目录。介绍只覆盖真实页面，不切示例布局；每一步固定“跳过”“下一步”，末步也为“下一步”，不触发登录。使用教程改为结构化说明，不使用旧截图。

游客完成仅写游客设备作用域，不迁移到微信账号。每个真实账号分别完成，旧全局 v2 缓存不作为上传依据。“我的 → 功能介绍”可重播。离线完成仅重试同一账号、本版和同一次重置；重置变化清除过期上传意图。未来版本完成记录不会被 v3 重播降级。

生命周期以页面 onShow/onReady 和导航成功共同确认到达，失败、缺失/隐藏锚点、退出、后台、身份变化及超时关闭遮罩，不记完成。弹窗测量实际高度，正文可滚动、两个按钮固定可达；本地合成几何/生命周期测试不代表微信真机布局验收。

## 主控执行前提

本轮 builder 只提供代码与假 admin 测试，**没有读取凭据或连接真实云，也没有部署/上传**。用户已授权主控实际全用户 reset；以下命令由主控执行，builder 不执行。部署/上传/发布不在此授权内。

```sh
node scripts/reset-tutorial.js --appid <明确AppID> --env <明确云环境> --preview /安全目录/tutorial-reset-preview.json
node scripts/reset-tutorial.js --appid <相同AppID> --env <相同云环境> --preview /安全目录/tutorial-reset-preview.json --execute
```

默认只 preview；preview 文件必须新建，执行必须提供同一 preview，校验 AppID/env、完整分页人数和用户 ID 集合哈希。回执只含数量、版本门槛、重置时间和哈希，不含用户资料、ID 清单或凭据。

仅使用 update 修改 `tutorialVersionSeen:0`、`tutorialShownAt:0`、`tutorialRequiredVersion` 和 `tutorialResetAt`，不写通用 `version`、业务字段或账号状态。现有更高门槛保留；条件更新检测并发门槛变化。部分失败返回聚合 failed 数并以非零退出码结束；用**原 preview**重跑，已处理用户跳过，即使他们之后已看完介绍也不再清零。用户集合变化需重新 preview，视作一次新重置，不能用旧清单冒充全量。

**服务端 guard 必须先已生效，才能声称云端重置可防老客户端恢复。** 未部署的新 login 代码无法保护真实云；主控不得仅凭本地通过就宣布重置/发布验收完成。无门槛的历史用户兼容老版本请求；设置门槛后拒绝低版本，设置重置时间后拒绝旧重置的在途/离线完成。所有完成仍在原鉴权、事务和幂等边界内，并拒绝关闭/注销账号。

设计原则参考本地 Ant Design X 固定快照 `8b76d6a22067945c5d224c02ee1448dfb30144ff`，`packages/x/docs/spec/start.zh-CN.md` 第 13、25、27 行：迅速展示真实能力、明确预期、交还控制权。仅引用原则，不采用 AntX 组件或 SDK API。简约至上“删除策略”用于移除强制登录/旧截图负担，不删除业务鉴权和保存确认。

## Builder 本地证据

- `node --test miniprogram/tests/tutorial*.test.js miniprogram/tests/home-alignment-ui.test.js miniprogram/tests/mine-ui.test.js` 实际 36/36 通过，日志 `/tmp/tutorial-final-focused.tap`。
- 复用 `scripts/regression.js` 的 `captureManifest/executeLocal` 执行完整本地门禁，回执 `/tmp/tutorial-local-gate/builder-local.json`。页面静态、KB、文档、diff 与版本校验通过。完整 suite 1201 项中 1200 通过，既有进程清理测试在沙箱中 `spawnSync("ps")` 返回 EPERM，stdout 不存在，失败于 `regression-pipeline.test.js:367`。独立复现 `/tmp/tutorial-environment.tap`；未改该测试或降低断言。
- 没有独立 verifier、真实 IDE、真机或云写证据。主控已有云读取人数不等于本轮 reset 已执行。本地资料只定位旧 guide 入口，现状以代码/实际命令为准。

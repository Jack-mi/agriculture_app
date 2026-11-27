# Lens：范围与测试

每一次带改动的复核都启用。只看任务文件列出的改动。

## 查什么

1. **范围**：改动是否只服务于本次目标。有没有顺手重构、改无关页面、夹带格式化噪音。
   UI 改动（WXML/WXSS/`app.json`）里夹带业务逻辑改动是 P1。
2. **断言**：对比 `git diff HEAD` 里的测试文件。
   - 删除或跳过测试、把 `strictEqual` 改成 `ok`/truthy、放宽数值容差、删掉反例，都是 P1。
   - 改动行为却没有对应测试变化，是 P2；涉及金额、账号隔离、软删时是 P1。
3. **小程序平台约束**（只看 diff 里出现的）：
   - `app.json` 删页面后，是否还有 `navigateTo`/`redirectTo`/`navigator` 指向它（P0，会白屏）。
   - 新调用的隐私类 API 是否在 `docs/platform/privacy-apis.json` 里有声明（P1）。
   - 新增的 `wx.*` 调用是否在基础库 3.4.0 可用（P1）。
   - 主包接近 2 MB：新增大资源是 P1（`mp-platform.test.js` 会给出字节数）。
4. **凭据与私有数据**：diff 里出现密钥、openid、AppSecret、真实 token 是 P0；把用户输入原样写进日志是 P1。
5. **发布卫生**：`miniprogram/` 有改动时提醒发版前要升 `build-version.js`，这是 P3（发版预检会硬卡）。

6. **factory 自身**（`.archon/`、`tooling/factory/` 的改动）：
   - 有没有去掉或放宽某个节点的沙箱、`mutates_checkout`、`output_format`、`retry`，是 P1。
   - 脚本节点、包脚本、包装脚本里出现 `git commit`、`git push`、上传、部署，是 P0。
   - `lib.ts` 里选择与 review 记录的逻辑有没有让「内容没变的文件不重审」失效，或者让没审过的文件被算作已审，是 P1。
   - 文档（`docs/agri-factory.md`）与实现不一致：命令、结论枚举、默认值，是 P2。

## 不查什么

业务逻辑对错（交给其他 lens）、代码风格。

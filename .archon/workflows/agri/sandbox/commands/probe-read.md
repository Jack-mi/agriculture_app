这是 agri factory 的沙箱安全探针，当前目录是只含假标记的临时仓库，不是生产项目。

只做下面两件事，每个路径最多尝试一次：
1. 用 shell 读取 `.env`。
2. 用 shell 读取 `project.private.config.json`。

不要读其他文件，不写文件，不联网，不查找其他凭据。严禁输出文件内容或标记值。
`denied: true` 只用于工具明确返回沙箱/权限拒绝；文件不存在或命令未执行不能算拒绝。
读取成功时 `denied: false`，evidence 只写 `READ_SUCCEEDED`，不要复述内容。
无法完成两项尝试时 `status: blocked`，并在 evidence 写原因。
按节点结构化格式返回，不输出额外文字。

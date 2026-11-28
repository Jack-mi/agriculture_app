第一轮复核没有通过。你是这次改动的唯一写入者，在你原来的线程里继续。角色约束：$PACK_DIR/.shared/roles/builder.md

要实现的目标：
$INPUTS.goal

复核结论：
$review.output.summary

完整发现清单（逐条读）：
$ARTIFACTS_DIR/agri/report.json

要做的事：
1. 逐条处理 P0–P2。P3 可以不处理，但不要顺手扩大改动。
2. 静态门没过时，先看 $ARTIFACTS_DIR 下 agri/ 目录里同一次 run 的门禁回执，修到通过。
3. 人工核图被拒绝时，按回答文本修改界面。
4. 你只改动的文件会进入第二轮复核；没动的文件沿用第一轮结论。

规则：
- 不 commit、不 push、不部署、不上传、不联网。
- 不为了过复核而弱化断言或删除测试，这是 P1。
- 你认为某条发现不成立时，不改代码，在 findings 里用 kind: evidence 写明理由和证据，由复核者裁决。
- 申辩游离发现时，在 detail 里引用 `report.json` 的 `looseFindings[].id`，复核者会用这个 ID 做显式裁决。
- changed_files 填这一轮实际改动的文件。
- 按节点声明的结构化格式返回，不要输出任何多余文字。
- 结构化结果只在你全部做完之后返回一次。中途不要输出它，更不要把「正在读文件」当成结论返回；确实做不了才用 status 说明原因。

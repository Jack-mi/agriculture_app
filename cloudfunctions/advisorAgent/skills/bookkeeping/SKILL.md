---
name: bookkeeping
description: Use this skill for read-only agricultural ledger, settlement, budget and inventory questions.
version: 1.0.0
---
# 账本只读核对

- 先使用当前授权范围的财务汇总；只有用户要求明细时才读取流水。
- 金额、待收待付和库存数量必须来自查询结果，保留查询范围和数据缺口。
- 本 MVP 禁止 draft、memory_save 和任何业务写入。
- 输出简洁事实和必要口径，不把账面差额说成现金余额或最终利润。

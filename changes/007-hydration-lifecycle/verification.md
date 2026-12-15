# 饮水历史宿主清理与恢复验收

候选在 `codex/diandi-004`，来自本地已提交的 DIANDI-003 `314d1ae`。最新结果及受测内容摘要见 [DIANDI-004 验收](../../../../../tasks/DIANDI-004/verification.json)。

- 存储测试验证持久擦除、同路径重放、迟到内容拒绝及已派发请求的安全用量结算。
- 联合场景从真实 MySQL 检查 items、turn 和事件正文，从 Redis 检查热回放。只有持久清理成功后才向 Memory 转发 ACK。
- 刻意扣住一次 ACK，同一 MySQL 与 Redis 下启动新的 runner 进程，恢复原待办。
- 本机使用合成账号与 FakeVendor。清理覆盖已登记的本人饮水单 turn，生产并行消费者及其他宿主按原合同独立验收。

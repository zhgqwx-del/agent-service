# 验收

| 场景 | 手段 |
| --- | --- |
| 作用域、清理回执、迟到写入 | `packages/store/test/protected-evidence-cleanup.test.ts`。实际写入原始副本、聚合投影和事件，再读取清理后的存储并尝试旧写入。 |
| 删除、撤权、清理先于确认与真实重启 | `pnpm run test:diandi-004`。使用同一隔离的 MySQL、Redis、PostgreSQL 和两个合成账号，通过真实 runner、Memory、RecordService 及 FakeVendor 断言。 |
| 回归 | 类型检查、`pnpm run test:diandi-003` 及 `pnpm run test:diandi-002`。 |

确认回执和宿主底层状态由 [Mono 联合验收](../../../../../tasks/DIANDI-004/verification.json) 记录。实际消费、累计用量与远端操作保留现有对账标识。

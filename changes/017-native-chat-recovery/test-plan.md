# 原生聊天更正恢复重放验收计划

| 场景 | 入口 | 可观察断言 |
| --- | --- | --- |
| AC-NATIVE-RECOVERY-001 | 真实 Runner、Router 和 PostgreSQL 冷恢复夹具 | 现有 MySQL 的已确认更正按 Memory 顺序重放，原请求字节及幂等键相同，旧版取证返回 409 |
| AC-NATIVE-RECOVERY-002 | `apps/agent-runner/test/diandi-native-input.test.ts` 及真实恢复夹具 | 账号或输入不符时无正文传输，未知 commit 结果先回查。恢复进度不完整时普通请求不可读 |
| AC-NATIVE-RECOVERY-003 | DIANDI-012 双库恢复、DIANDI-013 派生与 DIANDI-015 单库恢复 | 删除撤权保持生效，不回流已受控的原始请求，其他会话保留正常取证 |

真机联验运行在隔离的回环 MySQL、Redis、PostgreSQL 及 FakeVendor 上。命令和受测内容由 Mono 回执记录。 [复跑入口](../../../../../tasks/DIANDI-015/plan.md)

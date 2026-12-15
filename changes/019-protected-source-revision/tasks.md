# 实施方案

已按用户本轮确认的 [共同验收](../../../../../tasks/DIANDI-019/task.md) 开发。

- `T-01` 在 `apps/agent-runner/src/diandi-history.ts` 和 `packages/store/src/mysql/store.ts` 补齐 [REQ-A019-001](spec.md)。
- `T-02` 执行 [AC-A019-001](test-plan.md) 的真实定向与跨仓检查。
- `T-03` 绑定实际工作树并汇总证据，归档入口见 [联合交接](../../../../../tasks/DIANDI-019/delivery.md)。

Memory 上游事件沿用同一投影和 ACK 格式，先部署兼容 Agent。

并发联合冒烟发现首次写幂等回执在 REPEATABLE READ 的相邻空键之间死锁。用首次写事务中的原子 INSERT 和唯一键处理替换不存在回执的锁读。重放、冲突、旧 pending 和过期回执继续按当前语义处理。定向回归在真实两事务的项目屏障处确认同名键按会话隔离且两个首次提交均成功。

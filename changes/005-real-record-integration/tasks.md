# Agent 纵向联调实施方案

需求方于 2026-11-30 在 Mono 会话确认范围。沿用真实 MySQL/Redis 纵向夹具和 FakeVendor，用固定输入和空 session 观察主模型与摘要请求计数。通过相邻任务工作树启动真实 RecordService、Outbox 与 Memory，为三服务场景提供独立定向命令。兼容既有 sessions/turns/items 接口及记录助手回归。 [Mono 方案](../../../../../tasks/DIANDI-002/plan.md) · [仓内实际入口](../../apps/agent-runner/test/record-assistant-reference.mysql.test.ts)

- [x] 先补 AC-RECORD-INTEGRATION-001、002 的跨仓测试，验证基线差异。
- [x] 接通受信 HTTP、派发前回执查证、turn/最终 item 回读与 FakeVendor 失败，联合核对成功记录的 Outbox。
- [x] 复跑跨仓命令及现有纵向回归，按受测版本记录证据。

[实际验收](verification.md)

## Chat H5 后续切片

- [x] 接通本机 H5 代理的保存、反馈及只读恢复。
- [x] 用同一命令验证默认保存、反馈失败隔离、响应丢失与精确重放。 [实测](verification.md)

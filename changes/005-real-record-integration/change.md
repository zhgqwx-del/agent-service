# DIANDI-002 真实 RecordService 的 Agent 纵向联调

- 变更 ID `005-real-record-integration`
- 需求负责人待分配，实施方案已获需求方确认。 [Mono 规格](../../../../../tasks/DIANDI-002/task.md)
- 开发分支 `codex/diandi-002`，基线 `771c0b8f1ad329e6b98e504bf87f478ec33b6b9e`。2026-11-30 通过 Mono 查询到该 SHA 为 GitHub `origin` 的 `refs/heads/main`。
- 合入目标 `main`。准备 PR 时按仓内 Git 流程刷新目标并复验。 [Git 约定](../../docs/stdd/git-workflow.md)

## 目标与范围

从真实 RecordService 的已提交回执驱动真实 Agent router/runner，验收仅保存、按需反馈、重试和失败隔离。Agent 继续负责受信执行、终态及持久结果。共享命令还会核对这笔业务提交的 Memory 应用。产品编排位于 RecordService 产品侧。 [增量规格](spec.md) · [实施方案](tasks.md) · [HTTP 合同](../../packages/protocol/openapi.json)

## 关联讨论与依赖

复用 DIANDI-001 的 router/runner、FakeVendor 和回执后派发判据。三服务验收绑定两仓 SHA。首切片通过后，需求方继续确认本机 Chat H5 点滴记录入口。 [现有联调验收](../001-first-slice/test-plan.md) · [Mono 计划及确认记录](../../../../../tasks/DIANDI-002/plan.md)

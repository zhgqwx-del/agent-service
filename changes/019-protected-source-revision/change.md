# Agent 接入正式来源更正事件

- 变更 ID `019-protected-source-revision`
- 负责人为点滴需求方
- 用户本轮已确认并发传播、清理和重启验收。 [共同需求](../../../../../tasks/DIANDI-019/task.md)

## 目标及现行合同

识别 Memory 返回的 source_revised，并让已有持久清理和消费确认处理该变更。 [仓内规格](spec.md) · [验收](verification.md)

## 开发与交付基线

任务分支 `codex/diandi-019`，实际本机提交 `efbe5744c27193659a04c60ef8b43a8ae4a0ad1f`。合入目标沿用本机记录的 `origin/main`。Memory 上游事件沿用同一投影和 ACK 格式，先部署兼容 Agent。

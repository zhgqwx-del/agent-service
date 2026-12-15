# 本机受保护饮水反馈生命周期

- 变更编号 `007-hydration-lifecycle`，关联 [Mono DIANDI-004](../../../../../tasks/DIANDI-004/task.md)。
- 需求方于 2026-12-09 确认先交接 DIANDI-003，再实施本机删除、撤权、宿主副本清理与重启恢复。
- 本地工作树为 `codex/diandi-004`，开发基线是已经本地提交的 DIANDI-003 Agent 候选。两仓的精确基线和验收记录见 [Mono 实施计划](../../../../../tasks/DIANDI-004/plan.md)。

RecordService 继续维护正式条目与回执。本地 Agent 消费者按专用清理凭据读取 Memory 的元数据变更，原子清理受保护会话的持久副本，释放执行上下文后确认。启用与回退均沿用回环开发配置。关闭开关后，已写入的清理标记仍生效。

[规格](spec.md) · [设计](design.md) · [测试计划](test-plan.md)

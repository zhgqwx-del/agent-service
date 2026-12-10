# 017-native-chat-recovery

点滴需求方确认在本机只回滚 Memory 的 PostgreSQL，保留 Host 的 MySQL，并在受保护的更正追平后再开放读取。 [共同需求](../../../../../tasks/DIANDI-015/task.md) · [上一轮恢复发现](../../../../../tasks/DIANDI-014/delivery.md#恢复门禁)

## 开发与交付基线

| 项目 | 本轮记录 |
| --- | --- |
| 开发分支 | `codex/diandi-015` |
| 开发基线 | `fad74cb8643b1a523c635222345a476023dfb5b3`，来自 DIANDI-013 本地提交 |
| 合入目标 | 后续仍为 `origin/main`，本轮按本地基线独立开发和验证 |
| 跨仓依赖 | 同一工单的 Memory 恢复门禁、独立日志和已固定的最新恢复 checkpoint |

新增 Runner 本机恢复入口，复用原生会话所有权、稳定来源计划以及 MySQL 的输入日志。原生生产配置仍遵守现有启动限制。 [规范](spec.md) · [实现方案](design.md)

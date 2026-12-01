# Agent 纵向联调验收记录

需求方于 2026-11-30 确认本地三服务切片。受测 HEAD 为 `771c0b8f1ad329e6b98e504bf87f478ec33b6b9e`，实现和用例在 `codex/diandi-002` 工作树。联合回执记录两仓受测内容摘要。 [Mono 实施范围](../../../../../tasks/DIANDI-002/plan.md#确认记录) · [联合验收及回执](../../../../../tasks/DIANDI-002/verification.json)

| 场景 | 结果及观察 |
| --- | --- |
| AC-RECORD-INTEGRATION-001 | 通过。真实 RecordService 的原回执及同版本记录可回读。实际 router 无反馈会话或 turn，FakeVendor 无请求。 |
| AC-RECORD-INTEGRATION-002 | 通过。在初次 POST 前独立读取正式回执。并发和精确重试仅派发一次，收到 202 后丢响应，经 GET 对账找回原 turn，服务退出后从 MySQL 读取 `completed/end_turn` 和原最终 item。独立不可重试错误得到 failed turn，原正式回执和记录可查。 |

`pnpm run test:diandi-002` 在独占 MySQL 8.0.46、Redis 8.10.3 和 PostgreSQL 17.12 上通过。新用例覆盖 AC01–AC03，共一个纵向用例；依赖本地合成签发和回环 FakeVendor。 `pnpm run typecheck`、SDK 参考 5 项、现有实际 router/runner 纵向 3 项均通过。

测试先行时，RecordService 用例因编排模块未实现退出 1。第一次真实执行已保存原 turn 和最终 item，但产品侧按错误的 `nextCursor` 契约读取 items 后等待超时。修正为按实际仅含 `data` 的 items 结构读取，并对限量结果保留待核。之后通过新测试及上述回归。

本地切片覆盖确定性模型行为和持久回读。跨仓 CI 与 Chat H5 后续接入。 [复跑条件](../../../../../tasks/DIANDI-002/plan.md#复跑)

## Chat H5 后续切片

AC-RECORD-INTEGRATION-003 至 005 通过。启用保护的产品配置，从实际 H5 代理提交、查回和精确重放。仅保存时 Agent 无会话和模型请求。成功及错误各一次反馈调用，MySQL 冷读原终态。浏览器脚本 4 项验证刷新只读、原请求重试及保存和反馈状态分开。隔离 Chrome 在 390 CSS 像素移动视口和桌面视口验证表单、已保存与反馈失败的渲染，并验证刷新恢复。 [本机启用](../../docs/operations/chat-h5.md#点滴记录本机合成账号)

## 人工验收及收尾基线

2026-11-30，需求方亲自在本机 Chat H5 用合成账号和 FakeVendor 验证仅保存、按需反馈和刷新恢复，确认通过。试用服务和专用中间件随后停止。收尾已刷新 `origin/main` 至 `771c0b8f1ad329e6b98e504bf87f478ec33b6b9e`，提交前 HEAD 与目标相同，开发内容沿原工作树提交。GitHub CI 的实际结果及所用候选在 Mono 交付记录中登记。

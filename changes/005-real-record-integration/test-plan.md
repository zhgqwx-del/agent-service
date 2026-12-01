# Agent 纵向联调验收计划

- AC-RECORD-INTEGRATION-001 对应 Mono AC01。检查真实 RecordService 回执读回，核对 Agent HTTP/持久状态与 FakeVendor 调用增量。
- AC-RECORD-INTEGRATION-002 对应 Mono AC02。派发前以独立 HTTP GET 见证正式回执，校验 turn 和持久最终 item，复测精确重试及 FakeVendor 错误。成功记录作为 Mono AC03 的事件追踪对象。
- 联合命令使用隔离 MySQL 8、Redis 命名空间、回环服务及两仓工作树。仓内复跑 `pnpm run typecheck` 和 `pnpm run test:record-assistant-reference-mysql`。 [环境与证据](../../../../../tasks/DIANDI-002/plan.md#首个实施切片)

## Chat H5

`pnpm run test:diandi-002` 覆盖浏览器脚本 4 项及真实服务纵向 2 项，映射 Mono AC01–AC06。只读刷新和明确重试由实际浏览器脚本断言，真实 H5 代理另经可信产品路由核对正式回执和原反馈绑定。

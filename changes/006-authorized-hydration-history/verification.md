# 授权历史饮水反馈验收记录

需求方于 2026-12-09 确认方案。候选使用 `codex/diandi-003` 分支，基线为 `80f5bf0`。验收绑定实际两仓工作树内容。最新结果与完整命令回执见 [Mono DIANDI-003 验收](../../../../../tasks/DIANDI-003/verification.json)。

- 原 `test:diandi-002` 在主线组合上通过，覆盖 4 项 H5 测试和 2 项真实服务纵向测试。
- `apps/agent-runner/test/diandi-history.test.ts` 先观察适配器缺失，再验证经过签名的主体绑定、证据哈希和实际请求目标。
- `test:diandi-003` 通过真实 router/runner、MySQL 和 Redis，以及同工单下的 RecordService、Memory 和 FakeVendor，覆盖联合 AC01 至 AC04。
- 用户数据导出测试覆盖持久化的来源保护标记。已启用的本机历史反馈走专用使用范围，允许回环模型目标、单 turn 和无工具执行。

本机验收使用合成账号、合成饮水数据和确定性供应端。生产配置、真实模型质量及 D3 副本清理属于后续阶段。

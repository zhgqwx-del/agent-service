# 授权历史饮水反馈验收计划

| 场景 | 验证 | 入口 |
| --- | --- | --- |
| AC-HYDRATION-HISTORY-001 | 双库确认的正式饮水和授权历史证据进入实际 FakeVendor 请求 | `pnpm run test:diandi-003` |
| AC-HYDRATION-HISTORY-002 | 两个账号、签名和版本绑定、其他账号隔离 | `pnpm run test:diandi-003` 及适配器单元 |
| AC-HYDRATION-HISTORY-003 | 模型派发前及结果交付前失效，复核旧输出的读取保护 | `pnpm run test:diandi-003` 及适配器单元 |
| AC-HYDRATION-HISTORY-004 | Memory 停止，真实保存及恢复补投，零模型调用 | `pnpm run test:diandi-003` |

适配器单元用 `pnpm exec vitest run apps/agent-runner/test/diandi-history.test.ts`。旧纵向回归用 `pnpm run test:diandi-002`。联合测试使用隔离 MySQL 8、Redis、PostgreSQL 17 和 FakeVendor。

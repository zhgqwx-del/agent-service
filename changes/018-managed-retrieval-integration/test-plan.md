# 受管检索代 Agent 联验验收计划

| 场景 | 入口 | 观察 |
| --- | --- | --- |
| AC-RETRIEVAL-INTEGRATION-001 | DIANDI-009 + `DIANDI_FIXTURE_RETRIEVAL_INDEX=1` | 饮水 H5 保存、拒答、删除撤权及原始准备响应的同代标记 |
| AC-RETRIEVAL-INTEGRATION-002 | DIANDI-010 + `DIANDI_FIXTURE_RETRIEVAL_INDEX=1` | 体重更正、精确版本回顾、撤权及复启后的同代标记 |
| AC-RETRIEVAL-INTEGRATION-003 | DIANDI-015 独立冷恢复夹具 | 真实 PostgreSQL 快照还原、追平后开放读取、旧版不可取证 |

从 Agent 仓根目录，在隔离的本机 MySQL、Redis、PostgreSQL 与 FakeVendor 环境中分别执行。

```sh
DIANDI_FIXTURE_RETRIEVAL_INDEX=1 AGENT_SERVICE_DIANDI_009=1 \
  node scripts/run-required-integration-suite.mjs apps/agent-runner/test/record-assistant-reference.mysql.test.ts
DIANDI_FIXTURE_RETRIEVAL_INDEX=1 AGENT_SERVICE_DIANDI_010=1 \
  node scripts/run-required-integration-suite.mjs apps/agent-runner/test/record-assistant-reference.mysql.test.ts
AGENT_SERVICE_DIANDI_015=1 \
  node scripts/run-required-integration-suite.mjs apps/agent-runner/test/record-assistant-reference.mysql.test.ts
```

受管联验以实际 Memory 准备结果和紧随其后的 Agent 证据消费作为观察依据。独立恢复以自身的物理快照及 checkpoint 证明验收。 [跨仓计划](../../../../../tasks/DIANDI-016/plan.md)

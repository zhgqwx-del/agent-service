# 受管检索代 Agent 联验规范

### REQ-RETRIEVAL-INTEGRATION-001

启用联验开关 `DIANDI_FIXTURE_RETRIEVAL_INDEX=1` 后，Memory 子进程在离线建代完成后启动。Agent 经过真实 RecordService 和 Memory 进行准备与证据校验。测试代理检查成功的 `POST /v1/context:prepare` 原始响应，至少观察到一次成功准备，且所有成功准备均报告同一 `coverage.index_generation`。

### REQ-RETRIEVAL-INTEGRATION-002

饮水 H5 继续验证保存、可答性控制及删除撤权。体重回顾沿用正式记录回执和指定来源版本。原生聊天的 DIANDI-015 PostgreSQL 单库物理恢复走既有独立夹具。

## 验收场景

### AC-RETRIEVAL-INTEGRATION-001

关联 [REQ-RETRIEVAL-INTEGRATION-001](#req-retrieval-integration-001) 和 [REQ-RETRIEVAL-INTEGRATION-002](#req-retrieval-integration-002)。使用真实饮水 H5 流程，检查受管代内的正常反馈、缺证拒答、旧反馈失效，以及同一代的实际准备回执。

### AC-RETRIEVAL-INTEGRATION-002

关联 [REQ-RETRIEVAL-INTEGRATION-001](#req-retrieval-integration-001) 和 [REQ-RETRIEVAL-INTEGRATION-002](#req-retrieval-integration-002)。保存并更正正式体重后，回顾指定的证据版本，检查重新启动 Memory 后的同代回执、越权隔离与撤权。

### AC-RETRIEVAL-INTEGRATION-003

关联 [REQ-RETRIEVAL-INTEGRATION-002](#req-retrieval-integration-002)。以同一候选版本独立跑 DIANDI-015，验证 PostgreSQL 回滚后追平前读门禁以及生效的更正与生命周期控制。 [跨仓验收](../../../../../tasks/DIANDI-016/task.md)

# 真实 RecordService 的 Agent 纵向联调规范

### REQ-RECORD-INTEGRATION-001

真实 Agent router/runner 为明确请求反馈的正式记录提供一次可回读的执行，能够依原 session、turn 和持久最终 item 对账。仅保存分支的 Agent 和模型调用计数均为零。

### AC-RECORD-INTEGRATION-001

关联 [REQ-RECORD-INTEGRATION-001](#req-record-integration-001)，对应 Mono AC01。

合成本人用真实 RecordService 仅保存已确认的 300 mL 饮水记录。按原身份查回回执和记录，纵向夹具观测到新增 Agent session、turn、主模型请求及摘要模型请求均为零。

### AC-RECORD-INTEGRATION-002

关联 [REQ-RECORD-INTEGRATION-001](#req-record-integration-001)，对应 Mono AC02，成功分支的记录用于 AC03。

合成本人明确请求反馈。首次 turn POST 前独立查回真实 committed 回执，最终从相同 turn 读回 `completed/end_turn` 和持久最终 item。精确重试复用绑定及原结果。另用独立操作模拟厂商不可重试失败，读回原正式回执与原记录，精确重试沿用原反馈失败结果。

### REQ-RECORD-INTEGRATION-002

启用本机点滴记录代理后，Chat H5 提供本人饮水的保存和反馈状态，按原操作号回读及人工精确重试。代理持有合成身份凭据。

### AC-RECORD-INTEGRATION-003

关联 [REQ-RECORD-INTEGRATION-002](#req-record-integration-002)，对应 Mono AC04。仅保存和刷新状态来自正式回执，Agent 执行和模型零调用，凭据留在代理。

### AC-RECORD-INTEGRATION-004

关联 [REQ-RECORD-INTEGRATION-002](#req-record-integration-002)，对应 Mono AC05。明确勾选时显示原反馈结果或失败。失败后的记录仍已保存。

### AC-RECORD-INTEGRATION-005

关联 [REQ-RECORD-INTEGRATION-002](#req-record-integration-002)，对应 Mono AC06。首次响应丢失，刷新仅 GET，用户主动重试使用原操作键和完整请求。

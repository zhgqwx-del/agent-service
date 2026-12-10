# 本机历史回答端到端评测规范

## REQ-AGT-HISTORY-001

用真实 H5、RecordService、Agent 和 Memory 验证同一授权来源的发生时间与饮水量两种问项。FakeVendor 观察实际结构化消息，合成请求供本机模型评测复放。

## AC-AGT-HISTORY-001

关联 [REQ-AGT-HISTORY-001](#req-agt-history-001)。

- **Given** 同一授权饮水历史和两条明确问题。
- **When** 经真实 H5 发送问题并检查受保护证据，随后回归删除和撤权。
- **Then** 相同来源呈现不同问项，原问题不上模型，失效后旧反馈不可读。

# 本机历史回答端到端评测

需求负责人为点滴需求方。范围见 [DIANDI-008](../../../../../tasks/DIANDI-008/task.md)。

分支为 `codex/diandi-008`，基线为 DIANDI-007 本地提交 `4ffcd00d2f0134cf0774351204f3e929545181f1`，合入目标沿用 `origin/main`。

用真实 H5、RecordService、Agent 和 Memory 验证同一授权来源的发生时间与饮水量两种问项。FakeVendor 观察实际结构化消息，合成请求供本机模型评测复放。

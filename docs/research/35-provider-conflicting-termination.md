# 35 同一模型响应的第二个结束原因可以改变工具执行决定

**合成 SSE 已复现，尚未修复。** 唯一调用的参数完整，先收到 `length` 或 `content_filter` 时工具不执行。后面再来一个空增量，结束原因改为 `tool_calls`，同一个工具就会执行。交换帧序也会改变结果。[设计 15 §3](../design/15-tool-execution-consistency.md#provider-boundary) · [实施 TODO](../PROGRESS.md#tool-history-follow-up)

2026-12-29（本机 PST）整体复核，`main / 1cc0ca4` 加当时工作树。普通 SessionHost、PiEngine、ProviderService、内存 Store 和本地 echo，Pi 0.87.0 的 OpenAI Chat Completions 适配器。由内存 fetch 返回合成流，未访问真实厂商、数据库或外部工具。以下为当次观察，尚无自动回归。

## 1. 固定参数，只改变结束帧

参照[合成流结构](../../packages/core/test/host-provider-admission.test.ts#L31)和[工具入口计数](../../packages/core/test/host-provider-admission.test.ts#L93)。首帧的 `choice.index` 和 `tool_calls[0].index` 都为 0，工具 ID 为 `c1`，调用 echo，参数原串为 `{"value":"A"}`。其后每个结束帧都带同一候选的空 `delta`，不再发送工具名、ID 或任何参数，最后发送 `[DONE]`。若有下一步则只返回结束文本。每组使用独立会话。

| 先后收到的结束原因 | 本地 echo 实际执行 |
| --- | --- |
| `tool_calls` | A 一次 |
| `length` | 0 次 |
| `content_filter` | 0 次 |
| `length` → `tool_calls` | **A 一次** |
| `content_filter` → `tool_calls` | **A 一次** |
| `tool_calls` → `content_filter` | 0 次 |

另两组保留正常的 `tool_calls` 结束，分别只改结束帧的响应 `id`、`model`，都执行了 A。这里的 `id` 指整条响应的标识，与工具 ID 无关。模型别名和版本化模型名应按各协议核对，本观察不能证明实际厂商串流或模型切换。

## 2. 为什么最终消息不足以裁决

与[研究 28](28-provider-tool-argument-integrity.md)的截断参数或终止后追加工具内容不同，本例在冲突处没有新内容，校验最终 JSON 和调用列表都会通过。

- [项目适配器](../../packages/providers/src/service.ts#L1071)使用的 `@earendil-works/pi-ai@0.87.0/dist/api/openai-completions.js` 第 155–160、353–381 行以请求所选模型初始化消息，只保留先取得的响应 ID 和首次不同的响应模型。每次遇到非空结束原因都会重新设置结束状态。第 469–488 行依据最终状态收尾。
- [引擎取得最终消息](../../packages/core/src/engine/pi.ts#L149)后，[步骤转换](../../packages/core/src/engine/pi.ts#L614)只提供一个结束原因。此时即使[写入调用意图](../../packages/core/src/session/host.ts#L3594)前严格复核 ID 和参数，也无法恢复被覆盖的结束帧。

## 3. P0-0 应固定的判定与回归

按[设计 15 §3.2](../design/15-tool-execution-consistency.md#transport-evidence)分别验证结束状态、执行和用量。

1. **AC-15-11。** 每种协议明确响应 ID、模型别名、候选、允许结束、可省字段和尾帧。首次合法结束后封闭该候选，禁止重新打开。允许重复终止时，须能证明同一响应、同一候选和相同决定，重复出现无新增效果。非法覆盖两个方向都拒绝。空增量、纯用量尾帧、合法别名各有独立对照。身份中途改变且无法证明等价时拒绝拼接。
2. **AC-15-01、09。** 在适配器丢失分片证据前完成有界校验。整批冲突时新增工具意图、准入、审批、执行、工具观察外发和子任务均为 0。另测一个同批合法调用，确认不会提前执行。先前展示的分片不授予执行权限。
3. **AC-15-15。** 独立核对[用量证据](36-provider-usage-frame-integrity.md)。保留本次已派发事实，可证用量只结一次，未知成本不补零，不用下一候选重试。协议拒绝不自动取得 0053 上游失败来源资格。

P0-1 在原始流与最终助手消息两端复验，P0-2 加入持久调用和审批观察，P0-6 在同一候选联验。仅保留受限错误分类和必要计数，原始帧示例限公开合成数据。其他适配器、真实网络及厂商行为待独立验证。

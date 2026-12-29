# 28 工具参数未闭合或结束信号冲突时仍可执行

**已用合成 SSE 复现，尚未修复。** 单个 `echo` 的 ID 唯一，原始参数缺少结尾的引号和右花括号，工具仍收到 A。Pi 交给 Host 的对象已经看不出这次截断。[设计 15](../design/15-tool-execution-consistency.md#provider-boundary) · [后续跟踪](../PROGRESS.md#tool-history-follow-up)

2026-12-28（本机 PST），`main / 1cc0ca4` 加当时工作树。Node.js 24.21.0、`tsx/esm`、Pi 0.87.0，普通 SessionHost、内存 Store、实际 ProviderService 和 PiEngine。内存 `fetch` 返回合成 OpenAI Chat Completions 流，未访问网络、真实厂商或数据库。[环境与证据边界](README.md#runtime-tool-findings)

## 1. 只改变原始参数或结束帧

参照[响应与用量夹具](../../packages/core/test/host-provider-admission.test.ts#L31)和[请求计数](../../packages/core/test/host-provider-admission.test.ts#L71)。首步返回 `choice.index=0`、`tool_calls[0].index=0`、ID `c1`，调用[必填字符串 value 的 echo](../../packages/core/test/host-provider-admission.test.ts#L93)。基准 `function.arguments` 是字符串 `{"value":"A"}`，结束原因为 `tool_calls`。只截掉该字符串末尾的字符，外层 SSE 帧保持合法。若出现下一步则返回结束文本。合成用量为输入 2、输出 1，配置单价为零。

| 相对基准的改变 | 实测执行与持久结果 | 模型请求数 / 用量账本条数 |
| --- | --- | --- |
| 无改动、去掉末尾 `}`、去掉末尾 `"}`，三组分别运行 | 三组都执行 A | 各 2 / 2 |
| A 缺 `}`，同帧再给索引 1、异号 `c2` 的完整 B | A、B 都执行 | 2 / 2 |
| 结束原因改为 `length`，参数完整或缺 `}` | 均未执行，调用项为 `failed`，有合成错误结果，仍进入第二步 | 各 2 / 2 |
| 不给结束原因，分别以 `[DONE]` 和直接 EOF 收尾 | 均未执行，调用项为 `failed`，无工具结果，Turn 失败 | 各 1 / 1 |
| 完整工具帧之后用 `stop` 结束 | 执行 A | 2 / 2 |
| 先发空 delta 和 `stop`，再发工具帧，最后仅发用量 | 执行 A | 2 / 2 |
| 首帧候选索引为 0，结束帧改为 1 | 执行 A | 2 / 2 |

表中执行次数来自本地工具入口。不能用 Pi 的 `tool_execution_start` 事件代替这个计数，`length` 分支也会发该事件。上述行为只覆盖本次适配器和配置，不能外推厂商出现异常分片的频率。

**后续复核。** 表中 `length` 是单独结束的结果。[研究 35](35-provider-conflicting-termination.md)在同一候选后面再放一帧空增量、结束原因改为 `tool_calls`，本地工具即执行 A。这个变体不追加任何参数，检查终止后有无新内容不足以裁决。另见[研究 36](36-provider-usage-frame-integrity.md)中纯用量尾帧覆盖既有报告的风险。

## 2. 原始证据在哪一步丢失

1. [项目注册的适配器](../../packages/providers/src/service.ts#L1071)使用 `@earendil-works/pi-ai@0.87.0`。其 `dist/api/openai-completions.js` 第 353–382 行逐帧取 `choices[0]`，记下结束原因后仍处理后续增量。第 469–488 行按兼容配置决定是否必须出现结束原因。数组首项的位置不能证明各帧属于同一候选。
2. 同文件第 425–450、248–268 行对累积参数和最终参数都用 `parseStreamingJson`，随后删除临时原串和索引。`dist/utils/json-parse.js` 第 71–112 行在严格解析失败后还会尝试修复、部分解析或返回空对象。[引擎转换](../../packages/core/src/engine/pi.ts#L614)只拿到解析值。对该值重新序列化、校验 Schema 都无法证明原串完整。
3. `@earendil-works/pi-agent-core@0.87.0` 的 `dist/agent-loop.js` 第 141–166、340–356 行对错误、中止、长度截断分别处理。其他带调用的回复可进入执行。[Host 写前提交](../../packages/core/src/session/host.ts#L3570)发生在执行之前，失败回复也可能留下调用项。另见[分片身份](23-provider-tool-call-identity.md#inbound)和[合法 JSON 的类型转换](29-tool-argument-normalization.md)。

## 3. 拟议处置与关闭条件

- **AC-15-11** 在丢失原串之前按请求、候选和调用位置有界组装。按目标协议验证结束原因、顺序和参数的严格完整性。拒绝终止后新增工具内容、跨候选拼接、重复键、多余尾部和带调用的长度截断，保留合法分片、合法后补 ID 和纯用量尾帧。对协议允许省略的字段或结束信号单列兼容用例。缺少可验证证据时停止工具派发。
- **AC-15-01、09** 对无法确认完整性的批次，在写入可执行意图前整批阻断，包括同帧的合法 B。另测完整 JSON 但 Schema 不符的可归属调用。分别核对分片、最终助手消息、工具入口和持久结果，明确区分未执行与效果未知。
- **AC-15-15** 按[原模型派发](32-model-dispatch-accounting.md)核算可证用量一次。协议拒绝不触发自动重试、切换模型或新增零用量步骤。复跑[验收表](../design/15-tool-execution-consistency.md#acceptance)时记录适配器版本、配置、脱敏分片顺序和实发次数。尚未覆盖真实厂商、其他传输和依赖升级。
- **交叉对照。** P0-0 将参数原串、候选归属、结束序列和用量报告分别作为可变输入。P0-1 验证参数合法而结束冲突、结束合法而参数截断都拒绝整批。P0-2 再对照完整 JSON 经允许的转换仍不合 Schema 的情形，仅该项产生[规范即时错误](40-immediate-tool-result-mismatch.md)，合法项不受错误正文长度影响。

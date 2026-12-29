# 23 Pi 组装工具调用与重放历史时的 ID 变化

**已用合成 SSE 和内存请求体复现，尚未修复。** 同样两个同号调用，ID 随首个分片到达时只执行了 A，稍后补齐 ID 时执行了 A、B。另有两个原本不同的 ID 在下一轮请求中变成同一个。只查 Host 收到的完整消息，会漏掉前段合并和后段改写。[后续跟踪](../PROGRESS.md#tool-history-follow-up)

2026-12-28（本机 PST），基线为 `main / 1cc0ca4` 加当时工作树。用 Node.js 24.21.0、`tsx/esm`、`@earendil-works/pi-ai` 与 `@earendil-works/pi-agent-core` 0.87.0 做一次性进程内探针。实际运行 `ProviderService`、`PiEngine`、普通 `SessionHost`、内存 Store 和本地 `echo`。注入的 `fetch` 只接收请求体并返回合成的 OpenAI Chat Completions 流。没有网络请求、真实模型或厂商账单，不能推断任何厂商实际返回这些分片的频率。

<a id="inbound"></a>

## 1. 入站分片决定 Host 能看到几个调用

参照[合成响应](../../packages/core/test/host-provider-admission.test.ts#L32)、[内存 fetch](../../packages/core/test/host-provider-admission.test.ts#L75)和[引擎装配](../../packages/core/test/host-provider-admission.test.ts#L106)。保持 `choices[0]` 不变，在 `delta.tool_calls` 中用 `index=0`、`index=1` 分别表示两个 `echo`，各自的首个分片携带工具名和完整参数 A、B。只改变 ID 的值和到达顺序。补 ID 时按原 `index` 发送，不重复参数。以 `finish_reason=tool_calls` 结束工具步，下一步返回文本。记录工具实际执行的参数、调用 ID 和下一次请求体。

| 分片条件 | 实测结果 |
| --- | --- |
| 两个首分片分别带 `c1`、`c2` | A、B 各执行一次，ID 各自保留 |
| 两个首分片都带 `c1` | **只执行 A** |
| 两个首分片都不带 ID，随后按各自的 `index` 分别补 `c1` | **A、B 都执行，ID 都为 `c1`** |
| 两个首分片都不带 ID，直到结束也不补 | 两次调用都执行，ID 均为空字符串 |
| 仅一个调用且缺 ID | 该调用也执行，ID 为空字符串 |

[项目注册的适配器](../../packages/providers/src/service.ts#L1071)使用 `openai-completions`。以下行号对应 `@earendil-works/pi-ai@0.87.0` 的 `dist/api/openai-completions.js`。

- 第 296–341、425–450 行先按分片 `index` 查找调用块，未命中再按 ID 查找。同号首分片可能复用已有块，保留先到的工具名并追加参数。无 ID 时可先按不同 `index` 建两块，再分别补入同一个 ID。未补的 ID 初值为 `""`。
- 第 248–268、469–488 行结束组装时解析参数并清除临时 `streamIndex`。[引擎转换](../../packages/core/src/engine/pi.ts#L614)只把最后的 ID、名称和参数交给 Host。[调用项协议](../../packages/protocol/src/item.ts#L102)只要求 ID 是字符串。即使最终只见一个非空 ID，也不能据此排除早先合并。只执行 A 是本组参数的实测值，其他分片与参数未必产生相同输出。

两块均保留同号后，审批、执行及用量的影响见[研究 22](22-same-step-tool-call-identity.md)。另验多分片时可使用[本地模拟厂商夹具](../../packages/testkit/src/fake-vendor.ts#L209)。它默认将参数切为至多四段，只有第一段带 ID 和名称，需与单段分别记录。

即使只有一个合法 ID，[研究 28](28-provider-tool-argument-integrity.md)仍复现了参数不闭合、跨候选结束或终止后追加工具帧时执行。原串严格可解析后，还要按[研究 29](29-tool-argument-normalization.md)比较校验值、批准值和实际出站参数。

**对照补充。** [研究 35](35-provider-conflicting-termination.md)保持候选位置、工具 ID 和参数不变，只改变响应标识、声明模型或结束原因。应先确认所有分片确属本次响应和选定候选，再在该范围内解释工具位置。两个响应都出现 `index=0` 不能作为续传证据。遇到 `choices=[]` 的[纯用量尾帧](36-provider-usage-frame-integrity.md)，仍核响应归属和报告顺序，不新建候选或重开调用。

<a id="outbound"></a>

## 2. 出站重放可能再次改写已经配好的 ID

在同一会话继续一轮，截取内存 `fetch` 收到的最终 `messages`。按顺序核对每个助手调用的 `tool_calls[].id`、对应 `role=tool` 的 `tool_call_id` 及正文。比较当轮下一步的输入和下一轮从持久历史重建的输入。

| 输入与对照 | 最终请求体实测 |
| --- | --- |
| 同轮使用不同的原始 ID `a\|b`、`a_b` | 当轮仍可区分，下一轮历史中两者都为 **`a_b`** |
| 历史调用为 `a\|b`，本轮再次返回 `a\|b`，继续下一步 | 本轮调用保留 `a\|b`，其实际结果却标为 **`a_b`**，请求还为 `a\|b` 补了一条 **`No result provided`** |
| 普通 ID `c1` | 不会靠此转换自动获得新的唯一 ID |

[历史投影](../../packages/core/src/context/history.ts#L167)重建助手消息时没有填入来源模型，[转成 Pi 消息](../../packages/core/src/engine/pi.ts#L545)时以 `unknown` 补齐。即使用户没有换模型，这段历史也可能进入跨模型转换分支。当轮新回复仍有实际来源。按同版 `@earendil-works/pi-ai` 源码可追踪到以下步骤。

1. `dist/api/openai-completions.js` 第 866–894 行对含竖线的 ID 分段清理后用下划线连接，短 ID `a|b` 因此变成 `a_b`。另一个只在 `model.provider === "openai"` 时截短长 ID 的分支，不能直接套用到[本项目带作用域的名称](../../packages/providers/src/service.ts#L289)。
2. `dist/api/transform-messages.js` 第 44–70、100–115 行在同一请求内按原始 ID 保存转换关系。后续同模型调用沿用原 ID，先前的映射仍在，遇到同号结果时继续使用旧映射。
3. 同文件第 125–149、154–198 行按助手消息检查结果是否齐全，缺项时补 `No result provided`。这个占位文本不能证明工具未执行。最终请求的调用和结果分别由 `dist/api/openai-completions.js` 第 1016–1038、1060–1084 行生成。

此处核对的是发给模型的请求内容，未发现这一步回写原始 Item 的证据。进入适配器前的[历史结果误配](19-tool-result-history-mismatch.md)和出站时的[结果语义](25-tool-result-semantics.md)还需分别验收。

<a id="resolution"></a>

## 3. 拦截边界与关闭条件

按[设计 15 的适配器边界](../design/15-tool-execution-consistency.md#provider-boundary)和[验收表](../design/15-tool-execution-consistency.md#acceptance)核对以下四处，均为待实现或待验证的要求。

| 位置 | 回归与通过条件 |
| --- | --- |
| AC-15-09 入站组装 | 覆盖首分片同号、迟补同号、空号、同一索引改号、分片交错及合法续传。能在不同调用被合并前发现歧义，合法的同一调用分片仍只组装一次。若依赖未提供原始分片身份，须在更早处补证，无法消除歧义时拒绝派发工具 |
| AC-15-11 原始响应 | 在删除分片索引、原串之前核对候选、终止顺序与完整参数。仅凭组装后的对象无法确认原始分片合法。分别验证正常用量尾帧、冲突的内容尾帧和截断 |
| AC-15-01 完整助手消息 | 对已可见的歧义整批拒绝。核对审批、工具执行、调用意图和工具观察外发均为零，保留原请求用量且只结一次。歧义批次遇到截断、未知工具、参数非法、取消或监听器异常时，仍不能触发第二次结算或继续派发 |
| AC-15-09 出站转换 | 以最终请求体逐次验证调用和结果一一对应，覆盖当轮、冷读、切换模型、特殊字符及截短后碰撞。必要时按每次调用成对生成适配器专用 ID。原始记录保持可追溯，合法结果不被补成缺失，真实缺失不借用旧结果 |
| AC-15-09、12 结果正文 | 以[原始校验错误和规范错误长度不同](40-immediate-tool-result-mismatch.md)为对照。核对实际发送的结果身份、状态与正文，包括未进入工具执行器的失败。P0-1 记录转换前后差异，P0-2 接入调用项和规范结果后重验，P0-3 再核冷读 |

建议先核[引擎封装的 `stream.result()`](../../packages/core/src/engine/pi.ts#L149)。它能在保留原始用量后、Pi 分派工具前处理完整消息。需区分本地拒绝与上游失败。Pi 0.87.0 的 `@earendil-works/pi-agent-core/dist/agent-loop.js` 第 141–166、305–331 行先等待最终助手消息回调，再决定是否执行工具。[Host 回调](../../packages/core/src/engine/pi.ts#L356)拿到的是转换后的对象，单改这份副本不能阻止 Pi 继续处理原消息。此前可能已有[实时参数片段](../../packages/core/src/session/host.ts#L3517)，它们不授予执行权限。

关闭时保留同一夹具改动前后的分片顺序、组装结果、实际执行次数、用量及脱敏后的请求配对。按 [AC-15-15](32-model-dispatch-accounting.md)区分原响应被拒与下一请求未派发，不能漏结原请求或为后者补一条空账。依赖升级后复跑，单独注明未覆盖的厂商或传输路径。

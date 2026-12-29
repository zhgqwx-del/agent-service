# 21 轮内插话可能让压缩切开一次工具调用

**已在 Host 显式和自动压缩路径复现，尚未修复。** 2026-12-28（本机 PST），基线为 `main / 1cc0ca4` 加当时工作树。[两种压缩与后续重读](#host-compaction) · [统一修复草案](../design/15-tool-execution-consistency.md#compaction) · [后续跟踪](../PROGRESS.md#tool-history-follow-up)

工具已经返回 A，完整历史能读到 A。若调用和结果之间插入同轮用户消息，压缩规划可能把调用交给摘要、把结果留给后续对话。摘要输入随之出现「结果未知」，保留段也读不到 A。这个样例只有一个调用 ID，独立于[研究 19 的同号误配](19-tool-result-history-mismatch.md)。

<a id="reproduction"></a>

## 1. 七条记录的对照

用 Node.js 和 `tsx/esm`，按[历史测试的数据格式](../../packages/core/test/history.test.ts#L36)构造同一 Session 的七条记录，逐条通过 [`Item.parse`](../../packages/protocol/src/item.ts#L153)。两轮各用独立的 Turn ID，每条 Item 有独立 ID。下表为触发组，状态均为 `completed`。

| seq | Turn | 记录 |
| --- | --- | --- |
| 1、2 | 第一轮 | 用户输入 `"old text ".repeat(2048)`，助手回答 `ok` |
| 3 | 第二轮 | 用户输入 `"new text ".repeat(2048)` |
| 4 | 第二轮第 1 步 | `echo` 调用，已写入非零 `startedAtMs` |
| 5 | 同一步 | 用户插话 `steer`，类型为 `userMessage` |
| 6 | 同一步 | 与第 4 项对应的工具结果 A |
| 7 | 第二轮第 2 步 | 助手回答 `done` |

先用 [`projectItems`](../../packages/core/src/context/history.ts#L68)读完整历史。再调用 [`planCompaction`](../../packages/core/src/context/compact.ts#L84)，只设 `budgetTokens=1024`。对 `plan.summarise` 调用 `projectItemsForPlanning`，检查恢复记录并将消息传给 `renderForSummary`。对 `seq >= keepFromSeq` 的原始尾段调用 `projectItems`。对照组只交换第 5、6 项并重新分配顺序号。

| 顺序 | 完整历史 | 首条保留序号 | 摘要片段的恢复记录与渲染文本 | 保留段 |
| --- | --- | --- | --- | --- |
| 调用 → 插话 → 结果 | A | 5 | 1 条 `TOOL_OUTCOME_UNKNOWN`，文本含未知提示 | 没有工具结果 |
| 调用 → 结果 → 插话 | A | 6 | 无恢复记录，文本含 A | 从插话开始 |

首轮只验证切分和输入文本，未启动 Host、调用模型、生成或提交摘要，也未验证真实请求中这种写入顺序的发生频率。没有证据表明原始 Item 被删除。

## 2. 为什么会切开

[Host 接收插话](../../packages/core/src/session/host.ts#L4009)时仍用当前 Turn 和步骤写 `userMessage`。压缩规划把[每条非首位用户消息](../../packages/core/src/context/compact.ts#L91)都当作可选切点。摘要片段[按调用寻找结果](../../packages/core/src/context/history.ts#L102)，找不到就根据开始标记生成恢复提示。尾段只有结果时，[投影不会单独输出它](../../packages/core/src/context/history.ts#L183)。

[自动压缩](../../packages/core/src/session/host.ts#L2724)和[显式压缩](../../packages/core/src/session/host.ts#L4337)共用这套规划。若[摘要请求](../../packages/core/src/session/host.ts#L4208)成功并[提交水位](../../packages/core/src/session/host.ts#L4275)，后续重读可能继续缺少原配对。现有[压缩测试](../../packages/core/test/compact.test.ts#L15)每轮只有一条用户输入，[插话测试](../../packages/core/test/history.test.ts#L131)把插话放在结果之后。[Host 的工具观察用例](../../packages/core/test/host-tenant-webhooks.test.ts#L143)已安排工具阻塞、插话提交、工具返回的顺序，断言的是观察内容，未继续核压缩切点。

<a id="host-compaction"></a>

### 2.1 深入复核 · Host 会提交什么水位

同日以 [Host 夹具](../../packages/core/test/host-lifecycle-hooks.test.ts#L31)的方式接入真实 SessionHost、Pi Engine、MemorySessionStore 和合成模型流。合成摘要器只记录输入并返回固定的非空摘要和空用量。没有让真实模型生成摘要。共用环境与边界见[调研索引](README.md#runtime-tool-findings)。

1. 第一轮输入 `"old ".repeat(1400)`，回答 `old-ok`。第二轮输入 `"new ".repeat(2200)`，模型请求一次 `echo(A)`，暂停在工具执行内。
2. 调用 [Host.steer](../../packages/core/src/session/host.ts#L3942) 并等待提交，随后放行工具，模型看到 A 后回答 `done`。无插话对照直接放行。
3. 显式组在空闲时调用 `compactSession`。自动组仅在下一轮把合成模型解析出的 `contextWindow` 从 32,000 降至 4,200，使用默认预算比例 0.7、保留比例 0.5 触发自动压缩。检查 [lastCompactionSeq 提交](../../packages/core/src/session/host.ts#L4275)、摘要器输入及后续实际交给 Pi 的消息。

| 组别 | 调用、插话、结果的实际 seq | 首条保留 seq | 摘要输入 | 下一轮工具结果 |
| --- | --- | --- | --- | --- |
| 显式，无插话 | 12、无、15 | 10，第二轮开始 | 仅旧轮 | A |
| 显式，有插话 | 12、14、17 | **14** | **未知提示，无 A** | **无** |
| 自动，有插话 | 12、14、17 | **14** | **未知提示，无 A** | **无** |

序号包含其他事件产生的间隔，与七项简化样例不同。自动组再开一轮仍看不到 A。原始结果项仍在，压缩前的本轮模型请求也含有 A。进入压缩前的整段规划能配对，所以这组 Host 日志没有孤立调用告警。随后[摘要输入单独投影](../../packages/core/src/session/host.ts#L4211)生成未知提示，不能用“没有告警”证明切点安全。

这次只覆盖同进程内存提交及重读。换进程、MySQL、外置结果、连续压缩与已有摘要的影响仍待验证。没有压缩时也可能发生[插话消费顺序偏移](24-steer-consumption-order.md)，需要另一组对照。

**还需单验摘要返回后的处理。** 本节使用固定非空摘要和空用量。[研究 33](33-compaction-output-and-skill-snapshots.md#summary-output)改用实际 PiSummariser 和合成 SSE，看到非空截断摘要推进水位，也看到压缩请求已返回但预算复查失败、用量没有入账。即使选择了完整轮次，还要防止[保留段的 Skill 快照](33-compaction-output-and-skill-snapshots.md#skill-snapshots)被带入摘要项。

<a id="tied-seq-cut"></a>

### 2.2 同一序号跨切点，摘要来源与保留段重叠

2026-12-29（本机 PST）在 `main / 1cc0ca4` 加当时工作树直接调用 [planCompaction](../../packages/core/src/context/compact.ts#L84)。设 `budgetTokens=100`、`minMessages=2`。按 ID 排序依次为 A（seq 1，用户文本 800 个字符）、B（2，`echo` 调用）、C（3，对应结果 `R`）、D（下一轮用户输入 `U`）、E（5，助手回答 `done`）。仅改变 D 的序号。保留段用 [Host 重读条件](../../packages/core/src/session/host.ts#L4294) `seq >= keepFromSeq` 计算。

| D 的 seq | 摘要来源 | keepFromSeq | 由水位重读的范围 |
| ---: | --- | ---: | --- |
| 4 | A、B、C | 4 | D、E |
| 3 | A、B、C | 3 | **C、D、E** |

[按数组位置切分](../../packages/core/src/context/compact.ts#L102)可以把 C 与 D 分开，[单序号水位](../../packages/core/src/session/host.ts#L4284)却表达不了这个边界。第二组按[摘要项字段](../../packages/core/src/session/host.ts#L4264)还会得到 `replacesUpToSeq=2`，与包含 C 的实际摘要来源不符。此例验证了合成历史的规划结果和水位范围，没有向数据库写入该组合，未证明真实模型会看到两份相同正文。

**AC-15-03、08。** 使用单序号水位时，非空两段应满足 `max(摘要来源 seq) < min(保留段 seq)`，另按项 ID 核完整覆盖且互不重叠。交换同组项顺序、跨越[读取窗口](19-tool-result-history-mismatch.md#tied-seq-window)和二次压缩均需验证。找不到满足真实轮次、完整调用组与水位的切点时，派发摘要 0 次，水位不动。若已派发而后续校验失败，另按[研究 38](38-auto-compaction-idempotency.md)查原操作和费用。

<a id="summary-error-flag"></a>

## 3. 独立问题 · 摘要输入丢失错误标记

另用相同的 `echo` 调用和结果正文 A，分别设置成功（`completed`、`isError=false`）与失败（`failed`、`isError=true`）。两份 [`renderForSummary`](../../packages/core/src/context/compact.ts#L129) 输出全文完全相同。投影消息[保留了错误标记](../../packages/core/src/context/history.ts#L110)，文本渲染只写工具名和截短后的内容。即使配对完整，摘要模型也无法仅凭这两份文本区分成败。模型是否会写错摘要尚未验证。

[研究 25](25-tool-result-semantics.md)进一步验证了普通模型请求、整体截短与近期步骤裁剪。建议在有界文本内独立标明调用顺序、结果与错误状态，让同名工具也能逐次对应。保留未开始与结果未知的区别，不把一般错误解释为外部动作未发生。另验单项截短、整体只留尾部和工具正文自带状态字样，避免留下无归属的成功提示。[当前文本测试](../../packages/core/test/compact.test.ts#L120)只覆盖正文与尾部保留。

<a id="resolution"></a>

## 4. 处置候选与关闭条件

对应[设计 15 的 AC-15-07、08、09](../design/15-tool-execution-consistency.md#acceptance)。[摘要可用性与结算](../design/15-tool-execution-consistency.md#summary-settlement)及快照来源另按 AC-15-16、17 验证。

1. 按真实 Turn 边界选择切点，复核调用及其已存在的结果完整落在同一侧。没有安全切点时跳过本次压缩，沿原上下文预算决定是否继续，不推进水位。另核[最多 5000 条](../../packages/core/src/session/host.ts#L4825)的读取边界，区分片段缺项与执行结果未知。
2. 用合成工具与可记录输入的模拟模型验证两种顺序、等待审批时插话、多工具交错、外置结果和真实缺结果。自动、显式压缩及重启后续聊均需检查实际摘要输入、保留段、恢复告警及持久水位。已有结果不得误报未知，真实未知不得补造成功或重跑工具。
3. 单独留存同文成功和失败的渲染对照，核对错误标记、截断和用量。切点与错误标记各自记录修复前后证据和通过范围。已存摘要另核来源及处置范围，不据新代码推定旧摘要已纠正。

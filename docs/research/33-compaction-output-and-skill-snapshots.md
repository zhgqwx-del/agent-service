# 33 摘要截断、用量漏记与 Skill 快照来源

**已在显式压缩路径复现，尚未修复。** 即使切点没有拆开工具调用，截断的摘要也可能推进水位。反过来，摘要已返回却因 Skill 预算被拒时，已发生的请求可能没有用量记录。另有两组样例表明，保留段或未消费插话里的 Skill 正文会进入后续系统消息。三个问题需分别验收。[进度](../PROGRESS.md#tool-history-follow-up) · [设计 15](../design/15-tool-execution-consistency.md#summary-settlement)

2026-12-28（本机 PST），`main / 1cc0ca4` 加当时工作树。Node.js 24.21.0、`tsx/esm`、Pi 0.87.0。按 [Provider 夹具](../../packages/core/test/host-provider-admission.test.ts#L107)运行实际 SessionHost、PiEngine、PiSummariser、ProviderService 和 MemorySessionStore。在内存 fetch 中返回合成 OpenAI Chat SSE，记录每次请求体。上下文窗口 32,000，每次响应报告输入 2、输出 1 个 token，价格设为零。挂载[合成 Skill](../../packages/core/test/host-skills.test.ts#L24) `guide`，正文为 `snapshot-original`。没有访问真实厂商、设备或 MySQL。

<a id="summary-output"></a>

## 1. 截断摘要可以提交，成功返回的用量也可能漏记

每组新建会话。第一轮输入 `"old ".repeat(1400)`，合成模型先调用一次 `skill(guide)`，外部 ID 为 `c1`，再回答 `ok`。第二轮输入 `"new ".repeat(600)`，回答 `next`。空闲时调用 [compactSession](../../packages/core/src/session/host.ts#L4337)。前三组只变更摘要响应。第四组把重复次数分别改为 400、800，连续手动请求压缩两次。

| 摘要响应 | 累计请求数 | 会话累计 token | 用量账本行数 | 压缩结果与首条保留序号 |
| --- | --- | --- | --- | --- |
| 压缩前 | 3 | 9 | 3 | 无水位，`lastSeq=21` |
| 正常结束，正文 `complete` | 4 | 12 | 4 | 成功，15 |
| 长度到限，正文 `incomplete` | 4 | 12 | 4 | **成功，15** |
| 空白正文 | 4 | 12 | 4 | `provider_error`，无水位 |
| 改变两轮长度，摘要两次均正常返回 | 4 → 5 | **9 → 9** | **3 → 3** | 两次均因 Skill 预算被拒，始终无水位，`lastSeq=21` |

- [PiSummariser](../../packages/core/src/engine/pi.ts#L466)对已派发的空白响应保留失败用量，Host 可[提交失败的第 0 步](../../packages/core/src/session/host.ts#L4219)。对于非空的 `length` 响应，返回给 Host 的只有文本和用量，缺少结束原因。[非空检查](../../packages/core/src/session/host.ts#L4216)无法识别截断。
- [显式压缩的规划预算](../../packages/core/src/session/host.ts#L4338)取当前规划文本估算值的一半。摘要返回后，[包含快照时的预算复查](../../packages/core/src/session/host.ts#L4267)可能在成功事务前抛错，此处已离开上面的失败处理。第四组两次请求各报告 3 个 token，合计 6 个没有进入内存账本。第二次由探针显式发起，未证明服务自动重试或厂商实际计费。

**另测首次摘要早于主 Turn 的情况。** [研究 38](38-auto-compaction-idempotency.md#replay)用同一幂等键重送自动压缩失败的启动请求，观察到两次实际摘要派发和两条 step 0 用量。此处第四组则是显式压缩派发后缺账。AC-15-15、16 必须同时核对每个原操作下的实际派发次数和每个派发下的结算次数。两次派发各有一笔账，仍可能违反同键重查约束。重查时复用首次选定的历史和水位身份，不按新历史重新选段并发送。

<a id="skill-snapshots"></a>

## 2. 唯一一次 Skill 调用在保留段时，正文出现两次

沿用第一组的两轮输入和正常摘要，只改变唯一一次 `skill` 调用所在的轮次。压缩后再开一轮，按消息角色检查请求体内的正文，排除只含名称的目录提示。

| 调用位置 | 首条保留序号 | 压缩后下一次请求中的正文 |
| --- | --- | --- |
| 第一轮，在摘要覆盖范围内 | 15 | `system` 一次 |
| 第二轮，在保留段 | 11 | **`system` 和 `tool` 各一次**，生成摘要的请求本身没有这段正文 |

[摘要输入](../../packages/core/src/session/host.ts#L4211)来自规划选中的前缀，[快照收集](../../packages/core/src/session/host.ts#L4177)却遍历整个窗口，还会读取前缀以外的外置 Skill 结果。快照写入[摘要项](../../packages/core/src/session/host.ts#L4261)后，[投影](../../packages/core/src/context/history.ts#L131)在开头以系统消息渲染快照，并继续输出保留段内的工具结果。这个现象不需要[研究 19 的外部 ID 重号](19-tool-result-history-mismatch.md#skill-blob)。

<a id="unconsumed-skill"></a>

## 3. 尚未消费的 Skill 插话也能进入摘要

1. 第一轮设置 `maxSteps=1`，输入 `"old ".repeat(1400)`。在 fetch 收到请求后暂停返回，经 `steer` 提交显式 Skill `guide` 和参数 `test-arg`，再放行响应。首轮以 `completed / max_steps` 结束，唯一请求未携带该正文。
2. 依次发送 `"new ".repeat(300)` 和 `"next ".repeat(300)`，然后显式压缩。两次续聊请求及摘要请求都在 `user` 消息中包含正文和参数。
3. 压缩后续聊，在 `system` 消息中看到正文，没有该参数。[插话持久化](../../packages/core/src/session/host.ts#L4009)早于[交给引擎排队](../../packages/core/src/session/host.ts#L4066)。[用户项投影](../../packages/core/src/context/history.ts#L145)带入调用参数，[摘要快照投影](../../packages/core/src/context/history.ts#L136)只把快照交给[渲染函数](../../packages/core/src/context/assemble.ts#L28)。

这里能确认请求中的来源、位置和次数发生变化。没有证据表明模型执行了指令、发生越权或原始 Item 被改写。普通文本插话的顺序对照见[研究 24](24-steer-consumption-order.md)。

## 4. 拟议关闭条件

对应[设计 15 的 AC-15-16、17](../design/15-tool-execution-consistency.md#acceptance)。另验[切点](21-steer-compaction-boundary.md)、[状态及输入截短](25-tool-result-semantics.md)与[模型派发账务](32-model-dispatch-accounting.md)。

- 对正常、截断、空白、返回后预算拒绝和提交失败分别核对请求、用量、摘要项及水位。不可用摘要不得推进水位，已派发请求逐次结算，缺证时保留未知。提交后丢确认或重读失败只查原决定。
- 按[实际消费](../design/15-tool-execution-consistency.md#steering)和[摘要覆盖范围](../design/15-tool-execution-consistency.md#compaction)追踪快照。未消费项保留原记录，不能自动进入后续模型输入。仅在保留段出现的 Skill 不得提前复制到摘要。同一版本多次使用时，分别核对每次调用的来源、参数及顺序。
- 用自动、显式和连续压缩覆盖内联与 Blob、同版与异版快照、窄预算和重启，逐角色检查最终请求。真实 MySQL、并发接管和跨进程恢复仍待验。
- 将[同 seq 切点](21-steer-compaction-boundary.md#tied-seq-cut)与[取消前后插话](24-steer-consumption-order.md#cancel-admission)分别套用到 Skill。以实际消费的用户项或成功调用项为来源，覆盖范围有重叠、缺口或权限不明时不推进水位。不能靠快照正文去重掩盖来源错误。

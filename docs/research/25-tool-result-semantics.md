# 25 工具结果的错误状态与截短信息在模型输入中丢失

**已复现，尚未修复。** 2026-12-28（本机 PST），`main / 1cc0ca4` 加当时工作树。[环境与证据边界](README.md#runtime-tool-findings) · [设计 15](../design/15-tool-execution-consistency.md#result-semantics) · [修复跟踪](../PROGRESS.md#tool-history-follow-up)

即使只有一个调用、ID 正确、结果完整落库，模型仍可能收到无法区分成功和失败的输入。这里分别检查普通对话请求、摘要文本和预算裁剪。没有观察真实模型如何解释这些输入。

<a id="wire"></a>

## 1. 同样的正文，两个不同的结果

参照[合成 Provider 响应](../../packages/core/test/host-provider-admission.test.ts#L32)，使用真实 SessionHost、MemorySessionStore、Pi Engine 和 ProviderService，在内存 fetch 处截取 OpenAI Chat Completions 请求体。让 `echo` 只返回一段文本 `same`，两组分别指定成功和错误。观察每轮协议转换前后的差异。

| 观察点 | 成功 | 失败 |
| --- | --- | --- |
| [持久化结果项](../../packages/core/src/session/host.ts#L3072) | `completed`，`isError=false` | `failed`，`isError=true` |
| 本轮下一步的工具消息 | `role=tool, tool_call_id=c1, content=same` | 同左 |
| 新 Turn 重新投影后的出站工具消息 | 同上 | 同上 |

[Pi 工具适配器](../../packages/core/src/engine/pi.ts#L518)把错误转换为异常，[历史投影](../../packages/core/src/context/history.ts#L104)仍保留 `isError`。安装的 `@earendil-works/pi-ai@0.87.0` 在 `dist/api/openai-completions.js:1060–1084` 组装工具消息时没有随正文表达这一位。实验比较的是工具消息，不能推广到所有 API、供应商或整份请求字节。

[研究 21 的摘要对照](21-steer-compaction-boundary.md#summary-error-flag)用相同正文 A 分别表示成功和失败，[renderForSummary](../../packages/core/src/context/compact.ts#L129)也得到相同文本。修复普通出站转换和摘要渲染需要分别验收。

还要区分错误的来源。[研究 28](28-provider-tool-argument-integrity.md)中 `length` 产生合成错误，实际工具未执行。外部工具已经发出但回包丢失时，错误正文不能证明动作未发生。两者对[能否换号再做](../design/15-tool-execution-consistency.md#effect-guard)的判断不同。

**补充对照 · 状态相同但正文不同。** [研究 40](40-immediate-tool-result-mismatch.md#immediate-result)用 256 字节持久上限触发即时错误替换。同轮下一步得到 1,191 字符的校验错误，持久项及下一轮得到 85 字符的规范错误。两种错误即使都标为失败，模型实际收到的内容和预算也不同。AC-15-02、09 应先核同一调用在同等可见范围内只使用已提交的规范结果，再核协议或摘要能否表达状态。对照普通执行返回超长、即时失败超长、结果恰在限制内三组，分别记录载荷字节数与请求正文，不能仅检查 `isError`。

<a id="truncation"></a>

## 2. 两个独立的函数级边界

共同输入为一条带 `echo({value:"A"})` 调用的助手消息，以及其成功结果 `"x".repeat(768)`。仅用一个外部 ID，不涉及插话或误配。

| 操作 | 实测行为 | 需要保留的语义 |
| --- | --- | --- |
| 再追加 `"y".repeat(59195)` 的用户文本，使用默认 60,000 字符上限渲染摘要 | 开头从调用参数中间截入，丢掉 `Assistant called`，仍保留 `Result of echo` | 摘要边界需按完整调用组选择，不能给出失去归属的结果 |
| 对前两条消息单独调用 [pruneToolResults](../../packages/core/src/context/history.ts#L221)，预算 50 tokens，默认保护最近 2 步 | 唯一一步的结果被替换为 `[tool output truncated by context pruning: 192 tokens]` | 助手步骤少于保护数量时仍要保护这些步骤，预算不足须显式处理 |

前者源于[整体取末尾](../../packages/core/src/context/compact.ts#L135)。后者在 `assistantIdx.at(-keepRecent)` 不存在时回退到 `out.length`，使保护范围为空。此处只测函数，没有证明普通服务在默认预算下必然触发。

## 3. 修复与关闭条件

1. 按调用生成有界、可区分的结果状态与正文，区分工具返回错误、未开始、效果未知、内容省略。原始正文中的“成功”或“未知”不能覆盖服务端状态，禁止直接拼入不透明 `details`。错误本身也不能证明外部动作没有发生。
2. 核对单项参数 500 字符、结果 1,000 字符、全文 60,000 字符各边界及预算。覆盖并行同名调用、反序返回、图像占位、Blob、水合受限、正文内换行与伪状态。明确何时可以整组省略、何时必须放弃压缩。
3. 按[AC-15-08、09](../design/15-tool-execution-consistency.md#acceptance)在同文成败、真实未知和可证未执行样例上比较 Item、实时及新轮请求、摘要和保留段。保留调用次序与状态，协议转换后重新核算预算。另验既有摘要、跨供应商和持久化失败。入口可扩展[压缩测试](../../packages/core/test/compact.test.ts#L120)与[历史测试](../../packages/core/test/history.test.ts)。
4. 按 AC-15-15、16、19 验证[长工具结果与派发账务](32-model-dispatch-accounting.md)、[摘要输出截断](33-compaction-output-and-skill-snapshots.md)和效果未知后再次请求。预算不足时不得靠删除状态继续发送。摘要不可用时保留原水位、核对已派发用量，后续调用不能仅凭模型读到的错误或摘要获得重做许可。

# 40 即时参数错误的实时结果和持久结果不一致

**已在单次调用、唯一 ID 下复现，尚未修复。** 工具未执行，Host 已把超长错误替换为规范错误。同一 Turn 的下一步请求仍包含原始校验错误，换轮才看到替换后的正文。[设计 15 的规范结果](../design/15-tool-execution-consistency.md#settlement) · [实施跟踪](../PROGRESS.md#tool-history-follow-up)

2026-12-29（本机 PST）复核，`main / 1cc0ca4` 加当时工作树。使用普通 SessionHost、MemorySessionStore、Pi 0.87.0 和 ProviderService。内存 `fetch` 截取最终 OpenAI Chat Completions 请求并返回合成 SSE。没有请求真实厂商或使用 MySQL。

<a id="immediate-result"></a>

## 1. 同一错误在三个位置的正文

1. 参照 [echo 夹具](../../packages/core/test/host-provider-admission.test.ts#L93)挂载要求字符串 `value` 的工具，记录实际进入工具函数的次数。只发一个完整的 `tool_calls` 响应，调用 ID 为 `c1`。参数为合法 JSON 对象，只有 `note`，值为字符 `Y` 重复 1,000 次，缺少 `value`。保持调用名、ID 及终止原因合法，隔离[传输截断](28-provider-tool-argument-integrity.md)。
2. 新会话分别将 `maxDurableToolOutputBytes` 设为 256 和 4,096。第三组改用合法参数，让工具返回 1,500 个字符 `Z`。首轮后续回答 `done`，再在原 Session 启动新 Turn。
3. 逐项取持久 `toolResult.content` 的首段正文和两份实际请求中 `role=tool` 对应的 `content`。下表长度为正文字符数，Host 的[上限判断](../../packages/core/src/session/host.ts#L3078)针对序列化载荷的 UTF-8 字节数。

| 输入及上限 | 实际执行 | 持久结果 | 当轮下一步 | 新 Turn 请求 |
| --- | ---: | --- | --- | --- |
| 参数无效，256 字节 | 0 | 规范错误 85 | **原校验错误 1,191** | 规范错误 85 |
| 参数无效，4,096 字节 | 0 | 原校验错误 1,191 | 原校验错误 1,191 | 原校验错误 1,191 |
| 参数有效，执行结果超长，256 字节 | 1 | 规范错误 85 | 规范错误 85 | 规范错误 85 |

规范错误指 `TOOL_OUTPUT_TOO_LARGE`。小上限用于触发替换，不能据此推断[通常配置](../../packages/core/src/session/host.ts#L500)下的出现频率。换轮为同一进程重读，尚未验证冷启、其他协议或 Blob。没有证据表明工具在校验失败后执行。

## 2. 两条回调的差别

- [正常返回](../../packages/core/src/engine/pi.ts#L292)等待 `afterToolCall`，把 Host 返回的规范正文、状态和详情交回 Pi。普通超长结果因此能在当轮与重读时保持一致。
- 参数无效、工具未知或调用被阻止时，Pi 可直接生成即时结果。该路径经过 [tool_execution_end](../../packages/core/src/engine/pi.ts#L377)，[回调类型](../../packages/core/src/engine/types.ts#L145)只返回 `Promise<void>`。[Host](../../packages/core/src/session/host.ts#L3672)等待写入，却没有将 [persistToolResult](../../packages/core/src/session/host.ts#L3316) 的规范结果交回实时请求构造路径。仅核验持久项数量会漏掉差异。

[研究 29](29-tool-argument-normalization.md)核对可转换参数的实际执行值，[研究 25](25-tool-result-semantics.md#wire)核对同文成败的状态表达。本例要求校验最终失败且执行为零时，模型也只能取得该调用已提交、获准展示的结果。

## 3. 关闭条件

- **P0-0 / P0-1，AC-15-09、11。** 保留三组输入和实际出站断言。严格区分不可辨批次与完整、可归属的单项错误。单项错误不得使合法兄弟调用错配。比较正文、状态、调用引用及预算，检查原始长错误是否残留在工具结果字段中。
- **P0-2，AC-15-02、12。** 正常和即时路径均在构造下一步前取得同一调用的已提交规范结果。不能只改变回调签名。未能确认提交时停止下一次请求并查原决定，不能退回原错误、补造结果或重做工具。覆盖未知工具、审批拒绝、存储替换、同批并行及反序完成。
- **P0-3 / P0-5 / P0-6，AC-15-02、08、09。** 在允许同等可见内容的配置下，核对实时、换轮、重启及摘要两侧的状态和正文。外置结果按原引用水合，受限时须明确省略和原因。另测 Blob 写入或读取失败、双 Store 回滚及确认丢失。以实际工具入口计数判断是否执行。

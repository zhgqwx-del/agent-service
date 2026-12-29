# 38 自动压缩失败后，同一启动幂等键仍会重新派发摘要

**普通 Host 已在内存中复现，尚未修复。** 两次提交相同的启动请求，摘要器收到两次相同的历史。两次都没有接收主 Turn 的用户消息，但各自留下了一笔摘要用量。[设计 15 的前置操作](../design/15-tool-execution-consistency.md#summary-settlement) · [实施跟踪](../PROGRESS.md#tool-history-follow-up)

2026-12-29（本机 PST）复核，`main / 1cc0ca4` 加当时工作树。参照 [Provider 夹具](../../packages/core/test/host-provider-admission.test.ts#L107)，使用实际 SessionHost、PiEngine、PiSummariser、ProviderService 和 MemorySessionStore。内存 `fetch` 返回合成 OpenAI Chat Completions SSE，未请求真实厂商，未使用 MySQL。

<a id="replay"></a>

## 1. 三轮历史与两次相同提交

1. 每组使用独立的普通会话，不挂载 Skill。模型窗口 4,096，最大输出配置 100，沿用 [Host 默认预算与保留比例](../../packages/core/src/session/host.ts#L541)。前三轮输入依次为字符 `q` 重复 3,600、3,600、2,000 次，回答依次为 `ok`、`ok`、字符 `r` 重复 3,000 次。长回答由内存替身直接返回，便于控制下一轮历史长度，合成用量不表示真实分词。均正常结束，先核对只有 3 次模型请求。
2. 同一主体在该会话调用 `beginTurn`，文本为 `last`，`stream=false`，空 metadata，固定一个未用过的合法幂等键。历史触发自动压缩。按[合成流格式](../../packages/core/test/host-provider-admission.test.ts#L31)让摘要以 `stop` 正常结束并报告输入 2、输出 1，但正文仅含一个空格。捕获返回错误，在原范围查幂等收据、用户项和 step 0 用量。
3. 由探针在首次返回后立即再提交一次，保持主体、会话、输入、选项和键不变。对照组分别改为无键、摘要返回 `summary` 且主模型回答 `ok`。比较实际请求中的 `messages`，将摘要请求与主请求分开计数。

| 输入 | 前三轮结束 → 第一次提交后 → 再次提交后，累计请求 | 两次启动的观察 |
| --- | --- | --- |
| 固定键，摘要空白 | 3 → 4 → **5** | 两次均为 `provider_error`，两次摘要消息相同。用户项始终为 3，本键均无收据，step 0 用量行 0 → 1 → 2 |
| 无键，摘要空白 | 3 → 4 → 5 | 两次调用各发一次摘要。相同正文不足以证明是同一用户意图 |
| 固定键，摘要成功 | 3 → 5 → 5 | 首次发摘要和主请求，再提交重放原 Turn，无新增派发 |

两笔用量分别对应两次实际进入模拟传输的摘要。没有观察到同一派发重复入账、服务自行重试或厂商真实收费。[研究 33](33-compaction-output-and-skill-snapshots.md#summary-output)的显式压缩另有生成后预算拒绝导致漏账的样例。

## 2. 为什么初次失败查不到启动收据

[启动查重](../../packages/core/src/session/host.ts#L2483)先查键与原请求摘要。未命中后，[自动压缩](../../packages/core/src/session/host.ts#L2724)发生在[主 Turn 首批写入幂等收据](../../packages/core/src/session/host.ts#L2858)之前。已派发的空白响应经 [PiSummariser](../../packages/core/src/engine/pi.ts#L476)交给 Host。[失败事务](../../packages/core/src/session/host.ts#L4222)给这次摘要另建失败 Turn 和 step 0 用量，未绑定启动键，随后抛错。主 Turn 的首批提交没有机会执行。重送时仅查主 Turn 收据就会再次未命中。

## 3. P0-0 需确定的恢复合同

| 阶段及验收 | 待实现的判据 |
| --- | --- |
| P0-1 · AC-15-15、16 | 第一次可能派发前，按主体、Session、操作类型与稳定原键登记启动操作。分别绑定调用方意图摘要和首次选定的历史范围、水位、版本、来源及预算。重送先按稳定身份查原决定，同键异意图冲突。不能用此时已变化的历史重算原意图。并发同键首发至多一次 |
| P0-5 · AC-15-16 | 自动压缩关联启动操作，显式压缩有独立操作身份。失败组首发只增加 1 次摘要，主请求为 0，水位不动。原键重送、提交丢确认、重启和重读失败只查证，新增摘要、主请求和重复结算均为 0。成功组仍能重放。可能已派发但证据不全时保留待核 |
| P0-6 · AC-15-15、16、19 | 在双 Store 和跨进程接管下，分别核对原操作、摘要派发、结算、水位、主 Turn 受理。普通收据过期前后均验证未决记录不因过期丢失约束。模型派发与[外部业务动作](20-dynamic-tool-late-results.md#effect-retry)各自查证 |

[现行启动协议](../../packages/protocol/src/http.ts#L152)允许省略幂等键。[普通收据](../../packages/sdk/README.md#L117)有有效期。建议无键且需要自动压缩时，先取得调用方可找回的原操作身份，或在派发前放弃压缩并重核完整预算。仍超限则拒绝，不影响无须压缩的普通无键请求。仅在响应中返回一个首次生成的编号无法覆盖首次响应丢失。具体兼容策略待 P0-0 冻结，不能按文本全局去重或把旧代正文随查证结果重新开放。另见[设计 11 的来源检查与窄结算](../design/11-source-context-invalidation.md#execution-settlement)。

# 32 模型派发前的预算拒绝与实际用量入账

**已在内存链路复现，尚未修复。** 同一超长输入，关闭生命周期 Hook 时发出了模型请求，开启内置审计时在派发前被拦下，却多出一条零 token 账本记录及对应计费事实。另一个方向的缺口出现在摘要已返回、应用摘要前预算检查失败时。[设计 15](../design/15-tool-execution-consistency.md#model-dispatch) · [后续跟踪](../PROGRESS.md#tool-history-follow-up)

2026-12-28（本机 PST），`main / 1cc0ca4` 加当时工作树。Node.js 24.21.0、`tsx/esm`、Pi 0.87.0。实际 SessionHost、ProviderService、PiEngine，内存 Store、权限与事件总线，`fetch` 返回合成 OpenAI Chat Completions 流。每次合成响应报告输入 2、输出 1，配置单价为零。没有网络、真实模型或数据库，未验证真实费用。[环境与证据边界](README.md#runtime-tool-findings)

<a id="budget"></a>

## 1. 首次派发与工具返回后的第二步

参照[内存请求计数与 Provider](../../packages/core/test/host-provider-admission.test.ts#L71)和[生命周期配置](../../packages/core/test/host-lifecycle-hooks.test.ts#L68)。普通会话不配 Skill，模型 `contextWindow=4096`。分别关闭生命周期 Hook、启用全阶段内置 `audit`。每组从空历史开始，短输入直接回答，长输入改用 18,000 个 ASCII `x`，长工具结果组保留短输入，让首步 `echo` 返回同样的长文本，再尝试回答。

每格依次为**进入内存 fetch 的次数 / usageLedger 条数 / billingUsageFacts.size**。另按 Turn 和步骤核对账本中的 token 数。

| 输入 | 关闭生命周期 Hook | 启用 audit |
| --- | --- | --- |
| 短输入 | 1 / 1 / 1，完成 | 1 / 1 / 1，完成 |
| 长输入 | 1 / 1 / 1，完成 | **0 / 1 / 1**，失败，步骤 1 多记一条零 token |
| 长工具结果 | 2 / 2 / 2，完成 | **1 / 2 / 2**，失败，步骤 2 多记一条零 token |

按[默认比例](../../packages/core/src/session/host.ts#L541)和[项目估算](../../packages/core/src/context/assemble.ts#L96)，预算为 2,867 tokens，长文本本身估为 4,500。这里比较的是服务内的预算判定。合成响应不执行厂商上下文校验，无法据此判断真实模型是否接受。

## 2. 为什么会多记一条

1. [首轮准备](../../packages/core/src/session/host.ts#L2722)对历史裁剪，普通路径的总量拒绝受 `agent.skills.length` 限制。[逐步准备](../../packages/core/src/session/host.ts#L3341)是条件分支。启用生命周期时[逐步检查系统提示与消息](../../packages/core/src/session/host.ts#L3378)，无生命周期时不一定经过该检查。[备选模型](../../packages/core/src/session/host.ts#L3441)另有校验。
2. [PiEngine](../../packages/core/src/engine/pi.ts#L211)先等待 `sink.prepareModelStep`，随后才绑定本步请求。预算异常发生在绑定前，未经过[请求构造失败标记](../../packages/core/src/engine/pi.ts#L81)。`@earendil-works/pi-agent-core@0.87.0` 的 `dist/agent.js` 第 351–376 行捕获异常并发送携带 `EMPTY_USAGE` 的助手错误消息。
3. [引擎过滤](../../packages/core/src/engine/pi.ts#L345)依赖已知未派发标记。未命中时消息进入[普通 Host 的用量提交](../../packages/core/src/session/host.ts#L3620)，[内存 Store](../../packages/store/src/memory.ts#L29172)同时写账本和计费事实。实测确认的是新增记录，未证明厂商收费或 0053 上游失败采集被触发。

<a id="summary"></a>

## 3. 已派发的摘要也可能漏账

在[研究 33 的显式压缩第四组](33-compaction-output-and-skill-snapshots.md#summary-output)中，两次显式请求都返回非空摘要，每次报告总用量 3 tokens，都在[提交前的 Skill 预算检查](../../packages/core/src/session/host.ts#L4267)被拒。累计请求数从 3 到 4 再到 5，Session 用量始终为 9 tokens，账本始终 3 条，水位始终未设。两次请求由探针分别发起，不能据此推断系统自动重试。

前三组使用另一组历史长度。空白摘要组累计请求 4 次、用量 12 tokens、账本 4 条，水位未推进，走[失败结算](../../packages/core/src/session/host.ts#L4219)。非空 `length` 和正常摘要对照均推进水位到 15。是否可采用摘要与派发后是否有用量需分别判断，详见[摘要结算方案](../design/15-tool-execution-consistency.md#summary-settlement)。

## 4. 拟议处置与关闭条件

- **AC-15-15 预算。** 首步、工具返回、插话、压缩、模型切换与 fallback 各自按最终模型和实际待发内容重算。覆盖 Hook 开关、Skill、工具声明、图片、结果状态标记和输出预留。统一预算规则，允许经授权的内容变化导致不同结果。超限时先按合同安全裁剪，仍超限则拒绝该次派发，保留此前步骤实账。
- **AC-15-15 派发。** 从准备阶段到[进入实际传输](../../packages/providers/src/service.ts#L992)保留每次尝试的独立证据，复用[请求私有状态](../../packages/providers/src/service.ts#L690)和[原始用量快照](../../packages/core/src/engine/pi.ts#L594)。可证未派发时不产生模型用量、计费事实或上游失败来源。已派发按[网关合同](../design/09-provider-gateway.md#未派发与已派发的区分)只结一次，缺证保留未知。不得用零 token、零单价或助手回调次数推断是否派发。
- **AC-15-10、16 联验。** 补测[响应被本地拒绝](28-provider-tool-argument-integrity.md)、[工具监听器异常](22-same-step-tool-call-identity.md#hook-conflict)、候选选择失败、取消、失权及提交回执丢失。对照内存和 MySQL 的实际请求、用量事件、账本、计费事实、会话汇总、子任务预留和摘要水位。按原决定查证，禁止因结算不明重派。上述扩展路径待[独立验收](../design/15-tool-execution-consistency.md#acceptance)。

## 5. 从原启动操作到结算的补充对照

前述三组计数还不足以证明派发和结算逐次一致。2026-12-29 的后续内存复核将故障进一步定位到下列位置。P0-0 按同一原操作、候选和派发身份串起各观察点，表中判定为修复目标。

| 故障位置 | 要排除的误判 | 拟验收条件 |
| --- | --- | --- |
| [38 自动摘要失败后相同启动请求再次到达](38-auto-compaction-idempotency.md) | 每次请求都有一笔账，所以没有重复派发 | P0-1 在主 Turn 创建前绑定原启动操作。P0-5 核同键重查无新请求、无新增 step 0，区分成功、失败与待核 |
| [39 子任务额度已预留后最终检查拒绝](39-subagent-provider-reservation.md) | 供应商账本为空，所以子树也已结清 | P0-1 核有证明的未发终态与准入计数，P0-2 再核父子收尾及失主封存。缺证才保留未知 |
| [41 同一对象串行或并发调用两次](41-provider-request-reuse.md) | 派发标志为真，所以只传输一次 | P0-1 在实际传输入口分别计数，一次派发至多一次发送。不同对象代表同一操作重放时另按原操作裁决 |
| [35 终止帧冲突](35-provider-conflicting-termination.md) | 工具未执行，所以该模型请求未发送 | P0-1 独立保留原派发证据，拒绝本批工具，已发生用量按可信度结算，不重派 |
| [36 用量尾帧覆盖](36-provider-usage-frame-integrity.md) | 一笔账且 SDK 分项相加正确，所以原报告可信 | P0-1 核报告顺序、缺失、原始总量和包含关系。P0-5 同验摘要，无可信估价时保留未知成本 |

已有派发但用量不足时，分别记录可证分量和不能确认的部分。不从失败文字、布尔标志或账本总数推断其他事实。P0-6 联验同一候选的持久状态、重启及跨进程查证。

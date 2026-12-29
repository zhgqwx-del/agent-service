# 20 动态工具的旧回包可能被下一次调用采纳

**普通 Turn 和子任务的进程内回包路由均已复现，尚未修复。** 同一会话复用外部 `toolCallId` 时，前一次的结果 A 可以结束新等待，真正的结果 B 随后被拒绝。第二次调用在内存存储和下一步输入中都得到 A。即使只看同一个 Turn，跨步骤也能触发。[进度与后续核查](../PROGRESS.md#tool-history-follow-up)

记录 2026-12-28（本机 PST）在 `main / 1cc0ca4` 加当时工作树上的一次性探针。前两组使用 Node.js 24.21.0 和 `tsx/esm`。第 3 节另用[换号实验](#effect-retry)检查同一参数能否再次进入等待。本文整理既有结果，未重新运行。

<a id="reproduction"></a>

## 1. 重复回包怎样结束了新等待

第一组只调用内存对象，未通过 SessionHost 或路由。用同一个 [`DynamicToolBridge`](../../packages/core/src/tools/dynamic.ts#L8) 调用 `asTool`，等待期限设为 3 秒。两次 `execute` 的上下文使用同一 Session 和外部调用 ID，但 Turn ID 不同。A 和 B 是两份不同的合成文本结果。等第一次 `execute` 返回后才发起第二次调用。

| 顺序 | 操作 | 实测 |
| --- | --- | --- |
| 1 | 第一轮调用 `execute`，提交 A 并等待完成 | 第一次拿到 A |
| 2 | 第二轮调用 `execute`，建立新等待 | 新调用尚未返回 |
| 3 | 模拟第一轮的 A 重复送达，调用 `resolve` | 返回 `true` |
| 4 | 立即提交本轮的 B，再读取第二次执行结果 | `resolve` 返回 `false`，**第二次拿到 A** |

[执行上下文](../../packages/core/src/tools/types.ts#L3)含有 Turn ID，但 [登记等待项](../../packages/core/src/tools/dynamic.ts#L33)和[消费等待项](../../packages/core/src/tools/dynamic.ts#L55)都只按 Session 和外部调用 ID 匹配。收到第一份匹配的结果时，桥接器清除定时器、删除等待项并完成回调。它无法区分新旧回包。复现不要求两个调用同时执行，也不依赖超时。

<a id="runner-probe"></a>

## 2. 经过 Runner 鉴权和结果提交后会怎样

第二组在同一进程内使用 SessionHost、Pi 0.87.0、`MemorySessionStore` 和 `MemoryEventBus`。用合成 `streamSimple` 产生工具调用并记录下一步输入。通过 Runner 的 Hono `app.request` 提交结果，使用合成身份，经过真实鉴权和路由。未监听端口，未接入网络、Router、MySQL、真实设备或商业模型。

1. 第一次调用提交 A。回包带 `toolCallId` 和文本 `content`。第二次调用复用外部 ID，或改用不同 ID 作对照。子任务由 `task` 工具创建，两个调用位于同一子 Turn 的不同步骤。
2. 等到桥接器确实登记第二个等待项，先重送上次的 A，再提交本次的 B。同步点来自进程内观察，客户端无法直接读取。仅凭开始事件可能过早，见[研究 26](26-dynamic-tool-wait-lifecycle.md#readiness)。
3. 记录两次响应码，按调用顺序分别读取存储中的 `toolResult` 和 Pi 下一步收到的工具结果。子任务只看对应子会话。

| 第二次等待建立后的操作 | 重送 A | 提交 B | 存储中的两次结果 | 下一步输入 |
| --- | --- | --- | --- | --- |
| 普通，同一 Session 跨 Turn 同号 | 202 | 404 | **A、A** | **A、A** |
| 普通，同一 Turn 跨步骤同号 | 202 | 404 | **A、A** | **A、A** |
| 普通，同号，A 的路径使用不存在的 Turn ID | 202 | 404 | **A、A** | **A、A** |
| 普通，同号，A 的请求体附旧 `callItemId` | 202 | 404 | **A、A** | **A、A** |
| 普通，外部 ID 不同 | 404 | 202 | A、B | A、B |
| 普通，改由另一用户重送 A | 404 | 202 | A、B | A、B |
| 子任务，同一子 Turn 跨步骤同号 | 200 | 404 | **A、A** | **A、A** |
| 子任务，外部 ID 不同 | 404 | 200 | A、B | A、B |

同号组的根 Turn 和子任务状态均为 `completed`。另用普通入口代答子任务、提交错误的任务 ID，各得 404。子任务请求带额外字段得 400。观察到的问题发生在已获准的同一会话内，未证明能跨用户或跨任务提交。

**为什么不同入口都会命中。**

- [普通路由](../../apps/agent-runner/src/app.ts#L1517)没有把路径的 `turnId` 传给 [Host](../../packages/core/src/session/host.ts#L4114)。[普通请求](../../packages/protocol/src/session.ts#L126)未声明 `callItemId`，[解析](../../apps/agent-runner/src/app.ts#L324)后仅把外部 ID、内容和错误标记用于回包。客户端单独增加字段无法改变匹配。
- [子任务路由](../../apps/agent-runner/src/subagent-routes.ts#L102)按[严格结构](../../packages/protocol/src/subagent-http.ts#L17)收包。[Host](../../packages/core/src/session/host.ts#L1010)核根与子 Turn、任务归属、写权代次和租约，再核当前动态调用状态。但[提交给桥接器](../../packages/core/src/session/host.ts#L1028)时仍用子会话和外部 ID，分不开同一子 Turn 的两次同号调用。

路由受理后，[Host 另行提交工具结果](../../packages/core/src/session/host.ts#L3255)。这里直接看到了第二个结果被记为 A。[研究 19](19-tool-result-history-mismatch.md)讨论的是随后读取历史时发生的误配。两处需独立修复。上述结果不证明客户端实际执行了几次工具。

<a id="effect-retry"></a>

## 3. 换了调用 ID，同一参数还能进入第二次等待

第三组使用 Node.js 24、`tsx/esm`、SessionHost、内存存储与会话写权、MemoryEventBus 和 PiEngine（Pi 0.87.0）。在 `approvalPolicy=never` 下，脚本化 `streamSimple` 先请求 `client_echo`，调用 ID 为 `c1`，参数为 `{"value":"same"}`。下一步脚本主动用 `c2` 请求同一工具和参数。直接操作 Host，未使用 HTTP、网络、外部数据库、真实设备或商业模型。

| 第一次等待怎样结束 | 第二次请求的实测结果 |
| --- | --- |
| 不回传结果，等 100 毫秒的工具期限到达 | `c2` 进入等待，回传 `success` 后 Turn 为 `completed` |
| 主动回传 `isError=true`，文本为 `uncertain` | `c2` 同样进入等待，回传 `success` 后 Turn 为 `completed` |

两组都没有重送旧包。对照[桥接器的超时](../../packages/core/src/tools/dynamic.ts#L34)和[客户端报错](../../packages/core/src/tools/dynamic.ts#L55)，[Pi 适配器](../../packages/core/src/engine/pi.ts#L518)将错误交给引擎。[Host](../../packages/core/src/session/host.ts#L3262)可记录失败，[步骤结束判断](../../packages/core/src/session/host.ts#L3674)在仍有预算且未关闭时允许继续。100 毫秒只用于控制实验，通常还受 Turn 期限约束。

**实测只证明有第二次等待。** 第二次请求来自脚本，未证明平台自动重试、真实模型会重试、两次属于同一业务意图或外部动作执行了两次。错误文本不能证明外部动作尚未发生，相同参数也可能是用户再次明确要求的动作。应分别验证调用项唯一性和[业务效果未知时的处置](../design/15-tool-execution-consistency.md#effect-guard)。

<a id="operation-retention"></a>

### 3.1 普通请求收据过期，原动作可能仍未查清

**静态复核，待验。** [SDK 合同](../../packages/sdk/README.md#L117)允许 Turn 收据过期后将原键视为新请求。[忙时折入](../../packages/core/src/session/host.ts#L2508)也有独立于外部动作的收据有效期。即使这个入口可以受理新 Turn，原动作已经领取或可能执行的事实仍需保留。延长一次 Turn 的有效期无法覆盖跨会话与跨 Run 的查证。

AC-15-19 以可计数的模拟执行端领取一次后断连。按服务端配置的到期点，分别在到期前、刚到期、清理普通收据及重启后重送。保持权威动作键和摘要不变，分别换调用号、父任务、Session 与 Run。每次按当前主体重新鉴权，记录普通请求是否受理、动作是否获准、领取和真实执行次数。

- 同一授权域的同一未决动作只能查证，新增执行为零。同键异摘要拒绝，迟到证明只归原动作。普通请求键过期、查询权失效或无法取得原收据均不授予重做许可。
- 无可靠动作身份时，暂停原执行链内相关自动派发。无法判断是否为新意图时提示旧效果未知并要求独立确认。保留同参数但独立获准的新动作对照，避免跨主体按参数全局去重。
- 在数据保留期限内分开验证普通收据清理和未决动作处置。原证据按生命周期要求已不可用时不得推定成功或未发送，不以永久保留正文解决问题。P0-2 先测普通工具与 MCP，P0-4 补动态领取，连接器另按[业务收据](../design/14-a-connector-contracts.md#receipts)联验。

<a id="resolution"></a>

## 4. 处置与兼容建议

按[设计 15 的动态等待](../design/15-tool-execution-consistency.md#dynamic-waits)评审。客户端随结果交回服务端生成的调用项 ID，服务端复核主体、会话、Turn、实际项、外部 ID、状态和写权。子任务另核根会话、任务与子 Turn。标识只用于匹配。只校验 Turn 仍挡不住同轮跨步骤的旧包。

**旧端兼容。** 新端要能识别旧 Runner 不支持精确回包，禁止失败后退回模糊匹配。设计 15 首版建议新节点在动态工具声明阶段检查版本，不能安全支持时提前拒绝并提示升级。过渡期已建立的旧等待只能在原隔离路径处理，且须由完整调用记录证明旧请求唯一归属。当前只有一个等待项不足以消歧。联动评审[普通接口](../../scripts/api-contract.ts#L905)、[子任务接口](../../scripts/api-contract.ts#L368)和 [SDK](../../packages/sdk/src/generated/schema.ts#L7984)。[Router](../../apps/agent-router/src/app.ts#L2123)在网络异常时不会仅凭幂等键重发这两类 POST，但 [409 指向已登记 Owner](../../apps/agent-router/src/app.ts#L2153) 时可换目标再转发一次。这些均待集成验证。托管设备另按[设计 14-B](../design/14-b-device-calendar.md#result)验收。

启动请求也可能静默丢弃新字段，见[研究 31 的版本检查](31-dynamic-tool-declaration-authority.md#version)。只升级回包格式仍会留下旧端发起动态调用的路径。

## 5. 回归与关闭条件

| 待验场景 | 通过条件 |
| --- | --- |
| 上述顺序、跨步骤重号、同时提交重复包、换 Session 的同号对照 | 旧包不结束新等待。合法的 B 只被当前调用采纳一次。分别核回包判定、等待结果、工具项及模型输入 |
| 普通 HTTP 路由、旧客户端、错误 Turn、其他用户、换 Owner、取消与超时 | 错误归属或已失效的响应不改变当前项。合法请求仍可完成。没有遗留回调，旧清理不影响新等待 |
| 子任务同轮跨步骤、不同任务同号、错误根或子会话、失权与迟到 | 保持[现有隔离用例](../../apps/agent-runner/test/fixtures/subagents-vertical.ts#L264)的拒绝与成功条件。每次只允许原任务对应的调用项收到结果，普通路径无法代答 |
| AC-15-19 换号、换 Turn、子任务失败后父任务再请求同一业务动作 | 用可计数的执行端区分确定未派发、已完成和效果未知。未知时按原操作查证，换号不能获得重做许可。对照普通已知错误和独立获准的新意图，不按参数相等合并 |

按[设计 15 验收](../design/15-tool-execution-consistency.md#acceptance)的 AC-15-05、AC-15-10 和 AC-15-19 留下修复前后对照。补齐真实 HTTP、Router 换 Owner、新旧 SDK 与 Runner 组合、存储提交后丢回包及重启证据。分别核对受理、有效采纳、下一步内容和实际执行次数，不能用 Turn 完成代替。另验[同一步重号](22-same-step-tool-call-identity.md)、[插话与压缩](21-steer-compaction-boundary.md)、[摘要错误标记](21-steer-compaction-boundary.md#summary-error-flag)及[等待清理](26-dynamic-tool-wait-lifecycle.md#acceptance)。

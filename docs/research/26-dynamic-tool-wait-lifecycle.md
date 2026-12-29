# 26 动态工具何时可以接收结果，何时停止等待

**调用项已有开始时间，提交结果仍可能得到 404。** 中断请求开始关闭 Turn 后，回包又可能被采纳。[研究 20](20-dynamic-tool-late-results.md#runner-probe)检查回包属于哪次调用。这里检查调用归属正确时，等待何时成立、何时失效。

记录 2026-12-28（本机 PST）在 `main / 1cc0ca4` 加当时工作树上的一次性探针。使用 Node.js 24.21.0、`tsx/esm`。第 1、3 节在同一进程内使用 SessionHost、Pi 0.87.0、`MemorySessionStore`、`MemoryEventBus` 和合成 `streamSimple`。回包走 Runner 的 Hono `app.request` 及鉴权，使用合成身份。第 2 节只调用桥接器。未监听端口，未使用网络、Router、MySQL、真实设备或商业模型。本文整理原结果，未重新运行。[后续跟踪](../PROGRESS.md#tool-history-follow-up)

<a id="readiness"></a>

## 1. A 已获批，B 还在等审批

普通 Turn 使用 `untrusted` 审批策略。让同一条助手消息请求两次 `client_echo`，外部调用 ID 不同，分别记为 A、B。逐项批准，不授予会话免批。直接观察桥接器的 `pending` 数量来控制回包时点。

| 同一批次的时点 | 实测等待数 | 进程内路由实测 |
| --- | --- | --- |
| A 已获批，调用项已有 `startedAtMs`。B 的审批仍挂起 | 0 | 提交 A 得 404 |
| B 也获批，等两项登记后再提交 | 2 | 再交 A 得 202，交 B 也得 202 |

**间隔是怎样产生的。** [Host 写入调用项和 `item/started`](../../packages/core/src/session/host.ts#L3594)早于[工具准入](../../packages/core/src/session/host.ts#L3657)，参数还可能[被改写](../../packages/core/src/session/host.ts#L3765)。获准后写入的 [`startedAtMs`](../../packages/core/src/session/host.ts#L3787)是执行前标记。当前 [Pi 并行配置](../../packages/core/src/engine/pi.ts#L277)下，本例逐项准备完才开始执行。直到 [`tool.execute`](../../packages/core/src/engine/pi.ts#L507) 才在[桥接器登记等待](../../packages/core/src/tools/dynamic.ts#L27)。B 的审批可延长这段间隔。

**客户端能看到什么。** 下列路径依据源码，未在此次探针中运行 SDK 或真实 SSE 客户端。

- 普通客户端可从[事件](../../packages/protocol/src/event.ts#L81)读取[调用项](../../packages/protocol/src/item.ts#L70)的 `item.id`、Turn、步骤和外部 ID，也可[查会话 Items](../../apps/agent-runner/src/app.ts#L1931)。`item/started`、参数变更和审批通过均不能证明等待已登记。
- [子任务状态](../../packages/protocol/src/subagents.ts#L84)给出子会话和适用的子 Turn，需按当前读权查子会话的 Items 或[事件](../../apps/agent-runner/src/app.ts#L1950)。`parentCallItemId` 指向父调用，[审批的 `itemId`](../../packages/core/src/session/host.ts#L3827)指向审批申请。两者都不能当作子工具调用项 ID。

两次提交 A 用来定位等待窗口。实际客户端收到 404 也可能是请求归属错误、等待过期或已被消费，不能据此重做外部动作。审批请求本身也有从发布到本地登记的间隔，见[研究 30](30-approval-wait-lifecycle.md#approval-race)。旧端已在订阅时，需另验[观察和领取的隔离](31-dynamic-tool-declaration-authority.md#version)。

<a id="timeout-cleanup"></a>

## 2. A 超时后，旧取消信号还能清掉 B

在同一个 `DynamicToolBridge` 上让 A、B 使用相同 Session 和外部调用 ID，各用独立的 `AbortController`。A 的等待期限为 10 毫秒，B 为 35 毫秒。先等 A 的 Promise 超时返回，再登记 B。两项无需同时等待。

| B 登记后、提交 B 前的操作 | B 的 `resolve` | B 最终结果 |
| --- | --- | --- |
| 保持 A 的信号不变 | `true` | 正常取得 B |
| 触发 A 的旧信号 `abort` | `false` | B 超时 |

[超时分支](../../packages/core/src/tools/dynamic.ts#L34)删除键并结束 A，但没有移除 A 的取消监听。[旧监听](../../packages/core/src/tools/dynamic.ts#L38)随后仍可按同一键删除 B。B 自己的定时器还在，到期后才结束。正常[提交结果](../../packages/core/src/tools/dynamic.ts#L55)会调用[移除监听的分支](../../packages/core/src/tools/dynamic.ts#L46)。

**仅在独立桥接器中复现。** 尚未证明真实 Host 会在复用同键之后独立触发旧信号，也未测长期内存占用。上述短期限只用于控制实验。[Host 默认等待期限](../../packages/core/src/session/host.ts#L540)为 5 分钟，另受 Turn 和[委托期限](../../packages/core/src/session/host.ts#L2918)约束。

本地等待结束后仍需判断外部动作的效果。下一步改用新 ID 请求同一工具和参数的实验，见[研究 20 的换号对照](20-dynamic-tool-late-results.md#effect-retry)。

<a id="interrupt-race"></a>

## 3. Turn 正在中断，合法回包仍被采纳

1. 让普通 Turn 进入动态等待。提交一条插话，在内存存储中暂时阻塞包含 [`turn/steered`](../../packages/core/src/session/host.ts#L4026) 的提交。
2. 请求中断。等到 `closingRequested=true`，且 Turn 的取消信号尚未触发，提交本次工具结果。
3. 实测回包 **202**。放行原提交后，工具结果状态为 `completed`，Turn 终态为 `interrupted`。

[中断处理](../../packages/core/src/session/host.ts#L4095)要先[关闭新插话并等已受理的插话完成](../../packages/core/src/session/host.ts#L4076)，之后才触发取消。[普通回包](../../packages/core/src/session/host.ts#L4114)核归属、活动会话和子任务限制，未在消费等待时检查 `closingRequested`。这次提交发生在中断请求处理期间，未证明中断已完成后还能回包，也未证明越权。尚需明确停止与回包谁先取得决定权，并区分已在途动作的结算和继续推进任务。

<a id="acceptance"></a>

## 4. 修复建议与关闭条件

按[设计 15 的动态等待](../design/15-tool-execution-consistency.md#dynamic-waits)和[验收矩阵](../design/15-tool-execution-consistency.md#acceptance)的 AC-15-05、AC-15-10 验证下列条件。均待实现和复验。

| 待验场景 | 通过条件 |
| --- | --- |
| A 先获批、B 后批准或拒绝，另测改参、断线重连和多端同时领取 | 按[设计 12](../design/12-light-pool-resource-admission.md#scope)预留等待容量。获准且参数定稿后先登记实际等待，再开放执行。客户端能核对当前资格，旧事件不能让工具再执行一次 |
| 超时后复用键、旧信号迟到、回包与定时器同时到达 | 每项只结束一次，按等待实例释放监听、定时器和容量。旧清理不能移除 B。另在 Host 中核实信号是否独立及清理时机 |
| 调换中断和回包顺序，再测子任务、根中断、换 Owner 和实际截止 | 停止先取得决定权时不再采纳新结果。已生效的结果只结算一次，不重启已停止的 Turn。分别核回包决定、存储状态和后续执行次数 |
| 受理后丢响应、提交失败、进程重启及 SSE 回放 | 可按原调用查证，无法确认时保留未知。不得从历史开始标记重建执行资格。普通和子任务路径分别补齐真实客户端、Router 与持久存储证据 |

**再换一种停止来源。** [研究 37](37-approval-cancel-steer-race.md#cancel-probe)复现的是审批取消后插话仍可进入原 Turn。动态工具需要单独验证以下组合，尚无组合实测证据。

1. AC-15-05、13 在同批 A 已批准、B 仍待答时取消 B。分别暂停决定提交和决定事件发布。取消先提交后，A 不得新建等待、发出可执行邀请或接受领取。只拒绝 B 时，仍有资格的 A 按原调用正常继续。
2. 已领取的独立等待与停止竞争时，交换结果持久收件和关闭的次序。先收件只结算原结果，先关闭不再采纳新回包。两组都只释放一次等待资源，外部效果缺证仍为未知。
3. AC-15-19 在等待已销毁且[普通收据过期](20-dynamic-tool-late-results.md#operation-retention)后，再用旧领取键和结果键查证。只有原决定可读，旧键不能复活等待或发起第二次执行。新调用同号、不同键作隔离对照。

**集群故障另验。** [设计 12 的保留容量](../design/12-light-pool-resource-admission.md#admission-flow)不能代替集群准入。按源码，启用运行时扩展后，[Router](../../apps/agent-router/src/app.ts#L2002) 会对会话写入和子任务控制路径（含查询）检查[全部配置节点](../../apps/agent-router/src/registry.ts#L405)。启用 Gateway 还会对相关写入核验[集群能力](../../apps/agent-router/src/app.ts#L1974)。待模拟领取后另一节点失联，即使 Owner 可用，回包或取消也可能得到 503。保留原领取、结果键和执行事实，恢复后按当前读权查证原收据。不得把 503 当作已取消、未执行或重新领取的许可，超过期限不复活原等待。

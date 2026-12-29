# 37 审批已返回取消，原 Turn 仍能接收插话

**在普通 SessionHost 上复现，尚未修复。** 审批已返回 `resolved / cancel`，此后发起的两种插话都能写入原 Turn。该轮没有消费这条输入，下一轮模型却看到了它。[研究 30](30-approval-wait-lifecycle.md#approval-race)考察中断后到达的审批，这里交换两者的顺序，先让取消决定生效，再请求插话。

记录 2026-12-29（本机 PST）整体复核时的观察。基线为 `main / 1cc0ca4` 加当时工作树。使用进程内 SessionHost、PiEngine、脚本化 `streamSimple`、MemorySessionStore 和 MemoryEventBus。直接调用 Host，未走 HTTP、Router、真实模型或 MySQL。本次撰文未重跑。[设计 15](../design/15-tool-execution-consistency.md#approval-lifecycle) · [进度](../PROGRESS.md#tool-history-follow-up)

<a id="cancel-probe"></a>

## 1. 在决定发布后、返回 Host 前暂停

1. 各组使用独立会话。设 `approvalPolicy=untrusted`，第一步调用非只读内置工具 `echo`，参数值为 A。等持久审批进入待决列表。
2. 包装事件总线的 `publish`，仅对 `approval/resolved` 等原发布完成后暂缓返回。调用 `resolveApproval`，等其**返回**后才提交唯一文本 `late`。此时审批行已写入，Turn 尚未结束。
3. 分别对原 Turn 调用 `steer`，或在同一会话以生效的 `busyPolicy=steer` 和新幂等键调用 `beginTurn`。在阻塞期间发起插话，随后放行发布，再取插话返回值。核对持久事件、原 Turn 结束状态，以及原轮和后一轮传给 Pi 模型接口的消息。

| 先决条件 | 插话入口 | 实测 |
| --- | --- | --- |
| 取消已返回，发布仍暂停 | 显式 `steer` | 插话成功，原 Turn 为 `interrupted`。原轮未使用 `late`，下一轮输入包含它 |
| 同上 | 忙时 `beginTurn` | 返回 `steered`，写入原 Turn。原轮未使用 `late`，下一轮输入包含它 |
| 只拒绝当前调用，返回 `decline` | 显式 `steer` | 原 Turn 继续，插话被本轮消费 |
| 取消后不阻塞，等原 Turn 已结束 | 对原 Turn 显式 `steer` | 返回 `not_found` |

两组取消竞争中，筛选后的持久事件依次为 `10 approval/resolved`、`14 turn/steered`、`17 turn/completed`。断言应比较同一 Turn 的相对顺序和输入项归属，无需固定序号。实验没有观察到已结束的 Turn 被重新打开，也未验证 HTTP 响应时点、跨进程接管或子任务的同类竞争。

## 2. 取消决定与插话准入使用了不同的时点

- [协议](../../packages/protocol/src/approval.ts#L5)规定 `decline` 跳过当前调用，`cancel` 还要中断 Turn。[决定提交](../../packages/core/src/session/host.ts#L3884)对两者都先写审批终态、事件和 active 状态。[答复入口](../../packages/core/src/session/host.ts#L3934)读到持久终态即可返回。
- [提交队列](../../packages/core/src/session/host.ts#L4681)仍需等[事件发布](../../packages/core/src/session/host.ts#L4661)。审批路径直到[提交返回](../../packages/core/src/session/host.ts#L3898)才设置 `closingRequested` 并等待插话队列排空。
- [显式插话](../../packages/core/src/session/host.ts#L3961)与[忙时折入](../../packages/core/src/session/host.ts#L2504)共用[本地准入](../../packages/core/src/session/host.ts#L3974)。操作可以在关闭前进入队列，[写入批次](../../packages/core/src/session/host.ts#L4026)含用户项、Blob 绑定、适用的收据和事件。只在下一步停止执行，仍可能留下会被历史重读选中的消息。

## 3. 拟议裁决与验收

P0-0 将上述暂停点、两种入口及对照纳入[既有验收矩阵](../design/15-tool-execution-consistency.md#acceptance)。以持久决定的次序区分输入能否进入原 Turn，再按[实际消费](24-steer-consumption-order.md)判断是否进入后续上下文。

| 首先生效的持久事实 | 修复后须验证 |
| --- | --- |
| AC-15-13 取消先提交 | 同事务关闭该 Turn 的新准入。即使事件发布未完成、调用方丢确认或写入队列仍有工作，后续插话也不能新增该轮用户项、Blob 绑定、成功受理收据、插话事件或模型消费。已排队但未提交的插话在写入时重核，不静默改为启动新一轮 |
| AC-15-07 插话先提交 | 保留原受理事实和同键重查结果。实际派发前后分别取消，未消费的输入不自动注入下一步、新轮或摘要。已消费的输入按原请求保留顺序 |
| AC-15-13 仅拒绝本项 | `decline` 不额外关闭 Turn。无其他阻断时，后续输入可正常受理和消费 |
| AC-15-18 子审批或根停止 | 按原根、父链和中断范围核对关闭资格，验证子树停止、并行分支和整树停止的差异。接管后旧 Owner 不得恢复准入，已决行及事件不重复写入 |

P0-2 先验证决定与关闭事务，P0-3 检查消费与重读，P0-4 补普通及子任务路由、旧端与动态等待，P0-5 核摘要。保留[动态回包与中断竞争](26-dynamic-tool-wait-lifecycle.md)的反向场景，分别检查结果、事件和实际执行。P0-6 在同一候选联验两种 Store 与重启。

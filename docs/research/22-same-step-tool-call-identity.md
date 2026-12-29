# 22 同一步内重复的工具调用 ID 与写入归属

**已在普通 Host 和 Pi 的内存链路复现，尚未修复。** 同一步内两个同号调用都能执行，Turn 完成后第一项仍可能处于 `inProgress` 且没有开始标记。在自定义逐次改写参数的并行用例中，批准 `A*`、拒绝 `B*` 后，工具实际收到的唯一参数是 `B*`。此例依赖特定改写行为，不能据此推断默认配置可以绕过审批。[后续跟踪](../PROGRESS.md#tool-history-follow-up)

2026-12-28（本机 PST），基线为 `main / 1cc0ca4` 加当时工作树。用 Node.js 24.21.0、`tsx/esm` 和 Pi 0.87.0 做一次性进程内探针。运行了 `SessionHost`、`PiEngine`、`MemorySessionStore` 和本地 `echo`，由 `streamSimple` 返回已组装的合成助手消息。未连接网络、真实厂商、MySQL 或外部工具。原始流怎样变成一项或两项见[研究 23](23-provider-tool-call-identity.md)。

<a id="trigger"></a>

## 1. 从实际执行到下一轮重读

参照[合成消息与请求记录](../../packages/core/test/host-lifecycle-hooks.test.ts#L29)和[内存 Host 夹具](../../packages/core/test/host-lifecycle-hooks.test.ts#L68)，先关闭生命周期扩展。第一步让 Pi 收到两个 `echo` 调用，参数分别为 A、B，外部 ID 均为 `c1`。记录实际参数并原样回显。下一步返回结束文本，再向同一会话发起新一轮。分别查调用项、结果项和两次后续请求中的工具结果。串行组将工具的 `concurrencySafe` 设为 `false`。

| 实测条件 | 执行与持久记录 | 当轮两次调用后的模型输入 | 下一轮从历史重建的输入 |
| --- | --- | --- | --- |
| 同一步同号，并行或串行 | 执行 A、B，写入结果 A、B。首项为 `inProgress` 且无 `startedAtMs`，次项有开始标记且为 `completed`。Turn 为 `completed / end_turn` | A、B | **B、B** |
| 同一步异号 | 两项各自开始、完成并有结果 | A、B | A、B |
| 分两步同号 | 两项写入正常 | A、B | **B、B** |

最后一组将[历史读取误配](19-tool-result-history-mismatch.md)与同一步内的写入问题分开。以下三处解释了为什么串行执行仍会留下未结束的调用项。

- [Host 写入调用意图](../../packages/core/src/session/host.ts#L3594)逐项生成 ID，向待提交列表追加两项，同时执行 `state.toolCallItems.set(tc.id, item)`。同号输入会覆盖 Map 的前一项。
- [调用准入](../../packages/core/src/session/host.ts#L3699)和[结果提交](../../packages/core/src/session/host.ts#L3255)按同一外部 ID 查找调用项。[结束清理](../../packages/core/src/session/host.ts#L4436)也只遍历 Map 中保留的值。改成串行执行仍会遇到这次覆盖。
- [Pi 的批量执行配置](../../packages/core/src/engine/pi.ts#L277)允许并行，[具体工具](../../packages/core/src/engine/pi.ts#L496)可以要求串行。Pi 0.87.0 的 `@earendil-works/pi-agent-core/dist/agent-loop.js` 第 365–457 行显示，任一工具要求串行时整批串行。并行批次会依次完成准入，再并发执行获准的调用。两种模式都在 Host 建立上述 Map 之后才进入准入。

<a id="approval"></a>

## 2. 审批展示和实际参数何时分离

注入自定义 `beforeTool`，对同名工具依次返回 `A*`、`B*`。先让两项都可执行，再将 `echo` 声明为非只读，采用 `untrusted` 审批策略，依次批准第一项、拒绝第二项。记录两份审批参数和 `execute` 入口实际收到的参数。

| 实测条件 | 两项放行 | 仅批准第一项 |
| --- | --- | --- |
| 同号并行，逐次改写 | **`B*`、`B*`** | **仅 `B*`** |
| 异号并行，逐次改写 | `A*`、`B*` | 仅 `A*` |
| 同号串行，逐次改写 | `A*`、`B*` | 仅 `A*`，仍发生提交冲突 |
| 同号并行，无改写 | A、B | 仅 A，B 项为 `declined` 却带开始标记 |

[审批](../../packages/core/src/session/host.ts#L3827)有独立审批 ID 和申请项 ID。[参数改写](../../packages/core/src/session/host.ts#L3765)和[开始标记](../../packages/core/src/session/host.ts#L3787)使用准入时查到的调用项。已改写时，[拒绝分支](../../packages/core/src/session/host.ts#L3893)也通过 [`gateDecision`](../../packages/core/src/session/host.ts#L3703)返回有效参数。Pi 适配器[先按外部 ID 保存改写，再检查放行决定](../../packages/core/src/engine/pi.ts#L278)。并行模式下，第二项的参数覆盖了第一项，等到[执行时读取](../../packages/core/src/engine/pi.ts#L104)时同名校验仍通过。[下一步重写同一助手消息](../../packages/core/src/engine/pi.ts#L198)也按外部 ID 查找。

现有内置 [`tool-policy`](../../packages/core/src/hooks/middleware.ts#L245)按工具名读取静态改写，且[拒绝同一配置内重复的工具名](../../packages/core/src/hooks/middleware.ts#L118)。本次逐次返回不同参数的自定义实现用于隔离错误条件，未证明内置策略能独立产生同样的参数序列。

另有两个独立对照。[研究 29](29-tool-argument-normalization.md)使用唯一 ID、关闭 Hook，审批与执行一致，但参数规范化未反映到调用项和后续请求。[研究 30](30-approval-wait-lifecycle.md)检查等待登记与决定提交的先后。消除同批重号后仍须分别核对。

<a id="hook-conflict"></a>

## 3. 启用审计后只保留一份结果

启用实际生命周期服务的 `audit` 包，保留同批同号的两次执行。分别令两次返回相同文本、不同文本，再交换不同文本的完成顺序。

- **相同文本**只持久化一份结果。[兼容回调合并](../../packages/core/src/session/host.ts#L3316)用外部 ID 和当前查得的调用项 ID 识别同一次回调。两次执行在这里命中同一个键。
- **不同文本**保留先完成的一份。A 先完成留 A，交换顺序后留 B。实测出现 `duplicate usage entry for turn … step 1`，[内存 Store](../../packages/store/src/memory.ts#L28954)拒绝重复提交。只有一个已提交的用量事件，未证实重复计费。Host 结束该次处理后，Session 仍为 `active`，Turn 仍为 `inProgress`。
- **恢复对照**在保留 A 的样例中模拟内存租约过期，再续聊。旧 Turn 变为 `interrupted`，重建输入却为 A、A。此例未验证真实进程重启或 MySQL 接管。

**参数校验失败的变体。** 同批同号保留一项合法参数，另一项缺必填的 `value`。交换顺序后两组都只执行合法项，存储中仅保留一份校验错误，两个调用项仍未各自结清。第一项非法、第二项合法时，第二项实际执行却被记为 `failed`。因此只在获准执行的回调处去重仍会漏掉 Pi 生成的即时错误。

静态追踪可解释冲突后的二次回调。Pi 0.87.0 的 `@earendil-works/pi-agent-core/dist/agent-loop.js` 第 570–618 行会将 `afterToolCall` 异常转成错误结果。[适配器](../../packages/core/src/engine/pi.ts#L292)只有在成功后才标记已提交，未标记时[执行结束事件](../../packages/core/src/engine/pi.ts#L377)又会提交结果。若监听器抛错，依赖的 `dist/agent.js` 第 351–376 行会另发零用量的助手错误消息。Host 的[模型步骤用量提交](../../packages/core/src/session/host.ts#L3620)与[提交失败后的停止写入](../../packages/core/src/session/host.ts#L4706)需一起核验。

## 4. 仍需独立验证的路径

| 路径 | 源码可确认的行为 | 待验证的问题 |
| --- | --- | --- |
| MCP | [进度回调](../../packages/core/src/session/host.ts#L3172)先查外部 ID，再绑定实际项和步骤。[暂存授权](../../packages/core/src/session/host.ts#L3815)、[恢复授权](../../packages/core/src/session/host.ts#L3275)及 [Pi 暂存失败结果](../../packages/core/src/engine/pi.ts#L293)仍涉及外部 ID | 进度和错误能否精确归属。失败或效果未知时，另一项成功不得恢复本项授权 |
| 租户 Hook 与 Store | [租户观察关联](../../packages/store/src/tenant-webhook-state.ts#L17)按会话、轮次、外部 ID、名称和可用步骤选最新候选，[内存](../../packages/store/src/memory.ts#L28805)与 [MySQL](../../packages/store/src/mysql/store.ts#L46332)均调用它 | 同文、异文和逆序完成时逐项核对观察意图及实际回调次数。现有 [Hook 测试](../../packages/core/test/host-hooks.test.ts#L226)和[租户观察测试](../../packages/core/test/host-tenant-webhooks.test.ts#L211)覆盖跨步骤复用 ID |
| 子任务与计量 | [父调用](../../packages/core/src/session/host.ts#L808)先取调用项，校验名称、参数和已开始状态后按项去重。[工具预算](../../packages/core/src/session/host.ts#L3717)按调用项领取，[结算](../../packages/store/src/subagent-state.ts#L227)按步骤等字段查已开始的候选。模型步骤另有[用量提交](../../packages/core/src/session/host.ts#L3620) | 是否出现错误复用、漏结算或错误归属。分别核对工具准入、子任务、每步模型用量和整组汇总 |

另见[动态回包](20-dynamic-tool-late-results.md)、[工具结果语义](25-tool-result-semantics.md)与[子任务预算](27-subagent-tool-budget.md)。13-A [禁止受管工具](../../packages/core/src/session/host.ts#L3657)，本项不改变其试验结论。

<a id="resolution"></a>

## 5. 处置候选与关闭条件

按[设计 15 的调用身份方案](../design/15-tool-execution-consistency.md#call-identity)评审整批拒绝。收到完整助手消息时检查同一步内的 ID，在写入工具意图前拦截歧义批次。合法调用则用服务端调用项身份贯穿准入、执行和结果。仅增加 Turn 或步骤字段仍无法区分本例。按[验收表](../design/15-tool-execution-consistency.md#acceptance)记录以下证据。

| 回归组 | 建议通过条件 |
| --- | --- |
| AC-15-01 同一步重号，名称和参数分别取相同与不同 | 拒绝整批并留下可查原因。工具意图、审批、执行、工具观察外发和子任务新增均为零，已发生的模型用量只结一次 |
| AC-15-04 并行与串行，改写与未改写，批准与拒绝交错 | 重号批次不得进入审批。异号对照逐项核对原始、校验后、改写后、审批展示及实际执行参数。被拒项无执行、无开始标记，其他项不借用其参数 |
| 同一步不同 ID、跨步骤同 ID、同一项重复回调 | 独立调用按各自决定执行并记账。按[兼容回调合同](../design/08-tool-hooks.md#2-host-执行与提交顺序)合并同一项的相同回调，拒绝冲突。核对 [MCP 迟到进度](../../packages/core/test/host-mcp-progress.test.ts#L253)和下一轮冷读 |
| AC-15-10 拒绝、取消、失权、提交失败与重启 | 用内存和真实 MySQL 分别核对已提交事实、回滚、未决调用和[子任务预算](../design/02-subagents.md#4-共享准入成本与唯一计费)。工具效果未知保留原证据，不重派、不按成功归账 |
| AC-15-15、20 回调异常与外部观察 | 区分[实际模型派发](32-model-dispatch-accounting.md)与 Pi 合成的助手错误。重复回调不新增账本或计费事实。按原调用核对 Hook 事件、MCP 进度、失败和授权恢复 |
| AC-15-01、11 唯一 ID 与重复结束 | 采用[研究 35](35-provider-conflicting-termination.md)的完整参数和冲突结束帧，另与同批重号组合。两个方向的终止冲突都整批拒绝，不能因为最终只剩一次合法调用而放行 |
| AC-15-02、12 即时错误独立对照 | 把 §3 的异常项改为独立合法 ID，再单独保留该项。降低持久输出上限触发[规范错误替换](40-immediate-tool-result-mismatch.md)。逐项比对即时回复、持久结果与下一轮请求，避免只修复同号覆盖 |

关闭前分别记录已组装消息和[原始 SSE](23-provider-tool-call-identity.md)的改动前后结果、受测版本和未覆盖路径。另按 [AC-15-19](../design/15-tool-execution-consistency.md#effect-guard)验证效果未知后换号重提同一业务动作，调用 ID 唯一不能证明动作可安全重做。若变更持久字段或公开协议，另验旧数据和客户端兼容性。

**故障定位。** §3 的重复用量提交发生在工具回调之后。[同一个请求对象重复进入传输](41-provider-request-reuse.md)发生在更早的派发入口。回归时分别记录原派发的底层传输次数、回调次数、提交尝试和已提交行。一次传输后多次回调与多次传输后只留一行要分别识别。

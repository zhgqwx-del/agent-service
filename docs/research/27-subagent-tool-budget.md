# 27 子任务工具被明确拒绝后，预算仍记为结果未知

**已在内存中复现，尚未修复。** 用户拒绝子工具审批后，调用项记为 `declined`，没有开始标记，也有明确的拒绝结果。同一调用的工具预算却在子任务结束时变成 `outcome_unknown`。只看根 Turn 和整组任务的终态会漏掉这项差异。外部调用 ID 没有重用。[进度与后续核查](../PROGRESS.md#tool-history-follow-up)

## 1. 复现与对照

2026-12-28（本机 PST），基线为 `main / 1cc0ca4` 加当时工作树。一次性进程内探针使用 Node.js 24.21.0、`tsx/esm`、Pi 0.87.0，运行实际 `SessionHost`、`PiEngine` 和 `MemorySessionStore`，由合成的 `streamSimple` 提供模型消息。未接真实模型、客户端设备或 MySQL。下列步骤参考[现有子任务夹具](../../packages/core/test/host-subagents.test.ts#L51)，原用例没有覆盖这组预算断言。

1. 每组新建根会话。根代理的 `approvalPolicy` 为 `never`，子代理为 `untrusted`。根声明动态工具 `client_echo`，子代理显式允许它。根第一步调用 `task`，目标为 `worker`，外部 ID 为 `parent`。子第一步调用 `client_echo`，外部 ID 为 `child`。各自收到工具结果后，下一步返回普通文本。
2. 找到任务和待决子审批，经根会话、任务 ID、审批 ID 调用 [resolveDelegatedApproval](../../packages/core/src/session/host.ts#L1020)。批准组选择 `accept`，等动态工具登记等待后经[子任务结果入口](../../packages/core/src/session/host.ts#L1028)提交文本 A。拒绝组选择 `decline`，不提交回包。
3. 等根 Turn 结束，读取子会话的调用和结果。在内存账本中核对子会话与子 Turn，按 `kind=tool_call` 和 `callItemId=子调用项.id` 找预算，另查两条 `provider_step` 记录。

| 实测 | 子调用项 | 子结果项 | 子工具预算 |
| --- | --- | --- | --- |
| 批准 | `completed`，有 `startedAtMs` | `completed`，文本 A | `settled` |
| 拒绝 | `declined`，无 `startedAtMs` | `failed`，文本 `declined by user` | **`outcome_unknown`** |

两组的根 Turn 都是 `completed`，family 都是 `terminal`，子任务两步 `provider_step` 都是 `settled`。这组证据只说明工具预算没有区分已知拒绝与派发后未知，未证明发生工具副作用、重复记账或额外计费。

## 2. 为什么已知拒绝没有结清预留

- [Host 领取工具预算](../../packages/core/src/session/host.ts#L3717)早于 Hook 和审批。[准入](../../packages/store/src/subagent-state.ts#L168)校验调用项，获准后写入 `admitted` 并增加次数。[审批拒绝](../../packages/core/src/session/host.ts#L3893)跳过 `markStarted`，[Pi 仍回传合成结果](../../packages/core/src/engine/pi.ts#L378)。
- [工具结果结算](../../packages/store/src/subagent-state.ts#L227)按会话、Turn、外部 ID、名称和步骤找已开始的调用，再按调用项 ID 查预算。拒绝项没有开始标记，已有预留也无法命中。此时允许无预留的拒绝结果通过。
- [子任务结束](../../packages/store/src/subagent-state.ts#L353)时，其剩余的 `admitted` 预留统一转为 `outcome_unknown`。[根正常收尾](../../packages/store/src/subagent-state.ts#L243)时，只有存在未知的模型步骤才会把整组记为未知。[Memory](../../packages/store/src/memory-subagents.ts#L123) 和 [MySQL](../../packages/store/src/mysql/subagents.ts#L269)共用这些函数，MySQL 行为仍待实测。

**接管还有更早的封存点。** [研究 34](34-subagent-approval-takeover.md#takeover)在审批已决定、工具结果尚未提交时切换根 Owner。新租约领取期间就会[封存剩余预留](../../packages/store/src/subagent-state.ts#L370)，之后才修复子 Turn。只修改正常收尾会漏掉这个间隔。

## 3. 处置与关闭条件

按[设计 15 的结算方案](../design/15-tool-execution-consistency.md#settlement)，先核对[调用身份](../design/15-tool-execution-consistency.md#call-identity)与持久证据，再区分三种情况。**保留已消耗的限额，不自动退回次数或重试工具。**

| 情况 | 应验证的结果 |
| --- | --- |
| 未获准入 | 不新增或结算别的调用的预留，即使有合成错误结果 |
| 已预留且可证明未派发 | 明确记录未派发及原因，只结束本项预留。分别覆盖审批拒绝、Hook 拒绝、过期和取消，不能仅凭缺少开始标记推断已拒绝 |
| 已开始，执行结果无法确认 | 保留未知状态，禁止用其他调用的成功、迟到回包或本地超时证明执行结果 |

关闭前按[存储约束](../design/15-tool-execution-consistency.md#storage)和[验收矩阵 AC-15-04、AC-15-10](../design/15-tool-execution-consistency.md#acceptance)补齐 Memory 与真实 MySQL 对照。覆盖批准成功、拒绝、提交回滚、重复结果、失权、重启冷读，逐项比对调用、审批、结果、预算、模型用量和计费事实。旧未知记录不得仅靠重读推定为未派发。

另按 [AC-15-18](../design/15-tool-execution-consistency.md#acceptance) 在审批提交前后分别接管，核对待办和预留。已知未派发必须在预算封存前处理，不能事后改写旧未知记录。同号归属另见[研究 22](22-same-step-tool-call-identity.md)，迟到回包与等待清理另见[研究 20](20-dynamic-tool-late-results.md)和[研究 26](26-dynamic-tool-wait-lifecycle.md)。

## 4. 工具与模型的预留需要分开验收

[研究 39](39-subagent-provider-reservation.md#reservation-probe)将故障移到子模型取得预留后、进入传输前。两类预留都可能误记未知，但[根任务收尾](../../packages/store/src/subagent-state.ts#L243)会检查是否存在未知模型步骤，所以本页的 `terminal` 不能代表子模型预留也正确。

P0-0 为 AC-15-10、15、18 固定两个独立检查目标。工具拒绝按实际 `callItemId` 结束原预留，不要求先写开始标记。模型拒绝按成员、步骤、候选和派发身份结清，验证无用量及计费事实。现行[已结算模型步骤](../../packages/store/src/subagent-state.ts#L114)必须有用量，不能照搬工具的无用量结算。追加多成员对照，一项确定未派发、另一项已可能派发且缺证。前者不新增未知成本，后者仍按整组成本规则限制后续准入，两项均不退还次数。

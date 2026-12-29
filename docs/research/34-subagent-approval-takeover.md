# 34 根会话接管后，子审批可能仍在待办中

**已在内存接管中复现，尚未修复。** 子 Turn 已中断，审批请求项已失败，审批行却仍是 `pending`。如果接管前用户已明确拒绝，审批决定能保留，子工具预留仍被封为 `outcome_unknown`。两种情况都需要在接管路径核对。[设计 15](../design/15-tool-execution-consistency.md#approval-lifecycle) · [进度](../PROGRESS.md#tool-history-follow-up)

<a id="takeover"></a>

## 1. 接管发生在审批决定之前和之后

2026-12-28（本机 PST），`main / 1cc0ca4` 加当时工作树。Node.js 24.21.0、`tsx/esm`、Pi 0.87.0。使用两个不同 runner ID 的 SessionHost，共享 MemorySessionStore 和内存租约，使用实际 PiEngine 与合成模型流。未连接真实模型、设备或 MySQL。

1. 沿用[研究 27](27-subagent-tool-budget.md)的根 `task` 和子 `client_echo` 夹具，子工具需要审批。每组新建会话，定位子任务、子审批行、申请项和实际工具调用项，按调用项 ID 核对原预留。
2. 第一组等到审批待决。另两组经[根任务审批入口](../../packages/core/src/session/host.ts#L1020)分别拒绝或批准。等 `approval/resolved` 已由原发布函数发出，阻塞[发布返回 Host](../../packages/core/src/session/host.ts#L4661)，使决定已提交，工具尚未开始。
3. 参照[接管用例](../../packages/core/test/host-subagents.test.ts#L284)，调用 [MemoryAuthorityFixture.expire](../../packages/core/test/session-authority-fixture.ts#L69)令根租约过期。第二个 Host 对根会话调用 `beginTurn`，只保留新 Turn，不启动执行。读取被接管的子会话的持久项和事件、审批列表与原任务账本。

| 接管时点 | 接管后的审批行 | 审批请求项 | `approval/resolved` 事件数 |
| --- | --- | --- | --- |
| 等待用户决定 | **`pending`，待办数 1** | `failed` | **0** |
| 已提交 `decline` | `resolved / decline` | `declined` | 1 |
| 已提交 `accept` | `resolved / accept` | `completed` | 1 |

三组的子 Turn 都为 `interrupted`，子工具调用项都为 `failed`，动态等待数均为 0。子工具预留均从 `admitted` 转为 `outcome_unknown`，两条 `provider_step` 记录均保持 `settled`。批准只说明用户作出决定。不能只凭没有等待项断言外部动作从未发生，也未证明残留待办能再次批准、工具被重复执行或重复计费。

## 2. 为什么普通收尾覆盖不到这里

- [审批决定提交](../../packages/core/src/session/host.ts#L3884)先更新审批行、申请项和事件，返回后才继续写开始标记或走拒绝分支。拒绝后尚未提交合成结果的间隔，独立于[正常结束时预留未结清](27-subagent-tool-budget.md)。
- 领取新根租约时，[Memory](../../packages/store/src/memory-subagents.ts#L159) 和 [MySQL](../../packages/store/src/mysql/subagents.ts#L331) 都先调用 [fenceSubagentImage](../../packages/store/src/subagent-state.ts#L370)，把剩余的 `admitted` 封为未知。[0064 更新触发器](../../packages/store/migrations/0064_subagents.sql#L82)限制了对已终态预算的改写。事后再从结果寻找预留已经太晚。
- [Memory 修复](../../packages/store/src/memory-subagents.ts#L175)和 [MySQL 修复](../../packages/store/src/mysql/subagents.ts#L355)把子 Turn 的在途项改为 `failed`，修复批次没有对应的子审批行和决定事件。Host 完成[子任务修复](../../packages/core/src/session/host.ts#L4537)后，[清理审批](../../packages/core/src/session/host.ts#L4560)查询的是根会话。按[待办查询](../../packages/store/src/memory.ts#L29263)规则，审批请求项变为失败不会自动移除 `pending` 行。

上述 MySQL 路径仅做静态核对。本次没有杀进程、跨机接管、发送 HTTP 请求或模拟旧客户端重试。

## 3. 拟议关闭条件

按[设计 15 的 AC-15-18](../design/15-tool-execution-consistency.md#acceptance)与[子任务控制合同](../design/02-subagents.md)逐项核验。

1. 接管时按实际子会话、子 Turn、审批 ID 与调用项关闭失效待办，审批行、申请项、事件及可见列表一致。已有用户决定不得覆盖，重复接管不重复发决定事件，旧 Owner 的迟到决定不能再授权。
2. 有可信未派发证据时，在决定事务或接管封存前按[结算合同](../design/15-tool-execution-consistency.md#settlement)结束本项预留，保留限额计数。缺证或可能已派发时保留未知，不补派、不恢复授权，不改写旧未知记录。
3. 两种 Store 分别覆盖待决、批准、拒绝、到期、开始标记提交前后、实际派发后、回滚和多次接管。核对冷读、SSE、审批列表、工具等待、实际执行次数、预算与模型用量。另验[同一 Owner 内的审批竞争](30-approval-wait-lifecycle.md)和[动态等待清理](26-dynamic-tool-wait-lifecycle.md)。

<a id="legacy-pending"></a>

## 4. 升级前已终止的子 Turn 可能不再经过修复

**静态推导。** 第 1 节复现了接管后子 Turn 终止、审批仍待决。若升级时数据库已经处于此状态，不能假设再次接管就能清理。[Memory](../../packages/store/src/memory-subagents.ts#L177)与 [MySQL](../../packages/store/src/mysql/subagents.ts#L355)都会跳过已终止的子 Turn。根已不活跃时也可能不再进入[租约切换处理](../../packages/store/src/mysql/subagents.ts#L332)。在其余读权条件满足时，两种 Store 的待决筛选仍按[审批行状态](../../packages/store/src/memory.ts#L29263)或 [SQL 状态条件](../../packages/store/src/mysql/store.ts#L47228)查询。这个组合没有做真实升级实验，不能据此推断旧申请已能再次获批。

AC-15-18 需要在新接管用例之外单列旧数据升级与冷启动。

1. 准备根和子均终止、根仍活跃但子已终止、多级子任务已终止的历史图。各放一条遗留待决、一条有明确用户决定的审批。保留另一活跃任务的合法待办作为对照。
2. 首次开放审批列表与答复前，核主体、根与子任务、Turn、申请项、调用项、决定事件和历史写权。失效申请从可操作列表退出，迟到批准不能唤醒、执行或新增许可。证据不全时隔离待核，保留可审计的原记录和原因，不伪造用户拒绝或补签旧授权。
3. 区分新事务关闭后应无待决行，与旧原件保留但有效待办为零。若采用系统失效记录，应能按原申请查证，不能覆盖旧用户决定。重复清点、重启、备份恢复和二次接管不重复写事件，不改旧未知预算。另核[预留后未发的模型步骤](39-subagent-provider-reservation.md)，避免清理审批时顺带推断派发事实。

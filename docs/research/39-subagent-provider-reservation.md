# 39 子任务模型步骤已预留但未发送，整组成本被判为未知

**已用内存存储和合成传输复现，尚未修复。** 子任务取得模型步骤预留后，最后一次集群授权检查拒绝了请求。子模型实际传输和账本均为零，预留却在收尾时变成 `outcome_unknown`，整组任务也以 `outcome_unknown / max_cost` 结束。与[研究 27](27-subagent-tool-budget.md)中工具被拒绝不同，这次失败的是 `provider_step`，会影响整组的后续准入。

记录 2026-12-29（本机 PST）整体复核结果，基线为 `main / 1cc0ca4` 加当时工作树。使用 SessionHost、PiEngine、ProviderService、MemoryProviderQuotaCoordinator、内存 Store 及合成 `fetch`。未接入真实厂商、集群或 MySQL，未观察真实费用。本次撰文未重跑。[设计 15](../design/15-tool-execution-consistency.md#model-dispatch) · [进度](../PROGRESS.md#tool-history-follow-up)

<a id="reservation-probe"></a>

## 1. 只移动故障位置

1. 由根代理首步调用 `task`，使用真实子会话和共享预算。正常组依次完成根首步、子模型请求和根后续请求。参照[现有准入前拒绝用例](../../packages/core/test/host-provider-admission.test.ts#L316)定位根、子 Turn 和预算成员。
2. 每组重新创建会话和预算。在子模型请求中让 `authorizeFleet` 分别在整组预算准入前、准入后的最终检查失败。再将故障移至进入实际传输之后。复做时按预算预留和传输入口同步，避免依赖回调总次数。
3. 按根会话、根 Turn、写权代次、成员会话、成员 Turn 及步骤核对预留。将内存传输计数与该成员的用量账本、计费事实、整组状态和停止原因分别比对。

| 故障点 | 全组实际传输 / 用量行 | 实测差异 |
| --- | --- | --- |
| 子模型在整组准入前被拒 | 1 / 1 | 只有根首步。无子模型预留，整组为 `terminal` |
| 子模型已预留，最终授权拒绝 | 1 / 1 | 仍只有根首步。子模型无传输、无用量或计费行。子预留为 `outcome_unknown`，整组为 `outcome_unknown / max_cost` |
| 子模型进入传输后失败 | 2 / 2 | 增加一笔子请求和用量记录，记录中 token 为零、成本未知。不能由零 token 反推未发送 |
| 将准入后的拒绝移到根首步 | 0 / 0 | 尚未调用子任务，整组也可变为 `outcome_unknown` |

正常组有三次传输。两组子模型发送前拒绝的对照说明，单查实际传输和账本数量会漏掉本次差异。未证明发生重复收费、实际网络到达或所有授权失败都会产生相同终态。

## 2. 预留已经持久化，后面仍有拒绝点

- [网关初次检查](../../packages/providers/src/service.ts#L874)后，[调用预算回调](../../packages/providers/src/service.ts#L920)。[Host](../../packages/core/src/session/host.ts#L973)为[当前成员与步骤](../../packages/core/src/session/host.ts#L941)领取预留，Store 将其记为 [admitted 并计入步骤数](../../packages/store/src/subagent-state.ts#L190)。之后仍须[重新验证集群和来源](../../packages/providers/src/service.ts#L966)，普通路径在[调用传输代理前](../../packages/providers/src/service.ts#L992)才标记已进入传输。最终权限检查必须保留。
- [模型结算](../../packages/store/src/subagent-state.ts#L218)依赖用量记录。现有[一致性检查](../../packages/store/src/subagent-state.ts#L114)要求 `settled` 的模型步骤有 `usageId` 和合法 `usage`，无法直接套用工具无用量的结算形式。[子任务收尾](../../packages/store/src/subagent-state.ts#L353)把剩余预留转为未知，存在未知模型步骤时可触发 `closing / max_cost`。[根收尾](../../packages/store/src/subagent-state.ts#L243)据此封存整组。
- [根接管](../../packages/store/src/subagent-state.ts#L370)也会封存未结预留。[现有状态集合](../../packages/store/src/subagents.ts#L160)、[0064 检查约束](../../packages/store/migrations/0064_subagents.sql#L64)和[更新触发器](../../packages/store/migrations/0064_subagents.sql#L82)均限制可用表示和终态改写。以上为静态核对，未运行 MySQL 迁移或接管。

## 3. 拟议合同与关闭条件

P0-0 要确定“已预留且可证未派发”的持久表示与迁移，绑定原成员、步骤、实际候选及派发身份。保留已占用的准入次数、原拒绝原因和可核对的终止证明。**不可补造零用量行换取结清，也不可从账本缺行推断未发。**

| 证据 | 修复后须验证 |
| --- | --- |
| AC-15-15 预留前拒绝 | 不新增本项预留、模型用量、计费事实或已消费输入，其他已结步骤不变 |
| AC-15-15 预留后明确拒绝 | 阻止该尝试再次传输。步骤已结束且所有候选均可证未发时，以有权写入方的持久拒绝证明结清原预留。无供应商账目，不因本项误报未知成本或 `max_cost`。保留其他限额、授权失败及整组停止策略 |
| AC-15-15 合法切换候选 | 另用[明确允许的未派发切换](../design/09-provider-gateway.md#显式未派发-fallback-已分段定向未发布)作对照。各候选独立留证，一个步骤仅结算一次。最终授权拒绝本身不授予切换资格 |
| AC-15-10 已进入传输 | 核可信用量和一次结算。无法证明实际成本时保留未知，不退款、不补派，不把子账再计入父账 |
| AC-15-18 拒绝、回滚、丢确认和换主 | 封存前按原身份复核已提交事实。崩溃后只有预留、无可信终止证明时保持未知。禁止旧写入者补记或改写旧未知，接管重入不重复结算 |

P0-1 将 Store 与 Provider、Pi、Host 一起验证，分别注入授权、来源变化和取消，覆盖根首步与子步骤。P0-2 联验[研究 34](34-subagent-approval-takeover.md)的正常关闭与多级接管。涉及表结构或事务时当阶段即测真实 MySQL 的并发、回滚、隔离、终态约束与升级，P0-6 再联验冷读和恢复。另对照[研究 32](32-model-dispatch-accounting.md)的未发却多出用量行路径，二者应同时通过[验收矩阵](../design/15-tool-execution-consistency.md#acceptance)。

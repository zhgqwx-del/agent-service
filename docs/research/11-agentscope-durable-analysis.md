# AgentScope Durable 调研与设计 13 对照

调研日期 2026-12-14。上游固定为 `v2.1.0-beta2`（`653e23a98a704c3dd2c2b6628e0c3ea788edf285`），本项目对照基线为 `main / 1eb1095`。来源包括用户桌面保存的《AgentScope Durable：让企业 Agent 持续、可靠地运行》正文及图注，以及该版本的文档、Java 实现、示例和测试源码。结论基于静态阅读，运行行为与容量仍需各自验收。新主机未持有原本机证据，原 A 验收未独立复核。 [文章官网版](https://java.agentscope.io/v2.1.0-beta2/zh/blogs/agentscope-durable) · [发布说明](https://github.com/agentscope-ai/agentscope-java/releases/tag/v2.1.0-beta2) · [源码快照](https://github.com/agentscope-ai/agentscope-java/tree/653e23a98a704c3dd2c2b6628e0c3ea788edf285)

## 1. 三层怎么对应

第一层类比最准确，第二层按职责部分对应，第三层跨越 Manager 和 Runner。

| AgentScope Java | 对应设计 13 | 边界 |
| --- | --- | --- |
| `ReActAgent` | Runner 的 `AgentEngine` / `PiEngine` | 两者都推进「模型 → 工具 → 下一轮模型」。AgentScope 把原生 `ThreadJournal` 与循环的恢复位置接在这一层。本项目 Pi 通过 `EngineSink` 把工具准入、审批、结算及持久提交交给 Host。 [ReAct 循环](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-core/src/main/java/io/agentscope/core/ReActAgent.java#L3321-L3349) · [Pi](../../packages/core/src/engine/pi.ts#L55) · [EngineSink](../../packages/core/src/engine/types.ts#L117) |
| `HarnessAgent` | Runner 的 Harness 能力及 `SessionHost` 的部分职责 | `HarnessAgent` 包装 `ReActAgent`，装配上下文、压缩、记忆、工作区、Skills、权限与子 Agent。对应本项目的上下文和能力装配。`SessionHost` 还持有会话写权、审批提交、用量与孤儿修复，这些执行职责与 Durable 也有交集。 [Harness 委托与日志](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-harness/src/main/java/io/agentscope/harness/agent/HarnessAgent.java#L285-L309) · [本项目会话写权](../design/00-architecture.md#42-所有权与租约) · [本项目执行提交关口](../design/00-architecture.md#agent-step-loop) |
| Durable | Manager 的持久受理、排队、控制与观察，加上 Runner 的执行租约、恢复位置和接续 | 上游 `DurableRuntime` 既提供操作面，也认领和推进原 Turn。`AgentScopeAdapter` 将日志、检查点和外部执行接进原生循环。`AgentScopeExecutionHost` 与 `SessionBackend` 更接近本项目 `SessionHost` 的执行治理职责。设计 13 将业务控制记录交给 Manager，将执行与会话写权留在 Runner。 [Runtime](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-runtime/src/main/java/io/agentscope/durable/DurableRuntime.java#L1008-L1081) · [原生执行宿主接口](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-core/src/main/java/io/agentscope/core/agent/AgentExecutionHost.java#L30-L52) · [设计 13 写权和模块分工](../design/13-persistent-agent-platform.md#architecture) |
| AgentScope 应用层 | Manager 的 Goal、Plan、Schedule、业务触发、验证、发布与投递，及业务适配器 | 文章 §04 将事件关联、未来业务行动和用户通知交给宿主应用。点滴的正式记录、授权及发布收据仍由 RecordService 等业务权威裁定。beta2 发布说明明确，beta1 的 AgentScope Service 和 control-plane 模块已移出源码树。 [文章 §04](https://java.agentscope.io/v2.1.0-beta2/zh/blogs/agentscope-durable) · [beta2 升级说明](https://github.com/agentscope-ai/agentscope-java/releases/tag/v2.1.0-beta2) · [设计 13 平台边界](../design/13-persistent-agent-platform.md#scope) |

上游 `Session` 是业务会话和 Thread 的容器，`Thread` 同时承载原生历史、固定 Agent 定义和串行队列，在职责上更接近本项目现在的 `Session`。上游 `Turn` 是可独立查询和控制的逻辑工作，接管后仍沿用原 ID，原生调用产生新的 `Run` / `Step`。设计 13 的业务 `Task` 可跨多个 `Run`，一次 `Run` 首版可关联一个 Runner `Turn`。上游 `Turn` 的身份生命周期更接近其中一项已受理工作，设计 13 的 `Task` 还可另含业务验证与交付。 [上游资源模型](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable.md#L19-L38) · [设计 13 资源模型](../design/13-persistent-agent-platform.md#api-and-state)

## 2. AgentScope Durable 的技术实现

### 2.1 受理、调度与原生恢复

1. **受理和控制。** 同一个 Thread 以 `requestId` 去重，同键同操作与输入可查回原回执，输入改变则冲突。`submit` 排队新 Turn，`steer` 给原 Turn 增加待应用输入。队首等待或暂停会挡住同 Thread 的后续任务。插话、暂停和取消有受理与生效两层事实。插话在原生安全边界生效，已启动的工具仍需确认实际结果。不同 Thread 可并行，可由 `DelegationExecutor` 将父调用与已受理的子 Turn 关联。Thread 的上下文独立，工作区、文件与凭据的共享由应用单独配置。 [控制与回读 API](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable.md#L146-L216) · [委派实现](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-runtime/src/main/java/io/agentscope/durable/DelegationExecutor.java)
2. **认领与防迟到写入。** `TransactionalSessionBackend` 检查队首任务、适用的派发代次、到期时间和当前持有者，事务内增加 Thread 的租约世代。运行时续约，在失权时中断原调用。唤醒消息帮助发现就绪工作，持久就绪索引、过期租约扫描和派发补偿承接消息丢失以及进程突然退出。执行接管要求同一持久状态和兼容的定义、工具、检查点与工作区。 [认领事务](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-runtime/src/main/java/io/agentscope/durable/TransactionalSessionBackend.java#L1845-L1913) · [唤醒与定期扫描](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-runtime/src/main/java/io/agentscope/durable/DurableRuntime.java#L708-L756)
3. **把执行接点接入原生循环。** `AgentScopeAdapter` 可从全新的 ReAct 或 Harness Builder 构建执行实例，注入本次调用的 `BackendThreadJournal`。日志回放检查 checkpoint 版本和事件边界，恢复模型或工具后的逻辑位置。原生事件、工具意图、结果应用和信号应用在对应检查点提交时一起保存，持久化位置由租约保护。Harness 的工作区可绑定版本，接管者能重新打开原资源。这里恢复的是已提交的逻辑状态，新进程会重建执行。 [适配器装配](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-adapters/durable-adapter-harness-agentscope/src/main/java/io/agentscope/durable/agentscope/AgentScopeAdapter.java#L277-L420) · [日志恢复](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-adapters/durable-adapter-harness-agentscope/src/main/java/io/agentscope/durable/agentscope/BackendThreadJournal.java#L130-L182) · [日志与检查点提交](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-adapters/durable-adapter-harness-agentscope/src/main/java/io/agentscope/durable/agentscope/BackendThreadJournal.java#L536-L621)

### 2.2 哪些事实可以接回

| 中断位置 | 上游接续语义 |
| --- | --- |
| 已受理，客户端未收到响应 | 用同一 Thread、`requestId` 和输入找回原 Turn，或者直接查询已知 Turn。 |
| 模型完整回复已经提交 | 恢复后读取该回复并继续处理工具或终态，省去这轮模型调用。 |
| 模型可能已收到请求，完整回复未提交 | Brain **直接调用模型**时，恢复可能从该轮恢复点再次请求模型，未保存的回复可能变化。可选 **ModelWorker** 有独立执行账本。原 Turn 仍有效时，后继 Worker 尝试认领租约已过期且已登记开始的调用，会将其记为不可重试的 `UNKNOWN`。已明确分类为可重试的失败按累计预算和退避处理。 |
| 工具可能已启动，结果缺失 | 沿稳定 `executionId` 查询原操作。可以取回已完成结果，或在远端有明确幂等合同时按原身份重投。证据不足保留 `UNKNOWN`，由获准的主体核实。取消请求受理和远端停止也分别记录。 |
| 工具已有持久结果，Agent 尚未消费 | 可以补发或读取原结果。核对是否已应用，再把结果加入原 Turn 的上下文并推进检查点。 |

外部系统的实际副作用与框架账本之间仍有故障窗口。消息投递确认只说明传输或持久受理，能否判定外部操作已经执行取决于原调用身份、查询合同和实际回执。 [上游故障恢复矩阵](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable-recovery.md#L16-L50) · [ModelWorker 启动标记与租约](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-runtime/src/main/java/io/agentscope/durable/TransactionalModelExecutionStore.java#L126-L183) · [模型接续故障注入源码](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-adapters/durable-adapter-harness-agentscope/src/test/java/io/agentscope/durable/agentscope/AgentScopeAdapterTest.java#L599)

### 2.3 Brain、Hands 与观察入口

- **Brain 推理，Hands 执行长工具。** Brain 侧 `QueuedExecutor` 先持久化待发命令，Hands 侧 `WorkerRuntime` 配合 `ExecutionStore` 持久受理并认领。Hands 保存结果再回传，Brain 持久去重并按序接收，然后唤醒原 Turn。`SandboxBindings` 保存逻辑工作区与实际 Sandbox 的关联，恢复优先连接原资源、原命令和原产物。产品发给用户的通知有自己的发件箱和收据。 [Brain 命令暂存](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-runtime/src/main/java/io/agentscope/durable/QueuedExecutor.java#L149-L170) · [Brain 接收结果](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-runtime/src/main/java/io/agentscope/durable/QueuedExecutor.java#L328-L413) · [Hands 原生接线](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable.md#L547) · [Sandbox 绑定](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable.md#L1179)
- **部署可以由简及繁。** 本地 `LocalBackend` 使用 SQLite 和文件对象存储，API 与 Brain 可在同一 JVM。分离部署可以让 API 只受理、查读和观察，Brain 显式启动执行循环。上游给出 PostgreSQL 就绪扫描加私有 SSE/HTTP、以及 PostgreSQL 加 RocketMQ 两种路线。MQ 方案的 `RocketMqTurnScheduler` 在提交后派发就绪任务，Brain 成功认领后确认交接。`RocketMqWakeups` 传递变更提示，工具命令、控制和结果有独立通道。生产接入仍由宿主处理鉴权、资源授权、容量与存储。 [部署架构](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable-deployment.md#L1-L56) · [认领后确认交接](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-runtime/src/main/java/io/agentscope/durable/DurableRuntime.java#L1048-L1074)
- **观察重放与执行日志各有用途。** 公共事件支持快照、范围内的持久游标与断点续读，临时 delta 只供实时预览。观察断开后状态仍由原 Turn 推进。原生日志和私有检查点为执行接续服务，客户端以公开投影为准。上游跨实例示例中，PostgreSQL 提供持久事件及通知，Redis Pub/Sub 提供可丢的跨实例预览。 [公共 SSE 与存储](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable-deployment.md#L58-L69) · [独立观察 API](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable.md#L951)

Quickstart 脚本检查两个进程能用同一请求身份取回已完成的 Turn，第二次模型调用数为零。中途接续另有故障注入断言，包括完整模型回复落盘后免重发，以及在两个进程的 Run 中给原 Turn 应用一次工具结果。上述材料提供可核对的测试范围，本轮调研未执行这些用例。 [Quickstart](https://github.com/agentscope-ai/agentscope-java/tree/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-examples/durable/integrated/quickstart) · [Sandbox 示例](https://github.com/agentscope-ai/agentscope-java/tree/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-examples/durable/integrated/tool-in-sandbox) · [跨进程工具结果接回断言](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/durable-adapters/durable-adapter-harness-agentscope/src/test/java/io/agentscope/durable/agentscope/HarnessExternalToolProcessRecoveryTest.java#L184-L224)

## 3. 设计 13 值得完善的地方

设计 13 已经选定三层收据、领取世代、会话单写权、未知派发待核、持久等待、控制容量、来源撤权、独立验证与发布。借鉴的重点是把这些边界变成可以按故障位置核查的合同。首版采纳范围及后续候选以设计 13 为准。 [设计 13 一致性与恢复](../design/13-persistent-agent-platform.md#execution-recovery) · [首份实施规格范围](../design/13-persistent-agent-platform.md#92-首份实施规格的范围) · [Runner 后续候选](../design/13-persistent-agent-platform.md#runner-durable-candidates)

### 3.1 13-A 先明确各类接续，再固化故障验收

| 情形 | 对照当前实现与设计 13 |
| --- | --- |
| 页面或 SSE 断开 | 查原快照和持久事件，复用同一任务身份。设计 13 要求快照和覆盖游标采用同一一致性读取边界，游标过期或范围不匹配时重新核权并取快照。现有 `POST /sessions/:id/resume` 的行为是读取快照。 |
| Manager 未收到 Runner 的受理回包，或领取者失联 | 复用原执行键查原 Run，分清明确未登记、已登记但确证未派发、可能已派发和已提交结果。只有关闭旧世代且证据齐备，才按设计 13 重新选路或新建关联尝试。 |
| Task 已进入业务等待 | 到期、审批、资料或外部事件按原 Wait 接回 Task。重新核对计划和授权后安排后继有界 Run。 |
| Runner 在 Turn 内中断 | 当前 Host 在合法接管后修复并终结旧 Turn。未来若要继续同一 Turn，需要可驱动原生执行的检查点合同和独立验收。 |

13-A 用故障矩阵验证 Manager 与 Runner 交接。用预登记 Session、固定无工具、短上下文、FakeVendor，从公开入口验证以下事实。现有 Host 会在 Turn 的幂等回执提交前进入预检压缩，适用时可能调用摘要模型。若开启这条路径，执行操作须在预检之前具名登记，摘要与主模型各有实际派发证据。 [现有快照入口](../../apps/agent-runner/src/app.ts#L1386) · [预检压缩](../../packages/core/src/session/host.ts#L2724) · [Turn 回执批次](../../packages/core/src/session/host.ts#L2853) · [事务提交](../../packages/core/src/session/host.ts#L2885) · [设计 13 验收](../design/13-persistent-agent-platform.md#acceptance)

| 注入时点 | 应看到的证据 |
| --- | --- |
| 受理已持久提交，回包丢失 | 按原操作只读查回同一 Task / Run，无新增派发。 |
| 原执行未派发，旧世代和相关许可已确认关停 | 依执行记录是否已登记，复用原 Run 改选或创建关联新尝试。旧实例迟到提交或申请新许可被拒。 |
| 模型可能已派发，完整结果或费用仍未知 | 原执行保持待核，自动新增模型请求为零。超时、失联或漏通知可触发核查，结论由执行收据和结算证据给出。 |
| 原 Run 终态与完整候选结果已提交，Manager 尚未推进 Task | 只采用原结果进入验证或交付。按当前计划、授权、来源与受众重新核对，外部投递独立记账。 |

### 3.2 13-B 将业务等待与控制响应落成持久协议

借鉴 AgentScope 对「信号受理」和「已应用」的拆分。将 `Wait` 明确到任务、等待项、计划修订、授权用途、响应主体和期限。用独立操作键记录答复、审批或外部结果，在同一权威提交内消费一次响应并写入唯一可恢复的唤醒事实，由调度器从持久队列重新发现遗漏唤醒。覆盖回复重复、迟到、重启及取消或撤权竞态，分别观察受理、应用、拒绝和超期。暂停的回执区分已关闭新准入、执行已停在安全边界，取消的回执也要区分已受理和在途已结算。原 Run 的本地执行实际关闭后释放名额，已经派发的工具或未知用量继续独立结算。现有 Turn 内审批会在失权修复时过期，跨重启的业务审批由这一层建立独立身份。 [上游公开控制合同](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/agentscope-durable/protocol/public-interaction-contract.en.md#L113-L151) · [设计 13 的持久等待](../design/13-persistent-agent-platform.md#durable-wait) · [现有 Host 故障语义](../design/00-architecture.md#43-故障场景)

对点滴而言，等待用户补资料沿原 Task 接回，下一周的周报由 `Schedule` 触发新的窗口 Task。报告生成后如果指标记录已经更正，按 RecordService 的窗口修订与发布收据裁定，保留原执行和费用证据，禁止把旧产物当作当前报告发布。这个场景能同时验证应用层长期目标、运行时等待和业务发布的分工。 [点滴长期目标流程](../design/13-persistent-agent-platform.md#72-点滴长期目标与第二租户) · [来源与在途结算](../design/11-source-context-invalidation.md#execution-settlement)

### 3.3 需求明确后评审 Runner 的 Turn 内续接与长工具

- **先挑一个逻辑关口。** 候选是「完整模型结果已提交，工具还未开始」或「工具结果已提交，下一轮模型还未开始」。本项目已经持久记录模型事实、审批、工具开始、canonical 工具结果和 Turn 终态，可在这些关口上补充明确的推进位置。要定义检查点 schema、引擎与能力版本、上下文和来源代际、待处理控制、稳定 step/dispatch 身份及累计预算。恢复前仍核当前授权、来源、容量和 MySQL 会话写权。版本不兼容、来源不可证或费用/外部效果不明进入待核。上游直连模型恢复时可重发的语义，与本项目的未知费用门禁不同。 [现有提交边界](../design/00-architecture.md#agent-step-loop) · [未知结算](../design/13-persistent-agent-platform.md#runner-takeover) · [来源派发门禁](../design/11-source-context-invalidation.md#execution-settlement)
- **有独立长工具，再评审 Brain 和 Hands 分离。** 定义稳定 `executionId`，分别持久化调用意图、Hands 受理/开始、结果、Agent 消费与取消确认。执行器要能查询原动作，必要时沿用原 Sandbox、资源绑定和版本化产物。在重复、乱序、回执丢失、Worker 重启和远端无法查证等条件下验收。首版沿设计 13 验证 MySQL 事务、到期扫描与对账，传输形态依据负载和故障隔离实测。 [Manager 调度设计](../design/13-persistent-agent-platform.md#manager-scheduling) · [上游工具故障矩阵](https://github.com/agentscope-ai/agentscope-java/blob/653e23a98a704c3dd2c2b6628e0c3ea788edf285/docs/dev/zh/docs/harness/durable-recovery.md#L26-L49)
- **并行上下文由具体用例驱动。** 独立审查可以先用另一个获授权的 Session 和一份固定版本的只读产物，Manager 用 Task 关联两条执行。确有需要共享会话外壳、支持多个独立队列时，再定义 Thread 的授权、上下文和共享文件边界。 [设计 13 的多实例选路](../design/13-persistent-agent-platform.md#replica-routing) · [上游 Thread 示例](https://java.agentscope.io/v2.1.0-beta2/zh/blogs/agentscope-durable)

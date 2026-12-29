# 设计规范索引

本目录描述当前实现的架构、合同与限制，并单独标明后续规划。运行版本、具名验收、分源验证及原失败统一见 [PROGRESS](../PROGRESS.md)；本目录文档修改不形成新binary验收，也不授权升级、迁移、清理或真实模型调用。

文中状态统一按以下含义读取：

| 状态 | 含义 |
| --- | --- |
| 已实现并具名验收 | 有实际实现且对应本地/CI证据，仅封闭明示协议、环境与用例范围 |
| 受限实验/夹具 | 显式非生产fake、fixture或观察协议，不替代真实远端执行/云证明 |
| 待验 | 实现或交付包已存在，但目标环境、兼容、容量或其它指定证据未完成 |
| 规划 | 尚未交付实现，或业务/资源责任仍待确认 |
| 历史/已取代 | 时间点方案、旧状态或旧验收；不得覆盖当前事实，旧receipt与安全契约仍保留 |

建议先读架构，再按任务进入对应主题，无需按迁移编号阅读当前设计。

[设计 13 持久化智能体平台](13-persistent-agent-platform.md)与[设计 14 多租户连接器](14-connectors.md)的方案设计已阶段性收口，暂不启动开发。后续按[对应功能的 TODO](../PROGRESS.md#personal-agent-design-priority)查阅[共享职责](13-persistent-agent-platform.md#shared-delivery-work)、[14-A 公共合同](14-a-connector-contracts.md#interfaces)和[日历推演](../research/42-calendar-reminders-scenario-review.md)。

| 主题 | 当前规范 | 范围与边界 |
| --- | --- | --- |
| 总体架构与阶段 | [00 架构](00-architecture.md) | 两服务、[分层与轻/重池](00-architecture.md#current-layered-architecture)、authority、turn/loop/SSE/context行为图、职责与实现/规划边界 |
| 身份与权限 | [01 身份鉴权](01-identity-and-auth.md) | trusted caller/端用户token、service/admin/user/operator；IdP真实网络与撤权时效待验 |
| 真实子任务 | [02 Subagents](02-subagents.md) | 根authority、child映射/审批/预算/唯一计费；不恢复未知副作用 |
| 信任与攻击面 | [03 威胁模型](03-threat-model.md) | 入站、出站、凭据目的、mandatory approval、取消与源身份；非生产fake与真实网络分开 |
| 数据与恢复 | [04 生命周期](04-data-lifecycle.md) | tombstone、usage、T1/T3、Blob/outbox、checkpoint/selected/R1；全域completion=false |
| BYOK责任 | [05 凭据责任](05-credential-responsibility.md) | 本系统副本与客户厂商撤销分开；不伪造远端ACK |
| 观测与遥测 | [05 可观测性](05-observability.md) | 安全日志/trace/L0、writer与v2 capture；处置/完整平台/生产待验 |
| HTTP扩展与OAuth | [06 MCP](06-mcp.md) | 固定/受管scope、OAuth/pool/progress/stateful/显式DCR；完整兼容与stdio未完 |
| 普通DELETE保留 | [06 30天来源](06-session-delete-grace.md) | 0050/0051可信来源/post-COMMIT floor；内容purge不开启 |
| 文本技能 | [07 Skills](07-skills.md) | 静态/受管SKILL.md、version/pin/typed历史；脚本/resources/物理清理未完 |
| 策略与观察 | [08 Hooks](08-tool-hooks.md) | operator、tenant observer v2、固定lifecycle/middleware；不加载任意tenant代码 |
| 模型资源治理 | [09 Gateway](09-provider-gateway.md) | quota/pool/breaker、已证明未派发fallback、usage/unknown；非金融hard cap |
| 现有 API 接入与上下文 | [10 业务任务、上下文与可选编排](10-task-context-and-orchestration.md) | Session/Turn 直连接入、App 映射与业务保存、Runtime 创建核对和上下文约束，以及[客户端投影与聊天动作](10-task-context-and-orchestration.md#chat-client-projection)；平台目标与调度见[设计13](13-persistent-agent-platform.md) |
| 来源绑定与失效首包（规划） | [11 来源上下文失效](11-source-context-invalidation.md) | 已确认保守整代隔离与保留SSE；新opt-in、单owner、文本来源、固定无工具agent是推荐最小范围，来源控制、状态/协议、读取恢复、结算和验收均未实现 |
| 轻池资源准入（规划未实现） | [00 §9 总入口](00-architecture.md#light-pool-resource-admission) → [12 详细合同](12-light-pool-resource-admission.md) | runner本地资源准入、tenant份额隔离与工具预算的最小方案；有界拒绝不等于强公平或生产容量保证，待办见[PROGRESS](../PROGRESS.md#light-pool-resource-admission-plan) |
| 多租户持久化智能体平台（首版设计方向已确认，规划未实现） | [13 持久化智能体平台主设计](13-persistent-agent-platform.md) | 拟加独立 `agent-manager`，负责目标、任务与调度。按[阶段启动条件](13-persistent-agent-platform.md#slice-entry-gates)推进，记录型场景另读[客户端状态](10-task-context-and-orchestration.md#record-client-projection)、[后台委托](01-identity-and-auth.md#background-delegation)、[窗口证据](13-persistent-agent-platform.md#record-window-evidence)及[数据生命周期](04-data-lifecycle.md#record-agent-data-lifecycle)。详细协议与发布待评审 |
| 主动性与个人记忆（规划） | [13 四类场景](13-persistent-agent-platform.md#proactive-scenarios) · [Manager 与 Memory](13-persistent-agent-platform.md#manager-memory) | [Reactive Loop](13-persistent-agent-platform.md#reactive-loop) 处理明确变化，[Reflective Loop](13-persistent-agent-platform.md#reflective-loop) 定期发现值得跟进的事项。两者共用[触达与反馈规则](13-persistent-agent-platform.md#attention-and-feedback)，按[能力分项验收](13-persistent-agent-platform.md#proactive-acceptance) |
| 13-A 持久受理与执行交接（规格已冻结，未开发） | [021 变更](../../changes/021-persistent-agent-handoff/change.md) · [详细设计](../../changes/021-persistent-agent-handoff/design.md) | [规格](../../changes/021-persistent-agent-handoff/spec.md)与[故障验收计划](../../changes/021-persistent-agent-handoff/test-plan.md)限本机合成身份和 FakeVendor。包含三角色交接、受管会话、预算、权限与恢复 |
| 持续运行与跨端答复（规划） | [研究 18](../research/18-always-on-agents.md) · [收件与分流](13-persistent-agent-platform.md#wake-routing) · [跟进与等待](13-persistent-agent-platform.md#follow-up-timers) · [答复与激活](13-persistent-agent-platform.md#activation-decision) · [本人卡片](14-a-connector-contracts.md#reply-actions) | [近期交付](13-persistent-agent-platform.md#recent-deliveries)、[受管输入](13-persistent-agent-platform.md#run-context)与[多日回放](13-persistent-agent-platform.md#proactive-replay)。[待办与责任方](../PROGRESS.md#always-on-follow-up) |
| 个人助手长期意图与变更（规划） | [四个场景推演](13-personal-agent-scenarios.md) · [共享工作与验收](13-persistent-agent-platform.md#shared-delivery-work) · [计划交接](13-persistent-agent-platform.md#intent-changes) | [提及对象](13-personal-agent-scenarios.md#watch)、[早报替代](13-personal-agent-scenarios.md#briefing)、[调整和记忆](13-personal-agent-scenarios.md#reflection)、[反向验证](13-personal-agent-scenarios.md#findings) |
| 多租户连接器（方案 C，规划未实现） | [14 连接器设计](14-connectors.md) · [13 功能依赖](13-persistent-agent-platform.md#feature-dependencies) | [可选部署](14-connectors.md#deployment)、[MCP 分工](14-connectors.md#mcp-boundary)、[凭据归属](14-connectors.md#credential-ownership)、[会话隔离](14-connectors.md#session-isolation)、[日历](14-connectors.md#calendar)、[飞书](14-connectors.md#feishu)、[跨来源早报](14-connectors.md#combined-briefing)、[订阅恢复](14-connectors.md#subscription-recovery)、[后续 TODO](14-connectors.md#roadmap) · [调研复审](../research/17-personal-agent-connectors-review.md) |
| 连接器公共合同（规划未实现） | [14-A 公共合同与多租户隔离](14-a-connector-contracts.md) | [逐跳鉴权](14-a-connector-contracts.md#identity)、[入口准入](14-a-connector-contracts.md#scoped-entry)、[结果隔离](14-a-connector-contracts.md#scoped-output)、[服务接口](14-a-connector-contracts.md#interfaces)、[后台与交付](14-a-connector-contracts.md#background)、[许可与回执](14-a-connector-contracts.md#receipts)、[源码与增量](14-a-connector-contracts.md#reuse)、[验收标准](14-a-connector-contracts.md#acceptance) |
| 手机日历前台只读（规划未实现） | [14-B 本机忙闲查询](14-b-device-calendar.md) | [授权](14-b-device-calendar.md#authorization)、[设备领取](14-b-device-calendar.md#invocation)、[回传](14-b-device-calendar.md#result)、[异常与隔离](14-b-device-calendar.md#isolation)、[源码增量](14-b-device-calendar.md#reuse)、[验收](14-b-device-calendar.md#acceptance) |
| 飞书前台只读（规划未实现） | [14-C 单文档评论](14-c-feishu.md) | [账号授权](14-c-feishu.md#authorization)、[调用](14-c-feishu.md#invocation)、[结果覆盖](14-c-feishu.md#result)、[异常与隔离](14-c-feishu.md#isolation)、[源码增量](14-c-feishu.md#reuse)、[验收](14-c-feishu.md#acceptance) |
| 14-D 日历后台提醒（规划未实现） | [同意同步](14-d-calendar-reminders.md#authorization) → [定时与等待](14-d-calendar-reminders.md#trigger) → [收件箱](14-d-calendar-reminders.md#delivery) | [六个关键问题](../research/42-calendar-reminders-scenario-review.md#decisions) · [隔离和恢复](14-d-calendar-reminders.md#isolation) · [复用及增量](14-d-calendar-reminders.md#reuse) · [验收](14-d-calendar-reminders.md#acceptance) |
| 14-E 飞书持续观察（规划未实现） | [确认订阅](14-e-feishu-watch.md#authorization) → [触发与核实](14-e-feishu-watch.md#trigger) → [提醒](14-e-feishu-watch.md#delivery) | [隔离和恢复](14-e-feishu-watch.md#isolation) · [复用及增量](14-e-feishu-watch.md#reuse) · [验收](14-e-feishu-watch.md#acceptance) |
| 14-F 跨来源早报（规划未实现） | [组合授权](14-f-combined-briefing.md#authorization) → [两路取证](14-f-combined-briefing.md#trigger) → [联合交付](14-f-combined-briefing.md#delivery) | [隔离和恢复](14-f-combined-briefing.md#isolation) · [复用及增量](14-f-combined-briefing.md#reuse) · [验收](14-f-combined-briefing.md#acceptance) |
| 工具调用与上下文恢复（P0-0 阶段性收口，未实现） | [15 工具调用身份、结果一致性与上下文恢复](15-tool-execution-consistency.md) · [现状与限制](00-architecture.md#tool-result-history-risk) | [研究 19～41](../research/README.md#runtime-tool-findings) → [调用身份](15-tool-execution-consistency.md#call-identity) · [派发与结算](15-tool-execution-consistency.md#model-dispatch) · [审批](15-tool-execution-consistency.md#approval-lifecycle) · [动态等待](15-tool-execution-consistency.md#dynamic-waits) · [存储升级](15-tool-execution-consistency.md#storage) · [旧记录与压缩](15-tool-execution-consistency.md#history) → [验收矩阵](15-tool-execution-consistency.md#acceptance) · [补充矩阵](15-tool-execution-consistency.md#additional-acceptance) · [022 v1 决策](../../changes/022-tool-execution-consistency/change.md#questions) · [逐组夹具](../../changes/022-tool-execution-consistency/test-plan.md#cases) · [暂缓的实施 TODO](../PROGRESS.md#tool-history-follow-up) |

当前操作入口见[运维索引](../operations/README.md)、[HTTP体验](../operations/http-experience.md)、[schema bootstrap](../operations/schema-bootstrap.md)和[初版部署](../operations/initial-production.md)。架构/生命周期/观测中的旧流水全文见[历史索引](../history/2026-10-25/README.md)；review/research同样是时间点资料，不能作为当前待办或验收结论。

所有专题共享的门禁：0037 grant硬拒、0054 original-primary-only destructive、旧receipt不重签/unknown不提升、适用功能production拒绝、外部删除/自动清理off与completion=false；旧writer先实际排空，独立迁移/strict verify、forward-fix。安全门禁与长期未完范围不因文档精简缩减。

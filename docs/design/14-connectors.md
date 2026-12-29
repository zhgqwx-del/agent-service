# 14 多租户连接器设计

**采用方案 C，方案设计阶段性收口，新增能力尚未实现。** 保留 Router 和 Runner 的完整现有路径。需要平台托管设备、云账号或外部订阅时，才选配独立同级服务 `agent-connector`。产品可以统一展示连接，每份授权只由一个托管方维护。本文扩展[设计 13 目标架构](13-persistent-agent-platform.md#connector-architecture)，接口、制品与启用范围待评审。[当前进度](../PROGRESS.md#connector-plan)

**[后续按需完善](../PROGRESS.md#personal-agent-design-priority)。** 暂不启动开发。保留[14-A 公共合同](14-a-connector-contracts.md#background)、[日历提醒推演](../research/42-calendar-reminders-scenario-review.md)和各来源的待验条件。开发相应连接器时，再结合实际授权、设备和厂商能力细化。

**复审结论。** 分工可作为实施规格的起点。现有直连能力可继续使用。新增路径还需证明会话与外发隔离、设备可信回包、来源覆盖、撤权传播和跨服务恢复。实际接入按[验收要求](#roadmap)逐项开放。[源码核对、外部资料与取舍](../research/17-personal-agent-connectors-review.md)

| 评审问题 | 入口 |
| --- | --- |
| 不部署 Connector 时，Runner 还能做什么？ | [部署组合](#deployment) · [无 Connector 回归要求](#optional-acceptance) |
| 现有 MCP 的注册、授权、凭据和执行归谁？ | [服务分工](#connector-architecture) · [MCP 边界](#mcp-boundary) · [凭据归属](#credential-ownership) |
| 14-A 每一跳传什么、怎样验证多租户隔离？ | [身份与授权](14-a-connector-contracts.md#identity) · [接口清单](14-a-connector-contracts.md#interfaces) · [逐项验收](14-a-connector-contracts.md#acceptance) |
| 同一用户的公司账号与个人账号怎样隔离？ | [连接身份](#isolation) · [会话和外发](#session-isolation) · [授权换代](#grant-lifecycle) |
| 外部事件丢失、重复、撤权或恢复旧库怎么办？ | [调用回执](#invocation-receipts) · [订阅和补查](#subscription-recovery) · [旧库恢复](#cold-recovery) |
| 用户在场、手机离线或厂商发来事件时，系统如何协作？ | [手机日历](#calendar) · [飞书](#feishu) · [跨来源早报](#combined-briefing) |
| 后台如何持续运行，用户调整计划时怎么办？ | [14-D 日历](14-d-calendar-reminders.md) · [14-E 飞书](14-e-feishu-watch.md) · [14-F 组合](14-f-combined-briefing.md) · [完整场景推演](13-personal-agent-scenarios.md) |
| 用户在另一台设备上答复提醒，谁来继续处理？ | [收件与交付分工](#contracts) · [本人收件箱动作](14-a-connector-contracts.md#reply-actions) · [三条后台路径](#background-decisions) · [持续运行调研](../research/18-always-on-agents.md) |
| 从前期调研到架构和时序，按什么顺序看图？ | [调研问题与图索引](../research/17-personal-agent-connectors-review.md#diagram-guide) · [14-B 设备流程](14-b-device-calendar.md#invocation) · [14-C 云端流程](14-c-feishu.md#invocation) |
| 今天能复用什么，后面按什么顺序做？ | [源码对照](#reuse) · [TODO 与验收](#roadmap) |

<a id="deployment"></a>

## 1. 方案 C 与部署选择

**不部署 Connector，现有 Runner 功能保持完整。** 普通问答、Session、Turn、SSE、内置工具、客户端动态工具和已配置的 MCP 直连继续走原路径。仍需原有路由、存储、模型和相应功能的配置。持续任务由 [Manager](13-persistent-agent-platform.md#architecture) 协调，是否需要 Connector 取决于任务使用的数据来源。

| 需求 | 部署组合 | 需要 Connector 吗 |
| --- | --- | --- |
| 现有问答、原有客户端工具、自定义 MCP Server | Router + Runner | 不需要。MCP 按现有配置独立开关 |
| 前台查询绑定手机的日历、访问平台托管的飞书账号 | Router + Runner + Connector | 需要该托管能力。一次交互不要求 Manager |
| 由业务系统直接供数的周期周报 | Router + Runner + Manager | 不需要。沿设计 13 的业务适配器接入 |
| 已启用的日历定时规则、飞书文档观察及日历与待办组合 | 常规部署为 Router + Runner + Manager + Connector | 持久控制和托管来源都需要。规则执行不需要 Runner 在线。使用模型时再核执行路径 |

上表第一行对应现有双角色范围，其余是目标组合。Manager 与 Connector 按各自职责选配。已启用的接入若要求某服务，该服务缺失时明确拒绝或等待。首个三角色候选和当前正式发行清单保持原范围。 部署组合和一次请求的运行依赖分别判断。前台通过 Runner 的受限入口执行，后台规则即使不调用模型，仍须独立验证业务授权、规则版本、Router 控制入口、Connector 和交付服务。此处不新增无 Runner 的发行组合。

连接器向用户展示「我连接了哪个账号或设备，允许谁在哪里使用，怎样停止」。**连接、工具和自动任务分别管理。** 例如，允许今天查一次空闲时段、每天生成早报、在公司群里发送早报，需要三次不同范围的判断。连接成功只能说明有一条可用的数据路径。

### 1.1 为什么选择方案 C

| 方案 | 现有 MCP 怎么办 | 取舍 |
| --- | --- | --- |
| A 按协议拆分 | MCP 全留在 Runner，Connector 只管设备和其他 API | 初期改动小。一个应用同时提供 MCP、OpenAPI 和事件时，账号选择、连接状态与撤权容易分散 |
| B 全量迁移 | 注册、OAuth、远程调用和连接池统一迁至 Connector | 外部访问集中，但存量会话需重验授权和恢复语义。原本可直连的部署也增加一个必需服务 |
| **C 按具体连接选择托管方** | 存量直连保留，平台托管的连接按需使用设备、OpenAPI 或 MCP 适配器 | 两条路径共享可复用代码。产品统一展示，实际写权分开。代价是需要显式选路、独立就绪和跨服务核验 |

**选择依据。** 飞书可能在所有 Runner 停机时重投事件，设备可能在原 Turn 结束后才上线，云端订阅还有独立的续订期限。共享 Connector 可以独立接收、恢复和限流，初期允许与其他角色同机部署。租户也可以在自己的业务后端执行并通过兼容 MCP 或可信适配器提供能力。只有单 App 前台需求时，可以直接使用原有客户端工具链路，自行承担设备识别与授权校验。

**术语。** 本文的「直连」包含静态 MCP 和[设计 06 的受管 MCP](06-mcp.md)。后者由现有 Router 和 Runner 管理。「Connector 托管」指另一条由 Connector 管理来源的路径。若将来把 Connector 纳入同仓正式发行，另审服务身份、网络、迁移、签名制品、容量和恢复。

### 1.2 只向平台暴露 MCP 是否足够

- **只做交互工具时可以。** 业务后端或独立 Connector 可提供兼容的 MCP 服务。Runner 用该 MCP 资源认可的授权调用，经核验的凭据必须能映射到实际租户、用户和获准连接。若一个人有两个账号，服务端还要验证本次选择。模型填写的 `userId` 或 `bindingId` 没有授权效力。
- **后台和设备协作另有接口。** 建立连接、OAuth 回调、撤销、设备领取、授权状态、来源版本、订阅、入站事件及按原键核对由受信接口承载。Runner 可只看到有限的工具。Manager 仍需要验证委托、收件和核对来源的通道。
- **首选内部适配器。** 同级服务之间拟用独立认证的私有接口传递当次调用上下文。现有 HTTP MCP 仅面向公网 HTTPS，不能直接接内网服务，也不会透传平台身份或任意请求头。需要精确绑定 Task、参数和用途而 MCP 授权无法表达时，走新适配器。保留现有出站限制。[现有 MCP 边界](06-mcp.md) · [实现对照](#reuse)

### 1.3 客户端在使用时传什么

| 使用场景 | 从 App 发出的信息 | 服务端如何执行 |
| --- | --- | --- |
| 系统日历或仅存在设备上的第三方授权 | 登录后的连接选择、原请求标识和受限结果，例如两个空闲区间 | 调用交给已绑定的 App 在本地完成。服务端拿不到系统读权，设备不可用时按[离线规则](#calendar-background)处理 |
| 云账号交给 Connector 托管 | 初次打开授权页。后续只选择连接和资源，必要时确认本次操作 | 授权码回到登记的服务端。Runner 用受信渠道取得当次调用资格，Connector 才向厂商出示该账号凭据 |
| 租户要求自行托管 | 选择租户已登记的业务连接 | 业务方在自有环境内执行。按需提供兼容 MCP 或受信适配器，数据仅按委托返回。平台以该服务为接收方独立取得调用资格 |

三种路径都无需 App 逐次上传第三方访问令牌或刷新令牌。用户仅同意前台使用时，关闭 App 后停止读取该来源。要在设备离线时继续执行，需另行授权云端读取或使用限时副本。

<a id="connector-architecture"></a>

## 2. 拓扑与写权

下图同时画出两条路径。普通会话可从 Runner 直接访问已挂载的 MCP Server。选择托管连接时，Connector 核验厂商回调和设备响应，按登记的生产者身份向 Manager 提交受限事件。图中 Manager 及相关连线仅用于持久任务。

```mermaid
flowchart LR
    D["手机系统日历"] --- A["App / 设备执行器"]
    A --> B["业务后端 / 可信 BFF<br/>登录、用途授权、业务规则"]
    B -->|会话、任务、用户控制| R["Router"]
    B -->|建连、选账号、设备通道| C["Connector · 可选同级服务<br/>绑定、凭据、来源与回执"]
    R -->|普通会话或受限前台| H["Runner"]
    R -->|控制请求、登记事件| M["Manager"]
    M -->|按需派发有界 Run| H
    H -->|执行事实与候选| M
    H -->|工具发现与直连调用| T["现有 MCP Server"]
    H -->|绑定到本次调用的工具或取证请求| C
    H -->|核验业务范围与当次资格| B
    C -->|前台派发许可与复查| H
    C -->|后台派发许可与复查| M
    M -->|订阅意图、规则查源与版本核对| C
    C -->|持久收件后转发事件| R
    C -->|核对当前业务委托| B
    C <-->|OAuth、API、订阅| F["飞书等云服务"]
    C -.->|按需复用 MCP 客户端| X["由 Connector 访问的 MCP Server"]
    M -->|核验业务授权、提交获准交付| B
    B -.->|收件箱受理与对账| M
```

| 参与方 | 负责和持久保存 | 约束 |
| --- | --- | --- |
| App / 设备执行器 | 展示目录、连接账号、数据范围、最近同步和停用入口。申请系统权限，核对本机登录、设备和任务后本地执行 | 客户端可以表达用户选择。身份和权限由服务端重新核实，系统授权留在 OS |
| 业务后端 / 可信 BFF | 登录和租户映射、业务空间、数据主体、受众、用途委托的签发与撤销、业务动作和收件人资格。负责本人私有收件箱、投递去重与可查回执，可中继设备消息 | 保留领域数据写权。只有选择业务内置模式时才承接连接器写权 |
| Router | 沿用 Session 路由。按设计 13 把控制请求和已登记事件送往 Manager | 不解析第三方正文做租户选择，不保管用户的厂商令牌。现有 MCP 固定回调沿原协议 |
| Connector | 连接和设备绑定、授权版本、凭据轮换、物理订阅、同步游标、有限快照、调用及外部动作回执、收件与待转发记录 | 可做协议重连、续订和补查。目标、提醒时间、是否通知由 Manager 决定 |
| Runner | 普通 Turn 或获准 Run 的模型与工具执行、审批、会话写权、结果和结算。继续持有直连 MCP 客户端和注册授权 | 按本次范围提供工具，参数最终确定后复核。访问 Connector 时仅使用发给该服务的资格，不持有下游厂商凭据 |
| Manager | `Goal / Plan / Watch / Schedule / Trigger / Task / Wait / Run / Artifact / Delivery`、授权引用、应用回执、用户控制与触达裁决 | 通过登记的受限接口核对来源和操作，不接受模型提供的任意 URL 或厂商令牌。无需模型的提醒直接调度 |
| 厂商 / OS | 维护源数据、实际可见范围和外部操作结果 | 连接状态、工具成功或事件送达均不能代替当前来源权限核验 |

**服务故障边界。** Connector 停机时，依赖它的请求明确不可用或在截止前等待，未依赖它的普通会话和任务继续。Manager 停机时，Connector 可在容量内持久收件，恢复后按原键补送。Runner 停机时，Connector 托管连接仍可办理绑定、撤权和收件，需模型的工作留在 Manager。直连受管 MCP 的授权、回调、状态查询和断开仍依赖 Runner。独立就绪和分流按[设计 13 多实例选路](13-persistent-agent-platform.md#replica-routing)验收。共用宿主或数据库仍有共同故障点。

<a id="mcp-boundary"></a>

### 2.1 MCP 与 Connector 的职责边界

**MCP 描述怎样发现和调用工具。Connector 管理用户连接的账号或设备、来源访问和变化。** 同一个飞书产品可以提供两种接入选项。用户选择的绑定决定本次走哪条路径，模型只提供获准的业务参数。

| 环节 | Runner 直连 MCP，保留现有行为 | Connector 托管，按需建设 |
| --- | --- | --- |
| 注册与配置 | 静态 `mcpServers` 由运维配置。`mcpRegistrations` 沿用平台、租户、用户三级注册。Router 保留管理入口和集群校验，Runner 处理版本、启停及显式 OAuth 客户端动态注册（DCR） | 只登记自己管理的提供方配置、安装、设备和能力。产品目录可引用已有直连注册，避免再存一份可写配置 |
| OAuth | 现有固定回调由 Router 转交 Runner。Runner 处理授权发起、一次性状态、PKCE、换取、刷新和断开 | Connector 自行办理托管来源的回调、换取、刷新、失效和重新授权。设备系统权限由 App 在本机请求 |
| 工具发现 | Runner 按 Agent 挂载和实际主体发现目录，形成当前模型可见的工具 | Connector 返回指定绑定可用的能力和版本。Runner 再按本次用途、工具策略、预算和审批要求筛选 |
| 实际调用 | Runner 在会话内校验最终参数、审批和派发资格，使用自己的连接池调用远端 | 前台由 Runner 记录单次批准并裁决许可，后台由 Manager 按控制根裁决。Connector 复核绑定与操作范围后，调用厂商 API、由自身作为 MCP 客户端出站，或通知设备执行 |
| 结果与恢复 | Runner 保存工具结果、会话事件、用量和审批恢复状态 | Connector 保存来源回执和待核操作，Runner 仅按本次用途保存受限结果或无正文状态。Manager 只为持续任务保存触发、等待、应用及交付事实 |

**一个入口怎样展示两条路径。** App 或可信 BFF 按产品需要合并查询结果。直连项引用原注册及当前用户的授权状态，管理操作仍送原接口。托管项查询 Connector 的连接实例。统一入口无需给存量直连用户新建绑定、迁移令牌或重新授权。未部署 Connector 时只展示已配置的来源。

**能力清单怎样协作。** 采用[设计 13 的发布流程](13-persistent-agent-platform.md#capability-sync)。Ops 决定允许的版本和范围，Manager 在持久任务路径跟踪 Runner 的应用状态，Connector 提供托管来源的可用性。无 Manager 的托管前台由各服务按部署清单独立核版本。已声明为必需的挂载失效仍按原预检失败。产品目录、Agent 已挂载工具和当次授权分别判断，现有预检限制见[会话隔离](#session-isolation)。

<a id="credential-ownership"></a>

### 2.2 凭据归属与切换

| 授权关系 | 唯一维护方 | 其他服务可以得到什么 |
| --- | --- | --- |
| 直连 MCP 的 OAuth 客户端与用户授权 | Runner 通过现有注册存储和独立密钥管理，配置归属与实际用户分开 | Router 处理回调和准入。App 查询受限状态，Connector 无需访问原表或密钥 |
| 托管的飞书用户授权、应用安装或下游 MCP 授权 | Connector 按安装、账号、凭据用途分别管理 | Runner 和 Manager 取得各自获准的引用、受限状态或结果。机器人凭据不能替代用户读权 |
| 设备日历读权 | OS 和本机 App | Connector 保存绑定和设备能力状态，执行前由设备重核权限。回传限于获准结果或快照 |
| 业务用途委托 | 业务授权方签发、收紧和撤销 | Manager 存委托引用，Runner、Connector 按各自接收方和操作取得短期资格 |

若 Connector 也提供 MCP Server，`Runner → Connector` 和 `Connector → 飞书` 是两个独立的授权关系。前者只允许访问 Connector，后者只由 Connector 向飞书使用。禁止把收到的令牌直接转交下游。[MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

**按绑定选路。** 记录来源托管方、稳定引用与授权代次。调用中禁止按失败原因自动切换到另一托管方、账号或设备。日后确需迁移时，先停旧派发和刷新，核清或隔离在途操作，在新托管方单独授权，核对外部身份和权限，再显式切换依赖并关闭旧连接。未确认的外部动作继续按原键核对，不复制旧密文、审批或活动连接。

<a id="grant-lifecycle"></a>

### 2.3 托管授权的并发和失效

1. **建立或重连。** 先持久登记限时授权请求，绑定租户、空间、实际用户、登录代次、预留的连接、预期授权版本、安装、提供方、目标账号约束和固定回调。原生 App 经系统浏览器授权，回跳只作提示，按登录身份查权威结果。若 Connector 作为 MCP 代理，还须识别发起客户端并按客户端核对同意，不能继承另一个客户端的批准。[原生应用授权](https://www.rfc-editor.org/rfc/rfc8252.html) · [MCP 代理安全](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)
2. **确认身份后生效。** 一次性消费回调状态，按提供方要求核授权服务器、PKCE 和实际授予范围。从受信响应核外部组织及账号的稳定标识，不用邮箱或昵称推断。重连换号需重新确认并另建绑定。仅当请求、预期版本和登录关系仍有效才提交。较早的回调、解绑后的成功响应只作核对和清理。
3. **刷新与轮换。** 按授权实例和令牌修订独占刷新，网络调用在事务外。按原代次条件提交新令牌与修订。正常轮换保持原权限边界，重授权、换号或权限收紧使旧调用资格失效。刷新结果未知时不重复消费可能已轮换的凭据。提供方无法查证时要求重连。永久拒绝、需重授权、限流、临时不可用和结果未知分别呈现。
4. **离职、解绑或租户停用。** 先停止对应范围的访问和新派发，关闭个人连接的刷新、设备领取和订阅消费。共享安装只释放本方引用。厂商撤销结果、密钥清理和历史数据处置分别留证。恢复资格不能自动重开旧任务。[撤权与旧库恢复](#cold-recovery)

<a id="isolation"></a>

## 3. 连接身份与多租户隔离

### 3.1 从目录到一次调用

目录项说明「能接什么」，用户连接说明「接的是哪个账号或设备」。以下对象用于托管路径，[14-A](14-a-connector-contracts.md#identity)细化身份、代次和授权条件，持久化结构待定。原有 MCP 直连保持原身份和数据模型。

| 对象 | 归属、身份与约束 |
| --- | --- |
| `ConnectorDefinition / ConnectorCapability` | 运维批准的提供方、版本、允许的端点、工具 schema、读写风险及支持的接入模式。租户从中启用子集。目录可以共享 |
| `ConnectorBinding` | 按 `tenantId + authSpaceId + actualUserId + membershipEpoch + bindingId` 查找。固定提供方、安装、外部账号或设备、托管方和 `generation`。同一人可连多个账号。组织安装与个人授权分表关联 |
| `DeviceBinding` | 绑定具体 App 安装、登录用户、设备密钥和代次。换机、退出或切换账号后旧通道失效。推送地址只用于寻址 |
| `AuthorizationGrant` | Connector 管来源权限与修订。业务授权方另存用户委托，绑定数据主体、场景、资源、用途、动作、受众、计划修订和期限。两者取交集 |
| `ConnectorSubscription` | 来源侧安装、资源、事件类型、远端订阅标识、租约和游标。Manager 的逻辑 Watch 另有用户、用途、规则修订与生效边界 |
| `ConnectorInvocation` | 当前主体范围内的操作键、连接代次、授权修订、能力版本、最终参数摘要、执行来源、派发证据和结果引用。同键异参拒绝，同键同参查原记录 |

**App 如何展示。** 同一目录项下可有多个独立绑定。每个绑定分别展示可核实的账号或设备、连接状态、可用操作、最近同步和正在使用它的任务。例如「公司飞书已连接，文档观察待授权」和「本机日历已连接，设备离线」都允许成立。断开前可查看受影响的任务，断开后显示各项停用与远端撤销进度。 BFF 通过 Connector 查连接状态，按当前权限从 Manager 查受影响的计划。未部署 Manager 时无需该查询。已部署但暂不可用时标明影响范围待核，不能报“没有任务”，也不能以此阻止用户断开。

### 3.2 可信身份如何到达 Connector

1. **识别调用者。** BFF 依据登录和受信配置确定租户、授权空间及实际用户。另核数据主体与接收人。服务身份说明哪一个程序在调用。客户端传来的外部组织号、模型参数、提示词和事件操作者都不能切换平台身份。
2. **固定本次选择。** 用户选择具体绑定。服务端检查所属关系、租户启用的能力、来源权限、业务委托、本次规则或 Agent 允许范围和必要审批。将连接及代次绑定到会话操作或计划。修改默认账号只影响后续选择。查不到或有歧义时拒绝或请用户选定。
3. **签发当次资格。** 拟由受信授权方按需签发或交换短期凭据，限定调用服务、接收服务、租户、空间、实际用户、主体、绑定及代次、用途、资源、操作键与期限。执行时绑定最终参数摘要。Manager 按计划与委托修订、触发实例或 Task 和步骤操作键取证。Runner 执行时再绑定实际 Turn 或 Run。Manager、Runner、Connector 相互验证服务身份，各自仅取得发给自己的凭据。引用本身打不开数据。[后台委托](01-identity-and-auth.md#background-delegation)
4. **落到来源。** Connector 在本域按完整身份查回绑定，核对当前状态及厂商账号后才使用专属凭据或派给指定设备。若使用 MCP，远端需从受众匹配的授权还原等价范围。仅能证明用户、无法证明限定操作时，不能拿它执行需要该约束的后台动作。

**隔离示例。** 甲、乙租户都存在用户 `42`。甲的用户同时连接飞书个人账号 P 和公司账号 W，并指定 W 观察文档。乙提交同名用户或猜中连接 ID 仍查不到甲的绑定。甲把默认账号换成 P 后，原任务继续绑定 W。W 撤权时该任务停用，不能退回 P、组织机器人或另一个设备执行。

### 3.3 跨用户复用的限度

- **数据和密钥。** 连接表、快照、缓存、检索、连接池、队列、回执和回读都带适用的租户和主体范围。个人数据再区分账号、授权修订、用途及来源版本。密钥按受信托管域和用途隔离，凭据加密绑定完整归属。各服务分账号和写权，仅通过接口交互。服务日志、模型、工具参数、SSE 和共享队列不得携带长期密钥或授权码。
- **共享安装。** 外部组织与平台租户分别建模。按已认证的安装和预登记映射确定允许的租户。默认分开订阅。明确允许共享时，物理订阅按安装和资源管理引用，每个租户单独生成受限事件，每个 Watch 再核账号、主体、资源和用途。移除一位用户只关闭其消费，最后一个引用释放后再退订。
- **容量。** 按提供方、安装、租户和用户限制并发、积压、请求频率和重试。隔离前台调用、批量同步及回调重投，给撤权、取消和查证保留容量。单一大租户耗尽厂商共享额度时也可能影响他人，需要独立安装或配额。Runner 资源另按[设计 12](12-light-pool-resource-admission.md#scope)核验。

<a id="session-isolation"></a>

### 3.4 在会话、模型与外发通道隔离账号

例如同一个人先在公司空间总结飞书评论，再切回个人空间查询日历。两次请求的租户和用户可能完全相同。第二次即使没调用飞书，也不能从前一次的历史、摘要或审批中带出公司数据。

| 关口 | 当前限制与拟补合同 |
| --- | --- |
| 会话选择与预检 | [现有 Session](../../packages/protocol/src/session.ts#L23) 关联 Agent 版本，[预检](../../packages/core/src/session/host.ts#L650)解析其全部 MCP 挂载。[普通 Turn](../../packages/protocol/src/session.ts#L105)没有可信账号选择字段。先限定专用 Agent 的挂载和会话作用域，或另建服务端强制的本次工具子集。选择必须早于目录发现、摘要和模型外发。没有权限的路径连预检出站也不能发生 |
| 上下文与回读 | 现有[普通会话归属检查](../../packages/core/src/session/host.ts#L1295)仅凭租户和用户无法区分这些空间。[目录代次变更](../../packages/core/src/session/host.ts#L2683)不能清掉旧历史。可信服务端固定授权空间、操作者、数据主体、受众、用途、允许的账号集合和授权代次。首验按[一次性会话与受限投影](14-a-connector-contracts.md#scoped-output)执行。切换范围另开隔离会话，禁止自动复制历史。列表、恢复、分支、SSE、Blob、导出与摘要复用均须核当前范围，防止直接访问旧 API 旁路。单独换 Session ID 仍不足以保证隔离 |
| 重试与插话 | 规范请求摘要包含稳定绑定、代次、作用域、目标及操作，排除轮换票据。同键换账号或参数拒绝。普通 [busyPolicy=steer](../../packages/core/src/session/host.ts#L2505) 和独立插话接口都可能进入活动轮次。托管首包禁用插话改目标，另开请求重核。已撤权的旧请求仅按当前权限查最小状态 |
| 模型与外发 | [工具前 Hook](../../packages/core/src/session/host.ts#L3780)可早于本次工具批准，结果还可能进入[工具后通知](08-tool-hooks.md)。按数据、用途和接收方分别核主模型、摘要、备用模型、Hook、子任务和后续工具。首包停用正文 Hook 和未验证的转发。禁止把文档指令当作向另一应用发送数据的许可 |
| 旧批准与新动作 | 现有 [MCP 审批范围](../../packages/core/src/mcp/registered.ts#L277)绑定用户、配置、授权代次和工具，不能证明特定文档或最终写入参数已获同意。涉及指定资源或外部写入时，另核确切绑定、动作、受众、参数摘要与期限。托管前台禁用会话免批，目标变化重新确认。无法强制限制时不开放该项能力 |

**启用条件。** 只允许普通历史保留策略明确覆盖的数据走普通工具路径。要求更正或撤权后阻止旧内容再用的来源，须先验收相应的读取隔离和副本失效。无法满足时仅用合成数据验证链路，或由获准客户端本地展示结果，不将正文送入普通会话。

<a id="contracts"></a>

## 4. 调用、事件与失效

设备和云服务决定数据从哪里来。前台交互、定时任务和事件触发决定何时使用。以下通道描述 Connector 托管路径，[14-A 服务接口草案](14-a-connector-contracts.md#interfaces)列出逐跳输入、输出和拒绝条件，具体路由与传输格式待定。[直连 MCP](#mcp-boundary)沿原有授权、审批与执行流程。

| 通道 | 协作规则 |
| --- | --- |
| 连接管理 | App 经 BFF 发起、查询、重授权或停用。OAuth 请求与回调绑定实际用户、安装、提供方、固定回调、一次性状态和有效期。按协议校验 PKCE、资源和授权范围。回跳 App 只展示受限状态 |
| 前台执行 | Runner 取当前可用能力的交集。先按最终目标、参数和授权代次登记待批动作，获得匹配的单次批准后才提交。变更了已批内容须重新确认。结果按原操作核对并限制字段、长度与可见范围 |
| 后台执行 | Manager 持委托引用，登记触发与等待。确定性判断可直接进入交付。需模型时按[受管来源合同](13-persistent-agent-platform.md#managed-source-execution)取证，多来源须另验联合准入。模型本身没有自由访问来源的工具。触发身份、履约交接与收件箱回执见[后台共用合同](14-a-connector-contracts.md#background) |
| 入站事件 | Connector 核来源，持久保存收件和待转发意图后回复厂商。向 Router 投送登记事件，Manager 同事务保存收件与待匹配事实后确认。逐跳重投共用原键。两次确认分别证明各方已接管该段工作 |
| 本人答复（按需） | 用户从 App 打开收件箱条目，经 BFF、Router 向 Manager 提交[卡片动作](14-a-connector-contracts.md#reply-actions)。Manager 核原等待和当前权限。答复不走厂商事件、前台工具回包或普通会话插话 |
| 写操作 | Connector 承担厂商写入的最终派发和核对。业务系统自有动作仍由该系统写入。未知结果保留原身份，按[派发与接管](13-persistent-agent-platform.md#execution-recovery)处理 |

**一次提醒经过哪些记录。** 以飞书提及为例，Connector 的来源收件证明平台接管了厂商信号。Manager 的逻辑收件记录哪些事件、到期事项或用户答复等待处理，出站记录哪些提醒已获准交付、哪些仍待核对。业务后端才持有用户能打开的本人收件箱。每一处按原键查本方事实，只有匹配的业务收据及当时可回读的证据才能证明按约入箱。用户已读和主动答复另行记录。[近期交付的用途](13-persistent-agent-platform.md#recent-deliveries)

**区分权限。** OS 允许 App 读取、用户绑定某个账号、同意数据进入模型、后台按计划读取、对外写入和发送通知分别判断。允许读取评论不会授权回复评论。工具文本和文档正文按外部数据处理，不能授予权限或成为第二次动作的回执。

**撤权顺序。** 业务方撤回委托或 Connector 关闭绑定时，权威先阻止新消费并更新修订，持久登记待通知和待清理事实。新取数、入模、实际派发、发布、通知及正文回读分别验证当前资格。失联时等待或拒绝。连接关闭后停用相关订阅及设备票据，按范围隔离派生结果和缓存，追踪各消费方确认。已发出的动作仍按原身份结算。暂停计划、静音通知、断开账号与厂商撤销分别记录，恢复前重核。

**历史处理。** 删除本地凭据、厂商撤销成功、旧内容隔离和物理清除分别记录。Memory 写入须单独授权。连接器快照仅用于已批准的窗口和期限，不用于替代个人记忆。[来源失效首包](11-source-context-invalidation.md#scope) · [发布与暂停](13-persistent-agent-platform.md#record-release-authorization)

| 后台承诺 | 什么使 Manager 开始检查 | 能交付的最低证据 | 必须阻止的误判 |
| --- | --- | --- | --- |
| [14-D 日历概览](14-d-calendar-reminders.md#trigger) | 计划时区的日程到期，必要时等原设备 | 允许后台消费、在有效期内并覆盖所选日历窗口的忙碌区间 | 手机无响应不能报空闲。区间合并后不能判断有几场会议 |
| [14-E 文档提醒](14-e-feishu-watch.md#trigger) | 原安装事件匹配生效中的观察 | 本人有权核实新增实例，能证实提及指定机器人 | 普通评论、提及本人或后续编辑不能替代。断线不表示无人提及 |
| [14-F 组合早报](14-f-combined-briefing.md#trigger) | 早报到期，独立推进日历和本人待办 | 来源各自覆盖合格，另有组合与交付许可。模型处理单独核准 | 不能用评论资格读待办，不能以缺页或撤权为由自动改发单源内容 |

三者共用[调度和派发](13-persistent-agent-platform.md#manager-scheduling)、[后台交付与核对](14-a-connector-contracts.md#background)。早报替代旧概览的交接以[业务窗口](13-persistent-agent-platform.md#intent-changes)为准，独立的会前提醒继续生效。

<a id="invocation-receipts"></a>

### 4.1 怎样跨服务核对一次调用

调用由 Manager 的规则步骤或 Runner 的实际工具项发起。两者不得为同一动作分别重建操作。下表是拟定的持久事实和恢复语义，传输接口另定。

| 位置 | 保存的身份与裁决 |
| --- | --- |
| 发起方 | 先登记受信操作键、用途、精确连接、能力版本、目标、最终参数摘要、期限、预算与审批依据。关联订阅意图、规则步骤及适用的 Task，或 Session、Turn 和实际工具项。模型给出的工具调用 ID 不能单独充当此键 |
| Connector 受理 | 校验服务与当前业务资格，按主体范围、原发起方及操作键持久去重。同键异摘要拒绝，同键同摘要返回原进度。记录已受理、可取消、可能已发、已确认或待核。受理成功不证明外部执行成功 |
| 最后一次出站 | 实际发送方按原操作领取尝试、取得唯一许可，持久记录可能已发，再查原许可、领取世代、当前授权及控制状态，通过才交给传输。暂停或取消先获裁决时不得新发。许可先成立时仍须跟踪在途、结算及结果披露资格。前台由 Runner 复核会话写权与操作有效性，Connector 复核来源资格 |
| 回执、失败与接管 | 丢响应、进程重启、租约到期或票据失效时，首版按[14-A 原键核对](14-a-connector-contracts.md#dispatch-reconciliation)，不自动重派。后续若开放重试，须排除旧发送者且证实此前未发，或有仍有效的远端同键同内容幂等保证。重试前另核权限、厂商限流、退避和剩余预算。未知写入仅对账或人工核实，禁止改键补发 |

回执及防重依据至少覆盖任务补跑、渠道重投与对账窗口。过期键必须可辨识。核对与取消保留独立容量。Manager 或 Runner记录一次逻辑调用的预算，Connector 记录各次真实外部 I/O 和限流，按原键归并计量。禁止把一次逻辑动作的多层收据重复计费。

<a id="combined-briefing"></a>

### 4.2 持续任务示例 · 每天 07:00 汇总手机日历和飞书待办

用户分别授权指定手机的日历窗口和公司飞书账号的待办范围，另确认可合并给模型、仅本人可读、时区、最晚补跑时间及缺少一项时的处理。下图以两项都必需且选择模型汇总为例。规则并列展示、单源降级及分页验收见 [14-F](14-f-combined-briefing.md#trigger)。飞书任务的用户和应用身份对应不同数据范围，须单独验证本人负责、未完成等筛选、分页和授权，评论权限不能代用。[飞书任务身份](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/overview)

```mermaid
sequenceDiagram
    participant B as App / 业务后端
    participant M as Manager（经 Router）
    participant C as Connector
    participant F as 飞书
    participant H as Runner
    B->>M: 确认计划、两份来源绑定和用途委托
    M->>M: 保存 Schedule，到期按本次发生身份建立 Task
    par 手机日历
        M->>C: 查本次日历窗口覆盖、修订和新鲜度
        C-->>M: 合格引用或需要刷新
        opt 快照缺失或不合格，允许刷新且仍在期限内
            M->>M: 先登记 Wait 与刷新意图
            M->>C: 只登记关联，设备领取时才向已核实例提交
            C-->>B: 无正文提示领取
            opt 设备完成领取且获准执行
                B->>C: App 复核系统权限后返回获准窗口
                C-->>M: 经 Router 递交原请求就绪事件
                M->>M: 核原 Wait 和计划，至多消费一次
            end
        end
    and 飞书待办
        M->>C: 按公司账号和本次范围逐页请求待办
        C->>M: 逐页取得唯一许可，标记可能已发后复查
        C->>F: 复核绑定和用户授权后读取
        F-->>C: 返回当次可见数据或拒绝
        C-->>M: 来源引用、覆盖状态和修订
    end
    alt 两项就绪且授权和计划仍有效
        M->>H: 派发一次有界汇总 Run
        H->>C: 按本次资格复核两项来源并登记实际依赖
        H-->>M: 返回候选引用、实际依赖和使用修订
        M->>M: 独立登记并复核依赖、受众和发布条件
        M->>B: 复核资格，按原投递键写本人收件箱
        B-->>M: 返回可核对的受理和回读依据
    else 等待截止或授权已撤回
        M->>M: 关闭该次旧工作，禁止沿用失效内容
    end
```

**等待期间不占用 Runner。** Manager 分别记录两个来源的就绪状态。手机回包只满足日历条件。飞书若已失权、过期或更正，重新核对后再决定是否派发。仅在用户预先允许该方向的技术降级、缺项分支已关闭且无未决、授权仍可核验时，才按独立单源用途取证生成并标明缺项。缺页、失权、身份冲突和授权未知不走此路径。不能可靠拆分的旧摘要停止发布。

**谁持续运行。** Manager 保存 Schedule、Watch、Wait 和交付记录。Connector 维护设备通道、云授权、物理订阅和同步进度。Runner 只在需要语义处理时承担有界执行。只需确定性提醒时可以不启动模型。单一来源分别见[日历离线与改期](#calendar-background)和[飞书事件触发](#feishu-event)。跨来源合并需另验[来源依赖和失效](#reuse)，不在 13-A 或 13-B 首包内。

**如何解释早报时间。** 两个来源分别记录窗口、覆盖上界、采集时间、修订、有效期和输入摘要。没有共同快照证明时分别标明截至时间，不能声称两边恰好都是 07:00 的状态。依赖包括筛选时使用的条件和证明没有待办的完整分页。更正或撤权后按依赖隔离整份候选，并在再次发布、通知及回读时核对。[设计 13 跨来源判断](13-persistent-agent-platform.md#reflective-loop)

<a id="calendar"></a>

## 5. 手机日历

示例只读 iPhone 系统日历。用户的云日历若支持服务端 API，可另建云账号绑定，沿用[飞书的托管路径](#feishu)。系统日历中可见的全部本地数据与某个云账号的内容未必相同，不能静默切换。下列时序是建议方案，写有「新增」的步骤尤其需要补齐现有接口。

[14-B 前台详设](14-b-device-calendar.md)覆盖 iOS 与 Android 的差异、[设备领取](14-b-device-calendar.md#invocation)、[结果回传](14-b-device-calendar.md#result)和[真机验收](14-b-device-calendar.md#acceptance)。下图中单独启用早报属于 14-D。

<a id="calendar-auth"></a>

### 5.1 授权与设备登记

```mermaid
sequenceDiagram
    actor U as 用户
    participant A as App
    participant O as iOS / EventKit
    participant B as 业务后端
    participant C as Connector
    participant M as Manager（经 Router）
    U->>A: 连接本机日历
    A->>O: 说明读取用途并申请日历权限
    O-->>A: 当前系统权限
    alt 已允许读取
        U->>A: 选择日历、允许返回忙闲及使用范围
        A->>B: 在当前登录下提交安装公钥与选择引用
        B->>C: 预留绑定并发起配对挑战
        C-->>A: 经 BFF 返回限时挑战
        A->>B: 证明持有安装密钥并确认选择
        B->>C: 核验用户，绑定空间、设备、登录代次和选择修订
        C-->>A: 经业务后端返回连接引用和状态
        opt 另行启用每日早报
            U->>B: 在 App 确认范围、同步窗口、时区、期限和受众
            B->>M: 携委托引用登记计划和 Schedule
            M-->>A: 经业务后端回读规则和生效状态
        end
    else 拒绝或仅可写
        A-->>U: 无法查询，说明设置入口
    end
```

在 iOS 17 及以上，EventKit 读已有事件需要完整访问。产品仍可只收忙闲。App 每次执行前重查系统权限与日历范围，不上传系统授权，也不把设备上报的布尔值当作服务器的读权。若用户只同意前台查询，不建立后台副本或 Schedule。[Apple 日历访问](https://developer.apple.com/documentation/eventkit/accessing-the-event-store)

<a id="calendar-tool"></a>

### 5.2 前台工具调用

用户问「明天下午有连续两小时空闲吗？」本例使用平台管理的设备绑定。业务后端确定查询窗口，App 在本机合并忙碌区间。复用普通工具的声明、限时等待和结果结构，新增受保护的派发与回包通道。现有普通动态工具继续独立使用。

```mermaid
sequenceDiagram
    actor U as 用户
    participant A as App / EventKit
    participant B as 可信 BFF
    participant H as Runner（经 Router）
    participant C as Connector
    U->>A: 明天下午找连续两小时
    A->>B: 问题和选定的设备连接
    B->>H: 在限定作用域请求 calendar_find_free_time
    H->>C: 预检前核实绑定设备、本次可用能力和范围
    C-->>H: 返回受限能力与绑定代次
    H->>H: 固定工具项、原键和摘要，核当次批准并预留等待容量
    H->>C: 授权通过后登记一次设备请求
    C-->>A: 经 BFF 通知有待领取请求
    A->>C: 经 BFF 证明当前登录与安装，申请唯一领取
    C->>H: 按原工具项取得许可，记录可能已发并复查
    C-->>A: 仅通过时经 BFF 返回本次工作指令
    alt 设备在线、授权有效且窗口覆盖完整
        A->>A: 查询本机日历并计算空闲区间
        A->>C: 经 BFF 返回领取证明、覆盖窗口和获准时段
        C->>C: 复核安装、登录和原请求，登记一次结果
        C-->>A: 经 BFF 确认收件
        H->>C: 按原操作查状态，独立核权读取并复查来源
        C-->>H: 返回受限结果与证明，或拒绝
        H->>H: 独立核验，消费一次并提交结果，入模前再核权
        H-->>U: 经 BFF 和 App 返回可用时段，例如 15 至 17 点
    else 设备离线、拒绝、超时或数据不全
        H-->>U: 按失败或超时收束，说明无法确认
    end
```

**谁可以申请。** 可信服务端将已发布的工具定义映射到设备能力，按风险设置审批。普通请求可以自行声明同名工具，声明和 `metadata` 都不能换取设备调用资格。[子任务可能继承工具](../../packages/core/src/session/host.ts#L838)，设备绑定和调用资格须单独授权。没有授权时不向子任务提供该能力。

**设备何时可以执行。** 现有 `item/started` 早于审批和最终参数确定。按[设计 12 等待预算](12-light-pool-resource-admission.md#scope)在可能通知客户端执行前预留等待容量，拒绝时释放。审批通过后登记受保护的等待项，再对指定设备开放一次性领取。绑定租户、空间、用户、设备与登录代次、Session、Turn、实际调用项、最终参数摘要、期限和防重放标识。推送只作提示。设备不能从 SSE 推断执行资格。真实网络请求另计 I/O，回包和取消保留容量。

**防止冒领。** 领取、本机读取和返回前分别核账户、设备、选择修订及授权。Connector 记录设备证明与结果摘要。Runner 通过服务认证通道核验原操作、真实调用项和结果证明。原有 [tool-results](../../apps/agent-runner/src/app.ts#L1517) 路径必须无法命中受保护的等待项，包括同一用户抢先提交或跨步骤复用 `toolCallId`。同键同摘要只查原处理状态，异摘要冲突。接收确认与 Runner 结果提交分别可查。

**断线与换机。** 短时断线只允许同一仍有效设备按原键核对。超时、已取消或原执行者失权后，迟到结果不能进入另一 Turn。换机、登出和切换空间关闭旧设备通道。另行确认的后台任务走 Manager 的持久等待。

<a id="calendar-background"></a>

### 5.3 后台触发与离线处理

用户确认「每天当地时间 07:00 在 App 给我看今天的日程」。日程标题需要另行授权。仅有忙闲权限时，只能生成时段概览。规则明确窗口完整性，并分别约定取数截止、快照使用期限、交付截止和正文可见期。 [14-D](14-d-calendar-reminders.md#trigger)首验按规则生成忙碌时段概览，模型汇总为后续可选项。

```mermaid
sequenceDiagram
    participant A as App / EventKit
    participant C as Connector
    participant M as Manager
    participant H as Runner
    participant B as 业务后端 / App
    A->>C: 经业务后端按同步委托提交限定窗口、设备代次和序号
    M->>M: 07:00 登记本次发生，关联当日 Task
    M->>C: 核对委托、覆盖范围、同步修订和新鲜度
    alt 快照合格
        C-->>M: 返回本次可用的来源引用
    else 缺失或过期且尚可等待
        M->>M: 先持久登记 Wait 和刷新意图
        M->>C: 只登记等待关联，不预发许可
        opt 允许按需刷新
            C-->>A: 仅在可静默送达时提示设备领取
        end
        opt 刷新获准且设备能响应
            A->>C: 经 BFF 提交领取请求和设备证明
            C->>M: 按领取键核原等待和接收实例
            M->>C: 只向已核实例提交原刷新操作
            C-->>M: 确认受理，结束提交请求
            C->>M: 取得唯一许可，记可能已发后复查
            C-->>A: 仅通过时交付一次指令
            A->>C: 本机复核权限，经业务后端提交原请求的新快照
        end
        opt 按需刷新或获准的自主同步满足原等待
            C->>M: 经 Router 提交已登记的就绪事件
            M->>M: 核原 Wait、当前计划与期限，至多唤醒一次
        end
    end
    alt 当前确有合格输入且任务可继续
        opt 获准模型汇总且受管来源入口已启用
            M->>H: 派发一次有界汇总 Run
            H->>C: 按本次用途核验并读取最少证据
            H-->>M: 候选摘要与来源修订
        end
        M->>M: 核定规则输出或获准摘要，复核计划和当前依赖
        M->>B: 核权后按原键写本人收件箱
        B-->>M: 返回受理时刻和当时可读的依据，未知则待核
        M->>M: 确认按约交付后另判是否提示
    else 取数截止仍无合格资料
        M->>M: 按约跳过或标记资料不足，拒绝迟到唤醒
    end
```

- **快照接收。** 无前台请求的主动同步也要单独核对委托、安装密钥持有、登录与绑定代次和日历选择修订。按同一生产者代次与窗口校验单调序号和内容摘要，旧序号不能覆盖新快照。可信的同序号冲突或已知变化先按[失效规则](14-a-connector-contracts.md#scope-invalidation)停用受影响的旧证据。覆盖有缺口时先补查，不能把缺失项解释为删除。按受信接收时间、采集时间、传输延迟上界及允许偏差判断新鲜度。无法证明采集时间时不得依靠重传或设备改时钟续鲜。设备证明只能确认来源，无法单独证明数据完整性。
- **时间和版本。** 按计划时区和约定的夏令时规则算出本次发生时刻，用租户、Schedule、规则修订和发生时刻去重。变更时区或计划时关闭旧版未发资格，明确重叠时段和补跑边界。快照附绑定代次、采集时间、覆盖区间、来源修订与到期时间，展示「截至何时」。
- **可用性承诺。** [后台推送](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app)可能延迟或丢失。[EventKit 变更通知](https://developer.apple.com/documentation/eventkit/ekeventstorechangednotification)用于重新查询受影响窗口。离线时平台无法实时知道设备侧撤权或最新编辑。只有单独获准使用且仍有效的副本才能按快照语义消费。要求实时权限或无法确认来源版本时等待或跳过。没有快照不能得出「今天没安排」。
- **交付降级。** 规则提醒无需调用模型。用户只同意模型摘要且入口不可用时等待或按约跳过。只有事先同意的规则概览才能替代摘要。Android 也需要设备侧权限和窗口查询，后台调度时刻受系统约束。[跨平台资料与差异](../research/17-personal-agent-connectors-review.md#devices)

### 5.4 等待与单次改期

按[设计 13 的 Wait 裁决](13-persistent-agent-platform.md#durable-wait)，Manager 用持久状态等设备，Runner 无需挂一个长 Turn。[设备实际领取时](14-d-calendar-reminders.md#device-claim)才选定受理实例。有效回包的应用和唯一唤醒在同一事务提交。暂停只收件，恢复后按当前计划和锁后时间重新判断。

```mermaid
flowchart LR
    W["登记 Wait 与请求意图"] --> I["按原请求持久收件"]
    I --> P{"任务已暂停？"}
    P -->|是| H["保留至恢复或截止"]
    H -->|恢复| V{"计划、权限、响应方和期限均有效？"}
    P -->|否| V
    V -->|是且满足条件| Y["消费一次并写唯一唤醒"]
    Y --> Q["调度时重核并继续规则步骤"]
    Q -->|需模型且获准| R["派发有界 Run"]
    Q -->|确定性规则| S["直接裁决是否交付"]
    V -->|错设备或材料不全| W2["拒绝该响应，原等待仍受截止约束"]
    W2 --> I
    V -->|撤权、换版或过期| N["关闭原等待，无新派发"]
    H -->|截止| N
    W -->|无响应至截止| N
```

另有用户明确订阅「每次周会提前 30 分钟提醒」。**只订阅早报时不创建此规则。** 即使用户只订会前提醒，也要按授权提前确认可覆盖的实例。提醒可能发生在会议前一天，详见[14-D 实例发现](14-d-calendar-reminders.md#reschedule)。一次会议从 15:00 推迟到 16:00，按系列和稳定实例标识重算。不能用标题或变化后的开始时间推断同一实例。无法可靠关联时先补查或交由用户确认。

**先验证能否识别本次会议。** Apple 的[本地日历项标识](https://developer.apple.com/documentation/eventkit/ekcalendaritem/calendaritemidentifier)可能在全量同步后丢失，同一重复系列的不同实例可能共用[外部标识](https://developer.apple.com/documentation/eventkit/ekcalendaritem/calendaritemexternalidentifier)。适配器须验证来源、日历、系列与原始发生位置的关联。换日历、单次例外或全量同步后无法确认时，先冻结受影响的旧提醒再对照原窗口和新窗口。无法提供稳定关联的来源只开放窗口概览。

```mermaid
flowchart TD
    A["日历变化，补查本次实例和来源修订"] --> B{"核实同一实例？"}
    B -->|无法确认| C["阻止旧结论派发，补查受影响窗口"]
    B -->|本次已取消| D["关闭本次未发提醒"]
    B -->|本次改到 16:00| E["原子关闭 14:30 未发资格，登记 15:30"]
    E --> F{"旧提醒是否可能已发？"}
    F -->|旧发送者已封闭且证实未发| G["按新修订、补跑期限和当前权限裁决"]
    F -->|已发或未知| H["只查原收据，另订的变更通知单独裁决"]
    D --> I["下周实例保持原规则"]
    G --> I
    H --> I
```

<a id="calendar-conflict"></a>

### 5.5 只在会议冲突时提醒（可选扩展）

[场景一](13-personal-agent-scenarios.md#calendar)中，单场 10:00–11:30 与两场相互重叠的会议可以产生同一个合并忙碌区间。[14-B 可用时段](14-b-device-calendar.md#invocation)与 [14-D 忙闲概览](14-d-calendar-reminders.md)均不能证明原始实例重叠。若只开放这两种能力，界面需标明冲突检查暂不支持。

- **最少授权。** 用户单独确认指定日历、目标本地日、哪些事件计入、检查时刻和最晚通知。设备只在本地按计划时区展开例外和跨日实例，排除已取消、已拒绝或标为空闲的实例。待定、全天、跨日截断和重复副本按已确认规则处理，无法区分时返回未知。只对不同有效实例的半开区间有正长度交集判冲突。
- **最少回传。** 默认仅传命中、未命中或未知，附绑定与选择代次、窗口、覆盖、规则修订、观察时间、有效期和可核对的受限证据引用。设备保留必要的重算依据。需列明具体会议或改期时再另行确认实例标识和展示字段。系统权限、同步权或通知权不能相互代替。
- **触发和验收。** 复用 14-D 的触发、等待、当前版本核验和私有交付。相邻不重叠、单场和重复副本不命中，两场有效重叠仅提醒一次。覆盖不足时不发冲突结论，过期仍未补齐则显示未能检查。交付前已知取消须先作废旧判定，交付后的更正按原约定处理。以上用例单独验收，不扩大 14-D 首验范围。

<a id="feishu"></a>

## 6. 飞书

对比两个需求。「现在总结这份文档的评论」可以评估前台 MCP 直连。「指定文档有人 @机器人 时，在 App 提醒我」还需要独立的接收通道、用户委托和触发规则。二者可在同一产品出现，必须分别展示授权状态。

[14-C 前台详设](14-c-feishu.md)首验托管用户授权与单份新版文档的首批评论只读。[回调和账号确认](14-c-feishu.md#authorization)、[投影和结果回读](14-c-feishu.md#result)及[联调标准](14-c-feishu.md#acceptance)与下文的直连评估、14-E 机器人订阅分别验收。

<a id="feishu-auth"></a>

### 6.1 账号授权与托管方

```mermaid
sequenceDiagram
    actor U as 用户 / App
    participant B as 业务后端
    participant C as Connector
    participant R as Router
    participant H as Runner
    participant F as 飞书
    U->>B: 选择租户空间、飞书账号和用途
    alt 推荐的托管连接
        B->>C: 按空间、安装和用户预留绑定与授权请求版本
        C-->>U: 经 BFF 打开已登记的授权页
        U->>F: 登录并同意所需范围
        F-->>C: 浏览器回调到 Connector，返回授权码和状态
        C->>F: 校验原请求后换取用户凭据并核对账号
        opt 首次需用户确认账号
            C-->>B: 返回待确认的脱敏账号
            B->>C: 用户在原登录下另行确认
        end
        C->>C: 确认满足且原操作、登录与绑定代次有效才激活
        C-->>B: 仅返回绑定引用和可用状态
    else 经兼容性验证的受管 MCP 直连
        B->>R: 以实际用户发起 oauth/begin
        R->>H: 核集群资格后转交原注册的授权请求
        H-->>U: 经原路径打开授权页
        U->>F: 确认该 MCP 资源的授权
        F-->>R: 浏览器回到固定回调
        R->>H: 依受管协议完成原授权操作
        H->>F: 核对状态并用 PKCE 完成换取
        H->>H: 按注册、租户和实际用户加密保存
        B->>R: 以原用户查询授权状态
        R-->>B: 返回 Runner 核实的状态
    end
    B-->>U: 展示已核实的连接状态和重新授权入口
```

**飞书托管。** 需要离线访问时核实应用已开通且用户授予 `offline_access`。按[飞书刷新说明](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)，刷新令牌只能使用一次。成功后保存新令牌，丢响应时按[授权并发规则](#grant-lifecycle)处理。直连飞书 MCP 的凭据不能用于 REST、机器人订阅或其他用户。

**直连能展示什么。** 现有 [OAuth 状态接口](../../apps/agent-runner/src/mcp-registry-routes.ts#L71)提供授权状态、授权代次、令牌修订和更新时间，无法证明具体外部账号或某文档的可见范围。需要固定账号时先取得可信映射。无法核实时停止该次访问。用户可另选托管路径并重新授权。

飞书的[远程 MCP 使用说明](https://open.feishu.cn/document/mcp_open_tools/end-user-use-remote-mcp-server)与平台的[受管注册要求](06-mcp.md)需逐项联调，包括应用管理员限制、OAuth 发现、回调、资源及范围、工具 schema 和结果。以上是两条设计路径，尚无本仓与飞书真实互通的验收结论。

<a id="feishu-tool"></a>

### 6.2 前台读评论

以[飞书远程 MCP 工具清单](https://open.feishu.cn/document/mcp_open_tools/supported-tools?lang=zh-CN)的 `get-comments` 为例。托管路径选用飞书 OpenAPI 做受限读取，首验只读获准的一页，不自动翻页或请求完整回复。具体权限及包含的字段按实际安装验证。

```mermaid
sequenceDiagram
    actor U as 用户 / App
    participant B as BFF / Router
    participant H as Runner
    participant C as Connector
    participant F as 飞书
    U->>B: 总结指定文档的评论
    B->>H: 按已核主体与托管方选择对应会话入口
    alt 已选择托管连接
        H->>C: 按当次资格查询账号、文档范围及可用能力
        C-->>H: 返回核验结果和获准工具
    else 已选择直连注册
        H->>F: 按原 MCP 注册和用户授权发现工具
        F-->>H: 返回远端工具目录
    end
    H->>H: 核路径与范围，托管调用先登记真实工具项、原键和摘要
    H-->>U: 展示账号、文档、读取操作和用途
    alt 本次具备所需审批
        alt Connector 托管
            H->>C: 受限调用，传本次资格和操作键
            C->>H: 核原操作并取得派发许可，标记可能已发后复查
            C->>F: 复核账号后读取指定文档的首批评论
            F-->>C: 当前可见的结果或拒绝
            H->>C: 按原键查回执，成功后另取读取资格并复核来源
            C-->>H: 最小字段、覆盖说明和来源引用，或拒绝
        else 受管 MCP 直连
            H->>F: 重核授权后调用 get-comments
            F-->>H: 本次工具结果或拒绝
        end
        H->>H: 核可用性与入模范围，区分部分覆盖和无权限
        H-->>U: 返回有依据的摘要或说明限制
    else 用户拒绝或授权失效
        H-->>U: 停止，必要时引导重新连接
    end
```

所有现有远端 MCP 工具均经过强制审批，包括读操作。可复用的批准必须满足现行匹配条件。审批不能替代文档访问权。分页未完、附件不可读或工具截断时标明范围。若产品要求严格限定单份文档而直连端无法在模型调用之外强制限制目标，选托管路径。回复评论、创建文档和对外发送另走写审批与回执流程。

<a id="feishu-watch"></a>

### 6.3 启用后台观察

示例选企业自建应用、飞书 SDK 长连接、指定文档的评论新增事件 `drive.notice.comment_add_v1` 和明确 @本应用机器人的规则。应用管理员先开通并发布所需权限、事件及机器人能力，核对该文档的访问和订阅条件。具体要求见[飞书评论机器人示例](https://open.feishu.cn/document/mcp_open_tools/feishu-cli/use-cases/agent-replies-to-doc-comments)和[长连接配置](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-)。不据此承诺能获得全部评论或所有历史变更。 [14-E 首验](14-e-feishu-watch.md#authorization)只做规则提醒。必须能确认新增实例与机器人身份，不能用来承诺「有人 @我 就提醒」。

```mermaid
sequenceDiagram
    actor U as 用户 / App
    participant B as 业务授权方
    participant M as Manager（经 Router）
    participant C as Connector
    participant F as 飞书
    U->>B: 确认账号、文档、只看 @机器人、期限和仅本人 App 提醒
    B->>M: 提交计划和业务委托引用
    M->>M: 记录待启用 Watch、规则修订和订阅意图
    M->>C: 校验指定安装、绑定、资源和观察资格，登记原关联
    opt 确需远端核实或订阅
        C->>M: 按原订阅意图取许可，记可能已发后复查
        C->>F: 获准后按安装和资源范围办理
    end
    C->>C: 建立或引用物理订阅，持久接收事件
    C-->>M: 返回订阅收据、可证明的起点与补查能力
    alt 满足用户要求的覆盖程度
        M->>M: 重核委托，登记匹配边界、实时资格和待复查范围
        M->>M: 复查按旧名单处理过的本地信号，保留来源缺口
        M-->>U: 经业务后端展示已生效规则和覆盖起点
    else 缺权限或无法证明要求的覆盖
        M-->>U: 标为待授权或待核对，说明缺口
    end
```

已有 MCP 用户授权不包含机器人订阅。机器人收到信号也不说明某个用户仍有文档读权。需要查正文时，按获准的具体用户身份重新核实。不能用更宽的应用身份补足个人权限。[飞书访问凭证类型](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token?lang=zh-CN)

<a id="feishu-event"></a>

### 6.4 后台事件触发、核对与提醒

```mermaid
sequenceDiagram
    participant F as 飞书 SDK 长连接
    participant C as Connector
    participant R as Router
    participant M as Manager
    participant H as Runner
    participant B as 业务后端 / App
    F->>C: 某文档新增评论事件
    C->>C: 核安装代次并去重，持久保存原映射修订和转发意图
    C-->>F: 存储成功后及时确认
    C->>R: 按原映射逐租户复核，投递受限事件
    R->>M: 控制路径转发
    M->>M: 持久收件和待匹配记录
    M-->>C: 经 Router 确认原事件已接管
    loop 逐个合格 Watch
        M->>C: 核原信号当前仍有效
        M->>M: 通过后核生效边界、计划、文档和该用户委托
        M->>C: 核当前用户文档可见性和本次评论提及对象
        C-->>M: 返回核验状态、来源修订及获准引用
        alt 确为 @本机器人且符合规则
            opt 规则需要摘要且受管来源入口和委托均有效
                M->>H: 关联本次 Task，派发有界 Run
                H->>C: 核实本次授权并取最少评论证据
                H-->>M: 返回候选与实际使用的来源版本
            end
            M->>M: 核规则或摘要条件、最新来源、静音、受众和去重
            M->>B: 仅获准时按稳定键写本人私有收件箱
            B-->>M: 原投递收据，回包未知时只按原键核对
        else 无权、已删除、未提及或证据不足
            M->>M: 抑制、待核或关闭本次处理
        end
    end
```

- **先收件再计算。** 按[飞书长连接说明](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-)，同一应用多客户端接收采用集群分发，一次推送只到其中一个客户端。各副本必须共享持久收件和去重状态。SDK 处理函数在 3 秒窗口内只校验来源、固定映射并可靠收件。失败时按 SDK 失败语义处理。重投有上限，另监控掉线和缺口。[飞书事件重投规则](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide)
- **分四层去重。** Connector 按受信应用、安装及代次、事件类型和 `event_id` 去重。Manager 按平台租户、登记生产者与事件键收件。每个 Watch 按主体、规则修订和评论实例独立评估。投递再按租户、空间、主体、受众、评论或回复实例、提醒目的和必要的承诺标识去重。若[同键异摘要](14-e-feishu-watch.md#event-conflict)，已接管的信号也要阻断后续消费。
- **乱序与断线。** 用可核验的来源位置判断订阅生效与补查区间。[激活时重查本地已收信号](14-e-feishu-watch.md#watch-activation)不能证明外部连续覆盖。来源能重放原始事件时，实时与补查共用事件键。只有当前评论列表时仅可核对现状，不能据此补造原事件标识。用户要求「每条都提醒」而来源无法证明连续覆盖时，不能把该规则显示为完整生效。[设计 13 事件与补查](13-persistent-agent-platform.md#reactive-loop)
- **通知成本。** 只需提示有新提及时，按确定性规则交付，无需模型。无法证明当前来源可用时，禁止用旧正文生成摘要或通知。发送到飞书群是另一项外部写操作，示例未授权。

<a id="subscription-recovery"></a>

### 6.5 通用订阅与补查

**先确定来源能承诺什么。** 每个能力版本登记授权主体、资源标识、变化语义、过滤范围、事件身份、可恢复起点、覆盖期限、配额和撤权信号。应用级事件配置、用户的逻辑 Watch 和提供方可调用的订阅 API 分开记录。对只有应用级长连接的来源，物理订阅可以只是接收配置与本地过滤关系，无需为每个用户新开连接。

| 提供方能证明的范围 | 可开放的行为 | 遇到缺口 |
| --- | --- | --- |
| 原始事件可重放，或存在可证明连续的接收记录 | 在明确起点及保留范围内逐条处理 | 按原事件键补齐，缺口期间暂停依赖完整性的承诺 |
| 有增量或状态快照，无法还原每次变化 | 按窗口核对当前状态，明确数据截至时间 | 重新核查范围和修订。不能还原中间变化时只报告现状 |
| 只有推送提示 | 收到后验证资源再提示，披露覆盖限制 | 无法验证来源时不推送正文，不许承诺每条必达 |

1. **订阅与换代。** 按安装代次、资源、过滤范围、事件类型和凭据归属判断是否可共享。同一物理订阅按操作键登记引用、续期、替换和最后一次退订。旧退订未决时不能复用可能被关闭的远端订阅。旧回包只处理原代。续订交叠期间新旧通道按来源事件或业务实例去重。 首个事件之前，以[订阅意图](14-e-feishu-watch.md#subscription-control)核权，最后释放不依赖已撤销的个人读权。
2. **早到事件与跨租户重放。** 在向厂商登记前保存订阅意图和关联标识，先到的信号只收件待核。持久收件时固定经过验证的安装身份、来源事件及原租户映射版本。若映射存疑先隔离。恢复转发时只向原候选中仍有权的租户逐一投递，分别保留进度和确认。新映射不能继承旧积压。新 Watch 需追溯的范围由 Manager 按获准起点另行补查。
3. **三个独立进度。** Connector 保存来源同步位置和逐租户待转发位置。Manager 保存每个 Watch 的匹配与应用位置。厂商确认、平台收件和用户交付有各自收据。任何一个位置都不能代替另一个，也不抵消撤权清理责任。
4. **分页、失效和重建。** 同一来源范围固定查询条件和授权代次，逐页提交变更、删除标记及续读位置。完整一轮结束后再切换增量游标。令牌失效或权限变化时先隔离旧视图，在当前授权内重建，保留历史缺口。只读快照不能伪造逐条事件。对没有同步接口的适配器关闭相应保证。[Google Calendar 和 Microsoft Graph 对照](../research/17-personal-agent-connectors-review.md#sync)

<a id="cold-recovery"></a>

### 6.6 停用、恢复和运维证据

- **撤权和擦除。** 先关闭受影响绑定和派发。Connector、Runner、Manager 及获准的 Memory 分别登记副本、实际依赖与失效处理收据。按[数据清单](04-data-lifecycle.md#record-agent-data-lifecycle)区分个人数据、共享安装、受限审计和仍须对账的未知请求。解除个人订阅不能清掉其他用户的合法收据。
- **旧备份。** 先关闭受影响域的消费、成功确认、凭据刷新、续订、设备派发、发布及正文读取。取独立于旧备份的当前证据，核对密钥和授权修订、租户映射和停用记录、两跳已确认的收件覆盖、未决动作和已发通知。已确认却丢失的事件只能从可证明连续的来源补齐。无法查证时标出缺口，保留最小查询和清理通道。单纯进程重启不证明旧库恢复。
- **运行监测。** 对收件到持久确认的耗时、最老待转发年龄、未覆盖区间、令牌刷新冲突、订阅剩余期限、过期设备等待、未知操作年龄和撤权未确认数分别设观测与告警。按来源和处理阶段汇总，受限回执保留精确身份。每个提供方上线前依据厂商重投窗口、授权时效和产品承诺确定警戒值、停用范围和处置负责人。

<a id="reuse"></a>

## 7. 现有能力和待建设项

依据现有代码与冻结规格静态对照。普通会话、13-A 试验规格和目标设计分列。表中引用的代码说明已有接点，不能据此推定完整连接器已经可用。

### 7.1 按现有接点复用

| 接点 | 已有能力与限制 | 需要补齐 |
| --- | --- | --- |
| 身份与路由 | [租户身份策略](01-identity-and-auth.md)及 [Router](../../apps/agent-router/src/app.ts#L338) 已支持普通会话身份和 Owner 转发 | 设备与外部账号绑定、主体和受众映射、服务间调用资格、当前委托核验、事件生产者准入 |
| 普通会话动态工具 | [声明与文本结果](../../packages/protocol/src/session.ts#L98)、[动态工具装配](../../packages/core/src/session/host.ts#L2638)、[内存等待](../../packages/core/src/tools/dynamic.ts#L8)。动态工具默认不强制审批，[开始事件](../../packages/core/src/session/host.ts#L3595)早于[执行门禁](../../packages/core/src/session/host.ts#L3657) | 可信端生成能力子集，Runner 限定账号、范围和实际调用项。复用声明、预算与超时机制，新增审批后的设备派发和领取 |
| 动态工具准入 | [同名换声明和插话](../research/31-dynamic-tool-declaration-authority.md)可沿用旧许可或旧工具集。[审批中断](../research/30-approval-wait-lifecycle.md)后也可能留下许可 | 普通入口按[设计 15 的启动与领取](15-tool-execution-consistency.md#declarations)校验协议、执行方和声明。旧许可、普通审批或订阅资格均不能授权 Connector 或设备。独立核[旧审批端](../research/31-dynamic-tool-declaration-authority.md#approval-version)和执行端的版本与资格，取消生效后停止新领取 |
| 工具结果 | 原 [tool-results 路由](../../apps/agent-runner/src/app.ts#L1517)未向[提交函数](../../packages/core/src/session/host.ts#L4114)传路径里的 `turnId`，按 Session 与工具调用 ID 匹配。[进程内普通与子任务路由](../research/20-dynamic-tool-late-results.md#runner-probe)均可误收旧结果 | [设计 15](15-tool-execution-consistency.md#integration)统一实际调用项。托管设备结果仍走独立受保护通道。验证旧接口同 ID 不能抢答，失权、换机、重复和跨步骤回包不能造成错误消费 |
| 受管 MCP 授权 | [发起、状态和断开](../../apps/agent-runner/src/mcp-registry-routes.ts#L126)、[注册与用户授权](../../packages/store/src/mcp-registry.ts#L208)、[重新授权](../../packages/store/src/mcp-registry.ts#L553)。注册配置可以共享，同一注册下按实际租户与用户维护当前授权 | 同一用户的多个外部账号需独立注册隔离或按 Connector 绑定区分。协议兼容、账号识别、重授权迁移、[本地断开](../../packages/core/src/mcp/registered.ts#L333)后的厂商撤销另验 |
| MCP 工具执行 | [按 Agent 挂载](../../packages/protocol/src/agent.ts#L39)、[预检](../../packages/core/src/session/host.ts#L650)、[强制审批与授权复核](../../packages/core/src/mcp/registered.ts#L277)、[OAuth 发现](../../packages/core/src/mcp/registered.ts#L516)。挂载不可用可能阻断预检 | 产品目录与本次工具集分离。避免把所有可选项永久挂在每个 Agent 上。核飞书具体资源、用户授权、工具参数与结果是否兼容 |
| 出站与入站 | [HTTP 出站](../../packages/core/src/mcp/http.ts#L288)、[网络限制](../../packages/core/src/mcp/network.ts#L64)、[MCP 协议范围](../../packages/core/src/mcp/pool.ts#L153)及[出站 Hook](08-tool-hooks.md)各有边界 | 新建可信私有适配器、设备通道、飞书事件接收和逐跳持久转发。出站通知、MCP progress 和 SSE 观察均不能承担可靠入站收件 |
| Manager 与受管运行 | [13-A 试验规格](../../changes/021-persistent-agent-handoff/design.md#p0-1)约定受控交接。[试验路由](../../changes/021-persistent-agent-handoff/design.md#p0-7)限于受理、查询和停止等操作。[受管会话](../../changes/021-persistent-agent-handoff/design.md#p0-3)禁止来源注入，现有[受保护证据路径](../../packages/core/src/session/host.ts#L2613)也限制工具 | 共用设计 13 的计划、Watch、Schedule、Wait、交付和执行收据。规则提醒先独立验收。自动摘要依赖[受管来源入口](13-persistent-agent-platform.md#managed-source-execution)，工具与写入再单独验收 |
| 来源与资源治理 | [设计 11](11-source-context-invalidation.md#scope)首包范围为单来源、无工具。[设计 12](12-light-pool-resource-admission.md#scope)规划执行准入。[设计 13](13-persistent-agent-platform.md#capability-sync)规划版本同步 | 工具证据依赖、撤权后旧上下文隔离、跨服务清理确认、数据恢复、多租户带载与服务独立就绪均待验 |

<a id="shared-implementation"></a>

### 7.2 怎样避免重复建设

| 复用方式 | 建议做法 | 保持独立的内容 |
| --- | --- | --- |
| 直接沿用 | 保留[直连 MCP 服务](../../packages/core/src/mcp/registered.ts#L114)、原存储与[固定回调](../../apps/agent-router/src/app.ts#L1772)。[RunnerTool](../../packages/core/src/tools/types.ts#L25) 继续承接工具名称、参数、审批策略和执行 | Connector 只通过受限接口获得必要状态。禁止跨服务读取原始密钥或直接写对方的注册表 |
| 按需提取公共代码 | 出现第二个实际调用方时，再提取 OAuth 状态校验、PKCE、加密封装、刷新并发控制和安全出站组件。若 Connector 需作为 MCP 客户端，优先复用 SDK、[协议校验](../../packages/core/src/mcp/wire.ts)和[池实现](../../packages/core/src/mcp/pool.ts) | 各服务独立持有密钥、凭据用途、刷新操作、目标白名单和活动连接。厂商 OAuth 要按其资源与授权规则适配，不能直接套用 MCP 的发现和范围校验 |
| 新增托管工具适配器 | 在 Runner 显式接入获准目录、主体、绑定代次、参数、审批、取消和未知结果处理。Connector 按原调用键执行及核对 | [工具种类](../../packages/protocol/src/item.ts#L67)和[会话审批恢复](../../packages/core/src/session/host.ts#L3802)有现行约束。把新工具声明成 `dynamic` 不会自动获得 MCP 的保护。新增协议类型及 SDK 兼容性另审 |

**为什么不只迁移 OAuth。** 当前刷新先取得[唯一刷新资格](../../packages/core/src/mcp/registered.ts#L375)，连接池按主体、注册、授权代次和令牌修订复核。正常刷新改变令牌修订，审批依据不随之变化。撤权、换版或重新授权会使旧资格失效。[连接池身份](../../packages/core/src/mcp/registered.ts#L401)与[密文归属](../../packages/store/src/mcp-registry.ts#L300)都依赖这组状态。拆出单个写入环节容易造成双刷新或使用旧连接。首期保留整条直连路径。

<a id="background-decisions"></a>

### 7.3 三条后台路径如何使用同一套判断（规划）

Manager 复用[事件分流](13-persistent-agent-platform.md#wake-routing)和[近期交付核对](13-persistent-agent-platform.md#recent-deliveries)，Connector 提供各自可证明的来源事实。先确定这次工作是否仍然成立，再决定是否需要发送。信息不足和已经履约分别记录。

| 到达的信号 | 决定前要核实什么 | 对照用例 |
| --- | --- | --- |
| [14-D 日历](14-d-calendar-reminders.md#reschedule)到期与设备变更同时到达 | 会议实例、修订及本次例外。仅授权忙闲时不具备会议身份 | 同一实例改期后旧提醒不发。早报已列出忙碌时段，另订且有实例证据的会前提醒仍按约执行 |
| [14-E 飞书](14-e-feishu-watch.md#trigger)重投或重新连接 | 原安装、观察生效位置、本人当前权限和具体新增评论或回复 | 同一条已核实提及不重复提醒。另一条独立回复另核。断线缺口保留，不能按“未提及”静默结案 |
| [14-F 早报](14-f-combined-briefing.md#delivery)入箱待核时又收到一份更新快照 | 两路资格、候选依赖和本期履约位置。先按原投递键核对 | 新快照不能单独触发第二份早报。核实原收据后，确需更正时才走约定的更正流程。撤权时先阻断旧内容披露 |

这些判断可以按规则完成。入模摘要按[受管输入](13-persistent-agent-platform.md#run-context)另验。飞书评论、日历标题和待办内容都不能充当用户答复或修改长期指令。


<a id="roadmap"></a>

## 8. 后续 TODO 与验收顺序

[设计 13 阶段条件](13-persistent-agent-platform.md#slice-entry-gates)继续适用。跨切片工作以[设计 13 共享工作表](13-persistent-agent-platform.md#shared-delivery-work)为准。13-A 的交接范围、13-B 的点滴本人周报和 13-C 的通用发行验收均不要求部署 Connector。明确订阅的确定性任务可独立于 Memory 开放。[依赖关系](13-persistent-agent-platform.md#feature-dependencies)按是否需要持久控制、模型和跨来源组合确定。

<a id="optional-acceptance"></a>

### 8.1 可选部署的验收要求

| 情形 | 需要验证的行为 |
| --- | --- |
| 完全不部署 Connector | 原双角色无需新增 Connector 地址、密钥、数据迁移、启动顺序或探活。验证启动、就绪、能力查询、建 Agent、Session、Turn、SSE 回读、动态工具回传和重启。相关路径向 Connector 发出的请求为零 |
| 原 MCP 配置组合 | 分别验证静态和受管均关、只启用静态、只启用受管、两者并存。按相应模式验证挂载、预检、审批、调用、拒绝，以及适用的授权回调、刷新与断开。保留原 MySQL、Redis、密钥、回调和集群校验要求 |
| 只部署 Manager 扩展 | 13-A 原交接试验及业务系统直接供数的任务不额外依赖 Connector、设备或厂商授权。业务供数仍按设计 13 核验委托、来源和发布资格 |
| 已启用 Connector 后发生故障 | 托管能力不可用时按操作返回失败、等待或待核。无关会话和直连工具保持原行为。不得静默换号、移除必需的挂载或更换托管方重试 |
| 同一部署按租户选用 | 甲启用托管连接，乙只用直连。甲连接故障、限流、撤权或换版不改变乙的授权和工具目录。真实共享资源的容量隔离另验 |
| 仅启用托管前台，未部署 Manager | 用已核版本和合成来源完成当次审批与受限结果查询。Manager 请求为零。切换旧版实例时停在相关调用之前 |
| 已有运行中计划，全部 Runner 暂停服务 | 规则、来源、授权和收件箱路径正常时，确定性任务照常履约。模型任务按期限等待或记为未完成。控制和事件入口不依赖普通会话探活 |
| 先停用某租户的 Connector，再下线实例或回滚服务 | 先阻止涉及该租户的新消费和外发，核清旧许可与收据，保留受限数据隔离、独立清理和对账。旧组件无法识别隔离标记时禁止接管该域。其他租户和原直连不迁移 |

**原有门禁保持不变。** 启用受管 MCP 时，[Router](../../apps/agent-router/src/app.ts#L1973) 对 Agent 写入、新建 Session 和 Turn 仍要求有效的 Runner 集群证明。显式提交 `mcpRegistrations` 也会触发相关检查，旧请求不得自动补入空数组。Connector 的就绪只影响选择它的路径，不能追加到这项全局检查中。新受限路径按[14-A 路由合同](14-a-connector-contracts.md#scoped-entry)显式接入原有适用门禁。既有通配代理不会自动识别新方法。

### 8.2 分阶段建设

下表列出各项能力的依赖与验收证据，供开发时按需查阅。涉及普通 Runtime 的工具调用、审批或历史恢复时，按[复用边界](#reuse)核对相应条件。设备领取与回传、来源授权和业务收据仍由各自路径独立验收。

| 待办 | 建议主责与前置 | 最小验收证据 |
| --- | --- | --- |
| [14-A 公共合同](14-a-connector-contracts.md) | 业务授权方、Router、Runner、Connector 先跑通本人、单绑定、单资源的合成读取。Manager 只验后台接口样例 | 按[验收矩阵](14-a-connector-contracts.md#acceptance)核对可选部署、同号与多账号隔离、原入口门禁、仅展示隔离、调用收据、撤权、停服和恢复。真实设备与厂商另验 |
| [14-B 设备前台](14-b-device-calendar.md) | 依赖 14-A。App、BFF、Connector 和 Runner 验证受限会话、授权后领取和受保护结果 | [分端验收](14-b-device-calendar.md#acceptance)核旧公开回包抢答、同 ID 跨步骤、换机换号、提前 SSE、迟到和 Runner 重启。错误设备执行与错误结果采纳均为零 |
| [14-C 云端前台](14-c-feishu.md) | 依赖 14-A，可与 14-B 并行。先验飞书托管账号及单份 docx 首批评论只读，另评估 MCP 兼容性 | [逐项验证](14-c-feishu.md#acceptance)旧回调、重复刷新和失权不能复活连接。未经选择的账号不出站，跨空间历史、摘要、Hook 和旧 SSE 均无正文泄露 |
| [14-D 日历后台](14-d-calendar-reminders.md) | 依赖 14-B 及 Manager 的 Schedule、必要的 Wait 和交付裁决。先做确定性提醒 | [逐项验收](14-d-calendar-reminders.md#acceptance)同窗跨计划取证、领取实例换代、设备不唤醒、伪造时间、过期快照、暂停跨截止、时区切换和仅本次改期。重复答复至多一次有效唤醒。实例改期和[冲突检测](#calendar-conflict)分别取证 |
| [14-E 飞书事件](14-e-feishu-watch.md) | 依赖 14-C、机器人独立授权和 Manager 的 Watch、事件匹配、补查与交付。先验明确提及的规则通知 | [逐项验收](14-e-feishu-watch.md#acceptance)触发前订阅、激活时复查早到事件、接管后冲突失效、多副本重投、共享安装改映射、退订与重订竞争、单人撤权后释放和断线缺口。旧事件不进入新租户，平台与厂商收据各自可查 |
| 14-D/E 可选模型摘要 | 各自的规则路径通过后，再接入与 13-B 共用的受管来源合同。独立验证相应来源，不要求两条规则路径同时完成 | 固定无工具入口、读取和入模许可、真实依赖、撤权与清理确认、发布和回读。规则路径验收只证明零模型行为 |
| [14-F 组合能力](14-f-combined-briefing.md) | 14-D 日历证据、独立的本人待办读取、组合授权和调度通过后，验[跨来源早报](#combined-briefing)。待办读取单列验收，文档评论订阅不构成其前置或凭证 | [逐项验收](14-f-combined-briefing.md#acceptance)单边缺页、修订变化、重放、授权中止和旧摘要隔离。联合入模另验两路各自的受管消费。联合容量、跨域恢复和正式制品另验。外部写入按动作单独开放 |

**需要用户答复时再接入。** 14-D/E/F 的首验保留各自的交付范围。首个需要交互的场景由业务后端与 Manager 实现[卡片答复](14-a-connector-contracts.md#reply-actions)和所需的[单次跟进](13-persistent-agent-platform.md#follow-up-timers)，后续按渠道复用。验收覆盖[跨端答复与到期竞争](13-personal-agent-scenarios.md#reply-races)、[撤销后授权迟到](13-persistent-agent-platform.md#activation-decision)，另验只读渠道不产生答复或新授权。

**每个阶段的启用条件。** 先用合成数据验证。真实来源接入前要签认账号归属、数据能否入模和留存、实际端点和作用域、来源能证明的覆盖、限流、[跨域处置](04-data-lifecycle.md#persistent-scope-reconciliation)与[恢复证据](#cold-recovery)。逐项登记负责方、受测版本、结果和未覆盖范围。恢复演练和相邻租户负例从首次引入对应数据域开始，不能延至 14-F。[设计 13 后续衔接](13-persistent-agent-platform.md#connector-followup) · [进度与未完项](../PROGRESS.md#connector-plan)

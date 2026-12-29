# Agent Service 架构

本页描述当前实现的架构、协议边界与仍待实现的目标。运行版本、阶段完成度、具名验收和当前工作统一见 [PROGRESS](../PROGRESS.md)；文档变更不改变运行环境或形成新binary验收，操作与费用授权按 [AGENTS](../../AGENTS.md) 执行。

精确事实与失败记录见 [PROGRESS](../PROGRESS.md)；专题见[设计索引](README.md)。原阶段评审、迁移逐条流水、旧接口/DDL/目录树和成本假设已移至[2026-10-25历史全文](../history/2026-10-25/docs/design/00-architecture.md)，只作时间点记录。本文保留其必要安全契约，不将旧候选状态继续表述为当前进度。

## 0. 一页结论

- 两个长期服务：无业务持久状态的router负责入口/SSE转发/owner路由/fleet门禁；runner负责权威身份、SessionHost、Pi loop、凭据与工具。Gateway、MCP、hooks和workers均内嵌runner，仍为2服务/6产品JavaScript入口/2镜像。
- MySQL保存共享业务事实，并由0066 binding、DB clock、完整tuple与opaque proof决定普通session写权。Redis负责事件、热重放及独立quota/pool协调，不能从其lease/counter恢复推导普通写权限。
- 每turn独立Agent；session为历史/单写者/游标单元。共享进程隔离依赖owner、scope、配置身份、凭据、审批、预算与authority，不依赖一用户一进程。
- 当前没有runner总执行量、tenant/user活跃执行份额和跨工具总I/O的统一准入；[轻池资源补齐方案](#light-pool-resource-admission)为规划未实现，现有SSE/Gateway限额不能替代它。
- DB原子提交、模型/工具副作用与客户端收到响应是不同事实。已started未知动作不自动重放；实时delta/progress不补持久seq。
- 默认off不豁免普通路径、启动和迁移正确性。0037 grant硬拒、0054 original-primary-only destructive、旧receipt不重签、unknown不提升、适用功能的production拒绝、外部删除/自动清理off和completion=false保持。

## 1. 目标与约束

### 1.1 业务链与项目责任

主要调用场景是记录类App：用户持续输入文字、语音或图片，业务后端验证身份和访问权限，选择内部上下文，调用Agent API装配模型、skills、MCP和工具，执行后返回普通或流式结果，并按业务合同保存事实与使用量。通用runtime不绑定某个App界面或记录流程。

2000万以上 DAU 是历史 App 流量情景。记录型场景另以 [1000 万每日实际记录用户](#ten-million-recording-dau) 做目标测算。记录采用率、调用频次、峰值、执行时长和供应商额度分别验证；延迟、可用性、预算和恢复指标仍待目标环境验收。

| 职责/模块 | 所属范围 | 当前接口边界 |
|---|---|---|
| App UI、录音采集、拍照、业务记录展示 | App外部系统 | 不要求Agent Service实现终端页面或录音链路 |
| 终端用户验证、业务权限、主题/任务关联 | App后端；映射责任待正式约定 | 推荐近期由可信后端维护主题/任务到session的映射；服务仍校验实际tenant/user与资源归属 |
| App业务记录、检索、写入 | 外部业务系统 | 通过授权业务API/MCP或调用方注入；runtime不任意读取App数据库 |
| ASR/OCR、通用附件解析 | App或独立服务，责任待确认 | 不默认自建；现有image Blob上传/水合仍要求owner、字节格式和模型能力校验，不等于所有模型支持图片 |
| CDN/WAF/LB/TLS/外部API Gateway | 外部接入设施 | 可在全景中表达，不自动成为项目开发待办 |
| Runtime API、SDK、HTTP/SSE、scope、owner路由、执行与限额 | Agent Service | router为公共入口；权威service/user鉴权和执行在runner，平台管理及fresh fleet决策按独立authority执行 |
| MySQL/Redis/S3与模型、远端工具 | 外部依赖，项目负责适配 | 功能协议、数据归属与运行限制由项目定义；真实托管环境/IAM/容量另验 |
| 任意脚本、stdio、代码沙箱、通用长任务 | 后续范围 | 按真实业务需求独立评审，不能从hooks、dynamic callback或全景节点推导为已交付 |

“接入层”须按职责区分：外部TLS/WAF设施与本项目API入口不是同一层；把外部设施排除出实施范围，不排除Agent Service自身的协议、安全、流量管理和路由责任。设计、实现、部署与验收范围分别记录，外部节点不机械标成本项目todo。

### 1.2 身份、业务记录与内部执行单元

| 概念 | 含义与归属 |
|---|---|
| tenant / caller | 授权业务与调用方权限；service key、admin、operator各有边界 |
| user | 经验证或由可信业务后端委托的实际用户，不直接等同tenant |
| 业务记录 / 主题 / task关联 | App的业务对象与关联关系，不自动等同session |
| session | 服务端历史归属、单写者控制、压缩水位及事件游标单元 |
| turn | 一次Agent执行；同一session可以多turn，同一user可以多session并行 |
| SSE连接 | 可断开、更换的传输连接，不等同执行或持久任务 |

用户无需显式创建聊天会话，但当前Runtime API仍要求内部session ID。session不等于用户、设备、常驻Agent或runner。共享进程按活跃turn承载，Pi每turn新建独立Agent；隔离依赖实际owner、配置、凭据、权限、缓存身份和lease/fence，而非一用户一VM/容器/进程。

### 1.3 业务集成合同与待确认决策

推荐先由App后端维护`(tenant,user,业务主题/任务) → session`，定义跨设备选择、CAS、结束/归档以及创建响应丢失后的处理。当前[`CreateSessionRequest`](../../packages/protocol/src/session.ts)没有业务context key或session创建幂等合同；turn的`Idempotency-Key`不能消除重复session。若需要跨多个调用方共享映射能力，再单独设计原子get-or-create，不把它隐含进现有POST语义。

核心V1的[记录SDK参考集成](../../examples/record-assistant/README.md)将映射、版本记录读取与保存判定定义为App侧小接口，只用单进程内存fixture示范三轮分析、补充与追问。真实App仓储和跨进程CAS不属于该fixture的交付证明；旧版本输入会保留在runtime历史中，参考结果的`current`仅表示保存时版本匹配，不提供自动撤权、删除或副本失效。

业务历史的权限、相关性和token预算应共同决定上下文。引入App记录时，需明确授权查询或注入方式、source ID/version、允许保存的副本、业务写入权限、更正/撤权/删除通知，以及旧工具结果/summary失效规则。当前metadata透传和同session compaction不会自动完成这些工作，固定memory注入也不是跨session记忆系统。

普通反问可以结束当前turn，由下次补充开启新turn。权限审批、活动turn内工具回调、跨天挂起和外部回调恢复分别定合同。长期任务的目标方案见[设计13](13-persistent-agent-platform.md)，具体实施范围与业务接入仍待细化。业务检索、记忆与ASR/OCR的责任按各自接入协议评审。

### 1.4 业务编排与服务角色的区分

当前已交付拓扑为 `agent-router` 和 `agent-runner` 两个角色，Runner 使用 Pi adapter。跨任务语义协调属于编排层，Router 处理 HTTP/owner 路由，Runner 承载一次有限执行。业务侧决定来源事实和权限，Runtime 负责已保存副本的投影与压缩正确性；模型调用前有效性检查和业务结果保存 CAS 分别验收。

现有 API 的业务接入、上下文与客户端约束见[设计10](10-task-context-and-orchestration.md)。[设计13](13-persistent-agent-platform.md#architecture) 描述规划中的三角色目标，新增 `agent-manager` 持有平台目标、任务与调度，异步派发继续经过 Host 的身份、authority、预算、取消和提交边界。当前 active steer 接收活动 Turn 的补充，resume 读取状态，SSE 重连恢复观察；长期等待与后续 Run 按平台提案设计。研究来源见[Super-agent分析](../research/08-superagent-prototype-analysis.md)。

[13-A 交接时序](../../changes/021-persistent-agent-handoff/design.md)已纳入[冻结的本机试验规格](../../changes/021-persistent-agent-handoff/change.md#freeze-review)，尚未实施。Manager 裁决首次受理、停止和单次派发许可，Runner 独立登记执行并保持当前写权。两侧可共用 MySQL 实例，分 schema、账号与连接池。规划中的控制入口在 Runner 全停时保留限额内查询与停止能力，受管 Session 隔离普通读写和镜像。下面的现行双角色图及启动合同保持不变。

**持续运行的目标路径（规划）。** 用户离线期间由 Manager 保存承诺、等待和交付进度。到期或收到事件后先核授权与规则，需要语义分析才分配短执行。用户答复携带原问题关联，恢复业务工作时重新核权。[后台流程图与实现对照](../research/18-always-on-agents.md) · [事件分流](13-persistent-agent-platform.md#wake-routing) · [卡片答复](14-a-connector-contracts.md#reply-actions)


来源绑定首包的候选范围与详细合同见[11 来源绑定与上下文失效（规划）](11-source-context-invalidation.md#scope)。它沿用上述服务职责；推荐仅面向新opt-in会话，普通会话保持当前合同，不据设计提案升级现有环境。


## 2. 技术选择

当前使用TypeScript/Node24、Hono、固定Pi adapter、MySQL、Redis与S3-compatible/受限本地BlobStore。实际依赖和精确版本以 [package.json](../../package.json)、[core manifest](../../packages/core/package.json)及[lockfile](../../pnpm-lock.yaml)为准。调研形成时的替代方案见[历史全文](../history/2026-10-25/docs/design/00-architecture.md#2-调研结论摘要)；它们不构成第二engine、Kafka、Kubernetes或重池已交付证明。

## 3. 总体架构

<a id="architecture-view-index"></a>

### 3.0 视图分工与阅读顺序

总体图回答“谁负责、组件在哪里、依赖谁”；行为图回答“何时提交、如何循环、失败后怎样处理”。下表列当前视图；§3.2展示已实现组件，§3.3按职责分层并标明轻池现状与重池规划。图表达协议，不产生部署验收。

| 视图 | 回答的问题 | 位置 |
|---|---|---|
| 业务全景/责任 | App、业务数据、外部设施与本项目如何分工 | [§3.1](#31-全景业务架构与范围) |
| 当前组件 | 两个服务、runner内组件、模型/工具支路与并列依赖 | [§3.2](#32-当前实现架构) |
| 分层与轻/重池 | 接入、内核、执行能力、模型治理和存储如何分工；已实现与规划的边界 | [§3.3](#current-layered-architecture) |
| turn接收时序 | 鉴权、租约、fence、摘要、turn-start与响应的先后 | [§4.6](#turn-request-sequence) |
| 所有权接管 | 旧新runner和MySQL authority怎样拒绝旧proof、修复旧执行 | [§4.7](#ownership-handoff-sequence) |
| SSE与取消 | 订阅/回放/补gap怎样交接，断流与interrupt为何不同 | [§4.8](#sse-recovery-sequence) |
| 上下文数据流 | 持久历史怎样变成本次有限模型上下文 | [§6.2](#context-projection-flow) |
| Agent智能循环 | 模型、工具、审批、安全阀和业务提交如何闭环 | [§6.6](#agent-step-loop) |
| MCP管理、授权与运行 | 配置owner与actual-user凭据为什么分开，何时注册 | [§7.2.1](#mcp-control-runtime-flow) |
| DCR状态机 | 一次claim、派发标记、ready与unknown怎样转换 | [§7.2.2](#dcr-registration-state) |

发布/迁移的目标环境合同见[部署契约](../operations/local-and-deployment.md)，分域T1/T3及受控恢复见[生命周期](04-data-lifecycle.md)。实际副本、网络与故障域需目标资源确认，不能从组件图推导。

### 3.1 全景业务架构与范围

```mermaid
flowchart LR
  U["App UI：文字、录音、图片<br/>外部"] --> B["App后端 / 集成SDK库<br/>验证用户、业务授权、主题/session映射"]
  B <--> D["App业务记录与检索<br/>外部"]
  B <--> M["ASR/OCR/附件处理<br/>外部，责任待确认"]
  B --> E["WAF / LB / TLS / API Gateway<br/>外部基础设施"]
  E --> S["Agent Service API<br/>本项目"]
  S --> P["模型厂商<br/>外部"]
  S <--> T["授权业务工具 / MCP<br/>外部"]
  S <--> I["MySQL / Redis / 对象存储<br/>项目适配，基础设施外部"]
```

图表达业务调用关系，不授权runtime绕过业务接口访问App数据，也不要求本项目建设图中的全部外部模块。主题/session映射当前是推荐的App后端职责，仍需集成合同确认。

### 3.2 当前实现架构

```mermaid
flowchart TB
  C["可信业务后端<br/>service key + 实际用户证明"] --> E["外部 TLS / WAF / LB"]
  subgraph SERVICE["Agent Service：两个长期服务"]
    direction TB
    subgraph ROUTER["agent-router 进程"]
      R["公共 Runtime API / SSE<br/>owner 路由、受限重路由、fleet 门禁"]
      RM["独立平台管理面<br/>operator / OAuth callback"]
    end
    subgraph RUNNER["agent-runner 进程：共享轻池"]
      direction TB
      A["权威 Auth / Scope / Owner"] --> H["SessionHost<br/>写操作串行、lease/fence、幂等<br/>审批、预算、提交、取消、repair"]
      subgraph EXEC["智能执行组件：同一 runner 内"]
        direction LR
        X["上下文装配<br/>agent / history / compaction<br/>skills / Blob / 固定 memory"]
        P["PiEngine / Agent loop<br/>每 turn 独立对象"]
        G["ProviderGateway<br/>BYOK / 平台池<br/>quota / breaker<br/>已证明未派发fallback"]
        T["ToolRuntime<br/>builtin / dynamic"]
        M["受管 HTTP MCP<br/>actual-user OAuth / pool<br/>显式DCR，见专项图"]
        X --> P
        P --> G
        P <--> T
        T <--> M
      end
      H --> X
      H -. "生命周期与提交边界" .-> P
      K["固定可信 Hooks / Middleware<br/>tenant observer v2仅观察"]
      K -. "每step模型准备" .-> P
      K -. "工具关口" .-> T
      W["内嵌生命周期 workers<br/>各自窄化 authority"]
    end
    R -->|"转发 / 认证fleet owner观察"| A
    RM -. "受控管理 / 授权回调" .-> M
  end
  E --> R
  subgraph DATA["共享持久化与协调依赖：基础设施外部"]
    direction LR
    D[("MySQL<br/>sessions / 当前binding / DB clock<br/>业务事实、配置、密文")]
    RD[("Redis<br/>事件 / Streams / 缓存<br/>独立quota / pool协调")]
    B[("对象存储<br/>Blob / skills / export / backup")]
  end
  H -->|"exact proof / fenced事务"| D
  H -->|"事件bus"| RD
  G -->|"quota / pool"| RD
  X -->|"授权水合"| B
  M -->|"配置 / token CAS"| D
  W -->|"窄化 job / receipt"| D
  G --> V["外部模型厂商"]
  M <--> MT["外部 AS / MCP"]
  T <--> DY["受授权调用方<br/>活动 turn 动态结果"]
```

实现依据为[`router/app`](../../apps/agent-router/src/app.ts)、[`runner/auth`](../../apps/agent-runner/src/auth.ts)、[`SessionHost`](../../packages/core/src/session/host.ts)、[`PiEngine`](../../packages/core/src/engine/pi.ts)、[`ProviderService`](../../packages/providers/src/service.ts)和受管MCP/skills/hooks模块。框内组件属于所在进程；实线表示主要调用/数据依赖，虚线表示治理或管理关系，不表达时序：Host控制审批、持久化和账务，engine不得绕过authority直接提交业务事实。主链路为身份/owner校验→session串行及lease/fence→必要repair→模型/工具/上下文preflight→原子turn-start→loop与逐步提交→turn终结。

MCP管理/OAuth是另一条受控链：管理scope选择immutable配置→显式DCR注册或已有预注册client→actual-user OAuth→工具发现→强审批/write-ahead→调用/持久结果→后续模型步骤。共享配置不共享用户token，管理权限不授予普通writer或任意工具执行权。当前图不包含跨session自动检索、通用长期任务、任意脚本、stdio/沙箱和Kafka；它们不是已有实现。

| 逻辑组件 | 当前进程边界与状态 | 扩缩容/依赖 |
|---|---|---|
| agent-router | 两长期服务之一；无业务持久状态，但有连接、peer能力观察与门禁状态 | 连接数/QPS；依赖稳定configured地址和共享Redis |
| agent-runner轻池 | 两长期服务之一；活跃turn/回调/池在内存，权威事实在共享存储 | 活跃turn、内存、I/O、供应商quota；不是永久user Agent |
| ProviderGateway、tools、hooks、生命周期workers | runner内库/内嵌循环，不新增服务 | 保留实际身份、事务和资源治理边界 |
| 独立schema/备份恢复/selected维护命令 | 既有显式one-shot入口/模式 | 独立operator权限、停服与exact-run门禁，不是daemon |
| 重池/exec-server/其它harness进程 | 后续规划，尚未交付 | 先证明代码执行隔离需求，再定资源和权限合同 |

<a id="current-layered-architecture"></a>

### 3.3 分层总览与轻池 / 重池边界

本图补充§3.2的当前组件图，按外部业务、接入路由、Runtime内核、执行能力、模型治理和共享存储分层。**轻池已实现，重池为尚未交付的规划**；层表示职责，不表示每个请求都必须串行经过所有框。实线为当前主要调用/依赖，虚线为治理关系或明确标注的未来接口。

```mermaid
flowchart TB
  subgraph BUSINESS["① 外部业务与接入设施"]
    APP["App经可信业务后端（SDK集成）<br/>登录与业务权限、记录/主题到session映射"]
    EDGE["TLS / WAF / LB<br/>外部设施，HTTP / SSE直通"]
    APP --> EDGE
  end

  subgraph CURRENT["当前产品：两个长期服务"]
    ROUTER["② 接入与路由层：agent-router<br/>公共HTTP / SSE、owner路由、configured-fleet门禁<br/>独立平台管理与OAuth回调"]

    subgraph RUNNER["agent-runner 进程：共享轻池"]
      subgraph KERNEL["③ Runtime内核层"]
        AUTH["Auth / Scope / Owner校验"]
        HOST["SessionHost<br/>authority、串行写入、幂等、审批、预算、提交与repair"]
        CONTEXT["上下文装配<br/>历史、compaction、skills、Blob、固定memory"]
        LOOP["PiEngine / Agent loop<br/>每turn独立Agent对象，模型—工具—结果循环"]
        AUTH --> HOST --> CONTEXT --> LOOP
      end

      subgraph LIGHT["④ 当前轻池执行能力：同一runner内"]
        TOOLS["ToolRuntime<br/>受控builtin / API / 活动turn动态工具"]
        MCP["HTTP MCP<br/>固定/受管配置、实际用户OAuth、连接池"]
        EXT["固定可信hooks / middleware<br/>root-authority子任务，无租户任意代码"]
        WORKERS["内嵌生命周期workers<br/>按各自gate与窄权限运行"]
        TOOLS <--> MCP
      end

      GATEWAY["⑤ 模型治理与适配层：runner内库<br/>ProviderGateway / Pi provider adapter<br/>BYOK、quota、key pool、breaker、仅未派发fallback"]
      HOST --> TOOLS
      LOOP <--> TOOLS
      EXT -. "策略 / 观察 / 共享预算" .-> HOST
      LOOP --> GATEWAY
    end
    ROUTER --> AUTH
  end
  EDGE --> ROUTER

  subgraph FUTURE["规划：隔离重池，尚未交付"]
    HEAVY["shell / 文件系统 / stdio MCP / scripts与resources<br/>隔离进程、容器或沙箱；exec-server/替代harness为候选<br/>接口、调度、生命周期与资源配额待设计和验证"]
  end
  TOOLS -. "未来隔离执行边界：当前未接线" .-> HEAVY

  subgraph DATA["⑥ 共享持久化与协调依赖：基础设施外部"]
    MYSQL[("MySQL<br/>0066普通session authority与DB时钟<br/>业务历史、配置、审批、usage / billing")]
    REDIS[("Redis<br/>事件分发 / 热重放 / 缓存<br/>quota / pool / MCP协调")]
    BLOB[("Blob / 对象存储<br/>图片、大结果、skills包、export / backup<br/>按各自门禁使用")]
  end
  HOST --> MYSQL
  HOST --> REDIS
  CONTEXT --> BLOB
  MCP --> MYSQL
  MCP --> REDIS
  GATEWAY --> REDIS
  WORKERS --> MYSQL

  GATEWAY --> MODEL["外部模型服务<br/>具体provider / model能力分别验证"]
  MCP <--> REMOTE["外部MCP / OAuth AS / 业务工具"]
```

“池”描述执行负载和隔离方式，不按模型大小分档，也不表示已经存在独立pool服务或自动扩缩容控制器。当前一个runner承载多个tenant/session的活跃turn；hooks、middleware、子任务、MCP池与worker都在runner进程内，不是一用户一进程或永久用户Agent。内置API和远程工具仍需各自的网络/权限/副作用边界，轻池不等于任意代码安全执行环境。

| 执行形态 | 当前范围 | 隔离与部署含义 |
|---|---|---|
| 共享轻池 | 已实现的模型循环、受控API/HTTP MCP、skills文档、固定hooks/middleware与根authority子任务 | runner内对象与身份/权限隔离；普通session写入由MySQL0066授权，Redis负责独立协调；仍是router/runner两服务 |
| 隔离重池 | shell/fs、stdio、脚本/resources及更重的执行环境尚未交付 | 未来需选择隔离单元并定义文件/网络/凭据/资源/销毁合同；当前Agent API的`sandbox`只接受`none`，图不授予启动或部署能力 |

模型是loop的一条调用支路，工具是另一条支路；ProviderGateway位于runner内，不是第三个模型网关服务。MySQL、Redis和对象存储是并列依赖，不是全部调用都必经的线性存储流水线；具体Blob/S3/备份/生命周期权限以各专题为准。图只画主要连线，不能据缺少一条线推断模块没有其它受限存储访问。

实现依据：[runner装配](../../apps/agent-runner/src/main.ts)、[每turn Pi Agent](../../packages/core/src/engine/pi.ts)、[router owner观察](../../apps/agent-router/src/registry.ts)、[当前Agent sandbox约束](../../packages/protocol/src/agent.ts)。轻/重池详细能力见[§7.6](#76-沙箱分层一期只建轻池)，子任务见[02](02-subagents.md)。真实副本、TLS、故障域、容量与生产验收由[部署契约](../operations/local-and-deployment.md)约束；图不承诺通用turn密度、HA或已完成目标部署。

原总体分层思路及旧ASCII图保留在[归档§3.3](../history/2026-10-25/docs/design/00-architecture.md#current-layered-architecture)与[历史职责对照](../history/2026-10-25/docs/design/00-architecture.md#34-历史方案按职责对齐)。旧方案的同进程peer-forwarding、Redis普通写权、Kafka/PG/TiDB和多harness并行不是当前实现，本图按现有代码重新表达，不照搬旧组件与验收状态。

## 4. 有状态性与分布式一致性

### 4.1 三层有状态性（沿用前期方案，结论不变）

| 层次 | 要求 | 不满足的后果 |
|---|---|---|
| 一个 turn 之内 | **强制单所有者** | 两个 writer → seq 冲突、工具重复执行，数据损坏 |
| 同 session 跨 turn | 优选亲和 | 只是变慢（上下文冷启动） |
| 同用户跨 session | 不需要 | — |

### 4.2 所有权与租约

当前同session的turn-start、显式compaction及相关写操作仍经runner本地串行队列；普通GET、订阅和interrupt不概括为均经此队列。MySQL模式0066由sessions完整tuple、当前binding、真实DB时间及事务锁提供live authority。固定acquire command绑定实际runner/boot/nonce、expectedFence和owner；确认后才获得不可由数值fence或JSON补造的opaque proof。unknown只确认同一command，不更换nonce或退回Redis。业务写入在同一事务内重验proof、binding、root/owner/fence与DB-time后发布原子写集。

新owner实际提交acquire后再重读session/receipt、repair和preflight；同runner不再因名称相同自动复用旧lease。原work真正settle后exact release旧proof，后续turn用新command取得新proof/fence；warm内容缓存本身仍可保留。失权guard不会被迟到renew复活，不把abort或grace到期当原生work已结清；进程owner仍须实际join。路由通过认证全configured-fleet观察，只有一致fresh结果才判断live/no owner，不完整/冲突为unknown；它不授予写权限。

Redis的bus/热重放/缓存、Gateway及其它独立协调和配额域仍按各自合同工作；Redis lease/counter被删、恢复或回退不再授权普通session接管。MySQL物理回退、双primary、部署凭据泄露及真实HA仍不由本切片证明。0066启动没有inactive/numeric/Redis fallback，既有session须按[schema bootstrap §5.5](../operations/schema-bootstrap.md#55-0066-单一-mysql-authority独立停止窗口与固定初始绑定)完成全writer停服、旧runtime所有host退休、独立迁移/metadata、新账号固定初绑与同command确认。实现见[Host](../../packages/core/src/session/host.ts)、[authority guard](../../packages/core/src/session/authority.ts)、[MySQL authority](../../packages/store/src/mysql/session-authority.ts)、[binding](../../packages/store/src/mysql/session-authority-binding.ts)和[router观察](../../apps/agent-router/src/registry.ts)。原Redis普通authority方案已由0066取代，历史键与请求顺序见归档；Redis其它独立域仍有各自正确性意义。


### 4.3 故障场景

| 场景 | 当前行为与限制 |
|---|---|
| router重启/SSE断开 | 客户端按持久seq重连，turn继续；临时delta/progress不补发 |
| runner在turn中崩溃 | 下一写请求取得lease和新fence后做orphan repair；保留已提交事实，旧turn终结为interrupted，工具分NOT_STARTED/OUTCOME_UNKNOWN；不恢复原模型栈、不盲目重放已派发动作 |
| runner发布/缩容 | drain停止新turn，在grace内等待现有turn完成，到期后取消并有界等待结算；没有持久暂停在step边界再跨runner续跑的协议 |
| 审批等待时 runner 重启 | 审批行持久化，等待回调依赖进程。新 Owner 修复原根 Turn 时将其待决审批过期并标记 `system:owner_lost`，续聊开启新 Turn。[子审批可能仍待决](../research/34-subagent-approval-takeover.md)，不能据根审批状态判断整树已关闭 |
| 调用resume | 返回session/近期turn/pending审批标识的快照，不恢复原执行，不因读快照自动接管 |
| 显式interrupt | 发起abort及审批取消，有界等待后可能返回仍在结算的turn；不证明厂商或工具副作用回滚 |
| Redis中断/丢失/回退 | 不改变0066 MySQL live authority；事件提示/缓存及独立配额域可降级或拒绝，持久事件按MySQL补齐。MySQL HA与跨域恢复另验，不把Redis重建等同全域恢复 |

依据为[`host.ts`](../../packages/core/src/session/host.ts)的repair、interrupt和drain，以及[`runner/app.ts`](../../apps/agent-runner/src/app.ts)的resume入口。原“step checkpoint后释放”“重发未决审批”目标表见归档，不作为当前实现承诺。


### 4.4 事件扇出与重放

持久事件先随业务写集提交MySQL，再发布Redis；实时delta/progress没有持久seq，不写业务历史或Redis Stream。订阅先接live再补历史，按seq去重并从MySQL补gap，避免回放与订阅之间漏持久事件。超过热Stream保留窗口仍可读取持久业务事件和最终文本，不恢复逐token输出；具体支持事件以协议源码为准。

当前[SSE writer](../../apps/agent-runner/src/sse.ts)采用runner本地共享连接准入、单pump和有界in-flight；[Host订阅](../../packages/core/src/session/host.ts)使用单worker、queue/replay字节与事件数及episode期限，并等待实际退订。默认上限由[observation.ts](../../packages/core/src/session/observation.ts)定义：128总连接/32每tenant、queue256事件/4MiB、单frame2MiB、单replay10000事件/32MiB及30秒replay/stall。超限关闭观察，客户端仍可按持久游标重连。它们不证明全进程RSS硬上限、跨fleet公平性、真实LB或持续生产容量。

来源感知新模式保留SSE的详细规划见[11 §SSE与重放](11-source-context-invalidation.md#sse-replay)，包括显式模式协商、观察视图、失效后的队列关闭和安全恢复；这些规则尚未实现，不改写本节的当前普通SSE行为。数据库检查不使已交给网络的字节可撤回。

Stream分片/Kafka选择依赖§9的实际到达率、存储与SLO；旧固定20M负载假设见归档，不是当前规模证明。


### 4.5 接收、提交、派发与可见结果

| 边界 | 当前保证 | 限制 |
|---|---|---|
| MySQL fenced commit | 同一业务写集的item/event、状态、usage/billing及receipt原子提交 | 不保证客户端必收到响应；模型和远端工具不在该事务内 |
| turn接收 | preflight后持久提交turn-start/user item/events/幂等receipt，再启动主turn loop；202是durable接受 | preflight摘要可能先派发并独立记账；202不等于模型或外部业务完成，session创建不因此获得turn幂等语义 |
| 模型请求 | 记录实际派发与已报告usage，完整估价与unknown分开；Pi请求明确零自动重试 | 取消不证明未执行/未收费，估价不等于厂商账单 |
| 工具 | 审批、write-ahead、started证据和持久结果；失联分类结果未知 | 不承诺与DB共同exactly-once，不盲目重试unknown |
| SSE | 持久seq重连补齐；已接受执行不因客户端断流而取消 | delta/progress为实时观察，不逐token重放 |

<a id="turn-request-sequence"></a>

### 4.6 turn请求、接收与提交时序

本图聚焦一个新turn的主路径；幂等重放、同session busy/steer、拒绝与fenced分支仍遵循正式合同。F/C/S/E只是图中助读记号，不新增API、schema或receipt类型。

```mermaid
sequenceDiagram
  participant C as 可信API调用方
  participant R as Router
  participant H as Runner HTTP / Host
  participant L as MySQL SessionAuthority
  participant D as MySQL业务事务
  participant P as PiEngine
  C->>R: POST turn + user proof + Idempotency-Key
  R->>H: 认证全configured-fleet owner观察
  H->>L: fresh identity与DB-time owner读
  L-->>H: live owner或no owner
  H-->>R: 一致观察；不完整/冲突为unknown
  R->>H: 受控转发到选定runner
  H->>H: 权威鉴权、owner检查、启动串行队列
  H->>D: 读取session及匹配receipt
  alt 可安全幂等重放
    D-->>H: 已有turn
    H-->>R: 200 JSON + Idempotency-Replayed
    R-->>C: 返回原turn，不新建loop
  else 接受新执行
    H->>L: F：固定command acquire；unknown仅同command确认
    L-->>H: COMMIT，确认opaque proof与新fence；不增加业务seq
    H->>H: 立即启动续租guard
    H->>D: 重读session/receipt，必要时repair旧turn
    H->>H: model/tools/skills/history/Blob/预算preflight
    opt 需要摘要且成功
      H->>H: summariser真实模型请求
      H->>D: C：summary + watermark + usage/billing
      D-->>H: COMMIT
    end
    H->>D: S：turn + user item + events + idem + active
    D-->>H: 原子COMMIT
    alt 非流式
      H->>P: begun.run，启动主turn loop
      H-->>R: 202，表示持久接受
      R-->>C: turn身份
    else 流式
      H->>H: attach订阅并回放已提交开始事件
      H-->>R: SSE开始事件可先发送
      R-->>C: SSE转发
      H->>P: attach finally调用run，失败也必须run
      Note over H,P: 后续loop执行与SSE发送并行
    end
    P-->>H: 逐step回调，具体提交见Agent loop图
    H->>D: E：仍有权时提交turn终态/session idle
    D-->>H: COMMIT
  end
```

L与D是同一MySQL的authority及业务逻辑关口，不是两个独立存储。S提交后才可启动主turn loop；但preflight的摘要请求及其独立账务可能先于S发生，不能写成“turn-start前绝无付费模型请求”。摘要已派发后失败/取消按现有失败账务合同结清，不因缺S而伪造免费或重派。HTTP attach失败也须运行已接受turn，避免持有lease却永不执行。启用hooks/子任务等可能增加正式提交边界，本图不替代完整事务合同。

依据：[HTTP分支](../../apps/agent-runner/src/app.ts)、[Host beginTurn/maybeCompact/finishTurn](../../packages/core/src/session/host.ts)、[Pi adapter](../../packages/core/src/engine/pi.ts)。202、模型/工具副作用、DB COMMIT和客户端可见结果分别判断；SSE细节见§4.8。

<a id="ownership-handoff-sequence"></a>

### 4.7 正常lease失效后的接管与fencing

0066的MySQL authority在同一binding和DB-time下原子判断expiry及fixed expectedFence；Redis不参与这个决定。这里恢复的是新owner对旧执行的修复，不迁移原Pi对象。图中两个MySQL参与者是同一DB的逻辑关口。

```mermaid
sequenceDiagram
  participant O as 旧runner
  participant L as MySQL authority事务
  participant N as 新runner
  participant D as MySQL业务事实
  O->>L: exact proof周期续租
  N->>L: acquire固定expectedFence / boot / nonce
  alt 旧proof按DB-time仍live
    L-->>N: busy，不执行新turn
  else lease失效且CAS匹配
    L-->>N: COMMIT，新opaque proof与更高fence
    N->>N: 立即建立续租guard
    N->>D: 重读session及幂等receipt
    opt 存在旧活跃turn
      N->>D: repair旧turn和审批
      D-->>N: COMMIT及持久事件
      Note over N,D: 旧工具仍分NOT_STARTED/OUTCOME_UNKNOWN
    end
    N->>N: preflight，再按正式路径接受新turn
    O->>D: 使用旧proof写入
    D-->>O: exact binding/tuple/fence/expiry不符，拒绝
  end
  Note over O,L: 失权关闭准入并abort；进程owner仍须join原work
```

同runner的新claim也须新command/proof，不以runnerId相同续活；旧work未真正结清不提前release。unknown只confirm原command，不更新expectedFence或重获替代proof。失权后不能补写自己的terminal；新owner按来源修复，已started动作不自动重放，审批不续原等待栈。普通模型step不是每步都await DB admission，本图不作每步派发强隔离承诺。依据：[guard](../../packages/core/src/session/authority.ts)、[MySQL authority](../../packages/store/src/mysql/session-authority.ts)、[Host](../../packages/core/src/session/host.ts)。

<a id="sse-recovery-sequence"></a>

### 4.8 SSE订阅、持久重放与两种取消路径

```mermaid
sequenceDiagram
  participant C as API调用方
  participant H as Runner订阅/SSE
  participant B as Redis事件总线
  participant D as MySQL事件日志
  participant T as 活跃turn
  C->>H: GET events，after / Last-Event-ID
  H->>H: 实际用户与session owner校验
  H->>B: 先订阅live，开启buffer
  H->>D: 分页读取seq大于游标的持久事件
  D-->>H: 已提交事件
  H->>H: 按seq去重，排空buffer，切live ordered chain
  H-->>C: 持久事件携带id
  B-->>H: 后续持久事件或实时delta/progress
  opt 出现seq gap或Redis重连
    H->>D: durable catch-up
    D-->>H: 缺失里程碑
  end
  H-->>C: 持久seq有id；实时delta/progress无新id
  alt 仅SSE断开
    C--xH: 传输连接关闭
    H->>B: unsubscribe
    Note over C,T: 已接受turn继续；之后按持久游标重连
  else 独立HTTP请求显式interrupt
    C->>T: 已授权interrupt，路由到owner
    T->>T: 关闭准入、取消pending审批、abort模型/工具
    T-->>C: 有界等待后的状态，可能仍在结算
    Note over C,T: 不证明外部副作用回滚，也不自动重派unknown
  end
```

router负责转发连接，图中省略该代理以突出订阅交接。持久事件先随业务提交再发布；回放不恢复临时delta或原SSE/Pi对象。队列、replay与stall受§4.4的本地资源上限约束；超限关闭观察不取消已接受turn，也不证明跨fleet公平性。依据：[Host subscribe/interrupt](../../packages/core/src/session/host.ts)、[SSE writer](../../apps/agent-runner/src/sse.ts)、[events入口](../../apps/agent-runner/src/app.ts)。


## 5. 对外协议（agent-router 公网入口 / agent-runner 执行 API v1）

对外资源为session、turn与item；session是本服务的owner/history/并发单元。实际ID格式、字段与兼容行为以协议schema为准。

当前端点、字段、错误信封和兼容边界以[`packages/protocol/openapi.json`](../../packages/protocol/openapi.json)、对应route及专用合同为准。MCP/skills/hooks、受保护L0 metrics已有已发布子能力，不能一概称“未实现”；`fork`、重池和其它目标态也不能因出现在原资源表中就当已交付。当前范围见§11；原资源/事件示意表已归档。

### 5.1 鉴权

双层：`Authorization: Bearer <service_api_key>`（→ `tenantId`，服务级）+ `X-User-Id`（或租户配置的端用户token，→ `userId`）。`principal = (tenantId, userId)`贯穿业务存取；用户凭据及可变执行缓存按正式scope、实际subject和配置版本隔离，共享配置缓存遵循其配置身份，不能笼统要求所有缓存都按principal分片。

当前精确合同见[身份设计](01-identity-and-auth.md)及[`auth.ts`](../../apps/agent-runner/src/auth.ts)：`trusted_caller`依赖持service key的可信租户后端验证并委托本tenant用户；终端不得持该key。`end_user_token`以验证后的subject决定user，若同时提交X-User-Id必须一致。session普通路径要求实际user，admin管理与runtime权限分开，platform/operator为独立authority；共享配置缓存可按其正式身份复用，但不能混用用户凭据或可变执行状态。

### 5.2 资源与端点

内部session由调用方显式创建/选择，绑定agent version与owner；App隐藏session的映射、创建CAS和response-loss处理仍须§1.3的业务合同。turn幂等作用域为tenant/user/session；接收、执行、业务提交、SSE可见与终结分开，见§4.5。resume是快照读取，不是长期执行恢复。


### 5.3 输入与信封

当前输入、模型选择、limits、busyPolicy和dynamic tool字段以[turn协议](../../packages/protocol/src/session.ts)与OpenAPI为准。text、owner-scoped image和显式skill均须实际能力/agent/owner校验，mention尚未开放；metadata不提供业务检索或长期记忆权限。可运行HTTP/SDK流程见[体验手册](../operations/http-experience.md)，原示例模型和未实现字段见归档，不作为可执行请求。

### 5.4 事件类型

持久里程碑事件与实时delta/progress的区分见§4.4；业务items/events可能含正文或快照，须适用内容授权与生命周期，不可作为普通诊断日志无限保留。支持事件以[事件协议](../../packages/protocol/src/event.ts)为准；resume不重发原等待栈，实际恢复见§4.3。


### 5.5 错误码

HTTP status和闭合错误字段以当前OpenAPI/route为准。unknown外部结果、幂等冲突、busy、lease conflict、quota与draining分别处理，不能从通用错误文本/零token推断安全重试；公共响应不携带原始上游正文、URL或secret。

### 5.6 客户端投影与聊天动作边界

App客户端或本地H5展示服务端事实，并可维护独立草稿、临时delta和派生步骤/引用；这些状态不授予写权，也不替代Host选择模型上下文。[chat-demo研究](../research/09-deepseek-chat-demo-analysis.md)支持吸收客户端分层与渲染方法，本轮保留router/runner及Pi分工。现有H5正确性机制与未来富文本、编辑/重新回答/继续/分支的条件见[设计10 §5.1–5.2](10-task-context-and-orchestration.md#chat-client-projection)；后者均不因本文获得新API。`parentSessionId`只关联会话，不提供历史fork，停止观察也不等于interrupt或服务端完成。

## 6. agent-runner 内部设计

### 6.1 AgentEngine 接口（harness adapter 边界）

当前接口由[`engine/types.ts`](../../packages/core/src/engine/types.ts)定义：`AgentEngine.start(params,sink)`返回带`steer/interrupt/done`的`EngineRun`。Pi负责模型/工具loop，Host负责身份、审批、authority、持久化、预算与恢复；每turn建立独立Agent，并显式装载该session上下文。`prepareModelStep`、工具前write-ahead和结果提交等sink边界不能被替换harness绕过。

保留当前Pi精确版本与adapter，只有可证明的兼容、隔离、性能或维护收益出现后才评估替换。独立执行进程需重新定义IPC、取消、状态归属、审批、usage和恢复；NativeEngine仍为规划退路，不能作为已验第二运行时。旧runTurn接口和“双实现契约”见归档，属于设计目标；当前NativeEngine尚未交付。


### 6.2 上下文装配与前缀稳定

当前流水线由[`host.ts`](../../packages/core/src/session/host.ts)、[`history.ts`](../../packages/core/src/context/history.ts)、[`compact.ts`](../../packages/core/src/context/compact.ts)与[`assemble.ts`](../../packages/core/src/context/assemble.ts)共同实现：

1. 按session的agent version和实际tenant/user解析模型、工具、skills、hooks与有效limits。
2. 从最近压缩的首条保留序号起读取最新的最多 5,000 条 Item。先选择历史 Skill 输出并按需水合和预留快照预算。持久历史可以更多。
3. 按原始项规划上下文，按条件生成摘要和保留段。再对当前历史做有界 Blob 水合、投影和结果裁剪，加入当前输入。
4. 使用固定instructions、服务端解析的skill目录和工具声明形成前缀/epoch；实际模型调用准备边界可以应用固定可信middleware。

| 概念 | 当前状态 | 不应推导的能力 |
|---|---|---|
| 服务端持久历史 | items/events等业务事实在共享存储 | 全部历史都进入当前模型 |
| 本次模型上下文 | 按版本、压缩水位、预算与资源上限形成投影 | 整用户/跨session历史或任意App数据访问 |
| 固定memory注入 | [`middleware.ts`](../../packages/core/src/hooks/middleware.ts)按实际subject ACL注入可信配置prefix/append，已有发布范围 | 自动检索、记忆写回、来源更新或失效系统 |
| 跨session用户记忆/业务检索 | 归属、授权、source/version及修改删除传播合同待定 | 由compaction、metadata、skills或MCP自动形成 |

5000条是当前有界读取行为，不是历史删除。极长短消息历史、summary是否仍在有效窗口、工具配对与上下文缺口表达需另行验证；不据静态上限认定已发生数据丢失。若App记录被复制进item、工具结果或summary，原记录更正/删除不会自动替换这些副本，必须由业务合同明确失效与重建行为。

<a id="tool-result-history-risk"></a>

**普通 Runtime 已知问题。** [研究 19～41](../research/README.md#runtime-tool-findings)以合成输入做进程内对照。下表区分已复现行为与待验边界，尚未核定生产影响范围。[设计 15](15-tool-execution-consistency.md)的[实施规格 022 v1](../../changes/022-tool-execution-consistency/change.md#freeze)已定稿，开发暂缓。以下问题尚未修复。后续复用相关路径仍须核对[接入边界](15-tool-execution-consistency.md#integration)与[验收条件](../PROGRESS.md#tool-history-follow-up)。

| 环节 | 已知行为和限制 |
| --- | --- |
| 生成与执行 | [分片合并和出站改名](../research/23-provider-tool-call-identity.md)会改变调用身份。[同批重号](../research/22-same-step-tool-call-identity.md)时，执行过的调用可缺少开始标记。合成逐次改参还复现审批参数与实际参数错配，未证默认配置绕过 |
| 唯一 ID 下的参数 | [残缺 JSON](../research/28-provider-tool-argument-integrity.md)可经宽松解析后执行。合法 JSON 经 [SDK 规范化](../research/29-tool-argument-normalization.md)后，审批与执行一致，持久项和下一请求却仍用原值 |
| 审批与声明 | [已中断的审批](../research/30-approval-wait-lifecycle.md)可能留下会话许可。[同名换声明](../research/31-dynamic-tool-declaration-authority.md)可复用裸名称授权。新协议拟从[动态 Turn 启动](15-tool-execution-consistency.md#declarations)核资格 |
| 动态回包 | [普通及子任务路由](../research/20-dynamic-tool-late-results.md#runner-probe)均可误收同号旧结果。[同批审批与等待](../research/26-dynamic-tool-wait-lifecycle.md)之间存在间隔。仅看开始标记无法判断能否回包 |
| 结算 | [审计回调冲突](../research/22-same-step-tool-call-identity.md#hook-conflict)可导致提交失败。[子工具明确拒绝](../research/27-subagent-tool-budget.md)后预留仍可能记为未知。均未证实额外计费 |
| 模型请求与压缩 | [未发请求多出零用量行](../research/32-model-dispatch-accounting.md)，已生成摘要也可漏记用量。[压缩实测](../research/33-compaction-output-and-skill-snapshots.md)发现非空截断仍推进水位、保留段快照重复注入和未消费 Skill 进入摘要 |
| 历史与快照 | [5,000 项边界](../research/19-tool-result-history-mismatch.md#window-probe)内的孤立结果可掩盖真实未知。[Skill 与外置结果](../research/19-tool-result-history-mismatch.md#skill-blob)可漏快照或误占水合预算 |
| 插话与摘要 | [不压缩时也能重排插话](../research/24-steer-consumption-order.md)。[自动和显式压缩](../research/21-steer-compaction-boundary.md#host-compaction)可提交拆开调用的水位。[普通模型输入和摘要](../research/25-tool-result-semantics.md)均可能丢失错误状态。业务效果仍须查原收据 |

**实施前复核补充。** 即使调用 ID 唯一，仍需在各自边界取证。

| 位置 | 已观察到的差异 | 计划中的验证 |
| --- | --- | --- |
| 传输与适配器 | [请求对象可重复使用](../research/41-provider-request-reuse.md)，[第二个结束原因](../research/35-provider-conflicting-termination.md)可改变是否执行，[用量尾帧](../research/36-provider-usage-frame-integrity.md)可覆盖原值 | 分开核真实传输次数、原始响应归属和可信用量 |
| 审批与预算 | [取消已返回仍可插话](../research/37-approval-cancel-steer-race.md)，[子模型已预留未派发](../research/39-subagent-provider-reservation.md)仍转未知 | 在最终写入处核关闭版本，在发送前后分别检查预留 |
| 主 Turn 前后 | [摘要失败后同键重送](../research/38-auto-compaction-idempotency.md)可重派，[即时错误正文](../research/40-immediate-tool-result-mismatch.md)在当轮与新轮不一致 | 主 Turn 创建前即可查原操作，下一步模型只用已提交的规范结果 |

**恢复后能否继续执行。** [换号对照](../research/20-dynamic-tool-late-results.md#effect-retry)只证明第二个调用能再次进入等待。拟将[模型请求](15-tool-execution-consistency.md#model-dispatch)、实际工具调用和[业务动作](15-tool-execution-consistency.md#effect-guard)分开核对。新调用项不能授权重做未决动作，已有回包也不能证明外部动作成功。


后续业务检索可参考“有限摘要/关联引用先内联、完整内容授权续读”的方式；来源版本、每跳权限、截断/缺口与更正/撤权/删除后的派生内容失效需先成合同，见[上下文规划](10-task-context-and-orchestration.md#3-有界上下文与可追溯引用)。当前summary没有业务来源依赖；未来Host失效检查须早于受影响历史投影、水合和摘要请求，覆盖派生assistant内容与递归summary，不能最后追加“以新版为准”代替。当前history、Blob、skills与固定memory能力不因此成为跨session记忆系统。

首版采用保守整代隔离的方向已确认；具体[代际状态](11-source-context-invalidation.md#state-model)和[摘要在途/旧执行结算](11-source-context-invalidation.md#execution-settlement)仍按详细设计评审。隔离投影、保存usage与物理删除分别处理，不复用现有配置epoch冒充来源权限，也不把设计方向写成当前压缩能力。

前缀稳定是上下文一致性/缓存效率设计，不表示实际厂商命中率或完整observability已经验收。L0 metrics没有因此获得逐tenant prompt正文、成本账本或无限基数标签；完整观测见[05](05-observability.md)。

<a id="context-projection-flow"></a>

#### 6.2.1 从持久历史到模型上下文

图表示资源与投影依赖；当前输入先做严格校验并保留同请求水合预算，再根据规划选择历史，不能让旧附件先耗尽当前输入预算。模型实际收到的是有界投影，不是整个数据库历史。

```mermaid
flowchart TB
  A["实际tenant/user + session<br/>固定agent version"] --> R["解析model、tools、skills、hooks、limits"]
  D[("MySQL items + compaction水位")] --> H["读取水位后最多5000最新items<br/>恢复typed skill快照，原始items用于规划"]
  U["当前输入：text / owner-scoped image / skill"] --> I["严格校验、skill展开、当前图片水合<br/>共享请求预算优先保留当前输入"]
  R --> F["instructions + skill目录 + 工具声明<br/>配置身份 / contextEpoch"]
  R --> B["按模型context window与有效limits规划"]
  H --> B
  I --> B
  B --> Q{"需要摘要？"}
  Q -->|"否"| S["选定summary与保留历史尾部"]
  Q -->|"是"| M["选择切点并构造摘要输入<br/>summariser 请求可能早于主 Turn"]
  M --> C["C事务：summary item<br/>watermark + usage/billing"]
  C --> S
  S --> Y["对选定历史做有界Blob水合"]
  Y --> P["投影并裁剪工具结果<br/>同号调用配对风险见上文"]
  F --> O["主loop的初始上下文基底"]
  P --> O
  I --> O
  O --> STEP["每个真实模型step准备<br/>固定middleware / memory prefix-append<br/>剩余预算、steer与工具目录复核"]
```

业务记录、source/version、跨session记忆写回和更正/删除后的摘要失效没有自动接入该数据流；它们仍依赖§1.3集成合同。M→C仅表示摘要成功：失败不提交成功C，可跳过的优化失败退回未压缩投影；已派发摘要失败及准入拒绝按正式合同结清或拒绝新turn，不伪造免费、成功摘要或自动重派。具体预算、skill typed快照和Blob行为以[Host](../../packages/core/src/session/host.ts)、[history](../../packages/core/src/context/history.ts)、[compact](../../packages/core/src/context/compact.ts)、[assemble](../../packages/core/src/context/assemble.ts)为准。


### 6.3 安全阀（内核不变量，策略只能收紧）

当前五项limits为`maxSteps`、`maxToolCalls`、`maxWallClockMs`、`maxCostCNY`和`maxOutputTokensPerStep`；[Host](../../packages/core/src/session/host.ts)按agent、request及适用子任务策略中已提供的值取最小，未提供的字段才使用[协议](../../packages/protocol/src/common.ts)缺省值。缺省值不参与已有值的最小值计算，当前没有通用runner硬ceiling层；该层属于[资源准入规划](12-light-pool-resource-admission.md#configuration)。Pi响应的`stopReason=length`表示输出被截断，其全部tool call均不执行。普通限制触发后以`status=completed`及对应`stopReason`终结turn、将session置回`idle`；仅已有非空文本时附带`partialText`，不保证每次都有部分回答。失权、错误和interrupt仍按各自终态合同处理。

原设计中的重复工具调用检测尚未实现；当前通过步骤数、工具调用数等上限约束循环，不能把这些上限当作按工具名/参数识别重复调用的能力。该目标保留，后续实现须独立定义判据及验证范围。

### 6.4 压缩与崩溃恢复

当前摘要作为业务 Item 与 compaction 水位、usage 在同一 fenced commit 提交。水合和持久化大输出有独立资源限制。实际阈值取决于上下文预算。原始历史、摘要输入和已提交摘要应分别核对。

[压缩规划](../../packages/core/src/context/compact.ts#L91)以用户消息为候选切点。轮内插话也写用户消息，因此目前无法保证每次切分都保留完整的调用和结果。[投影与裁剪](../../packages/core/src/context/history.ts#L93)还受同号结果索引影响。只有切点安全、配对可证且摘要输入能区分成功、失败和未知时，才可依赖这段历史解释工具结果。拟按[消费顺序](15-tool-execution-consistency.md#steering)和[完整轮次切点](15-tool-execution-consistency.md#compaction)恢复，提交前失败与提交后重读失败须分别处理。

write-ahead在实际工具副作用前保存started事实；投影在没有匹配结果时据此区分未开始与结果未知。错误命中同号结果时会跳过该分支。新owner的repair是保留已提交事实并终结旧turn，不自动重放已派发工具或原模型请求；审批恢复见§4.3。真正的跨天挂起、跨重启callback inbox和持久continuation须另立范围，当前dynamic pending仍是进程内Map。


### 6.5 八条生产坑 → 回归测试

Pi/Host的正式契约覆盖tool-result关联、length时工具拒绝、压缩/usage原子提交、取消、write-ahead与失权恢复等具名范围，上述同号、插话和回包案例仍需独立回归。具体以实现、测试和[正式验收](../PROGRESS.md)为准。NativeEngine尚未交付，不称“两种engine均通过”；文档静查不替代产品测试。

---

<a id="agent-step-loop"></a>

### 6.6 Agent智能循环与Host持久化关口

Pi负责反复请求模型、分派工具并把canonical结果加入下一step；Host负责身份/权限、安全阀、审批、预算与业务提交。图中的P/A1/A2/X/T/E仅为现有边界的阅读记号。工具批可有受控并发，但提交顺序、grant和结果来源仍按正式合同，不由图授予新并发或执行权。

```mermaid
flowchart TB
  S["S提交后：新turn已持久接受<br/>初始化每turn独立Pi Agent"] --> PREP
  subgraph LOOP["Pi模型/工具循环"]
    PREP["准备下一模型step<br/>上下文、已接受steer、固定middleware、剩余limits"]
    CALL["请求模型<br/>实时text/reasoning delta仅观察"]
    CHOOSE{"模型响应已持久化<br/>存在可处理工具？"}
    TOOL["执行已授权工具<br/>builtin / HTTP MCP / dynamic"]
    NEXT["step-end：结清本step与已接受steer<br/>检查maxSteps、停止与后续工作"]
  end
  subgraph HOST["Host与调用边界：权威控制/持久化"]
    ADM["provider实际派发前准入<br/>fleet / quota / pool / root预算"]
    P["P事务：模型结果 + usage/billing<br/>toolCall意图持久化，尚未started"]
    G["工具前hooks/middleware<br/>有效参数schema、策略、权限复核"]
    NEED{"需要新审批？"}
    A1["A1事务：pending审批 + requested事件"]
    WAIT["等待用户决策 / 到期 / 取消"]
    A2["A2事务：持久审批决策"]
    DEC{"允许 / 拒绝 / 取消"}
    X["X事务：startedAtMs<br/>同事务消费可复用MCP会话grant"]
    T["T事务：canonical toolResult + call终态<br/>events / Blob绑定 / 适用的grant与witness"]
    DENY["稳定拒绝/超时结果<br/>不执行工具副作用"]
    CANCEL["稳定取消结果 / 终止信号<br/>未派发动作不补造started"]
    E["E事务：仍有权时结算turn终态<br/>session idle及持久完成事件"]
  end
  PREP --> ADM
  ADM --> CALL
  CALL --> P
  P --> CHOOSE
  CHOOSE -->|"无工具"| NEXT
  CHOOSE -->|"模型错误/已中断"| E
  CHOOSE -->|"存在工具"| G
  G -->|"校验与策略通过"| NEED
  G -->|"稳定拒绝"| DENY
  G -->|"取消/关闭"| CANCEL
  NEED -->|"无需或已有有效会话授权"| X
  NEED -->|"需要"| A1
  A1 --> WAIT --> A2 --> DEC
  DEC -->|"允许"| X
  DEC -->|"拒绝或到期"| DENY
  DEC -->|"取消turn"| CANCEL
  X --> TOOL --> T
  DENY --> T
  CANCEL --> T
  T --> NEXT
  NEXT -->|"工具结果/steer待处理且允许继续"| PREP
  NEXT -->|"自然结束/取消/安全阀"| E
```

| 图中边界 | 必须区分的事实 |
|---|---|
| P：模型step提交 | 保存模型结果、step usage/billing与未派发toolCall；item/started事件本身不是远端已派发证明 |
| A1/A2：审批 | pending与决策分别持久化；审批资源可读不等于跨重启恢复等待栈 |
| X：工具执行开始 | startedAtMs持久化，并按适用MCP合同同事务消费会话grant，成功后才允许副作用 |
| T：工具结果 | canonical结果提交后才回到Pi live transcript；失败/unknown不能保留可静默重用的MCP授权 |
| E：执行结束 | 与前述step/result提交分开；被fenced的旧owner不补写自己的terminal，由接管者repair |

无工具也要先判定已接受steer；maxSteps在本step工具批结算后检查。取消/blocked工具的合成结果仍经T持久化，取消后不再派发下一模型。图示主路径以继续持有执行权为前提；准入拒绝时不派发模型，失权后旧owner不提交E。失败/未知工具结果进入下一模型step不代表自动重派同一外部动作；MCP再次执行仍需新的有效审批，已派发模型费用unknown会关闭后续准入。固定observer只有观察权限；不把模型/skill/工具返回自动升级为系统权限。图省略的hook witness、子任务和来源捕获必须继续遵守各自提交合同。

依据：[Host step、beforeToolCall、result、finish](../../packages/core/src/session/host.ts)、[Pi afterToolCall先提交再追加transcript](../../packages/core/src/engine/pi.ts)、[Gateway实际派发与准入](../../packages/providers/src/service.ts)。


---

## 7. 扩展性

持久化平台规划由 Ops 发布已批准清单，Manager 同步各 Runner 的应用状态，并按所需版本派发。 [设计 13 能力发布与同步（规划）](13-persistent-agent-platform.md#capability-sync)

### 7.1 工具

当前builtin为`current_time`与`web_fetch`，见[`builtin/index.ts`](../../packages/core/src/tools/builtin/index.ts)；agent须显式授权可见工具。MCP和客户端dynamic工具各有独立解析/权限路径，不能从`GET /v1/tools`概要推导全部运行期目录。`http_request`和结构化业务工具的旧目标见归档，不是已交付builtin。

`web_fetch`实现使用原生匿名HTTP(S) GET，校验全部DNS答案、把选定公网IP绑定到实际socket，并保留原hostname、Host/SNI与TLS证书身份校验；拒绝redirect并保持有界读取。实现见[`public-web.ts`](../../packages/core/src/tools/builtin/public-web.ts)及[`web-fetch-tool.ts`](../../packages/core/src/tools/builtin/web-fetch-tool.ts)，25个原生HTTP/TLS用例已通过，最终发布状态见PROGRESS。取消与deadline触发后会协作式等待DNS lookup结清及native资源关闭，不承诺15秒硬返回；导出的`assertPublicHost`仍只是预检，不能当作其它调用路径的socket能力。dynamic tool是活跃turn内反向委托，pending和默认等待期限不构成通用durable任务队列；跨重启结果仍按未知副作用合同处理。

[设计 14 方案 C](14-connectors.md#deployment)保留现有双角色和 MCP 直连。平台托管设备、云账号或订阅时才选配独立 Connector。未使用这些能力的路径无需新增启动或就绪依赖。分工见[设计 13 目标拓扑](13-persistent-agent-platform.md#connector-architecture)与[MCP 和凭据归属](14-connectors.md#mcp-boundary)。原 MCP 出站限制和 13-A 受管范围保持不变。

### 7.2 MCP

受管MCP内嵌既有router/runner。配置owner分platform、tenant、user；共享配置及该版本的AS client身份，实际用户的OAuth state、PKCE和access/refresh token不共享，始终属于actual tenant/user。router处理独立operator平台面、固定callback和configured-fleet门禁；runner执行SQL授权状态机、凭据加解密、HTTP出站和连接池。精确合同见[06](06-mcp.md)，代码见[`mcp/registered.ts`](../../packages/core/src/mcp/registered.ts)、[`cipher.ts`](../../packages/core/src/mcp/cipher.ts)和[`network.ts`](../../packages/core/src/mcp/network.ts)。

已发布范围包括受管HTTP MCP、预注册public/basic OAuth、强制审批、池、公共progress及支持的stateful协议。全部远端工具保持强审批，工具结果/description/annotations不能授予系统权限；progress是非durable观察，remote SID/GET不迁移，已started副作用不重放。

0065 DCR已实现并有具名本地/CI验收范围：显式管理操作prepare→sending→ready/outcome_unknown，oauth/begin不隐式注册；每immutable config version独立AS client、同version只发一次claim。相同精确idempotency key读原状态、异key冲突，prepared丢claim到期也不重新领取；仅确证未派发且确需再次注册时由管理者显式新建version，unknown不能借自动换版绕过人工核实。ready是历史注册成功receipt，不证明当前enabled、secret未过期或实际用户已授权。

首包只支持无需initial-access-token的注册端点，不借用其它凭据；public/basic的实际用户OAuth均使用S256 PKCE，basic另将client secret仅注入精确token endpoint。AS client secret与用户token以独立purpose/AAD加密，state为受保护派生值，不将旧raw tuple示意当当前wire格式。实际受保护密钥/AES-GCM实现不等于云KMS交付。

metadata、registration、token、resource分目的控制；DNS全答案校验、socket pin、原hostname/SNI/TLS校验、精确目的地凭据注入、redirect拒绝及字节/时间预算共同约束出站。派发前后重验CAS/失权/expiry和fresh configured fleet；未知结果不自动重试，本地disconnect/delete不冒充远端client撤销。严格闭合DCR响应子集会拒绝包含未支持字段的响应，派发后可能为unknown；此保守兼容取舍已在06§12披露，真实AS兼容矩阵未完成。共享DCR行锁热点见§12。

stdio、任意headers/env、trust-full绕过审批、脚本/resources执行及远端client management read/delete不属于上述已验范围。完整兼容及重池目标仍见历史设计，不放宽当前合同。

<a id="mcp-control-runtime-flow"></a>

#### 7.2.1 管理配置、实际用户授权与工具运行

管理面决定“谁能配置/注册AS client”，actual-user授权面决定“谁持有state、PKCE和token”；二者不随共享配置合并。配置/OAuth不是每turn必经的重新注册链，已存在授权仍在实际使用边界复验。

```mermaid
flowchart TB
  subgraph MANAGE["管理面：三级scope"]
    M["platform operator / tenant admin / user self"]
    V["发现并冻结metadata<br/>immutable config version"]
    K{"client配置"}
    PRE["已有预注册public/basic client<br/>已验子范围"]
    REG["显式管理请求触发DCR<br/>0065显式注册，具名CI验收"]
    READY["该版本注册ready<br/>仅表示历史注册成功"]
    M --> V --> K
    K -->|"预注册"| PRE
    K -->|"动态注册意图"| REG --> READY
  end
  subgraph AUTH["actual tenant/user授权面"]
    BEGIN["oauth/begin<br/>当前启用 / 所需client已就绪<br/>有效期 / fresh fleet复核"]
    AS["用户在AS授权<br/>public/basic均S256 PKCE"]
    CB["固定callback / 一次性state<br/>code exchange与SQL CAS"]
    TOKEN["actual tenant/user授权与密文token<br/>独立purpose/AAD"]
    BEGIN --> AS --> CB --> TOKEN
  end
  PRE --> BEGIN
  READY --> BEGIN
  TOKEN --> DISC["按实际用户发现工具<br/>SQL authority、目录与配置身份校验"]
  DISC --> GATE["接入通用Agent loop工具关口<br/>MCP mandatory approval"]
  GATE --> CALL["X started COMMIT后<br/>复验当前权限并派发HTTP MCP"]
  CALL --> RESULT["T持久工具结果<br/>派发未知不自动重派"]
  RESULT --> NEXT["回到同一turn模型循环<br/>后续用户补充则开启新turn"]
  classDef candidate stroke-dasharray: 5 4;
  class REG,READY candidate;
```

图中的DCR与预注册为两种已实现配置路径；均须实际用户独立授权。oauth/begin不触发DCR；AS client secret不与user token混用，basic secret只进入精确token endpoint。本地disconnect/停用/删除不证明远端client撤销；remote client management不在首包范围。运行关口X/T对应§6.6，避免在本图重复通用loop和SSE。

<a id="dcr-registration-state"></a>

#### 7.2.2 DCR一次claim与未知结果状态机

```mermaid
stateDiagram-v2
  state "unregistered" as U
  state "prepared：唯一claim已持久化" as P
  state "sending：派发前标记已持久化" as S
  state "ready：API状态，stored=succeeded" as R
  state "failed_not_dispatched：不重领" as F
  state "outcome_unknown：保留证据，人工核实" as X
  [*] --> U
  U --> P: 显式管理请求与config/version CAS
  P --> S: 最终authority检查与sending CAS
  P --> F: 确证未派发失败、到期或停用
  P --> X: sending标记尝试结果不确定
  S --> R: 合法响应、期限、当前版本及提交均闭合
  S --> X: 响应丢失、取消、到期、失权或迟到
  note right of P
    同version只发一次claim
    同精确key读原状态，异key冲突
    到期不重新领取
  end note
  note right of X
    无自动重试或自动换版
    不升级旧unknown
    不伪造远端撤销
  end note
  note right of R
    停用、换版、secret到期
    不改写成功历史
    当前可用性另行检查
  end note
```

sending是派发前的持久标记，不单独证明AS已实际收到请求。终态没有回到prepared/unregistered的边；只有确证未派发且仍需注册时，管理者才可显式创建新immutable version，那是新配置操作，不是原claim重领。unknown不能借自动新版本重建绕过核实。实现与证据见[registered](../../packages/core/src/mcp/registered.ts)、[store状态机](../../packages/store/src/mcp-registry.ts)、[MySQL CAS](../../packages/store/src/mysql/mcp-registry.ts)和[06§12](06-mcp.md)。


### 7.3 Skills

当前受管包仅执行Markdown文档读取/注入：三scope、不可变版本/CAS、实际owner解析、user优先及已挂载名的请求version pin已有发布范围。请求override不能挂载新权限，guard是启发式安装门禁，不证明正文可信。scripts/resources物化、任意代码执行和完整物理生命周期未交付；精确格式、选择与typed历史快照见[07](07-skills.md)和[`skills/registered.ts`](../../packages/core/src/skills/registered.ts)。以下为格式/选择摘要，字段和行为以专题合同为准。

- 格式：`SKILL.md` frontmatter（`name`、`description`、`whenToUse`、`disable-model-invocation`、`user-invocable`、`metadata`、`dependencies.tools[]`）。
- 来源与优先级：静态挂载与受管registry独立；受管正常解析为user > tenant > platform，请求级version pin只选择已挂载名的授权版本，不挂载新权限。受管元数据存MySQL，文档包存对象存储。
- 注入：目录消息 + `skill`工具 + 输入项`{type:"skill"}`；保留完整typed快照，按共享预算检查，超限拒绝，不静默截断正文。见[Skills §4](07-skills.md#4-typed-快照回放与-compaction)。
- 安装前执行固定[guard](../../packages/core/src/skills/guard.ts)规则扫描；来源、启发式限制及拒绝条件见[Skills 安装guard](07-skills.md#安装-guard)。
- 资源物化（`scripts/`、`reference/`）只在重池有意义，一期不做。

### 7.4 BYOK 与 Provider Gateway

当前Gateway内嵌runner；独立tenant/user/provider配额、平台key池、BYOK熔断、有限L0指标和显式未派发fallback已有具名本地/CI验收范围，见[09](09-provider-gateway.md)。只有已证明未派发的key-selection候选可以切换，BYOK到平台付费还需显式opt-in；派发后费用unknown停止自动尝试，usage记录实际目标。取消、零token或HTTP错误不能作为免费证明。

BYOK按tenant保存配置与密文、按请求解析注入和重验lifecycle；当前[`SecretCipher`](../../packages/providers/src/secrets.ts)及本地AES-GCM不等于真实云KMS已部署或轮换已验。租户删除只清除本系统key，客户负责厂商侧撤销，不重释旧external blocker。[`presets.ts`](../../packages/providers/src/presets.ts)明确价格为占位估价，不能作为厂商账单或金融级hard cap；保留unknown和独立billing事实，不回写历史。

模型方言、工具调用、stream、usage/cache、上下文和image能力分别由实际provider/model配置及adapter验证；Qwen/Kimi/DeepSeek不能因兼容API名称而视为行为相同。模型配置与方言以实际版本合同为准，旧KMS URI/示例模型/出站代理示意见归档，不构成可执行配置。


### 7.5 Plugins / Hooks

- Hook 名沿用 Claude Code / codex：`SessionStart | UserPromptSubmit | PreToolUse | PostToolUse | PermissionRequest | PreCompact | PostCompact | SubagentStart | SubagentStop | Stop | Interrupt`。
- 两层：**observer hook**（只观察，有超时、fail-open）与 **middleware**（可改写 LLM 参数 / 工具参数 / 拦截，fail-closed），租户策略（配额、内容安全、审计、模型路由）用 middleware。
- 一期插件形态：① 平台部署的进程内包（随 runner 发布）；② 租户级 **webhook hook**（HTTP 回调，带超时与签名）。**不在共享进程加载租户上传的代码**；需要的话二期在重池以隔离进程/容器承载。

已发布的 operator v1 与 tenant-admin observer v2 分别见[08](08-tool-hooks.md)。v2只覆盖pre/post两阶段、管理员逐范围披露和有durable witness的单次ACK观察，不是上述11阶段或middleware改写。完整轻池11阶段/固定middleware/root-lease子任务已有具名本地/CI验收范围，固定平台包与tenant webhook的配置和权限仍独立；真实task协议见[02](02-subagents.md)，不从普通parentSessionId推断委托。不加载租户代码、逻辑DELETE不等于新域物理生命周期完成；发布/验证事实统一见[PROGRESS](../PROGRESS.md)。

tenant observer的ACK没有allow/deny或参数改写authority；prompt/tool正文披露必须由管理员显式配置，prompt快照不是整个拼装上下文。固定可信middleware的改写仍须schema复核和工具审批，不能将用户提供的skill、检索或工具返回升级为系统权限。它们不是任意插件平台或长期回调workflow。

### 7.6 沙箱分层（一期只建轻池）

轻池已实现并具名验收；重池、exec-server和替代harness尚未交付。受控profile的1000峰值不作通用密度或生产SLO，是否引入沙箱由实际代码执行隔离需求决定。
| | 轻池 | 重池 |
|---|---|---|
| 工具 | API 工具 + 远程 MCP + 动态工具 | + shell / fs / stdio MCP |
| 隔离 | 进程内租户上下文 | 每会话沙箱（exec-server 协议，`ExternalSandbox` 语义）或容器化 opencode |
| 密度 | 按目标模型/工具/内存/I/O测量，受控峰值不外推 | 规划：按隔离单元分配 |
| 审批策略 | `on-request` 默认 | `untrusted` 默认 + `read-only` 或 `workspace-write` 沙箱轴 |

旧设计的AgentDef.sandbox/environments/exec-server方法表属于规划示意，不是当前已交付API。

---

## 8. 存储

| 数据域 | 当前权威与实现 | 明确限制 |
| --- | --- | --- |
| sessions/turns/items/events、审批、幂等、usage/billing | MySQL共享事实；同一业务写集内重验authority并提交 | DB COMMIT不包含厂商/工具副作用，不保证响应已送达 |
| 普通session live owner/lease/fence | 0066 MySQL sessions/binding/DB clock、opaque proof及metadata/ACL合同 | 无Redis/numeric/inactive fallback；不同UUID和恢复须显式successor，真实HA另验 |
| Redis事件/Stream/PubSub、quota/pool/MCP协调 | 各自独立协议、namespace与生命周期 | 可补事件不代表配额可任意重置；purge marker/既有Redis域不可当任意缓存清除 |
| 图片、大结果、skills/export/backup bytes | BlobStore/S3-compatible或对应受限本地FS；DB存owner/manifest/摘要 | 摘要不替代实际bytes；同机bucket不证明独立故障域 |
| credential/skills/MCP/webhook/task元数据 | 对应store领域及不可变版本/来源/receipt | 逻辑delete不证明物理销毁；新域未覆盖时阻断旧T3计划 |
| 活跃loop、dynamic pending、pool/cache | runner内存，按owner与配置身份隔离 | 冷加载修复事实，不恢复原栈、远端SID或跨天等待 |

Memory是显式单进程实现/夹具，不充当跨进程或事务服务证明。filesystem须满足对应单runner/private-root合同；目录权限不证明断电持久或多机共享。

### 8.1 MySQL schema与迁移

实际表、索引、CHECK/trigger和marker以[迁移目录](../../packages/store/migrations)及[MySQL store](../../packages/store/src/mysql/store.ts)为准。迁移逐条历史说明已移至[归档§8.1](../history/2026-10-25/docs/design/00-architecture.md#81-mysql一期单库schema-预留分片)，各域当前合同见[生命周期](04-data-lifecycle.md)、[MCP](06-mcp.md)、[skills](07-skills.md)和[hooks](08-tool-hooks.md)。事件分区、外部归档、跨业务分片与Kafka仍为规划。

0030/0031 journal/catalog、0053 capture、0054 retained-source、0055～0058 checkpoint/continuation及0066 authority分属不同权限/证据层；备份读取兼容不授予删除、ordinary writer或自动恢复权限，旧receipt不重签，unknown不提升。

### 8.2 Redis

Redis用于热分发和独立治理域。普通session写权由0066决定；旧Redis lease/fence/purge marker域仍须按历史和T3g合同处理，不能因ordinary authority迁走就删其状态。真实Redis Cluster、AOF/ACL/failover、Gateway单slot和持久化要按精确binary/config/目标环境验证；CI本地协议范围不替代目标生产。

### 8.3 升级与恢复

先摘流、停止并结清所有旧writer/事务，再由独立operator执行迁移、metadata安装与strict verify，按0066合同退休旧runtime全部host并固定command确认binding，仅新binary冷启；只能forward-fix，不热混跑、不删marker、不靠普通启动隐式DDL。完整操作见[schema bootstrap](../operations/schema-bootstrap.md)和[部署契约](../operations/local-and-deployment.md)。

selected恢复的五显式continuation须exact run、独立ACK、held GCM、实际target/operator锁与完整外部链验真。production手工R1只支持健康可读source、全writer持续停服、先外部预留再物理导入及受控successor；它不开放production artifact/selected guard，也不等于HA或完整P2，见[初版部署](../operations/initial-production.md)。

## 9. 容量与成本：参数化模型与验证层次

App DAU不是Agent DAU。先定义采用率、人均turn、峰值分布、执行与连接时长、模型step/token、工具耗时和供应商quota；延迟、可用性、预算、首期容量与RPO/RTO未提供时保留待确认，不由本地profile或CI填入承诺值。

```text
AgentDAU = AppDAU × Agent采用率 a
turn/day = AgentDAU × 人均turn数 r
平均turn启动率 = turn/day ÷ 86400
峰值turn启动率 = 平均启动率 × 峰值因子 k
活跃turn ≈ 峰值启动率 × 平均执行时长 W
SSE连接 ≈ 流到达率 × 平均连接寿命
模型RPM ≈ 60 × 峰值turn启动率 × 平均模型step数
```

活跃量近似需要相应时间窗口/到达分布，突发、排队和重连应另建情景。SSE连接寿命不同于turn执行时长，不能固定把两者等同；摘要模型请求另计。供应商token额度按实际input/output/cache、模型step及摘要开销计算；工具并发、上传/下载带宽和业务记录检索也分别计量。

下面仅是假设情景，采用`AppDAU=2000万、r=2、k=4、W=30秒`，不是业务确认或容量承诺：

| Agent采用率a | turn/天 | 峰值启动率 | 估算活跃turn |
|---|---:|---:|---:|
| 1% | 40万 | 18.5/秒 | 约556 |
| 5% | 200万 | 92.6/秒 | 约2778 |
| 10% | 400万 | 185.2/秒 | 约5556 |

存储按各域`每日turn × 每turn条数 × 平均bytes × 保留天数`及附件/大结果实际bytes计算，再加入索引、复制、备份与增长；业务正文、运行日志、metrics/traces和审计分别设计保留与访问控制。费用按实际模型、价格版本、规范usage/cache字段计算估价，unknown不作零；preset占位价格和估价不得当厂商账单，不回写历史账务。

验证分层是本地功能→假模型容量→有限真实模型→最终SHA CI→真实环境持续容量/故障→生产验收。现有1000并发profile只证明对应受控构建/路径的峰值与对账，不能直接用来除算生产runner数量；BYOK/fallback持续容量、公网SSE、慢消费者、公平性、单Redis slot及全configured-fleet证明成本均需测量。quota拒绝和有限proof FIFO不是通用公平任务队列，不据此宣称背压/排队完整。

<a id="light-pool-resource-admission"></a>

### 9.1 轻池资源准入最小补齐（规划未实现）

现有session串行、0066 authority、SSE连接限额、Gateway模型请求配额和MCP/hooks组件限额分别保护自己的边界；当前没有覆盖准备、执行与结算的runner总量闸，也没有统一tenant/user活跃执行份额。仅在`new Agent()`前限制对象数会漏掉历史加载、工具发现、Blob物化、自动摘要、显式compact及等待中的请求链。详细现状、拟议配置、时序、超限与验收统一放在[设计12](12-light-pool-resource-admission.md)，进度见[PROGRESS](../PROGRESS.md#light-pool-resource-admission-plan)。

推荐首包增加一个进程内资源准入器，分别管理有界短请求、完整执行生命周期和实际工具/扩展I/O；dynamic待决调用独立计数。runner、tenant、tenant/user多维容量原子检查，满额直接拒绝，root/child及显式compact均覆盖；replay/steer不重复占长执行名额，但各自请求、累计输入与pending仍有界。审批与dynamic等待、父task等待child不占实际I/O槽；满额时保留有界的interrupt、审批决策、结果回传和只读核对通道。名额在真实工作结清后释放，不能把abort、SSE关闭或grace到期当作回收证明。

本方案目标是本进程的占用份额隔离，不保证持续拥塞下无饥饿、跨runner公平或每租户最低吞吐；首包不新增公平等待队列、负载感知路由、分布式ownership或重池沙箱。拟议参数尚未接入配置解析器，所有数值须经隔离无费用测量后确定；配置硬ceiling和字节限额也不构成进程RSS、OS硬期限或厂商费用硬上限。方案获准开发后仍须通过[设计12验收矩阵](12-light-pool-resource-admission.md#acceptance)及既有功能包门禁，当前文档不授权产品开发、环境操作或模型费用。

<a id="persistent-record-load"></a>

### 9.2 持久化记录场景的容量验证（规划）

长期计划引入三组额外负载。仅保存量与反馈 Turn 分别计量。后台按同一时刻到期的计划、合并后的事件、通过数据与授权条件的窗口和实际派发分别计量。持久状态按仍有效的目标、Wait、待投递与待核收据及保留期限估算。Manager 的扫描、入队与投递容量和 Runner 的模型、工具与结算容量分别验证。 [设计 13 调度与停派](13-persistent-agent-platform.md#record-observation-rollout)

[两类循环](13-persistent-agent-platform.md#proactive-loops)共用调查和交付预算。容量样本还要覆盖单事件匹配多个订阅、开启时补查与实时重叠、复评集中到期、分页缺口和 Memory 失效积压。分别测原始信号数、匹配次数、去重后的评估数、实际查源与模型调用次数。验证调查饱和时，已订履约、停止与失效清理仍能取得各自预留。

用同时到期、停机补跑、邻租户普通 Session、慢观察连接和原派发待核组成混合负载，经对外入口测记录保存、原键查回、暂停与撤权。沿 Router、业务适配器和共享数据库核对实际可用的控制容量。测最长合格队列等待、实际派发量、取消结清及单位有效交付用量，区分空闲无到期与扫描停滞。后继 Run、换副本和重启沿用当前目标的累计预算和待核费用。目标环境指标从实测确定。现有 Runner 基准的证据限于具名受测范围，设计 12 上线前另验 Runner 本地准入。 [Runner 基准](../operations/runner-load-benchmark.md) · [设计 12 验收](12-light-pool-resource-admission.md#acceptance)

<a id="ten-million-recording-dau"></a>

#### 13-C 容量规划情景（1000 万日活记录用户）

业务目标按每天实际提交记录的去重用户计算。下表的次数、峰均比、一次记录触发需模型反馈的比例和执行时长均为测算假设。一次输入可确认多个事实，保存操作次数、实际事实写入及复制开销应分别测量。反馈峰值暂按和保存峰值同时发生。 [记录与反馈分离](13-persistent-agent-platform.md#record-intake)

| 情景 | 日人均保存操作 | 峰均比 | 反馈入模比例 | 保存操作/日 | 保存峰值/秒 | 即时反馈峰值 Run/秒 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 低 | 2 | 5 | 1% | 2,000 万 | 1,157 | 12 |
| 规划基线 | 3 | 8 | 5% | 3,000 万 | 2,778 | 139 |
| 高 | 5 | 10 | 10% | 5,000 万 | 5,787 | 579 |

保存峰值用 `记录 DAU × 人均保存操作 ÷ 86,400 × 峰均比` 估算，反馈峰值再乘反馈入模比例。规划基线平均保存约 347 次/秒。假设每次反馈平均完整执行 12 秒、实际模型请求 2 次，基线即时反馈约 1,667 个在跑 Run 和 16,667 模型请求/分钟。对全文整理、主动观察、摘要、经批准的 fallback 和其它执行另分流计量，按照测量结果修正并发与 provider 额度。若每个输入平均保留 1 KiB，仅 3,000 万次/日的输入逻辑数据约 30.7 GB/日、11.2 TB/年；事实行、回执、索引、事件、派生、附件、复制和备份另计。

后台计划另有集中到期风险。以 10% 的用户各启用一个周报为例，共 100 万周计划。均匀分布在每周 7 天、每天 2 小时约为 20 个到期窗口/秒。同一天同一 15 分钟集中到期约为 1,111 个窗口/秒。调度容量承担到期判定和持久登记，审查后才把获准工作按有界速率交给 Runner。积压清空时间按 `积压 ÷（可持续处理速率 − 新增到达速率）` 估算。若 100 万个窗口都需模型且留给它们的净处理能力为 100 Run/秒，处理约需 2 小时 47 分钟。因此正常交付 SLO 与允许的到期分布、后台实际额度一起验收，集中到期单独验证。

| 目标环境验收档位（建议） | 从对外入口观察的证据 |
| --- | --- |
| 规划负载 | 每秒 3,000 个新保存操作、6,000 个查回/读取请求及另加 20% 同键重投（约 600 次/秒）。叠加约 150 即时反馈 Run/秒及建议上限 100 后台 Run/秒。以同样的 12 秒执行时长、每 Run 2 次模型请求计算，合计约 3,000 个在跑 Run、30,000 模型请求/分钟。持续峰值测试至少 60 分钟，另跑完整 24 小时的日曲线。观察提交回执、实际模型调用、外部效果和原键核对。读取比例和入队额度以实测修订。 |
| 压力与故障 | 以每秒 6,000 个新保存操作作短时尖峰试验。分别测同一 15 分钟批量到期、热点租户、慢 SSE、单可用区失效或剩余容量不足。记录在正常 SLO 内通过的负载及降级行为。优先保留保存、原键查回、暂停及撤权，后台按各自规则延后或过期。 |
| 建议正常运行 SLO | 合规保存和原键查询分别按月度 99.95% 正确完成率作为起点，正常峰值的已确认保存 p95 ≤ 300 ms、p99 ≤ 1 s，暂停的持久控制回执 p95 ≤ 500 ms。从服务入口测量，响应须读到权威结果，合规请求的服务错误和过载拒绝计入失败。获准且已具备执行条件的例行窗口可先用 95% 在计划时间后 15 分钟内达到授权 App 可回读作为评审线，交互反馈和渠道送达单独统计。地区灾难是否计入同一月度窗口需明确。 |

规模设计优先支持按租户与稳定记录空间分区，让同一记录的事实、回执和 Outbox 在其业务权威内原子提交。Manager 按控制根和到期时间分散领取，暂停事务只串行化相关目标。迁移、分区和故障切换继续核对 Owner fencing、来源版本与派发事实。Runner 分配按目标环境的混合负载和故障后可用容量测定，现行 MySQL authority、Gateway 全 fleet 证明和 Redis 协调各按适用合同验收。 [设计 13 派发与暂停](13-persistent-agent-platform.md#dispatch-pause-arbitration) · [分级恢复目标](04-data-lifecycle.md#record-agent-recovery-objectives)

<a id="record-load-local-validation"></a>

#### 单机验证与目标环境验收

当前可用验收资源为一台本地电脑。本机阶段先验证两个合成租户的隔离和完整流程，使用隔离数据与 FakeVendor，在较低的测试配额下制造同时到期、队列积压和慢连接。核对记录保存、原键回读、控制操作、实际派发数和在途结算。可注入进程退出、依赖断连和旧快照恢复，逐项保留真实受测拓扑和结果。降低本机负载规模时沿用同样的正确性断言。现有 [Runner 具名并发基线](../operations/runner-load-benchmark.md#验证节奏与边界)仍按自身适用门禁执行。

本机容量采用小步升载，记录机器和配置、负载生成器与依赖同机的影响、活跃并发、实达吞吐、分位延迟、持续时间以及首个可证瓶颈。达到本机资源边界时收口本机报告，超出实测的容量标为待验。跨主机的网络与存储、目标部署持续容量、独立故障域的切换和 RPO/RTO 留待相应环境。上述千万用户情景及目标环境验收档位用于估算和准备后续验收。 [设计 13 本机与目标证据](13-persistent-agent-platform.md#acceptance)

<a id="record-load-calibration"></a>

#### 估算校准与交付分母

本机可先用可重复的合成日曲线验证计数和积压，保留保存峰、定时峰与重连峰重合的样例。后续有获准的试点聚合数据时，按同一时间轴统计每日去重记录用户、新保存操作与事实条数、同键重投与只读查询、反馈请求与实际模型派发，以及例程到期、可执行和交付。用相同的短时间窗口比较峰值和重合程度，依证据校准目前的反馈比例、读写比例、重投和周报分布假设。用户去重范围和聚合口径由业务方定义，遥测标签沿用有界分类。 [记录域观测](05-observability.md#record-agent-observability)

准时交付的分母从业务上具备资格的到期窗口计算。在约定负载范围内，业务条件已经满足的窗口因平台积压、限流或掉队而迟交或漏交，仍计入分母。资料确实不足、已撤权或未启用等业务原因另行计数。无法判定资格时单列待核，并报告计量不完整，回用补齐后的权威事实重新核对。报告和另订提醒分别按承诺的发布、渠道受理或送达条件判定。到期且具备资格的工作，即使交付结果待核也计入分母，拿到原时点证据后再核是否准时。合成测试可将配额调低制造积压，验证未入队且具备资格的窗口仍计入分母。 [主动观察](13-persistent-agent-platform.md#record-proactive-feedback)

## 10. 代码组织

| 当前目录 | 职责 |
| --- | --- |
| `apps/agent-router` | Runtime API/SSE代理、owner/fleet观察、独立平台管理面 |
| `apps/agent-runner` | HTTP鉴权/路由、配置与main/one-shot入口 |
| `packages/protocol` / `packages/sdk` | 闭合协议、OpenAPI与生成TypeScript SDK |
| `packages/core` | Host、Pi/context/tools、MCP/skills/hooks和内嵌workers |
| `packages/providers` | 模型解析/密文、Gateway和受控实际派发 |
| `packages/store` | Memory/MySQL业务与authority、Redis/S3 adapter和迁移 |
| `packages/testkit` / `test` | 确定性vendor与真实协议/集成/cluster验收设施 |
| `deploy` / `scripts` | 双角色VM/OCI、schema/恢复工具与显式部署样例 |

原独立lease/mcp/skills/hooks包目录、NativeEngine、Kafka和Kubernetes拓扑是历史目标，不能当作当前文件或已交付能力。实际发布入口和依赖闭包由构建/发布工具核验，仍为2服务/6入口/2镜像。

## 11. 里程碑与验收

### 11.1 当前模块矩阵

“已实现且具名本地/CI验收”仅封闭下表范围，不把接口存在、默认off或测试登记当通过；版本、审计与目标环境状态统一见[PROGRESS](../PROGRESS.md)，文档修改不产生新的binary验收。

| 模块 | 状态与已验范围 | 未完/待验边界 |
| --- | --- | --- |
| API/SDK、session/turn/items、鉴权/owner | 已实现且具名本地/CI验收 | 实际App身份/仓储、撤权时效和持续容量 |
| MySQL0066 authority/路由/失权结清 | 已实现且具名本地/CI验收；旧Redis ordinary authority被取代 | 目标账号退休/固定binding、MySQL物理回退/双primary/HA |
| Pi loop、安全阀、历史/摘要/Blob投影 | 已实现且具名本地/CI验收 | 完整方言、5000条投影边界、业务副本失效、模型质量 |
| SSE持久重连/interrupt与本地资源上限 | 已实现且具名本地/CI验收 | 真LB/持续慢消费者、公平性与全RSS/fd容量 |
| 记录SDK参考集成 | 单进程App fixture及真实runtime/FakeVendor纵向已验 | 真实App持久映射/CAS、自动失效与模型理解不在证明内 |
| HTTP MCP/OAuth/pool/progress/stateful/DCR | 已实现且具名本地/CI验收，见[06](06-mcp.md) | 完整AS/MCP兼容、远端management、stdio重池、物理生命周期 |
| 静态/受管SKILL.md | 文档、scope/version/pin/guard具名已验，见[07](07-skills.md) | scripts/resources执行、物理清理与真实云配置 |
| operator/tenant hooks、固定middleware/subagents | 轻池合同具名已验，见[08](08-tool-hooks.md)、[02](02-subagents.md) | 任意tenant代码、长期workflow与新域物理生命周期 |
| Gateway/BYOK/L0观测 | 三级quota、pool/breaker、未派发fallback和有限指标具名已验 | 价格/厂商账单、持续容量、云KMS/撤销与完整观测平台 |
| 轻池统一资源准入与占用份额 | [设计12](12-light-pool-resource-admission.md)推荐方案，规划未实现 | runner/tenant/user执行容量、入口/steer有界、跨工具I/O、硬ceiling与验收待开发 |
| 生命周期/backup/restore | 已实现各受限切片及手工R1的具名本地/CI范围 | generic purge、external/KMS、backup erasure、联合恢复和completion未闭环 |
| VM/OCI/schema/初版部署样例 | 双角色通用包B与本地/CI制品已接受 | 真实systemd/TLS/IAM/ACL/采集告警及生产C待验 |
| 业务检索/跨session记忆、长期回调 | 责任待定/规划，固定memory注入不等于产品记忆 | 先约定source/version、权限、撤销/删除传播、inbox与期限 |
| stdio/脚本/resources/exec-server/替代engine | 规划，尚未交付 | 需求、sandbox、IPC、权限/取消/账务/恢复设计评审 |

当前阶段完成度统一见[PROGRESS](../PROGRESS.md#能力与剩余范围)。原始阶段定义、工期与旧done/doing矩阵见[归档§11](../history/2026-10-25/docs/design/00-architecture.md#11-里程碑与验收)，旧工期不作当前承诺。

### 11.2 当前工作与长期顺序

当前工作、阻断与运行分源见[PROGRESS](../PROGRESS.md#下一步与阻断)；长期开发顺序、操作和真实模型费用授权见[协作约定](../../AGENTS.md)。旧阶段优先级不覆盖这些入口，协议、安全限制和未验WIP保持。

## 12. 风险与调整取舍

源码窗口、锁和边界不等于已发生攻击或已证明CI慢因；原失败与后继通过均保留于[PROGRESS](../PROGRESS.md)。0066 ordinary authority、web_fetch原生socket绑定和SSE本地资源上限已有具名本地/CI验收范围；以下是仍需独立工作的边界。

| 风险/约束 | 当前处理与后续条件 |
| --- | --- |
| MySQL物理回退、双primary与HA | 0066库内证据不证明任意物理回滚可识别；operator封闭旧目标/旧writer，真实successor与独立恢复来源另验 |
| SSE持续容量与公平性 | 本地限额不证明全RSS/fd硬上限或多runner公平性；须实际LB、慢消费者、重连和邻租户延迟测量 |
| 轻池总量与租户资源占用 | 现有组件限额不能替代统一准入；[最小方案](12-light-pool-resource-admission.md)仍未实现，不用单session串行或历史峰值证明邻租户稳定性 |
| DCR共享行锁 | dynamic-client读取的当前锁粒度可能令同配置不同subject串行；需持锁并发证据，不能推为已证漏洞或原CI根因 |
| Gateway单slot与逐请求全fleet proof | 保现有原子/失效合同，真实持续容量与configured地址规模另测，峰值profile不外推 |
| 上下文/业务副本失效 | App更正/撤权/删除不自动替换items/结果/summary；真实集成须明确source/version与副本规则 |
| 计价与完整观测 | preset占位估价不是厂商账单；保unknown，正式价格/对账、collector/SLO/告警与持续负载待验 |
| 生命周期大范围锁/启动审计/长链重放 | strict集合、来源和fail-closed不缩减，索引/锁等待/死锁/lease与维护窗口需staging测量 |
| 不可取消授权读取与SDK输出 | 真实settlement可能延长drain；应用安全logger不证明全部依赖stdout/stderr已审计 |

保留router/runner和Pi adapter；局部改进须有影响范围与验收依据。Kafka、独立harness进程或重池由需求/测量触发，新增后须重定IPC、顺序、权限、取消、账务和恢复，不为架构图完整而引入服务。

## 13. 决策与待确认

现行设计采用 TypeScript/Node 与 Pi adapter、双角色、内部 session/turn 资源、可信后端 service key 与租户级 user 模式。当前轻池不加载任意 tenant 代码，普通 DELETE 保留 30 天但内容 purge 关闭，BYOK 远端撤销归客户。持久化平台的目标拓扑和首版设计决策见[设计13](13-persistent-agent-platform.md#open-decisions)。

待实际业务和环境确认的事项包括 App 主题映射与 CAS、ASR/OCR/业务检索责任、上下文副本更正与删除、持久化平台[首包开发基线与隔离资源](../../changes/021-persistent-agent-handoff/change.md)和实际业务接入，以及 AI 采用率、负载、SLO、预算、RPO/RTO、云 IAM/KMS/TLS 和故障域。容量和生产承诺以目标环境验收为准。

## 14. 历史设计与取代关系

v0.1原始缺口、替代方案、固定20M成本情景、旧Redis authority、旧runTurn接口和逐迁移流水完整保存在[历史全文](../history/2026-10-25/docs/design/00-architecture.md)。其“未实现/下一步/M3未开始”等状态已由本文及PROGRESS当前快照取代；旧receipt语义、失败证据与安全不变量不因文档精简失效。

# 18 从 Building always-on agents 看持续运行的个人助手

2026-12-28（本机太平洋时间）。核读 William Hu 于 2026-11-13 发表的 [Building always-on agents](https://claude.com/resources/articles/building-always-on-agents) 全文及下列官方文档。项目依据为本地 `main` 的 `1cc0ca457cddeaf13751f6f73dad3ab2e5c3b3f6` 加当时工作树，包含未合入的 13-A 源码及设计修订。本文按当时源码评估复用范围。13-A 试验范围见 [021 冻结规格](../../changes/021-persistent-agent-handoff/change.md#freeze-review)。本次没有重跑联合验收、调用模型或接入外部账号。[历史投影缺陷](19-tool-result-history-mismatch.md)另记函数级合成验证。

**结论。** 保留 Router、Runner、Manager 的分工，托管设备、账号或订阅时选用 Connector。设计 13、14 已为文章的五项能力安排了责任方。距离用户能离线委托一项工作，主要还差从收件、时间触发、等待到交付和答复的实际协作。先用有明确条件与期限的规则验证这一圈，再把点滴本人周报接到有界模型执行。[设计 13](../design/13-persistent-agent-platform.md#triggers) · [设计 14](../design/14-connectors.md#deployment) · [后续工作](../PROGRESS.md#always-on-follow-up)

## 1. 用户离线后，什么在继续

<a id="target-architecture"></a>

### 1.1 agent-service 目标架构（规划）

本图展开后台路径。Manager 保存任务进度，按规则决定继续等待、查询或申请一次有界执行。业务系统可以直接供数。需要托管账号、设备或订阅时才接入 Connector，使用个人背景时另核 Memory 权限。前台只读与普通会话的完整选路见[设计 13 目标架构](../design/13-persistent-agent-platform.md#connector-architecture)和[设计 14 连接器拓扑](../design/14-connectors.md#connector-architecture)。

```mermaid
flowchart TB
    U["用户 / App"]
    F["可信业务后端 BFF"]
    E["已登记业务事件生产者"]
    X["绑定设备 / 第三方平台"]
    C["Agent Connector<br/>核实来源、持久收件、订阅"]
    R["Agent Router"]

    subgraph M["Agent Manager · 持久控制"]
        I["Event Inbox<br/>收件、去重与待处理进度"]
        T["Timers<br/>周期计划与一次性跟进"]
        P["Goal / Plan / Task / Wait"]
        D{"核规则、授权、期限与预算"}
        V["复核证据、受众与发布资格"]
        O["Outbox<br/>待投递事实与发送前复核"]
        T -->|到期登记| I
        I -->|匹配事件或答复| P
        P --> D
        D -->|需要资料或答复| W["登记 Wait，按需登记询问"]
        W -.->|保存等待状态| P
        W -->|获准提问| V
        D -->|按约定时复查| T
        D -->|规则已能决定或候选已返回| V
        V -->|准予发布和投递| O
    end

    subgraph RUN["Agent Runner · 有界执行"]
        H["SessionHost / Pi"]
        L["模型 / 按配置许可的工具"]
        H --> L
    end

    MEM["可选 Memory Service<br/>偏好、背景、长期记忆"]
    B["业务权威<br/>记录、统计、授权"]
    N["业务方本人收件箱 / 获准的通知渠道"]

    U -->|确认、答复、调整| F
    F --> R
    E --> R
    X --> C
    C -->|已核验的登记事件| R
    R --> I
    R -->|暂停、取消等独立控制| P
    D -->|需语义分析且获准| H
    H -->|候选、依赖与执行收据| P
    D <--> MEM
    D <--> B
    D <--> C
    H -->|执行身份独立取证| B
    H -->|按需核来源| C
    H -->|按需核背景| MEM
    V -->|核发布依据| B
    O -->|按原投递键发送| N
    N -.->|收据与核对结果| O
    N -->|按现权展示| U
```

箭头表示逻辑协作。Wait 登记后可一直休眠，收到匹配的答复或来源事件才重新裁决。只有约定了定时复查才登记跟进。图中省略了静默和失败分支。候选结果和规则交付都须通过发布核验，收件箱受理、可读、推送和已读各有证据。Runner 只能按本次执行身份访问获准来源，不能借用 Manager 的凭据。图示包含后续可选能力，13-A 无工具、无来源注入。

<a id="offline-flow"></a>

### 1.2 用户离线后的处理流程

原文把常驻体验拆为间隔很长的短执行。两次执行之间，系统持有尚未完成的承诺、可处理的事件和下一次应检查的时间。用户回复能延续之前的工作。以下按本项目的授权和回执边界改绘，表示规划中的后台路径。普通聊天和前台只读仍走各自入口。

```mermaid
flowchart TD
    A["业务事件 / Connector 已核实的信号"] --> I
    B["用户确认、补充或答复"] --> I
    T["周期日程 / 一次性跟进"] -->|到期登记发生| I
    I["Manager 持久收件或待处理记录"] --> D{"核计划、权限、期限和预算"}
    D -.->|按需、另核用途| M["业务权威 / 可选 Memory 的受限证据"]
    D -->|过期、重复或无需打扰| Q["记录原因，按约结束或静默"]
    D -->|需要资料或确认| W["先记录 Wait 和必要的询问意图"]
    W -->|获准询问| O
    W -->|获准稍后检查| T
    D -->|规则已能决定| V
    D -->|获准且需要语义分析| R["Runner 新建隔离会话并执行一次 Run"]
    R -->|候选与实际依赖| V["业务校验和当前授权复核"]
    V -->|证据缺口或结果未知| X["按原键核对或等待，暂不发布"]
    V -->|通过且应交付| O["Manager 登记待投递事实并核准发送"]
    O -->|按原键写入、核对| N["业务方本人收件箱"]
    N -->|用户明确选择一项答复| B
```

图中的收件、工作队列和待投递事实是不同职责。一次用户命令可直接提交控制决定，定时发生也可直接写待处理记录。统一的是持久受理、唤醒及查证语义，无须把所有入口改成同一张表。停止和撤权保留独立处理能力。

## 2. 五项能力与源码对照

13-A 的源码与验收记录未随本文提交。下文用文件名和行号标注当时的本地试验代码，省略目录的文件均位于 `apps/agent-manager/src/`。

| 原文思路 | 现有实现可复用到哪里 | 后续差距与设计落点 |
| --- | --- | --- |
| Event inbox · 快速收件，工作者读取并合并待办 | 试验受理（`control.ts:49`）同事务写原操作、任务、输入和适用的工作意图。写命令（`protocol.ts:8`）限问答、单次任务、草稿及暂停或取消。另有原操作、任务及结果查询（`server.ts:41`）。[租户 Webhook](../../packages/core/src/hooks/registered.ts#L63)观察工具执行 | 来源生产者认证、收件与匹配位置、跨订阅分发及漏信号补查待做。按[信号、评估和事项](../design/13-persistent-agent-platform.md#event-identities)分别防重。飞书须先由 [Connector 可靠收件](../design/14-e-feishu-watch.md#trigger)，再核每个观察的资格和[接管后的事件冲突](../design/14-e-feishu-watch.md#event-conflict) |
| Timers · 未来的时间条件到期后才产生工作 | 试验轮询（`server.ts:83`）只随执行配置扫描派发与核对。领取（`dispatch.ts:86`）可借鉴锁后检查、库时钟及世代 | 新增[日程和一次性跟进](../design/13-persistent-agent-platform.md#follow-up-timers)。计划修订、实际业务窗口、唤醒和投递分别记账。[日历改期](../design/14-d-calendar-reminders.md#reschedule)需要稳定的会议实例 |
| Memory · 只随执行带入必要信息 | [普通历史投影与压缩](../../packages/core/src/session/host.ts#L2714)服务本会话。[点滴取证](../../apps/agent-runner/src/diandi-history.ts#L249)限交互用途，用于饮水或指定版本的体重记录 | 每次[按用途装配](../design/13-persistent-agent-platform.md#run-context)。Manager 另需[无 Session 的消费身份和双向失效](../design/13-persistent-agent-platform.md#manager-memory)。现有取证接口不能冒用一次用户输入来做后台查询 |
| Permissions · 每个动作决定放行、阻止或询问 | [MCP 授权复核](../../packages/core/src/mcp/registered.ts#L406)、[普通工具审批](../../packages/core/src/session/host.ts#L3818)和试验派发许可（`dispatch.ts:188`）提供执行关口 | [后台用途委托](../design/01-identity-and-auth.md#background-delegation)与前台授权分开。待答复的业务工作交给 [Wait](../design/13-persistent-agent-platform.md#durable-wait)，真正出站和发布各自再验 |
| Outbox · 只交付适当的结果或待处理问题 | [生命周期投递器](../../packages/core/src/lifecycle/outbox-dispatcher.ts#L33)可参考批量领取、租约和退避。其职责是向事件总线重发会话删除终态。试验结果应用（`settlement.ts:216`）在控制库登记决定和摘要，读取正文时从 Runner 取回并重核（`settlement.ts:279`） | [业务投递](../design/14-a-connector-contracts.md#background)需要独立发布和投递键、收件箱收据、时效与授权回读。首版待核只查原键。静默、需要答复和已交付均有明确的可查原因 |

**实现判断的边界。** 试验入口（`server.ts:52`）限测试环境和本机回环。控制表（`schema-definition.ts:96`）约束一个 Session 只绑定一个 Run，[专用 Host](../../changes/021-persistent-agent-handoff/design.md#p0-3)拒绝工具和证据注入。候选校验与账务（`settlement.ts:93`）依赖预知的文本和 FakeVendor 用量。后续要单独建设受管会话分配、来源校验、业务结果验收与实际用量核对，保留试验原约束。当前正式交付范围以 [PROGRESS](../PROGRESS.md) 为准。

## 3. 哪些建议需要按项目约束调整

### 同一个人的工作，哪些需要串行

原文建议从按用户收件、单个活跃工作者开始。项目中的一个人可以属于多个空间，也可以同时订阅周报和会前提醒。建议在受信归属内串行裁决同一控制根的变更、同一等待的答复与同一事项的交付。无关工作可在额度内并行。去抖只合并唤醒，保留每条原始变化及受影响窗口。连续两笔业务记录不能因内容相同而丢一笔。

持久重读可以恢复处理进度。外部请求已可能发出时，恢复者仍需[按原操作核对](../design/13-persistent-agent-platform.md#execution-recovery)。实际派发前检查（`packages/providers/src/managed-transport.ts:58`）和进程退出用例（`test/managed/crash.test.ts:146`）可作为验证参考。把原事件重新取出不授予第二次模型调用或通知资格。

### 继续一个任务，需要带回哪些信息

| 原文的记忆分类 | 项目中的权威 | 每次使用前核对 |
| --- | --- | --- |
| 长期指令 | 产品设置、用户已确认的 Goal/Plan | 适用场景、约束、版本和是否仍启用 |
| 用户笔记 | 获准的 Memory 或正式业务来源 | 当前用途、来源、确认状态和失效条件。能重查的事实优先保存引用 |
| 过去已告知的内容 | Manager 履约记录和业务方收据 | [近期交付视图](../design/13-persistent-agent-platform.md#recent-deliveries)区分已发布、可读、推送及已读。模型曾生成某句话不能证明用户看过 |
| 任务进展 | Task、Wait、Run 和已核实的里程碑 | 工作是否仍有效、缺少什么、哪些效果待核。回读当前任务，防止旧摘要恢复已停止的工作 |

同一用户界面可以延续同一任务。后台首版按[新 Run 分配独立 Session](../design/13-persistent-agent-platform.md#execution-session)，只重新取得本次需要的证据。复用普通会话能力时须核对[历史结果与 Skill 快照](19-tool-result-history-mismatch.md)、[插话与压缩切点](21-steer-compaction-boundary.md)和[同一步调用身份](22-same-step-tool-call-identity.md)。后续[研究 19～41](README.md#runtime-tool-findings)补充了进程内对照，包含[启动前摘要与操作重查](38-auto-compaction-idempotency.md)及[同一派发重复传输](41-provider-request-reuse.md)，统一修复思路见[设计 15](../design/15-tool-execution-consistency.md)。Memory 后台整理可产生带来源的候选，是否调查或发起跟进仍由[获准的复评计划](../design/13-persistent-agent-platform.md#reflective-loop)决定。

### 用户隔天答复，如何找回原问题

[普通审批](../../packages/core/src/session/host.ts#L3848)虽先写入持久记录，等待仍依赖活跃进程中的回调。[根会话修复](../../packages/core/src/session/host.ts#L4560)处理原根 Turn 待决审批。[审批发布和中断](30-approval-wait-lifecycle.md)以及[子会话接管](34-subagent-approval-takeover.md)另有已复现的缺口。[动态工具回包](../../packages/core/src/tools/dynamic.ts#L8)依赖内存，[普通与子任务路由](20-dynamic-tool-late-results.md#runner-probe)也可误收同号旧回包。获批后仍须核对[实际等待是否就绪](26-dynamic-tool-wait-lifecycle.md#readiness)。后台应先持久建立 Wait，向本人出示有明确对象的询问，结束本次执行。收到[绑定原卡片的答复](../design/14-a-connector-contracts.md#reply-actions)后，按当前条件最多消费一次，必要时安排后继 Run。任务答复不能代替实际工具审批。

用户确认一份已列清范围的计划后，Manager 在同一事务中消费 Wait、关闭未发跟进并登记激活操作。尚缺业务委托时，用户看到“已确认，待授权”。授权返回后只核对原决定是否仍有效，按原激活键办理。授权前没有新观察或业务查询。仅表达兴趣时还需确认具体计划。[设计 13 的答复与激活](../design/13-persistent-agent-platform.md#activation-decision)

<a id="queue-scan"></a>

### 持续可用怎样验证

候选扫描（`dispatch-worker.ts:14`）按时间取前八项，协调器（`coordinator.ts:186`）逐项观察，遇不合格观察直接跳过。若同一批候选一直留在队首，后续健康租户可能等到过期。这是静态推断，未做压力复现。按试验的积压上限（`control.ts:85`），可让甲租户两个用户各排四项，乙租户排第九项。所有候选都有预登记会话，故障只作用于前八项的观察。无候选会话的工作在取前八项前已被过滤。建议验证[候选轮转与扫描进展](../design/13-persistent-agent-platform.md#queue-progress)，同时用[连续多日回放](../design/13-persistent-agent-platform.md#proactive-replay)统计漏交、重复、误打扰和每次有效发现的开销。

## 4. 如何使用托管方案的经验

- [Scheduled deployments](https://platform.claude.com/docs/en/managed-agents/scheduled-deployments)支持按周期启动 Session。[文章托管方案](https://claude.com/resources/articles/building-always-on-agents)仍将一次性跟进、事件收件和按需投递留给应用。项目的规则提醒可零模型完成，计划、取消和发生裁决宜继续由 Manager 负责。
- [Using agent memory](https://platform.claude.com/docs/en/managed-agents/memory)提示外部输入可能污染可写的长期记忆。参考其只读分离思路，第三方内容仅作证据。长期偏好须走单独写回与撤回流程。
- [Permission policies](https://platform.claude.com/docs/en/managed-agents/permission-policies)按调用处理风险。项目可借鉴决定原因和人工确认方式，风险判断仅能额外收紧已有授权，保留强制审批。

本轮未评测托管服务、模型质量或实际成本。建议按[共享工作与验收](../design/13-persistent-agent-platform.md#shared-delivery-work)推进，先做无需 Connector 和 Memory 的合成规则任务，再验单来源周报。14-A 前台接入可并行。14-D/E 的规则路径按需复用控制与交付，14-F 另验日历证据、本人待办和组合授权。跨仓、商业模型及正式发行各自留证。

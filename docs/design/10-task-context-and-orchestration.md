# 业务任务、上下文与可选编排

本文说明**业务如何接入现有 Session/Turn API，以及业务事实如何进入模型上下文和客户端视图**。内容包括业务主题映射、执行结果保存、来源与摘要、SSE 回读及聊天动作。§1 区分当前能力，§2–6 记录接入取舍、规划约束和候选验收。 [总体架构 §1](00-architecture.md#1-目标与约束) · [上下文装配](00-architecture.md#context-projection-flow) · [Super-agent 研究](../research/08-superagent-prototype-analysis.md)

[设计 13](13-persistent-agent-platform.md) 是多租户持久化智能体平台的主设计。本文中的 App 主题映射和业务工作项适用于直连现有 API 的模式。采用规划中的平台时，由 `agent-manager` 持有平台 Goal、Task、Schedule 和执行队列，业务侧继续持有正式记录、业务授权与领域发布规则。当前版本、验收和待办统一见 [PROGRESS](../PROGRESS.md#下一步与阻断)。

## 1. 当前基础与职责决策

主要场景仍是可信 App 后端在验证用户和记录权限后，提交记录分析、补充、更正或同主题追问。一般反问可结束本次 turn，补充到来再发新 turn；无需维持一个跨天等待的进程或常驻模型会话。

| 层 / 概念 | 职责与当前状态 |
| --- | --- |
| 直连模式的 App 主题与业务工作项 | 推荐由可信 App 后端维护到 session 的持久映射、CAS 与结果保存幂等。现有参考实现仅是单进程内存 fixture |
| `agent-router` | 保持公共 HTTP/SSE、owner 路由和 fleet 门禁，不承担模型语义分派、跨任务记忆或业务优先级 |
| `agent-runner` / SessionHost | 保持权威身份、写入 authority、执行准入、审批、预算、提交、取消和 repair；所有编排动作继续经过相同关口 |
| Pi / engine | 每 turn 独立 loop；已有 `steer/interrupt/done` adapter。不因外部应用原型更换引擎或增加独立 harness 进程 |
| 受管 subagent | 已有根 authority、权限交集、真实 child 账本、共享预算与唯一计费；用于单个任务内部委派，不作为业务长期任务的替代模型 |
| 上下文 | 已有版本化 agent、有限 history/compaction、预算、Blob 水合、skills 与固定可信 memory 注入；跨 session 检索与来源失效仍缺业务合同 |

Super-agent 研究中的 Router 承担语义协调，Worker 承担具体任务执行。本项目的 `agent-router` 负责 HTTP/Owner 路由，`agent-runner` 承载执行。跨任务协调的通用方案见[设计 13](13-persistent-agent-platform.md#architecture)。创建核对、来源绑定和上下文失效同时适用于直接调用 Runtime 与后续平台执行，已有记录场景可以用来验证这些合同。

业务侧决定来源事实和业务权限，直连时也选择要提交的工作。Runtime 保存、压缩并再次注入副本时，应提供来源承接、投影失效及恢复机制。模型调用前的上下文有效性检查与业务侧结果保存 CAS 是两个独立关口。详细机制见[设计 11 的规划](11-source-context-invalidation.md#scope)。

## 2. 业务任务与执行身份

本节描述 App 直连模式的集成约束。当前 `CreateSessionRequest` 及 turn 幂等范围以现有协议为准。平台对象和运行关联另见[设计 13 的资源模型](13-persistent-agent-platform.md#api-and-state)。

```mermaid
flowchart LR
  U["App 请求 / 记录更正"] --> B["可信 App 后端<br/>owner / 业务权限 / topic映射 / operation"]
  B --> C["上下文选择<br/>source/version / 预算 / 有效性"]
  C --> R["agent-router<br/>现有公共 API / SSE / owner路由"]
  R --> H["agent-runner / Host<br/>身份 / authority / limits / persist"]
  H --> P["每 turn Pi / 工具 / 受管子任务"]
  H --> O["持久结果 + 来源关联"]
  O --> V["App 结果保存 / 当前性判定 / 通知"]
```

| 关联 | 设计要求 |
| --- | --- |
| 业务主题 → session | 绑定实际 tenant/user、主题和固定 agent/version；默认同主题续聊，不把一个用户全部任务塞进同一 session。映射版本支持并发 CAS |
| operation → turn / result | 持久保存请求摘要、输入来源版本、session/turn 和结果身份。相同 operation 异请求拒绝；提交未知保持原身份并只读核对，不能换 key 或新建 session 掩盖 |
| operation → 前置摘要（[022 v1](../../changes/022-tool-execution-consistency/design.md#intake)，未实现） | [自动压缩可能早于主 Turn 受理](../research/38-auto-compaction-idempotency.md)。即使未生成主 Turn ID，也按原启动操作分别核对摘要派发、结算和水位。当前普通启动键不足以保证此前置过程只执行一次，接入方不能据此盲重送 |
| session 创建未知 | 当前只能保留 pending 映射并停止盲目重建，尚无按创建operation精确查回的恢复合同；metadata/topic扫描不能证明唯一分配。需设计owner范围内的创建幂等收据及只读核对，不能靠turn幂等弥补；收据过期、删除或请求冲突均不得自动分配替代session |
| 业务工作项 → 多次执行 | 直连模式下，业务侧保留每轮 session/turn/operation 来源。业务工作项、Runtime 受管 child task 和设计 13 的平台 Task 各有自己的身份。 |
| 完成 → 当前业务结果 | 先核业务认可的自然终态和所需持久结果齐备（参考集成为`completed/end_turn`），`completed/max_steps`等不当作成功分析；再按来源版本 CAS 判 current/superseded。Runtime 完成和 App 保存成功是不同事实；旧结果只可在权限允许的历史读取中展示，不能冒充最新记录的分析 |

对齐与验收应覆盖并发首建、创建响应丢失、进程重启、turn 响应未知、Runtime 完成而 App 保存失败、记录版本竞态、跨 owner 访问。已有[记录助手样例](../../examples/record-assistant/README.md)是小接口参考，不能当作这些真实仓储条件已验。

## 3. 有界上下文与可追溯引用

先定义“模型应看到什么和为什么仍有效”，再选择检索或记忆实现。复用现有 history、compaction、Blob、工具和预算路径，在Runtime内补齐来源承接与失效，不新增可绕过 Host 的通用记忆数据库。

### 3.1 来源及引用合同（规划）

下表是逻辑信息要求，不是新增公共 JSON schema。业务方决定字段映射和保存边界，Runtime 只在正式协议支持后承接相应验证。

| 信息 | 目的与约束 |
| --- | --- |
| 来源身份与版本 | source system、业务对象 ID、不可变版本/摘要、观察时间；区分业务事实、用户声明、工具结果和模型推断 |
| owner 与可见范围 | 实际 tenant/user 与业务权限由可信后端/授权工具验证，不能由正文或模型生成 ID 代替；关联边不自动授予下一跳权限 |
| 有效性与依赖 | 标记 superseded、撤权、删除或过期；派生 summary/result 保存其来源依赖，不能只保留脱离来源的“记忆”文字 |
| 有界内容 | 有限摘要、单位明确的长度、是否截断、可用时的续读引用；引用由已授权读取器解析，不能接受任意路径/URL 作为取数指令 |
| 执行关联 | 记录消费该版本的 operation/session/turn、agent/config 身份及结果依据；关联信息也按内容与访问级别受控保存 |

### 3.2 装配顺序与按需展开（规划）

1. 解析实际 owner、固定 agent/version、工具和预算，核对业务记录的当前权限与版本；授权不成立时拒绝本次取数，不退回模型记忆。
2. 确定性选择当前主题、最新有效更正、待决问题及最近相关结果；这些是上下文结构建议，不是已经存在的新 memory 功能。避免把无关 session 全量拼接。
3. 先给完成当前任务所需的有限原文/摘要与来源引用；关联且近期可能使用的资料适量内联，低频或长内容留在授权数据源中按需读取。
4. 每一跳重新校验可见范围和有效版本，限制总字节/token、读取次数、深度、时间与循环；统一纳入现有工具/turn 预算，不能因“召回”免费扩张。
5. 预算不足、截断、资料失效或取数不可用时给出明确缺口；需要时向用户补问，不用无来源 summary 猜成事实。

**续作前核实历史身份。** 普通会话的[工具历史和快照](00-architecture.md#tool-result-history-risk)、[动态回包](../research/20-dynamic-tool-late-results.md#runner-probe)及[插话和压缩](../research/21-steer-compaction-boundary.md#host-compaction)均已在进程内复现异常。另见[未压缩时的插话错序](../research/24-steer-consumption-order.md)和[设计 15 恢复方案](15-tool-execution-consistency.md#history)。不能以模型历史里的成功文本代替工具执行回执。规划中的[受管 Run 输入](13-persistent-agent-platform.md#run-context)沿原任务按需取证，调度可见的任务进度和近期交付默认不进模型。连续对话可由 App 关联，不要求跨 Run 沿用历史。

续作时还需确认哪些用户项实际进入过请求。[未消费的 Skill 插话](../research/33-compaction-output-and-skill-snapshots.md#unconsumed-skill)可能通过历史和摘要进入系统前缀。拟在恢复前分开核对[输入消费](15-tool-execution-consistency.md#steering)、快照来源和原动作收据。新建任务或换模型不能自动重做[效果待核的动作](15-tool-execution-consistency.md#effect-guard)。

续作验收同时比较当轮最后一次实际请求和新轮重读。[取消后的插话](../research/24-steer-consumption-order.md#cancel-admission)可能有持久项却未被消费，[即时错误](../research/40-immediate-tool-result-mismatch.md)可能已持久化却与发送正文不同。先核输入消费与规范结果，再按当前权限和预算选内容。[同序号切点](../research/21-steer-compaction-boundary.md#tied-seq-cut)无法由单个水位表达时，改选完整轮次或放弃压缩，不把重复的结果当作两次执行。

短摘要可能省去工具往返，也可能漏掉关键约束；具体 inline 大小与召回策略由任务质量、延迟和 token 实验决定，不复制文章中的固定字符数或团队规模指标作为本项目默认值。

### 3.3 更正、撤权与删除（规划，实施前置）

当前业务记录复制到 item、工具结果或 summary 后，源更正/删除不会自动改变这些副本；固定 memory prefix/append 和 compaction 也没有建立传播链。补入一个新的检索入口不能掩盖该缺口。

- 更正：版本变化先使派生结果失去“当前”资格；后继输入选择新版本，对含旧事实的 summary 按依赖失效并从有效来源重建。历史快照可否保留和可否展示由业务与生命周期合同分别决定。
- 撤权：停止新的读取、召回和模型注入；缓存、引用、summary 与异步任务都需按权限版本/失效标记重新准入。已送达 provider 的内容不能声称可撤回；活动执行如何停止与结算需明确处理。
- 删除：新建索引、引用、任务输入、summary、outbox、导出和备份副本都进入[生命周期 inventory](04-data-lifecycle.md)。未覆盖的新域必须阻断相关完成声明；不因此开启 purge、外部删除或自动清理，也不重释旧 receipt。

这组规则是后续功能的设计目标，当前系统没有因此获得自动副本失效或删除传播能力。不得仅靠文档标记声称已完成 erasure。

### 3.4 Runtime落点与历史兼容（规划）

当前[`ContextCompactionItem`](../../packages/protocol/src/item.ts)没有业务来源依赖，[`projectItems`](../../packages/core/src/context/history.ts)会将summary加入历史上下文；[`SessionHost`](../../packages/core/src/session/host.ts)先读历史、规划并可能调用摘要，再组装主模型上下文。因而以下工作不能全部留给App，也不能只在最终回答保存时处理：

1. **可信来源绑定。** 输入快照与依赖记录经受认证控制路径保存source身份、版本/摘要及可见性修订。业务正文、检索结果和模型摘要都是数据，不能从其中解析标记补造来源或权限；固定可信`memory-injection`修改system prompt的路径不是动态业务记录注入捷径。typed依赖防程序信任混淆，不宣称消除了模型提示词注入。
2. **失效先于消费。** Host在选择旧历史、加载受影响附件和请求摘要之前检查来源状态，随后在实际模型/工具准入边界复核适用的当前状态。禁止把失效资料先发给summariser、再只从最终答案中过滤。每次检查与执行之间的变更竞态、通知延迟和在途结算必须有明确合同；已经发给provider的内容不能撤回。
3. **覆盖派生依赖。** 依赖覆盖原始输入、工具结果、由其产生的assistant内容及递归summary。只删除旧summary、却再从含旧事实的其它内容重建，会重新污染投影。无法证明依赖闭包时保守隔离受影响投影段，从仍获授权的来源重建或明确缺口，不让模型凭旧摘要猜回有效事实。
4. **历史兼容与配置身份。** 不修改已持久事实来伪装过去已具来源证明；旧的无依赖summary不能自动补证。需要严格撤权/删除隔离时，明确旧session的拒绝/降级条件及人工出口，不能自动换session掩盖。缓存/投影身份需反映来源修订，但缓存命中或epoch相同仍不授予读取/写入权限。
5. **独立核算与生命周期。** 摘要请求可能早于主turn-start，来源门禁必须覆盖它及其usage；新依赖/失效记录、派生副本和恢复路径进入现有inventory。具体协议、前向迁移和发布兼容单独设计，不在本轮改schema或历史数据。

最小验证轨迹是“v1输入→压缩→v2更正/撤权→后继执行”，观察摘要和主模型实际收到的输入，而非仅断言最终保存标签。还需测并发变更、旧summary、恶意正文、跨owner、缓存、崩溃及费用unknown。当前实际App的数据权威和通知时效仍待确认；可先用合成记录源定义并验证程序合同，不将其称为真实App权限验收。

<a id="source-context-first-slice"></a>

### 3.5 首版收敛决策与详细设计入口（规划）

用户已确认两项方向：**采用保守整代隔离；来源模式保留SSE。** 前者在来源变化后隔离受影响的上下文代际，首版不追求逐item依赖DAG；后者要求补齐来源模式的读取、队列关闭与恢复合同。两项确认不表示能力已经实现，也不把其余协议细节自动视为已获确认。

推荐的最小首包是新建、显式opt-in的source-aware会话，限定单一实际owner、文本来源和固定无工具agent，继续使用现有router/runner/Pi拓扑。这个范围及具体协商方式仍为设计提案；现有普通会话的输入、更正与SSE行为保持原合同，新模式不能在协商失败后回退到未受来源约束的读取路径。§3.4列出的更广能力组合仍须分包设计，不都纳入首包。

详细合同集中在[11 来源绑定与上下文失效](11-source-context-invalidation.md)：[首包范围](11-source-context-invalidation.md#scope)、[来源控制](11-source-context-invalidation.md#source-control)、[代际状态](11-source-context-invalidation.md#state-model)、[协议](11-source-context-invalidation.md#protocol)、[SSE与重放](11-source-context-invalidation.md#sse-replay)、[执行和结算](11-source-context-invalidation.md#execution-settlement)，以及[验收出口](11-source-context-invalidation.md#acceptance)。字段、API、数据模型、兼容与验证要求均属规划，不是已发布协议或已通过验收。

来源失效约束后续消费与可见投影，不等于物理删除旧历史、Blob、导出或备份，也不推进生命周期完成声明。已经派发的模型及摘要仍需保存真实或unknown用量并唯一结算；不能为隔离旧正文而丢账，不能把unknown当零费用。详细设计须分别处理内容准入、旧执行结算和MySQL写权，不新增自动重试、模型费用或部署授权。

## 4. 持久事件与异步任务的共用约束

当前 active turn 的 steer 持久保存输入并在 step 边界注入。`resume` 返回状态，dynamic callback 在进程内等待，SSE 重连恢复观察。跨进程等待和长期事件续推的目标拓扑及验收切片见[设计 13](13-persistent-agent-platform.md#scope)。下表是直连接入与平台方案共同遵守的接收、权限、执行和结算约束。

| 关口 | 立项时必须明确的合同 |
| --- | --- |
| 入站事件 | 验来源、实际主体、租户、签名/防重放和 schema；正文/引用/机器人报告为不可信数据。区分原生对象ID、不可变事件/修订ID、同ID异内容冲突及编辑/删除语义；定义顺序/乱序与过期策略。跨信道账号关联须由可信映射验证，不能凭提示词别名继承actual-user权限 |
| 接收与去重 | 同一事务记录接收、目标绑定和待投递事实；明确 accepted、delivered、consumed、settled 的区别。投到进程内队列或claim不算消费，持久纳入上下文也不等于模型/工具已成功执行 |
| 代际与批次 | 合并wake/投递任务仍保留不可变事件及顺序，旧generation回执不能结清后来新增的工作。批次保留每条输入的主体/来源/可见范围，不能用最强事件的身份给其余成员授予权限；批次边界不能跨owner合并上下文 |
| 路由 | 先用已授权 task/topic/session 映射；多订阅仅分发可见上下文。确需多处置者时定义消费、处置责任与释放条件，订阅或ACK不等于新动作授权。语义归属判断只能在允许集合中选择，不得授予新身份、工具或预算 |
| 消费与写权 | 消费前重核当前权限、取消版本/期限和 agent 配置；session 写入仍通过 Host 和 fresh MySQL authority。队列锁或消息 ACK 不授予普通 writer 权限 |
| 投递与派发 | 数据库事务、provider/tool 派发和远端效果分开。稳定 action ID、派发前标记、唯一 usage；未知外部结果只读核实，无远端幂等证明不自动重派 |
| start / status / stop | 是候选逻辑动作，不是已发布 API；Started 只证明具名接收/准入。stop 先关新准入，再 abort 并等待真实 settle；迟到结果不得重新激活已取消任务 |
| 控制含义 | 分别定义停止来源接收、暂停自动消费、撤销业务授权和终止执行；说明backlog保留/过期与在途结算，不用一个pause或policy hash替代所有当前权限检查 |
| 重启与恢复 | 区分未派发、已结算、已 started unknown；保留原身份和证据。不得把“新 Assignment + 请模型检查”当作未知动作安全重放证明 |
| 资源与生命周期 | 定义有界 backlog、并发、公平性及跨 turn/Assignment 的任务总执行次数、总费用/期限和超限人工出口；费用 unknown 关闭新准入，不能靠新建 turn 重置任务总预算。新域纳入 inventory/retention/备份恢复；自动消息不无限延长已有根 turn/family deadline |

直连模式可由 App 保存业务事件和任务映射，经现有公共 API 执行。接入持久化平台后，业务侧通过 Outbox 或已登记入口发布源事件，平台侧负责持久收件、调度和任务执行状态。两种接入方式均需正式鉴权。写入 Session 时由 SessionHost 核写权，纯规则任务可以不创建 Session。实际效果按原操作和派发收据核对。[收件与分流](13-persistent-agent-platform.md#wake-routing) · [一次性跟进与等待](13-persistent-agent-platform.md#follow-up-timers)

长期预算是立项前置：现有受管family以根turn为界，不自动累计后继普通turn。未来稳定且owner-scoped的执行组要覆盖每轮主模型、主turn前摘要及工具准入；child usage只汇集已有账务，不二次计费。它只能额外收紧准入，不能增加工具权限或替代MySQL authority；估价与响应后结算仍不升级成金融级硬预授权。

**13-A 的任务边界（规格已冻结，未实现）。** 短问答、一次性任务和目标草稿均由 Manager 登记 Task。草稿仅保存意图。可执行 Task 只允许一个逻辑动作，最多两个 Run，合计最多一次实际模型派发。Manager 在控制库中分别对[首次受理与旧领取世代关闭](../../changes/021-persistent-agent-handoff/design.md#p0-1)、[最终派发许可与暂停](../../changes/021-persistent-agent-handoff/design.md#p0-2)作串行裁决。每 Run 最多两次执行领取。从未受理且旧世代关闭后，允许的重领沿用原执行键和原预留。已受理时须封闭双方入口、确认无许可且无外发、实际排空并结清原预留，且[任务预算](../../changes/021-persistent-agent-handoff/design.md#p0-6)仍允许时，才可登记第二个 Run。证据不足时沿原键待核。

核对者独立领取，旧核对响应不得覆盖当前状态。Runner 的终态与 Manager 能否采用结果分别判定。失权后的[原派发结算](../../changes/021-persistent-agent-handoff/design.md#p0-5)不能推进当前任务或使候选正文可读。13-A 的目标草稿按试验档单独计存储和到期，不启动日程，跨周预算和[持久等待](13-persistent-agent-platform.md#durable-wait)在 13-B 另验。

## 5. 对人输出与进度观察

对人输出优先显示可行动状态，包括待补信息、待审批、阻断、可验收和完成，附任务/版本/执行关联及授权回读入口。现有直连 App 负责界面和通知投影，沿用既有 HTTP/SSE 游标与持久终态。平台模式下，展示仍由产品决定，持久的发布状态与投递收据由 Manager 记录。 [设计 13 的及时反馈](13-persistent-agent-platform.md#api-and-state)

如果引入外部通知，须单独定义投递去重、目标撤权、过期、合并和限频；本地 outbox 收据不能单独保证远端 exactly-once。未知投递不伪装成功，也不能盲目重发。

进度观察先采用可解释的阶段/活动时间/已结算事实和独立健康检查，再决定是否需要模型诊断。模型的“没有进展”只是建议，不自动触发重启、重放、策略改写或权限扩大；人工停止仍需保持。此处不创建定时任务或 Watchdog，也不改变本机 OWNER 启停合同。

<a id="chat-client-projection"></a>

### 5.1 客户端投影与服务端执行事实

参考[chat-demo研究](../research/09-deepseek-chat-demo-analysis.md)的状态与视图分层，客户端按下表组织读取和展示。服务端模型上下文仍由Host按历史、配置、权限与预算装配；页面选中项、折叠状态和缓存不提供上下文回退或新授权。

| 层次 | 职责与约束 |
| --- | --- |
| 服务端事实的本地副本 | 通过已授权API读取session/turn/items/持久events，保留session、turn、item与持久seq身份；缓存不成为独立权威，不把不同owner或来源视图混合 |
| 临时流式状态 | delta/progress仅补充当前观察，按连接/页面世代及各自适用的session/turn/item身份关联；断流不伪造终态、不提升持久游标，迟到回调不能写入新视图 |
| 派生展示 | 从内容与事件计算气泡、步骤、正文、引用、耗时和状态；折叠或聚合不改写原事实，未知结果保留未知，URL引用编号不冒充业务source/version |
| 草稿与提交身份 | 下一条草稿独立于在途请求；已提交body与原operation/幂等key绑定，确认前一条不能清空后一条。UI重绘、重新连接或更换页面不自动生成新POST |

本地H5已实现临时/持久消息分层、view隔离、草稿分离、未知提交只读核对、终态回读及原位渲染，依据为[`app.js`](../../scripts/ops/chat-h5/public/app.js)与[H5合同](../operations/chat-h5.md)。此处统一设计边界；将状态、传输和渲染拆分为独立模块只是后续可维护性候选，无需为此迁移整个UI框架。

若业务需要富文本、步骤或引用展示，客户端可合并高频绘制、按需加载解析器，并在终态刷新最新内容；持久事件处理与界面绘制的节流分别控制。未支持的展示块不能伪造完成；终态、seq、usage及来源视图等控制字段仍须按协议校验。只展示当前公共协议允许的内容，不将某厂商的原始思考、签名或搜索扩展当成跨provider合同。Markdown/图表须有输入与渲染预算、链接/远程资源策略及迟到绘制隔离；具体指标按目标设备测量，不直接复制上游节流数值。设计11来源模式实施时还须遵守其[SSE客户端与安全恢复](11-source-context-invalidation.md#sse-replay)要求。

### 5.2 编辑与重新生成的动作合同

现有公共API没有通用消息编辑、历史回退、fork或assistant前缀续写合同。未来界面增加这些入口前，应先确定下列语义；它们目前不是新增可用按钮或API。

| 用户动作 | 推荐语义与前置条件 |
| --- | --- |
| 编辑未发送草稿 | 仅修改草稿，不改变在途请求body、已接收turn或其幂等身份 |
| 更正已发送的信息 | 通过新turn提交明确更正，保留原输入和执行事实；这不自动使旧item/工具结果/summary失效。需要来源副本隔离时依赖设计11，不能仅靠界面隐藏旧消息 |
| 请求重新回答 | 最小方案是用户显式发起新turn，保留旧答案及其工具/usage；新turn遵守当前准入与预算。若要求从旧分叉点重新选历史，须另设计fork，不能在浏览器删掉后续气泡模拟 |
| 继续部分回答 | 普通新turn可显式请求继续，实际输出由本次执行决定；原turn保持原终态。若要求前缀拼接或接续原消息，另定模型能力、派发身份、内容归属和唯一账务，不解释为原执行栈恢复或免费重试 |
| 停止与恢复观察 | 断开观察、显式interrupt和服务端完成分别表达；interrupt后核对实际终态/结算，重新读取按持久seq及结果API恢复，不自动重发unknown |
| 比较或创建分支 | 只读比较可作为展示；可执行分支需定义不可变分叉点、复制范围、owner/source当前复核、摘要有效性、父子预算及生命周期。`parentSessionId`目前只关联父会话，不复制历史、不提供fork或父级权限 |

本项目不继承chat-demo在未收到内容块时自动补传并重发模型请求的规则；没有可见内容不证明未派发、未收费或无外部效果。客户端动作均沿既有Host/authority/write-ahead/unknown合同；缓存失败或缺附件不能静默变更已绑定请求内容。通用附件、ASR/TTS及历史导入导出是否加入App，仍先确认外部业务职责；聊天历史ZIP不代替Runtime导出、恢复或远端删除。

<a id="record-client-projection"></a>

### 5.3 记录与反馈的客户端状态（规划）

同一输入框可由用户或可信产品入口明确选择仅保存、保存并请求反馈、补充某个待确认项，或对已有记录发起查询。保存模式从提交时就绑定原操作。连续发来的记录各自受理与核对；补充须指向待确认的具体事项及当前修订，歧义留给用户确认。长期观察由原计划或订阅授权独立推进。 [记录受理](13-persistent-agent-platform.md#record-intake) · [观察与反馈路径](13-persistent-agent-platform.md#record-proactive-feedback)

| 客户端要呈现的状态 | 权威来源与处理方式 |
| --- | --- |
| 未提交、提交中或提交待核 | 本地草稿只代表当前设备。首次提交前绑定稳定的操作键和原请求。响应未知时按原键只读查回，精确重投依业务合同由用户明确触发。确认接收后清理对应的本地待重投正文。退出和保留到期也按设备策略清理正文，操作仍按已确认的服务端状态呈现。新草稿和其他待核操作各自保留。 |
| 原文已收、部分事项待确认、正式记录已保存 | 分别读取 RecordService 的收据、各候选和各正式条目的身份与修订。更正绑定目标记录与期望修订。界面能恢复多个独立回执，单条确认结果只更新对应条目。 |
| 反馈未请求、排队、完成、失败或待核 | 按原反馈操作读取状态。仅保存本身以及它的自动后继零整理、反馈和模型派发。用户另外启用的长期观察，只能在其目的和数据范围内使用新记录；产品设置应说明这项独立授权，并支持按来源关闭主动使用。 |
| 观察启用或暂停、通知静音、禁止主动使用某来源 | 三类控制独立回读。暂停观察关闭新的适用唤醒，静音作用于触达。来源停用影响适用的主动统计、样本阈值和生成，显式历史查询仍需独立授权。来源策略已登记与各关口已应用分别呈现，无法核实的应用状态显示待确认。只有已授权的渠道回执支持的状态才显示为已送达。已读需要独立证据。 [来源用途](13-persistent-agent-platform.md#record-personalization) |
| 问题待答、改约已生效、最终答复待核或已处理 | 本人从[当前卡片](14-a-connector-contracts.md#reply-actions)选择具体问题。展示对象、截止及改约后的时间与时区。两项待答时单独一句“好”不选中任何一项。丢回包按独立答复键查询，原条目已变更时重读当前可用动作。聊天回显和通知已读都不能代替答复决定。 |
| 已确认待授权、已启用、授权失败或已撤销 | [原答复与激活操作](13-persistent-agent-platform.md#activation-decision)分别查证。显示已确认的范围、缺少的授权、有效期和撤销入口。只有计划及必要的订阅起点已生效时才显示正在观察。另一端的旧答复不能改写已生效决定。 |

若产品允许在设备保留离线重投正文，需先明确账号绑定、受保护存储、保留期限及退出清理。换设备读取有当前权限的服务端记录与待确认项。未同步的草稿按设备保留。换账号、退出或切换授权视图时，收回既有读取并隔离本地副本，迟到 GET 或 SSE 回调不进入新视图。验收覆盖连续两条短记录、第一条回包丢失或澄清迟到、第二条草稿仍在、同文两次独立记录、切换账号后无旧回执正文泄露。 [记录产品验收](13-persistent-agent-platform.md#record-intake-acceptance)

## 6. 实施触发与验收要求

| 包 | 启动条件 | 交付前必须证明 |
| --- | --- | --- |
| Runtime创建幂等与精确核对 | 为已知创建未知缺口先定通用合同；实现前明确收据生命周期、兼容和SDK跨进程恢复需求 | 同owner/同创建operation同请求只一session，异请求冲突；COMMIT后响应丢失/重启可只读查回；跨owner拒绝；删除/过期不自动重建 |
| Runtime来源与压缩失效 | 按[首版范围提案](11-source-context-invalidation.md#scope)先用合成记录源设计；真实接入另需确认来源权威、权限修订、通知与保留责任 | v1→摘要→v2后实际模型输入排除不适用旧依赖；摘要前门禁、旧历史、SSE视图/恢复、并发/崩溃/恶意输入及生命周期负例，详见[首包验收](11-source-context-invalidation.md#acceptance) |
| SDK持久映射与真实App集成 | 同步明确小接口；完整恢复依赖创建核对，来源正确性依赖Runtime失效能力 | 跨进程CAS/重启；未知只读核对；完成后保存失败只重存；旧结果不成current。受控持久fixture与实际App仓储/权限分开验收 |
| 记录与反馈的客户端投影 | 首个记录产品切片明确用户动作、回执权威和离线策略 | 逐项核对仅保存、部分确认、反馈待核、独立订阅与跨账号视图，见[记录客户端状态](#record-client-projection) |
| 有界引用与续读 | 有来源/权限/失效合同后按实际检索需求扩展 | 复用owner-scoped item/Blob；每跳鉴权、修订失效、截断/缺口及读取次数/字节/token/深度限制，不能用任意URL/path扩权 |
| 平台事件与任务编排 | 按[设计 13 的切片](13-persistent-agent-platform.md#acceptance)确定来源、期限和费用预算 | 重复/乱序/跨租户/过期输入；取消与迟到竞态；崩溃注入；started unknown 不重派；唯一账务和生命周期覆盖 |
| 语义协调 | 在[设计 13 的 Manager 分工](13-persistent-agent-platform.md#architecture)内评审确需模型判断的任务关联 | 在相同轨迹下比较正确关联率、P50/P95、usage、错误外部动作和邻租户影响；动作仍须按规则准入 |
| 隔离执行 / BYOM | 确需 shell、stdio、脚本或特定设备资源 | 独立评审 tenant/OS/网络/凭据隔离、IPC、设备身份、撤销/离线、取消结算与恢复；工作目录不作沙箱证明 |

纯程序合同优先用确定性来源与 FakeVendor；效果和厂商费用分开具名验收，真实模型另有预算。增加 Runtime 功能时仍按既有完整门禁。开发顺序与当前状态统一见 [PROGRESS](../PROGRESS.md#下一步与阻断)，客户端后续范围见[客户端候选](../PROGRESS.md#chat-demo-followups)。

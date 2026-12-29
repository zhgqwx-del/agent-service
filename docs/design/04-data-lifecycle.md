# 数据生命周期设计

本页区分已实现并具名本地/CI验收的受限切片、非生产协议夹具、未验环境与规划。运行版本、阶段状态、验收及全部旧失败见 [PROGRESS](../PROGRESS.md)。

原逐迁移流水、旧候选状态与历史验收数字完整保存在[2026-10-25历史全文](../history/2026-10-25/docs/design/04-data-lifecycle.md)。历史中的“未合main”“M3未开始”“300秒待答”等状态已被当前记录取代；协议与旧receipt语义保持。当前工作与授权见[PROGRESS](../PROGRESS.md#下一步与阻断)和[AGENTS](../../AGENTS.md)，本文不授权执行迁移、恢复或清理。

## 1. 当前实现与缺口

| 能力 | 当前状态与范围 | 不能推出的结论 |
| --- | --- | --- |
| archive/unarchive、tombstone、outbox、Blob ownership | 已实现，具名本地/CI验收 | 普通DELETE已物理purge或到期可自动删 |
| user erasure、policy/hold、usage reconciliation、user export | 已实现受限编排与制品/TTL | user erasure completed、generic内容purge或tenant export |
| tenant T1/T2、T3a～T3g | 已实现各自受限本地动作/来源/ACK | 所有域删除完成、远端凭据/KMS已销毁 |
| 0029 external-credential执行账本 | 账本已实现；唯一adapter为显式Memory非生产fake | 真实provider或KMS执行；fake不是远端ACK |
| 0030/0031 journal/catalog | 已实现来源、T1 fence、epoch reservation与显式恢复元数据 | 仅靠catalog摘要证明物理backup，或任意旧快照/联合恢复安全 |
| telemetry writer、0053 failure capture、0054 retained-source | 已实现默认关闭的受控本地切片 | 通用logs/traces处置、可信grant或全域completion |
| 0055～0058 checkpoint/selected continuation/多跳 | 已实现协议及具名本地/CI范围 | 旧schema原生制品跨迁移续跑、production selected恢复或完整P2 |
| production手工R1 | 健康可读source、先预留后物理导入的有限实现与本地/CI范围 | 丢主机无预留恢复、HA、自动灾备或目标生产已验 |
| 外部删除、telemetry处置/retention、generic session/user purge、backup-copy erasure | 未完成/保持拒绝 | 不得以default-off、unknown或其它域ACK代替完成 |

所有全域receipt的 `allDomainsComplete=false` / `contentPurgeExecuted=false` 保持。0037 grant硬拒、0054 original-primary-only destructive、旧receipt不重签/unknown不提升、适用功能的production拒绝及外部删除/自动清理off不变。新MCP/skills/webhook/task域未被旧计划覆盖时必须阻断，不能扩义旧33域receipt。

## 2. 生命周期模型与不变量

运行状态与生命周期分开：当前session提供可读、archived和tombstoned语义；`purging/purged`是最终生命周期目标，不是通用erasure API当前可写状态。

1. 普通session变更进入Host对应串行队列。MySQL模式使用0066 binding、DB clock、完整owner tuple和opaque authority proof，在同一事务重验后写入；新owner确认acquire后重读并repair，Redis数值fence或旧owner目录不授予写权。
2. tombstone提交后普通API隐藏并拒写；跨tenant/user与不存在保持相同404，ID不复用。
3. archive可逆；DELETE对普通用户不可逆。grace用于保留与受控后台证明，不是用户回收站，也不是自动删除许可。
4. items、turns、events内的快照与附件都属于内容域；不能把prompt/args/result放进日志或“审计”绕过相同生命周期。
5. operational usage与独立billing facts分别处置；内容删除不能丢账，unknown成本不能当零。
6. MySQL事务不包含S3或Redis外部动作；必须由exact operation/outbox/marker/ACK收口，不宣称分布式exactly-once。
7. immutable policy、canonical hold、owner/source、DB time、claim lease、restore/fleet proof在各动作边界独立复验；关闭gate不撤销已持久化fence或把unknown变成功。
8. receipt只证明其版本与scope。旧NULL/legacy缺证据不回填、不重签、不解释为零项；operator不因维护权限获得ordinary writer能力。

## 3. Archive

`POST /v1/sessions/:id/archive`与unarchive幂等。archived可读/resume/列举，默认列表隐藏，`includeArchived=true`可见；新turn、steer、compact、approval decision和dynamic result返回 `409 session_archived`。archive清autoApprovedTools，将异常pending审批置expired，恢复后重新审批。

active session返回 `409 session_busy`，不隐式interrupt。archive先提交则turn不生成receipt/item/event；turn先接受则archive busy。失去owner的active历史先由新proof repair；marker、生命周期事件与seq在同一业务commit保存。

## 4. DELETE、tombstone与purge

DELETE在authority/行锁下确认idle，原子保存tombstone、terminal `session/deleted`、连续seq、单调deletion generation、即时 `session.tombstoned` 与不可领取 `session.purge` intent。active返回busy；同owner重复DELETE可204，跨owner404。普通commit永远拒绝tombstoned session。

普通内容宽限期已确认30天，但 `purge_after_ms=NULL`、`session.purge.available_at_ms=NULL`。0050只封存可信ordinary来源与post-COMMIT DB-time floor，0051冻结既有证据；默认关闭的恢复caller只补可信未seal来源，不能为旧行补造或排期purge。详见[30天证据](06-session-delete-grace.md)。

legacy generation0不伪造event/outbox。0014受独立fleet barrier/cutover保护的补偿只把安全可证明的行推进到generation1并补terminal intent，不删除内容、receipt、Blob或推进completion。通用outbox claim/renew/complete/retry仅接受 `session.tombstoned`，即使异常旧进程给purge留下token也不能续租/ACK它。

## 5. 各数据域的处置

| 数据域 | 当前动作 | 仍待闭环 |
| --- | --- | --- |
| session/turn/item/event/approval | tombstone后普通读取隐藏；tenant T3f有限事务可删canonical | generic session/user物理purge |
| completed/legacy pending幂等receipt | tombstone后不普通重放；T3f按计划处理 | 旧writer未排空时不得把pending当无用缓存删除 |
| operational usage | reconciliation；0052受控retention或T3e有限去身份化 | 真实财务保留策略、sealed-source限制和通用批量执行 |
| billing facts | 保留最小独立账务与root/checksum | 正式期限/对账；不等于匿名完所有数据 |
| Blob/export bytes | staging orphan、TTL/revocation与T3e exact outbox/physical ACK | generic ready-Blob purge、云IAM/容量/故障域 |
| Redis历史session域 | T3g exact同slot marker+删除+ACK | 未ACK首次bits丢失、联合旧快照、真实Cluster/failover |
| BYOK凭据 | T3a本地清除/T3b受跟踪引用释放/0059责任来源 | 客户负责厂商撤销；KMS/副本生命周期独立 |
| logs/traces/backup与新registry域 | 已有inventory/source/checkpoint等分层协议 | 产品处置、backup erasure、新域物理销毁/完整恢复 |

将来事件冷归档也必须有owner manifest并参与相同erasure，不能形成删除盲区。

<a id="record-agent-data-lifecycle"></a>

### 5.1 记录型个人 Agent 的数据清单（规划）

下列数据域随相应切片登记。每域列明写权与受众、内容和最小收据、保留及暂停条件、可导出范围、停用或擦除后的证据、备份恢复所需的当前状态。生命周期操作使用各域原有或另行评审的权威、权限和 ACK。当前发布范围和完成状态以 [PROGRESS](../PROGRESS.md) 及本页现行门禁为准。 [设计 13 平台边界](13-persistent-agent-platform.md#scope)

| 数据域 | 需要补实的处置及恢复证据 |
| --- | --- |
| 原输入、候选、正式条目与业务回执 | RecordService 区分原文、未确认候选、每条正式事实及必要回执。混合原文的片段回读或导出依赖已验的字段或片段级权限及拆分，首个本人单领域窗口可只取独立业务投影。删除一条事实时核对其投影、窗口及关联依赖。回执只返回当前获准字段，旧操作键继续用于必要对账，避免重投形成新记录。 |
| 偏好、来源投影与派生副本 | 产品设置、Manager 与 Memory 分别列出偏好、索引、缓存、历史与摘要的来源和版本。停止主动使用、排除个性化、擦除派生副本及业务条目删除各自受理，举证本方门禁已经生效和相应消费端已经确认。 |
| Manager 授权消费与同步 | [记忆交互](13-persistent-agent-platform.md#manager-memory)分别登记两端消费者、依赖、待写意图和清理收据。恢复时核对当前来源、用途与关闭修订。初写未决也要传播关闭，不能因恢复旧投影重新激活待办。 |
| 发现与观察 | 订阅边界、待匹配事件、复评进度、建议和反馈分别限定作用域与保留期。恢复要验证禁用的主题不因补查或迟到答复复活。发现进度不得代替失效清理确认。 |
| 可选 Connector 的授权与设备 | 源凭据密文、登录与安装代次、回调状态、设备票据、同步委托及授权修订分开保留。导出排除秘密。换号、离职、撤权和恢复旧库后，原刷新、领取与回包不得恢复使用。平台侧关闭、厂商撤销和设备端清理分别跟踪 |
| Connector 收件与来源副本 | 区分共享安装、逐租户转发、Watch 消费、窗口快照、派生摘要、过期待办与外部操作回执。恢复时核查两跳已确认位置、原映射修订、清理进度与未决效果。保留所需的最小对账证据，不从旧备份重发。按[设计 14 恢复边界](14-connectors.md#cold-recovery)逐来源验收 |
| Manager 控制与交付 | 目标、计划、等待、观察及投递记录保留各自版本与受众。停用关掉后续相应用途，保留必要的原派发、投递待核和账务事实。客户端缓存、已送达渠道和外部供应商副本分别记录可处置范围及证据。 |
| [跨计划交接](13-persistent-agent-platform.md#intent-changes)与[本人收件箱](14-a-connector-contracts.md#background) | 记录旧承诺与接管窗口、发布决定、收件箱收据及对账保留期。恢复前对齐当前承诺归属、在途许可、收件箱受理与来源失效位置，未核清时不补发。正文和个性化投影按各自授权处置。历史收据、清理状态及必要的防重记录不得用来恢复正文或已撤回的记忆。 |
| 受控审计、诊断与备份 | 审计和证据只保留必要的身份关联及状态。对已获准的导出与备份列出副本位置和授权控制。用合成敏感样本检查 stderr/stdout、指标、span、死信、审批预览、SSE、导出和旧下载链接的内容边界。 [观测分级](05-observability.md) |

**13-A 的数据边界（规格已冻结，未实现）。** [控制表与执行表](../../changes/021-persistent-agent-handoff/design.md#p0-8)可共用 MySQL 实例，分 schema、账号和连接池。Manager 记录受理、旧领取世代关闭及派发许可，Runner 保存本地执行登记、实际派发证据和结算。分别验证迁移、权限及越权拒绝，不向 Runner 增授控制表写权。候选正文与最小收据分开管理，停止正文访问后仍按原操作核对未决派发。既有生命周期收据只覆盖原数据域。

13-A 先验证本机进程重启，并用隔离旧快照验证[缺证时的关闭范围](../../changes/021-persistent-agent-handoff/spec.md#ac-mgr-024)。控制和执行记录一致仍可能漏掉撤权。须另取独立的授权、停用、主体生命周期与防重证据。未对齐前关闭受影响的新受理、派发、应用及正文读取。13-B 启用真实数据前须验证所用新域的登记、删除、撤权与恢复。13-C 再验证跨域旧快照恢复与第二租户隔离，目标故障域按[分级恢复目标](#record-agent-recovery-objectives)另验。

冷恢复验收至少覆盖旧快照仍有已停用的 Goal、已撤权的记录窗口、未送达的投递及待核派发。先保持新调度和投递关闭，使用独立当前证据核对停用修订、数据擦除、委托状态和原派发/投递水位。缺证据时保持对应工作待核或关闭新消费，按原身份保留最小可核事实。验证擦除的来源不会经补采、旧索引、重放或恢复复活，也验证仍获授权的相邻事实可正常读回。外部已送达副本的处置另按证据登记。 [设计 13 停派验收](13-persistent-agent-platform.md#record-observation-rollout) · [现行升级与恢复](#10-升级与恢复)

<a id="persistent-scope-reconciliation"></a>

### 5.2 持久任务和受限会话的跨域核对（规划）

**需要阻断的情况。** 按[13-A 持久数据边界](../../changes/021-persistent-agent-handoff/design.md#p0-8)与[受管会话隔离](../../changes/021-persistent-agent-handoff/design.md#p0-3)，存在受管数据时，不能只清点 Runtime 就宣称用户导出、封存快照、会话擦除或租户清理完整。纯规则任务、只建立了连接的用户和未绑定执行的控制记录也可能持有数据。

**首次引入相应真实数据前要能证明以下事实。**

1. 业务权威固定原租户、授权空间、操作者、成员代次、主体、用途和处置范围。业务方、Manager、Runner、Connector 及已接入的记忆或渠道分别登记持有的数据和派生依赖。没有部署某角色时，按实际数据域核实从未写入或已完成退出，不以服务当前离线代替无数据证明。
2. 导出只纳入当前可披露的部分，记录各域的快照范围、版本和缺口。撤权、删除或租户停用先封住相应的新数据使用与写入，再按原身份跟踪在途、缓存、历史、收件箱、备份及厂商侧处置。共享安装只释放命中引用，相邻用户和其他空间分别处理。没有联合证据时保持原有拒绝或未完成状态，不能跳过受管标记或借用普通域收据。
3. 清理方与消费登记、最终落库按同一范围及修订串行。已停用的旧写只能结算必要的最小事实。不能保证迟到写入已关闭时，单列待核、保持隔离并继续检查，禁止提前确认清完。任何旧库恢复先对齐最新关闭修订和未决效果，详情见[消费域失效](14-a-connector-contracts.md#isolation)。

**离线期间的派生数据。** 清点[一次性跟进](13-persistent-agent-platform.md#follow-up-timers)及其旧修订、待处理触发、[卡片动作关联](14-a-connector-contracts.md#reply-actions)、原答复决定和[近期交付视图](13-persistent-agent-platform.md#recent-deliveries)的缓存与索引。它们可能在没有任何 Session 的情况下存在。撤权时阻止旧卡片动作、旧触发及历史内容被重新使用，按原权限单独保留必要的防重和核对证据。恢复早于改约或答复的快照时先核当前计划、已消费等待及可能已发的投递，未核清前不得重新询问。

**跨域恢复的两个对照。** 恢复到[答复已提交、授权未返回](13-persistent-agent-platform.md#activation-decision)时，按原决定和激活键核对后续授权、撤销、计划版本及首次发生，不能重新消费 Wait 或重复建计划。恢复到[来源事件已转发、冲突尚未发现](14-e-feishu-watch.md#event-conflict)时，向原权威核事件当前状态、原映射和受影响消费者的失效进度。缺证时隔离相应工作，不能靠重放旧事件恢复查源或披露资格。


**验收。** 分别准备只有普通会话、同主体混合三种会话、有连接但无会话、只执行规则、受管会话已创建但 Manager 尚未绑定的样本。并发导出、撤权、写入和旧库恢复。核对各域可见范围、无遗漏登记、旧写可用正文为零、未知的外部处置不计完成及相邻主体仍可使用。现有关闭项、删除权限和完成判据保持不变。

## 6. Usage与财务保留

新usage在同一业务commit以opaque usage_id双写operational ledger与billing fact，并更新原投影/usage事件； `(session_id,turn_id,step)`唯一。billing只留tenant/accounting period/provider/model/tokens/可选cost/currency与完整性数据，不留user/session/turn/step、prompt或原始usage JSON。

cost统一9位小数规范化；priced/unpriced混合保持unknown，硬成本上限遇unknown关闭后续准入。legacy reconciliation只在owner/tombstone generation真实闭合后分配ID、核tokens/known-cost/count/root，冲突整体回滚，不静默覆盖。

0052只删除普通session operational ledger：同事务复验可信DELETE policy v2、0050/0051 seal、DB time、30天与更长政策、canonical hold、erasure/restore fence、reconciliation和独立billing。内容与匿名账单保留；每session超过10000 facts拒绝，不截断。runner/router独立gate默认0且production拒绝；每scan/reconcile/execute需fresh configured-fleet proof。

sealed 0053来源依赖的usage不能由ordinary retention、legacy匿名化或旧T3e删除；0054只在下述精确retained-source桥下允许释放。SQL current read防旧RR快照绕过receipt。0052 prior-retained-billing bridge供T3f独立核对，不重算legacy hash。

原Idempotency-Key可能含调用方个人信息，当前明文存储面仍保留；服务端HMAC迁移属于后续设计，不能在文档中当作已实现。

## 7. 父子session

创建时parent/child必须同tenant/user，parent行锁串行child create与parent DELETE。当前有任何未tombstone child时父DELETE返回 `409 session_has_children`，不静默级联；archive默认只改目标。显式subagent执行另由[根authority协议](02-subagents.md)控制，普通parentSessionId不授委托权。

最终区分subagent/fork、副本独立性和级联策略仍待明确。主体erasure覆盖该主体全部session，不因关系类型漏项；不能从未来“subagent随父删除”目标推导当前自动级联。

## 8. User/Tenant erasure与导出

user admission原子提交subject deleting/generation、request gated、audit与当时active policy。worker独立于新请求admission继续已有任务，只做drain、child-first tombstone与usage reconciliation，停在 `awaiting_purge_policy`。evaluator的 `eligible_execution_disabled`是候选，不授purge；隔离/quarantine、repair/resume按exact control generation/evidence CAS，不直接SQL改证据。

```mermaid
flowchart LR
  T1["T1/T2：tenant逻辑fence与独立operator入口"] --> A["T3a：本地credential清除"]
  A --> B["T3b：configured-fleet runtime引用/I/O"]
  B --> C["T3c：结构清单"]
  C --> D["T3d：33域计划与blocker"]
  D --> E["T3e：local usage/Blob/export与physical ACK"]
  E --> F["T3f：11域数据库投影与grave"]
  F --> G["T3g：历史Redis三域与永久marker"]
  G --> X["全域completion=false<br/>外部/KMS/telemetry/backup等独立缺口"]
```

每阶段有独立claim/lease、来源与默认关闭gate。T3c/planComplete只是清单/计划完整，physical ACK只表示精确子集，tenant公开状态仍为gated。T3b只证明已登记configured实例引用/I/O结清，不证明内存零化、未登记后台I/O或远端撤销。

T3f在Memory原子发布/MySQL RR中封pre-delete证据、永久owner-bound session grave、11域删除、ACK/receipt与terminal；失败整体回滚。grave阻止全局session ID复用，owner hash不是可脱离真实tuple独立反推的上游证明。0052/0054/telemetry sidecar与新域footprint须再按各自合同核验。

T3g只覆盖历史 `redis_leases/redis_fences/redis_streams`，owner曾位于lease hash；0066已取代普通live authority，但这些历史域/marker不因此可删。首次Lua在同slot预检后写永久无TTL marker并删除三域；无MySQL ACK时只可existing-marker-only exact replay，marker缺失不创造bits/删除状态。已有durable ACK可在startup/周期重放；gate只授权materialize和新mutation，ACK/seal/已有marker收口不能因gate关闭停滞。marker-only且未ACK后再次丢marker、MySQL与Redis一起回退不受此协议完整保护。

user export以RR snapshot复制owner白名单，生成确定性multipart NDJSON，download持durable lease并逐part校验manifest/size/hash。TTL/revocation走独立outbox。秘密、其它owner、receipt、内部authority与locator不导出；tenant export未公开，受管skill另有独立补充导出。

## 9. Blob ownership与outbox

业务层只保存opaque blob_id；manifest绑定tenant/user/session/item、purpose、generation、bytes/hash/backend。上传staging、业务原子绑定后ready；不跨item/session共享对象。source blob、工具输出水合与compaction都验owner/用途/预算。历史图片在摘要中可变文字占位，不能宣称多模态长期上下文无损。

Blob cleanup普通路径只处理stale staging；T3e另按sealed计划调度ready/staging与export exact outbox，实际completed后才physical ACK，dead-letter不算成功。filesystem cancellation fence与S3同key条件PUT tombstone阻止迟到writer复活；无条件DeleteObject仅限随机startup probe。永久marker增长、runner时钟TTL及长停机/容量仍是边界。

S3使用闭合ASBLOB02 envelope、If-None-Match create-only与If-Match CAS/强读，不依赖DeleteObject If-Match。production filesystem拒绝；S3目标须真实验证private IAM、versioning/lifecycle/Object Lock、条件PUT、强读与容量。0027 storage control/0028离线mover须sealed inventory、逐对象owner/descriptor与copy/verify/cleanup ACK；abort不复用目标key，不自动改manifest。

## 10. 升级与恢复

本文不提供“照编号在线滚动”的升级流程。发布须先关闭相关admission/gate，摘流并实际结清全部旧writer/事务，独立迁移/metadata/strict verify，仅新binary冷启并forward-fix；不删marker、不回改已发布SQL、不隐式DDL。0066还要求旧runtime全部host退休、固定binding command及同command确认，详见[schema bootstrap](../operations/schema-bootstrap.md)。

各阶段fresh fleet、claim lease、source/DB time与native settlement边界分别保留；不能用统一cached proof替代。T3e/T3f每destructive/replay需各自fresh gate；T3g新mutation固定 gate→renew→gate，existing-marker/ACK/restore按其窄权收口。最小权限runtime与migration/operator分开，SHOW_ROUTINE全局定义披露仍须部署落实。

0030 journal只发布激活后的新T1并支持永久fence replay；0031 catalog提供anchor、source binding、external never-used epoch reservation、retention/eviction。catalog不读物理backup bytes；须producer/operator独立核snapshot/provider evidence。同机bucket不证明故障域，仍含anchor的错误更晚快照不能仅靠DB内证据识别，eviction持续停服ACK不等于durable两阶段删除intent。

本地create-artifact读取真实MySQL逻辑bytes并加密，verify-artifact不是严格只读；restore-selected是显式DDL/DML空目标导入例外，先自身reserve，不先generic prepare。已用run/epoch永久不能再import；失败保留reservation与部分target，不自动DROP、清空、重导。五selected continuation见§15。旧schema原生制品跨迁移import→独立upgrade→continuation仍未验收，不因格式兼容升级该结论。

production手工R1仅支持source仍健康可核读：全writer持续停服，先source external reservation，再外部正式producer/importer物理导入，target exact prepare、replay/verify、0066真正successor同command确认及resolution。capture须inactive，不开放production本地artifact/selected guard；无可读源/无灾前预留、HA和自动灾备不在该切片内。具体合同见[初版部署](../operations/initial-production.md)。

<a id="record-agent-recovery-objectives"></a>

### 10.1 记录型平台的分级恢复目标（规划）

以下是 [1000 万日活记录用户](00-architecture.md#ten-million-recording-dau)的评审起点。RPO 衡量最多可丢失的时间范围。RTO 从故障导致受测能力中断起算，直到该能力经实际入口达到约定的正确状态和容量稳定要求。每个数据域分别验证同地区单可用区故障和原地区不可达两种条件。现行手工 R1 的健康源及停写、验真条件仍按原合同验收。 [恢复目标方法](https://docs.aws.amazon.com/wellarchitected/latest/framework/rel13-bp01.html)

| 恢复对象 | 同地区单可用区故障 | 原地区不可达的建议目标 |
| --- | --- | --- |
| 已确认的记录、更正、保存回执及对应 Outbox | RPO 0，正确保存与原键回读 RTO ≤ 5 分钟 | 推荐对已确认事实保持 RPO 0。获准的核心读回与原键状态查询 RTO ≤ 60 分钟。正式保存另计 RTO，目标待跨区保护方案实测。 |
| 已确认的计划、暂停、撤权、删除和控制回执 | RPO 0，查回和停止控制 RTO ≤ 15 分钟 | 推荐 RPO 0，核心控制 RTO ≤ 60 分钟，以当前权威能接受并持久执行控制为准。当前撤权、停用或删除水位不可证时，受影响对象关闭正文回读及后台准入。 |
| 已准入或可能派发的动作、用量、已发布与投递的最小事实 | RPO 0，原键查回及待核队列 RTO ≤ 15 分钟 | 推荐 RPO 0，原键查回和对账能力 RTO ≤ 120 分钟。外部终态依各自证据，可继续待核。 |
| 已发布报告正文及制品 | 保留原产物版本与权威存储，正文的 RPO/RTO 独立评审 | 正文的 RPO/RTO 随保护方案单独验证。正文或当前来源、受众授权不可证时关闭正文回读。 |
| 可重建的索引、未发布候选及窗口投影 | 权威状态作恢复来源，目标 ≤ 2 小时达到有效水位 | 可重建投影目标 ≤ 24 小时，恢复期按权限提供权威只读或等待。 |

零丢失的目标要求在发送确认或允许可能产生外部效果的派发前，已经在受保故障域之外持久保存所需事实。异步复制只有可量化的待复制窗口。按规划保存峰值，一分钟延迟就可能涉及约 16.7 万次保存操作。全区 RPO 0 需要另行评审并实测独立持久副本、确认延迟、失去一地后重新获得数据耐久性和控制权的条件。恢复同等耐久性和唯一写权后才能确认新的正式保存。若运行降级入口，单独记录待确认受理与正式保存时间。全局停派也单独记录，核心控制恢复要由原键收据和实际生效证明。

发布和投递收据按原键保留，包含窗口与产物修订、发布事实及可核对的投递状态。正文缺失时可按当前权限返回最小发布状态。原正文无法恢复而需重新生成时，走新的获准产物修订，恢复时以原投递状态核对已送达通知。 [设计 13 发布与通知](13-persistent-agent-platform.md#record-release-authorization)

演练用独立确认清单核对已确认记录与控制、当前安全水位及原发布、派发和投递证据。从引起中断的故障注入计时，另记检测、确认、首次成功、各能力稳定恢复及积压追平时刻。真实事故起点无法精确定位时，记录可证的中断时间区间及计算口径。覆盖失联旧主回流、权限证据滞后、外部已接收而本方丢回复、旧库复原和跨故障域回切。恢复后核对确认记录丢失、重复效果和过期权限披露，待核项仍按原身份对账。 [生命周期登记](#record-agent-data-lifecycle) · [设计 13 验收](13-persistent-agent-platform.md#acceptance)

## 11. 已确认与待确认策略

| 策略 | 当前决定 |
| --- | --- |
| 普通DELETE内容宽限期 | 30天最低floor；更长policy/hold不缩短，内容purge关闭 |
| BYOK厂商侧撤销 | 客户负责，本系统只清自身副本；[责任来源](05-credential-responsibility.md)已实现 |
| operational/billing/审计/备份期限 | 分域确认，不共享内容宽限期；NULL fail closed |
| active强删 | 先interrupt并实际结清，不合并同步外部回滚承诺 |
| parent/fork副本、级联与导出SLA | 仍待具体业务合同 |
| 法律保留/管理员恢复 | hold阻止物理purge，不恢复普通可见性；恢复权限须独立协议 |
| 生产故障域/RPO/RTO | 待实际资源与演练，不由本地MinIO/正常cold read代填 |

## 12. 验收边界与实现定位

具名主/历史/runtime/Linux VM证据与专用skip解释见[PROGRESS](../PROGRESS.md)；本页不把分段结果拼成一次本地full。Memory/MySQL、真实Redis/MinIO、冻结旧binary与migration夹具各证明实际执行范围，非生产fake不作真实provider证明，正常冷恢复不等于断电/HA。

| 合同 | 代码/验收入口 |
| --- | --- |
| 普通session/authority/usage | [Host](../../packages/core/src/session/host.ts)、[MySQL store](../../packages/store/src/mysql/store.ts)、[authority](../../packages/store/src/mysql/session-authority.ts) |
| tenant执行与来源 | [store领域](../../packages/store/src)、[内嵌workers](../../packages/core/src/lifecycle)、[历史迁移](../../packages/store/migrations) |
| telemetry capture/retained-source | [capture](../../packages/store/src/tenant-telemetry-persisted-provider-capture.ts)、[retained-source](../../packages/store/src/tenant-telemetry-retained-source.ts) |
| checkpoint/continuation/bytes | [restore codec](../../packages/store/src/tenant-telemetry-capture-restore.ts)、[artifact](../../apps/agent-runner/src/mysql-backup-artifact.ts)、[selected](../../apps/agent-runner/src/backup-selected-restore.ts)、[CLI](../../apps/agent-runner/src/backup-catalog-cli.ts) |
| 当前限制与历史失败 | [PROGRESS](../PROGRESS.md)、[历史全文](../history/2026-10-25/docs/design/04-data-lifecycle.md) |

真实managed IAM/KMS、跨故障域/联合恢复、backup-copy erasure、telemetry处置、generic purge与全域completion仍未闭环；不因该表有源码/测试入口就称通过。

## 13. 0054 retained-source本地协议

`tenant-telemetry-retained-source-v1`以独立content-free证据表绑定真实T1/T3d/T3e/T3f业务边界，不重释旧v1/0053 hash。它仅允许原active-primary epoch、0033/0053激活后creation-complete新tenant、T1前完整v2 cohort全部written/reservation/ACK/source闭合的有限路径；legacy、mixed、unknown、pending/reserved及新epoch保持拒绝。0037与全域completion不开放。

### 13.1 T1 cohort

admission/fence/audit/真实telemetry subject、完整cohort和publication同一Memory原子边界/MySQL RR提交。先锁来源再取DB time；coverage起点精确等canonical subject birth且不早于activation。cohort逐状态count/root含空集，不只挑已完成项。迟到ACK不能提升T1冻结资格，T1后不补新create；runtime_unknown/gen1不冒充NULL/gen0或managed来源。

### 13.2 T3d七源与33域

同一锁定图核inventory/job/ACK/membership/application binding/v2 source/failure receipt全部七源。目标先从实际source/owner投影，再与33域plan、旧0040/0041及独立tagged证据/receipt/terminal原子封存；旧五源codec不增加第六枚举，不伪造旧0042 receipt。缺失/孤立/未完成诚实unknown；logs/traces即使非零仍blocked_adapter_unconfigured。

### 13.3 T3e usage释放

同事务重验source/canonical/plan/policy/hold/restore/claim/DB-time lease，先写exact usage ID与source/billing的pre-entry，再DELETE operational ledger，之后封旧ACK/cutover与新aggregate。`releasedAtDbMs`为准备时间，顺序source high-water≤pre-entry≤旧ACK≤cutover；不改immutable叶凑等式。独立billing保留并核0052 prior bridge；任何晚期错误回滚全部DELETE/发布。

### 13.4 T3f canonical closure

先封pre-delete、真实grave、0039 owner leaf与canonical pre-entry，再实际DELETE，最后发布旧/新aggregate和terminal。leaf绑定failed item、连续event range、completion snapshot、usage release与claim。owner不能只验可重算SHA：须用同exact protected ref key将真实grave重新HMAC，与membership/catalog/hold/binding精确闭合。删除后还核整个tenant canonical为空、旧grave IDs不复生及billing/残余集合。

### 13.5 三态历史与零外部目标

`live`须闭合完整canonical/usage/source；`usage_released`须真实release、旧ACK/cutover与独立billing；`canonical_closed`须真实T3f/0039/grave/HMAC、新closure与tenant空集/残余证明。getter/startup/replay按私有bottom-up验证，不能Map.has/header/allowMissingSource代替。旧NULL缺证据仍unknown，新footprint不能冒legacy。

首次usage DELETE或任何新外部outbox前，33域内全部 `blob_`/`user_export_` 前缀targetCount须精确零，不只查bytes两域；非零/未知即阻断。executionReady、externalAuthorityVerified、allDomainsComplete、contentPurgeExecuted均false。SQL root聚合1MiB超限拒绝不截断；真实全图范围锁、JSON/packet、lease/死锁和N+1容量仍待staging。恢复不赋0054新epoch destructive资格。

<a id="14-00550056-active-capture-恢复的本地实现边界未发布"></a>

## 14. 0055/0056来源封存与只读历史

0055固定49类checkpoint及逐行keyed HMAC叶允许合法queued/reserved/written/blocked/legacy-unknown备份，不以前述删除资格作备份门槛。Memory语义与MySQL物理envelope不互认。加密MySQL制品v2的manifest/GCM AAD绑定checkpoint；seal前核actual pool与operator的UUID/database及导出前后零漂移。旧制品exact replay只验认证字节/历史，不重新seal，不改v1。

0031选定checkpoint与真实binding/reservation、0030 prepare和0055 sidecar原子提交。0056只提供exact-run、verify-only cold-open的冻结维护facade，不暴露普通SessionStore/prepare/primary/capture。caller selector不代替actual源关系；MySQL每次锁run与49类来源，Memory同步复核。

0030 activation与0056 history receipt同事务发布并绑定真实immutable activation event；当前head合法推进不重签历史。只读history不授新写/旧pending recovery/0054删除。0057消费者另有下面的完整授权；0056的历史通过不替后继消费者背书。

<a id="15-0057-显式新-epoch-capture-与旧-pending-恢复未发布候选"></a>

## 15. 0057显式新epoch capture与旧pending恢复

runtime active、history可读和capture可写是三种权限。首cutover在原子边界锁并复核checkpoint/49类来源、0031/0030、owner/source，另绑定new epoch/configured fleet/旧writer排空/producer ACK。旧activation/coverage/failure/checkpoint/descriptor不重签；新failure绑定真实cutover与新epoch。

ordinary runner只获自身capture gate/ref key，不获operator restore权限。维护factory要求exact run、held authenticated GCM、target/operator锁及停服ACK；operator-only不能claim/renew/reserve/create/ACK。cutover前验冻结集合，之后按完整history/cutover/current recovery链允许合法新写，不要求今日投影永久等于导入快照，也无skip-audit/allow-missing-source。

旧validated-v2 pending只由新attempt/token领取并原子发不可变permit，绑定原checkpoint叶、genesis descriptor、actual latest predecessor、reservation-at-issue和原R来源；同predecessor唯一successor。queued首次新claim可一次reserve，后继沿用原R；lease在固定ceiling内，INSERT/CAS/临COMMIT DB-time尾检任一步失败全回滚。T1/hold/owner关闭后已有reservation仅ACK-only，exact对象不存在不能create；旧epoch legacy/unknown在LIMIT前排除，不升级执行权。

五个显式命令 `replay-selected`、`verify-selected`、`activate-selected`、`activate-capture-selected`、`resolve-selected` 各有独立ACK，持续持GCM与target/operator锁，核完整外部catalog/journal sealed链与fresh head。只继续已导入exact run，不reserve/import/prepare；resolve另需catalog resolution ACK，仅actual active+capture cutover可activated，CAS前核history、CAS后读全链再原子本地收口。response-loss仅显式exact retry；不提供v2自动abort/resolution，不授普通writer。

v2领取控制锁、完整来源审计、CAS与最后lease检查保留；控制/来源反序仍可能1205/1213，整事务可重试而非吞错。原primary/inactive/v1与恢复后v2分开，不能为恢复门禁破坏日常队列。0057不赋0054 restored destructive资格，production selected/artifact限制保持。

## 16. 0058重复备份、多跳与剩余native边界

CP2/ASMYSQL3及v2 permit已实现，具名本地/CI范围包含primary→R1→新backup2→fresh never-used epoch2→五continuation、原reservation ACK、新capture及cold startup。旧180/300秒失败与获准R2单例360秒证据保留于PROGRESS，不能据本地首次通过宣称稳定提速或更改single-hop/CLI/lease预算。

CP2独立scope/domain与必需lineage capsule不改CP1固定49族/旧root/receipt/descriptor；另封27个表级family，每族含空集count/root，真实物理key及整行keyed HMAC覆盖祖先与许可。仅排除本backup自身header/叶，不整族过滤；ASMYSQL1/2字节/AAD语义不变。导出窗口审计与零漂移、恢复frontier实际immutable event/run增量均独立证明，不能凭epoch/时间高水位放过变化。

v2 permit保genesis、actual predecessor与原R授权，不reset/re签旧许可；unknown可完整备份但不获执行或0054删除资格。source须真实factory closed/frozen facade并绑定actual pool，按source实际runtime与完整catalog/journal/fresh head核验；source已fenced后不继续读/mirror它。

旧schema原生制品的显式跨迁移import→独立upgrade→continuation仍未验收；格式/历史可读不等于该链通过。必须在reserve/import前核source schema并拒绝不支持路径，不自动重导、清空部分target或隐式升级。其它域联合恢复、backup-copy erasure、真实故障域与全域completion仍未完成。

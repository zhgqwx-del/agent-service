# 调研索引

本目录保存源码阅读、前期方案摘要和协议调查，解释设计取舍的来源。各文档均为**时间点研究输入**：上游版本、路径、行号、规模、命令和风险判断只属于所记快照；旧建议及“下一步”不自动成为当前待办。实际来源和读取范围见各自头注。原始正文、失败、未核实项和来源身份保留在原路径。

## 当前事实到哪里查

| 读者任务 | 当前说明 |
|---|---|
| 理解服务边界、引擎、会话与里程碑 | [架构](../design/00-architecture.md)；精确完成度与具名验收看 [PROGRESS](../PROGRESS.md) 顶部。 |
| 写 HTTP / SDK 集成 | [HTTP 手册](../operations/http-experience.md)、[SDK](../../packages/sdk/README.md)；接口形状以 [OpenAPI](../../packages/protocol/openapi.json) 为准。 |
| 核对身份、工具与扩展权限 | [身份](../design/01-identity-and-auth.md)、[威胁模型](../design/03-threat-model.md)、[MCP](../design/06-mcp.md)、[Skills](../design/07-skills.md)、[hooks](../design/08-tool-hooks.md)、[子任务](../design/02-subagents.md)。 |
| 配置 provider 或运维已有服务 | [Gateway](../design/09-provider-gateway.md)、[运维契约](../operations/local-and-deployment.md)、[初始化](../operations/schema-bootstrap.md)、[初版目标部署](../operations/initial-production.md)。 |
| 判断数据删除、恢复和备份边界 | [数据生命周期](../design/04-data-lifecycle.md)；研究中的设想不授予执行或清理权限。 |

这些文档承接当前合同，并不表示历史建议全部采纳、缺陷全部关闭或长期目标全部完成。代码描述实际行为，正式验收只证明特定版本与范围；研究和外部项目都不能替代本项目验收。

## 快照目录

| 文档 | 时间 / 源身份 | 原始范围与阅读限制 |
|---|---|---|
| [01 前期 Harness 摘要](01-prior-harness-research-digest.md) | 摘要 2026-09-22；输入为 2026-09-14～15 的旧产品调研与 PoC。 | 四种 harness 与旧语音记录产品前提；来源为原文列出的本机历史资料，通用使用不依赖取得这些私有原件。 |
| [02 前期架构与 PoC 摘要](02-prior-architecture-and-poc-digest.md) | 2026-09-22；原 PoC 和方案身份见头注，未记录单一 commit。 | 租约、API、存储、容量假设及旧方案取舍；规模目标和行动清单是当时设想，不是当前容量或实现承诺。 |
| [03 OpenCode](03-opencode-analysis.md) | 本地 `oss-refs/opencode`，`fe3f3a4`，v1.18.32，源快照 2026-09-21。 | 内嵌性、v1/v2、工具与多租户阻碍；路径相对该上游仓库，不是本项目路径。 |
| [04 Pi 与 DeepSeek harness](04-pi-and-deepseek-harness-analysis.md) | Pi `1a584a7` / 2026-09-22；dsh `ddefc45` / 2026-09-17。 | 可内嵌 loop、provider、存储与替换接口；旧建议的存储、取消或遥测语义须重新对照当前合同。 |
| [05 OpenClaw 与 Hermes](05-openclaw-and-hermes-analysis.md) | 本地 clone：`91f0839d`、`dcf7256`，均 2026-09-22。 | local-first 个人 agent 的可复用性；未通读全部源码，也未重新拉取。 |
| [06 Codex](06-codex-analysis.md) | 本地 `oss-refs/codex`，`f4389de`，2026-09-22，浅克隆。 | 当时 app-server、协议、provider、存储和隔离的研究，不用于说明当前 Codex 产品。 |
| [07 服务端协议横向调查](07-agent-server-protocol-survey.md) | 2026-09-22；多来源，无统一 commit。 | 资源命名、事件信封、断线恢复、审批与许可证；原文 `[未核实]` 保持未核实身份。 |
| [08 Super-agent文章与原型](08-superagent-prototype-analysis.md) | 2026-10-31～11-01；用户本地HTML字节；官方原型 `6337fc8`。 | 文章理念、实验限定、源码链路/测试夹具分析及本项目适配；纠正领域视图与全部数据隔离的区别。只读静态研究，未运行上游；设计承接到[10 任务与上下文](../design/10-task-context-and-orchestration.md)，待办只看PROGRESS。 |
| [09 DeepSeek chat-demo](09-deepseek-chat-demo-analysis.md) | 2026-11-13；官方仓库 `5d5dd75`，0.1.1。 | 静态客户端、消息树/请求投影、SSE、本地存储/归档与流式展示；区分客户端done与持久完成、续写与恢复。保留router/runner，设计承接到[10 客户端投影](../design/10-task-context-and-orchestration.md#chat-client-projection)，可选待办见PROGRESS。 |
| [10 Microsoft FreeHand](10-freehand-harness-analysis.md) | 2026-12-07；FreeHand 源码 `67dfee3`，论文 arXiv v1。 | 静态研究极简模型接口、运行循环、可编辑上下文及权限边界；对照 Pi、OpenCode、DeepSeek Harness、Hermes、OpenClaw，分别记录论文评测版本与架构对照版本。 |
| [11 AgentScope Durable](11-agentscope-durable-analysis.md) | 2026-12-14，用户提供 HTML 和 AgentScope Java `v2.1.0-beta2 / 653e23a`。 | 静态核对 ReAct、Harness、持久执行和 Brain/Hands 边界，对照设计 13 的 Manager 与 Runner，提出恢复、等待和派发的候选细化。 |
| [12 Personal Agent 调研与设计评审](12-personal-agent-landscape-and-design-review.md) | 2026-12-14～15，五款产品的一手资料、技术分享、GitHub 和社区例证，仓库基线 `5c8513e`。 | 产品与技术定义，五款产品的流程、运行环境及证据边界，[工程与社区补查](12-personal-agent-landscape-and-design-review.md#follow-up-evidence)，以及记录型场景对设计 13 的参考。 |
| [13 单入口持续对话](13-long-lived-conversation-sessions.md) | 2026-12-22，Dot 官方说明、公开接口、论文和项目源码静态核对。 | 主对话、主题与执行 Session 的关系，[自动换题](13-long-lived-conversation-sessions.md#routing-decisions)、[上下文恢复](13-long-lived-conversation-sessions.md#topic-context-recovery)、App 映射和原型验收。 |
| [15 点滴多模态输入策略](15-diandi-multimodal-input-strategy.md) | 2026-12-22，七款产品的公开资料，点滴与 agent-service 静态对照。 | 比较原生图片输入和上游媒体提取，提出点滴记录、视觉问答和视频的分流方案及首轮验证。附 [SVG 架构图](assets/diandi-multimodal-input-strategy.svg)。 |
| [16 Personal Agent 的模型训练与 MaaS 选型](16-personal-agent-model-training-strategy.md) | 2026-12-22，Instinct 创始人访谈、Meta 技术披露和模型服务资料，项目基线 `d43b905`。 | 比较 MaaS、后训练、部署开放权重和自研基座，核对两家公开训练事实，并提出[训练立项门槛](16-personal-agent-model-training-strategy.md#training-decision-gates)与点滴周报对照。 |
| [17 多租户持久化个人智能体与连接器复审](17-personal-agent-connectors-review.md) | 2026-12-28，本地 `3830bbd` 加工作树、021 受控验收记录及官方协议与产品资料。 | 复核设计 13、14 的职责、依赖、设备与云端订阅。记录缺口、实施取舍和待验边界，未实测厂商互通。 |
| [18 Building always-on agents 与持续运行的个人助手](18-always-on-agents.md) | 2026-12-28，Anthropic 文章及官方文档，本地 `1cc0ca4` 加工作树。 | 按事件、时间、记忆、权限、投递对照现有执行内核、13-A 试验及设计 13、14。含[目标架构](18-always-on-agents.md#target-architecture)、[离线流程](18-always-on-agents.md#offline-flow)、复用边界和队列风险。实施看[后续待办](../PROGRESS.md#always-on-follow-up)。 |
| [42 日历提醒 · 从手机同步到本人收件箱](42-calendar-reminders-scenario-review.md) | 2026-12-29，本地 `1cc0ca4` 加工作树，静态源码对照和合成时间线。 | [离线概览](42-calendar-reminders-scenario-review.md#daily-flow)、[会前改期与交付](42-calendar-reminders-scenario-review.md#decisions)、[边界场景](42-calendar-reminders-scenario-review.md#edges)及[复用范围](42-calendar-reminders-scenario-review.md#reuse)。未进入实施规格，未实测日历接入。 |
| [dsh MCP / Skills 部分笔记](partials/dsh-mcp-skills-subsystem.md) | `ddefc45` / 2026-09-17。 | 中断任务的部分产出，仅补充 04；不是独立完成的兼容性调查。 |

<a id="runtime-tool-findings"></a>

## 普通 Runtime 工具与上下文复核 · 19～41

19～34 的原始复核于 2026-12-28（本机 PST）开展。[35～41 与补充边界](#runtime-preflight-findings)来自次日整体复核。使用本地 `main / 1cc0ca457cddeaf13751f6f73dad3ab2e5c3b3f6` 加当时工作树，含未合入的 13-A 相关改动。下表记录修复前的观察。调研 18～42 的源码链接按 `1cc0ca4` 的对应逻辑定位，未合入的试验细节按当时工作树记录。[022 v1 行号对照](../../changes/022-tool-execution-consistency/verification.md#source-lines)保留定稿时的引用。[设计 15](../design/15-tool-execution-consistency.md)与[变更 022](../../changes/022-tool-execution-consistency/change.md#freeze)已在 P0-0 阶段性收口。19～41 保留为修复前证据，不继续全面复核。下文的风险排序用于[后续修复与验收](../PROGRESS.md#tool-history-follow-up)，[设计 13、14 的待办](../PROGRESS.md#personal-agent-design-priority)留待相应功能开发时按需处理。

| 问题 | 复现层次 | 关键对照 |
| --- | --- | --- |
| [19 历史结果与 Skill 快照](19-tool-result-history-mismatch.md) | 投影、Host、新轮请求、内存 Blob | [5,000 项窗口](19-tool-result-history-mismatch.md#window-probe)中的旧结果掩盖未知。[Skill 水合](19-tool-result-history-mismatch.md#skill-blob)还可漏快照或误拒下一轮 |
| [20 动态工具的迟到回包](20-dynamic-tool-late-results.md) | Bridge、[普通及子任务路由](20-dynamic-tool-late-results.md#runner-probe) | 旧 A 被采纳，新 B 找不到等待。错误主体、任务和异号另有对照 |
| [21 插话与压缩切点](21-steer-compaction-boundary.md) | 规划、[显式和自动压缩](21-steer-compaction-boundary.md#host-compaction) | 水位推进到插话位置，A 在原始项中仍可见，摘要输入却报告未知 |
| [22 同一步重号](22-same-step-tool-call-identity.md) | Host、Pi、[合成改参](22-same-step-tool-call-identity.md#approval)与[审计](22-same-step-tool-call-identity.md#hook-conflict) | 实际执行后仍无开始标记，另有参数错配、结果合并和提交冲突 |
| [23 模型适配器的调用身份](23-provider-tool-call-identity.md) | 合成 SSE、组装后消息、实际出站请求体 | 分片可能合并，重读时两个不同 ID 也可能转换为同一个 |
| [24 插话消费顺序](24-steer-consumption-order.md) | 纯文本请求与新轮重建 | 未压缩时插话也可能提前，助手回答被合并 |
| [25 工具结果状态与截短](25-tool-result-semantics.md) | 普通模型请求、摘要和裁剪函数 | 同文成败无法区分，整体截短可拆散调用和结果 |
| [26 动态等待的建立与关闭](26-dynamic-tool-wait-lifecycle.md) | Runner 进程内审批和中断、独立 Bridge | 开始标记早于可回包时机，旧监听可清掉新等待 |
| [27 子任务工具预算](27-subagent-tool-budget.md) | 真实根与子任务、内存预算记录 | 拒绝且未派发的调用仍记效果未知，须与模型用量分开 |

<a id="runtime-boundary-findings"></a>

### 进一步复核 · 28～34

复核中即使使用合法、唯一的调用 ID，仍可触发下列异常。F1～F12 为本轮发现编号，右栏指向[设计 15 的补充验收矩阵](../design/15-tool-execution-consistency.md#additional-acceptance)。建议优先处理可能错误执行、残留授权、漏账或带入未消费输入的路径。F9、F10、F12 建议按 P1 跟踪，相关接口交付前仍须验证对应条件。

| 问题 | 复现层次 | 关键对照 | 发现与验收 |
| --- | --- | --- | --- |
| [28 工具参数与响应完整性](28-provider-tool-argument-integrity.md) | 合成 SSE、Pi、Host | 未闭合的 JSON 仍有工具执行。长度截断和缺结束标记另有不同表现 | F1 → AC-15-11 |
| [29 参数规范化](29-tool-argument-normalization.md) | SDK 校验、审批、执行、存储和后续请求 | 数字转字符串或移除可选 null 后，实际执行和重读值可不同 | F4 → AC-15-12 |
| [30 审批发布与中断](30-approval-wait-lifecycle.md) | 审批发布和提交两处暂停 | 同一 Owner 快速答复误报冲突。中断后迟到批准可影响下一轮 | F2 → AC-15-13 |
| [31 动态声明与会话许可](31-dynamic-tool-declaration-authority.md) | 同名换声明、忙时插话与协议解析 | 同名换 Schema 可沿用原许可。显式空声明也可能被忽略 | F3、F10 → AC-15-14 |
| [32 模型派发与用量](32-model-dispatch-accounting.md) | 实际请求体、内存账本及计费事实 | 准备阶段未发送却新增零用量记录。摘要成功后预算拒绝又可能漏记已知用量 | F6、F7 → AC-15-15、16 |
| [33 摘要输出与 Skill 快照](33-compaction-output-and-skill-snapshots.md) | Pi 摘要器、显式压缩与后续请求 | 截断摘要推进水位。仅在尾段的 Skill 重复注入，未消费插话还可进入系统前缀 | F7、F8、F9 → AC-15-16、17 |
| [34 子审批与根接管](34-subagent-approval-takeover.md) | Memory 租约到期和另一 Host 接管 | 子 Turn 已中断仍有 pending 审批，拒绝已提交的预留也可被封为未知 | F5 → AC-15-18 |
| [20 换号后再请求](20-dynamic-tool-late-results.md#effect-retry) | 脚本提出同参新调用 | 第二次进入动态等待，未证明外部动作重复实施 | F11 → AC-15-19 |
| [Hook 引用与 MCP 目录](../design/15-tool-execution-consistency.md#observers)及[外部 ID 限制](../design/15-tool-execution-consistency.md#provider-boundary) | 静态核对 | 引用范围与各层文本上限有差异。实际观察、授权和目录变化组合尚待验证 | F12 → AC-15-20 |

<a id="runtime-preflight-findings"></a>

### 实施前整体复核 · 35～41

2026-12-29（本机 PST），沿用前述源码与工作树。下列为前序复核的一次性观察，新增文档不代表已修复或已跑自动回归。[实施规格 022 v1](../../changes/022-tool-execution-consistency/change.md#questions) 已按 D1～D4 定稿，保留原 AC 编号，按[验收计划](../../changes/022-tool-execution-consistency/test-plan.md#cases)细分输入、裁决点、首次验证及复验。

| 研究 | 修复前可观察差异 | AC-15 尾号 |
| --- | --- | --- |
| [35 终止证据冲突](35-provider-conflicting-termination.md) | 完整工具参数不变，长度截断或过滤后再报工具结束，可由零执行变为一次 | 01、09、11、15 |
| [36 用量尾帧与原始计数](36-provider-usage-frame-integrity.md) | 仅改尾帧即可覆盖原值，原始总量矛盾也可能在归一化时消失 | 15 |
| [37 审批取消后接收插话](37-approval-cancel-steer-race.md) | 取消已返回，发布仍阻塞。显式和忙时两种插话均能进入原 Turn，下一轮读到未消费内容 | 07、13、18 |
| [38 自动压缩与启动幂等](38-auto-compaction-idempotency.md) | 主 Turn 创建前摘要失败，同键再次提交产生第二次摘要请求。成功组重放无新增 | 15、16、19 |
| [39 模型预留已建但未发](39-subagent-provider-reservation.md) | 子请求未发送也未写账，整组仍可因未知模型成本停止 | 10、15、18 |
| [40 即时错误的规范结果](40-immediate-tool-result-mismatch.md) | 唯一 ID，零执行。小上限下即时请求带原错文，持久结果和新一轮已换成超限标记 | 02、09、12 |
| [41 普通模型请求重复取用](41-provider-request-reuse.md) | 直接串行或并发两次调用同一个请求对象，模拟传输可进入两次。未证 SDK 自行重试 | 15、16 |

**另四个边界沿原研究记录。** [19 同序分页](19-tool-result-history-mismatch.md#tied-seq-window)与[21 同序切点](21-steer-compaction-boundary.md#tied-seq-cut)共用一项，规划函数已复现交叠，跨页读取待验。[34 已终止子任务遗留审批](34-subagent-approval-takeover.md#legacy-pending)、[31 旧端答复新版审批](31-dynamic-tool-declaration-authority.md#approval-version)和[20 普通收据过期与未决动作](20-dynamic-tool-late-results.md#operation-retention)来自静态合同核对，分别需要升级、跨版本与到期恢复对照。

**如何读取证据。** Node.js 24.21.0、`tsx/esm`，涉及 Pi 时使用 0.87.0。先以函数样例定位，再以一次性进程内探针复核各篇列出的路径。Host 使用内存会话存储与合成响应，部分用例在内存 fetch 处替换供应商，路由用例调用 Runner 的 `app.request`。新 Turn 重读、模拟租约到期和完全重启分别看待。相关测试链接用于定位可扩展的夹具，文档没有新增自动回归用例。

未连接真实模型、外部工具或设备，未做独立 Router/Runner 网络联调、真实 MySQL 或生产数据核验。不能从这些构造输入推断线上频率、真实审批绕过、额外计费或已存数据受损范围。

## 外部资料复查

需要更新某个外部结论时，应另记实际官方仓库 URL、commit 或读取日期及验证范围，先确认同名项目身份。原文出现的仓库名和本地 clone 路径只是历史来源记录，不能当作本轮已确认的官方链接。评审发现的历史追溯另见 [review 索引](../review/README.md)。

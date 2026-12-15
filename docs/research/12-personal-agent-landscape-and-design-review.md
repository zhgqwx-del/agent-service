# Personal Agent 调研与持久化平台设计评审

首轮资料核查于 2026-12-14，补查于 2026-12-15，仓库基线为 `main / 5c8513e2a0bf5ba5c7b57799950e04bcfcb84fd2`。首轮以产品公告、官方技术文章、帮助中心、隐私说明和系统卡为主。补查增加团队技术分享、GitHub、开发者接口和用户实例。外部产品未登录实测。架构图为综合抽象，用户实例按个案引用。 [补查结果](#follow-up-evidence) · [设计 13 进度](../PROGRESS.md#persistent-agent-follow-up)

## 结论

**Personal Agent 的产品单位是一个人交给系统的责任。** 用户交代目标、允许使用的数据和行动边界，离开以后，系统仍能在相关时间或事件发生时继续推进，把结果、依据和待决定事项交回来。用户回来时，可以纠正系统记住的信息、改变计划、暂停工作和撤回授权。

**五款案例分别展示了身份、上下文、后台工作或动作的连续性。** Muse 披露了专属安全 VM 与独立审批执行边界。Grok Bot 把多个 Bot 的记忆和运行规则与按用户共享的云电脑分开。Dots 把主动研究与已授权执行分开。Instinct 把委托、跟进和确认放在日常通信中。Cue 为 Agent 分配可对外联系的身份，账号下多个 Agent 仍可共享 Memory。各自的恢复能力与公开证据见下文案例。

**设计 13 的平台架构方向成立，个人产品合同与关键并发协议还需要收口。** 建议沿用设计 13 的三角色分工与回执、恢复、结算方案。13-A 优先冻结身份和 Manager → Runner 的派发许可，13-B 用点滴本人复盘验证跨会话连续、可管理的偏好和可解释的主动触达，13-C 再验证第二租户、资源隔离和正式交付。各项建议及验收条件见 [§5](#design-review)。

## 1. 如何定义 Personal Agent

### 1.1 产品定义与边界

经典智能体研究使用自治、交互、响应环境和目标导向的主动性描述 Agent。现代 LLM Agent 的工程文献进一步强调模型在运行中选择工具和步骤、根据观察修正行动，固定流程则由程序决定路径。本文把 **personal** 定义为持续对同一用户负责，包含稳定的主体与场景、与用途相符的个人上下文以及可由用户管理的委托。**持久化 Personal Agent** 在此基础上，要让责任、授权、等待和结果跨会话、设备与进程重启延续。这是用于产品设计与验收的工作定义。 [Wooldridge 与 Jennings](https://www.cs.ox.ac.uk/people/michael.wooldridge/pubs/ker95/ker95-html.html) · [Anthropic 对工作流与 Agent 的区分](https://www.anthropic.com/research/building-effective-agents) · [OpenAI Agent 指南](https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/) · [LangChain 持久化 Agent 分层](https://www.langchain.com/blog/building-persistent-agents)

| 用户可观察的能力 | 产品定义 | 判断实例 |
| --- | --- | --- |
| 认识谁、为谁做 | 在获准的个人或工作场景中识别同一主体，延续明确委托 | 换手机或开启新会话后，仍能找回本人已确认的目标。共享渠道只看到获准内容 |
| 接得住委托 | 受理可执行的目标或有明确结果的任务，保存范围、期限、来源和需要询问的事 | 用户说“每周总结一次”时，App 可回读真正保存的日程、时区、数据范围和交付位置 |
| 离线继续推进 | 定时、可信事件或用户补充可以推进原工作，需人处理时持久等待 | App 关闭、执行实例重启后，用户仍能看见原任务及下一步 |
| 用上下文改善结果 | 可以使用当前有效的已确认偏好或项目状态，说明依据，并接受更正 | 修改报告偏好后，新交付使用新版本，用户可以查看及停用该偏好 |
| 可控制行动 | 能在指定权限内读、分析、草拟或执行，跨受众或有较大影响的动作接受额外授权 | 用户可拒绝一次发送、暂停后续执行、撤销数据访问，并查询在途工作 |
| 可核对交付 | 结果可回读、可检查，有实际业务生效或送达证据时才报告对应状态 | “报告可看”“通知已提交”“渠道已送达”各有可核事实 |

带记忆的聊天助手可以跨会话个性化。定时工作流可以离线重复执行固定步骤。一次性任务 Agent 可以自主选工具并交付。持久化 Personal Agent 把这三类能力组合起来，提供一个面向实际用户、可恢复且可撤销的长期责任。面向团队的持久 Agent 可以复用执行基础，但共享工作区有单独的所有权、授权和受众。

### 1.2 技术定义与最低要求

技术上可以把 Personal Agent 建模为**有稳定归属的控制状态，加按需唤醒的有界执行**。其中 Harness 是组装上下文、调用模型和工具、处理观察与产物的运行逻辑。运行时负责受理、唤醒、排队、持久等待、观察和恢复。执行环境提供作用域明确的数据、工具、文件或隔离电脑。CoALA 将记忆进一步区分为当前工作、事实、经历和程序性经验，有助于梳理数据职责。以下各层用于审查产品行为和系统不变量。 [CoALA 论文](https://arxiv.org/abs/2309.02427) · [LangChain 持久化 Agent 分层](https://www.langchain.com/blog/building-persistent-agents)

```mermaid
flowchart LR
    U["用户 / App"] --> I["可信身份与委托"]
    E["时间 / 业务事件 / 人工补充"] --> C["持久控制与调度"]
    I --> C
    C <--> S[("目标、计划、任务、等待、回执")]
    C --> P["实际派发准入"]
    M[("授权来源及个人偏好")] --> P
    P --> H["有界 Harness / Runner"]
    H --> A["受控模型、工具及执行环境"]
    H --> V["验证、发布与投递"]
    V --> C
    C --> U
```

| 技术特征 | 最低要求与常见失效 |
| --- | --- |
| 身份与授权 | 区分实际用户、执行服务身份、来源数据主体、审批者和受众。渠道关联由可信身份系统维护。每次实际派发与对外披露校验当前委托、资源版本、权限和预算。授权来自可信控制面，邮件、网页或历史记忆中的文字只作为输入数据 |
| 记忆与上下文 | 历史和审计保留发生事实，任务状态保留承诺与等待，个人记忆保留获准的偏好与事实，执行上下文为本次有界投影。记忆要能查来源、版本、用途、作用域、有效期，支持更正和停用。敏感字段、已撤权来源和过期内容在检索后及实际消费前受控 |
| 感知与主动性 | 日程、事件、用户补充和受限轮询通过统一受理。事件有可信来源和稳定键，日程有时区、版本、重叠与补跑策略。先过滤、去重与合并，再决定是否需要模型。主动研究、通知本人和对外写入按各自许可处理，避免被早先通知或产物反复唤醒 |
| 状态与恢复 | 操作、任务、运行尝试和实际外部效果分别有稳定身份。等待保存在计算进程之外。至少区分观察续接、原运行结果核对、业务状态推进和同次运行检查点续跑。外部已执行但回包丢失时保留待核，依远端证据决定后续处理 |
| 执行及交付 | 模型可理解、规划、选工具和草拟。程序约束状态转移、工具范围、输出受众与成本。程序核对权威事实、产物格式和发布条件，外部动作使用独立收据。SSE 或 IM 只呈现进度，权威快照可在换设备后读回 |
| 治理与质量 | 有独立的停止与审批通道、资源和预算配额、可审查的动作轨迹、删除与恢复路径。评测覆盖业务结果、记忆过时与应当拒答、重复外部效果、错误触达和人工纠错成本。指标按任务或交付统计，模型完成率只反映运行的一部分 |

持续在线表现来自可唤醒的控制状态，空闲时可以休眠。持久状态也有不同恢复单位。重新读回会话、从业务等待发起后继 Run、从同一 Run 的检查点继续，需要分别声明。持久工作流可以存下事件历史与计时器，跨系统副作用仍要有稳定动作键与实际对账。长记忆可借用 LongMemEval 的信息提取、多会话推理、时间推理、知识更新和拒答维度，产品还须独立测试授权与删除后各读取面是否仍能消费旧内容。 [Temporal 持久执行说明](https://docs.temporal.io/durable-execution) · [LongMemEval 论文与测试](https://github.com/xiaowu0162/longmemeval)

## 2. 案例调研

### 2.1 Meta Muse

**产品与流程。** Meta 于 2026-09-08 发布 Muse。Muse 是个人 Agent 产品，Muse Spark 和后续 Muse Wonder 是模型系列。产品有主对话与支线对话、Goals、后台工作、产物和审批入口。典型流程是用户设定结果和范围，Muse 用已批准的连接器或浏览器推进。用户离线时可继续处理已安排的工作，有重要变化或需要用户决定时再反馈。Goals、Activity 和权限界面分别呈现持续承诺、动作记录与待确认事项。 [Meta 发布公告](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) · [How We Designed Muse](https://muse.ai/blog/how-we-designed-muse) · [Muse Wonder 公告](https://about.fb.com/news/2026/10/introducing-muse-wonder-models/)

**执行与授权。** Meta 披露每用户的持久 Linux Secure VM。Hatch Harness、工具和工作区在 `systemd-nspawn` 容器内，持久应用状态位于容器外的 PostgreSQL，与凭据服务分开。VM 内独立的 Sentinel 审核连接器动作与网络出口，独立安全服务审查模型输入、输出等风险。动作请求包含具体方法、范围和目的，Sentinel 按策略允许、拒绝或请求用户审批。获准后，实际凭据在受控边界代入，主 Agent 持有的是代理值。文档也披露推理、遥测的受控外部路径。 [Meta 安全架构](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)

**记忆与证据边界。** 用户可以在产品内直接编辑 `Memory.md` 等资料。删除一条消息后，由它派生的记忆可能仍然存在，需查看和处理相应记忆。Secure VM 的隔离与 Confidential VM 的机密保护对应不同承诺。Meta 的专门帮助页描述可选切换及元数据、非机密连接器等边界，具体适用范围以该页为准。公开资料没有给出目标如何落库、调度如何去重、崩溃后的动作核对协议。 [Meta 记忆与数据控制](https://www.meta.com/help/superintelligence/2225571704857152/) · [Confidential VM 帮助](https://www.meta.com/help/superintelligence/947796291517569/)

**可借鉴。** 用户能看到正在做什么、哪些动作曾经获准，以及下一步需要哪项决定。授权执行边界与模型决策分开。点滴首版可用 Runner 受控路径和业务侧权威回执实现后者，无须把通用电脑作为先决条件。

### 2.2 Grok Bot

**产品与流程。** Grok Bot 于 2026-08-11 发布，是能在后台工作的 Bot 产品。用户可给不同 Bot 分配角色，在独立或小组对话里交办，并让主 Bot 委派给专职 Bot。官方示例以往年会议报销为例。Bot 用偏好和历史工作日志补齐意图，再查邮箱的实际凭证，用连接器或电脑走流程，对相应动作进行审批，最后交付结果。Skill 保存做法，Routine 绑定一个 Bot、触发条件和输出安排。官方文档支持定时、外部应用事件、Webhook 和受限轮询，用户可查看运行历史和后续触发。 [Grok Bot 发布](https://grok.com/news/introducing-grok-bot) · [官方工作流程](https://docs.grok.com/grok-bot/how-grok-bot-works) · [Routine 触发器](https://docs.grok.com/grok-bot/routine-triggers)

**执行与状态。** 官方技术文档列出用户设备、服务端、按用户分配的 Firecracker microVM 与外部服务四个信任边界。同一用户的个人 Bots 可共享云电脑及浏览器状态，Bot 的会话、记忆、例程和连接器令牌由服务端保存。Routine 在服务端独立于客户端运行。电脑空闲可休眠，下一次工具调用时唤醒。MCP 通过受控连接器使用。凭据输入可走 Vault 等独立路径，Auto-review 判断相应动作风险，网络和连接器策略可限制实际权限。面向团队共享 Bot 的授权、审计及存储规则另有合同。 [安全概览](https://docs.grok.com/grok-bot/security) · [数据位置与保留](https://docs.grok.com/grok-bot/security/data-and-privacy) · [动作审核](https://docs.grok.com/grok-bot/security/approvals-and-auto-review)

**上下文与主动性。** 公开说明按 Bot 保存偏好、规则和有日期的工作记录，姓名、时区等少量事实可以跨 Bots 共享。Enterprise 的推理 Hook 文档进一步说明规则、共享记忆和连接能力可进入模型附件，长对话会用摘要替换较早消息。主动检查可产生建议，有适配事件时，主 Bot 可以让某些已有例程改用事件触发。公开材料没有交代领取世代、派发唯一键及对未知动作的结算协议。 [上下文流程](https://docs.grok.com/grok-bot/how-grok-bot-works) · [推理 Hook](https://docs.grok.com/grok-bot/inference-hooks) · [主动性规则](https://docs.grok.com/grok-bot/initiative)

**可借鉴。** 单独建模做法、触发规则、运行历史和结果。选择隔离单元时分别考虑 Bot 身份、记忆、浏览器状态与账户授权，避免因 UI 上创建了多个 Bot 而推断运行时隔离。

### 2.3 ChatGPT Dots

**产品与流程。** OpenAI 于 2026-09-29 发布 Dots，单个实例称为 dot。用户给 dot 持续职责、可用信息和汇报方式，经 ChatGPT 或受支持的消息渠道继续交互。dot 可以把工作分给并行后台 Agent，也能创建独立可见线程，按定时及受支持的事件推进。新任务按需接收上下文，用户可从 Activity 查看进度、产物和待确认事项，也能停止委派任务。 [OpenAI 发布和更新](https://openai.com/index/introducing-dots/) · [任务、事件与记忆](https://learn.chatgpt.com/docs/dots/tasks-and-memory) · [停止范围](https://learn.chatgpt.com/docs/dots/controls#stop-work)

**执行与安全。** 发布时披露 GPT‑6 Astra，Plus 扩展系统卡记录该阶段主要使用 GPT‑6.2 Sol。官方架构说明每个 dot 有独立的 Linux/Chrome 云环境，执行环境与协调和安全检查分离。受支持的安全登录流程暂停模型，由凭据服务向浏览器提供登录信息。企业技术文档说明云电脑可跨会话保留快照，也可把特定工作委派给 ChatGPT 或 Codex，其环境受各自权限策略约束。主动研究只读已授权连接器并保留私有笔记，其工具不能发消息、修改应用或控制电脑。用户委托的工作依其权限执行，Auto-review 在相应动作执行前核对指令、受众和动作，必要时交给用户确认。 [OpenAI 安全架构](https://openai.com/index/how-we-build-safety-security-and-privacy-into-dots/) · [Plus 扩展系统卡](https://deploymentsafety.openai.com/expanding-dots-to-chatgpt-plus/expanding-dots-to-chatgpt-plus.pdf) · [Dots 企业安全说明](https://learn.chatgpt.com/docs/enterprise/dots-security) · [用户控制](https://learn.chatgpt.com/docs/dots/controls)

**上下文与停止。** dot 使用当前对话、相关 ChatGPT 记忆和自有笔记。更改 ChatGPT 记忆设置、断开连接、暂停 dot、停止已委派任务、禁用计划及删除 dot 影响不同对象。跨渠道延续同一个 dot 的上下文，任何向不同受众披露的动作仍有独立授权。公开资料说明云快照和权限边界，没有给出调度事务、精确回放或外部副作用的故障协议。 [任务与上下文](https://learn.chatgpt.com/docs/dots/tasks-and-memory) · [数据与停止边界](https://learn.chatgpt.com/docs/enterprise/dots-security)

**可借鉴。** 将后台低风险发现与实际写入设为不同权限。任务上下文最小化，状态可追问，按钮能明确作用范围，尤其区分暂停当前工作和停止未来触发。

### 2.4 Instinct AI

**产品与流程。** 此处指 Spear Street Technology 运营的 `instinct.com`。它把短信、电话和消息 App 当作主要交互面，官网还列出 Signal、Telegram、RCS 和移动 App。用户可在同一熟悉渠道交办订改约、购物和行程。公开示例展示发现航班延误，进而提示或重排行程相关服务。可核的流程是接收请求，经连接服务、网页或电话执行，必要时向用户请求登录或支付确认，再返回结果。航班示例没有披露信号来自推送还是轮询，也没有给出具体授权适用范围。 [Instinct 产品站](https://instinct.com/) · [Instinct 服务条款](https://instinct.com/terms) · [Instinct 隐私政策](https://instinct.com/privacy-policy)

**公开的技术接点。** 隐私政策说明可利用已授权邮箱、日历、文档以及历史上下文完成任务。1Password 的一手集成文档描述需要登录时发确认链接、用户选择凭据、由 1Password 向网站填表、登录成功后继续的流程。Stripe 确认 Instinct 接入 Link，官网展示付款前与用户确认。两份集成资料只覆盖各自的凭据和付款路径。 [1Password 集成说明](https://support.1password.com/1password-instinct/) · [Stripe Link 合作说明](https://stripe.com/blog/helping-personal-agents-shop-more-intelligently-and-reliably-with-link)

**数据边界与未知。** 官网允许取消授权。12 月 1 日修订的隐私政策说明，断开 Google Workspace 后停止保留或使用该来源数据，法律要求除外。多数其他连接断开后，先前取得的数据可能保留。断开连接、删除已取副本和关闭账户须按对应状态查证。公开资料尚不足以确认主要模型、云机粒度、个人记忆的索引或写入算法、通用调度以及宕机恢复实现。 [Instinct 隐私政策](https://instinct.com/privacy-policy)

**可借鉴。** 主动性可以表现为在原入口给出有用的下一步和很短的确认。首个点滴闭环可由 App 内简短通知导向权威详情，保留原任务、确认和更正入口。

### 2.5 Manus Cue

**产品与流程。** Cue 是 Manus 旗下的独立个人 Agent App，Manus 2.0 公告从产品层确认共用底层基础设施。用户可按职责创建 Agent，各 Agent 可以有自己的邮箱、电话号码、钱包和工作电脑，也可在同一群聊中协作。典型流程是给角色一个目标、允许使用的工具及预算，Agent 使用目录中的服务或电脑推进，出现外发、付款或要求人工接管的步骤时，按配置进入相应核对。定时自动化支持从聊天提案，用户可以查回具体频率、时区及规则。 [Manus 2.0 公告](https://manus.im/blog/introducing-manus-2-0) · [Cue 产品站](https://cue.im/) · [Cue 自动化帮助](https://help.cue.im/en/articles/18457305-how-can-i-create-and-manage-scheduled-automations-in-cue) · [Cue 钱包帮助](https://help.cue.im/en/articles/18457487-how-can-i-manage-my-agent-s-wallet-and-purchases)

**记忆、作用域与环境。** Cue 帮助中心区分账号内共享的 Memory、各 Agent 自有的 Instructions、以及每 12 小时从对话上下文更新 Memory 的 Dream。用户也可以明确记录或更正。云工作电脑支持查看和人工接管，也可另授权本地 Mac。官方邮件帮助区分 Agent 自有地址与用户连接的 Gmail，权限文档要求核对具体 app、设备、动作及支付范围。Agent 的对外身份、账号记忆共享、运行环境和工具授权需要分别理解。 [Memory、Dream 和 Instructions](https://help.cue.im/en/articles/18457316-how-do-memory-dream-and-instructions-work-in-cue) · [Cue 电脑](https://help.cue.im/en/articles/18457414-how-can-i-use-my-cue-agent-s-computer-and-manage-files) · [Cue 邮件](https://help.cue.im/en/articles/18457434-how-can-i-use-my-cue-agent-s-email-and-connect-gmail) · [Cue 权限](https://help.cue.im/en/articles/18457524-how-can-i-manage-my-cue-agent-s-permissions)

**公开技术与未知。** Manus 早期工程文章披露了稳定提示前缀、可恢复的上下文压缩、文件外置大型观察和按状态约束工具选择。Manus 2.0 另外披露 Cascade Harness 按需加载专业能力。这些是 Manus 的实现参考。Cue 的应用商店页面提到受支持的事件或条件，帮助页可细证的是定时自动化。Cue 的事件投递保证、群聊调度、工作区的隔离粒度、每条执行路径的 Harness 版本以及宕机后的动作核对，都缺少相应技术披露。 [Manus 上下文工程](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus) · [Manus 2.0 公告](https://manus.im/blog/introducing-manus-2-0) · [Cue 商店页](https://apps.apple.com/us/app/cue-your-personal-ai-agent/id6808613358)

**可借鉴。** 先为一个人定义稳定的任务和权限作用域，再决定是否给 Agent 独立的通信账号和工作区。个人偏好是否能跨角色传递，要由显式的数据用途及可见性规则决定。

## 3. 横向比较

| 产品 | 交互和持续对象 | 记忆范围 | 触发及执行环境 | 控制面的优先观察点 |
| --- | --- | --- | --- | --- |
| Meta Muse | 个人目标、主对话、支线和产物 | 用户可编辑的跨对话记忆 | 定时及事件、用户级 Linux Secure VM，运行容器与安全服务分开 | 哪些目标在运行，具体授权和下一次动作是什么。 [产品设计](https://muse.ai/blog/how-we-designed-muse) · [安全架构](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse) |
| Grok Bot | 主 Bot、专职 Bot 与 Routine | Bot 独立规则和日志，少量用户事实共享 | 服务端按计划或事件唤醒，个人 Bots 共享用户云电脑 | Routine 可查、可暂停，部分可试跑。后台审批和用户在场时的审批适用不同等待期限。 [例程](https://docs.grok.com/grok-bot/skills-routines-and-automations) · [安全架构](https://docs.grok.com/grok-bot/security) · [审批失效说明](https://docs.grok.com/grok-bot/troubleshooting) |
| ChatGPT Dots | 同一 dot 的职责与委派任务 | ChatGPT 相关记忆、自有笔记、任务选取的上下文 | 定时、支持的事件及主动研究，dot 云电脑可跨会话保留快照 | 主动读与写分开，识别正在等待、正在执行及仍存在哪些独立计划。 [任务与记忆](https://learn.chatgpt.com/docs/dots/tasks-and-memory) · [安全说明](https://learn.chatgpt.com/docs/enterprise/dots-security) |
| Instinct | 本人通信渠道的生活任务 | 使用历史上下文，细粒度内部边界未披露 | 消息、电话、连接器与网页，官网演示主动跟进 | 在原渠道提出确认、跟进变化及反馈结果。 [产品站](https://instinct.com/) · [隐私政策](https://instinct.com/privacy-policy) |
| Manus Cue | 按职责配置的 Agent 及群聊 | 账号级 Memory，Agent 级 Instructions | 可回读定时规则，云电脑及授权本地电脑 | 把对外联络身份、联系人可见性、授权支付及执行设备分开。 [产品站](https://cue.im/) · [记忆帮助](https://help.cue.im/en/articles/18457316-how-do-memory-dream-and-instructions-work-in-cue) |

共性可以收敛为三项设计要求。首先，**身份、记忆、工作状态和工作区分别定义作用域**。同一个人可以在多个入口继续工作，私人内容不会因为换了入口就获得对外披露权。其次，**主动性分权限**。用户确认的例行任务、只读发现、一次性跟进和外部写入有不同资格。最后，**恢复分对象**。恢复浏览器磁盘只说明文件或登录状态可能可用，已提交的动作、待审批事项、排队任务和已送达通知仍要按各自证据处理。 [Grok 数据位置与保留](https://docs.grok.com/grok-bot/security/data-and-privacy) · [Dots 数据与停止边界](https://learn.chatgpt.com/docs/enterprise/dots-security) · [Cue 隐私帮助](https://help.cue.im/en/articles/18457535-how-does-cue-use-my-data-and-how-can-i-manage-my-privacy)

跨企业交互已有独立的公开协议参考。Poppy（Personal Agent Protocol）1.0 讨论代表个人向企业服务发起请求、会话衔接与账户授权。按 Sierra 发布说明，Muse 已启用，Instinct 和 Cue 参与协议设计。平台内部的记忆、调度或恢复仍需独立合同。点滴首版有固定的可信业务适配器，外部互操作可等明确接入需求后评估。 [Poppy 1.0 规范](https://personalagentprotocol.org/docs/1.0/spec) · [Sierra 发布说明](https://sierra.ai/blog/releasing-poppy)

## 4. 设计 13 已覆盖的能力

| 领域 | 当前状态与保留理由 |
| --- | --- |
| 当前产品底座 | Router 与 Runner 提供持久 Session、Turn、事件观察、会话写权与接管，旧客户端可按原入口使用。现有 `/resume` 用于读取快照。恢复观察、结束孤儿 Turn 与业务推进有各自语义。 [架构故障场景](../design/00-architecture.md#43-故障场景) · [Runner 会话入口](../../apps/agent-runner/src/app.ts#L1386) |
| 规划中的持久控制 | Manager 持有 Operation、Goal、Plan、Task、Schedule、Trigger、Wait 和交付。受理事务可先返回回执，业务状态无须等模型返回。Runner 保留会话写权与派发、结果、结算权威。RecordService 保留正式数据和发布的权威。 [设计 13 平台边界](../design/13-persistent-agent-platform.md#scope) · [资源与反馈](../design/13-persistent-agent-platform.md#api-and-state) |
| 规划中的主动性 | 设计已写入用户确认日程、登记事件、一次性跟进、规则优先、IANA 时区、窗口键、冷却、有限预算及私密记录用途授权。 [事件感知](../design/13-persistent-agent-platform.md#triggers) · [私密记录授权](../design/13-persistent-agent-platform.md#record-data-access) |
| 规划中的故障合同 | 已区分受理、原 Run 核对、等待唤醒、后继 Run、同 Turn 检查点。原派发不明时保持待核。验证、正式发布、渠道送达各有独立证据。首个受控候选采用共享轻池与固定无工具 Agent。 [执行与恢复](../design/13-persistent-agent-platform.md#execution-recovery) · [持久等待](../design/13-persistent-agent-platform.md#durable-wait) · [Runner 后续候选](../design/13-persistent-agent-platform.md#runner-durable-candidates) |
| 点滴产品分工 | 已确认的仅保存记录可以经 RecordService 完成，按需反馈是独立操作，长期复盘才需要 Manager。设计 13 的首个长期目标候选是本人、体重、有限周期、App 内提醒及无工具生成。单条记录与周期窗口按各自证据验收。 [日常记录](../design/13-persistent-agent-platform.md#record-intake) · [流程和既有范围](../design/13-persistent-agent-platform.md#72-点滴长期目标与第二租户) |

本仓库近期对 AgentScope Durable 的源码调研已区分观察续接、Runner 恢复和长工具交接。本轮进一步补充个人身份、偏好生命周期、主动触达的依据和产品验收。13-A 的合成无工具交接可先验证，真实来源消费依赖设计 11 适用范围的实际验收。声明共享 Runner 容量隔离时，还要按实际范围承接设计 12。 [AgentScope Durable 调研](11-agentscope-durable-analysis.md) · [设计 11](../design/11-source-context-invalidation.md#scope) · [设计 12](../design/12-light-pool-resource-admission.md#scope)

<a id="design-review"></a>

## 5. 设计 13 建议调整项

| 优先级与落点 | 已有设计 | 建议细化与验收重点 |
| --- | --- | --- |
| **13-A · 个人主体和作用域** [§1](../design/13-persistent-agent-platform.md#scope) · [§6](../design/13-persistent-agent-platform.md#6-多租户配置与身份) | 租户、实际主体、场景、个人及团队委托已有建模方向。现行 `AgentDefinition` 是版本化执行配置，Session 持有对话和运行历史 | 首版从可信的 `(tenant, user, scene)` 确定个人作用域，13-A 验证操作和执行归属、错账户拒绝及原 Session 路径兼容。13-B 的真实来源模式使用专用新 Session，目标、偏好和交付按个人作用域回读，委托、数据主体、受众分别核验。开放多个个人 Agent 时，再评估显式实例 ID。 [AgentDefinition 源码](../../packages/protocol/src/agent.ts#L27) · [会话模型](../../packages/protocol/src/session.ts#L23) |
| **13-A · 控制与实际派发串行裁决** [§5.1](../design/13-persistent-agent-platform.md#manager-scheduling) · [§9.2](../design/13-persistent-agent-platform.md#92-首份实施规格的范围) | 已要求在同一权威状态裁决许可和关闭准入，Runner 持久登记可能派发，原派发独立结算 | 冻结哪一方裁决准入、一次性许可怎样绑定和消费、状态如何回读。区分用户的暂停意图已提交、新准入已关闭、在途待核或已结清。补许可发出与暂停、换版、失权并发，以及提交和实际 I/O 之间的故障验收 |
| **13-B · 本人偏好与记忆生命周期** [§4](../design/13-persistent-agent-platform.md#triggers) · [§6.2](../design/13-persistent-agent-platform.md#record-data-access) | 已有最小上下文、用途及来源修订。文中记录侧的 `Memory` 用于业务记录的证据与派生路径 | 首发建议把个人记忆收敛为用户确认的少量 Goal/Plan 偏好，例如报告格式。明确权威、可见范围、用途、更正和停用。相同偏好更正后，旧版本不可由缓存、旧摘要或迟到任务重新采纳。若未来启用模型归纳，只产生候选，并检验删除和恢复的范围 |
| **13-B · 用户管理目标、主动性和委托** [§3](../design/13-persistent-agent-platform.md#api-and-state) · [§4](../design/13-persistent-agent-platform.md#triggers) | 已有状态里程碑、暂停、分层回读、去重、补跑和免打扰 | 本人 App 增加目标详情和控制入口，说明上次结果、下次何时和为什么运行、使用哪些记录、什么动作需要确认、最近失败及等待原因。免打扰只影响通知，暂停和撤权影响相应工作，区别在途结果。通知的因果和当前状态可回读 |
| **13-B · 完成产品纵向证据** [§7.2](../design/13-persistent-agent-platform.md#72-点滴长期目标与第二租户) · [§8](../design/13-persistent-agent-platform.md#acceptance) | 已规划本人无工具周报，并定义业务窗口修订、Wait 唤醒及发布验证 | 在真实 App 入口证明离线、换设备或新会话后仍看到原目标、原因和控制。分别测用户纠错、无意义通知、报告是否有帮助和业务交付成功。程序合同先用 FakeVendor，实际来源授权及模型质量分别验收 |
| **13-C · 隔离、容量与恢复** [§8](../design/13-persistent-agent-platform.md#acceptance) · [生命周期](../design/04-data-lifecycle.md) | 已有第二租户、共池轮转、旧备份先停消费、外部结果对账等方向 | 扩展到同一人的个人与团队场景、错账户绑定和撤权。增加新域清单，逐项核对偏好、缓存、投影、审计、导出、备份和渠道副本。实测共享 Router、MySQL、Runner 的交互与控制容量。旧库恢复后先核对授权、偏好版本、来源、派发和投递水位 |

### 5.1 13-A 冻结派发许可的先后顺序

建议规格选定一个串行化边界，裁决当前 Run、计划版本、领取世代、Runner 启动身份和稳定派发标识是否仍有资格。Manager 对计划、任务和暂停意图负责，Runner 对接收、实际派发、会话写权和原结算负责。即使部署时共用 MySQL，两个角色的权限、收据、提交时序与外部 I/O 也要逐项落在合同中。可先以稳定派发键绑定单次许可，许可和关闭准入在同一处裁决，Runner 在外部 I/O 前记录可能派发并复核现行条件。具体表、事务、接口和许可消费时点留待实施规格选择。 [Manager 调度与派发](../design/13-persistent-agent-platform.md#manager-scheduling) · [来源失效与派发结算](../design/11-source-context-invalidation.md#execution-settlement)

| 竞争或故障切点 | 13-A 最低断言 |
| --- | --- |
| 暂停、换版、关闭旧世代或已到达对应权威关口的撤权先胜 | 尚未获得实际派发准入的旧工作无法取得新许可及外发。使用 FakeVendor 请求计数核对这些旧工作零派发 |
| 发放许可先胜，暂停随后提交，Runner 在登记可能派发前后崩溃或回包丢失 | UI 能回读新准入已关闭，并显示原派发待核或结清。无权威未派发证据时沿原派发键核对，自动重派数为零 |
| Runner 已提交终态后，Manager 未应用或回包丢失 | 恢复后的合格实例按原键读回，使用原结果最多推进一次。迟到结果按当前来源与授权决定可见性，使用量按原身份结算 |
| Runner 全停，控制依赖可用 | 通过真实 Router 入口确认有界受理、回读和控制。管理回读零模型派发，旧 Session 路由按原合同响应 |
| 混版本、共享依赖故障或提交状态未知 | 协议不兼容或无法核权时拒绝新派发。入口能响应但提交结果未知时返回可核对状态，共享入口故障期间依赖恢复后按原键查回 |

现有 `POST /sessions` 尚无基于原操作键的精确创建查回，Turn 幂等记录提交之前也可能先触发预检摘要。13-A 继续以预登记 Session、固定无工具、短输入和 FakeVendor 缩小受测范围。开放自动建 Session、压缩、fallback 与副作用工具时，分别覆盖相应准入、账务和核对点。 [Session 创建入口](../../apps/agent-runner/src/app.ts#L1294) · [压缩入口](../../packages/core/src/session/host.ts#L2724) · [Turn 幂等提交](../../packages/core/src/session/host.ts#L2853) · [设计 13 故障验收](../design/13-persistent-agent-platform.md#acceptance)

### 5.2 13-B 的第一条个人产品主线

沿用点滴本人复盘候选。用户确认“按选定时区，每周回顾我自己的体重记录，只在 App 内提醒”，同时选择一种报告格式。RecordService 提供正式统计、窗口修订和发布收据。Manager 保存 Goal、计划、用户确认的格式、日程和等待。Runner 只消费本次获准的单窗口证据。第一阶段让格式或通知偏好只用于 App 呈现或触达，保持设计 11 的单来源、显式启用、固定无工具入模边界。待确有需求时，再为多个权威来源同时入模定义版本依赖及失效协议。 [点滴长期目标](../design/13-persistent-agent-platform.md#72-点滴长期目标与第二租户) · [设计 11 首版](../design/11-source-context-invalidation.md#scope)

| 场景 | 从产品入口观察的结果 |
| --- | --- |
| 确认、离线、换设备 | 提交回执显示确认计划，稍后新会话能查看同一 Goal、后续时间、触发原因和规则。原窗口有一个当前有效交付。更正产生可追溯的新修订 |
| 重复事件、错过计划和改期 | 重复信号、重启补跑、夏令时切换及改期竞争遵守窗口标识和补跑规则。旧版本不会在之后取得新派发或新通知许可 |
| 更正记录或偏好 | 更正抵达对应权威关口后，阻断旧记录新的入模、发布或授权回读。格式偏好更正后在新投影中从当前版本读取。记录权威更新尚未传到 Runtime 时，验证等待或拒绝的适用条件 |
| 暂停、静音或撤权 | 临时静音只调整触达，暂停关闭新的唤醒与派发，撤权关闭相应的取数、使用、回读或送达。各动作显示待核和已结清范围。迟到审批按当前 Wait、版本、主体、截止时间与授权裁决 |
| 生成成功、通知失败或重复 | 保留原报告及发布收据。投递按原通知键核对，需要同键重投时依远端合同。当前来源及权限有效时刷新可读原报告，Runner 新增派发数为零 |
| 错账号或共享入口 | 无法以事件、旧链接、切换账号或换会话看到读取权限之外的私人证据、偏好或待审批动作 |

个人偏好优先绑定到具体目标及场景，保存确认者、来源、版本、有效期和用途。用户改值时保留必要审计事实，本方事务提交后的新读使用当前版本，在途工作按适用规则核对。停止使用、逻辑删除、导出、备份过期以及外部副本清除分别有状态。对敏感业务数据启用自动归纳、更大范围检索或向其他角色共享，需先定义谁能写、谁能读、冲突如何处理和如何纠错。 [来源失效](../design/11-source-context-invalidation.md#scope) · [数据生命周期](../design/04-data-lifecycle.md)

### 5.3 13-C 评估通用化与运行质量

第二租户保留原设计的团队客服流程，用它验证同一套控制面能同时服务私密个人目标与共享工作区。Manager 轮转约束它提交的工作，设计 12 的准入约束 Runner 单进程占用。全链路容量通过外部入口测量，制造单租户积压，观察邻租户的普通 Session、管理查询及暂停，并用运行与结算收据验证名额按真实关闭释放。备份恢复时先保持定时与投递关闭，核对更正、撤权、目标停用和外部效果水位，证据齐全且通过适用恢复门禁后再开放工作。数据清单须能覆盖新域及缓存、审计、产物和备份，保留历史和未知状态的原身份。 [设计 13 交付切片](../design/13-persistent-agent-platform.md#acceptance) · [设计 12 资源准入](../design/12-light-pool-resource-admission.md#acceptance) · [设计 04 生命周期](../design/04-data-lifecycle.md)

| 观测 | 建议口径 |
| --- | --- |
| 业务成效 | 获得可读且通过业务校验的交付数除以应交付窗口数，按发布成功、渠道到达、用户看见分别计数。由自愿体验者判断结果是否有帮助 |
| 触达负担 | 每个用户或目标的触达数、无需处理的通知占比、误触发与静音率，关联原触发原因 |
| 记忆质量 | 用户确认的偏好能否被正确采用，更正或停用之后在实际输入和展示中是否仍使用旧值。测试没有足够依据时不使用推断 |
| 稳定性与预算 | 分开测提交回执、下一次有效进展、撤权生效、队列时间和待对账年龄，记录各目标的已预留、已结清和待核用量。按交付核算成本，以实测决定阈值 |

### 5.4 推荐的实施决策顺序

按设计 13 的阶段条件确认候选和启用范围。规格先评审 13-A 的可信主体和提交至派发的权威边界。平台受控候选通过后，用 13-B 验收一条完整的个人产品链路，再由 13-C 证明第二租户、资源隔离、生命周期和正式发行。记录型路径采用共享 Runner 轻池，通用工作流引擎、外部连接器扩展及原生 Turn 续跑按实际任务价值和能力缺口评审。 [阶段启动条件](../design/13-persistent-agent-platform.md#slice-entry-gates) · [记录型产品范围](../design/13-persistent-agent-platform.md#record-personal-agent) · [Runner 后续候选](../design/13-persistent-agent-platform.md#runner-durable-candidates)

<a id="follow-up-evidence"></a>

## 6. GitHub、工程分享与社区证据补查

核对了厂商组织、公开 SDK 或 API、第三方同名实现、分享原视频与社区中的实际使用记录。公开 SDK 和 API 只提供可检查的接口行为或客户端实现。官方技术分享可证实特定工程选择，社区测评用来发现待验证的问题。至 2026-12-15，在所查公开仓库中未发现五款产品的生产后端完整源码。以下记录按案说明实际可确认的范围。

| 产品 | 新增工程与源码证据 | 社区或实测线索及限制 |
| --- | --- | --- |
| Meta Muse | Meta 开源 Gadget SDK，用于连接设备及收发任务。固定版本的 Linux 客户端代码区分受理 ACK、流式回答、任务终态及客户端结算。Spaces 还支持用户定制持续存在的界面，连接的获准信息可在后台更新。外围代码不能确认云端持久工作流的实现。 [官方 SDK 代码](https://github.com/facebookincubator/muse-gadget-sdk/blob/5e011153dca517d7f75ac530ab868f083f38880d/linux/src/musegadget/muse_turn.py#L354) · [Spaces 发布](https://about.fb.com/news/2026/11/introducing-spaces-customize-muse-app/) | 独立作者展示 Goals 页面与定时任务卡彼此关联。Gadget SDK 有单账号 VM 暂停后重连失败报告。可以据此区分用户看到的目标、定时发生和设备可访问性。 [目标界面实测](https://metamuseai.site/muse/goals-feed-ideas/) · [SDK Issue #701](https://github.com/facebookincubator/muse-gadget-sdk/issues/701) |
| Grok Bot | Lee Robinson 的 Stanford 分享确认团队使用 Temporal，并用后台 helper 说明持久工作流和运行进度恢复。在上下文部分，讲者区分核心个人事实、带日期的工作记录和易过期的暂存笔记。公开资料未确认每次 Turn 的 workflow、Activity 或外部副作用边界，也未确认社区推测的 S3 数据布局。GitHub 的 Grok Build 面向编码工作。 [讲者原视频 16:17](https://www.youtube.com/watch?v=L1OBRtfPS34&t=977s) · [上下文 32:50](https://www.youtube.com/watch?v=L1OBRtfPS34&t=1970s) · [Grok Build 仓库](https://github.com/xai-org/grok-build) | Cursor 官方论坛的团队答复确认过一次繁忙期掉落的计划任务，该次没有补跑。可据此要求本项目明定延迟、过期与补跑语义。 [支持答复](https://forum.cursor.com/t/grok-bot-shared-computer-at-12-of-16-gb-ram-right-after-restart-platform-processes-overnight-crash-and-connectors-logged-out/174574/7) |
| ChatGPT Dots | 官方 MCP Events 公开了带过滤条件的订阅、签名事件、跨重试稳定 ID、异步受理和可能乱序的接口语义。企业资料明确云端协调和本地执行分开，无法继续的本地子任务不会自动迁移到云端。Codex 仓库公开了开发中的 Dots 客户端入口，生产 dots 调度和记忆服务端尚未披露。OpenDots 是独立实现。 [MCP Events](https://developers.openai.com/plugins/build/mcp-events) · [本地执行边界](https://learn.chatgpt.com/docs/enterprise/cloud-local-access) · [Codex 客户端提交](https://github.com/openai/codex/commit/2233acc) · [OpenDots](https://github.com/CopilotKit/OpenDots) | 社区有用户报告定时任务结果与通知预览内容不一致，原因未确认。该案例适合转成通知内容和历史证据作用域的负例。 [OpenAI 社区用户报告](https://community.openai.com/t/iphone-context-mixing-dot-on-ios-suddenly-sent-advice-i-didn-t-ask-for-includes-my-own-speculation/1416476) |
| Instinct | 创始人访谈称团队有针对执行环境与是否求确认训练的模型，并按重要性和时机决定是否主动联系用户。完整路由、存储、租约未知。GitHub 的 Open Instinct 是独立重建，其 Pi 和云桌面选型只能归于该项目。 [创始人访谈](https://www.youtube.com/watch?v=MfE0eOAo1CI&t=3131s) · [Open Instinct](https://github.com/mariagorskikh/open-instinct) | 记忆供应商 Supermemory 的自用账户黑盒观察记录了用户简介、摘要、待办等不同状态。社区既有持续收到提醒也有漏提醒或规则忘却的报告。由此可提出产品可查性和偏好纠错的验收，无法确定全局抽取周期、检索实现、沙箱寿命或所有用户的稳定性。 [黑盒观察](https://supermemory.ai/blog/reverse-engineering-instinct-memory/) · [Instinct 社区](https://www.reddit.com/r/Instinctai/comments/1y0w1gt/what_i_have_instinct_running_every_day_tips_if/) |
| Manus Cue | Manus 官方 Agents API 明确包含 Cue App 创建的 Agent。每 Agent 的 `main task` 是可续接的主对话，有独立的子任务资源可查状态并停止。帮助页还说明某些版本可唤醒处于休眠状态的电脑。公开 Manus GitHub 和 OpenManus 原型无法证实 Cue 的内部任务调度及磁盘租户隔离。 [官方 Agents API](https://open.manus.im/docs/v2/agents-overview) · [Cue 电脑排障](https://help.cue.im/en/articles/18457404-how-can-i-troubleshoot-my-cue-computer) · [Manus GitHub](https://github.com/manus-ai) · [OpenManus](https://github.com/FoundationAgents/OpenManus) | 一份早期 Mac 实测中，作者观察到多个角色共用一个可见云桌面，关客户端后仍收到结果。该样本不揭示实际路由或普遍隔离粒度。社区的使用案例可用来区分角色、交付结果和设备可用性。 [念洲早期实测](https://skyao.net/learning-personal-agent/docs/manus-cue/sources/community/2026-09-29-nianzhou-cue-first-test/) · [Cue 社区](https://www.reddit.com/r/ManusOfficial/comments/1x2txme/cue_agents_by_manus_a_lot_of_potential/) |

### 6.1 每账户 VM 的证据与设计取舍

| 产品 | 公开资料可以确认的粒度 |
| --- | --- |
| Muse | Meta 披露用户级独立的持久 Secure VM，VM 内还有单独的运行容器和安全服务。 [技术说明](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse) |
| Grok Bot | 官方披露用户级 Firecracker microVM，同一用户的个人 Bots 可共同使用。服务端处理例程与持久应用状态，云机空闲可休眠。 [安全概览](https://docs.grok.com/grok-bot/security) |
| ChatGPT Dots | 官方确认每个 dot 有隔离的 Linux/Chrome 云沙箱，企业资料确认可跨会话保留快照。公开资料没有把物理实例一一对应到账号，也未披露快照和执行编排的一一对应关系。 [Dots 安全架构](https://openai.com/index/how-we-build-safety-security-and-privacy-into-dots/) · [企业安全](https://learn.chatgpt.com/docs/enterprise/dots-security) |
| Instinct | 官网确认能用电脑完成任务，公开资料不足以确认生产环境每账户固定分配一台 VM。社区样本中出现的执行环境和记忆线索只适用于相应测试。 [官网](https://instinct.com/) · [样本观察](https://supermemory.ai/blog/reverse-engineering-instinct-memory/) |
| Cue | 官方产品声明 Agent 有自己的工作电脑，帮助页还说明可切换至获准的本地 Mac。工作电脑的产品边界无法确认生产实例是一账号一 VM，也无法确认多个 Agent 的物理隔离方式。 [Cue 产品站](https://cue.im/) · [工作电脑帮助](https://help.cue.im/en/articles/18457414-how-can-i-use-my-cue-agent-s-computer-and-manage-files) |

这些云环境解决浏览器登录、交互应用、工具与文件连续性。点滴的连续性来自用户记录、偏好、订阅和任务收据的持久性，执行对象是授权记录和有界计算。共享轻池可承担首版工作。其验收重点放在每次执行的来源和授权、相邻用户的数据隔离、队列可恢复、后台占用受限，以及无需反馈时的低成本写入。设计 13 据此明确定义了[记录型产品范围](../design/13-persistent-agent-platform.md#record-personal-agent)、[共享执行的数据控制](../design/13-persistent-agent-platform.md#record-data-access)和[最低产品验收](../design/13-persistent-agent-platform.md#record-intake-acceptance)。

### 6.2 三类能力如何落到记录服务

| 能力 | 从外部产品吸收什么 | 本项目如何实现首个可验收闭环 |
| --- | --- | --- |
| 主动性 | Muse 的目标与日程详情，Grok 的触发规则与运行历史，Dots 的只读发现和写操作分权，Instinct 的短消息和合适时机 | RecordService 事件或确认日程 → 去重与窗口修订 → 程序先判数据覆盖和变化量 → 有需要才分析 → 静默、留存发现或在 App 触达。用户能查看触发原因、控制频率和下次时间 |
| 持久化 | Grok 独立存放工作状态和电脑，Cue 能查回主对话与子任务，SDK 与故障个案提示受理、运行和送达独立 | 一份原输入可能关联多个正式事实。RecordService 写事实、修订和 Outbox。Manager 写待办、日程、等待和交付。Runner 按原执行和派发身份核对。用户换会话仍可读到原记录和目标 |
| 个性化 | Muse 可编辑记忆，Grok 的分层事实和工作日志，Dots 区分相关记忆、内部笔记和当次上下文，Cue 区分共享 Memory 和角色指令 | 写入时区分正式事实、用户确认的偏好、建议候选和一次指令。首版按本人、场景和用途读少量有效偏好，支持查看、更正、停用和遗忘；记录、派生和通知使用现行授权及版本 |

共享池的纵向验证可以采用成对场景。用同一条新记录，比较允许主动观察和已停止主动观察两种配置的结果。更正用于展示的偏好后，检查新报告的呈现采用当前设置，模型输入仍限于获准的窗口证据。把本人、代记对象及另一租户的合成数据放在相同窗口，检查是否只消费获准记录。用 FakeVendor 注入重启、更正、撤权和通知失败，观察同一逻辑窗口的权威交付和实际请求次数。主动帮助评测可参考 π-Bench 的跨会话和长期任务设计，偏好可参考 MemPABench 的工作与私人场景区分。 [π-Bench](https://arxiv.org/abs/2605.14678) · [MemPABench](https://github.com/mempabench/mempabench) · [设计 13 验收](../design/13-persistent-agent-platform.md#acceptance)

# Personal Agent 的模型训练与 MaaS 选型研究

调研于 2026-12-22。项目对照以 `main / d43b905` 及当时工作树为准。本文是技术决策参考，产品功能、模型质量和商业测算均需按对应候选独立验证。 [PROGRESS](../PROGRESS.md)

## 1. 结论

**需要模型且获准派发的任务，建议继续以第三方 MaaS 为主。** 普通仅保存记录保持零模型调用。点滴 13-B 的本人体重周报是拟验收的业务切片。用业务统计和确定性模板做基线，先确认获准的语义反馈是否带来额外价值，再定位质量差距来自取数、上下文、交付或模型行为。13-A 合成环境的 FakeVendor 验收证明程序合同，历史四次真实模型调用验证特定运行路径。当前缺少足够的真实模型质量证据来决定训练方向。 [记录受理验收](../design/13-persistent-agent-platform.md#record-intake-acceptance) · [首个周报范围](../design/13-persistent-agent-platform.md#record-window-evidence) · [PROGRESS](../PROGRESS.md)

**优先考虑训练一个高频、可验证的部件。** 当固定任务在正确证据、清晰提示和合适模型下，仍反复出现同类行为错误，或质量已达标却存在可量化的成本、尾延迟瓶颈，才值得比较 MaaS 微调和小模型。候选包括记录抽取、追问判定、记忆重排及任务路由。个人偏好、最新记录和授权状态继续保存在可更正、可撤销的数据系统中。

**Instinct 和 Meta 都披露了训练，但公开证据的层级不同。** Instinct 创始人确认有针对自身环境及决策行为训练的模型，训练配方未知。Meta 确认训练自己的基础模型，也用更强的 Muse Wonder 训练专用产品模型。两家都给出了改善执行行为和效率的理由。Meta 的 API、编码、个人产品及设备还可共享模型研究成果，这与单一应用的投入回报不同。 [Instinct 创始人访谈 52:11 起](https://www.youtube.com/watch?v=MfE0eOAo1CI&t=3131s) · [Meta 专用模型发布](https://research.meta.ai/blog/specialized-models-for-muse-and-metaai) · [Meta 2026 Q3 财报电话会第 3 页](https://s21.q4cdn.com/399680738/files/content_files/META-Q3-2026-Earnings-Call-Transcript.pdf#page=3)

## 2. 五种选择分别解决什么

| 选择 | 适用信号 | 要承担的代价或前提 |
|---|---|---|
| MaaS 原模型＋提示、检索、结构化输出、工具与编排 | 业务仍在变化，错误主要来自缺证据、接口不好用、状态不完整，或者通过换模型、缩短输入、减少调用就能解决 | 测量真实能力、接口互操作、延迟和依赖变化。先比较至少一个质量基线与一个低成本候选 |
| MaaS 托管微调 | 输入和目标行为稳定，能用高质量示例展示同类问题的正确处理方式，希望继续由厂商托管推理 | 核可训练基座、地域、接口兼容性、产物迁移、部署计费方式、最低资源承诺及退出机制。以同一未调基座做对照 |
| 自训辅助模型或适配器 | 高频步骤任务窄、可标注，通用 LLM 开销偏高，或有明显的分类、抽取、重排剩余误差 | 可先比较规则、轻量分类器、embedding 加 reranker 或开放权重模型加 LoRA。版本、回退、数据与服务都需要负责 |
| 部署开放权重模型（可直接部署，也可后训练） | 需要内网或离线推理、版本控制、交付边界或高利用率下的成本优势 | 先测未微调版本。按峰谷、吞吐、并发、缓存、故障冗余、运维与许可算总成本。推理部署可以独立决策 |
| 从头预训练通用基座 | 现有多个强基座在核心能力、模态或部署约束上持续不达标，且已验证后训练也无法补足。团队还需有足够独特、可用的语料，能持续支持算力、研究和评测，并证明预期收益能覆盖高固定投入 | 除了训练，还要承担能力评估、部署、安全、权重治理及持续更新。若只缺领域语料能力，先看现有基座的继续预训练。若只缺离线或数据位置控制，先看可内网部署的现成模型 |

模型行为、权重控制和推理托管是三个维度。自有适配器可以用第三方推理托管，现成开放权重也可以直接自托管推理。检索增强生成（RAG）向模型提供当前所需的证据，监督微调（SFT）用正确示例教模型如何稳定处理证据。 [AWS Generative AI Lens](https://docs.aws.amazon.com/wellarchitected/latest/generative-ai-lens/genops05-bp01.html) · [阿里云百炼调优](https://help.aliyun.cn/zh/model-studio/model-training-overview) · [Hugging Face LoRA 文档](https://huggingface.co/docs/peft/main/en/package_reference/lora)

按本次查阅的公开资料，百炼提供托管调优，模型、地域和训练方式各有范围。公开清单列有 `qwen3.8-27b` 的 SFT，项目曾调用的 `qwen3.8-max` 有单独推理文档，未列入查阅到的公开调优清单。百炼说明，其调优模型部署后目前只支持同业务空间的 API key 通过原生 DashScope 方式调用。项目现有百炼预设使用 OpenAI 兼容接口，因此要把推理接入、工具与结构化输出的兼容验证和部署收费算进实验成本。其他 MaaS 也需逐项查证，例如 OpenAI 官方记录其自助微调 API 与控制台于 2026-12-15 关闭，存量模型可在对应基座退役前推理。 [百炼调优清单](https://www.alibabacloud.com/help/zh/model-studio/model-training-overview) · [qwen3.8-max](https://help.aliyun.com/zh/model-studio/qwen3-8-max) · [百炼自定义模型调用](https://help.aliyun.com/zh/model-studio/my-model-center) · [本项目百炼预设](../../packages/providers/src/presets.ts) · [OpenAI 模型优化](https://developers.openai.com/api/docs/guides/model-optimization)

## 3. 如何定位训练能解决的错误

以同一批失败样本做三个诊断对照。先回放该模型实际看到的授权版本、输入和工具结果。再用人工核对过的完整证据替换检索结果，固定提示和模型，观察错误是否消失。最后固定证据和工具接口，比较优化提示、另一款 MaaS 和确定性方案。工具任务另外断言环境终态。归因按最早出现的错误记主因，可附次因。同一个失败只在主要失败分布中计一次。 [Anthropic Agent 评测](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) · [τ-bench](https://arxiv.org/abs/2406.12045) · [LongMemEval](https://arxiv.org/abs/2410.10813)

| 业务症状 | 先定位和处理 | 何时把训练列入候选 |
|---|---|---|
| 报出旧值、忘记更正、误用家属记录 | 核版本、窗口、主体及本次实际输入是否正确。把当前获准证据手工补齐，比较检索召回和回答表现。用权威业务数据及校验器裁决 | 取到了正确且充分的证据，模型仍在长对话或冲突证据里稳定选错。可分别评估记忆重排和证据使用的后训练 |
| 记录抽取填错单位、把未确认项当事实 | 明确字段、可空值、来源和确认要求，先用规则归一化、结构化输出和校验。用短碎输入、多事项、主体混合和无法判定样本测覆盖 | 正确规则和少量示例给定后，特定高频歧义仍集中出错。可用 SFT 训练候选抽取或追问决策，保留正式入账校验 |
| 工具选错、参数不对、明知失败还继续 | 核工具名与语义、可见范围、参数 schema、返回状态及工作流是否清晰。比较正确工具及正确回包的诊断回放，以业务状态判成功 | 工具和状态无歧义，高频步骤仍反复选错、遗漏必要追问或浪费调用。可用带中间状态和终态的轨迹做 SFT 或蒸馏 |
| 两次发布、撤权后发出通知、跨租户泄漏 | 修授权、版本、调度、写入幂等、发布门、投递核对和隔离。用合成数据加故障注入走实际程序路径 | 安全与正确性由执行边界强制，模型可改善建议质量、减少无意义审批，程序仍持有审批与发布裁决权 |
| 周报数字正确却难懂，语气不合适 | 先对照业务模板、固定术语、提示示例及可编辑展示偏好。做盲评，标注具体改进 | 经常出现可一致标注的表达或取舍问题时，先试 SFT。若同一上下文中确实存在稳定的优劣偏好对，再比较直接偏好优化（DPO） |
| 主动提醒太频繁、太早，或漏掉值得提醒的变化 | 先用明确用户开关、静默时段、去重和规则阈值，同时测应发和应静默。点击或回复只是一种观察信号 | 在有可用标签、程序门禁及不打扰基线之后，才评估候选时机排序。分别分析误扰、漏报和不同人群的影响 |
| 模型费高、等待久 | 拆分模型排队、首 token、生成、工具、审批等待和调度。先比较规则跳过、短上下文、缓存、低成本模型、按任务路由 | 同等质量下占比高的步骤仍拖累任务成本或 P95 时延，且业务量足以摊薄训练与服务投入，可评估小模型、路由分类器或蒸馏 |

## 4. 可测的立项与发布条件

<a id="training-decision-gates"></a>

建议以业务任务或观察窗口为单位预登记分母。按场景、难度、授权情况和新旧数据分别报告。模型运行完成、报告可发布及通知送达分别计量。应交付窗口由业务条件预先定义，候选模型的决定不能改变统计分母。另报取消、无合格数据、正确静默与未知费用的数量。 [设计 13 质量验收](../design/13-persistent-agent-platform.md#record-feedback-quality) · [Anthropic Agent 评测](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) · [τ-bench](https://arxiv.org/abs/2406.12045)

| 要判断的事 | 主要指标与口径 |
|---|---|
| 任务有没有完成 | 评测正确率为符合预期的任务数 / 全部评测任务数，含应追问、应拒答和应静默样本。实际交付成功率为成功交付数 / 应交付数。固定用例重复执行可报 `pass^k`，即 `k` 次全部成功的任务比例，同时报告单次通过率。代码及工具任务核终态 |
| 事实与记忆可否信赖 | 主体、窗口、修订、单位、数值和方向逐项正确率。分别测带授权有效证据的 Recall@k、检索成功后的引用正确率、过时证据使用率、缺证据时的正确追问或弃答率 |
| 执行与授权是否可靠 | 未授权发布、错对象、跨租户数据、重复外部效果按实际结果计。需确认却未确认与多余的确认分开统计。关键故障场景验收零违规，配合独立门禁和故障注入 |
| 主动性有没有价值 | 应触达中的召回、已触达中的有效比例、应静默却触达的比例、重复投递、按时交付率、撤销/纠正率。结果分别按记录观察、周报和用户选定提醒计算 |
| 体验与经济性 | 接收到首响应、到可用结果及到可见交付的 P50/P95，区分排队、模型、工具和人工等待。按成功交付分摊全部尝试、失败、工具、上下文、升级模型及人工返工成本，另报费用未知比例和估计区间 |

以下数值仅用于说明怎样设计训练试验。13-B 先测模板与 MaaS 的差距，并逐项核对主体、窗口、修订和统计值，再按实际基线、风险和样本规模预登记可接受的改善与退化范围。当前项目没有正式训练阈值。

1. **诊断进入实验。** 先用 20–50 个实际或可复现的失败任务建立初始评测，并补正常、低频和边界对照。连续两个独立窗口或版本复现同一失败桶，并用第 3 节对照确认其主要归因。可将“该桶占主场景失败的 30% 以上”当作优先级信号，同时看绝对频次、用户损失和可修复上限。例如 10% 的任务失败，其中 30% 来自该桶，把该桶全部修好也只增约 3 个百分点。
2. **验证收益。** 若做质量实验，可示例设端到端成功率提升至少 5 个百分点，且配对差值的 95% 置信区间下界大于 0。若做成本或时延实验，可示例设每成功任务成本降低至少 20%，或 P95 到可用结果降低至少 25%，且质量差值的单侧置信下界高于事先约定的非劣界（例如 −1 个百分点）。用历史通过率、预期差异和配对不一致率估算样本数。受测样本不足时报告区间并保留探索身份。关键隔离、审批和发布负例须独立通过，有限样本中的零事件无法估出生产风险为零。
3. **确认能维护。** 按用户、时间窗、任务模板和工具版本隔离训练、调参和最终测试集。对同一任务做配对比较，重复运行按任务聚合，避免把同一用户或同一模板的近重复轨迹算作独立样本。固定模型快照、提示和工具版本、预算、采样参数及价格口径。先做独立离线盲评，再按另行批准的预算及数据范围验证受控流量。 [Anthropic Agent 评测](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)

### 成本与数据边界

月度收益可用 `月节省 = 月合格任务数 × 每任务差额 − 候选新增月固定成本` 计算。比较每任务差额时使用同一业务分母，把失败、回退、审核、人工返工计入成本，两边同时达到预定质量和覆盖。正向的月节省用于计算 `回收期 = 一次性开发与训练投入 / 月节省`。例如月均 100 万个合格任务，每任务可节省 0.015 元，新增月固定成本 5,000 元，则月节省 10,000 元。一次性投入 60,000 元约需 6 个月回收，均为说明口径的假设。对峰值冗余、低利用率、供应商涨价、数据标注、再训练、版本迁移和故障处置做敏感性分析。项目 Gateway 的费用字段是配置价估计，未知费用与厂商账单需要独立对账。 [Gateway 的派发与用量合同](../design/09-provider-gateway.md#未派发与已派发的区分)

首批评测及可行性样本用合成记录和审查通过的示例。若需要真实轨迹，另评估训练用途的授权依据、最小化范围、到期、访问审计、供应商处理条件与数据地域。训练集、标注集、训练作业、检查点、适配器和部署版本均需登记来源及处置方式。服务推理的来源授权不足以为训练建立依据，删除业务记录也无法证明权重里的影响已被消除。点滴的健康记录、个人记忆、凭据和授权凭证都适合留在各自受控数据边界，先用合成和获准的标准化任务示范来学通用行为。 [项目数据生命周期](../design/04-data-lifecycle.md#record-agent-data-lifecycle) · [项目可观测性](../design/05-observability.md)

## 5. Instinct AI 的训练证据

此处是 Spear Street Technology 运营的 `instinct.com`。产品通过短信、电话和消息应用接受生活任务，并用电话、电脑或连接的服务执行。官网说明购物前会征求用户确认。 [Instinct 产品站](https://instinct.com/) · [Instinct 隐私政策](https://instinct.com/privacy-policy)

| 问题 | 已确认的公开信息 |
|---|---|
| 是否有自己的模型 | 2026-12-10 的 Sources 访谈，CEO Noah Shinn 明确说有 Instinct model，专门训练它适应自身环境，在决策框架中更高效地采取动作。隐私政策亦列明第三方模型供应商可能参与运营。The Information 在 2026-09-10 据两位与公司交流的人报道，当时服务主要使用开放模型。该报道属于早期媒体信息，无法绑定 12 月模型底座或运行比例。 [访谈 52:34](https://www.youtube.com/watch?v=MfE0eOAo1CI&t=3154s) · [节目日期](https://sources.news/p/instinct-noah-shinn-mobile-app-google-rcs) · [官方政策](https://instinct.com/privacy-policy) · [The Information](https://www.theinformation.com/articles/personal-ai-app-instinct-faces-compute-crunch-lead-new-funding) |
| 主要训练方向 | Shinn 在 52:34 表述的目标包括熟悉工具和执行环境、提高操作效率、与用户利益对齐，以及在规则灰区判断可采取的动作。访谈把行动前检查和主动联系时机作为产品行为讨论，减少澄清则是重复任务的效率例子。未披露针对审批、澄清或主动触达的独立训练方案。 [主模型访谈转录](https://realalpha.app/s/a-purpose-built-model-could-ease-instincts-compute-costs/) · [主动联系与行动前检查](https://www.youtube.com/watch?v=MfE0eOAo1CI&t=2680s) |
| 为什么训练 | 缩短熟悉任务的思考和探索，减少多余的澄清，加快工具执行并降低单任务推理成本。创始人举例，同一任务若能用约 200 个 thinking tokens 代替 2,000 或 20,000，成本会显著下降。访谈未给统一工作负载、分布或训练的独立贡献。主持人在节目中披露其所在的 Sound Ventures 投资了 Instinct。 [访谈 52:11 起](https://www.youtube.com/watch?v=MfE0eOAo1CI&t=3131s) · [对应转录](https://realalpha.app/s/a-purpose-built-model-could-ease-instincts-compute-costs/) · [节目摘要](https://www.soundcast.cc/shows/sources-with-alex-heath/instinct-s-noah-shinn-on-releasing-an-app-and-partnering-with-google) |
| 幻觉检测小模型 | 2026-09-23，Shinn 公开称已上线独立检测层，通过训练过的小模型识别无依据断言及推理中出现的编造，并可在下一次工具调用前干预。他提到对抗训练与持续测试、采样。披露针对检测层，未给检测率、训练配方或第三方验收。 [创始人原帖](https://x.com/noahrshinn/status/2102896837522804954) · [原帖镜像](https://twiscan.com/en/x/noahrshinn/2102896837522804954) |
| 技术细节公开到哪一层 | 可确认的主要是训练目标和规则框架。底座、是否从零预训练、是否采用 SFT/LoRA/RL/蒸馏、轨迹与数据构成、参数量、训练成本、评测及生产路由未找到可靠公开披露。当前政策允许在所述范围内评估、微调和训练，并列 Vault、Google Workspace API 数据限制和未来训练退出的安全审查例外。政策描述可用范围，无法证明某类数据实际进入了哪个模型。 [创始人访谈](https://www.youtube.com/watch?v=MfE0eOAo1CI&t=3131s) · [官方政策](https://instinct.com/privacy-policy) |

对项目的启发是把**工具熟练度、澄清成本和每任务推理开销**当作三个可独立测试的目标。Instinct 面向预订、跨应用与通话等开放环境，动作种类和用户互动成本较高。点滴首个周报是业务侧确定统计、固定无工具生成和受控 App 内交付，当前更适合验证证据约束和表达质量。 [设计 13 窗口证据](../design/13-persistent-agent-platform.md#record-window-evidence)

## 6. Meta Muse 的训练证据

**Muse 是个人 Agent 产品。** Meta 在 2026-09-08 发布 Muse，当时由 MSL 的 Muse Spark 模型驱动。Spark、Wonder 等是模型系列。从公开资料可以看到通用基座训练、针对 Agent 环境的后训练和面向产品的专用模型三个层级。 [Muse 产品发布](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) · [Meta 专用模型发布](https://research.meta.ai/blog/specialized-models-for-muse-and-metaai)

| 公开阶段 | 训练方向、方法与目的 |
|---|---|
| **Muse Spark，2026-04-08** | Meta 重做预训练架构、优化和数据整理，形成原生多模态、推理和编码能力，以强化学习扩大能力并研究效率，包括在正确性目标下对思考时间施加代价。多 Agent 并行属于推理阶段的系统策略，Meta 报告其可在相近延迟下改善部分任务的解答质量。Meta 与超过一千位医生整理健康训练数据，以提高健康问题回答的事实性与完整性。 [Spark 研究发布](https://ai.meta.com/blog/introducing-muse-spark-msl/) |
| **Spark 1.2 / Muse Code（2026-08-05）与 Spark 1.3（2026-09-02）** | 1.2 是已公开的编码 Agent 共训案例。团队在 Muse Code harness 中采样并筛选训练轨迹，同时优化目标、上下文压缩、子 Agent 和工具集。较早版本 Spark 1.1 生成更难的环境和指令模板，再给候选结果评分，扩充训练数据。1.3 在多种 harness 中训练迁移能力，官方列出的行为包括长线任务、任务切换、处理卡点、澄清和重要操作前的确认。 [Spark 1.2 技术稿](https://research.meta.ai/blog/introducing-muse-code-and-muse-spark-1-2) · [Spark 1.3 技术稿](https://research.meta.ai/blog/introducing-muse-spark-1-3) |
| **Muse Wonder / Wonder Full，2026-10-12** | 采用更大、更强的基座，延续预训练与强化学习。官方列出的能力方向包括领域应用、Active Memory（识别并主动取回与当前任务有关的跨会话证据）、Active Focus（遇阻换路、适应变化、持续推进、必要时澄清或确认）和长周期编码。Meta 把更强基座作为将后训练收益迁移到陌生任务的一种手段。 [Wonder 技术稿](https://research.meta.ai/blog/muse-wonder) |
| **Muse / Meta AI 专用版本，2026-11-06** | Meta 明确使用 Wonder 训练既有模型的专用版本并开始部署。公开行为包括识别长期与临时信息、适时使用相关上下文、在模拟现实障碍的任务中恢复、处理多项任务及接受用户中途干预。Meta 内部对照中正确使用关键上下文的比例为 76%→90%，提升 14 个百分点。Meta 另称含意外障碍的任务完成改善 67%，公告未列绝对基数。该批次的具体模型、完整数据与算法配方未公开。 [专用版本技术稿](https://research.meta.ai/blog/specialized-models-for-muse-and-metaai) |
| **Glimmer，2026-08-10，独立的开放权重案例** | 面向设备侧推理约束。预训练主要从 Muse Spark 的输出概率分布蒸馏，中期加入长上下文和更多 Agent 轨迹。后训练用人工与合成示范做 SFT，筛选高分轨迹，再让学生自主生成操作轨迹并由教师给逐 token 训练目标，同时用可验证的任务结果等信号做 RL。合成环境包括模拟邮箱、日历和文档，带工具返回和跨天状态。量化属于推理优化。该公开配方适用于 Glimmer。 [Glimmer 发布](https://research.meta.ai/blog/introducing-muse-glimmer-open-agentic-model) · [Glimmer 技术报告](https://arxiv.org/html/2610.24628v1) |
| **Ember，2026-11-09** | Meta 确认使用 Wonder Full 训练的模型，面向可重复、高频的工具调用、任务路由、抽取和长文解析。这是强模型训练低价执行模型的直接案例。 [Ember 技术稿](https://research.meta.ai/blog/muse-ember) |

Meta 同时投资强基座和便宜的产品模型。其 2026 年 Q3 财报电话会明确提出为个人 Agent 蒸馏更小、更高效的产品模型，并让前沿模型服务 Muse、API 和编码等需求。对成本结构而言，共用模型可扩大覆盖的工作量。 [Meta 2026 Q3 财报电话会第 3 页](https://s21.q4cdn.com/399680738/files/content_files/META-Q3-2026-Earnings-Call-Transcript.pdf#page=3)

用户可以直接编辑 Muse 的记忆文件。公开材料未显示 Muse 会给每位用户持续更新独立模型权重。模型提议连接器动作，独立 Sentinel 执行策略与审批。Meta 的 PSIVal 同时评估长程任务结果、用户打扰、算力和信任边界。其 37 个模拟长程场景中，Wonder Full（max）平均运行通过率 27.6%，每次约 23 美元（按 API 标价），五次均通过的场景比例为 5.4%。这些是 Meta 指定模型、harness、任务与价格口径下的测量。 [Muse 产品设计](https://muse.ai/blog/how-we-designed-muse) · [Muse 执行与审批架构](https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse) · [PSIVal](https://research.meta.ai/blog/psival)

## 7. 若以后达到条件，最小训练实验怎么做

1. **冻结一个任务和基线。** 例如把短碎体重输入生成带原文引用的候选、判断需追问哪个字段。规则提取、强 MaaS、低成本 MaaS、未调的同一基座都跑同版样本。权限、状态与可见工具由程序确定。验收同时核正式记录状态及更正成本。
2. **先 SFT，必要时再扩展。** 用获准示例展示输入状态、允许动作、正确输出或追问、工具回执及最终业务结果。工具类先构造隔离环境，覆盖正确失败、静默与应升级的例子。可用强模型生成候选，由规则、终态或人工筛选，不把成功叙述当作成功事实。托管 SFT 和开放权重 LoRA 是两条可比较路线，LoRA 训练少量适配参数。若确有可复核的成对偏好，再试 DPO。若小模型要承接高频工作，可用高质量教师样本做蒸馏并核教师、数据及产物许可。 [百炼调优方法](https://help.aliyun.cn/zh/model-studio/model-training-overview) · [Hugging Face LoRA](https://huggingface.co/docs/peft/main/en/package_reference/lora)
3. **需要交互式学习时再考虑 RL。** 前提是可以重置的环境、可机器验证的最终状态、清晰的违规约束和高质量的任务分布。奖励可综合成功、操作步骤、无效打扰及预算。外部写入保持模拟，另外审计是否为了省步骤跳过确认或过早停止。真实账务、审批、授权和交付仍由各自的权威组件执行。 [τ-bench 的终态验证](https://arxiv.org/abs/2406.12045) · [Spark 1.2 的训练环境示例](https://research.meta.ai/blog/introducing-muse-code-and-muse-spark-1-2)
4. **把候选当可替换的版本。** 记录基座、适配器、数据版本、适用输入、能力范围、评测及回退前的已知版本。可比较规则路由、按置信度或任务复杂度分流，优先在首次派发前完成选模。已派发结果未知时只核对原派发。Gateway 有限未派发 fallback 按现有合同执行。 [RouteLLM](https://arxiv.org/abs/2406.18665) · [项目 Gateway 合同](../design/09-provider-gateway.md#显式未派发-fallback-已分段定向未发布)

## 8. 本项目的验证顺序

13-A 已有本机 FakeVendor 程序验收。13-B 的实施规格仍待确认，首个周报按本人、单领域、单一业务来源、固定无工具生成和 App 内交付评审。真实业务接入以同一轮两仓受测候选的实际门禁证据为准。 [当前进度](../PROGRESS.md#persistent-agent-follow-up) · [13-B 启用条件](../design/13-persistent-agent-platform.md#slice-entry-gates)

| 次序 | 评估项目 | 决策出口 |
|---|---|---|
| 1 | 用合成记录试跑观察规则，只记录触发、等待或静默决定，模型调用和真实投递均为零。再用业务侧窗口统计、确定性模板、FakeVendor 和假渠道核对程序行为 | 用篡改数值、错误主体、旧修订、样本不足和迟到响应验证事实、发布、回读以及通知准入。 [观察启用与停派](../design/13-persistent-agent-platform.md#record-observation-rollout) |
| 2 | 获得具名模型预算后，用同一独立盲测集比较模板、质量基线 MaaS 与低价 MaaS。绑定当前获准的统计和修订，记录真实模型版本、步骤、费用与验收结果 | 判断解释相对模板的增量价值，并检查事实质量。若主要失败来自证据、统计、提示或工作流，修对应环节。达到质量、时延和成本目标后，可继续使用可替换的 MaaS |
| 3 | 若稳定的剩余误差或成本集中在一个窄任务，依[立项门槛](#training-decision-gates)选择一项与未调基座做对照 | 记忆重排、跨来源、学习型触达和开放工具须各自有业务需求和验证证据。专用模型的泛化与经济性均达标后才评审部署 |

项目已有 Runner/Pi 与 Gateway 的 provider/model、配额及用量接缝，现有局部指标用于核对基础运行。应用层评测可用低基数场景标签和受控证据保留，沿用项目对原始记录、授权与私有凭据的隔离。实际模型质量与付费实验尚未执行。新主机未持有原本机证据，原验收保持未独立复核。 [架构](../design/00-architecture.md) · [可观测性](../design/05-observability.md) · [PROGRESS](../PROGRESS.md)

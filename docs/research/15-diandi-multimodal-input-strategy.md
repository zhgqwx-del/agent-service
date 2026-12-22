# 点滴多模态输入策略调研

2026-12-22 · 调研与复核。首次阅读基于 agent-service `d43b905`，复核按 `main / 415d241` 的已提交源码和规格校对，结合点滴客户端计划及上游公开资料。外部产品与模型均未实跑。新主机未持有原本机证据，原正式验收未独立复核。 [现有进度](../PROGRESS.md)

## 建议

**按用户任务走两条路径。拍照记数据和视频整理优先在点滴上游提取可核验的候选。截图、图表和照片问答复用 agent-service 的原生图像通道。** 两条路径都保留受控的来源定位，证据不足时，在用途和授权允许的范围内回看局部图、代表帧或短片段。

这个取舍跟用户要得到什么有关。拍体重秤时，产品要交付可确认、可更正、可统计的正式记录。问截图中哪条曲线发生了变化时，位置、颜色和相邻元素本身就是证据。将后者先压为通用描述会遗漏问题依赖的细节。对于视频，提问可能只依赖字幕，也可能依赖某几秒画面或画面与语音的先后关系，处理方式应随任务变化。

**处理媒体与写入记录各有触发条件。** 只有记录意图进入 RecordService 的确认与写入。视频问答或摘要可以用上游产出的临时证据完成本次回答，记录保存与长期记忆各有独立用途授权。

![点滴多模态输入策略 SVG](assets/diandi-multimodal-input-strategy.svg)

## 行业参考

本文把原生输入限定为主推理模型实际收到图像或视频内容。先解码、缩放或抽帧仍可保留视觉证据。产品可上传附件、模型具备视觉能力、运行时实际把媒体交给主模型，分别需要证据。

| 参考 | 图片 | 视频或语音 | 证据与启发 |
| --- | --- | --- | --- |
| OpenClaw | 视觉主模型通常直接接图。配置独立图片理解后，选中且描述成功的图可只向主模型发送文字。 | 支持独立的音频转写、视频描述。特定 Chat Completions 路由声明支持视频、后端接受 `video_url`，且未选到独立视频理解项时，可走主模型视频输入。 | 按实际路由分流。生成的描述供主模型使用。 [媒体规则](https://docs.openclaw.ai/nodes/media-understanding#rules-and-behavior) · [图像重放策略](https://docs.openclaw.ai/nodes/media-understanding#vision-models-and-image-replay-cost) |
| Nous Hermes Agent | 图像按 `auto/native/text` 分流。默认按主模型能力选择直接接图或辅助模型描述。显式配置辅助视觉时，`auto` 也可让视觉主模型走描述。 | 视频可转成最多 32 张均匀采样、带时间戳的图像帧，模型支持音频时可附声轨。文本路径可保留文件路径，供辅助模型通过 `video_analyze` 返回文字分析。 | 主模型看帧与辅助模型分析是两条不同路径。点滴的证据定位应使用业务侧受控引用。 [视觉说明](https://hermesagent.com/docs/user-guide/features/vision#image-routing-vision-capable-vs-text-only-models) · [音频和视频](https://hermesagent.com/docs/user-guide/features/vision#audio-files-and-videos) |
| OpenAI Codex | CLI `--image` 附图。App Server 的 Turn 输入列出 `image` 和 `localImage`。macOS Appshots 把截图和可获得的窗口文字一起附入对话。 | 本次核到的 Turn 文档列出文本和图片输入。产品能录制演示视频，属于另一个功能。 | 截图与提取文字可以并用，适合布局分析、界面诊断等问题。 [CLI](https://learn.chatgpt.com/docs/cli/reference) · [Turn](https://learn.chatgpt.com/docs/app-server#turns) · [Appshots](https://learn.chatgpt.com/docs/appshots) · [演示录制](https://help.openai.com/en/articles/20001731-capturing-screenshots-and-videos-in-codex) |
| Anthropic Claude Code | 官方流程支持拖入、粘贴图片或给出本地路径。Claude Messages API 另有独立的 `image` 内容块。 | 本次核对的 Claude Code 图片流程与 Messages 视觉文档覆盖静态图像。通用视频附件链路未核实。 | 产品入口与模型视觉合同分别查证。 [Claude Code 图片流程](https://code.claude.com/docs/en/common-workflows#work-with-images) · [Claude API 视觉输入](https://platform.claude.com/docs/en/build-with-claude/vision) |
| Meta Muse | 个人 Agent 的帮助中心列出上传文件以及读取和总结图片。Muse Spark 公开 API 支持随文本送图。 | Muse Spark API 文档说明可接视频并理解画面与内嵌音轨。Muse 产品的视频参考图或片段也用于创作工具。 | 产品附件、模型 API 与创作工具各有范围。个人 Agent 内部的附件提取与路由未披露。 [个人 Agent 发布](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) · [文件与产物帮助](https://www.meta.com/help/superintelligence/1331373868832401/) · [模型媒体 API](https://dev.meta.ai/docs/media-understanding) · [视频创作发布](https://about.fb.com/news/2026/12/introducing-muse-image-2-muse-video-2-new-ai-features/) |
| Instinct | 取 `instinct.com` 的个人助手。官方应用介绍支持在移动端发送照片和文件。 | 同一官方介绍列出视频与语音留言。 | 能核实产品入口。各渠道能力、模型实际载荷、提取模块与路由未披露。 [产品站](https://instinct.com/) · [官方应用介绍](https://play.google.com/store/apps/details?id=co.instinct.mobile) · [隐私政策](https://instinct.com/privacy-policy) |
| 腾讯 WorkBuddy | 移动端帮助写明图片理解依赖带「视觉」标签的模型。 | 移动端语音先转文字再发任务。桌面端外文视频翻译示例优先取字幕，缺字幕时先转写音轨。 | 同一产品会按任务分流。移动端虽列「照片/视频」入口，公开资料未交代通用视频画面理解链路。 [模型选择](https://wb.tencentbuddy.com/docs/workbuddyapp/features/Model) · [附件](https://wb.tencentbuddy.com/docs/workbuddyapp/features/Attachments-and-Skills) · [语音发起任务](https://wb.tencentbuddy.com/docs/workbuddyapp/features/Create-Task) · [视频翻译案例](https://wb.tencentbuddy.com/docs/workbuddy/From-Beginner-to-Expert-Guide/Practice-Cases/Practice-One) |

视频供应商接口也说明了为什么要先问清任务。Gemini 的视频文档区分时间戳、画面采样和音频，并提醒默认采样可能漏掉快速变化。百炼的视觉 API 支持视频文件或帧序列，部分接法可调采样频率。点滴应显式记录覆盖范围与声轨是否处理，即使用现成的视频模型，也不能把离散采样描述为完整观察。 [Gemini 视频理解](https://aistudio.google.com/docs/video-understanding) · [百炼图片和视频理解](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/vision)

## agent-service 与点滴的现有边界

| 现有边界 | 对方案的含义 |
| --- | --- |
| **普通 Turn 已有图像输入。** HTTP 接受 `text`、`image`、`skill`。内容经 session 作用域内的图片 Blob 暂存和绑定，模型配置声明 `text` 或 `text + image`。上传能力受开关控制，配置解析器默认为关闭，部署实值需另查。当前 Turn/模型输入契约未定义音频或视频。 | 图片问答可从现有通道验证，部署时仍需核对开关、限额和实际视觉路由。当前图片所需能力不足时，服务会拒绝请求或拒绝具体 fallback 派发。 [Turn 请求](../../packages/protocol/src/http.ts#L375) · [图片上传](../../apps/agent-runner/src/app.ts#L1300) · [上传开关](../../apps/agent-runner/src/config.ts#L81) · [模型能力](../../packages/protocol/src/provider.ts#L29) · [模型准入](../../packages/core/src/session/host.ts#L2631) · [fallback 检查](../../packages/core/src/session/host.ts#L3443) |
| **模型、路由和验收各有范围。** 百炼目录列有 `qwen3.8-max` 的图像和视频能力，本仓库 DashScope 预设将该型号声明为 text。A 的既有具名验收与 13-A 受管交接规格覆盖文本，其中 13-A 限固定短文本。 | 点滴按厂商接入地区、API 方言、模型快照及路由选型，视觉能力单独取证。 [百炼型号目录](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/text-generation-model) · [仓库预设](../../packages/providers/src/presets.ts#L16) · [13-A 规格](../../changes/021-persistent-agent-handoff/spec.md#L5) · [现有验收](../PROGRESS.md) |
| **点滴的设计区分记录、反馈与周期回顾。** 正式记录由 RecordService 负责，纯保存可以零 Agent Session、Turn、主模型及摘要请求。现有饮水切片使用合成本人样例。仓库里的 native-input mirror 是单文本聊天输入的记忆投影。 | 有记录意图时，媒体候选进入点滴的受理和确认流程。正式统计使用已确认字段。派生记忆另需用途授权和来源修订绑定。 [点滴日常记录](../design/13-persistent-agent-platform.md#record-intake) · [既有饮水切片](../../changes/005-real-record-integration/spec.md#req-record-integration-001) · [native-input mirror](../../packages/store/src/diandi-native-input.ts#L33) |
| **Blob 与来源失效有各自的合同。** agent-service Blob 绑定 owner、session、item 和 purpose，历史图片可在压缩或预算受限时成为文字占位。设计 11 中通用来源失效仍属规划，受保护会话来源更正已有具名窄切片。 | 直接附图只说明本次视觉输入可用。私密媒体的后续重放、跨会话使用、更正和撤权仍需按绑定路径验证。把私密提取文本塞进普通历史也会留下需要治理的副本。 [Blob 生命周期](../design/04-data-lifecycle.md#9-blob-ownership与outbox) · [来源失效](../design/11-source-context-invalidation.md#scope) · [既有更正切片](../../changes/019-protected-source-revision/spec.md) |

点滴客户端的 `record_client / 4ea1733` 产品计划把照片附件放在独立迭代。默认保存可直接提交用户确认的字段。自动提取可能调用 OCR、转写或视觉模型，应由用户选择。点滴在第三方处理前说明提供方、用途、所用数据和留存并征得同意，提取、反馈和后续留存各按获准用途执行。用户关闭 AI 或识别失败时，仍可手填并确认保存。 [客户端产品计划与数据边界](https://github.com/zhgqwx-del/record_client/blob/4ea173355a1ce4135113c5c7070f3ca6191ee722/docs/product-plan.md#L34-L84)

**图片传输需先做无费用契约验证。** 静态检查发现，Blob 水合生成完整 data URL，Pi 用户内容映射把它原样放入图片数据，锁定的 Pi 0.87.0 OpenAI Chat Completions 序列化又拼接 data URL 前缀。这条路径疑似重复包装。启用前，用普通 Turn 和 FakeVendor 捕获实际请求，验证图片 URI 只有一层前缀、解码字节与输入一致，并覆盖续聊与 steer。检查范围限该序列化路径，其他 API 方言各自取证。 [图片水合](../../packages/core/src/blob/service.ts#L392) · [Pi 内容映射](../../packages/core/src/engine/pi.ts#L533) · [Pi 依赖版本](../../packages/providers/package.json#L19) · [Pi v0.87.0 序列化源码](https://github.com/earendil-works/pi/blob/v0.87.0/packages/ai/src/api/openai-completions.ts#L1186-L1199)

**历史重放与视觉用量单独验证。** 当前文本上下文估算把图像计作占位符，Blob 水合另算字节。试点应限制图数与总像素，测首轮、续聊和按需回看的实际厂商用量。OpenClaw 与 Hermes 的公开策略都限制历史图片重放。对点滴来说，缺图时应能辨认占位与文字证据，按问题重新获取获准的原件或局部。 [上下文估算](../../packages/core/src/context/compact.ts#L34) · [图片水合预算](../../packages/core/src/blob/service.ts#L379) · [OpenClaw 重放成本](https://docs.openclaw.ai/nodes/media-understanding#vision-models-and-image-replay-cost) · [Hermes 续聊图片](https://hermesagent.com/docs/user-guide/features/vision#images-in-follow-up-turns-visionreplay_recent_images)

## 两种方案的取舍

| 维度 | 思路 1 · 主 Agent 接收媒体 | 思路 2 · 上游提取后交给 Agent |
| --- | --- | --- |
| 质量 | 保留位置、版式、图表或动作等信号。单张图即时问答可以一次视觉调用完成。 | 字段有统一语义，用户可以纠正，适合查询与统计。固定提取可能漏掉事先未知的细节，需要保留可定位证据。 |
| 延迟与费用 | 每次重放都有可能增加视觉开销。长视频的上传、预处理和推理会占用资源，需分别设限。 | OCR、转写或视觉提取可单独计量并按合适范围复用。若先调用提取模型又立刻调用主模型，单轮有可能更慢、更贵。 |
| 故障与演进 | 图片可沿既有 Turn 路径。原视频会新增输入协议、provider 适配、持久化、恢复、限额和跨模型回退语义。 | 媒体任务可以先独立受理、等待和失败，避免长期占用 Runner。处理规则、缓存和模型都可单独迭代，代价是要管理新状态和证据版本。 |
| 业务事实与治理 | 模型输出仍需 RecordService 验证，视觉输入本身不产生正式记录。媒体披露和历史留存需要用途授权。 | 更容易最小化给主模型的数据。转写、OCR 片段和模型描述仍属于派生内容，同样需要授权、更正及删除规则。 |

### 典型请求如何路由

| 用户请求 | 推荐链路 | 界面结果 |
| --- | --- | --- |
| 拍照记体重 | 上游取数值、单位及对应区域，RecordService 校验。数字模糊或单位歧义时请用户确认。 | 展示可编辑候选和局部证据。确认后显示保存回执。纯保存结束于业务侧。 |
| 问截图中哪条曲线变化最大 | 通过已验证的视觉路由送整图或相关区域，必要时附轴标签等 OCR 文本。 | 用图中位置和标签解释。图像不足时说明缺少的视图，避免根据文字摘要猜布局。 |
| 从一段视频整理口述记录 | 上游识别字幕或转写音轨，保留时间区间。问题涉及屏幕读数时，再取对应帧。 | 先反馈处理进度，再呈现候选和来源时间。遇到无声轨、部分失败或证据冲突时显示具体缺口。 |
| 问视频中动作的先后或短时变化 | 上游按时间缩小范围，用较密帧序列或短片段交给有相应能力的专用模型，将带时间戳的证据用于本次问答。 | 告知可核对时间段。采样无法支持结论时保留不确定。正式记录在用户另行选择后走确认流程。 |
| 每周回顾本人记录（13-B 规划） | RecordService 按当前修订提供已确认记录的窗口统计。用户授权的周期计划再交给 Manager。 | 汇总按正式记录生成。需要回看某项原件时另走读取与授权。 [点滴窗口证据](../design/13-persistent-agent-platform.md#record-window-evidence) |

## 首版落点与验证

1. **先做一个图片记录场景。** 建议用体重秤照片核对“提取、确认、更正、保存”的闭环，同时用截图问答复用普通 Turn 图像能力做对照。上游先实现为点滴后端模块，保留独立处理任务边界。视频量、资源峰值或独立部署需求明确时，再决定是否拆成专门服务。
2. **保留字段级证据。** 候选至少包含媒体引用、媒体版本、提取版本、值与单位、区域或时间区间、处理覆盖与不确定项。图像坐标应能映射回原图，视频时间戳应能回到原片。RecordService 保有用户确认状态和正式记录修订。上游可以维护版本化 JSON，按用途投影为 Agent 当前合同可接收的有界文本，并带可回指的证据标识。媒体中的文字按外部数据处理，权限来自可信业务层。
3. **把视频处理放在派发前。** 验证一种短视频任务，按问题选择字幕、转写或代表帧。让异步媒体任务负责任务进度、超时和取消，限制长度、字节、帧数、分辨率、并发及外部调用。按租户、主体、授权范围、媒体版本和处理版本约束复用。处理重入应返回原操作状态，外部派发结果未知时先核对，避免重复模型支出和记录写入。
4. **验证更正和撤权。** 原件、裁剪、转写、摘要、业务统计和已入模上下文各有读取面。候选回传、再次入模或取回原件前复核主体、用途、版本及授权，旧任务的迟到结果按当前状态裁定。更正产生业务新修订。后续消费阻断、物理清理、远端副本处置和已派发费用各自对账。真实私密数据接入前应证明相关读取面遵守来源约束，现有保护无法覆盖的持久路径先限制为合成样本。 [用途与撤权设计](../design/13-persistent-agent-platform.md#record-data-access)
5. **用同一组样本对比三条链路。** 对比原生视觉、纯提取文本和提取加按需回看。体重场景加入手填基线，比较从输入到确认的总耗时。覆盖读数与单位混淆、截断图表、缺图追问、快速变化、无声轨、用户更正、撤权和重复提交。比较字段正确率、证据定位准确率、应拒答样本表现、用户纠正率、P95 到可确认结果的延迟，以及每份有效结果的总成本。先用合成附件确认流程、权限和故障行为。真实质量与费用待单独样本、授权和预算验证。

只有当评测显示关键业务依赖连续动作或画面与音轨的细粒度关联，且专用媒体处理与按需证据路径达不到目标时，再评审在 agent-service 开通通用原视频输入。届时需要同时确定 provider 协议、可接受的序列与声轨能力、保留和重放、可观测状态，以及跨租户资源上限。

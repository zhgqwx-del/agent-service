# 10 · Microsoft FreeHand 与模型自主的极简 Harness

> 调研于 2026-12-07。FreeHand 源码固定于 [`67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9`](https://github.com/microsoft/FreeHand/commit/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9)，该提交的包版本为 `0.1.3`。发布标签指向 `7660526`。论文使用 [arXiv v1（2026-12-01）](https://arxiv.org/abs/2612.02442v1)。其它项目的对照范围见 §5。本文依据公开论文、项目文档和关键源码静态核对形成，实验结果为作者报告。

## 1. 理念与定位

FreeHand 是 Microsoft Research 与高校合作者在 AgentOpt 系列中发布的通用 Agent Harness，同时也是采用 MIT 许可、可在本机使用的 Python 工具。作者借用 Sutton 的 *The Bitter Lesson* 来检验一个假设。随着模型更擅长自行规划、编写工具和处理长上下文，预设工作流、专用工具和自动摘要带来的帮助可能下降。FreeHand 把工作策略、执行方式和工作记忆交给模型，为每项决定提供相应的操作能力。 [官方项目页](https://microsoft.github.io/FreeHand/) · [论文 §1–3](https://arxiv.org/html/2612.02442v1) · [包信息](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/pyproject.toml#L5-L29) · [v0.1.3 预览发布](https://github.com/microsoft/FreeHand/releases/tag/v0.1.3)

| 决定 | FreeHand 给模型的接口 | 直接影响 |
| --- | --- | --- |
| 如何解决任务 | 约 200 个英文词的基础系统提示，介绍循环、工具、上下文文件、计量和如何结束 | 模型自行规划、检查和调整流程。公开版交互会话还可加项目指令、技能指引和进度提示。 |
| 如何行动、等待多久 | 一个 `bash` 工具，可为单条命令指定超时；所需脚本及命令组合由模型选择 | 模型可把多步操作合成一次命令，也须自己处理命令失败、输出和后台工作的生命周期。 |
| 下一步保留什么 | 模型可通过 Bash 编辑 `transcript.json`，运行时提供上下文及费用仪表 | 可以按任务阶段清理旧输出、整理证据或保留长日志的文件引用。上下文格式随 provider 而异。 |

“极简”主要指模型的基础接口。公开版提供终端交互、无交互执行、浏览器、Electron 桌面端及 ACP，并支持流式显示、工作区、撤销、模型选择、跟踪和 MCP。宿主负责循环、取消与用量统计。论文设计把权限、沙箱与总预算归于宿主职责，评测使用外置容器或虚拟机隔离。公开版以本地可信用户为运行边界。 [基础提示](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/prompt.md) · [交互进度配置](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/config.md#L198-L216) · [论文 §1 与附录 C](https://arxiv.org/html/2612.02442v1) · [安全模型](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/security.md)

## 2. 架构与职责

```mermaid
flowchart LR
  CLI["本地终端或无交互 CLI"] --> C["会话协调、输入和事件"]
  WEB["浏览器 / Electron"] --> HTTP["本地 HTTP / SSE"] --> C
  ACP["编辑器 ACP / stdio"] --> C
  C --> A["Python Agent 循环"]
  A <--> P["Provider 适配与模型服务"]
  A <--> T["transcript.json：模型工作上下文"]
  A --> J["本地日志、用量与会话状态"]
  A <--> B["Bash：本地工作目录与进程"]
  B --> T
  B --> M["可选 MCP CLI 与已配置服务"]
```

- **入口与会话协调。** TUI、无交互模式、Web 和 ACP 复用运行时与本地会话。Electron 桌面窗口使用同一个本地 Web 后端。Web 监听 loopback，以本地令牌和 Host/Origin 检查保护接口；SSE 用进程内事件环做短程补发，缺口时先给会话状态，历史界面从磁盘 journal 构建。CLI 和 Web 竞争同一个会话目录时，运行时以文件锁协调写入。 [桌面](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/desktop/README.md#L1-L17) · [Web 准入](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/server.py#L744-L767) · [SSE](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/server.py#L1008-L1046) · [本机会话锁](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L1572-L1587)
- **循环与 provider。** `runtime/agent.py` 负责模型请求、格式修复、调用 Bash、计量和停止。Provider 层封装 OpenAI Responses、Chat Completions、Anthropic Messages 等消息格式，另有实验性 Copilot SDK 连接；切换协议时会转换 transcript，provider 专属的内容须按对应格式处理。核心循环可以复制进任务容器，由 Harbor 适配器运行。交互包与评测适配器有各自配置。 [Provider 源码](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/providers.py) · [格式转换](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L923-L951) · [Harbor 适配配置](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/benchmarks.md)
- **会话存储。** 默认每个会话对应 `~/.freehand/sessions/<id>/` 下的目录，包含配置、`transcript.json`、`log/` 与 `.state/`。工作 transcript 是供模型使用的可变投影；journal、命令输出和请求跟踪有独立文件，摘要、改写或恢复工作上下文不会同步清除其中保留的原始内容。两个视图服务于不同读者，并共享本机账号的文件权限。 [会话布局](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/session.py#L1-L9) · [跟踪器](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/calltrace.py#L1-L44) · [界面历史读取](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/control.py#L91-L104)
- **扩展。** 会话初次输入可附上用户指令、可信项目的 `AGENTS.md`/`CLAUDE.md`、可用 skills 索引及 MCP 服务名。MCP 工具按需经 Bash 调用 FreeHand 内置 CLI 来发现和执行，工具 schema 不作为模型函数注册。ACP v1 的本地客户端还可为单个会话提供 MCP 服务。 [上下文构建](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/session.py#L1052-L1075) · [ACP 会话与 MCP](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/acp.md#L84-L130)

**无交互 CLI。** `freehand -p TASK` 接收一次任务，可在同一次运行中多次调用模型和工具。默认把过程信息写到标准错误、最终摘要写到标准输出，也可用 `--json` 输出逐行事件。执行可从新会话开始，也可续接已有会话。该入口无需打开会话界面，仍会加载已受信任的项目指令和技能。 [无交互模式](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/usage.md#L276-L303)

## 3. 一次运行怎样完成

1. **装载会话。** 加载会话设置、provider、基础提示和已有上下文；首条消息补入工作环境与获准加载的内容。交互模式可以在首次模型请求期间准备文件快照，工具执行等待快照完成。 [新会话与交互配置](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/session.py#L531-L598) · [交互请求链](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/control.py#L664-L692)
2. **调用模型、执行动作。** 每次迭代在调用前检查取消与已配置的轮数、费用条件，读取可能已更新的 transcript。模型产生工具调用时，当前实现按顺序校验参数并执行。`bash` 接收命令和供界面显示的描述，缺省超时 120 秒，单条命令可指定 1 到 86400 秒。常规完成时返回退出码与耗时，超时则终止当前命令的进程组并标明原因。输出过长时把截断结果和完整日志位置提供给模型。 [工具定义](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L273-L317) · [命令执行](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L1490-L1570) · [循环](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L1680-L1852)
3. **提交下一步的上下文。** 命令可以修改 transcript；运行时检查文件变更，接纳编辑并保留自上次写入以来新追加的结果，再写回工作上下文。如果 provider 拒绝已编辑的消息格式，运行时可恢复上一份已接受版本并反馈错误。图片也可作为 provider 支持的消息内容进入下一次推理。可选自动压缩借鉴 Pi，默认关闭；开启后由宿主按上下文余量触发摘要，并可在溢出时尝试一次压缩重试。 [读写与编辑合并](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L995-L1047) · [失败恢复](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L1714-L1741) · [压缩配置](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/config.md#L273-L304)
4. **反馈计量、结束或继续。** 仪表记录本轮上下文用量、累计输入/缓存输入/输出、已知时的估算费用与耗时。完整回复无工具调用即结束，截断的响应可推进到下一次调用。取消及 provider 安全拒绝各有停止路径。`max_turns` 按一次 run 或用户消息计算；`max_cost_usd` 检查会话累计估价，每次调用仍可能跨过该数值，会话默认未设置费用限额。 [仪表](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L1590-L1605) · [停止条件](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L1680-L1706) · [命令批和结束判定](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/runtime/agent.py#L1780-L1852) · [预算配置](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/config.md#L371-L377)

**运行边界。** 开源版 Bash 以当前 OS 用户权限执行，默认继承环境，内置工具无逐次审批与 OS 沙箱。项目信任开关管理指令和技能注入，用户配置的 `pre_bash` 可拒绝命令；文件和网络权限由外部执行环境决定。会话续接读取已保存状态，`/undo` 恢复一定范围内的工作区文件快照，网络副作用和工作区外变更仍由相应外部系统承担。文档给出了外置容器的方式，其隔离范围取决于挂载、凭据和网络配置。 [安全模型](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/security.md) · [容器边界](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/container.md#L1-L12)

## 4. 论文测到了什么

论文在 Terminal-Bench 4、Terminal-Bench Science、Agents’ Last Exam、OSWorld 2.1 和 AutomationBench 上，使用 GPT-6-astra 与 Claude Opus 5.5 各跑五项，Gemini 4 Carbon 仅跑 Terminal-Bench 4。三种模型均用高推理配置。同一基准内用相同容器或虚拟机规格、资源上限和官方验证器，报告任务得分、按统一牌价估算的模型成本与归一化净运行时间。OSWorld 的虚拟机为各方提供同样的 Shell 和显示访问，对照 Harness 也接入了官方 GUI MCP，FreeHand 使用 Bash。OpenCode、Pi、DeepSeek Harness 参与了前两种模型的 10 个设置。Hermes 与 OpenClaw 的比较限于本文的架构及功能证据。 [论文 §4 和附录 C、H](https://arxiv.org/html/2612.02442v1)

| 论文报告 | 适用范围 |
| --- | --- |
| FreeHand 在 11 个设置中均取得最高平均得分与最低平均每任务成本，相比模型各自的官方 Harness 平均高 5.1 个百分点、成本低约 49% | 这是设置均值和总体比较。42 项逐设置配对得分比较中，9 项通过全组 Holm 校正。实验用 OpenCode `1.19.0`、Pi `0.87.1`/`1.5.2`、DeepSeek Harness `0.2.2rc2`。 |
| GPT-6-astra 和 Opus 的 10 个设置中，FreeHand 平均得分为 63.2%、每任务 $3.23。Pi、DeepSeek Harness 和 OpenCode 分别为 59.3%/$4.49、57.4%/$12.76 和 56.8%/$5.16 | 每任务归一化净耗时平均为 FreeHand 31.7 分钟、OpenCode 32.0 分钟，两者总体耗时差异在该分析中未显著。净耗时扣除上游 HTTP 429/5xx 退避时间。TB-Science 的 GPT-6-astra 设置中，FreeHand 为 58.9 分钟，Codex 为 35.3 分钟。附录 H 同机同端点重跑中，对照平均相对耗时为 FreeHand 的 1.17–1.62 倍，样本为共同正常完成的 44 个任务、五个 Harness 和两个模型。 |
| 固定 FreeHand 循环的消融中，GPT-6-astra 在两组任务上的自主管理上下文配置有更低的平均成本。加回 Codex 提示和专用工具后，两组平均得分下降、成本增加 | 上下文消融同时替换了编辑机制、仪表与图片辅助，机制效果需按这组干预解释。mini-swe-agent 同样只用 Bash，仍保留既定流程、超时和历史处理。工具数量相同的方案也可有明显差异。 |
| 在 Terminal-Bench 4 的 63 个任务上，GPT-6 Sol、Claude Sonnet 5.5、DeepSeek V4.1 Flash 各自配套的 Harness 平均得分领先 FreeHand 约 5.1–6.7 个百分点 | 模型能力是选择工作流约束时的变量。论文指标覆盖任务得分、模型成本和时长，多租户隔离、人工审批、故障恢复和长期任务交付需要另外的证据。 |

论文附录 F 记录了模型实际何时动用上下文编辑。每个设置抽一轮观察，较短的 AutomationBench 只有约 0.2% 的任务编辑 transcript，较长的 Terminal-Bench Science 约有 59%–64%。OSWorld 的更高编辑率同时包括加图和清理图片。对话前缀改写可能损失部分缓存命中，收益取决于后续有多少次调用能少读这些内容，以及模型有无保留必要的约束和证据。 [论文附录 B、F](https://arxiv.org/html/2612.02442v1)

本文未执行上游评测或付费模型调用。公开 Harbor 适配器为运行时费用仪表设置了固定示例费率。交互版自动生成会话标题可单独发出一次模型请求，这次用量在会话费用统计之外。会话显示费用、论文统一牌价和厂商实际账单各有口径。 [论文表 2、图 3–5 与附录 C、E、G、H](https://arxiv.org/html/2612.02442v1) · [Harbor 仪表设置](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/docs/benchmarks.md#L15-L24) · [标题生成](https://github.com/microsoft/FreeHand/blob/67dfee3a8c7e3b4bb0359d8b9a77fc909db0c3e9/src/freehand/session.py#L785-L824)

## 5. 横向比较

功能对照以本轮可核对的上游发布为锚。OpenCode 的机制采用官方 V2 文档。

| 项目与主要使用方式 | 模型、工具与扩展 | 会话／上下文由谁管理 | 主要运行边界 |
| --- | --- | --- | --- |
| **FreeHand** `67dfee3`，本地通用/编码 Harness；TUI、无交互、Web、桌面、ACP | 短基础提示与单 Bash；skills/项目指令；MCP 经 Bash 间接调用 | 模型直接编辑工作上下文。会话保留单独日志，自动压缩可选。 | 本地用户权限；文件锁保护会话写入；OS 级隔离由外部提供。 |
| **Pi** [`v1.8.0`](https://github.com/earendil-works/pi/releases/tag/v1.8.0)，精简编码 Agent 及可嵌入 TypeScript SDK | 默认启用 `read`、`bash`、`edit`、`write`，工具集可配置。TypeScript 扩展可改工具和界面，支持 skills、MCP。提供 TUI、print、JSON 事件和 stdio RPC。 | JSONL 会话树与活分支投影；Pi 在临近窗口限制时可自动摘要，原会话条目保留。 | 本地 OS 权限及项目加载信任机制；默认无逐次工具批准与内置 OS 沙箱。 |
| **OpenCode** [`v2.4.5`](https://github.com/anomalyco/opencode/releases/tag/v2.4.5)，本地编码产品及客户端/服务端 | Build/Plan 主角色与子 Agent；读、搜、编辑、shell 等结构化工具，支持 MCP、skills、插件 | 宿主维护 session 与消息，支持阈值和保留尾部可调的自动压缩；V2 API 提供事件流。 | 应用级 `allow`/`ask`/`deny` 策略及交互审批；事件流是易失的实时通道。 |
| **DeepSeek Harness（dsh）** [`v0.2.3-alpha.4`](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.4)，CLI 及可组合 TypeScript Harness | Cordis 挂载服务；可替换 Agent/loop，工具注册与前后钩子，默认产品组合含子 Agent、MCP、Skills | append-only 会话事件与上下文投影分开，压缩和工具输出裁剪由插件完成。 | 可配置可替换的执行沙箱与升级审批；处于开发预览。 |
| **Hermes Agent** [`v0.23.6`](https://github.com/NousResearch/hermes-agent/releases/tag/v0.23.6)，可跨会话学习的个人助手；CLI、消息 Gateway、ACP、API | 默认使用 Python `AIAgent` 循环，多类结构化工具、skills、MCP、插件、子 Agent，支持 Cron 交付 | 宿主负责上下文组装与压缩，模型通过工具维护 `MEMORY.md`、`USER.md` 和 skills，按需检索 SQLite/FTS5 会话历史。 | 终端执行后端可配置，危险命令规则及人工批准由应用处理，非交互路径有相应拒绝策略。 |
| **OpenClaw** [`v2026.12.4`](https://github.com/openclaw/openclaw/releases/tag/v2026.12.4)，长期运行的个人助手 Gateway | 多渠道路由、成组工具、MCP/skills、插件、设备节点和自动化。支持内置 `openclaw`、可选 Codex app-server 与外部 ACP。 | Gateway 承担会话路由与串行。每 Agent 有工作区与会话存储，工作区记忆可配索引。 | 支持工具策略、host exec 审批和可选沙箱。部署以单个 Gateway 信任域为基本单位。 |

- **Pi 是最接近的“小核心”对照。** 两者都让模型在循环内决定下一步。Pi 给扩展作者 SDK、生命周期和结构化工具，用户以分支与摘要管理历史；FreeHand 给模型同一个 Shell 与可编辑 transcript 来组合动作和选择保留内容。这里比较的是 Pi coding agent 的默认产品配置，Pi core 可以由嵌入方提供自己的工具与上下文。 [Pi 默认工具](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/cli.md#tools) · [Pi 工作方式](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/how-pi-works.md) · [Pi 安全模型](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/security.md)
- **OpenCode 与 dsh 将更多职责做成可配置的宿主能力。** OpenCode 的角色和策略把探索、修改、委派和批准组织成编码产品；dsh 把会话、模型、工具、执行和投影做成可独立接入的服务。FreeHand 的扩展入口集中在提示内容、Bash 环境、MCP 和少数钩子，模型自己组合任务步骤。逐工具授权与审计需要结构化的能力边界，应用规则的隔离强度仍取决于实际执行层。 [OpenCode Agents](https://opencode.ai/docs/agents/) · [权限](https://opencode.ai/docs/permissions/) · [压缩](https://opencode.ai/docs/compaction/) · [V2 API](https://opencode.ai/docs/build/api) · [dsh 架构](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/docs/architecture.md) · [dsh 压缩](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/compaction/README.md) · [dsh 沙箱](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sandbox/README.md)
- **Hermes 和 OpenClaw 把跨会话活动作为产品能力。** Hermes 侧重把经历沉淀为用户事实与可复用技能，并能定时运行及回发结果。OpenClaw 侧重由常驻 Gateway 绑定渠道、身份、工作区、会话与运行时。两者都有模型可写的记忆，生命周期和使用面跨越多个任务。FreeHand 的 transcript 首先解决一次任务中的工作上下文，存盘后也能续聊。 [Hermes 架构](https://github.com/NousResearch/hermes-agent/blob/v0.23.6/website/docs/developer-guide/architecture.md) · [记忆](https://github.com/NousResearch/hermes-agent/blob/v0.23.6/website/docs/user-guide/features/memory.md) · [Cron](https://github.com/NousResearch/hermes-agent/blob/v0.23.6/website/docs/user-guide/features/cron.md) · [安全](https://github.com/NousResearch/hermes-agent/blob/v0.23.6/website/docs/user-guide/security.md) · [OpenClaw Gateway](https://github.com/openclaw/openclaw/blob/v2026.12.4/docs/concepts/architecture.md) · [运行时](https://github.com/openclaw/openclaw/blob/v2026.12.4/docs/agent-runtime-architecture.md) · [记忆](https://github.com/openclaw/openclaw/blob/v2026.12.4/docs/concepts/memory.md) · [Exec 审批](https://github.com/openclaw/openclaw/blob/v2026.12.4/docs/tools/exec-approvals.md) · [Gateway 信任模型](https://docs.openclaw.ai/gateway/security)

**多个项目允许模型编写脚本来组合动作。** FreeHand 通过 Bash 使用 OS 工具和任务临时脚本。Pi 的可选 Codemode 在 QuickJS 中调用注册工具。OpenCode V2 的 `execute` 可以组合工具目录，也提供 HTTP `fetch`，嵌套工具调用继续执行各自的权限规则。Hermes 的 `execute_code` 通过 Python 和本地 RPC 调用部分 Hermes 工具。把多步结果整理成一次返回有机会缩短上下文，实际能做什么仍由执行器和注册工具决定。 [Pi Codemode](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/codemode.md) · [OpenCode Execute](https://opencode.ai/docs/tools/#execute) · [Hermes Code Execution](https://github.com/NousResearch/hermes-agent/blob/v0.23.6/website/docs/user-guide/features/code-execution.md)

本仓已有的早期快照可用于追溯取舍。此处的 dsh 是 `deepseek-ai/deepseek-harness`，另有基于 dsh 的协调应用和独立的 DeepSeek 聊天客户端。 [OpenCode](03-opencode-analysis.md) · [Pi 与 dsh](04-pi-and-deepseek-harness-analysis.md) · [OpenClaw 与 Hermes](05-openclaw-and-hermes-analysis.md) · [dsh-superagent 原型](08-superagent-prototype-analysis.md) · [DeepSeek chat-demo](09-deepseek-chat-demo-analysis.md)

## 6. 与 agent-service 的关系

本项目固定使用 `@earendil-works/pi-agent-core` 和 `@earendil-works/pi-ai` 的 `0.87.0` 版本。Pi adapter 每个 turn 创建独立 Agent，注入服务端选择的工具和上下文。Runner 做权威鉴权，SessionHost 管理会话执行权、审批、预算、持久化与恢复。提示长度、工具数量和历史投影都可在这个分工内评估。FreeHand 的本机共享会话、文件锁和短程 SSE 补发服务于单机工作区。本项目按游标重放已提交的持久事件，实时 delta 和 progress 用于在线观察。 [依赖版本](../../packages/core/package.json) · [Pi adapter](../../packages/core/src/engine/pi.ts) · [本项目 Agent 循环](../design/00-architecture.md#agent-step-loop) · [上下文投影](../design/00-architecture.md#context-projection-flow) · [SSE 恢复](../design/00-architecture.md#sse-recovery-sequence)

| 可验证的设计问题 | 在现有架构中的验证方式 |
| --- | --- |
| 减少预先规定的操作步骤和同时曝光的工具，有没有收益？ | 以同模型、同任务、同权限、同预算对比提示与工具集。先用无费用 fixture 捕获实际送出的字节、工具准入、取消和终态行为；质量、缓存与费用的真实变化需要另有具名预算，用相同模型实测。 |
| 模型是否可以帮助缩小下一轮工作上下文？ | 作为候选，模型可提出需要保留的结果、摘要或引用，由 Host 生成受控投影。涉及业务来源时依赖[规划中的来源绑定与失效合同](../design/11-source-context-invalidation.md)。用户消息、工具结果、审批、usage 和事件游标仍以权威存储与提交合同为准。 |
| 哪些成本与耗时值得暴露？ | 区分输入、缓存输入、输出、上下文占用、等待/执行时间、估价与未知结果。分别观察 UI 与模型需要什么，在相同任务上衡量计量信息本身的 token 开销。 |

这三个问题是研究推论。只有业务明确需要通用代码执行时，才进入现有重池候选的独立评审，先定义身份、凭据、文件与网络边界、预算、取消和结算。论文的容器实验与本项目的多租户 App 调用、数据生命周期及恢复合同分别取证。 [本项目资源与部署架构](../design/00-architecture.md#current-layered-architecture) · [轻池资源准入提案](../design/12-light-pool-resource-admission.md) · [数据生命周期](../design/04-data-lifecycle.md)

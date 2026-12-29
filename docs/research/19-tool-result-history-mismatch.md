# 19 重复的工具调用 ID 导致历史结果串错

**已在普通 Host 续聊、压缩和模型请求体中复现，尚未修复。** 2026-12-28（本机 PST），`main / 1cc0ca4` 加当时工作树。先看[完整链路对照](#host-probe)和[Skill 与 Blob](#skill-blob)，最初的函数样例保留在下文。方案见[设计 15](../design/15-tool-execution-consistency.md#history)，处置进度见[后续跟踪](../PROGRESS.md#tool-history-follow-up)。

同一会话内，两次 `echo` 调用先后返回 A 和 B。两个步骤或两轮复用同一个外部 `toolCallId` 且进入同一段投影时，两次结果都会显示为 B。**第一次调用已经开始却没有结果时，第二次的 B 也会填到第一次调用下面，原本应有的「结果未知」标记消失。** 后续读这份历史的模型可能据此误判第一次工作的完成状态。

<a id="reproduction"></a>

## 1. 怎样复现

本机使用 Node.js 24.21.0 和 `tsx/esm`，在内存中逐项执行 [`Item.parse`](../../packages/protocol/src/item.ts#L153)，再把同一组输入分别交给 [`projectItems` 和 `projectItemsForPlanning`](../../packages/core/src/context/history.ts#L68)。两个函数在下列样例上的结果一致。复现不需要启动服务、执行工具或发起模型请求。

1. 参照[历史测试中的合成数据格式](../../packages/core/test/history.test.ts#L36)。固定一个 Session，使用合法的 Turn ID，每个 Item 分配独立 ID 和递增的 `seq`。同一轮取步骤 1、2。跨轮用两个不同的 Turn ID，每轮可取步骤 1。
2. 按调用一、结果一、调用二、结果二的顺序构造记录。工具名均为 `echo`，类型为 `builtin`，调用有非零 `startedAtMs`。完整样例的状态为 `completed`，每条结果沿用对应调用的 Turn、步骤、名称和外部 ID，设 `isError=false`，文本依次为 A、B。不同 ID 用两个不同字符串，同 ID 只复用外部 ID。
3. 缺结果样例中，保留首次调用的开始标记，设 `status=inProgress`，去掉第一条结果。第二次调用和结果保持完整。
4. 按输出顺序读取 `messages` 内所有 `role=toolResult` 的文本，并检查 `repaired`。下表的「未知」代表 `TOOL_OUTCOME_UNKNOWN` 恢复消息。

| 调用位置 | 外部 ID | 首次结果 | 应得文本 | 实测文本 | 实测 `repaired` |
| --- | --- | --- | --- | --- | --- |
| 同轮跨步骤 | 不同，对照 | A | A、B | A、B | 空 |
| 同轮跨步骤 | 相同 | A | A、B | **B、B** | 空 |
| 跨轮 | 相同 | A | A、B | **B、B** | 空 |
| 跨轮 | 不同，对照 | 缺失 | 未知、B | 未知、B | 1 条，首次调用结果未知 |
| 跨轮 | 相同 | 缺失 | 未知、B | **B、B** | **空，漏报 1 条** |

仅比较调用数、结果数或外部 ID 列表会漏掉问题。最后一行仍有两条结果，且两条都能匹配同一个外部 ID。应逐次核对结果内容、错误状态和恢复记录。

### 补充复现 · 旧结果也能掩盖后一次缺失

同日沿用上述环境，交换缺失结果的位置。首轮正常返回 A，第二轮的同名调用已开始、仍为 `inProgress` 且没有结果。两个投影函数的输出一致。

| 输入 | 应得文本 | 实测文本 | 实测 `repaired` |
| --- | --- | --- | --- |
| 跨轮不同 ID | A、未知 | A、未知 | 1 条，第二次调用结果未知 |
| 跨轮相同 ID | A、未知 | **A、A** | 空 |
| 人工移除首轮调用，依次只保留结果 A、用户消息、第二轮同号调用 | 未知 | **A** | 空 |

第三行没有可与 A 配对的原调用，旧结果仍被当作新调用的回答。[普通 Host](../../packages/core/src/session/host.ts#L2700)按[最多 5,000 项](../../packages/core/src/session/host.ts#L4825)读取最近历史，[MySQL 读取](../../packages/store/src/mysql/store.ts#L47094)截取后按序返回。该行仅模拟截断后的输入。后续[内存 Store 与 Host 对照](#window-probe)已覆盖 5,000 项边界。

## 2. 为什么会串错

- **写入时有独立身份。** Host 给[调用项](../../packages/core/src/session/host.ts#L3594)和[结果项](../../packages/core/src/session/host.ts#L3019)分别分配 Item ID，并记录 Turn 和步骤。[现有 Hook 测试](../../packages/core/test/host-hooks.test.ts#L226)已构造两个步骤复用外部 ID 的样例，检查了两次执行及各自持久结果。该用例没有再用这段历史构造下一轮输入。
- **投影时丢失了区分条件。** [投影函数](../../packages/core/src/context/history.ts#L83)先排序，用整个输入范围的 `toolCallId` 单独索引结果。后来的 B 覆盖 A。虽然助手消息[按 Turn 和步骤分组](../../packages/core/src/context/history.ts#L127)，输出每次调用的结果时仍[仅按外部 ID 查找](../../packages/core/src/context/history.ts#L102)，同一条 B 可以匹配多次。
- **缺失分支被跳过。** 只有查不到结果才按[开始标记](../../packages/core/src/context/history.ts#L113)生成 `TOOL_NOT_STARTED` 或 `TOOL_OUTCOME_UNKNOWN` 并登记 `repaired`。错误命中 B 后，这两项检查都不会发生。

## 3. 首轮函数复现的范围和当时未验路径

| 路径 | 证据及边界 |
| --- | --- |
| 两种历史投影 | 前两张表为函数级实测。确认输入中的两条不同结果在投影后变成同一内容，也确认缺失结果可被掩盖。实验未涉及持久化记录的改写。 |
| 普通会话续聊 | [Host 的规划与正式投影](../../packages/core/src/session/host.ts#L2714)分别使用这两个函数。若同号调用进入同一投影范围，可能缺少恢复告警或给下一轮提供错误历史。随后已在 [Host 和出站请求体](#host-probe)复验。 |
| 自动和显式压缩 | [压缩按 Item 选取范围](../../packages/core/src/context/compact.ts#L84)。同号调用都在待摘要片段时，[摘要输入](../../packages/core/src/session/host.ts#L4211)可能已串错。两次都在保留段时，[压缩后重新投影](../../packages/core/src/session/host.ts#L4293)仍有风险。首轮未生成摘要，随后以[显式压缩切点对照](#host-probe)复核。自动压缩下的同号组合和既有摘要影响仍待核。 |
| 相关问题 | [在线动态工具回包](20-dynamic-tool-late-results.md)另有内存复现。[插话和压缩切点](21-steer-compaction-boundary.md)、[摘要中错误状态的保留](21-steer-compaction-boundary.md#summary-error-flag)及[同一步内重号的写入风险](22-same-step-tool-call-identity.md)分别核查。仅修复历史配对不能保证这些路径正确。 |

首轮没有验证数据库、HTTP、真实模型、跨主体访问或任何外部副作用。缺失结果仍然未知，不能据此认定工具已成功、已失败或可自动重试。13-A [限制受管配置且禁止工具](../../changes/021-persistent-agent-handoff/design.md#p0-3)，并[拒绝已有历史](../../changes/021-persistent-agent-handoff/design.md#p0-3)。本记录不改变该试验验收范围。

<a id="skill-snapshot"></a>

### 3.1 同轮跨步骤重号可能漏收 Skill 快照

**已在内联快照收集函数复现。** 同一 Turn 的第一步是成功的 `kind=skill` 调用，结果带符合结构要求的合成 `details.skillContext`。第二步是 `kind=builtin` 的 `echo` 及其普通结果。第一步在夹具中取名 `read_skill`，[Host 实际挂载名](../../packages/core/src/session/host.ts#L1243)为 `skill`。各项经 `Item.parse` 后直接传给 [`collectResolvedSkillContexts`](../../packages/core/src/context/history.ts#L6)，观察返回的快照数。

| 传入的数组 | 只含第一对 | 两步异号，按序 | 两步同号，按序 | 同号数组反转后直传 | 同号数组重新按 `seq` 升序 |
| --- | --- | --- | --- | --- | --- |
| 实测快照数 | 1 | 1 | **0** | 1 | **0** |

收集函数按 `turnId` 和 `toolCallId` 索引调用，再凭[命中调用的类型](../../packages/core/src/context/history.ts#L24)判断是否接受结果里的快照。正序时第二步的普通调用覆盖了第一步的 Skill 调用。反转输入只用来定位顺序依赖，[通常投影会先排序](../../packages/core/src/context/history.ts#L83)。

这组函数样例只证明内联快照漏收。当时尚未验证 [Host 的快照预算](../../packages/core/src/session/host.ts#L2701)、[外置结果选取](../../packages/core/src/session/host.ts#L1502)、[压缩时补取](../../packages/core/src/session/host.ts#L4177)或摘要持久化会受何种影响，也没有证明其他工具可以注入 Skill 指令。

<a id="host-probe"></a>

### 3.2 深入复核 · 当前步骤、续聊和压缩会读到什么

同日使用一次性进程内探针，以 [Host 夹具](../../packages/core/test/host-lifecycle-hooks.test.ts#L31)的方式接入真实 SessionHost、Pi Engine、MemorySessionStore 和合成模型流。另参照 [Provider 夹具](../../packages/core/test/host-provider-admission.test.ts#L32)，用内存 fetch 返回 OpenAI 格式 SSE，读取 ProviderService 生成的最终请求体。下表的“续聊”指同一 Session 新 Turn 重新读取 Item，没有重启进程。环境与证据范围见[调研索引](README.md#runtime-tool-findings)。

同一 Turn 分两步调用 `echo(A)`、`echo(B)`，随后模型回答 `done`。再发起下一轮。异号对照见[同一步双调用](22-same-step-tool-call-identity.md#trigger)。跨步同号 `c1` 时，两次实际执行和各自结果项仍为 A、B，本轮下一步请求也为 A、B，**下一轮最终请求体的两条工具结果变成 B、B**。同一批内的重号可能更早就破坏调用项，另见[研究 22](22-same-step-tool-call-identity.md)。即使原始 ID 不同，还要验[出站 ID 转换](23-provider-tool-call-identity.md)。

显式压缩另用两轮长文本确定切点。首轮 `"old ".repeat(1400)`，次轮 `"new ".repeat(900)`。分别将 A、B 放入同一轮的两步或两轮各一步，结束后执行 [compactSession](../../packages/core/src/session/host.ts#L4308)，记录传给合成摘要器的原文，再续聊检查模型输入。三组完整历史在压缩前都投影为 B、B。

| 同号调用位置 | 摘要请求中的结果 | 下一轮保留段的结果 |
| --- | --- | --- |
| 都在首轮 | **B、B** | 无 |
| 都在次轮 | 无 | **B、B** |
| 分居正常轮次切点两侧 | A | B |

最后一行的两段各自只有一个候选。它无法证明压缩能修复已有误配，也没有验证真实摘要模型会如何转述。

<a id="window-probe"></a>

### 3.3 深入复核 · 5,000 项读取窗口

使用 [MemoryAuthorityFixture.seed](../../packages/core/test/session-authority-fixture.ts) 写入合成 Item 和对应事件，实际走 Host 的 `newestFirst` 限量读取。关闭合成摘要器，设置足够的上下文预算，隔离窗口选择。旧轮为用户、调用、结果 A、回答四项，中间 2,498 对用户与助手消息，最后两项为新用户输入和已开始、缺结果的调用。仅种入历史，没有执行数千轮对话。

| 存入项数 | 窗口首项 | 新调用 | 模型收到的结果 | 恢复告警 |
| --- | --- | --- | --- | --- |
| 5,002 | 旧结果 A | 异号 | 结果未知 | 1 |
| 5,002 | 旧结果 A | 同号 | **A** | **0** |
| 5,004，多一对中间消息 | 用户消息，旧 A 也移出窗口 | 同号 | 结果未知 | 1 |

这里被截去的是原调用。窗口内的孤立结果没有资格替代另一轮的结果。MySQL 的实际窗口、相同序号、历史水位和跨进程冷启仍待验。

<a id="tied-seq-window"></a>

**补充边界 · 同一个 seq 横跨窗口或分页。** 2026-12-29 静态复核。[序号分配](../../packages/store/src/types.ts#L409)允许未由事件携带的项取该批最后一个 seq。[Memory](../../packages/store/src/memory.ts#L29238) 与 [MySQL](../../packages/store/src/mysql/store.ts#L47092) 均按 seq 和项 ID 排序后限量，`afterSeq` 却只表达严格大于该序号。首个窗口从同序号组中间开始时，单看已返回的项不能证明同组齐全。正向分页若页末落在组内，直接按该序号继续还会跳过剩余项。[研究 21](21-steer-compaction-boundary.md#tied-seq-cut)以合成规划输入验证了同一序号在摘要边界造成的重叠，未实测此处的存储分页。

P0-3 按 AC-15-03 将同序号的调用、结果或下一轮起点分别放到 4,999、5,000、5,001 项窗口边缘，交换同组 ID 的顺序。另测同序号组大于补查上限。固定授权、版本与水位后，按可验证的完整组有界补查，或明确标记范围缺口。以完整样例逐项比较归属和次数，禁止漏项、重复、借用或无界翻页。P0-5 结合 AC-15-08 核对水位重读，P0-6 在双 Store 和冷启后复验。

<a id="skill-blob"></a>

### 3.4 深入复核 · 真实 Skill 挂载、外置结果与预算

按 [Skill 测试](../../packages/core/test/host-skills.test.ts#L24)注入合成 `guide` 目录和固定版本正文。使用 Host 实际挂载的 `skill`、普通 `echo` 和返回固定摘要的替身。下面三组在内联及 [SessionBlobService + MemoryBlobStore](../../packages/core/test/host.test.ts#L1835) 外置两种配置下结论相同。外置阈值为 1 字节，两份工具结果都持有各自的 `outputRef`。

| 同轮执行顺序 | 续聊工具内容 | 摘要输入包含原快照正文 | 已提交摘要项的快照数 |
| --- | --- | --- | --- |
| Skill → echo，异号 | 快照、B | 是 | 1 |
| Skill → echo，同号 | **B、B** | **否** | **0** |
| echo → Skill，同号 | **快照、快照** | 是 | 1 |

跨轮 Skill → echo 同号时，续聊仍出现 B、B，摘要输入也缺快照正文，但摘要项携带 1 份快照。原因是[结果索引](../../packages/core/src/context/history.ts#L93)仅看外部 ID，[快照索引](../../packages/core/src/context/history.ts#L8)还看 Turn。检查正文和检查类型化快照需要分开断言。

**对下一轮准入的影响。** 将 `maxBlobBytes` 和 `maxHydratedBytes` 都设为 1,300 字节，Skill 与普通结果序列化后分别为 480、1,102 字节。异号时[快照水合](../../packages/core/src/session/host.ts#L1502)只选 Skill，下一轮完成。同号时两种先后顺序都选中两份输出，下一轮在模型请求前以 `invalid_request / Skill context budget exceeded.` 拒绝。没有证据说明生产预算已耗尽、Blob 内容被改写或外部工具可以注入 Skill。

**配对正确后还要核对快照来源。** [研究 33](33-compaction-output-and-skill-snapshots.md#skill-snapshots)只调用一次 Skill，放在保留段时，正文仍会同时出现在后续的系统消息与工具结果中。另有[未消费的 Skill 插话](33-compaction-output-and-skill-snapshots.md#unconsumed-skill)进入摘要。回归时须分别核对结果属于哪次调用、该输入是否曾被模型请求使用、摘要实际覆盖哪段记录。

<a id="resolution"></a>

## 4. 修复候选与兼容处理

建议以**每次真实调用最多匹配一条属于自己的结果，每条结果最多使用一次**为约束。统一方案见[设计 15 的关联与旧数据规则](../design/15-tool-execution-consistency.md#history)。

1. 新写入优先评估让结果显式引用服务端生成的调用项 ID。核对会话、Turn、步骤、工具名和外部 ID 的一致性。外部 ID 仍保留供模型协议使用。[现行结果结构](../../packages/protocol/src/item.ts#L113)没有该引用，新增字段前需确定存储与公开协议边界。
2. 旧记录只在同一会话、Turn、步骤及外部 ID 内进行唯一匹配，并校验工具名和先后关系。缺步骤、同一步重号或多个候选时，隔离歧义项。不得凭末条、最近时间或正文相同猜配。无法判定时阻止可疑内容进入模型或摘要，保留原始记录和可核对原因。
3. 缺结果时保留未开始与结果未知的区别。[同批重号](22-same-step-tool-call-identity.md)已出现实际执行却无开始标记的项，旧数据存在此类矛盾时不能输出“从未执行”。对既有摘要另评估可追溯范围，修正新投影不会自动纠正已存摘要。不得以重跑工具补齐历史。

## 5. 回归与关闭条件

| 待验场景 | 通过条件 |
| --- | --- |
| 原五组、反向缺失和人工截断样例，打乱输入数组但保留 `seq` | 逐项得到各表的应得文本，仅缺失项生成相应恢复记录。再用真实存储覆盖 5,000 项窗口边界，孤立结果不得匹配保留段的其他调用。 |
| 首项缺结果，范围完整且另有可信未派发证据，第二次同号成功 | 首次得到 `TOOL_NOT_STARTED`，仅首项登记恢复。另测已开始、后次失败及结果缺失在后，均不借用另一项的结果。 |
| 仅缺开始标记、同一步重号、旧记录缺步骤、重复结果、名称冲突 | 只接受唯一可证的关联。缺标记不足以断言未执行，归属冲突或效果未知须保留。歧义不误报成功，不将可疑正文送给模型。 |
| Skill 和其他工具在同一 Turn 的不同步骤同号，互换先后次序 | 分别对内联、外置结果核验选择、水合、压缩前后的快照归属。其他工具的结果不能成为 Skill 快照，真实快照不被同号调用覆盖。 |
| 完整普通会话执行、重启后续聊、自动与显式压缩 | 用合成工具和可记录输入的模拟模型逐项核对原始 Item、下一轮输入、摘要输入与保留段。覆盖同处摘要段、同处保留段和分居两侧，以及外置结果回填。恢复和压缩均不额外执行工具。 |
| 仅一个合法调用 ID，参数校验失败后被替换为规范错误 | [研究 40](40-immediate-tool-result-mismatch.md)中当轮下一步已出现差异。先比较实时请求与持久结果，再核后续投影。单纯修复跨轮配对不能解决此例。 |

对应[AC-15-02、03、06、08、17](../design/15-tool-execution-consistency.md#acceptance)。关闭前应在同一组样例上留存修复前后的结果，确认旧记录的处理规则及既有摘要的处置边界，补齐上述回归和改动涉及的协议、存储与兼容验证。将受测版本、实际通过范围和未验项写回[进度记录](../PROGRESS.md#tool-history-follow-up)。

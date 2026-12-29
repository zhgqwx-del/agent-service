# 022 验收计划与修复前夹具

**022 v1 文档夹具已定稿，尚未写入测试代码。** [需求和验收语义](spec.md) · [设计矩阵](../../docs/design/15-tool-execution-consistency.md#acceptance) · [实际证据](verification.md)。每组中的并列输入都要拆成单独用例，保留同环境正常对照。修复前后只改变受测实现。旧版本不能表达的操作记录为能力缺口，不要求旧端模拟新版正例。

## 共同输入和观察点

1. 每组从新建的合成租户、用户、普通会话开始。反例分别换用户、租户、会话、Turn 和所有者代次。使用内存合成流和本地计数工具，固定版本、窗口、价格、策略、Hook 开关、并行度和时钟。真实厂商、私有配置及原用户数据不作夹具。
2. 以记录实际传输的 [Provider 夹具](../../packages/core/test/host-provider-admission.test.ts#L31)、[请求对象夹具](../../packages/core/test/pi-provider-request.test.ts#L69)及[合成分片](../../packages/testkit/src/fake-vendor.ts#L209)为扩展位置。工具 A、B 各收不同参数，默认分别返回 A、B。反例仅改变表中指定变量。不能用开始事件代替工具执行。
3. 用可控暂停点分别停在登记前后、最后一次权限复核、真实传输入口、审批条件更新、事件提交与发布之间、收件与唤醒之间，以及每个相关事务提交前、提交后丢确认、已提交但读取失败。按指定顺序放行，时间只用于绝对期限边界，避免靠等待碰撞。
4. 每次观察按主体、操作、候选、派发、Turn、步骤、调用项、尝试或原动作关联。记录输入摘要、到达顺序、实际请求角色、执行次数、审批与许可、持久项、事件序号、预算、账目、结果和水位。确认丢失时只读核对。冷重启要重新创建进程和读取者，单次新 Turn 不计冷重启。

<a id="cases"></a>

## 逐组输入和判据

阶段列的第一个数字是首次验证阶段，后续数字表示新增证据或复验，均指 P0 对应阶段。P0-0 只固定文档夹具和预期。P0-6 全部在同一候选上联合验证。研究链接指向修复前证据或用例来源，不能推断该列全部组合已复现。

| AC 与研究 | 变体、故障位置和对照 | 取证与差异判据 | 阶段 |
| --- | --- | --- | --- |
| [AC-15-01](spec.md#ac-15-01) 歧义批次 · [22](../../docs/research/22-same-step-tool-call-identity.md)、[23](../../docs/research/23-provider-tool-call-identity.md)、[35](../../docs/research/35-provider-conflicting-termination.md) | 同帧及跨帧给索引 0、1 同号，再令第二项未知或不合 Schema。对照同名异号。 | 按 ordinal 核每项与批次事务。B 导致协议歧义时 A 执行 0 次。完整异号且仅 B 不合 Schema 时 A 执行 1 次、B 执行 0 次。合法分支各一次。 | 1 → 2 |
| [AC-15-02](spec.md#ac-15-02) 调用和结果一一对应 · [19](../../docs/research/19-tool-result-history-mismatch.md)、[22](../../docs/research/22-same-step-tool-call-identity.md)、[40](../../docs/research/40-immediate-tool-result-mismatch.md) | 跨步复用 c1，另测同批异号并行时交换完成顺序和错误位。比较即时错误与真实超长返回。 | 核调用项、结果项、事件、租户观察和请求体，不接受仅数量及 ID 相同。 | 2 → 3 → 5 |
| [AC-15-03](spec.md#ac-15-03) 缺证历史 · [19](../../docs/research/19-tool-result-history-mismatch.md)、[21](../../docs/research/21-steer-compaction-boundary.md)、[22](../../docs/research/22-same-step-tool-call-identity.md) | 把对应项放在 4,999 / 5,000 / 5,001 处，交换切口方向，对照完整页，对第 5,001 行探测同序残组。 | 可证完整组重复项、漏项和错误借用各 0，残组须标缺口。不可证明时不能报告完整或自动重做。 | 3 → 5 |
| [AC-15-04](spec.md#ac-15-04) 最终参数与授权范围 · [22](../../docs/research/22-same-step-tool-call-identity.md)、[29](../../docs/research/29-tool-argument-normalization.md)、[31](../../docs/research/31-dynamic-tool-declaration-authority.md) | Hook 按调用分别改写，先批 A 后拒 B，再交换顺序，改变目标授权。 | 逐项比对展示、审批摘要、实际入口、持久项和重读。另一调用不得借许可。 | 2 → 4 |
| [AC-15-05](spec.md#ac-15-05) 动态等待 · [20](../../docs/research/20-dynamic-tool-late-results.md)、[26](../../docs/research/26-dynamic-tool-wait-lifecycle.md)、[31](../../docs/research/31-dynamic-tool-declaration-authority.md) | 在已写开始、登记前、领取后、收件后唤醒前分别暂停，重送同键或异正文。 | 逐一核 owner、claim、resultKey、决定事件、timer、监听和容量。旧端不得凭回放开始执行。 | 4 |
| [AC-15-06](spec.md#ac-15-06) Skill 与 Blob · [19](../../docs/research/19-tool-result-history-mismatch.md)、[33](../../docs/research/33-compaction-output-and-skill-snapshots.md) | 把同文结果分别放入两种工具，变更版本、声明和输出引用，放到窗口前后。 | 核实际按结果项授权的 Blob 请求、版本清单、计量及模型正文角色。 | 3 → 5 |
| [AC-15-07](spec.md#ac-15-07) 插话消费 · [24](../../docs/research/24-steer-consumption-order.md)、[33](../../docs/research/33-compaction-output-and-skill-snapshots.md)、[37](../../docs/research/37-approval-cancel-steer-race.md) | 暂停取消事件发布，答复返回后提交 late。对照先接收再取消、decline、Turn 已结束。 | 核用户项、Blob、事件和幂等收据增量，逐请求对照 U/A1/S1/A2/S2/A3 及未消费正文出现次数。 | 2 → 3 → 4 → 5 |
| [AC-15-08](spec.md#ac-15-08) 安全水位 · [21](../../docs/research/21-steer-compaction-boundary.md)、[25](../../docs/research/25-tool-result-semantics.md)、[33](../../docs/research/33-compaction-output-and-skill-snapshots.md) | ABC/DE 中 C、D 同为 seq 3，再改 D 为 4。改变字符和 token 预算至恰好可容及超一。 | 核计划、发送内容、实际水位读取项及状态。切在同序中间的 ABC/CDE 必须拒绝。 | 3 → 5 |
| [AC-15-09](spec.md#ac-15-09) 协议投影 · [23](../../docs/research/23-provider-tool-call-identity.md)、[25](../../docs/research/25-tool-result-semantics.md)、[35](../../docs/research/35-provider-conflicting-termination.md)、[40](../../docs/research/40-immediate-tool-result-mismatch.md) | 交换工具索引与到达顺序，输入原 ID 不同而转换碰撞的组合。对照原生合法 ID 和状态同文。 | 核原始帧、最终助手数组、映射、持久项及实发请求，无合并、无合成多余结果、无原始错误泄出。 | 1 → 2 → 3 → 5 |
| [AC-15-10](spec.md#ac-15-10) 原子提交与升级 · [22](../../docs/research/22-same-step-tool-call-identity.md)、[27](../../docs/research/27-subagent-tool-budget.md)、[34](../../docs/research/34-subagent-approval-takeover.md)、[39](../../docs/research/39-subagent-provider-reservation.md) | 同批双结果与跨事务争用，触发器拒绝，超时合成和原包并达。对照原包重复与旧格式。 | 核事务各表及对外读取，实际 MySQL 触发器、备份恢复和隔离。P0-1 仅先核模型预留。 | 1 → 2 → 4 |
| [AC-15-11](spec.md#ac-15-11) 响应完整性 · [28](../../docs/research/28-provider-tool-argument-integrity.md)、[35](../../docs/research/35-provider-conflicting-termination.md) | 对照完整对象、缺引号、缺右括号和重复键。length / content_filter 与 tool_calls 两两正反序，第二次为空增量。 | 核每个入口执行次数，正常 A 一次，任一冲突 A、B 均 0。另测相同终止、缺结束、EOF 和固定测试模型名。 | 1 → 2 |
| [AC-15-12](spec.md#ac-15-12) 规范化与即时错误 · [29](../../docs/research/29-tool-argument-normalization.md)、[40](../../docs/research/40-immediate-tool-result-mismatch.md) | 必填 value 缺失且 note 含 1,000 个 Y。上限 256 / 4,096 字节。再以合法参数、超长返回对照。 | 核 256 下当轮和下轮均取已提交标记。不能只比长度，核正文、状态、角色与错误来源。 | 2 → 3 |
| [AC-15-13](spec.md#ac-15-13) 审批裁决 · [30](../../docs/research/30-approval-wait-lifecycle.md)、[37](../../docs/research/37-approval-cancel-steer-race.md) | 在申请可读和决定可读两个窗口分别暂停，对照条件更新时刻在截止前、恰到和之后，回滚或丢确认。 | 核同键重查、旧 Owner、原调用实际授权和下一轮免批。发布阻塞不改变胜负或误报异机。 | 2 → 4 |
| [AC-15-14](spec.md#ac-15-14) 版本与旧端 · [31](../../docs/research/31-dynamic-tool-declaration-authority.md)、[37](../../docs/research/37-approval-cancel-steer-race.md) | 新端启动后让旧端从待办及回放答复四种决定。对照新端同版本重放，撤下再挂。 | 核拒绝发生在相应写入前。接受和会话批准零越权，拒绝和取消分别核权限，不把已提交决定误报为可重试。 | 2 → 4 |
| [AC-15-15](spec.md#ac-15-15) 派发与用量 · [32](../../docs/research/32-model-dispatch-accounting.md)、[35](../../docs/research/35-provider-conflicting-termination.md)、[36](../../docs/research/36-provider-usage-frame-integrity.md)、[38](../../docs/research/38-auto-compaction-idempotency.md)、[39](../../docs/research/39-subagent-provider-reservation.md)、[41](../../docs/research/41-provider-request-reuse.md) | 见下方派发表。对比同一对象并发和串行、两个独立请求、允许的未发切换和已发送失败。 | 按原派发核传输次数、原始分项、用量事件、账本、费用和 family。确认未知时不得重派。 | 1 → 2 → 5 |
| [AC-15-16](spec.md#ac-15-16) 启动与摘要 · [32](../../docs/research/32-model-dispatch-accounting.md)、[33](../../docs/research/33-compaction-output-and-skill-snapshots.md)、[38](../../docs/research/38-auto-compaction-idempotency.md)、[41](../../docs/research/41-provider-request-reuse.md) | 按研究 38 构造三轮历史，第四轮同键两次。对照合法摘要、无键重算仍超限、事务回滚和水位已变。 | 对照摘要、主请求、step 0、用户项、原操作及水位。区分明确未发、安全跳过、已发后失败和确认丢失。 | 1 → 5 |
| [AC-15-17](spec.md#ac-15-17) 快照角色和次数 · [24](../../docs/research/24-steer-consumption-order.md)、[33](../../docs/research/33-compaction-output-and-skill-snapshots.md)、[37](../../docs/research/37-approval-cancel-steer-race.md) | 交换内联与外置、同版异版、权限有效与撤销，对照用户主动第二次调用。 | 逐次捕获摘要和后续请求，按角色核正文出现位置和次数、版本清单及水合预算。 | 3 → 5 |
| [AC-15-18](spec.md#ac-15-18) 子树接管 · [27](../../docs/research/27-subagent-tool-budget.md)、[34](../../docs/research/34-subagent-approval-takeover.md)、[37](../../docs/research/37-approval-cancel-steer-race.md)、[39](../../docs/research/39-subagent-provider-reservation.md) | 按模型预留前后、工具批准前后、子 Turn 已终止分组。旧 Owner 迟到写，注入修复事务回滚。 | 核根、成员、预留和审批行、列表和事件。旧待决原始量与隔离量分列，二次修复无重复决定。 | 1 → 2 |
| [AC-15-19](spec.md#ac-15-19) 未决动作隔离 · [20](../../docs/research/20-dynamic-tool-late-results.md)、[26](../../docs/research/26-dynamic-tool-wait-lifecycle.md)、[38](../../docs/research/38-auto-compaction-idempotency.md) | 成功、超时、错回包及原证据不可读各测到期前、到期后和冷重启。对照独立只读核对与用户新决定。 | 核外部执行入口而非等待次数。迟到证明只更新原操作，未决限制不因普通收据清理解除。 | 2 → 4 |
| [AC-15-20](spec.md#ac-15-20) 观察与目录 · [22](../../docs/research/22-same-step-tool-call-identity.md)、[23](../../docs/research/23-provider-tool-call-identity.md)、[31](../../docs/research/31-dynamic-tool-declaration-authority.md) | 128 / 129 / 256 / 257 UTF-8 字节及空白，目标 A 改、仅同目录 B 改、配置改、授权改、不变五组。 | 核 Item/Event/观察事务准入一致，旧引用不推断唯一。P0-1 首核 ID，P0-2 再核目录和授权。 | 1 → 2 |

<a id="dispatch-cases"></a>

## AC-15-15 派发对照与 AC-15-16 摘要对照

各行按适用范围检查步骤、usage 账本、计费事实、已知成本资格、0053 来源资格与首次消费。若已发送却未获完整可信用量，保留已知分项和未知成本，不从零单价推断未发。原有已结账目作为基线单独列出。

| 合成输入或故障 | 预期增量 |
| --- | --- |
| 基准 SSE 输入 2、输出 1、总量 3，完整报告在结束帧或仅在纯尾帧 | 传输 1，可信结算 1。等价重复按原报告核一次 |
| [现有适配器对照](../../packages/core/test/pi-provider-request.test.ts#L274)仅候选报告、顶层与候选一致或冲突、输入 7 含缓存读 4 写 3 且输出 0、正用量零价及未定价 | 单位置合法与一致双报各计一次，冲突不得估价。仅缓存总量 7，未缓存输入 0。其余条件成立时已配置零价可估 0，未定价不冒充零成本 |
| 同一步骤并发绑定两个候选，首选取许可后失联，另用允许的选取期拒绝作对照。检查 [Pi 主请求](../../packages/core/src/engine/pi.ts#L157)及[摘要](../../packages/core/src/engine/pi.ts#L488)的裸传输入口 | 同一步骤候选合计至多一次传输。失联不换候选，选取期拒绝不占整组模型预算，不能绕过许可直发 |
| 再报输入 1、总量 1 且缺输出，或仅改原总量为 999，或输出 1 但推理 7 | 分别验倒退、总量矛盾、包含关系。不能以重算、缺失补零或末帧覆盖取得完整可信估价 |
| 完整 c1，先长度截断或过滤再空增量宣告可执行。反序对照 | 原派发 1，实际工具 0。合法可信的用量单独入账，无 fallback 或新步骤 |
| 同对象取用两次，重建对象使用相同派发许可，或返回重定向、超时 | 每个派发最多一次真实传输，首个结果不可被第二次拒绝覆盖。两个独立步骤的有效请求分别一次 |
| 首步、工具后、audit、Skill、图片或插话刚好满足预算与超限一单位。另测合法选取期切换 | 不可裁剪的超限候选零实发、零用量行、零消费。可证未发且允许切换时只计实际发送候选。历史步骤不回退 |
| 根与子任务在模型预留之前拒绝、之后最终复核拒绝、已进传输失败、许可消费后失主 | 前两组新增供应商用量 0，仅第二组有已结清未发预留。后两组缺证保留未知，不能凭空退款或重试 |
| [研究 38 的固定输入](../../docs/research/38-auto-compaction-idempotency.md#replay)，空白摘要后原键再提交 | 修复前累计请求 3 → 4 → 5，目标 3 → 4 → 4。新增摘要用量 1，主请求 0，原水位不变。成功对照 3 → 5 → 5 |
| 同键异意图、并发首发、提交后读失败、普通收据过期仍有未决派发 | 异意图拒绝。相同意图查原操作，重送新增派发 0。成功水位不倒退，未决不改为成功 |
| 无键请求及显式压缩 | 无需摘要时普通请求仍可用。需摘要且无可恢复键时，按 D3 不发摘要，安全跳过后仍超限则无主请求。显式压缩按独立键重查 |

<a id="decisions"></a>

## D1～D4 定稿边界

以下对照并入原场景。首次执行时间仍按上表。阶段间只复验新增依赖与同一场景受影响的断言。

| 决策与 AC-15 尾号 | 固定输入或暂停点 | 必须观察 |
| --- | --- | --- |
| [D1](design.md#wire) · 01、11、15 | 完整内容和终止同帧，终止前报告 2+1、在结束帧再报相同值。另测仅角色首帧、同值双终止、仅 EOF、正常终止后 EOF 和响应中途换号 | 合法分片只结一次。重复用量与重复终止分开。无合法终止时不得执行，断流保留可信分项，不能据此估价 |
| D1 · 09、11、12、15 | 等长合法填充至单事件 1 MiB、累计 8 MiB，各测边界与加 1 字节。拆分网络块，模拟压缩传输、注释和尾帧。将最后一帧移到绝对期限前、到点、之后 | 按解压后的累计字节核算，恰好等于字节限额不因大小拒绝。超限或到期不得执行或推进水位，传输资源释放一次。对照零重定向、零自动重试 |
| D1 · 02、09、12 | 字符串 Schema 分别输入数字 123 和字符串，选填属性缺失与显式 null，合法中间件改写与 SDK 隐式变值。工具正文伪造状态字段 | 非法项无审批和执行。合法项按最终值执行。比较出站 JSON 解码后的状态、正文和省略标志，确保同文成败可辨，规范结果不二次编码 |
| [D2](design.md#client) · 04、05、13、14 | 旧 URL 发新版声明、旧端批准新申请、答复版本失配、已过截止、权限撤销、真实 Owner 冲突、决定已提交但发布阻塞 | 前五组依次核 400、400、409、410、403 或隔离 404。缺少新版能力不写批准，错误版本不触发改投。取消后无新插话，已决重查事件不增加。查询不得返回第二份执行指令 |
| [D3](design.md#intake) · 15、16、19 | 固定时钟，在终态到期前 1 ms、等于、后 1 ms 查证。只换 stream、同键改输入、主 Turn 提交确认丢失、无键且超限、旧显式压缩入口 | 前两次仍有效。已结无未决限制的普通键过期后可新受理，未决原键仍无新派发。只换传输方式重放，异意图 409。后两组摘要与主请求均为 0 |
| [D4](design.md#storage) · 03、08、10、15、18 | 同步骤不同候选抢许可，模型预留后明确拒绝，旧所有者在接管后写入，边缘 5,001 行同序或不同序 | 只有一方取到许可。未发终态无 usage、无重复预留、不解除其他成本限制。旧写拒绝。最多读取 5,000 项正文加一行边缘元数据，同序残组不落入新水位 |

## 验证层次与退出

内存样例先定位差异。Host 与实际 Pi 必须核最终请求。协议与权限用 Runner、Router、SDK、现存订阅和原生请求作对照。涉及 SQL、写权、隔离、迁移和恢复时按[任务](tasks.md#checks)立即验证真实服务。控制故障中断时保留原失败和已过结果，按原用例补验。缺少适用的真实服务证据仍为待验。

每个子场景后续登记实际用例路径与名称、版本、环境、输入、故障顺序、期望、实测、通过或未过原因和复跑入口。禁止把前轮一次性探针、现有测试名称或静态核对计作修复通过。

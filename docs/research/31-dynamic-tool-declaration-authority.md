# 31 动态工具换了声明，旧授权仍按名称生效

**同一会话内，动态工具更换描述和必填参数后仍可能免批。** 另一组实验中，忙时提交的新工具列表被忽略，插话文本却进入了旧 Turn。新协议需要在发起 Turn 时就确认声明和执行资格。[进度与待办](../PROGRESS.md#tool-history-follow-up)

记录 2026-12-28（本机 PST）在 `main / 1cc0ca4` 加当时工作树上的一次性实验。使用 Node.js 24、`tsx/esm`、SessionHost、内存存储与会话写权、MemoryEventBus、PiEngine（Pi 0.87.0）及脚本化 `streamSimple`。第 1、2 节直接调用 Host，第 3 节单独验证协议解析。未运行 HTTP、Router、真实客户端、网络、外部数据库或商业模型。本文整理原记录，未重新运行。

<a id="declaration-grant"></a>

## 1. 同名变更和两组对照

设 `approvalPolicy=untrusted`。首轮声明动态工具 `client_echo`，请求 `c1`，参数为 `{"value":"A"}`。批准后正常回包。在原会话的第二轮使用新 ID `c2`，描述改为 v2，必填字段从 `value` 换为 `second`，请求 `{"second":"B"}`。

| 首轮决定 | 第二轮名称 | 第二轮实测 |
| --- | --- | --- |
| `acceptForSession` | 仍为 `client_echo` | 未再审批，直接进入动态等待，回包成功 |
| `accept` | 仍为 `client_echo` | 重新请求审批，实验选择拒绝 |
| `acceptForSession` | 改用另一名称 | 重新请求审批，实验选择拒绝 |

[声明](../../packages/protocol/src/session.ts#L98)随 Turn 提交。[动态工具](../../packages/core/src/tools/dynamic.ts#L19)是非只读工具，未设置 `approvalScope`。[Host](../../packages/core/src/session/host.ts#L3818)在 `untrusted` 下要求审批，但默认按工具名检查免批。[会话免批](../../packages/core/src/session/host.ts#L3883)把这个名称写入会话。[下一轮](../../packages/core/src/session/host.ts#L2683)仅有动态工具时不会因此重算目录版本，仍[加载原许可](../../packages/core/src/session/host.ts#L2776)。本例没有更换真实执行端，也未验证跨主体提交。

<a id="steer"></a>

## 2. 忙时插话接受文本，仍沿用原工具

在 `c1` 等待 `client_echo` 回包期间，使用 `busyPolicy=steer` 和幂等键调用 `beginTurn`。分别提交纯文本、附带 `new_echo` 替换原工具的文本、附带 `dynamicTools=[]` 的文本。结束后用原键重放对应请求。

**三组结果相同。** 返回 `steered`，指向原 Turn。新文本出现在第 2 步，`c2` 仍能使用原 `client_echo` 并完成。终态重放返回原 Turn。无法用这次受理证明新列表生效或原工具已被禁用。

[忙时分支](../../packages/core/src/session/host.ts#L2500)只显式拒绝 `skillOverrides`，把输入交给 `steerActive`，跳过[新 Turn 组装工具](../../packages/core/src/session/host.ts#L2638)。[幂等摘要](../../packages/core/src/session/host.ts#L398)包含解析后的动态声明，重放命中只能说明服务端已受理原请求。插话何时被模型消费另见[研究 24](24-steer-consumption-order.md)。

<a id="version"></a>

## 3. 旧协议怎样处理新增字段

**解析实测。** 在含合法输入和动态声明的请求中加入顶层 `dynamicProtocol` 和声明内的 `clientRevision`。分别调用 [`TurnStartRequest` 和 `TurnSteerRequest`](../../packages/protocol/src/http.ts#L431) 的 `safeParse`。前者成功，两个新字段均被去掉。后者也成功，只保留 `input`。这次仅运行解析器。

**以下是静态核对，尚未做混合集群实验。**

- [SDK 流式启动](../../packages/sdk/src/client.ts#L432)使用原 `/turns`。[Runner](../../apps/agent-runner/src/app.ts#L1395)在启动前解析请求，[显式插话](../../apps/agent-runner/src/app.ts#L1510)也仅专门拒绝技能覆盖。给原请求附加字段，无法保证旧节点在模型调用前拒绝新协议。
- [Host 回读](../../packages/core/src/session/host.ts#L2460)、[Memory](../../packages/store/src/memory.ts#L28934)和 [MySQL](../../packages/store/src/mysql/store.ts#L46427)均兼容缺少 `requestHash` 的旧完成收据。新协议不能凭此推断原请求绑定了某个执行端或声明版本。
- 已建立的[事件订阅](../../apps/agent-runner/src/app.ts#L1950)可能在新声明后看到带原始参数的 [`item/started`](../../packages/core/src/session/host.ts#L3594)。若第三方旧端据此执行，事后拒绝回包已无法阻止动作。未见[SDK 订阅辅助方法](../../packages/sdk/src/client.ts#L411)自行执行工具的证据。

<a id="acceptance"></a>

## 4. 修复建议与关闭条件

按[设计 15](../design/15-tool-execution-consistency.md#dynamic-waits)及[验收矩阵](../design/15-tool-execution-consistency.md#acceptance)的 AC-15-14、AC-15-05、AC-15-10 验证。以下是建议，尚未实施。

| 待验场景 | 通过条件 |
| --- | --- |
| 同名换声明、换执行端、撤权、旧名称许可、子任务继承 | 旧名称不能单独授予免批。确需复用时绑定可信声明版本、执行端和授权范围，每次重核。无法证明一致时按本次策略重新审批。[决定入口](../../packages/core/src/session/host.ts#L3918)也须校验本次允许的选项 |
| 默认或显式忙时插话、直接 `/steer`、空列表、原键重放 | 拒绝借插话改变声明或执行端，显式空列表也不能静默忽略。拒绝时不写入文本。纯输入插话仍可用。重放区分原操作、协议和声明，旧收据缺证时不得推定已协商 |
| 新旧 SDK、Router、Runner 交错，探活和实际转发命中不同版本 | 动态启动采用旧节点无法误收的专用版本路径，保留[原有准入](../../apps/agent-router/src/app.ts#L1972)和[转发重试边界](../../apps/agent-router/src/app.ts#L2123)。不兼容时模型调用和执行邀请均为零。无动态声明的普通对话继续可用 |
| 同用户旧端已订阅、新端领取、断线重连与历史回放 | 声明明确允许的执行端。普通读权不授予领取权。升级时排空或隔离会按旧事件执行的客户端，核实际执行次数。子任务仅在[原策略交集](../../packages/core/src/subagents/policy.ts#L289)内继承工具，托管设备另按[设计 14-B](../design/14-b-device-calendar.md#result)验证 |

上面的同名问题发生在审批准入。旧回包能否结束新等待见[研究 20](20-dynamic-tool-late-results.md#runner-probe)，审批提交和取消竞争见[研究 30](30-approval-wait-lifecycle.md#approval-race)。

<a id="approval-version"></a>

## 5. 发起端升级后，另一台旧端仍可能答复审批

**协议差异已静态核对，混合版本场景待验。** 启动动态 Turn、展示并答复审批、实际领取工具可能由三个客户端完成。验证启动端版本不足以证明答复者看到的是本次执行端、最终参数和免批范围。

- [现有审批](../../packages/protocol/src/approval.ts#L15)包含工具名、参数和可选决定，未独立表达执行端、声明修订与可复用授权范围。[普通审批入口](../../apps/agent-runner/src/app.ts#L1985)只把决定交给 Host。向旧端请求附加版本字段无法证明其展示或确认过新范围。
- [子任务请求与收据](../../packages/protocol/src/subagent-http.ts#L16)使用严格结构。[路由](../../apps/agent-runner/src/subagent-routes.ts#L92)先调用 Host，再严格解析返回值并投影有限字段。若仅扩展 Host 对象，可能已经生效却在返回时解析失败。新版本仍须保留子任务收据对参数正文的披露限制。

P0-2 在决定写入前区分审批版本及本次可选决定，P0-4 用 AC-15-13、14 验证新端启动、旧端通过待办或历史事件答复、新端领取的组合。无法证明新授权范围时，拒绝依赖该范围的 `accept` 与 `acceptForSession`，不生成许可、开始标记或领取资格。仍有权且能精确定位原申请时保留查询、拒绝和取消路径，[取消后立即关闭原 Turn 准入](37-approval-cancel-steer-race.md)。以同版本正常批准、同名换端、过期页面、旧端重连和提交后响应丢失作对照，核对原决定仅一次，重查不重做。

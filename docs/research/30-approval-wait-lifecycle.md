# 30 审批已发布，但等待尚未登记

**同一 Owner 上立即答复可能收到租约冲突。** 在这个间隔请求中断，随后接受会话免批，原调用没有执行，下一轮同名工具却免批执行了。另一个间隔出现在答复后、决定提交前，此时调用方可能拿到仍为 `pending` 的审批。[进度与待办](../PROGRESS.md#tool-history-follow-up)

记录 2026-12-28（本机 PST）在 `main / 1cc0ca4` 加当时工作树上的一次性实验。使用 Node.js 24、`tsx/esm`、SessionHost、内存存储与会话写权、MemoryEventBus、PiEngine（Pi 0.87.0）及脚本化 `streamSimple`。直接调用 Host，未走 HTTP、Router、网络、外部数据库、真实设备或商业模型。本文整理原记录，未重新运行。

<a id="approval-race"></a>

## 1. 先发事件，后登记等待

在 `untrusted` 下注册非只读内置工具 `echo`，记录执行入口收到的参数。首轮请求 `c1`，值为 A。将 `approvalTtlMs` 设为 650 毫秒。在 `approval/requested` 的原始 `publish` 完成后暂缓向 Host 返回。此时审批行已提交，事件已发布，本地等待还没登记。

| 操作 | 原审批和工具实测 |
| --- | --- |
| 同一 Owner 立即 `accept`，放行发布并等登记后再答 | 首次报 `session_lease_conflict`，再次答复得到 `resolved`，执行 A |
| 将发布返回延迟 690 毫秒，放行后再批准 | `expired`、`decline`，未执行 A |
| 立即答复同样失败后，先请求中断，等 `abort` 已触发再放行。等登记后在期限内提交 `acceptForSession` | 审批为 `resolved`，Turn 为 `interrupted`。调用项为 `failed`，有 `startedAtMs`，未执行 A |

第三组继续读取会话，得到 `autoApprovedTools = ["echo"]`。下一轮同名调用 `c2` 使用 B，**没有新审批，执行了 B**。本例中，用户的会话免批答复到达时，停止信号已经生效。未证明中断接口已返回后仍可批准，也未发生跨用户操作。

**源码解释。** [创建审批时](../../packages/core/src/session/host.ts#L3829)已计算绝对期限。[提交](../../packages/core/src/session/host.ts#L3838)还要等[事件发布](../../packages/core/src/session/host.ts#L4661)返回，才[注册监听与本地等待](../../packages/core/src/session/host.ts#L3848)。其间[中断](../../packages/core/src/session/host.ts#L4100)只能取消已登记的审批，后来增加的监听不会收到过去的取消信号。本地定时器从登记时重新计满时长，但[答复处理](../../packages/core/src/session/host.ts#L3874)仍检查原绝对期限，因此超期组没有执行。该处未同样复核关闭状态，就可[写入会话许可和开始标记](../../packages/core/src/session/host.ts#L3883)。

<a id="decision-commit"></a>

## 2. 答复已交给 Host，决定还未提交

将审批期限改为 3,200 毫秒，在内存存储中暂停包含 `approval/resolved` 的 `commit`。本地已登记后提交 `accept`。实测约 1,053 毫秒后返回的审批仍为 `pending`。再次对原审批提交 `accept` 得到冲突。放行后审批变为 `resolved`，工具只执行一次。

[答复入口](../../packages/core/src/session/host.ts#L3922)在唤醒前移除本地等待，随后最多轮询 50 次，每次间隔 20 毫秒，最后再读一次。若存储仍为待决且本地没有等待，入口会按异机持有处理。发布中和提交中都能满足这个条件。[普通路由](../../apps/agent-runner/src/app.ts#L1985)直接返回 Host 的审批对象，[租约冲突](../../packages/protocol/src/errors.ts#L32)映射到 409。这是静态路由核对，实验只记录了 Host 返回值和错误。

<a id="acceptance"></a>

## 3. 修复建议与关闭条件

按[设计 15 的审批生命周期](../design/15-tool-execution-consistency.md#approval-lifecycle)和[验收矩阵](../design/15-tool-execution-consistency.md#acceptance)的 AC-15-13、AC-15-04、AC-15-10 验证。以下均为待验要求。

- 用审批 ID 关联实际调用项、最终参数和当前写权。答复、过期和停止只允许一个持久决定。事件发布前后都能核对原决定，不能仅凭本地缺项断定 Owner 已换。登记时检查关闭状态、已触发的取消、剩余期限和已提交决定。
- 保留两处暂停点，交换中断、批准、撤权和超时顺序。停止先胜时不新增许可、开始标记或执行，下一轮必须按自身策略审批。批准先胜时，实际派发前仍核关闭状态。对照正常批准、拒绝和过期。
- 同一答复重交只查原决定。决定尚在提交或结果未知时明确告知待核，不能把待决当成功。补真实 HTTP、并发答复、提交后丢确认、重启及[子任务接管](34-subagent-approval-takeover.md)对照。分别核审批行、事件、会话授权、工具调用和实际执行次数。

审批结束后，仍需独立验证[同名声明的授权范围](31-dynamic-tool-declaration-authority.md#declaration-grant)和[动态等待的登记时机](26-dynamic-tool-wait-lifecycle.md#readiness)。

## 4. 发布延迟跨越截止时间与取消边界

补充核对 [Host 写入队列](../../packages/core/src/session/host.ts#L4681)。提交会等待事件发布，因此即使移除“尚未注册本地等待”的限制，若答复仍排在受阻的发布操作之后，也可能错过期限。此为静态推导。AC-15-13 应固定三个独立时点，即答复到达、Store 的条件裁决和事件发布完成。

- 暂停申请事件发布返回直到过期后，分别在期限内及期限后提交答复。有效答复应能独立于发布到达 Store。以持久裁决时的权威时间和待决版本检查绝对期限，晚到答复不能凭客户端时间戳生效。已在期限内生效的决定不因发布迟到而被改写，执行前另查派发资格。
- 再暂停决定事件发布，先后提交 `cancel` 和插话。此顺序已有[独立实测](37-approval-cancel-steer-race.md)。取消生效后两种插话都不得获准，`decline` 保留继续条件。原决定重查、旧端答复和丢确认分别核对决定、关闭范围和事件次数，联验[审批端版本](31-dynamic-tool-declaration-authority.md#approval-version)。

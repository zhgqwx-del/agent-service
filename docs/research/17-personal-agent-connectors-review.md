# 17 多租户持久化个人智能体与连接器复审

2026-12-28，基于本地 `main` 的 `3830bbdcfc8406d74c52719aff96d98d7e773241` 及当时工作树。审查时暂存区为空。工作树另含未合入的 13-A 试验实现、验收记录、已修改的设计 13 和新增的设计 14。下文区分现有行为、13-A 冻结规格、拟新增合同和提供方公开资料。代码链接按上述基线定位，未合入的试验引用对应的冻结规格。外部资料按本次检索到的官方页面及索引摘录整理。没有访问真实用户数据、测试设备或厂商账号。

**结论。** 方案 C 能覆盖目标架构，值得保留。核心区别在于谁持有长期状态、谁有权使用来源、谁能让外部动作发生。原方案已覆盖主要成功流程，实施风险集中在主体切换、来源修订、跨服务确认和未知结果。修订后可以拆写实施规格。尚不能据此承诺全部来源的实时同步、每条事件必达、撤权即时传播或生产隔离。

本页解释取舍。当前方案和后续工作分别以[设计 13 功能依赖](../design/13-persistent-agent-platform.md#feature-dependencies)、[设计 14 接入与验收](../design/14-connectors.md#roadmap)和[进度记录](../PROGRESS.md#connector-plan)为准。

<a id="diagram-guide"></a>

### 从产品调研到架构、流程和验收

最初两张个人助手截图展示了连接其他应用的入口。界面能说明用户可以选择来源，无法证明应用内部采用 MCP、独立服务或某种凭据托管方式。对本项目有用的区分是设备执行、云账号访问与持续任务三种协作方式。以下为后续补充的阅读索引，图中方案均按各设计的状态理解。

| 前期问题 | 架构与流程图 | 进一步核对 |
| --- | --- | --- |
| 是否需要独立 Connector，和 MCP 怎样分工 | [现有双角色](../design/13-persistent-agent-platform.md#architecture) → [目标架构](../design/13-persistent-agent-platform.md#connector-architecture) → [方案 C 拓扑](../design/14-connectors.md#connector-architecture) | [方案比较](../design/14-connectors.md#deployment) · [MCP 与凭据归属](../design/14-connectors.md#mcp-boundary) |
| 同一用户、多个账号如何避免串用 | [14-A 前台时序](../design/14-a-connector-contracts.md#foreground) · [派发与核对状态](../design/14-a-connector-contracts.md#receipts) | [隔离验收](../design/14-a-connector-contracts.md#acceptance) |
| 手机里的日历如何给后端用 | [绑定](../design/14-b-device-calendar.md#authorization) → [设备领取](../design/14-b-device-calendar.md#invocation) → [回传与核对](../design/14-b-device-calendar.md#result) | [真机验收](../design/14-b-device-calendar.md#acceptance) · [离线与后台触发](../design/14-connectors.md#calendar-background) |
| 云账号如何授权、调用和返回评论 | [托管与直连对照](../design/14-connectors.md#feishu-auth) · [14-C 授权](../design/14-c-feishu.md#authorization) → [调用](../design/14-c-feishu.md#invocation) → [回读](../design/14-c-feishu.md#result) | [飞书验收](../design/14-c-feishu.md#acceptance) · [后台观察](../design/14-connectors.md#feishu-watch) · [事件触发](../design/14-connectors.md#feishu-event) |
| 长期个人助手怎样组合来源 | [跨来源早报](../design/14-connectors.md#combined-briefing) · [按功能划分依赖](../design/13-persistent-agent-platform.md#feature-dependencies) | [14-A 至 14-F](../design/14-connectors.md#roadmap) · [后续 TODO](../design/13-persistent-agent-platform.md#connector-followup) |
| 14-D 日历后台提醒（规划未实现） | [同意同步](../design/14-d-calendar-reminders.md#authorization) → [定时与等待](../design/14-d-calendar-reminders.md#trigger) → [收件箱](../design/14-d-calendar-reminders.md#delivery) | [隔离和恢复](../design/14-d-calendar-reminders.md#isolation) · [复用及增量](../design/14-d-calendar-reminders.md#reuse) · [验收](../design/14-d-calendar-reminders.md#acceptance) |
| 14-E 飞书持续观察（规划未实现） | [确认订阅](../design/14-e-feishu-watch.md#authorization) → [触发与核实](../design/14-e-feishu-watch.md#trigger) → [提醒](../design/14-e-feishu-watch.md#delivery) | [隔离和恢复](../design/14-e-feishu-watch.md#isolation) · [复用及增量](../design/14-e-feishu-watch.md#reuse) · [验收](../design/14-e-feishu-watch.md#acceptance) |
| 14-F 跨来源早报（规划未实现） | [组合授权](../design/14-f-combined-briefing.md#authorization) → [两路取证](../design/14-f-combined-briefing.md#trigger) → [联合交付](../design/14-f-combined-briefing.md#delivery) | [隔离和恢复](../design/14-f-combined-briefing.md#isolation) · [复用及增量](../design/14-f-combined-briefing.md#reuse) · [验收](../design/14-f-combined-briefing.md#acceptance) |
| 用户调整计划时如何继续履约 | [从意图到触发](../design/13-personal-agent-scenarios.md) · [反馈与记忆](../design/13-personal-agent-scenarios.md#reflection) | [跨计划替代](../design/13-persistent-agent-platform.md#intent-changes) · [跨场景验收](../design/13-personal-agent-scenarios.md#findings) |

<a id="findings"></a>

## 1. 哪些问题会改变实施结果

| 优先处理的问题 | 触发场景和可观察后果 | 依据与裁决 |
| --- | --- | --- |
| 同一人跨工作空间 | 用户从公司飞书切到个人日历，旧评论可经同一会话历史、摘要、恢复或导出出现。只换工具列表无法隔离 | [普通归属检查](../../packages/core/src/session/host.ts#L1295)和[目录变化处理](../../packages/core/src/session/host.ts#L2683)覆盖不同问题。新增[受信会话范围与外发检查](../design/14-connectors.md#session-isolation)，需隔离的来源在验收前不能进入普通历史 |
| 生效工具与用户选择不一致 | 多个 MCP 注册同时挂载，未选择的账号也可能在预检发现工具。请求在执行中改账号还可能成为原 Turn 的插话 | [挂载解析](../../packages/core/src/session/host.ts#L650)、[活动 Turn](../../packages/core/src/session/host.ts#L2505)。预检前固定路径，重试换范围拒绝，活动轮次不得改变绑定。不能信任模型参数或普通元数据 |
| 外部披露早于执行审批 | 工具前 Hook 和提示词、审批预览、备用模型、工具后通知是不同披露位置。后来拒绝工具不能撤回已经发出的数据 | [Hook 范围](../design/08-tool-hooks.md)、[派发位置](../../packages/core/src/session/host.ts#L3780)和[审批位置](../../packages/core/src/session/host.ts#L3818)。先限制所有出口，单独验证每个接收方 |
| 动态结果被错误消费 | 同一用户从旧接口先提交同名调用 ID。晚到的设备响应可能找不到等待项或落入错误步骤 | [公开路由](../../apps/agent-runner/src/app.ts#L1517)未向[动态等待](../../packages/core/src/tools/dynamic.ts#L8)传完整 Turn 身份。托管设备要有独立受保护通道，按真实工具项和设备代次验证 |
| 无工具执行被误认为已支持来源注入 | 把日历当原始短文本传入，既缺来源修订也缺用途核验。13-A 的现有协议无法提供该保证 | [试验请求](../../changes/021-persistent-agent-handoff/design.md#p0-1)、[Host 限制](../../changes/021-persistent-agent-handoff/design.md#p0-3)与[原输入检查](../../changes/021-persistent-agent-handoff/design.md#p0-4)。先做规则提醒，模型摘要依赖[新增受管取证合同](../design/13-persistent-agent-platform.md#managed-source-execution) |
| 授权、订阅与映射换代 | 重连回调晚于解绑、旧退订晚于重订、租户变更后重放旧事件。按最新映射重发会造成跨租户披露 | [授权并发](../design/14-connectors.md#grant-lifecycle)与[订阅恢复](../design/14-connectors.md#subscription-recovery)分别保留操作、代次和原映射。旧结果不能授予新资格 |
| 旧备份与未明动作 | 已向厂商确认的事件不在备份内，或新的刷新令牌、撤权和发送记录领先于备份。直接重启可能漏办、重发或恢复已停连接 | [生命周期清单](../design/04-data-lifecycle.md#record-agent-data-lifecycle)与[恢复要求](../design/14-connectors.md#cold-recovery)。每个新增域首次接真实数据前就验证，不能等最终组合验收 |
| 计划长于命令回执 | 同一人在不同空间复用请求键，或四周计划进入第八天时重建已存在的目标 | [13-A 命令查询](../../changes/021-persistent-agent-handoff/design.md#p0-1)按租户及用户查键。业务版先验证[原成员代次与归属](../design/13-persistent-agent-platform.md#control-identity)，计划、回执和每期任务分开过期 |
| 新入口与普通工具结果通道 | 新 URL 未命中原有选路规则，或者仅供展示的结果经工具回调交给模型 | 分别验证[受限路由](../design/14-a-connector-contracts.md#scoped-entry)和[结果去向](../design/14-a-connector-contracts.md#scoped-output)。关闭 SSE 无法阻止工具内容流回引擎 |
| 共享来源与独立用途 | 日概览的按需刷新结果被组合早报读走，或最后一个用户退出后仍用旧读权续订 | [设备快照](../design/14-d-calendar-reminders.md#snapshot-scope)按采集用途分开，[物理订阅](../design/14-e-feishu-watch.md#subscription-control)按原安装、代次和有效引用维护 |
| 过早确认清理 | 已通过准入的旧模型输出或收件箱写入在清理后提交，旧副本重新出现 | [跨域核对](../design/04-data-lifecycle.md#persistent-scope-reconciliation)同时覆盖孤立会话、零模型工作和在途写。不能用普通 Session 的处置收据替代 |

这些是将当前入口直接用于新增场景时的风险。未对未实现的 Connector 作运行时缺陷判定。

## 2. 有哪些能力只应建设一次

| 已有或拟建的权威 | 复用范围 | 禁止混用的状态 |
| --- | --- | --- |
| 业务系统 | 登录、授权空间、委托、业务规则和业务动作回执、私有收件箱及投递去重 | 渠道身份、机器人安装、连接 ID 都不能独立证明个人读权 |
| Manager | 操作回读、触发、逻辑 Watch、Wait、调度、审批意图、预算和交付。日程与事件共用协调器 | 外部订阅续期不能另建一套业务调度器。业务等待不占用 Runner |
| Runner | 普通会话、模型和工具执行、会话审批、派发证据和用量。直连 MCP 继续按[设计 06](../design/06-mcp.md)运行 | 会话批准不能代替某份文档的读权、长期委托或写入确认。已批准的范围不跨账号沿用 |
| Connector | 托管连接、设备请求、物理订阅、来源同步、短期投影和对外操作回执。提供方差异留在适配器 | 连接状态不能发布业务结果。同步游标、Manager 的应用进度、清理确认分开 |
| Memory 与各自的消费者 | 获准的长期记忆和检索。复用依赖登记、版本复核和独立清理模式 | 设备快照不自动进入 Memory。规则提醒和授权期内的短期查证无需先启用记忆写回 |

[Temporal 活动定义](https://docs.temporal.io/activity-definition)将幂等性列为活动重试的重要前提。本仓已有[领取、许可与核对](../design/13-persistent-agent-platform.md#manager-scheduling)，当前没有引入第二套持久调度器的依据。任务层的重试许可和外部服务实际接受一次写入仍需分别证明。

<a id="providers"></a>

## 3. 连接管理的外部证据

- [Nango 连接会话](https://www.nango.dev/docs/reference/backend/http-api/connect/sessions/create)把临时建连过程与长期连接分离。[同步读取接口](https://www.nango.dev/docs/reference/backend/http-api/sync/records-list)单独管理分页和消费位置。可借鉴短期授权入口和分段消费，外部标签只做映射线索。
- [Composio 多账号指南](https://docs.composio.dev/docs/authentication/managing-multiple-connected-accounts)展示同一工具集可有多账号、显式选择和默认选择。持续任务固定用户确认时的绑定，默认账号变更只影响新选择。
- [MCP 授权](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)和[代理安全](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)要求区分接收资源，处理代理客户端的同意。MCP 服务收到的令牌不可直接转给厂商。[工具描述](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)也不能自证安全。上述资料针对列出的协议版本，不代表所有版本或本仓实际互通情况。
- MCP 的 [2025-11-25 Tasks](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks)描述实验性的远端任务能力。当前[客户端请求白名单](../../packages/core/src/mcp/pool.ts#L153)未提供该能力。日后若接长操作，可把远端操作标识关联到一次调用或 Wait，不能据此替换本地计划、审批和投递事实。
- [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html)说明原生应用授权使用外部用户代理。[RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)讨论刷新令牌保护与轮换，[RFC 7009](https://www.rfc-editor.org/rfc/rfc7009.html)说明撤销传播可能存在延迟。本项目区分停止本地使用、厂商确认和历史副本处置。短期凭据有效不能替代当前委托。

以上项目是设计参考。未评测第三方托管的成本、数据驻留或可用性，也未采用新的运行依赖。

<a id="devices"></a>

## 4. 设备能力如何影响产品承诺

| 外部证据 | 对应约束 |
| --- | --- |
| Apple [EventKit 读取权限](https://developer.apple.com/documentation/eventkit/accessing-the-event-store)、[变化通知](https://developer.apple.com/documentation/eventkit/ekeventstorechangednotification)、[后台推送](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app) | 可只上传忙闲。变化后重新查询窗口，后台唤醒可能延迟或丢失。早报时间是服务端发起判断的时间，无法保证该时刻读取设备 |
| Apple [本地标识](https://developer.apple.com/documentation/eventkit/ekcalendaritem/calendaritemidentifier)及[外部标识](https://developer.apple.com/documentation/eventkit/ekcalendaritem/calendaritemexternalidentifier)与 Google [重复事件实例](https://developers.google.com/workspace/calendar/api/v3/reference/events) | Apple 本地标识在全量同步后可能丢失，系列的外部标识可能相同。Google 的系列标识和原始起始时间可用于该来源的单次关联。不能假定每个设备都提供相同保证 |
| Android [Calendar Provider](https://developer.android.com/identity/providers/calendar-provider)与[周期作业](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work) | 读取受日历权限控制，可按发生实例查询。后台作业受约束和系统优化影响。另验重复例外、进程终止、锁屏、失权和多设备切换，不沿用 iOS 测试结论 |

<a id="sync"></a>

## 5. 云端订阅和增量同步

1. **接收信号。** [Google Calendar 推送](https://developers.google.com/workspace/calendar/api/guides/push)可能先于建连响应到达，换通道存在重叠，消息编号可能跳号，通知也可能丢失。接收方先登记意图，防止早到通知错配。不能用相邻编号证明没有漏件。
2. **同步状态。** [Google 增量同步](https://developers.google.com/workspace/calendar/api/guides/sync)区分本轮分页与下一轮同步位置。令牌失效会出现 `410 Gone`。只把已完整核验的一轮作为新基点，不自动恢复已撤回的范围。服务端重建当前状态无法证明期间所有事件均已交付。
3. **续订与缺口。** [Microsoft Graph 生命周期事件](https://learn.microsoft.com/en-us/graph/change-notifications-lifecycle-events)中，支持的资源可能收到漏件、移除或需重新授权的通知。[Webhook 交付](https://learn.microsoft.com/en-us/graph/change-notifications-delivery-webhooks)也有慢端点限制。按资源声明实际能力，另建到期扫描和缺口核查。Google 或 Graph 的补查机制不能推定为飞书能力。
4. **飞书长连接。** [官方长连接说明](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-)以企业自建应用为例，多个客户端采用集群分发。结合[事件重投规则](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide)，SDK 成功返回之前必须持久保存最少必需信息。不能等模型或所有租户逐一处理完。
5. **飞书实际授权。** [评论机器人示例](https://open.feishu.cn/document/mcp_open_tools/feishu-cli/use-cases/agent-replies-to-doc-comments)核对文档、评论和实际提及对象，并要求具体文档可访问。示例包含自动回复，本项目先做只读通知，回复须独立授权。[飞书任务接口](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/overview)区分应用和个人可见范围。[用户授权刷新](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)要求关注离线访问权限和一次性刷新令牌。三者分别验证。

## 6. 何时可以称为功能完备

- **架构与依赖。** 分工、托管归属和主要失败路径已能指导切片。前台、确定性提醒、单来源模型消费、跨来源组合和对外写入有各自的前提。第二租户、容量与发布另验。 共享改动由[设计 13 的工作表](../design/13-persistent-agent-platform.md#shared-delivery-work)统一列出。
- **证据边界。** [021 行为规格](../../changes/021-persistent-agent-handoff/spec.md)与[验收计划](../../changes/021-persistent-agent-handoff/test-plan.md)限定 13-A 的受理、交接、隔离、外发、结果、预算、入口与恢复范围。不能据此认定试验实现已合入，或将试验结论转移到 13-B 和连接器。
- **进入实施规格前。** 每个来源填写实际端点及身份、授权范围、版本和事件保证、配额、超时、保留与恢复责任。定义操作键、可查状态、错误语义、停用顺序与否定用例。未验证提供方能力时收窄产品承诺。
- **启用前。** 按[14-A 至 14-F](../design/14-connectors.md#roadmap)实测。至少保留无 Connector 回归、同用户跨空间、两租户重名、断线和重投、撤权与发送竞争、备份落后、真实设备和提供方兼容证据。此次仅查阅本地实现、设计和已有记录，未重跑 021、未实测第三方或生产容量。

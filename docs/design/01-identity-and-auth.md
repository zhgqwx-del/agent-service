# 身份与鉴权（agent-service）

> 本文约束已实现的service key、两种user身份模式与owner/scope隔离。具名本地/CI验收及运行版本见 [PROGRESS](../PROGRESS.md)；目标生产身份系统、密钥交付与撤权时效仍待实际环境验收。

## 两个必须分开回答的问题

| 问题 | 谁来回答 | 凭据 | 可否伪造 |
|---|---|---|---|
| **谁在调用**（哪个系统） | 一定是服务端密钥 | `Authorization: Bearer <service api key>` | 持有者具备调用能力，必须保护密钥 |
| **用户是谁**（哪个人） | 取决于租户策略 | `X-User-Id` 头 **或** 端用户自己的 token | 前者由可信后端声明，后者由服务验证 |

把这两个混在一起谈会得出错误结论。service key 回答的是"调用方是哪个租户"，它**不回答**"这是哪个用户"。

## 关键结论：runner 必须自己验证，不能只接收

一个常见的直觉是「让 router 拿到用户登录态，再把身份信息传给 runner，runner 就能鉴权」。这个方向是对的，但落地时有个必须绕开的坑：

**router 转发过来的任何字段，和 `X-User-Id` 一样不可信。** 它走的是内网，谁能直连 runner（同集群的其他服务、被攻破的 pod、错误配置的 Service）就能伪造同样的头。如果 runner 只是"读取 router 转发的身份"，那安全边界就落在了网络可达性上，而不是密码学上。

所以：**runner 是权威**。它要么自己验证端用户 token，要么明确接受"调用方是可信的"这个前提。router负责公共入口、路由及独立管理/内部门禁；普通业务的service/user/scope与资源归属由runner权威验证。router的无业务持久状态不免除其管理面和内部接口鉴权。

（如果将来验证成本高到需要集中做，正确形态是 router 验证后签发一个**短时效、runner 可验签**的内部断言，而不是明文转发一个字段。这条路留着，当前不需要。）

## 两种模式（已实现，按租户配置）

### 1. `trusted_caller`（默认）

```
你们的 App 端 ──登录态──> 你们的后端（BFF）──service key + X-User-Id──> agent-runner
```

- 你们后端用现有登录体系认证用户，然后用 service key 调用本服务，并用 `X-User-Id` 声明代表哪个用户。
- runner 信任这个头，**因为调用方持有只应存在于你们服务端的密钥**。
- 这个模式下允许 `POST /v1/sessions` 指定 `userId`（后端代任意用户操作是它的正常职责）。
- **硬性前提**：service key 绝不能下发到 App / 小程序 / 前端。一旦下发，一把 key 即可读写该租户全部用户数据。部署检查里要有这一条。

### 2. `end_user_token`

```
你们的 App 端 ──端用户 token──> 你们的后端 ──service key + 端用户 token──> router → runner
```

- 调用方除了 service key，还要带上**端用户自己的 token**（默认头 `X-End-User-Token`，可配）。
- runner 验证它，`userId` 从验证结果里取。`X-User-Id` 若同时出现，必须与验证出的 subject 一致，否则 403；单独用 `X-User-Id` 直接 401（不允许静默降级）。
- 这个模式下不允许代别人建会话（`userId` 与验证身份不符 → 403）。
- 两种验证器：

| 验证器 | 适用 | 配置 | 说明 |
|---|---|---|---|
| `jwt` + `jwksUri` | 你们的登录体系签发 JWT（非对称） | `jwksUri` / `issuer` / `audience` / `algorithms` / `subjectClaim` | **推荐**：无需保存该签名私钥；JWKS缓存可减少网络读取，刷新与故障仍须独立处理 |
| `jwt` + `hs256` | JWT 但对称签名 | 同上 + 共享密钥 | 密钥用与 BYOK 相同的信封加密存储，不落明文 |
| `introspection` | 不透明 token（session id 之类） | `endpoint` / `activeField` / `subjectField` / `cacheTtlMs` | 调你们的校验接口；正向结果有缓存（默认 60s），**校验服务不可达时一律拒绝**（fail closed） |

算法在配置中固定以防alg混淆；按策略校验issuer/audience，对token中存在的exp/nbf执行时间校验，容忍时钟偏移默认30s。该说明不把可选claim当作已强制存在。

### 配置方式

管理接口为 `GET/PUT /v1/tenant/auth`，均要求tenant admin scope；普通user身份不授配置写权限。下列只展示非秘密PUT body，实际请求沿[HTTP手册](../operations/http-experience.md)的受保护auth配置与私有response文件流程，避免把key放curl argv、shell历史或终端输出。生成SDK使用相同API合同。

```json
{
  "policy": {
    "mode": "end_user_token",
    "tokenHeader": "x-end-user-token",
    "verifier": {
      "kind": "jwt",
      "jwksUri": "https://auth.example.invalid/.well-known/jwks.json",
      "issuer": "https://auth.example.invalid",
      "audience": "agent-api",
      "algorithms": ["RS256"],
      "subjectClaim": "sub"
    }
  }
}
```

example.invalid仅为形状占位，须由实际身份系统提供真实受控地址；不是可直接执行的配置。

策略是**每租户**的，不是同一tenant中按每把service key切换模式。需要两种信任关系时应先明确tenant与调用方划分。写入后在当前 runner 立即生效，其他 runner 在缓存 TTL（默认 10s）内收敛。

## 隔离行为（两种模式都成立）

- 跨租户：一律 404，与"不存在"不可区分。
- 同租户跨用户：带用户身份时，读写别人的会话是 404。
- 所有 session 级读写都必须带用户身份；没有用户身份时，只有带 `admin` scope 的 service key 才能查看租户级 session 列表或 usage 汇总，不能启动 turn。租户策略、API key、agent 定义和 BYOK 写操作同样要求 `admin` scope。

## 接入参数

启用 `end_user_token` 前，由实际身份系统提供 JWKS/issuer/audience/subject claim，或 introspection endpoint、响应映射与受保护凭据。秘密只进入受保护配置，不粘贴到文档、日志或公共响应。未配置时仍为 `trusted_caller`，service key只放服务端。

## 13-A 控制入口与受管会话（规格已冻结，未实现）

本机隔离试验使用合成身份，Router、Manager、Runner 各一实例。[Manager 控制入口](../../changes/021-persistent-agent-handoff/design.md#p0-7)独立验证调用方、租户、实际用户和操作权限。Runner 全停时，查询、暂停与取消仍逐项核权。鉴权依赖不可用时拒绝请求，不能凭 Router 转发字段放行。私有执行请求另验服务身份、原操作与执行范围，Runner 仍须核验受管会话归属与写权。

[受管会话](../../changes/021-persistent-agent-handoff/design.md#p0-3)由服务端预登记并专用。即使同一用户知道会话标识，也不能通过普通 Session 接口读写、订阅 SSE 或导出候选正文。普通会话的引用写入和用量聚合也须隔离。最小状态或停止权限只给任务标识、控制状态、控制修订与执行关闭标记。读取已验证的结果需独立权限，取回后再核，撤权即丢弃旧视图与正文。13-B 接入真实业务前，另验下述后台委托和[发布、回读权限](13-persistent-agent-platform.md#record-release-authorization)。

13-A 的最小任务视图和[操作回执](../../changes/021-persistent-agent-handoff/design.md#p0-7)分别鉴权。持当前停止权的主体可以查询本人的原停止决定，无须执行授权继续有效。单独保留的回执读取权不能用于重交命令。Router 在分流前保留平台凭据隔离，两端按实际方向和接收方核服务身份。

**方案 C 的增量（规划）。** 原有会话的租户与用户身份仍按现行合同处理。接入公司与个人等多个授权空间时，必须另验预检前选路、当前主体和受众、历史回读与所有外发目的地。普通授权、令牌未过期或同一用户登录均不足以切换数据用途。[设计 14 会话隔离](14-connectors.md#session-isolation) · [凭据归属](14-connectors.md#credential-ownership) · [14-A 逐跳身份与授权](14-a-connector-contracts.md#identity)

<a id="background-delegation"></a>

## 持久任务的后台委托（规划）

用户确认长期目标时，由业务授权方登记当前委托，绑定租户、实际用户、业务授权空间、成员代次、数据主体、场景和计划版本、用途、允许的数据类别及动作、受众和期限。命令和回执按[原归属与当前权限](13-persistent-agent-platform.md#control-identity)核对。Manager 持久保存可撤销委托的引用。服务间认证用于证明调用者，Runner 与 RecordService 按各自接点独立核对本次实际主体、用途及委托状态。 [设计 13 多租户授权](13-persistent-agent-platform.md#6-多租户配置与身份)

建议后台工作按本次执行取得短期凭据，令牌的 audience 绑定受信接收服务。用于获取凭据的引用不能单独打开数据读取。用户登录 token、普通 `trusted_caller` 身份和现有正向 introspection 缓存均只在各自合同下使用。后台取数、实际派发、发布、通知和后台回读各自核对当前委托及适用的来源用途。用户自行查看已发布报告，按当前业务读取权限和来源用途及修订裁决。已撤权的委托拒绝新消费，权威暂不可用时按方案等待、拒绝或保持待核。在途工作由原派发身份结算，控制查询仍按当前独立权限提供已获准的最小状态。 [端到端撤权边界](13-persistent-agent-platform.md#record-data-access)

纯展示偏好保留在呈现配置中，无需为其更换后台委托。计划换版时，授权维持或收紧，由业务授权方验证后将有效委托绑定到新版本。扩大用途、数据范围、频率、动作、受众或预算，须在新范围生效前取得用户确认。缺少有效委托时新版本保持待授权，已关闭的旧版本及其短期凭据不能继续准入。

[发现与观察](13-persistent-agent-platform.md#discovery-delegation)按来源、用途和接收方分别授权。Manager 后台取证、Runner 入模、写入记忆、外部搜索和通知不能相互代授。Manager 与 Runner 各自登记消费身份。撤权后仅保留完成[失效核对和清理](13-persistent-agent-platform.md#memory-invalidation)所需的受限权限。登记委托的回包迟到时还须[重新核实原确认](13-persistent-agent-platform.md#watch-and-suggestion)，不能自动启用计划。

实施前确定由谁签发、交换、撤销，以及撤权到达各关口的证据和时效。至少验短期凭据仍未到期但委托已经撤回、跨租户/记录主体/场景重放、权威暂不可用，以及取数和投递之间的授权变更。换版后新委托未生效、旧委托迟到时，核对两版均无新派发。 [当前来源撤权边界](11-source-context-invalidation.md#scope) · [执行与在途结算](13-persistent-agent-platform.md#execution-recovery)

## 实现与验收边界

实现入口为 [auth](../../apps/agent-runner/src/auth.ts)、[policy](../../apps/agent-runner/src/auth-policy.ts)和[end-user verifier](../../apps/agent-runner/src/end-user-auth.ts)。[auth.test.ts](../../apps/agent-runner/test/auth.test.ts)及[auth-hardening.test.ts](../../apps/agent-runner/test/auth-hardening.test.ts)覆盖身份、算法、隔离、缓存与失败拒绝；实际通过范围以[正式验收](../PROGRESS.md)为准，不固化旧测试数量。

现有实现/验证缺口，需单独安全审查：auth-policy的配置guard只做HTTPS、无内嵌凭据与公网预检；end-user-auth默认fetch连接没有本项目受控socket pin，introspection请求也未显式禁止redirect。JWKS转发固定JOSE提供的request options，不能据本文件推断其完整redirect策略。安全目标仍是每次实际连接目的地验证、凭据目的隔离和受控重定向，当前行为不作为被认可的安全合同。

既有auth/auth-hardening具名范围证明身份/算法/隔离及配置时URL拒绝；主要本地IdP fixture注入宽松guard，不能借用MCP或web_fetch原生socket验收证明此路径。该缺口未做攻击复现或根因定级，本轮源码不动；需另行安全审查与定向验证，真实IdP兼容/撤权传播/生产网络仍待目标环境验收。

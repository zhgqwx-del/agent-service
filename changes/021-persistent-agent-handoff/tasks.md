# 13-A 持久受理与执行交接任务

## 实施方案

**[13-A 实施规格已冻结](change.md#freeze-review)，尚未实施。** [规格](spec.md)、[技术设计](design.md)和[验收计划](test-plan.md)限本机受控试验。开发另行授权，届时从 T-01 绑定实际基线和隔离资源。

拟新增独立的 `agent-manager` 控制进程，负责 Task、Run 意图、领取、暂停和许可。Router 按路径转发，Runner 继续掌握会话写权、执行收据和原派发结算。控制事务不跨网络等待。任一侧缺少可核证据时，先核对原操作，禁止用新键试发。正式双角色交付、现有普通会话和点滴集成保持原合同。

## 分步实施

每步先按关联 AC 补用例，再实现。由 root 在可运行的旧实现核对预期差异，记录原行为。新角色尚无入口时注明基线限制，不能把导入失败当作回归用例命中。改动后先做类型检查和定向复验，触及 SQL、事务、鉴权、删除或隔离时当轮补真实服务的竞争、回滚及隔离负例。命令和证据要求见[分层验证](test-plan.md#verification-layers)。

- [ ] **T-01 准备可复现实验。** 记录确认的候选和隔离资源，按[容量与时间分组](test-plan.md#边界与测量)备齐合成主体、专用会话、独立进程和结果样本，固定各层并发与期限，分别采集许可、实际传输、实收和普通事件发布。分开准备确定性时间样本、真实锁屏障以及跨受测进程重启保留的实收计数与独立当前证据。先验证普通 Session、SSE、Gateway 和 schema 基线。测试控制点限于隔离夹具，事务裁决仍用库时钟。
- [ ] **T-02 分开写权和恢复边界。** 依赖 T-01。在控制库和 [Runtime 存储](../../packages/store/src/mysql/)分别定义迁移、权限、严格启动核验和恢复前置条件。核对授权与主体状态的独立写权、空库、既有库升级、错配及旧快照拒绝。覆盖仅撤权而任务记录不变的回退，后续每增加一种持久事实都要补相应恢复用例。[P0-8](design.md#p0-8) · [REQ-MGR-008](spec.md#req-mgr-008) · [AC-MGR-022](spec.md#ac-mgr-022)、[AC-MGR-023](spec.md#ac-mgr-023)、[AC-MGR-024](spec.md#ac-mgr-024)
- [ ] **T-03 经 Router 受理和查回。** 依赖 T-02。先关闭实际派发，在 [Router](../../apps/agent-router/src/app.ts) 区分受管和普通入口，由 Manager 独立鉴权。三类交互各建 Task，原操作与首次工作意图同事务提交。落实独立回执读取权、只读查回、暂停、取消和草稿到期，核对同键争用最后一格、控制命令等锁后查重、冲突及提交不明。在 Manager 串行裁决首次受理资格与旧代关闭，接入 Runner 执行收据后复验迟到请求。[P0-1](design.md#p0-1) · [REQ-MGR-001](spec.md#req-mgr-001) · [AC-MGR-001](spec.md#ac-mgr-001)、[AC-MGR-002](spec.md#ac-mgr-002)、[AC-MGR-003](spec.md#ac-mgr-003)
- [ ] **T-04 隔离受管会话。** 依赖 T-02。预登记全新专用 Session，在 [Runner 接口](../../apps/agent-runner/src/app.ts)、[SessionHost](../../packages/core/src/session/host.ts) 和存储查询处落实普通读写、观察和生命周期边界，在分片、持久提交与孤儿修复时阻断普通事件发布和原生聊天镜像。在用量聚合前排除受管记录，核查父会话引用、Blob 和证据读取。启用普通会话正例后验证同主体和错主体访问。[P0-3](design.md#p0-3) · [REQ-MGR-003](spec.md#req-mgr-003) · [AC-MGR-007](spec.md#ac-mgr-007)、[AC-MGR-008](spec.md#ac-mgr-008)、[AC-MGR-009](spec.md#ac-mgr-009)
- [ ] **T-05 限定入口及私有交接。** 依赖 T-03、T-04。明确各方向身份和方法，拒绝不兼容版本，保留入口凭据隔离，禁止受管请求跟随重定向。结合 [Owner 观察](../../apps/agent-router/src/registry.ts) 落实独立的 `ObserveTarget`，在执行提交重核启动身份与 Runner 写权。区分最小状态、停止与结果读取权限，验证受控客户端丢弃跨主体或旧视图的迟到响应。控制流量从反代到数据库保留容量，分开验证执行、控制与普通路径就绪。[P0-7](design.md#p0-7) · [REQ-MGR-007](spec.md#req-mgr-007) · [AC-MGR-019](spec.md#ac-mgr-019)、[AC-MGR-020](spec.md#ac-mgr-020)、[AC-MGR-021](spec.md#ac-mgr-021)
- [ ] **T-06 约束预算和排队。** 依赖 T-03。按 Task 核对全部 Run 的占用、已耗和待核用量，原子限制并发、积压及尝试。分别验证三层容量、执行和核对租约、原名额重领、退避及人工待核。按实际受理、派发与排空证据处理容量拒绝、到期及释放。通过 T-07 至 T-09 后再核真实结算。[P0-6](design.md#p0-6) · [REQ-MGR-006](spec.md#req-mgr-006) · [AC-MGR-016](spec.md#ac-mgr-016)、[AC-MGR-017](spec.md#ac-mgr-017)、[AC-MGR-018](spec.md#ac-mgr-018)
- [ ] **T-07 裁决唯一派发。** 依赖 T-05、T-06。绑定逻辑动作、Run、领取世代及 Runner 启动身份，由双方从实际输入及核准配置重算摘要，将封闭与执行登记、Turn 创建绑定、准备及外发标记串行化。分别记录封闭和实际排空，登记执行后才能申请最终许可。与暂停和取消并发验证，按证据区分沿原键核对、关联尝试和待核。此步先验证许可及恢复状态，待 T-08 接通外发后复核实收。[P0-2](design.md#p0-2) · [REQ-MGR-002](spec.md#req-mgr-002) · [AC-MGR-004](spec.md#ac-mgr-004)、[AC-MGR-005](spec.md#ac-mgr-005)、[AC-MGR-006](spec.md#ac-mgr-006)
- [ ] **T-08 打通受限执行。** 依赖 T-07。在 Host、[Pi](../../packages/core/src/engine/pi.ts) 与 [Provider](../../packages/providers/src/service.ts) 强制短文本、固定无工具和 FakeVendor。拒绝扩展、摘要与备用模型路径，在最终许可和可能外发标记之后接入 `CheckDispatch`，在单次传输处复核活体期限、写权和 Gateway 约束。[P0-4](design.md#p0-4) · [REQ-MGR-004](spec.md#req-mgr-004) · [AC-MGR-010](spec.md#ac-mgr-010)、[AC-MGR-011](spec.md#ac-mgr-011)、[AC-MGR-012](spec.md#ac-mgr-012)
- [ ] **T-09 交接结果和结算。** 依赖 T-08。只应用经校验的完整成功结果，幂等推进 Task。将旧执行的在途结算与当前任务推进分开，复验失权、截断、断连、核对换代、应用与取正文时撤权及重启恢复。复验未许可回调与唯一结算、M5 与排空两种顺序、保留期届满和额度归还。[P0-5](design.md#p0-5) · [REQ-MGR-005](spec.md#req-mgr-005) · [AC-MGR-013](spec.md#ac-mgr-013)、[AC-MGR-014](spec.md#ac-mgr-014)、[AC-MGR-015](spec.md#ac-mgr-015)

## 集成与退出

- [ ] **T-10 联合复验。** T-01 至 T-09 完成后，root 通过实际入口复跑全部 24 项 AC，逐个执行正反例和竞争顺序，重点交叉注入停服、资源满载、许可丢响应和单侧或双侧旧快照故障，解除故障屏障并排空迟到请求后，核对重启前后的累计传输、总实收及原派发结算。只通过单个组件不得开启完整路径。
- [ ] **T-11 冻结受测代码候选。** root 核对当前目标分支及受测字节，执行[验收计划](test-plan.md#verification-layers)列明的适用门禁，在[验收记录](verification.md)按 AC 绑定结果与未验范围。候选发生实质变化后复验。门禁失败或缺证保留待验状态。
- [ ] **T-12 交付评审。** 按[工程约定](../../docs/engineering.md)同步实际交付的规范、操作和兼容边界。第三角色正式制品、公开 SDK、真实点滴授权与通用发行各按后续范围评审。提交、推送、环境及费用操作沿当轮授权。

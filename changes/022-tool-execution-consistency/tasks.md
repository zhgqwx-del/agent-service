# 022 实施任务

## 实施方案

**P0-0 已完成文档定稿。** 2026-12-29 用户要求直接完成 D1～D4 并保持代码不变。以 [022 v1](change.md#freeze) 为后续实施依据。P0-1～6 均未开始。

每个实现切片先由 root 绑定受测字节、运行修复前对照，确认能捕获指定差异并保留健康路径，再用相同输入验证实现。新增协议只在支持的版本上验证正例。权限、预算和超时门禁不得因兼容或联调而放宽。

<a id="exit"></a>

## P0-0 退出与交接

| 任务 | 已定稿的内容 | 开发时验证 |
| --- | --- | --- |
| T-00a 身份与关联 | [D3 键、摘要及查询顺序](design.md#intake) | 同键并发、重送、过期和未知 |
| T-00b 裁决与兼容 | [D2 入口、拒绝语义与失败恢复](design.md#client) · [调用方行为](ux-design.md) | 旧端、权限、关闭和失主 |
| T-00c 模型协议 | [D1 允许表与上限](design.md#wire) | 实际适配器、请求体、边界和费用 |
| T-00d 数据与迁移 | [D4 唯一约束、锁序与补查界限](design.md#storage) · [旧数据处置](design.md#upgrade) | 首次变更即验真实 MySQL、DDL、权限、锁等待和升级 |
| T-00e 夹具 | [修复前记录](verification.md)及[固定输入、故障点与对照](test-plan.md#cases) | 在对应阶段写可执行用例，验证预期差异 |
| T-00f 验收 | [8 项需求和 20 组 AC](spec.md)，按下表首验与复验 | 证据缺口按原编号登记，不以文档代替实测 |

**下一步仅在获准开发后开始 P0-1。** 先用合成流和内存传输为 AC-15-11、15 建立正常、冲突终止、重复取用、用量矛盾四组对照，再接入原操作、步骤唯一性与预留。P0-1 验证启动至摘要的最短派发路径，不提前展开动态端、完整压缩或跨进程恢复。若实测推翻某条决定，只重开该决定和关联场景。

## 后续实施顺序

全部未开始。右列按 [AC-15 用例](test-plan.md#cases)尾号列出当阶段新增证据与复验，跨阶段项目保留前序结果。

| 阶段 | 依赖与交付 | AC-15 尾号 |
| --- | --- | --- |
| P0-1 派发和入站 | Provider、Pi、Host、Store 先完成请求与原操作登记、候选互斥、响应校验、实际传输及唯一结算。先实现模型预留未发状态与迁移核验。此阶段只验证调用批次的门禁与映射，尚不能宣称端到端恢复。 | 01、09、10、11、15、16、18、20 |
| P0-2 调用、审批和子树 | 接入持久调用、规范参数与即时错误替换，裁决取消、许可和未决动作。复验已提交意图与原批次一致，再联验 MCP、Hook、根子接管、旧审批和升级。 | 01、02、04、07、09、10、11、12、13、14、15、18、19、20 |
| P0-3 消费与历史 | 复用派发证据，落实插话顺序、同序组有界读取、精确配对和快照预算。重读实际序列化结果，先证实切点可由水位表达。 | 02、03、06、07、08、09、12、17 |
| P0-4 动态协议与调用方 | Router、Runner、SDK 与子任务链协商启动、审批、领取、收件、查证。验证旧端、撤权、忙时折入、连续等待、跨调用未决与容量释放。 | 04、05、07、10、13、14、19 |
| P0-5 压缩和重读 | 将原操作接到自动与显式压缩全路径，验证结束、完整预算、角色、快照、水位和各失效点，比较重建后真实出站。 | 02、03、06、07、08、09、15、16、17 |
| P0-6 联合交付 | 同一候选验证双 Store、真实服务、Router/Runner、SDK、冷重启、接管、升级、回滚与恢复。回写现行规格和可核证据 | 01～20 |

<a id="checks"></a>

## 后续验证入口

以下命令已对照 [package.json](../../package.json) 和[分层验证说明](../../docs/operations/development-and-ci-guide.md#6-分层验证路径)。已有套件可作扩展入口，当前不覆盖全部新增断言。本轮未运行。

- 每个代码切片先 `pnpm typecheck`，再按影响执行定向用例。P0-1 从 `pnpm test packages/core/test/host-provider-admission.test.ts packages/core/test/pi-provider-request.test.ts`、`pnpm test:provider-gateway`、`pnpm test:provider-fallback` 及预留测试开始。
- P0-1、P0-2 涉及预留、权限与事务就执行 `pnpm test:subagents`、`pnpm test:subagents-mysql`，并补所改关系的真实 MySQL 并发、拒绝、回滚与隔离负例。P0-2 联动 `pnpm test:hooks`、`pnpm test:tenant-hooks-mysql`、`pnpm test:mcp`、`pnpm test:mcp-mysql` 和 `pnpm test:subagents-cluster`。
- P0-3、P0-5 从 `pnpm test packages/core/test/compact.test.ts packages/core/test/host-skills.test.ts packages/core/test/host.test.ts` 和 `pnpm test:skills-mysql` 扩展。P0-2、P0-4 变更协议时同步 `pnpm check:api`、`pnpm check:sdk`、`pnpm test:runtime-extensions` 和集群新旧端用例。
- 真实服务须先确认独占资源和身份。涉及 SQL、事务、授权、生命周期、迁移或删除的变更立即做相关真实服务验证。P0-6 按仓库要求在冻结候选上运行 `pnpm verify`、适用的 `scripts/local-service.sh verify-s3` 及完整 CI 门禁。生产、设备与真实模型另列预算和验收，不能由合成样例代替。

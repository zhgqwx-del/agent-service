# 022 验收记录

**P0-0 文档已定稿。AC-15-01～20 全部待实现、待产品验收。** 本页区分研究中的一次性观察、文档静态核对与将来候选的运行证据。验收口径见[规格](spec.md)、[验收计划](test-plan.md)和[阶段任务](tasks.md)。

## 修复前证据索引

2026-12-28 至 29（本机 PST），前序复核由 root 在本地 `main / 1cc0ca457cddeaf13751f6f73dad3ab2e5c3b3f6` 加当时工作树上取得。Node.js 24.21.0、tsx/esm，涉及 Pi 时为 0.87.0。下表为合成输入的已有观察。具体配置、正常对照及步骤见各篇。临时探针没有作为测试文件纳入仓库，也没有冻结当时全部源码与运行快照，不能将结果直接绑定到后续开发 SHA。

| AC-15 尾号 | 来源与层次 | 已观察的修复前差异 |
| --- | --- | --- |
| 01～06、09、10、20 | [19～27 原始对照](../../docs/research/README.md#runtime-tool-findings) | 重号可能改变调用关联、历史、Skill、审批与预算。普通及子任务动态回包可命中后继等待。观察与目录的完整组合未实测 |
| 07、08、11～19 | [28～34 补充对照](../../docs/research/README.md#runtime-boundary-findings)及 [20](../../docs/research/20-dynamic-tool-late-results.md)、[21](../../docs/research/21-steer-compaction-boundary.md)、[24](../../docs/research/24-steer-consumption-order.md) | 不完整参数仍可执行，取消与批准竞争、未发记账、已发漏账、插话错位、摘要和子树接管均有异常。换号后再次等待未证明重复外部效果 |
| 01、09、11、15 | [35](../../docs/research/35-provider-conflicting-termination.md)、[36](../../docs/research/36-provider-usage-frame-integrity.md) 合成 SSE | 截断或过滤后再报工具结束可执行 A。用量 2+1 可被不完整尾帧改成 1+0 |
| 07、13、18 | [37](../../docs/research/37-approval-cancel-steer-race.md) 实际 Host 与内存事件总线 | 取消已返回后两种插话仍能提交，事件顺序为决定、插话、结束。未消费正文进入下一轮。子树组合仍待验 |
| 15、16、19 | [38](../../docs/research/38-auto-compaction-idempotency.md) 普通启动与自动摘要 | 同键重送空白摘要累计请求 3 → 4 → 5，主用户项数量不变。成功对照 3 → 5 → 5 |
| 10、15、18 | [39](../../docs/research/39-subagent-provider-reservation.md) 根子任务及模拟最后一次授权拒绝 | 子模型发送和账本均为 0，预留仍转未知，整组触发成本停止 |
| 02、09、12 | [40](../../docs/research/40-immediate-tool-result-mismatch.md) 唯一 ID，持久上限 256 字节 | 即时校验失败零执行，实时下一步工具正文长 1,191，持久化与下一轮均为 85 个字符 |
| 15、16 | [41](../../docs/research/41-provider-request-reuse.md) 直接重复调用普通请求对象 | 同一对象串行和并发各自都能进入两次内存传输。没有证明 SDK 自动重试 |
| 03、08 | [19](../../docs/research/19-tool-result-history-mismatch.md)、[21](../../docs/research/21-steer-compaction-boundary.md) 合成规划输入 | 同序切点 ABC 与 CDE 重叠，改 D 序号后 ABC 与 DE 分离。完整读写链和跨页仍待验 |
| 14、18、19 | [31](../../docs/research/31-dynamic-tool-declaration-authority.md)、[34](../../docs/research/34-subagent-approval-takeover.md)、[20](../../docs/research/20-dynamic-tool-late-results.md) 静态检查 | 旧审批端、存量终态的残留待办和 TTL 后未决动作待做跨端、迁移和重启验证，未声称复现 |

## P0-0 初稿阶段的检查与未验边界

- 2026-12-29 由 root 核对[本地基线及继承范围](change.md)、设计与研究链接、AC 对应、阶段覆盖和命令入口。`git diff --check` 和 `git diff --cached --check` 退出 0。另按本轮 49 份 Markdown 检查本地引用、锚点、行号范围、表格与围栏，包含未跟踪文件。23 篇研究均可追到设计、验收计划和进度。8 项需求和 20 组 AC 双向对应，P0-1～5 分组与 TODO 一致。`PROGRESS` 中 5 处指向原主机私有交接的引用本机不可访问，已核为 HEAD 既有记录，保留原路径。未改产品和测试代码，未重新执行上述探针。
- 未选定实施候选，未运行类型检查、构建、单元及集成测试、数据库迁移、CI、网络联调或真实模型。既有失败与验收范围见 [PROGRESS](../../docs/PROGRESS.md)。新主机未持有原本机证据，原验收未独立复核。
- 后续由 root 在[首次涉及阶段](tasks.md#checks)先补修复前对照，再按同一输入记录实现结果。每个子场景须绑定 REQ、AC、实际用例、故障位置、源码字节、环境、命令、退出状态、预期、实测与报告，保留失败和缺证。重验时保留原报告和差异。P0-6 另列统一候选完整门禁及仍未覆盖的生产范围。

## P0-0 定稿记录

2026-12-29（本机 PST），root 在[原工作树](change.md)按用户指示仅收口 [D1～D4](change.md#questions)。[022 v1 快照](change.md#freeze)只绑定文档。定稿时检查更新文件的本地引用、锚点和行号范围，核对 8 项需求、20 组 AC、[四项决策的输入与判据](test-plan.md#decisions)以及实施阶段一致性。原主机私有交接引用仍有 5 处在本机不可用，保留既有证据边界。

单次 SSE 事件与总体字节上限、协议入口、预留终态及边缘读取策略均为实施要求。尚无该版本的运行证据。P0-1 获准后先按 [T-00 交接](tasks.md#exit)绑定实际代码候选及修复前后结果。本次未写或执行产品测试，未调用真实模型、运行迁移、构建或 CI。

<a id="source-lines"></a>

## 冻结文档与仓库源码的行号对照

文档交付前，已刷新 `origin/main`，与本地 `main` 同为 `1cc0ca4`。本次只提交文档，未纳入 13-A 实现、测试及验收记录。[022 v1](change.md#freeze) 六份文件保留定稿时的原始字节。下表列出因工作树差异而移动的引用，箭头右侧指向基线中的对应代码，供单独检出时查阅。

| 文件 | 定稿行号 → 基线行号 |
| --- | --- |
| `apps/agent-router/src/app.ts` | 2126 → [2123](../../apps/agent-router/src/app.ts#L2123) |
| `apps/agent-runner/src/app.ts` | 1396 → [1377](../../apps/agent-runner/src/app.ts#L1377)、1414 → [1395](../../apps/agent-runner/src/app.ts#L1395)、1529 → [1510](../../apps/agent-runner/src/app.ts#L1510) |
| `packages/core/src/engine/pi.ts` | 157 → [135](../../packages/core/src/engine/pi.ts#L135)、171 → [149](../../packages/core/src/engine/pi.ts#L149)、244 → [215](../../packages/core/src/engine/pi.ts#L215)、407 → [377](../../packages/core/src/engine/pi.ts#L377)、408 → [378](../../packages/core/src/engine/pi.ts#L378)、488 → [455](../../packages/core/src/engine/pi.ts#L455)、499 → [466](../../packages/core/src/engine/pi.ts#L466) |
| `packages/core/src/session/host.ts` | 410 → [398](../../packages/core/src/session/host.ts#L398)、579 → [544](../../packages/core/src/session/host.ts#L544)、1487 → [1446](../../packages/core/src/session/host.ts#L1446)、2592 → [2504](../../packages/core/src/session/host.ts#L2504)、3428 → [3316](../../packages/core/src/session/host.ts#L3316)、3720 → [3594](../../packages/core/src/session/host.ts#L3594)、3745 → [3619](../../packages/core/src/session/host.ts#L3619)、3799 → [3671](../../packages/core/src/session/host.ts#L3671)、3931 → [3802](../../packages/core/src/session/host.ts#L3802)、4138 → [4009](../../packages/core/src/session/host.ts#L4009)、4401 → [4267](../../packages/core/src/session/host.ts#L4267)、4409 → [4275](../../packages/core/src/session/host.ts#L4275)、4428 → [4294](../../packages/core/src/session/host.ts#L4294)、4966 → [4825](../../packages/core/src/session/host.ts#L4825) |
| `packages/providers/src/service.ts` | 1336 → [1277](../../packages/providers/src/service.ts#L1277) |
| `packages/store/src/mysql/session-authority.ts` | 237 → [220](../../packages/store/src/mysql/session-authority.ts#L220) |
| `packages/store/src/mysql/store.ts` | 18100 → [18069](../../packages/store/src/mysql/store.ts#L18069)、21641 → [21610](../../packages/store/src/mysql/store.ts#L21610)、46651 → [46411](../../packages/store/src/mysql/store.ts#L46411)、47332 → [47083](../../packages/store/src/mysql/store.ts#L47083)、60267 → [60009](../../packages/store/src/mysql/store.ts#L60009) |

工作树 `schema-runtime-privileges.ts:122` 的试验权限辅助函数不在基线内。仓库中的[运行权限核验入口](../../packages/store/src/mysql/schema-runtime-privileges.ts#L121)可用于对照。行号对应只帮助定位，不能据此将工作树观察视为基线或后续版本的验收结果。

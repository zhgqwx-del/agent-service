# 022 普通 Runtime 工具执行、模型派发与上下文一致性

**P0-0 已定稿，设计 15 与变更 022 阶段性收口。** [四项决策](#questions) · [022 v1 冻结范围](#freeze) · [暂缓的实施任务](tasks.md)。P0-1～6 均未启动，已知问题仍待修复。

设计 13 和 14 的工作安排见[进度页](../../docs/PROGRESS.md#personal-agent-design-priority)。将来复用受影响的普通 Runtime 能力前，按[接入边界](../../docs/design/15-tool-execution-consistency.md#integration)核对相关验收项。研究 19～41 不再全面复核。若出现[影响既定规则的新证据](../../docs/PROGRESS.md#tool-history-follow-up)，只重看涉及的决定与场景。启动开发须另行确认。

## 目标与范围

以[研究 19～41](../../docs/research/README.md#runtime-tool-findings)为输入，补齐普通会话、轻池子任务、审批、动态工具、MCP、Hook、Skill、Blob、主模型及摘要模型的执行证据。已有服务角色、租户隔离、受管专用通道和权限边界不变。无工具路径也要验证模型派发、未消费输入与摘要。暂不扩展 13-A、13-B、外部连接器能力或生产承诺。

先看[行为规格](spec.md)和[调用方可见结果](ux-design.md)，再查[协议和持久化](design.md)、[夹具及验收计划](test-plan.md)。[阶段交接](tasks.md#exit)列明定稿范围与实施验证责任。实际结论只写入[验收记录](verification.md)，阶段进度见 [PROGRESS](../../docs/PROGRESS.md#tool-history-follow-up)。

## 开发与交付基线

- 沿用本地 `main / 1cc0ca457cddeaf13751f6f73dad3ab2e5c3b3f6`。初稿开始时暂存区为空，有 46 个已跟踪修改、84 个未跟踪文件，包含 13-A 在途源码、试验与研究文档。保留现有工作树。定稿开始时继承 46 个已跟踪修改与 98 个未跟踪文件，无暂存项。仅检出 HEAD 无法还原前序观察。
- 本地跟踪引用 `origin/main` 当时指向同一 SHA，未刷新远端。定稿时无合入或交付操作，后续按[Git 工作方式](../../docs/stdd/git-workflow.md)另核目标、同步状态和实际受测字节。不得把本基线称为产品验收候选。
- 当前行为仍以[现行规格索引](../../specs/README.md)、[OpenAPI](../../packages/protocol/openapi.json)和已有合同为准。增量规则在本变更中定稿，尚未回写已交付规格。

## 规范变更

保持[设计 15](../../docs/design/15-tool-execution-consistency.md#acceptance)的 20 个场景号。下表按需求列出交集，同一场景可能同时验证多项规则。

| 需求 | 当前缺口 | 拟修改的规则 | AC-15 尾号 |
| --- | --- | --- | --- |
| [REQ-15-01](spec.md#req-15-01) | 调用可在组装时合并，冲突的终止帧仍可能被执行 | [响应与批次](../../docs/design/15-tool-execution-consistency.md#provider-boundary) | 01、09、11 |
| [REQ-15-02](spec.md#req-15-02) | 外部号跨步重用，错误正文、审批值与执行历史可不同 | [调用与规范结果](../../docs/design/15-tool-execution-consistency.md#settlement) | 02、04、10、12、20 |
| [REQ-15-03](spec.md#req-15-03) | 已见申请仍可能不能答复，取消后插话仍可入库 | [审批与关闭](../../docs/design/15-tool-execution-consistency.md#approval-lifecycle) | 04、07、13、14、18 |
| [REQ-15-04](spec.md#req-15-04) | 同名声明或同号回包可能指向后继执行 | [动态领取与业务动作](../../docs/design/15-tool-execution-consistency.md#dynamic-waits) | 05、14、19 |
| [REQ-15-05](spec.md#req-15-05) | 未发可能写账，重复传输和用量冲突无法从最终对象辨别 | [模型派发与结算](../../docs/design/15-tool-execution-consistency.md#transport-evidence) | 01、11、15、16 |
| [REQ-15-06](spec.md#req-15-06) | 拒绝可能留下未知预留，子任务已结束仍有待办 | [预留与接管](../../docs/design/15-tool-execution-consistency.md#takeover) | 10、15、18 |
| [REQ-15-07](spec.md#req-15-07) | 消息按提交顺序重建，快照和孤立结果可能串用 | [历史、消费与快照](../../docs/design/15-tool-execution-consistency.md#history) | 02、03、06、07、09、17 |
| [REQ-15-08](spec.md#req-15-08) | 用水位重读可能交叠，主 Turn 尚未建立时同键可重派摘要 | [压缩与前置操作](../../docs/design/15-tool-execution-consistency.md#summary-settlement) | 03、08、15、16、17 |

<a id="questions"></a>

## D1～D4 决策记录

2026-12-29（本机 PST）用户要求停止全面复核，直接完成四项决策和规格定稿，先不修改代码。下表记录 022 v1 选定的工程取舍。定稿范围限本次实施规格。

| 决策 | v1 规则与代价 | 责任及首验 |
| --- | --- | --- |
| [D1 模型协议](design.md#wire) | 仅现有 Chat Completions，单候选、唯一终止、累计用量。未声明的转换和不完整响应可能从原来的可执行变为拒绝。请求对象与逻辑步骤均只允许一次真实传输 | Provider / Pi，REQ-15-01、02、05。P0-1 核流和费用，P0-2 核最终值 |
| [D2 客户端](design.md#client) | 普通对话保留。动态执行、扩展审批与显式压缩使用独立版本入口，旧端不获扩大授权。旧执行端须升级并排空 | 协议 / SDK，REQ-15-02～04。P0-2 核决定，P0-4 核端到端，P0-5 核显式压缩 |
| [D3 原操作](design.md#intake) | 用现有幂等键提前绑定可能付费的摘要。无键不隐式生成摘要，超限可能在发送前拒绝。已结普通收据按原期限，未决不因到期解锁 | Runtime，REQ-15-04、05、08。P0-1 核登记，P0-2、4 核动作，P0-5 核恢复 |
| [D4 存储](design.md#storage) | 只补前置操作、派发和调用关联，模型未发独立终态。沿用原写权与事务。窗口外只读一行边界元数据，证据不足时舍弃残组或停止压缩 | Store，REQ-15-02、03、05～08。P0-1 起按首次涉及阶段验真实服务 |

<a id="freeze"></a>

## 实施基线 022 v1

范围为[设计 15](../../docs/design/15-tool-execution-consistency.md)、[规格](spec.md)、[技术设计](design.md)、[调用方行为](ux-design.md)、[实施任务](tasks.md)和[验收计划](test-plan.md)。决策细节以本变更技术设计为准，8 项需求与 20 组 AC 保持原编号。文档冻结不改变现行接口、实施授权、生产门禁或既有验收。实际开发另绑代码候选。若执行次数、权限、费用、保留或迁移语义变化，只重开受影响的决定与 AC 并更新版本。例行实现与新增测试归相应切片。

**文档快照。** [源码行号对照](verification.md#source-lines)列出仅检出文档时的对应位置。 六份文件的清单摘要为 `3a85af870599810d4df64407d73746c9148e3556303547edfe6da30ab630a02a`。在仓库根目录按以下顺序复算。变更入口和验收记录不计入摘要，后续追加验证结果无需改动冻结内容。

```sh
shasum -a 256 docs/design/15-tool-execution-consistency.md \
  changes/022-tool-execution-consistency/design.md \
  changes/022-tool-execution-consistency/spec.md \
  changes/022-tool-execution-consistency/tasks.md \
  changes/022-tool-execution-consistency/test-plan.md \
  changes/022-tool-execution-consistency/ux-design.md | shasum -a 256
```

## 关联讨论与 ADR

本次讨论依据为用户对 P0-0 规格定稿的要求、[七项复核及四个边界](../../docs/research/README.md#runtime-preflight-findings)和[设计 15](../../docs/design/15-tool-execution-consistency.md)。按[决策记录约定](../../docs/stdd/decisions-and-discussions.md)将跨专题的长期规则放在相应设计中。未另立已批准 ADR。[变更 021](../021-persistent-agent-handoff/change.md)有独立的冻结记录，不能替代本次确认。

## 依赖与发布

变更依赖现有 Host、Pi、Gateway 和两种 Store。先在首次涉及的阶段验证真实授权、事务和恢复，再进行同候选联验。若改变触发器或协议，需先完成清点与客户端过渡，排空旧写入者和事务，独立迁移、核验后仅启动新写入者。失败停写并向前修复。详见[数据设计](design.md#upgrade)。

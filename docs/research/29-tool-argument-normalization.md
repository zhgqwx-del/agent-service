# 29 Pi 参数规范化后，审批与执行值偏离持久记录

**已在单次、唯一 ID、无 Hook 的调用中复现，尚未修复。** 审批和工具执行看到相同参数，持久调用项及两次后续模型请求却保留了转换前的值。本例未出现执行未经批准参数的现象。[设计 15](../design/15-tool-execution-consistency.md#execution) · [后续跟踪](../PROGRESS.md#tool-history-follow-up)

2026-12-28（本机 PST），`main / 1cc0ca4` 加当时工作树。Node.js 24.21.0、`tsx/esm`、Pi 0.87.0，普通 SessionHost、内存 Store、实际 ProviderService 和 PiEngine。仅使用内存 `fetch` 与本地工具，无网络、真实模型或数据库。[环境与证据边界](README.md#runtime-tool-findings)

## 1. 对照批准前后和两次实际请求

参照[合成流和请求捕获](../../packages/core/test/host-provider-admission.test.ts#L31)与[批准流程](../../packages/core/test/host-lifecycle-hooks.test.ts#L105)。关闭 Hook，采用 `untrusted`，将非只读 `echo` 的参数声明为必填字符串 `value` 和可选字符串 `note`。每组只给一个 `c1`，原始 JSON 完整。记录审批参数并批准，捕获工具入口、已存 `toolCall.args`，再解析当轮下一步和新 Turn 请求体中该调用的 `function.arguments`。

| 模型给出的参数 | 审批和执行实测 | 持久调用项、当轮下一步、新一轮请求实测 |
| --- | --- | --- |
| `{"value":"123"}` | `{"value":"123"}` | `{"value":"123"}` |
| `{"value":123}` | `{"value":"123"}` | `{"value":123}` |
| `{"value":"ABC","note":null}` | `{"value":"ABC"}` | `{"value":"ABC","note":null}` |

数字与字符串、缺省与显式空值，在工具合同中可能有不同含义。本次仅核对参数，不推断外部业务效果。与[同批重号下的改写串用](22-same-step-tool-call-identity.md#approval)及[原始 JSON 截断](28-provider-tool-argument-integrity.md)分别处理。

## 2. 两套值怎样分开

1. [Host 先落调用意图](../../packages/core/src/session/host.ts#L3594)，参数取自[助手消息](../../packages/core/src/engine/pi.ts#L614)。随后 `@earendil-works/pi-agent-core@0.87.0` 的 `dist/agent-loop.js` 第 489–528 行向准入和执行传递校验后的值。`@earendil-works/pi-ai@0.87.0` 的 `dist/utils/validation.js` 第 219–235、280–301 行在副本上处理可选空值、类型转换和校验。
2. [Host 准入](../../packages/core/src/session/host.ts#L3699)从已校验参数开始，[审批申请](../../packages/core/src/session/host.ts#L3827)和[实际执行](../../packages/core/src/engine/pi.ts#L507)使用有效值。只有[生命周期中间件再次改变该值](../../packages/core/src/session/host.ts#L3746)时才更新调用项并返回改写参数。该分支的 `originalArgs` 来自已校验的 `call.args`，无法独自还原 Pi 转换前的参数。
3. [当轮改写表](../../packages/core/src/engine/pi.ts#L278)依赖明确返回的 `effectiveArgs`。[下一步](../../packages/core/src/engine/pi.ts#L198)无改写时沿用原消息，[新一轮](../../packages/core/src/context/history.ts#L174)沿用调用项。两条路径可以彼此一致，同时偏离实际执行。

## 3. 拟议处置与关闭条件

**参数校验应保留三类对照。** [研究 28](28-provider-tool-argument-integrity.md)的原始流不完整时先拒绝整批。本页的合法可转换值按版本规则比较最终值。[研究 40](40-immediate-tool-result-mismatch.md)的原始 JSON 完整但缺必填字段时，单项可归属却不能执行。第三种需核对该项审批、工具入口和执行额度均未新增，即时错误持久化后才可用于当轮下一步。另测与合法项同批、校验错误过长、批准后策略失效，不得把原始校验错误作为已提交的规范结果继续发送。

- **AC-15-12** 明确工具允许的规范化规则和版本。对允许转换的输入，按同一调用项保存受控的原始值、校验值及策略改写后最终值之间的关系。最终值提交后再进入审批或派发。禁止的转换在执行前拒绝。不能用[中间件策略字段](../../packages/protocol/src/item.ts#L105)虚构一次 Hook 改写。
- **AC-15-04、12** 按类型和字段是否存在比较每个观察点，覆盖上表、可空与不可空、嵌套字段、无 Hook、仅审计、策略再改写、拒绝与重启。审批、执行、已存有效值和有权展示的后续上下文逐项一致，原始参数不随公开事件泄露。既有[改写测试](../../packages/core/test/host-lifecycle-hooks.test.ts#L115)需补无策略转换与实际出站对照。
- **AC-15-13、20** 另验批准后配置或参数变化、并发回调、租户 Hook 与 MCP。旧批准不得用于新值，观察记录按各自可见范围指向同一调用和参数版本。上述扩展路径及 MySQL 均待[独立验收](../design/15-tool-execution-consistency.md#acceptance)。

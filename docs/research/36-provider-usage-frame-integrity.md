# 36 用量尾帧覆盖与原始计数矛盾

**合成 SSE 已复现，尚未修复。** 先报告输入 2、输出 1，再追加只报输入 1、总数 1 的纯用量帧，第一步账本变成输入 1、输出 0。原始总数与分项冲突时，SDK 重算出的总数也能通过后续对账。[设计 15 §3.2](../design/15-tool-execution-consistency.md#transport-evidence) · [Gateway](../design/09-provider-gateway.md#dispatch-evidence-plan) · [实施 TODO](../PROGRESS.md#tool-history-follow-up)

2026-12-29（本机 PST）整体复核，`main / 1cc0ca4` 加当时工作树。普通 SessionHost、PiEngine、ProviderService、内存 Store，Pi 0.87.0。内存 fetch 返回合成 OpenAI Chat Completions 流，模型配置单价为零。这里核对内存账本及本地估价，未连接真实厂商或 MySQL，未证明厂商多扣或少扣费用。

## 1. 重现输入与观察

按[内存请求计数](../../packages/core/test/host-provider-admission.test.ts#L71)和[用量夹具](../../packages/core/test/pi-provider-request.test.ts#L26)构造独立会话。第一步返回唯一 ID 的合法 echo 调用和正常结束帧。基准用量为 `prompt_tokens=2`、`completion_tokens=1`、`total_tokens=3`。纯用量帧使用 `choices=[]`，放在结束帧和 `[DONE]` 之间。每组只修改第一步的用量，若有下一步则返回文本。按原步骤读取首条用量，避免把后续步骤加进来。

| 相对基准的变化 | 第一步账本实测 |
| --- | --- |
| 无 | 输入 2、输出 1、总数 3 |
| 追加 `{"prompt_tokens":1,"total_tokens":1}`，省略输出 | **输入 1、输出 0、总数 1** |
| 仅将原始 `total_tokens` 改成 999 | 总数仍为 3 |
| 仅增加 `completion_tokens_details.reasoning_tokens=7` | 输出 1、推理 7，仍记录零单价估价 |

最后一组的疑点是推理数超过了包含它的输出数。配置明确为零价格、计量证据完整时，[记录零估价](../../packages/core/test/pi-provider-request.test.ts#L300)本身符合既有合同。

## 2. 证据丢失的位置

- `@earendil-works/pi-ai@0.87.0/dist/api/openai-completions.js` 第 362–372 行对每个带用量的帧替换整份用量。无顶层用量时还会读取候选用量。第 1158–1186 行把缺失的输入或输出归零，从输入中扣除缓存项并按分项重新生成总量。最终总量与分项相等，无法据此证明原始总量曾经一致。
- [Pi 取得 SDK 结果](../../packages/core/src/engine/pi.ts#L149)时保存原请求快照。[估价条件](../../packages/core/src/engine/pi.ts#L594)先依据已转换的分项和总量生成快照，随后才在单独的 `known` 判断中检查推理数不超过输出数。[普通步骤](../../packages/core/src/engine/pi.ts#L614)取该快照作为用量。冻结对象能防止后改，无法挽回早先丢失的证据。

## 3. P0-0 拟定的 AC-15-15 子场景

| 需要区分的输入 | 拟验收条件 |
| --- | --- |
| 正常结束帧带完整用量，或仅最后一个纯用量帧带完整用量 | 按协议识别同一派发的权威报告，只结一次。按协议允许的位置核顶层与候选字段，同时出现且矛盾时不能靠读取优先级消除冲突 |
| 重复、迟到、字段省略、累计数倒退 | 显式区分缺失和真实零。累计口径不能倒退或重复相加。仅在协议规定如何合并时接受部分更新。增量口径另核顺序、去重及完整结束，禁止从数值大小猜测语义 |
| 原始总量矛盾、负值、溢出、缓存或推理重复计数 | 先按协议校验原始分项、包含关系和声明总量，再转换和估价。对本例核推理数不超过输出，缓存读写在输入内只算一次。其他协议另定字段语义 |
| 已发送但报告矛盾、来源不明或不完整 | 保留原派发和可独立证明的分量，明确缺证项与原因，不用重算总数或默认零补证。不能证明完整计价时成本未知，遵循原有预算停止规则，无自动重派 |
| [结束冲突](35-provider-conflicting-termination.md)与可信用量并存，或工具响应完整但用量有冲突 | 分别判定工具批次、用量可信度、估价资格及后续准入。工具被拒仍核发生的用量。用量可疑不授予继续派发或重做动作的权限 |

P0-1 固定原始帧、SDK 输出、实际派发、步骤、用量和计费事实的逐项对照。P0-5 覆盖独立摘要 step 0，P0-6 核 MySQL、子树汇总和重启重读。保留[未定价模型](../../packages/core/test/pi-provider-request.test.ts#L305)、全零、错误或中止保持未知等对照。生产只留受限证据，不公开响应正文或凭据。上述候选规则仍待协议评审，不追改历史账本。

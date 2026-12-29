# 24 轮内插话的接收顺序与模型消费顺序不一致

**已在无工具、无压缩的普通对话中复现，尚未修复。** 2026-12-28（本机 PST），`main / 1cc0ca4` 加当时工作树。[环境及证据边界](README.md#runtime-tool-findings) · [设计 15](../design/15-tool-execution-consistency.md#steering) · [修复跟踪](../PROGRESS.md#tool-history-follow-up)

用户在上一条请求已经发出、首个响应尚未返回时追加要求。实时执行中，助手先回答原问题，再处理追加要求。新 Turn 重新读取历史时，追加要求却排在原回答前面，原回答和后续回答被合并。这样会使下一轮误以为助手写第一段时已经知道追加条件。

<a id="reproduction"></a>

## 1. 怎样复现

参照 [Provider 夹具](../../packages/core/test/host-provider-admission.test.ts#L32)的合成 SSE 和[生命周期插话用例](../../packages/core/test/host-lifecycle-hooks.test.ts#L150)。一次性探针使用真实 SessionHost、MemorySessionStore、Pi Engine 和 ProviderService。内存 fetch 截取最终请求体并控制返回时机。下表以 U 表示首条用户消息，S 表示插话，A 表示不同的助手纯文本回答。去掉系统前缀，只比较角色、文本和顺序。

1. 首个请求中有 U，截获请求后暂不返回首包。分别提交零条、一条或两条插话，每次等待 [steer](../../packages/core/src/session/host.ts#L3942) 返回。
2. 放行首个响应 A1，再按实际请求顺序返回 A2、A3。每个回答都正常停止。记录每一步交给模拟供应商的请求。
3. Turn 结束后在原 Session 新开一轮 `NEXT`。比较重建历史和上一轮实际交互，表中省略 NEXT。没有重启进程或执行摘要。

| 首包前提交 | 上一轮每次请求看到的内容 | 新一轮收到的历史 |
| --- | --- | --- |
| 无 | U | U → A1 |
| S1 | U，随后 U → A1 → S1 | **U → S1 → 单条助手消息 `A1\nA2`** |
| S1、S2 | U，随后 U → A1 → S1，再后 U → A1 → S1 → A2 → S2 | **U → S1 → S2 → 单条助手消息 `A1\nA2\nA3`** |

两条插话样例中，持久项依次为 U（seq 3）、S1（5）、S2（7）、A1（9）、A2（12）、A3（15）。S1 与 S2 的 `step` 都为 1，却分别进入第 2、3 个请求。仅过滤 user 消息或核对消息数无法证明顺序正确。

## 2. 哪些信息丢失了

- [Host 写入用户项](../../packages/core/src/session/host.ts#L4009)，提交后[交给引擎排队](../../packages/core/src/session/host.ts#L4065)。这个时间点可以早于助手项的首次持久化。Pi 的 [steer 入口](../../packages/core/src/engine/pi.ts#L418)只负责入队。
- 安装版本 `@earendil-works/pi-agent-core@0.87.0` 的 `dist/agent-loop.js` 在循环开始及步骤间取队列，`dist/agent.js` 默认逐条取出。按收到时的 step 把全部插话挪到该步末尾，仍会把 S2 提前。
- [历史投影](../../packages/core/src/context/history.ts#L138)按 seq 遍历，遇用户项结束当前助手分组，随后[合并相邻助手消息](../../packages/core/src/context/history.ts#L190)。原始 Item 仍在，改变的是后续请求的语义。单改[压缩切点](21-steer-compaction-boundary.md)无法修复本例。

### 两个需要分开验证的入口

- **显式 Skill 插话。** [研究 33](33-compaction-output-and-skill-snapshots.md#unconsumed-skill)把首轮限制为一步。已经落盘的 Skill 没有进入该轮唯一请求，正文和参数却在后续用户消息及摘要输入中出现，压缩后系统消息又带入正文。应核对原始输入项、首次实际派发和快照来源。
- **忙时转为插话的请求。** [研究 31](31-dynamic-tool-declaration-authority.md#steer)另核动态工具声明的处理。用户输入是否进入队列、当轮可用的工具声明是否改变和模型何时看到输入，需要分别查证。

<a id="cancel-admission"></a>

### 取消决定与插话准入的先后

[研究 37](37-approval-cancel-steer-race.md)已验证一种相反的时序。审批答复者已看到 `resolved / cancel`，新插话仍能写入。该轮没有使用它，下一轮请求却出现其正文。修复投影顺序之外，还应按持久决定分别验收以下情况。

| 竞争结果 | AC-15-07、13 的判据 |
| --- | --- |
| 插话先被接收，取消前尚未派发该输入 | 保留原项、接收事实和适用的原收据。后续模型请求、摘要和 Skill 快照均不自动取用 |
| 输入已在取消前派发 | 按实际派发保留顺序与已知费用，缺证待核。不能从 Turn 中断推断输入从未外发 |
| 取消先提交，事件发布仍阻塞 | 原 Turn 的显式插话及忙时折入均不得新获准入。新增用户项、插话成功收据、消费记录和 `turn/steered` 事件均为 0。早已接受的同键请求只重查原决定 |
| 仅拒绝该次调用 `decline` | 保留本轮继续执行的语义。合法新插话仍按实际派发计入，不一并封禁 |

P0-2 验证决定与关闭，P0-3 核真实消费，P0-4 补不同客户端和忙时路由，P0-5 比较重读及压缩。上述扩展组合仍待自动回归。

## 3. 修复与关闭条件

保留用户提交记录和事件顺序，另以用户项 ID 记录每次模型实际取用的插话及顺序。区分已接收、选入请求、确认派发和未能确认，不按相同文本、时间或 step 猜测。无消费证据的旧记录保留原文和不确定性，不自动补发。

[AC-15-07](../design/15-tool-execution-consistency.md#acceptance) 应同时检查原始项、每次出站请求、下一轮及重启后重建、摘要输入。再覆盖首个 delta 后、工具和审批等待中、相同文本连续插话、首步前排队、步数到限、中断、未派发 fallback 与响应丢失。以最终派发请求首次携带该项为消费证据，分别标明哪些有对应回答、哪些未确认。不能仅凭派发断言模型采用了某条要求。未验证真实客户端并发频率、MySQL 及真实供应商行为。

含动态工具声明或 Skill 的样例另按 [AC-15-14、17](../design/15-tool-execution-consistency.md#acceptance) 核对。后续重读看到了插话，不得反推它已在原轮消费。

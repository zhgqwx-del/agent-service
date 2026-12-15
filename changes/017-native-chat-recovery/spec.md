# 原生聊天更正恢复重放规范

恢复使用可信本机 Runner、当前 MySQL 中的原始消息及独立 Memory 恢复证明。普通 Runtime 启动沿用原生来源的现有规则。 [跨仓合同](../../../../../tasks/DIANDI-015/task.md)

### REQ-NATIVE-RECOVERY-001

显式设置 `RUNNER_DIANDI_NATIVE_RECOVERY_CHECKPOINT` 时，Runner 在开放监听和普通投递前完成原生输入恢复。配置需要本机 MySQL 及完整的原生适配器配置。Runner 按 Memory 提供的恢复顺序，从已确认或待确认日志读取精确来源、会话、消息，恢复原始请求字节和幂等键。已确认状态保持原样。

### REQ-NATIVE-RECOVERY-002

恢复仅处理本会话、账号和来源系统中仍属于本人授权输入的原始消息。无法验证会话、来源、消息、请求字节或上游收据时，Runner 启动失败且不交付取证。未知的提交响应以同一证明重新查询 Memory 的当前恢复位置。若待恢复项保持一致，允许一次重试原始请求。

## 验收场景

### AC-NATIVE-RECOVERY-001

关联 [REQ-NATIVE-RECOVERY-001](#req-native-recovery-001)。

- **Given** 当前 MySQL 保存已确认的原生更正，Memory 使用更正前的 PostgreSQL 快照。
- **When** 使用相同的独立恢复证明启动 Runner。
- **Then** 发送原始来源请求和幂等键。Memory 追平后开放读，当前证据引用原先胜出的更正，旧版返回 409。

### AC-NATIVE-RECOVERY-002

关联 [REQ-NATIVE-RECOVERY-002](#req-native-recovery-002)。

- **Given** 恢复请求返回另一账号的身份、正文已变化，或一个成功回执在网络中丢失。
- **When** Runner 验证原始输入和下一笔恢复位置。
- **Then** 越界和字节不一致均不发送正文。提交结果未知时，先查询 Memory 的下一笔，再决定是否按原字节重试。

### AC-NATIVE-RECOVERY-003

关联 [REQ-NATIVE-RECOVERY-001](#req-native-recovery-001) 及 [REQ-NATIVE-RECOVERY-002](#req-native-recovery-002)。

- **Given** 当前控制日志含删除和撤权，且 PostgreSQL 快照中还有相应旧来源。
- **When** 进行恢复或使用普通启动流程。
- **Then** 受控来源不补投，旧证据继续不可读，未受控制会话可使用普通取证。

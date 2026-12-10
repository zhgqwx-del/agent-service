# 原生聊天更正恢复重放技术设计

Runner 初始化本机 MySQL 存储和原生日志后，先向启用独立恢复证明的 Memory 追平来源，再执行原有宿主删除对账与普通监听启动。每个可信账号使用既有 source-writer 凭据、账号范围头和独立 checkpoint 头。 [任务计划](../../../../../tasks/DIANDI-015/plan.md)

1. `POST /v1/native-chat:recovery-next` 只接受 Memory 提供的精确下一笔，范围包括来源、会话、消息和注册账号。收到其他账号等待状态就尝试当前 Runner 的下一个已配置账号。
2. MySQL 按租户、账号、来源系统和来源 ID 查原生输入日志。仅从仍有效的普通根会话读取实际原消息，经既有摘要、来源身份、账号和消息校验重建固定请求。
3. 使用原幂等键和相同 checkpoint 发送 `POST /v1/sources:upsert`。网络结果未知时回查当前步骤。任何不可验证的返回关闭 Runner 启动。最终开放读取由 Memory 的追平门禁决定。

恢复路径不改写 MySQL 日志状态。D015 沿用 D013 的表和权威输入。普通启动不传 recovery checkpoint。Memory 的独立删除与撤权优先于恢复选择，普通投递和精确证据继续沿用既有授权门禁。

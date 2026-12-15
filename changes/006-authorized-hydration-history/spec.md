# 授权历史饮水反馈规范

## 范围

本机受信任的 RecordService 可选择授权历史反馈。配置绑定租户、Agent 版本和独立用户 grant。现有普通 turn 入口沿用原协议。

### REQ-HYDRATION-HISTORY-001

可信反馈从 MemoryService 获得当前有效证据，证据独立作为数据进入实际模型输入。当前饮水仍作为独立的用户输入。普通调用者无法使用自报身份、源 ID 或签名以外的 metadata 建立依赖。

### REQ-HYDRATION-HISTORY-002

Host 在实际模型派发和正文可见前在线校验证据。受保护的反馈只运行在新建的单次会话内，模型正文分片缓冲，工具、steer 和 SSE 禁用。证据失效时，GET 也停止提供先前已授权的正文。

### REQ-HYDRATION-HISTORY-003

仅保存沿用 RecordService 路径。模型调用计数保持为零，Memory 不可用时正式保存仍成功并可补投。

### AC-HYDRATION-HISTORY-001

关联 [REQ-HYDRATION-HISTORY-001](#req-hydration-history-001)。本人请求反馈时，FakeVendor 实际收到历史证据的来源 ID 和版本，以及单独的当次输入。

### AC-HYDRATION-HISTORY-002

关联 [REQ-HYDRATION-HISTORY-001](#req-hydration-history-001)。伪造调用和其他账号的请求不得获得首账号的证据、来源 ID 或历史正文。

### AC-HYDRATION-HISTORY-003

关联 [REQ-HYDRATION-HISTORY-002](#req-hydration-history-002)。Memory 复核失败时，已失效的证据不得进入新的实际模型请求，依赖该证据的未交付正文和既有可读副本受门禁保护。正式回执独立可读。

### AC-HYDRATION-HISTORY-004

关联 [REQ-HYDRATION-HISTORY-003](#req-hydration-history-003)。Memory 停止期间仅保存，模型调用计数为零。恢复后，原 Outbox 只应用一次。

# 历史反馈设计

Runner 在同一签名内校验可选问项。依据 Memory 返回的标准 bundle 判断有无可信唯一来源。完整证据使用原模型入口，证据不足时由 Host 在持久绑定 bundle 并重新验证后写入本地终态。查询正文和签名描述不进持久 turn metadata。

兼容部署先启用支持新问项字段的 Agent，再升级 RecordService。沿用旧描述的请求走原签名路径。

[跨仓调用与整体验证](../../../../../tasks/DIANDI-009/plan.md)

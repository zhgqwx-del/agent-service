# 体重授权证据与宿主复用规范

## REQ-AGT-WEIGHT-001

签名体重回顾绑定本人来源及其已提交版本。Runner 注册体重消费方并通过共用 Memory prepare 获取精确引用，正文经过原 Host 消费、回读和清理。

## AC-AGT-WEIGHT-001

- **Given** 已有本人经有序导入的体重版本 2。
- **When** 从可信 RecordService 指定目标体重记录及版本。
- **Then** 假模型只收到授权的 64.5 kg 证据，旧版本、跨账号和独立撤权均走失败保护。

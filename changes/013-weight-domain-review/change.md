# 体重授权证据与宿主复用

从 DIANDI-009 本地提交 `c06082d96d6db1dec9f2abdb968ec2d2080d7b5b` 开工，分支为 `codex/diandi-010`，合入目标沿用 `origin/main`。需求见 [DIANDI-010](../../../../../tasks/DIANDI-010/task.md)。

签名体重回顾绑定本人来源及其已提交版本。Runner 注册体重消费方并通过共用 Memory prepare 获取精确引用，正文经过原 Host 消费、回读和清理。

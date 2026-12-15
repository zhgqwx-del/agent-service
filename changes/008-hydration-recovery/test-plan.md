# 复跑

`pnpm run test:diandi-005:host` 在原 D3 回环数据库前提下使用真实 MySQL 客户端工具和 FakeVendor。先取得 MySQL dump 再擦除并确认。恢复 dump 后，验证补清理开始前读口仍封闭，随后从已确认水位清理实际存储。沿用 DIANDI-004 普通启动回归。

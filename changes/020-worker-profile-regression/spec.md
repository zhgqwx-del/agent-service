# 独立记忆 worker 的宿主回归

### REQ-A020-001

保留正式记录及受保护证据的宿主合同，通过真实 Agent 联调独立有序 worker。

### AC-A020-001

关联 [REQ-A020-001](#req-a020-001)。启用独立 worker 后用 FakeVendor 验证删除、撤权和更正传播，确认宿主清理后才确认。复跑原生会话重启和 PostgreSQL 单库回滚，按实际启动核对 API 与 worker PID。提供隔离 Linux 配额组时，同时核对 API、worker 和 PostgreSQL 的实际 CPU、内存与 cgroup。

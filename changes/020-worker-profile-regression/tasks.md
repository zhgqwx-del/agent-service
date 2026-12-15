# 实施方案

用户已确认本机角色拆分。实施入口与依赖见 [共同计划](../../../../../tasks/DIANDI-020/plan.md)。

从真实 Agent 测试入口设置 `DIANDI_TEST_ORDERED_WORKER=process` 运行 DIANDI-019、DIANDI-012 和 DIANDI-015。测试把配置传给相邻 Memory 候选，验证启动回执中的角色进程。Linux 客机同时提供 `D4_API_CGROUP`、`D4_POSTGRES_CGROUP` 和 `D4_WORKER_CGROUP` 时核对三角色的内核配额。其余场景沿用默认配置。

# 可信反馈查询与宿主回归

需求负责人为点滴需求方。实施依据见 [DIANDI-006](../../../../../tasks/DIANDI-006/task.md)。

分支为 `codex/diandi-006`，基线为 DIANDI-005 本地提交 `36d4dbc93dc4b9d480b9666cdc3a42c2d32f9d0a`，合入目标沿用 `origin/main`。

Agent 核验同时绑定 owner、会话、当前来源、请求键、查询文本和时间基准的签名，只向受保护的 Memory prepare 转发查询。旧签名与既有校验和清理流程继续适用。

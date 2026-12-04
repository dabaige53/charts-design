---
name: workspace-operations
description: 通过 Charts Design MCP 查找已配置的发布工作区地址、默认目标、已发布项目、看板固定预览链接和采集状态。
---

# Charts Design 工作区运维

工具参数以 `tools/list` 为准：

- 看板名、目标名和 `viewUrl` 一律以 `workspace_targets` / `workspace_catalog` 实际返回为准；查询链接无需重新发布，匹配多条时请用户确认。
- 区分两类地址：修改**作者端连接地址**改 MCP 进程使用的 `CHARTS_PUBLICATION_TARGETS` 对应 `url`（远端必须 HTTPS）；修改**读者预览链接域名**须改发布服务的 `publicUrl` 与 HTTPS 反向代理，再通过 `workspace_catalog` 核验 `viewUrl`。

---
name: workspace-operations
description: 查询 Charts Design 发布工作区地址、已发布看板、固定预览链接和采集状态，更新已知连接地址，或用 CLI 迁移旧发布工作区。
---

# Charts Design 工作区运维

工作区保存每张看板的当前发布内容。作者在原项目编辑并发布，读者通过工作区返回的固定预览链接查看。

## 查地址、项目和链接

| 要查什么 | 调用和取值 |
| --- | --- |
| 配置了哪些工作区，地址是什么 | 调用 `workspace_targets`，从 `workspaces[].name`、`workspaces[].url` 和 `defaultWorkspace` 读取结果。用户指定原项目时，按当前 MCP 的项目传参规则传 `projectRoot`，以取得该项目的默认值。 |
| 工作区有哪些项目和看板 | 调用 `workspace_catalog` 读取所有可访问工作区。在返回的 `dashboards` 中按 `targetWorkspace` 筛选，再按 `projectId` 归组，显示 `projectName`、看板名称和 ID。旧条目没有项目名时显示项目 ID，有 `unavailable` 时说明对应工作区查询失败。项目清单来自已发布看板。 |
| 获取某张看板的预览链接 | 用工作区、项目和看板名或稳定 ID 在目录中定位。匹配多个条目时请用户选目标。返回条目里的 `viewUrl`。同一个工作区地址和固定看板链接用途不同，链接以实际返回值为准。 |
| 查询采集配置和最近运行 | 已知原项目看板 ID 时用 `workspace_collection_status` 查项目默认工作区。指定非默认工作区时，具备管理权限才用 `workspace_inspect`，传工作区名和目录返回的看板 ID。只提取用户需要的更新时间、调度和运行状态。 |

没有可用的 Charts Design MCP 时，说明缺失的入口。看板名称、目标名称与 URL 都以实际配置和目录响应为准。查看和提供链接无需重新发布。

## 改工作区连接地址

用户明确要求修改地址时，先从 `workspace_targets` 核对目标名称。仅当当前环境能访问 **MCP 进程实际使用**、且获授权修改的 `CHARTS_PUBLICATION_TARGETS` 配置文件时，更新对应 `workspaces.<名称>.url`，保留其他目标、`defaultWorkspace` 和 `tokenEnv`。回环地址和局域网私有 IPv4 地址可用 HTTP，其他地址用 HTTPS。重新调用 `workspace_targets` 确认新地址。无法访问该配置时，报告工作区名称和需要由部署者更新的字段。

如果用户要更改**读者预览链接的地址**，需要更新发布服务的 `publicUrl`。使用 HTTPS 域名时，将代理指向发布服务。使用局域网 HTTP 时，例如把 `listen` 设为 `192.168.1.20:8000`，把 `publicUrl` 和 MCP 目标工作区的 `url` 设为 `http://192.168.1.20:8000`。配置生效后，用 `workspace_catalog` 查询对应看板的 `viewUrl`，核对返回的地址。

## 迁移旧发布工作区

旧版本的发布工作区在 `current.sqlite3` 保存内嵌数据。先停止发布服务，再用随产品安装的 CLI 原地升级。命令只需现有工作区路径。直接安装原生程序时，将命令名换成 `charts-design-core`。

```sh
charts-design-runtime migrate-query-data publication "/absolute/workspace"
```

命令保留工作区路径、固定读者链接及其访问密钥、批注、已保存筛选、列设置和采集计划。完成后用原配置启动新版发布服务，核对固定链接、筛选和导出。

升级原项目时使用同一命令的 `author` 模式，并传入原项目路径。当前看板、修订和发布历史中的查询数据一并升级。

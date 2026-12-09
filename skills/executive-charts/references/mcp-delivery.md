# 保存与交付

## Edit, check and display

沿用原项目的 `projectRoot`、`dashboardId` 和成功回执的修订。只改标题、文案或说明时，确认回执后交付。计算或绑定改变时，用 `dashboard_view` 的 `responseMode: "patch"`、`componentIds` 和 `includeEvidence: true` 读取受影响结果。对照同一数据版本确认改动的指标、期间或筛选；筛选变化同时检查选中、清除及受影响组件。布局和呈现变化在所需预览中确认。

## Export and publication

| 用户要什么 | 调用 |
| --- | --- |
| 已保存版本的临时预览 | `dashboard_preview`，取 `browserLinks.viewUrl` |
| JSON 或当前视图 HTML | `dashboard_export` |
| 全部匹配行 CSV | `dataset_export` |
| 独立交互站点 ZIP | `dashboard_export_site`，确认交付范围和分片访问权限 |
| 工作区固定链接 | 用 `workspace_preview` 取得 `previewToken`。确认后调用 `workspace_publish`，传同一 `dashboardId`、`expectedRevision`、令牌和选定的 `targetWorkspace`，交付回执的 `viewUrl` |
| 同组看板的工作区固定链接 | 在编辑页的「发布到工作区」勾选要一并发布的同组看板，点「预览所选看板」，核对整批清单后确认。通过 MCP 批量发布时，两次调用均传同一 `dashboards` 列表。交付回执里的每个 `dashboards[].viewUrl`。 |
| 浏览已发布页面 | `workspace_catalog` |

目标未定时用 `workspace_targets` 查看可用工作区和项目默认目标。后续改版回到原项目保存，再重新导出或发往同一目标。交付导出回执中的文件或下载链接，并按需要附数据来源与影响解读的假设。

使用 MCP 批量发布时，调用 `workspace_preview` 并传至少两项 `dashboards`，每项包含原项目的 `dashboardId` 和 `expectedRevision`。用 `summaryOnly: true` 查看每张看板的清单。确认后将同一列表按原顺序连同整批 `previewToken` 和一个 `targetWorkspace` 传给 `workspace_publish`。回执里的 `sourceDashboardId` 对应原项目看板，`dashboardId` 对应正式发布看板。任一项失败时，工作区不会写入这一批的任何更改。

`workspace_publish` 准备看板清单和仅含所需数据表的 DuckDB 文件。同机、同一账户的本地工作区通过受限的暂存目录直接交接文件，请求只发送暂存标识。远程工作区通过 HTTPS 接收文件，可传 `encoding: "gzip"` 压缩传输。工作区检查数据表和行数，在 SQLite 事务中更新当前引用。读者打开看板时先加载配置，再查询需要的图表结果和明细。

实时数据集发布时携带连接别名和作者保存的 SQL。作者 Runtime 和发布工作区分别用 `CHARTS_LIVE_SOURCES` 指向各自的连接配置文件。两个环境为同一数据源配置相同别名。SQLite 和 DuckDB 别名声明 `engine` 与 `path`，PostgreSQL 别名声明 `engine` 与 `urlEnv`。连接路径和凭据由运行环境管理。图表的「查看 SQL」显示保存的 SQL。

原生采集在 `/output/` 下为每个声明的数据集写一个 `dataset-<数据集ID>.ndjson` 文件。一行是一个 JSON 对象，空数据集写空文件。工作区逐行验证并导入。

## Comments and history

工作区读者批注留在固定预览页。原项目批注用 `dashboard_annotations` 读取，修改时传原始 `expectedAnnotations` 和替换后的 `annotations`。恢复历史会产生新草稿。

## 正式页切换与查询历史

| 入口 | 使用方式 |
| --- | --- |
| 作者编辑页 | 打开原项目，在页头切换原项目的看板。筛选栏里的命名查询保存在原项目。 |
| 临时预览 | 用 `dashboard_preview` 查看已保存版本，或用 `workspace_preview` 核对待发布内容和发布令牌。 |
| 工作区正式页 | 打开 `workspace_publish` 回执中的 `viewUrl`。已发布的同组看板可在右上角切换。筛选栏的「保存」和「历史」由发布工作区提供。 |

在同一原项目的每张组内看板的 `publication/<dashboardId>/publication.json` 中设置相同的 `navigationGroup`，例如 `"navigationGroup": "finance"`。保留已有的其他发布配置。组名以英文字母开头，最多 80 个字符，可包含英文字母、数字、下划线和短横线。可以勾选同组看板，一次预览、确认并发布到同一工作区。

同组看板必须面向相同的读者。持有任一组内正式链接的读者都可以访问该组，分组只在同一个原项目和发布工作区内生效。用 `workspace_preview` 的 `summaryOnly: true` 核对回执中的 `navigationGroup`。某张看板加入、换组或退出时，重新发布会换发该页的正式链接。普通内容更新会保留原链接。

同一正式看板的授权读者共享其查询历史。页面筛选栏与各表格筛选栏分别保存记录。

用正式发布回执验收。

1. 打开任意组内 `viewUrl`，从右上角切到另一张组内看板。检查菜单中没有组外看板，单页无需切换菜单。用另一页的签名替换目标链接中的签名，确认服务拒绝访问。
2. 调整筛选，点「保存」并输入名称。在另一个浏览器或设备打开同一正式链接，进入「历史」，按名称搜索并应用。检查条件和数据同步恢复，并确认其他看板和筛选栏查不到该记录。
3. 修改标题或更新数据后重新发布。打开回执链接，确认原查询仍可应用。修改同一筛选栏的字段或规则后再次发布，选择旧查询时应看到规则变更提示。要记录新规则下的条件，另取名称保存。

## Diagnose a failed delivery

| 回执 | 下一步 |
| --- | --- |
| `REVISION_CONFLICT` 或写入结果不明 | 用 `dashboard_get` 读取当前草稿 |
| `DOCTOR_FAILED` | 按返回问题和修订修正草稿 |
| `SNAPSHOT_REQUIRED` | 在原项目准备固定数据，再预览并发布 |
| `PREVIEW_CHANGED` | 用当前修订重新预览并确认 |
| `transport.resourceUri` | 读取返回的完整资源，沿用项目路由 |
| `UI_UNAVAILABLE` 或服务故障 | 检查 UI 安装并按请求 ID 定位；慢查询见[性能排查](mcp-read.md#性能排查) |

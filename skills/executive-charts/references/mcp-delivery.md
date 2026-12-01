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
| 浏览已发布页面 | `workspace_catalog` |

目标未定时用 `workspace_targets` 查看可用工作区和项目默认目标。后续改版回到原项目保存，再重新导出或发往同一目标。交付导出回执中的文件或下载链接，并按需要附数据来源与影响解读的假设。

## Comments and history

工作区读者批注留在固定预览页。原项目批注用 `dashboard_annotations` 读取，修改时传原始 `expectedAnnotations` 和替换后的 `annotations`。恢复历史会产生新草稿。

## Diagnose a failed delivery

| 回执 | 下一步 |
| --- | --- |
| `REVISION_CONFLICT` 或写入结果不明 | 用 `dashboard_get` 读取当前草稿 |
| `DOCTOR_FAILED` | 按返回问题和修订修正草稿 |
| `SNAPSHOT_REQUIRED` | 在原项目准备固定数据，再预览并发布 |
| `PREVIEW_CHANGED` | 用当前修订重新预览并确认 |
| `transport.resourceUri` | 读取返回的完整资源，沿用项目路由 |
| `UI_UNAVAILABLE` 或服务故障 | 检查 UI 安装并按请求 ID 定位；慢查询见[性能排查](mcp-read.md#性能排查) |

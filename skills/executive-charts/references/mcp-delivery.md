# deliver · 核对与交付

## Project and data

沿用写入时的 `projectRoot`，从保存回执取看板 ID 和修订。缺字段或数据引用时按[读取规则](mcp-read.md)查询。

## Edit, check and display

1. `dashboard_view` 传 `responseMode: "patch"`、受影响的 `componentIds` 和 `includeEvidence: true`。按同一数据版本复算金额、比例、基期。筛选变更检查选中与清除后的结果、消费者和可见状态。
2. 用 `dashboard_preview` 查看原项目的已保存版本。`browserLinks.viewUrl` 和 `browserLinks.editUrl` 由原项目浏览器服务提供。产品固定入口从工作区发布回执取得。
3. 交付用户要求的产物，注明数据来源及影响解读的假设。

## Export and publication

| 用户要什么 | 调用 |
| --- | --- |
| JSON 或当前视图 HTML | `dashboard_export` |
| 全部匹配行 CSV | `dataset_export` |
| 独立交互网站 ZIP | `dashboard_export_site`；检查文件清单、数据范围及分片访问权限 |
| 发布看板或报告 | `workspace_preview` 检查原项目草稿，`workspace_publish` 使用同一修订与确认令牌发布到配置的本机或云端工作区，交付回执的固定 `viewUrl` |
| 浏览已发布页面 | `workspace_catalog` |

HTML 直接交付 `dashboard_export` 返回的文件或下载链接。改版回到同一看板，按当前修订修改组件或布局、保存、复核，再重新导出。禁止手改导出文件中的 HTML、CSS、JS 或另套页面。

产品使用该固定链接展示目标工作区的当前包。读者可筛选、查看图表和明细并添加位置批注。作者在原项目修改并向同一工作区重新发布后，产品继续使用已有链接。工作区可选配置采集。

## Comments and history

在固定预览页查看该工作区的读者批注。`dashboard_annotations` 读取原项目批注，按组件 ID 定位。修改项目批注时传原始 `expectedAnnotations` 和替换后的 `annotations`。恢复历史版本会产生新草稿，保存后可预览。

## Diagnose a failed delivery

| 回执 | 下一步 |
| --- | --- |
| `REVISION_CONFLICT` 或写入结果不明 | `dashboard_get` 读取当前草稿后合并 |
| `DOCTOR_FAILED` | 按返回问题和修订修正保留的草稿 |
| `SNAPSHOT_REQUIRED` | 在原项目准备固定数据，再预览并发布 |
| `PREVIEW_CHANGED` | 用当前修订重新预览并确认 |
| `transport.resourceUri` | 读取返回的完整资源 URI，保留项目路由 |
| `UI_UNAVAILABLE` 或服务故障 | 检查 UI 安装；用请求 ID 定位失败调用。慢查询见[性能排查](mcp-read.md#性能排查) |

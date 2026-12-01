# deliver · 核对与交付

## Project and data

沿用写入时的 `projectRoot`，从保存回执取看板 ID 和修订。缺字段或数据引用时按[读取规则](mcp-read.md)查询。

## Edit, check and display

1. `dashboard_view` 传 `responseMode: "patch"`、受影响的 `componentIds` 和 `includeEvidence: true`。按同一数据版本复算金额、比例、基期。筛选变更检查选中与清除后的结果、消费者和可见状态。
2. 需要预览时调用 `dashboard_preview`，交付 `browserLinks.viewUrl`。本机链接依赖本机服务；服务器预览从保存该版的工作区获取。编辑权限用 `browserLinks.editUrl`。
3. 交付用户要求的产物，注明数据来源及影响解读的假设。

## Export and publication

| 用户要什么 | 调用 |
| --- | --- |
| JSON 或当前视图 HTML | `dashboard_export` |
| 全部匹配行 CSV | `dataset_export` |
| 独立交互网站 ZIP | `dashboard_export_site`；检查文件清单、数据范围及分片访问权限 |
| 正式发布版 | `dashboard_publish(revision)` |
| 自托管项目最新保存版链接 | `dashboard_share`，传项目名、`dashboardId`、`access: "view"` |
| 独立固定版本链接 | `dashboard_share_publish`，传已保存的 `revision` 和 UUID v4 `requestId`；默认有效期七天 |

HTML 直接交付 `dashboard_export` 返回的文件或下载链接。改版回到同一看板，按当前修订修改组件或布局、保存、复核，再重新导出。禁止手改导出文件中的 HTML、CSS、JS 或另套页面。

分享按指定受众和访问条件执行；同一固定版本请求重试时复用原参数与 `requestId`。签名链接仅交给指定读者。管理分享用 `dashboard_share_status` 或编辑器的「版本与分享」。

## Comments and history

`dashboard_annotations` 读取原始批注，按组件 ID 定位。修改时传原始 `expectedAnnotations` 和替换后的 `annotations`。批注独立保存。恢复历史版本会产生新草稿，保存后可预览。

## Diagnose a failed delivery

| 回执 | 下一步 |
| --- | --- |
| `REVISION_CONFLICT` 或写入结果不明 | `dashboard_get` 读取当前草稿后合并 |
| `DOCTOR_FAILED` | 按返回问题和修订修正保留的草稿 |
| `LIVE_DATA_REQUIRES_RUNTIME` | 使用运行时服务；明确要求固定副本时另建快照并保存 |
| `transport.resourceUri` | 读取返回的完整资源 URI，保留项目路由 |
| `UI_UNAVAILABLE` 或服务故障 | 检查 UI 安装；用请求 ID 定位失败调用。慢查询见[性能排查](mcp-read.md#性能排查) |

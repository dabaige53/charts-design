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

原作者项目负责构建和调整看板。要求本地原生读者页时，在约定工作区预览和发布同一作者修订，使用回执的 `viewUrl` 验收。外部站点复用经过验证的作者发布包，按约定接入路由和访问控制。展示、筛选或口径有差异时回到作者保存版修正，避免修改导出的 HTML、JavaScript 或数据来补业务行为。

上线前把已验收的页面、营业部、月份和数据版本与目标实际覆盖范围对照。单一筛选范围的评审包只能作为该范围的证据。按实际读者入口分别核对页面与修订、可见筛选范围和访问权限；上传成功或登录跳转只证明各自的步骤。

使用 MCP 批量发布时，调用 `workspace_preview` 并传至少两项 `dashboards`，每项包含原项目的 `dashboardId` 和 `expectedRevision`。用 `summaryOnly: true` 查看每张看板的清单。确认后将同一列表按原顺序连同整批 `previewToken` 和一个 `targetWorkspace` 传给 `workspace_publish`。回执里的 `sourceDashboardId` 对应原项目看板，`dashboardId` 对应正式发布看板。整批发布包上限为 256 MiB。任一项失败时，工作区不会写入这一批的任何更改。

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

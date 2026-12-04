# read · 读取

同一服务版本复用 `charts://contract`。按问题选择工具。

| 查什么 | 调用 | 取什么 |
| --- | --- | --- |
| 已有看板 | `dashboard_get` | 草稿修订、组件 ID、数据引用、筛选消费者 |
| 字段与样本 | `dataset_preview(datasetId)` | 沿用写入回执的 `nextCalls`。默认 20 行，最多 100 行；行数看回执，分布查全量统计 |
| 可绑定的图形 | `chart_recommend` | 要求筛选时传 `requiresFilterBinding: true`，检查 `requirements`、`cautions`、`bindingMode` |
| 预设声明 | `chart_declarations` | 单项传 `code`，批量传 `codes`（1–8 项）。按声明填写 encoding |
| 筛选结果 | `dashboard_view` | 传 `responseMode: "patch"`、`componentIds`、`includeEvidence: true`；临时条件复制完整筛选数组，仅改 `values` |
| 明细、选项 | `component_data`、`dashboard_filter_options` | 按需分页。全部匹配行用 `dataset_export` |

图表与卡型的字段及绑定目标取当前连接的 `chart_declarations`。自动求和指标标为 `unverified`，绑定前确认业务含义。

## 指标定义

`manifest.metrics[id].definition` 写业务对象、行粒度、时间归属、纳入与排除条件；解释“净”“有效”等限定词。公式使用业务名称，与 `aggregation`、`field` 或 `numerator/denominator` 对应。说明去重、基期、单位、缩放、缺失、零分母与阈值依据。未知规则列出具体待确认项，保留 `unverified`。

## 信息图标内的说明

`config.explanation.overview` 只写影响解读的条件，例如“按付款月汇总，取消订单除外”。指标名、定义、公式、判定分别写入 `metrics[].name/definition/formula/rule`；范围和限制放 `notes` 或 `limitations`。SQL 在专用弹窗展示，数据来源与合成标识留在来源记录。

## 数据版本与查询

- SQLite 表挂接使用已配置的只读来源别名。日期和布尔值需要时显式声明字段类型。
- 发布前确认原项目的固定数据版本。发布后如需定期更新，在原项目维护可选采集脚本，由目标工作区运行。
- 配置编辑沿用不可变数据引用。数据集自身的 `version` 与看板的 `dataVersion` 分开；预览传回执中的 `expectedRevision`、`dataVersion`。恢复历史配置时使用该版引用。
- `dashboard_view.tableStates` 按组件设置页码、页长、排序、关键词；`granularities` 设置粒度。完整表格导出传 `componentId`、筛选及列、排序、搜索条件。统计组件最多 5,000 条原始观测。
- 本地项目的 `data.sqlite3` 保存快照数据，`dashboards.sqlite3` 保存配置与版本引用。显式 `dataMode: "snapshot"` 受大小限制；`LOCAL_DATA_REQUIRED` 时用本地引用或导出 CSV。离线组件快照保留当前结果页。

## 性能排查

固定数据版本、筛选、入口和缓存状态。分别记录首屏、首次筛选及重复筛选耗时，区分预计算与浏览器查询。文件快照按 `staticFiles[datasetId]` 统计实际请求的 Parquet 文件，`staticOptions` 单独计数；同源图表复用数据引用。

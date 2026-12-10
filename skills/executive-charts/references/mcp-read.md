# 读取组件和指标

## 读取和核对看板

同一服务版本复用已读取的声明。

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
- 本地项目的 `data/data.duckdb` 保存查询数据。`dashboards/dashboards.sqlite3` 保存看板配置，SQLite 记录当前数据引用。网页通过后端加载图表结果和明细。

## 原生筛选器配置

用 `dashboard_get` 读取当前配置，再通过 `dashboard_submit` 的 `set_filters` 整体提交。保留未修改的筛选器、稳定 ID 和 `componentIds`。

```json
{
  "id": "businessDay",
  "label": "业务日期",
  "field": "day",
  "op": "in",
  "selectionMode": "single",
  "values": [],
  "componentIds": ["orders"],
  "hiddenOptions": ["2026-12-01"],
  "optionOrder": ["2026-12-07", "2026-12-06"],
  "defaultExpression": "addDays(today(), -1)"
}
```

- `hiddenOptions` 从候选项、搜索结果和全选中排除指定值。数据及已有筛选条件保持原样。
- `optionOrder` 把已存在且可见的指定值按配置顺序排在前面，其余值按原顺序显示。两个字段均适用于 `op: "in"`，值类型须与数据字段一致。
- 选择筛选器默认只列出符合其他生效条件且仍有数据的值。共用组件的筛选条件参与计算。通过 `optionScope: "all"` 可让某个筛选器列出完整候选项。
- `defaultExpression` 用于日期字段。读者打开看板时，按 `manifest.meta.timeZone` 求值。通过 `set_meta` 设置 IANA 时区，例如 `Asia/Shanghai`。默认使用 UTC。
- `today()` 返回当天。`startOf(date, "week")` 和 `endOf(date, "week")` 返回所在周期的首末日。周期可以是 `"week"`、`"month"`、`"quarter"` 或 `"year"`。周从周一开始。
- `add(date, -1, "month")` 按周期偏移日期。单位也可以是 `"day"`、`"week"`、`"quarter"` 或 `"year"`。目标月没有对应日期时取月末。已有的 `addDays(date, n)` 和 `startOfMonth(date)` 可继续使用。
- 表达式在打开时取代固定的 `values`。求值失败、日期范围颠倒，或选择结果不在可见候选项中时，此筛选器保持未选中。读者可以手动更改或清空默认值。
- 「恢复默认筛选」使用保存的 `values`，或在点击时重新求值 `defaultExpression`。选择筛选器没有可用默认值时，按候选顺序选第一个匹配值。范围和文本筛选需要明确配置默认内容。整组没有可用默认值时，保留当前筛选并提示检查配置或数据。

| 默认范围 | 表达式 |
| --- | --- |
| 过去 7 天（含今天） | `dateRange(add(today(), -6, "day"), today())` |
| 上个自然月 | `dateRange(startOf(add(today(), -1, "month"), "month"), endOf(add(today(), -1, "month"), "month"))` |
| 本季度至今 | `dateRange(startOf(today(), "quarter"), today())` |

### 快速排查筛选与联动

用 `inspect-filters` 查看筛选字段、已保存默认值、关联组件、图表维度和同时作用于该组件的其他筛选器。原生安装可把命令名换成 `charts-design-core`。

```sh
charts-design-runtime --project-root "/absolute/project" inspect-filters sales
charts-design-runtime --project-root "/absolute/project" inspect-filters sales --filter region
charts-design-runtime --project-root "/absolute/project" inspect-filters sales --component detail
charts-design-runtime --project-root "/absolute/project" inspect-filters sales --filter region --check --values '["华东"]'
```

加 `--check` 后，用同一数据版本计算两次，只改变目标筛选器。查看每个组件的前后行数、图表数据点数或指标值，以及变化、无匹配数据、被其他必选筛选阻止等结果。`--values` 是类型匹配的 JSON 数组，省略时用已保存值，选择筛选器没有保存值时取首个候选项。`--component` 可只检查一个组件。

本机进程正在使用 DuckDB 时，可在已连接的 MCP 会话做同样的对照。用 `dashboard_get` 确定绑定，向 `dashboard_view` 传同一 `expectedRevision`、`dataVersion` 和目标 `componentIds`。保留其他筛选条件，第一次将目标筛选器的 `values` 设为 `[]` 并临时设 `required: false`，第二次传实际测试值。用 `computed.filterUnavailable` 和计算结果确认生效情况。

| 现象 | 快速检查 |
| --- | --- |
| 改筛选后某张图不动 | 用 `inspect-filters --filter … --component … --check` 查该图的声明和实际变化。结果相同可换一个能区分数据范围的测试值。 |
| 搜不到一个筛选值 | 用 `dashboard_filter_options` 传相同的 `filters` 和搜索词。再用 `filters: []` 查看没有其他条件时是否存在；同时检查 `hiddenOptions` 和用户可选值清单。 |
| 点图后联动范围不对 | 查源图的 `binding.categoryField`，再查目标图的数据集、字段类型和 `linkGroup`。页面筛选的 `componentIds` 只描述该筛选器的作用范围。 |
| 筛选选项正常，结果为空 | 用 `dashboard_view` 带当前条件，只查受影响的 `componentIds`，查看 `computed.filterUnavailable`。有数据和布局问题时，再用 `dashboard_doctor` 查诊断。 |

## 性能排查

固定数据版本、筛选、入口和缓存状态。分别记录首屏、首次筛选及重复筛选耗时，区分预计算与浏览器查询。文件快照按 `staticFiles[datasetId]` 统计实际请求的 Parquet 文件，`staticOptions` 单独计数；同源图表复用数据引用。

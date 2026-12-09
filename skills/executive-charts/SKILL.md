---
name: executive-charts
description: 使用 Charts Design MCP 或 CLI 创建、修改、刷新、迁移和发布经营看板、KPI 记分卡及交互式图表。
---

# Executive Charts

在 Charts Design 中保存可编辑看板。每次项目调用都传 `projectRoot`，本地传资产目录绝对路径，远程传已配置的项目名。后续修改沿用同一项目和 `dashboardId`。

## 按任务执行

- **新建**：确定读者要判断的业务问题、数据粒度和指标口径，按下方布局选卡、选图。数据已知时，用一次 `dashboard_submit` 提交 `createTitle` 和全部声明。需先查数据时，用 `dashboard_create` 建空看板，导入后用 `dataset_preview` 核对字段与样本。
- **修改或刷新**：用 `dashboard_get` 读取当前草稿、修订和受影响组件的完整声明。只改指定内容，保留原顺序、稳定 ID、统计口径和筛选联动。提交时传 `expectedRevision`；若修订冲突，重新读取后合并。收到导出网页的改稿请求时，定位来源看板，在看板上修改后重新导出。
- **迁移历史页面**：先列出范围内的页面和入口。逐页按“原区块或操作 → 目标组件 ID → 对照结果”登记布局、指标与基期、图表系列、筛选、下钻、明细列与导出。按原顺序制作，在相同期间和筛选条件下逐项比对。交付时列出每页已核对数、总数和具体差异。有缺项或未核实项，标为未完成；缩减范围须由用户确认。

## 选型与提交

- 新建经营看板时，按「标题与全局筛选 → 核心指标卡 → 趋势与差异 → 分类拆解 → 通栏明细」排版。按[布局、卡型与图表指南](references/mcp-authoring.md#经营看板布局)确定尺寸、选型和数据要求。
- 用 `chart_recommend` 按业务问题和数据形态选型。要随筛选重算或点击联动时传 `requiresFilterBinding: true`，再用 `chart_declarations` 检查候选字段与绑定能力；已绑定 `categoryField` 的预设/动态编码图表由运行时自动提供点击联动及选中高亮/置灰，无需改用自定义 `echarts`。选择预设后按[组件制作规则](references/mcp-authoring.md)编排提交操作。
- 用 `put_source`、数据集操作和 `put_metric` 建立引用。项目已有 JSONL 时用 `put_dataset_file`，请求只传文件路径和字段。同比使用上年同一期间，环比使用上一等长期间。同一范围内先汇总两期再计算，基期缺失或为零时留空。比率保留分子和分母。
- `put_component` 和 `set_filters` 整体替换；修改时保留未改的绑定、详情与筛选条件。组件的几何、字段绑定或系列含义变化时，更新[组件结构图](references/mcp-authoring.md#组件结构图)。

## 交付

按[共享交付](references/mcp-authoring.md#保存与交付)选择保存回执、结果核对、临时预览、导出或工作区固定链接。

需要查字段时，按本次操作读取声明。例如修改单个组件读取 `charts://contract?tools=dashboard_get,dashboard_submit&operations=put_component`。多项用逗号分隔。全量声明在 `charts://contract`，工具列表用 `tools/list` 查询。

## 专项命令

在命令后附上任务说明或文件路径。

| 命令 | 进一步查阅 |
| --- | --- |
| `executive-charts best` | [布局尺寸、卡型与选图依据](references/mcp-authoring.md#经营看板布局) |
| `executive-charts read` | [数据版本、查询和指标定义](references/mcp-authoring.md#读取和核对看板) |
| `executive-charts write` | [组件声明、导入和 CLI 参数](references/mcp-authoring.md) |
| `executive-charts migrate` | [逐页迁移对照与验收](references/mcp-authoring.md#接入已有项目) |
| `executive-charts deliver` | [工作区发布、导出与失败处理](references/mcp-authoring.md#保存与交付) |

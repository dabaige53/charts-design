---
name: executive-charts
description: 使用 Charts Design MCP 或 CLI 创建、修改、刷新、迁移和发布经营看板、KPI 记分卡及交互式图表。
---

# Executive Charts

在 Charts Design 中保存可编辑看板。每次项目调用都传 `projectRoot`，本地传资产目录绝对路径，远程传已配置的项目名。后续修改沿用同一项目和 `dashboardId`。

## 按任务执行

- **新建**：明确业务问题、数据粒度和指标口径。数据已知时，用一次 `dashboard_submit` 提交 `createTitle` 与全部操作。项目内已有 JSONL 时用 `put_dataset_file`。需先看数据时，用 `dashboard_create` 建空看板，导入后用 `dataset_preview` 核对字段与样本。
- **修改或刷新**：已有同一看板的当前保存回执时，标题修改可直接传回执的 `revision` 作为 `expectedRevision`，提交 `{"op":"set_title","value":"新标题"}`。其他改动先用 `dashboard_get` 读草稿与受影响的完整声明。只改指定内容，保留顺序、稳定 ID、统计口径和联动。修订冲突时重新读取再合并。导出网页的改稿应修改来源看板后重新导出。
- **迁移历史页面**：按[迁移对照与验收](references/mcp-authoring.md#迁移非-mcp-看板)逐页保留布局、指标与交互。交付每页已核对数、总数和差异。

## 选型与提交

- 新建经营看板时，按「标题与全局筛选 → 核心指标卡 → 趋势与差异 → 分类拆解 → 通栏明细」排版。按[布局、卡型与图表指南](references/mcp-authoring.md#经营看板布局)确定尺寸、选型和数据要求。
- 用 `chart_recommend` 选型，需联动时传 `requiresFilterBinding: true`。用 `chart_declarations` 检查候选字段与绑定。按[组件制作规则](references/mcp-authoring.md#操作约定)提交。
- 先建来源与数据集，再定义指标。同比使用上年同一期间，环比使用上一等长期间。同一范围内先汇总两期再计算，基期缺失或为零时留空。比率保留分子和分母。
- `put_component` 和 `set_filters` 整体替换；修改时保留未改的绑定、详情与筛选条件。组件的几何、字段绑定或系列含义变化时，更新[组件结构图](references/mcp-authoring.md#组件结构图)。

## 交付

按[共享交付](references/mcp-authoring.md#保存与交付)选择保存回执、结果核对、临时预览、导出或工作区固定链接。

需要查字段时，只读本次操作的声明。例 `charts://contract?tools=dashboard_submit&operations=put_component`。多项用逗号分隔。`charts://contract` 提供完整声明，`tools/list` 列出工具。

## 专项命令

在命令后附上任务说明或文件路径。

| 命令 | 进一步查阅 |
| --- | --- |
| `executive-charts best` | [布局尺寸、卡型与选图依据](references/mcp-authoring.md#经营看板布局) |
| `executive-charts read` | [数据版本、查询和指标定义](references/mcp-authoring.md#读取和核对看板) |
| `executive-charts write` | [组件声明、导入和 CLI 参数](references/mcp-authoring.md) |
| `executive-charts migrate` | [逐页迁移对照与验收](references/mcp-authoring.md#接入已有项目) |
| `executive-charts deliver` | [工作区发布、导出与失败处理](references/mcp-authoring.md#保存与交付) |

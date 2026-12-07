# write · 写入与保存

| 条件 | 操作 |
| --- | --- |
| 新建，字段和口径已知 | `dashboard_submit(projectRoot, dashboardId, createTitle, operations)`；同批提交来源、数据、指标、组件、筛选和布局 |
| 新建，需先检查数据 | `dashboard_create` → 按回执修订导入 → `dataset_preview`。CSV 或行用 `dataset_import`（二选一，空行集需 `fields`） |
| 修改或刷新 | `dashboard_get` → `dashboard_submit(expectedRevision, operations)`。同一看板串行写入；刷新后重算受影响的指标与正文 |
| 已有 JSON 或旧工作区 | 按[文件命令](#声明文件与-cli)验证、导入或提交 |

### 操作约定

- **数据与指标**：少量行用 `put_dataset`，已有版本用 `put_dataset_ref`。声明来源、行粒度、字段类型、聚合、单位和精度。比例先合计分子、分母。
- **选型**：新增图表或 KPI 时，按业务问题调用 `chart_recommend`；需筛选重算或点击联动时传 `requiresFilterBinding: true`。对候选调用 `chart_declarations`，核对字段、基期及可绑定项，再提交选定的 code。迁移已有图形时直接查原型对应声明，保留原图语义。
- **制作**：图、卡、表通过 `put_component`，筛选通过 `set_filters`，各屏布局通过 `set_layout`。修改组件时读全原声明再整体替换，保留稳定 ID、绑定、交互和详情。组件跨数据集联动时，在相关组件设置相同 `linkGroup` 并保持联动字段同名同类型。
- **联动与高亮**：凡声明了 `binding.categoryField` 且存在可联动消费者的预设/动态编码图表（含 `r01`/`r02` 散点气泡、`c01`–`c08` 柱条/棒棒糖/哑铃、`t01`–`t04`/`t06` 折线、`k01`–`k05` 饼环/树图/帕累托、`f01`/`f02` 漏斗/流程、`m01`–`m03` 目标/告警、`fn02`–`fn04`、`d01`/`d03`、`r03` 热力），运行时原生处理点击联动及选中高亮/置灰，无需手写 `echarts` 选中样式或退回自定义渲染器。
- **筛选**：`set_filters` 整体替换。保留每个条件的字段和全部消费者；`in` 的空 `values` 清除该条件。
- **保存**：成功回执已含检查与保存。按[交付规则](mcp-delivery.md#edit-check-and-display)核对同一修订。

## 筛选、指标和图表的共同口径

- 按统计范围定义筛选，再登记 `componentIds`。逐个确认应重算的指标卡、图表、明细和导出都使用同一口径，并且所绑定的数据集具有筛选所需的字段和粒度。例如按授权状态查 OD 时，从 OD × 代理明细筛选后再聚合到 OD。只在 OD 总表加字段或只挂一个图表，得不到授权范围的结果。
- 沿用已验收的单选、多选和默认值。多选在同一条件内取并集，多个条件取交集。候选需级联时，使用其他已生效条件生成候选，排除当前条件本身。必选条件同时定义初始值和重置后的值。在实际读者页验证这些行为；当前版本有能力缺口时，写明具体缺口。
- 对齐筛选后的分子、分母和统计单位。跨明细汇总时按业务实体计数，例如一条主责航段的计划座位在多航程结果中只计一次。区分无匹配记录、口径不可计算和有记录但结果为零。组件无法按所选口径显示结果时，按看板的空态约定显示缺值（例如 `-`）；业务零值保留为零。明确标注有意保留全量口径的对照组件。
- 源端已验收的图表系列、颜色含义、标签、缩放和点击目标是交互合同。组件改动以实际可联动结果为验收依据，结合目标版本的原生预设、字段绑定和 `linkGroup` 核对。

## 组件结构图

随 `put_component` 提交。legacy 写 `config.presentation.structureDiagram`，其余写 `presentation.structureDiagram`。

按当前 `structureDiagramSchema` 填 `version: 1`、`viewBox`、`svg`、`annotations`。标注填稳定 `id`、`anchor`、`label`，可选 `align`。指标引用 `metricId`，其余标记用 `name`、`description`。SVG 仅含静态几何与文字，体现轴、单位和系列。几何、绑定或系列含义改变时更新。

## MCP 声明结构

| 操作 | 填写内容 |
| --- | --- |
| `put_source`、`put_dataset` 或 `put_dataset_ref` | 来源 ID、数据集 ID、字段与行或已有版本引用 |
| `put_metric` | 指标 ID、来源字段或分子分母、聚合及显示单位 |
| `put_component` | `id` 和完整 `value`；按声明填写组件类型、预设、指标与字段绑定 |
| `set_filters` | 完整筛选数组；每个条件指定字段、操作、选值和目标组件 ID |
| `set_layout` | `breakpoint` 和完整位置数组 `value`；每项填写 `id, x, y, w, h` |

把操作按引用顺序放入 `dashboard_submit.operations`。新建传 `dashboardId`、`createTitle`，修改传原 ID 和 `expectedRevision`。字段类型与必填项取当前连接的 `charts://contract`。

## 上传大文件

迁移已有远程原项目时，可用 `charts-design-runtime remote upload` 更新数据，或用 `charts-design-runtime transfer` 迁入新页面。中断后沿用状态文件；校验完成后用 `put_dataset_ref` 绑定已传版本。日常产品交付沿用[工作区发布](mcp-delivery.md#export-and-publication)。

## 渲染方式

优先使用合同内的指标卡、图表预设和表格。仅当预设无法表达所需业务关系时，明确缺少的能力，再使用合同支持的自定义组件，核对筛选、转表与导出。结构图只解释字段与图形的关系，业务数值由组件绑定生成。

图表声明 `kind: "legacy", family: "chart"`。预设填 `code/data/presentation`，明确轴、系列、单位、表头和绑定。自定义 ECharts 填 `renderer: "echarts"` 和完整 `echarts`；HTML 填 `renderer: "html"` 和 `html`，在隔离帧中使用 `window.chartData`。自定义组件用 `table: {headers, rows}` 提供转表与 CSV。仅支持绑定的组件可接收筛选，单独指定 `datasetId` 不会触发重算。

## 声明文件与 CLI

```sh
charts-design-runtime --project-root "$project" get overview
charts-design-runtime --project-root "$project" export overview --format json --output overview.json
charts-design-runtime validate --file overview.json
charts-design-runtime --project-root "$project" call dashboard_submit --json-file submit.json
charts-design-runtime --project-root "$project" import imported --file overview.json
charts-design-runtime --project-root "$project" import-workspace imported --path "$workspace"
```

`get` 输出回执，JSON 导出输出完整文档；`--json-file -` 读取标准输入。每批最多 200 项操作，分批沿用返回修订。草稿用 `patch ID --expected REVISION --file operations.json`；`set_meta` 和 `put_component` 整体替换。导入已有资产用新 ID，核对迁移说明、字段和绑定后保存。

CSV 通过 `fields` 控制编号、日期、布尔和数值类型；保留空值和前导零。JSON 标量须匹配类型。完整数据导出用 `export ID --format csv --dataset DATASET --output PATH`，按表格范围导出改用 `--component TABLE`。

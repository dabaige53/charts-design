# write · 写入与保存

| 条件 | 操作 |
| --- | --- |
| 新建，字段和口径已知 | `dashboard_submit(projectRoot, dashboardId, createTitle, operations)`；同批提交来源、数据、指标、组件、筛选和布局 |
| 新建，需先检查数据 | `dashboard_create` → 按回执修订导入 → `dataset_preview`。CSV 或行用 `dataset_import`（二选一，空行集需 `fields`） |
| 修改或刷新 | `dashboard_get` → `dashboard_submit(expectedRevision, operations)`。同一看板串行写入；刷新后重算受影响的指标与正文 |
| 已有 JSON 或旧工作区 | 按[文件命令](#声明文件与-cli)验证、导入或提交 |

### 操作约定

- **数据与指标**：少量行用 `put_dataset`，项目内的 JSONL 用 `put_dataset_file`，已导入版本用 `put_dataset_ref`。声明来源、行粒度、字段类型、聚合、单位和精度。比例先合计分子、分母。
- **选型**：新增图表或 KPI 时，按业务问题调用 `chart_recommend`；需筛选重算或点击联动时传 `requiresFilterBinding: true`。对候选调用 `chart_declarations`，核对字段、基期及可绑定项，再提交选定的 code。迁移已有图形时直接查原型对应声明，保留原图语义。
- **制作**：图、卡、表通过 `put_component`，筛选通过 `set_filters`，各屏布局通过 `set_layout`。修改组件时读全原声明再整体替换，保留稳定 ID、绑定、交互和详情。组件跨数据集联动时，在相关组件设置相同 `linkGroup` 并保持联动字段同名同类型。
- **联动与高亮**：凡声明了 `binding.categoryField` 且存在可联动消费者的预设/动态编码图表（含 `r01`/`r02` 散点气泡、`c01`–`c08` 柱条/棒棒糖/哑铃、`t01`–`t04`/`t06` 折线、`k01`–`k05` 饼环/树图/帕累托、`f01`/`f02` 漏斗/流程、`m01`–`m03` 目标/告警、`fn02`–`fn04`、`d01`/`d03`、`r03` 热力），运行时原生处理点击联动及选中高亮/置灰，无需手写 `echarts` 选中样式或退回自定义渲染器。
- **筛选**：`set_filters` 整体替换。保留每个条件的字段和全部消费者；`in` 的空 `values` 清除该条件。
- **保存**：成功回执已含检查与保存。按[交付规则](mcp-delivery.md#edit-check-and-display)核对同一修订。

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

`put_dataset_file` 用于 `dashboard_submit` 和 CLI 的 `submit`。它接受 `id`、`meta` 和项目内相对路径 `file`，例如 `data/sales.jsonl`。JSONL 每行一个 JSON 对象，`meta` 与 `put_dataset` 相同。Runtime 直接读取文件并保存到数据集。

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
charts-design-runtime --project-root "$project" submit overview --title "经营看板" --file operations.json
charts-design-runtime --project-root "$project" submit overview --expected "$revision" --file edits.json
charts-design-runtime --project-root "$project" import imported --file overview.json
charts-design-runtime --project-root "$project" import-workspace imported --path "$workspace"
```

`get` 输出回执，JSON 导出输出完整文档；`--json-file -` 读取标准输入。每批最多 200 项操作，分批沿用返回修订。草稿用 `patch ID --expected REVISION --file operations.json`；`set_meta` 和 `put_component` 整体替换。导入已有资产用新 ID，核对迁移说明、字段和绑定后保存。

`submit --file` 直接读取操作数组，也可用 `--file -` 读取标准输入。新建时传标题，修改时传回执中的修订。两种操作都走 `dashboard_submit` 的检查和保存。

CSV 通过 `fields` 控制编号、日期、布尔和数值类型；保留空值和前导零。JSON 标量须匹配类型。完整数据导出用 `export ID --format csv --dataset DATASET --output PATH`，按表格范围导出改用 `--component TABLE`。

## 接入已有项目

在已有页面中修改看板时，先确认数据来源、业务含义和保留的交互，再选择渲染入口。

## 确定范围

- 找到页面入口、构建命令、路由、认证和数据加载位置。
- 确认交付形式：Runtime 看板、导出网页，或现有框架中的组件。
- 处理当前页面时，确认数据、单位、计算公式、受筛选影响的组件，以及原有的导出和批注操作。
- 沿用组件稳定 ID；业务内容的修改以用户要求为准。

## 迁移非 MCP 看板

先列出授权范围内的页面与入口，再逐页建立下方审查表。以原件的区块顺序、指标口径、图表系列、筛选消费者、明细与跨页操作为基准。把每个源项映射到目标声明 ID；用户明确要求的改动单独注明。

按[原生制作规则](#write--写入与保存)保存可编辑看板。沿交付入口核对页面加载的看板 ID 和版本。交付时逐页列出源项总数、已核对一致数和剩余差异。缺同比基期、图表系列、下钻或导出字段均算缺项。无法验证的部分标记“未核实”；有缺项或未核实项时保留“未完成”。缩减范围须经用户明确同意。

## 映射组件

| 内容 | 接入要求 |
| --- | --- |
| KPI | 主值、单位和比较值绑定已定义指标；定义和解读进入详情 |
| 图表 | 按原图核对预设、系列与交互；预设能力不足时按渲染规则处理 |
| 筛选 | 单选、多选、日期等条件绑定明确字段和消费者 |
| 表格 | 列键、标题、单位、排序与分页使用同一数据范围 |
| 详情 | 业务定义、公式和明细对应当前组件与筛选，数据集保留原来源绑定 |

声明与渲染入口见 [组件渲染](#渲染方式)；CLI 校验见 [工作区命令](#声明文件与-cli)。

## 集成与检查

1. 明确页面布局、数据查询、筛选状态和组件生命周期的负责模块。
2. 接通一个完整业务区域，检查原始数值、过滤结果及单位，再处理其余区域。
3. 更新时保留图表实例，卸载时清理监听和资源，隔离不同看板的状态。
4. 按原页核对区块顺序、标题、工具栏、表格对齐和窄容器溢出。
5. 按同一数据范围复核改动涉及的数值、明细和联动，记录已验证项及具体缺口。

## 从外部历史报表迁入 MCP

源报表由其他项目、BI 系统、旧网页或工作簿维护时，主 Agent 在可委派时安排独立子代理审查原件，否则自行按同一张表审查。给它源版本、可读入口、指定页面和数据期间、允许使用的角色与证据位置。让它从原件出发，避免照着迁移草稿倒推需求。主 Agent 可同时检查目标 MCP 合同和数据可用性。当前项目内的日常改稿沿用已有声明和编辑流程。

**子代理交付。** 在业务工作区保存一份可复用的逐页对照表。先从目录、路由、标签、报告章节、弹层和条件可见分支列出页清单，再逐页跟踪控件定义、数据查询、事件处理和实际输出。每项记下稳定编号、源位置（文件与函数、工作表单元格或可重放操作）、适用角色与期间。每页逐类对数，确实没有的类别记 0，因权限或原件缺失而无法检查的类别记“未核实”。若原件经构建或发布，沿发布指针、索引和分区文件追到实际加载的快照，登记版本、文件指纹、角色和期间，使目标端能重放同一输入。区分界面文案、源端实测和目标合同；遇到文案与实测不一致时，两者都记入证据。

| 审查对象 | 源端要记录的细节 | MCP 映射 |
| --- | --- | --- |
| 筛选器 | 标签与内部值、选项来源与授权范围、默认/全选/清空、单选多选、日期、级联顺序、搜索，以及切页后哪些状态保留 | 记录 filter ID、field、op、values、selectionMode 和明确的 componentIds。表内筛选用 scope=table，只指向该表。核实目标宿主的选项和清除语义 |
| 关联条件 | 区分查询关联（两端键、粒度、连接类型、去重、空值）和界面联动。逐事件列出触发源、键、条件、更新对象、保持原值的对象、再次点击或清除的结果 | 查询侧先保持行数和聚合粒度。页面筛选使用显式消费者。图形点击需单独对照 Runtime 的联动规则和实际目标集合 |
| 图表 | 记录图形、系列字段、分组/堆叠、排序、Top N 与其他项、气泡大小/色阶、轴和单位、阈值、缩放、悬浮与点击 | 查 chart_declarations(code)，将标记、编码、指标和数据集逐项绑定。逐项比对分类、系列、排序与视觉编码 |
| 表格 | 行粒度、列键与顺序、单位、合计、组内重算、初始排序、分页、表内搜索、下载范围和空态 | 记录 table ID、datasetId、列与聚合声明。分别比对屏幕首行、总行数、合计及 CSV，记录导出是否包含完整匹配行 |
| 指标与正文 | 对象、来源字段和业务定义、时间口径、公式及分子分母、汇总顺序、基期、空值/零分母、单位和精度。追踪 KPI、图例、表格、图注中同名指标 | 登记 source、dataset、metric 的稳定 ID。比例先分别汇总再相除时用 ratio；按原规则核实基期和舍入。报告保留正文、图注、来源及表内筛选，按需选 filtered-report |

审查表可直接使用以下列。一个筛选器影响多个组件时记全消费者；同一次点击对不同组件的预期不同，可拆为多行并沿用事件编号。

| 页 / 源项编号 | 源位置及定义 | 账号、期间、初始状态与操作 | 源端预期（变化 / 保持） | MCP 页 / 声明 ID 与支持方式 | 目标实测及证据 | 差异或缺口 |
| --- | --- | --- | --- | --- | --- | --- |

子代理交接时按页列明筛选、关联、图、表和指标的数量、证据来源及未覆盖入口。主 Agent 用同一张表补齐目标映射和实测。支持方式写“原生”“已有适配”或“能力缺口”，引用当前服务的合同、声明或实际运行证据。只从源端收集到的未知项保留“未核实”，避免填入猜测的公式。

**主 Agent 转换。** 按[原生 MCP 创作流程](#write--写入与保存)直接提交每页的来源、数据、指标和组件；需要文件审阅或重复提交时保存声明 JSON。导入后的字段与样本用 `dataset_preview` 检查，无需先创建临时表。优先用连接版本原生筛选器、图形绑定和报告组件。原生运行时的点击联动可触及同数据集的其他组件，跨数据集还需匹配 linkGroup 与字段。按源端事件逐一验证点击影响的组件；永久筛选器的 componentIds 只用于定位永久筛选范围。同时核对受影响组件、应保持原值的组件和清除后的结果。自定义 ECharts 快照、隔离的 HTML 和本地 Runtime 补丁各有宿主边界，相关能力须在目标版本及交付形式中验证。发现原生能力不足时，说明具体操作、受影响的范围和已有适配；若须新增 Runtime 行为或改变业务语义，再由用户决定取舍。

**验收。** 用同一快照、账号范围、月份和选中状态，重放默认、单筛选、组合、点击、清除、空结果，以及源端存在的跨页操作。点选前后都要试重复点击、空白清除；在穿透状态下执行分页、排序、列显隐和导出，观察是否意外清除或保留选择。导出范围用实际文件的行数、列数核对。记录可复算结果（例如分子/分母、分类与系列、行数），覆盖每个控件和每条联动的正反向断言。对照表中每项须有实测记录或具体缺口。涉及受限数据时，在实际交付宿主分别核对可见选项和受保护的数据文件。工具校验、实际宿主交互、线上访问分别记录证据。自行修复可还原的差异；仅当缺少必要源材料或确需改变业务行为时，把剩余决策一次说明，继续完成独立部分。交付注明缺口影响的页、指标与操作。

---
name: executive-charts
description: 使用 Charts Design MCP 或 CLI 创建、修改、刷新、迁移和发布经营看板、KPI 记分卡及交互式图表。
---

# Executive Charts

在 Charts Design 中保存可编辑看板。一个 Dashboard 对应一个标准作者项目目录，即 MCP 的 `projectRoot`（远程传已配置的项目名）。Page 是最小创作单位，Dashboard 是最小发布和采集单位，单 Page 与多 Page 使用同一目录结构。保存直接更新正式声明，历史、比较与回退由 Git 管理。MCP 与 CLI 统一面向新版标准工作树，不暴露 `dashboard_migrate`、`dashboard_migration_rollback`、`backupId` 等旧入口；遇到非标准或旧目录时返回 `INVALID_PROJECT_FORMAT` 并保持原样。

## 按任务执行

- **图表配色**：用户指定色盘时，从 `chart_declarations` 的 `chartPalettes.enum` 选择标识，在 `dashboard_init` 或 `dashboard_update` 传入 `palette`，例如 `"PuPk"`。只在需要例外的图表上设置 `config.palette`。更新时省略色盘保留现状，传 `null` 清除全局色盘。
- **新建**：明确业务问题、数据粒度和指标口径。用 `dashboard_init` 初始化空白 Dashboard（只生成 `charts-project.json` 与首个 `pages/<pageId>/page.json`）；用 `page_create` 新增 Page 并更新页面清单。用 `page_submit` 一次提交操作；项目内已有 JSONL 时用 `put_dataset_file`；需先看数据时导入后用 `dataset_preview` 核对字段与样本。
- **修改或刷新**：已有当前保存回执时，标题修改可直接传回执修订作为 `expectedRevision`，调用 `page_submit` 提交 `{"op":"set_title","value":"新标题"}`。其他改动先用 `page_get` 读取当前正式声明与受影响部分。只改指定内容，保留页面顺序、Dashboard/Page/组件稳定 ID、统计口径和联动。修订冲突时重新读取再合并。导出网页的改稿应修改来源项目后重新导出。
- **迁移历史页面**：按[迁移对照与验收](#迁移非-mcp-看板)逐页保留布局、指标与交互。交付每页已核对数、总数和差异。

## 选型与提交

- 新建经营看板时，按「标题与全局筛选 → 核心指标卡 → 趋势与差异 → 分类拆解 → 通栏明细」排版。按[布局、卡型与图表指南](#经营看板布局)确定尺寸、选型和数据要求。
- 用 `chart_recommend` 选型，需联动时传 `requiresFilterBinding: true`。用 `chart_declarations` 检查候选字段与绑定。按[组件制作规则](#操作约定)提交。
- 先建来源与数据集，再定义指标。同比使用上年同一期间，环比使用上一等长期间。同一范围内先汇总两期再计算，基期缺失或为零时留空。比率保留分子和分母。
- `put_component` 和 `set_filters` 整体替换；修改时保留未改的绑定、详情与筛选条件。组件的几何、字段绑定或系列含义变化时，更新[组件结构图](#组件结构图)。

## 交付

按[共享交付](#保存与交付)选择保存回执、结果核对、临时预览、导出或工作区固定链接。

需要查字段时，只读本次操作的声明。例 `charts://contract?tools=page_submit&operations=put_component`。多项用逗号分隔。`charts://contract` 提供完整声明，`tools/list` 列出工具。

## 专项命令

在命令后附上任务说明或文件路径。

| 命令 | 进一步查阅 |
| --- | --- |
| `executive-charts best` | [布局尺寸、卡型与选图依据](#经营看板布局) |
| `executive-charts read` | [数据版本、查询和指标定义](#读取和核对看板) |
| `executive-charts write` | [组件声明、导入和 CLI 参数](#write--写入与保存) |
| `executive-charts migrate` | [逐页迁移对照与验收](#接入已有项目) |
| `executive-charts deliver` | [工作区发布、导出与失败处理](#保存与交付) |

## write · 写入与保存

| 条件 | 操作 |
| --- | --- |
| 新建，字段和口径已知 | `dashboard_init(projectRoot, dashboardId, title, pageId, pageTitle)`（新增页用 `page_create`）→ `page_submit(pageId, expectedRevision, operations)`；同批提交来源、数据、指标、组件、筛选和布局 |
| 新建，需先检查数据 | `dashboard_init` / `page_create` → 按回执修订导入 → `dataset_preview`。CSV 或行用 `dataset_import`（二选一，空行集需 `fields`） |
| 修改或刷新 | `page_get` → `page_submit(pageId, expectedRevision, operations)`（调整 Dashboard 标题、默认页、页面顺序或采集配置用 `dashboard_get` / `dashboard_update`）。同一页串行写入；刷新后重算受影响的指标与正文 |
| 已有 JSON 声明 | 按[文件命令](#声明文件与-cli)验证、导入或提交 |

### 操作约定

- **数据与指标**：少量行用 `put_dataset`，项目内的 JSONL 用 `put_dataset_file`，已导入版本用 `put_dataset_ref`。声明来源、行粒度、字段类型、聚合、单位和精度。比例先合计分子、分母。
- **选型**：新增图表或 KPI 时，按业务问题调用 `chart_recommend`；需筛选重算或点击联动时传 `requiresFilterBinding: true`。对候选调用 `chart_declarations`，核对字段、基期及可绑定项，再提交选定的 code。迁移已有图形时直接查原型对应声明，保留原图语义。
- **制作**：图、卡、表通过 `put_component`，筛选通过 `set_filters`，各屏布局通过 `set_layout`。修改组件时读全原声明再整体替换，保留稳定 ID、绑定、交互和详情。组件跨数据集联动时，在相关组件设置相同 `linkGroup` 并保持联动字段同名同类型。
- **联动与高亮**。按[点击联动与选中高亮](#点击联动与选中高亮)设置分类字段和消费者。
- **筛选**：`set_filters` 整体替换。保留每个条件的字段和全部消费者；`in` 的空 `values` 清除该条件。
- **保存**：成功回执已含检查与保存。按[交付规则](#edit-check-and-display)核对同一修订。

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

把操作按引用顺序放入 `page_submit.operations`。新建空白 Dashboard 先用 `dashboard_init`，新增页用 `page_create`，再传 `pageId` 和 `expectedRevision` 调用 `page_submit`。字段类型与必填项取当前连接的 `charts://contract`。

`put_dataset_file` 用于 `page_submit` 和 CLI 的 `submit`。它接受 `id`、`meta` 和项目内相对路径 `file`，例如 `pages/overview/datasets/sales.jsonl`。JSONL 每行一个 JSON 对象，`meta` 与 `put_dataset` 相同。Runtime 直接读取文件并保存到数据集。

## 上传大文件

迁移已有远程原项目时，可用 `charts-design-runtime remote upload` 更新数据，或用 `charts-design-runtime transfer` 迁入新页面。中断后沿用状态文件；校验完成后用 `put_dataset_ref` 绑定已传版本。日常产品交付沿用[工作区发布](#export-and-publication)。

## 渲染方式

优先使用合同内的指标卡、图表预设和表格。仅当预设无法表达所需业务关系时，明确缺少的能力，再使用合同支持的自定义组件，核对筛选、转表与导出。结构图只解释字段与图形的关系，业务数值由组件绑定生成。

图表声明 `kind: "legacy", family: "chart"`。预设填 `code/data/presentation`，明确轴、系列、单位、表头和绑定。自定义 ECharts 填 `renderer: "echarts"` 和完整 `echarts`；HTML 填 `renderer: "html"` 和 `html`，在隔离帧中使用 `window.chartData`。自定义组件用 `table: {headers, rows}` 提供转表与 CSV。仅支持绑定的组件可接收筛选，单独指定 `datasetId` 不会触发重算。

## 声明文件与 CLI

```sh
charts-design-runtime --project-root "$project" get overview
charts-design-runtime --project-root "$project" export overview --format json --output overview.json
charts-design-runtime validate --file overview.json
charts-design-runtime --project-root "$project" call page_submit --json-file submit.json
charts-design-runtime --project-root "$project" submit overview --title "经营看板" --file operations.json
charts-design-runtime --project-root "$project" submit overview --expected "$revision" --file edits.json
charts-design-runtime --project-root "$project" import imported --file overview.json
```

`get` 输出回执，JSON 导出输出完整文档；`--json-file -` 读取标准输入。每批最多 200 项操作，分批沿用返回修订；`set_meta` 和 `put_component` 整体替换。导入已有资产用新 Page ID，核对字段、口径和绑定后保存。

`submit --file` 直接读取操作数组，也可用 `--file -` 读取标准输入。新建页时传标题，修改时传回执中的修订。两种操作都走 `page_submit` 的检查和保存。

CSV 通过 `fields` 控制编号、日期、布尔和数值类型；保留空值和前导零。JSON 标量须匹配类型。完整数据导出用 `export ID --format csv --dataset DATASET --output PATH`，按表格范围导出改用 `--component TABLE`。

## 接入已有项目

在已有页面中修改看板时，先确认数据来源、业务含义和保留的交互，再选择渲染入口。

## 确定范围

- 找到页面入口、构建命令、路由、认证和数据加载位置。
- 确认交付形式：Runtime 看板、导出网页，或现有框架中的组件。
- 处理当前页面时，确认数据、单位、计算公式、受筛选影响的组件，以及原有的导出和批注操作。
- 沿用组件稳定 ID；业务内容的修改以用户要求为准。

## 迁移非 MCP 看板

**作者目录按 Dashboard 组织，迁移按 Page 验收。** 先列出授权范围内的页面与入口，再逐页建立对照审查表。以原件的区块顺序、指标口径、图表系列、筛选消费者、明细与跨页操作为基准，保留组件稳定 ID、指标口径、布局和联动；把每个源项映射到目标 Page 及组件 ID，用户明确要求的改动单独注明。

按[原生制作规则](#write--写入与保存)保存可编辑看板（`datasets/`、`sql/`、`metrics/`、`assets/`、`collector/`、`scripts/`、`docs/` 按实际引用维护，`scripts/` 和 `docs/` 留在作者项目，不要求作者根目录与发布目录逐文件相同）。沿交付入口核对页面加载的 Dashboard/Page ID 和版本。交付时逐页列出源项总数、已核对一致数和剩余差异。缺同比基期、图表系列、下钻或导出字段均算缺项。数据或交互尚未核实的页面标记“未核实”并保留“未完成”。缩减范围须经用户明确同意。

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

## 经营看板布局

| 从上到下 | 放什么 | 判断规则 |
| --- | --- | --- |
| 标题与全局筛选 | 主题、期间、筛选条件 | 生效范围可见；条件绑定到所有相关组件 |
| 指标卡 | 核心结果、目标、差额 | 桌面指标卡置顶并排一行。可比值同单位、同精度；小屏分行后再排图 |
| 趋势与差异 | 时间序列、实际与同期基准 | 同期并排、时间对齐。正负差额共用零线 |
| 分类拆解 | 区域排名、渠道构成 | 条形按要比较的指标排序；占比只用可加总的非负数据 |
| 明细 | 识别记录的维度、原始金额、差额 | 底部通栏，同一筛选范围内可复算指标 |

此顺序用于新建经营看板。已有看板沿用原布局，只有用户要求重排时才调整。选型与绑定遵循[组件制作规则](#write--写入与保存)。

## 指标卡参数

`operation.value.config` 定义卡面，`operation.value.binding.measures` 把可重算的卡面字段映射到项目指标 ID。同比和环比在 `binding.comparisons` 分别指定本期与对应基期。微趋势用 `binding.timeField` 指定分组字段。若完成率指标以 0–1 存储，用 `binding.scale.percent: 100` 转成进度字段所需的百分数。

| 要表达的关系 | 准备的数据与参数 |
| --- | --- |
| 当前规模 | 指标、聚合方式、单位和精度 |
| 同比、环比 | 本期与各基期的起止时间、同范围汇总值、比较标签。变化率按（本期－基期）/ 基期计算，基期缺失或为零时留空 |
| 趋势与累计 | 时间字段、粒度、排序、每期值，以及卡面主值的汇总范围 |
| 目标与达成 | 同口径实际值、目标值、达成率单位。业务有明确阈值时才设置分档 |
| 两项对照 | 两个指标的名称、可比范围、统一单位和精度 |

## 按问题选指标卡

选卡时同时看业务问题、可用字段、是否需要筛选联动。先从下表找出能回答问题的卡型，再与 `chart_recommend` 的候选交叉核对。六张卡各自回答具体问题，同口径比较可重复使用合适的卡型。

| 读者要看什么 | 从这些卡型中选择 |
| --- | --- |
| 一个数有多大 | `mc01` 常规主值；`mc16` 用大字强调全页最重要的一个数 |
| 变化多少 | `mc02` 同时看同比和环比；`mc14` 看两期绝对量和变化率 |
| 怎样变化 | `mc03` 读连续走势；`mc12` 用柱高逐期比较数量 |
| 目标或评分 | `mc04` 用横条扫读完成率；`mc05` 定位量程内的分值；`mc11` 同时看实际量与完成率；`mc13` 看实际量、目标线与业务分档 |
| 多个指标或构成 | `mc06` 并列两个指标；`mc09` 看总量的两部分；`mc15` 逐项读同一主题的指标清单 |
| 名次、风险或分布 | `mc07` 看名次和梯队；`mc08` 看已触发的阈值；`mc10` 看中位数、四分位和极值 |

用随 Skill 提供的 [指标卡 CLI](scripts/card.py) 按名称或编号取 JSON。从 Skill 目录运行；默认输出一条 `put_component` 操作。

```sh
python3 scripts/card.py 同环比波动卡
python3 scripts/card.py mc02 --info
python3 scripts/card.py --list
```

`--info` 同时给出用途、所需数据、字段和可绑定目标。名称片段只在唯一匹配时返回组件。把操作中的演示值、来源、数据集和指标 ID 换成项目实际值，再加入 `page_submit.operations`。需要联动时检查 `filterBinding`。`mc07`、`mc08`、`mc09`、`mc10` 和 `mc15` 只支持快照。

## 按问题与证据选图

| 读者的问题 | 候选图表 |
| --- | --- |
| 哪个类别更大，离基准多远？ | `c01` 单系列柱、`c02` 排序条、`c03` 分组柱、`c04` 正负偏离、`c05` 得分棒棒糖、`c06` 两端点哑铃、`c07` 重叠对照、`c08` 两组镜像 |
| 时间上怎样变化？ | `t01` 单线、`t02` 实测与预测、`t03` 阶梯、`t04` 堆叠面积、`t05` 两期斜率、`t06` 双轴柱线 |
| 总量由谁贡献？ | `k01` 中心环形、`k02` 多组百分比堆叠、`k03` 矩形树、`k04` 帕累托累计贡献、`k05` 单层饼、`k06` 父子两层构成 |
| 数值在哪里集中？ | `d01` 已分箱频数、`d02` 各组五数概括、`d03` 已估计密度、`d04` 星期与小时矩阵。原始观测直接用 `histogram` 或 `boxplot` |
| 哪些对象相关或相连？ | `r01` 四象限、`r02` 散点与气泡、`r03` 相关矩阵、`r04` 网络、`r05` 多维雷达。原始成对观测拟合直线用 `regression` |
| 哪里流失，流向何处？ | `f01` 逐阶段漏斗、`f02` 节点间有量流向、`f03` 按起始批次比较留存。只有顺序关系时，使用 `f02` 的动态顺序流程 |
| 什么造成了差异？ | `fn01` 瀑布归因、`fn02` 两条序列的平衡点、`fn03` 参数敏感性、`fn04` 统一基期指数 |
| 是否达标或越界？ | `m01` 多项对同一目标、`m02` 预测情景区间、`m03` 多对象阈值、`m04` 单项进度 |

[逐图 JSON](references/chart-structures.json) 按预设 code 或统计图类型查找。`question` 用于选型，`dataNeeded` 说明每个输入字段的含义，`operation` 给出完整组件结构。保留预设的 JSON 键，将数组、标签、单位、阈值和 ID 换成实际数据。结构中的数字仅说明字段形状。

需要联动时查 `filterModes`。含 `preset` 时，把 `presetBinding` 放入组件的 `value.binding`，设置对应的 `value.datasetId`，并映射到真实维度和指标。含 `encoding` 时，可直接采用该条目的 `encodingOperation`。空数组表示固定快照。目前共 31 个预设支持筛选重算与点击联动（29 个支持 `preset` 绑定，另含 `f02`、`r03` 的 `encoding` 绑定）；仅 9 个复杂多维/层级/单值预设（`d02`、`d04`、`f03`、`fn01`、`k06`、`m04`、`r04`、`r05`、`t05`）为固定快照。原始观测统计图使用固定数据集，每图最多 5,000 行。

### 点击联动与选中高亮

- **触发条件**：组件声明了 `binding.datasetId` 和 `binding.categoryField`（包括预设绑定与动态 `encoding`），且同页存在其他绑定组件共享同一数据集（或相同的 `linkGroup`）及同名同类型字段时，运行时自动开启点击联动。
- **自动高亮与置灰**：点击数据项后，运行时会为来源图自动应用选中高亮和其余项置灰，涵盖柱/条图、散点/气泡（含 `r01`、`r02`、`c06`、`c05`）、折线/面积、饼/环图、漏斗、矩形树图、热力图、关系/桑基图、箱线图与旭日图；无需为高亮单独编写 `echarts` 样式覆盖或改用 `renderer: "echarts"`。
- **时间粒度与清除**：启用 `binding.timeGrain: true` 的趋势图点击月度或季度节点时，会自动生成对应日期区间联动筛选并保持节点高亮；再次点击同一项、关闭筛选条标签或重置筛选即可恢复。

## 尺寸与自适应

用 `set_layout` 分别写入 `desktop`（12 列）、`tablet`（8 列）、`mobile`（4 列）。每个断点的 `value` 列全组件，每个 ID 出现一次。`x/y` 从零计，`w/h` 用网格列数和行数，默认行高 48px。六卡桌面首行设 `y=0, w=2`，`x` 依次为 0、2、4、6、8、10。窄屏宽卡通栏，全部指标结束后再排图。沿用组件标题与图表的默认字阶。
KPI 常用 4 行，大字或清单卡 5 行，图表 8 行，主图 10 行。保存后检查 `KPI_MIXED_ROW`（指标与其他卡纵向重叠）、`KPI_CARD_SIZE`（卡型尺寸）和 `CHART_CARD_HEIGHT`（图表高度）提示。

桌面表格按默认页实际行数预留标题、表头、完整行和分页栏。搜索和分页共用筛选范围并保持卡高。宽表可横向滚动，识别记录的字段靠前，相关数值列相邻；比较占比时并列本期、同期和百分点差。

## 数值格式

优先沿用已确认的指标单位和精度。缺少展示约定时，金额标币种，小额用千分位，大额用万或亿并保留一位小数；百分数一位小数，单位成本单价四位小数。增长率显示正负号，份额之差用百分点。先计算后舍入，保留缺失与真实零值。

同列的表头、单元格对齐，数值用等宽数字。共享表格沿用组件默认对齐；显式设置对齐时文字靠左、数值靠右、状态居中。颜色沿用主题，变动方向同时用符号表示。

## 操作与更新

- 筛选标题用业务维度名，年份等数字放入选项；“全部”用空条件表示。表内条件写清作用范围。默认让非关键词筛选按声明顺序横向排满，空间不足时换行并保留选值。需要指定常显项时才设置 `alwaysVisible`，其余项收入「更多筛选」。
- 只向明确绑定的消费者应用条件。收起菜单后显示生效值，所有支持点击联动的图型在选中时由运行时自动高亮并置灰其余项，再次点击或清除筛选时恢复。局部重算期间保留现有内容。
- 操作集中在标题右侧，窄卡次要操作进菜单。只显示组件支持的动作，保留键盘焦点、可访问名称和触屏明细入口。Tooltip 显示数据与单位，避免被卡片裁剪。

## 保存与交付

## Edit, check and display

沿用原项目的 `projectRoot`、`pageId` 和成功回执的修订。只改标题、文案或说明时，确认回执后交付。计算或绑定改变时，用 `page_view` 的 `responseMode: "patch"`、`componentIds` 和 `includeEvidence: true` 读取受影响结果。对照同一数据版本确认改动的指标、期间或筛选；筛选变化同时检查选中、清除及受影响组件。布局和呈现变化在所需预览中确认。

## Export and publication

| 用户要什么 | 调用 |
| --- | --- |
| 已保存版本的临时预览 | `page_preview`，取 `browserLinks.viewUrl` |
| JSON 或当前视图 HTML | `page_export` |
| 全部匹配行 CSV | `dataset_export` |
| 独立交互站点 ZIP | `page_export_site`，确认交付范围和分片访问权限 |
| 工作区固定链接 | 用 `workspace_preview` 核对待发布清单并取得 `previewToken`。确认后调用 `workspace_publish` 按 Dashboard 页面清单打包发布到选定的 `targetWorkspace`，交付回执的 `viewUrl` |
| 单页扩成多页后更新 | 在同一作者项目中新增 Page 并更新 `charts-project.json` 页面清单后重发，沿用同一 Dashboard 固定链接 |
| 浏览已发布页面 | `workspace_catalog` |

目标未定时用 `workspace_targets` 查看可用工作区和项目默认目标。后续改版回到作者项目保存，再重新导出或发往同一目标。交付导出回执中的文件或下载链接，并按需要附数据来源与影响解读的假设。

保存与正式发布是两个独立动作。发布按 Dashboard 的页面清单打包，将用到的 `pages/<pageId>/page.json`、SQL、指标、资源、Page 级 `annotations.sqlite3`、共享 `data/data.duckdb` 以及启用发布后采集时的 `collector/` 一起交付到发布工作区的 `dashboards/<dashboardId>/`。`scripts/` 和 `docs/` 留在作者项目。同机同账户的本地工作区通过受限暂存目录直接交接，远程工作区通过 HTTPS 接收（可传 `encoding: "gzip"`）。发布或采集中途失败时，读者继续访问上一次成功的内容和数据。

实时数据集发布时携带连接别名和作者保存的 SQL。作者 Runtime 和发布工作区分别用 `CHARTS_LIVE_SOURCES` 指向各自的连接配置文件。两个环境为同一数据源配置相同别名。SQLite 和 DuckDB 别名声明 `engine` 与 `path`，PostgreSQL 别名声明 `engine` 与 `urlEnv`。连接路径和凭据由运行环境管理。图表的「查看 SQL」显示保存的 SQL。

原生采集一套覆盖整张 Dashboard，按配置为声明的数据集生成输出。工作区校验全部所需数据通过后，所有 Page 一起切换到同一新数据版本；采集执行记录写入发布运行目录的 `operations.sqlite3`。

## Comments and history

作者端和发布端均使用 Page 级 `annotations.sqlite3`。批注与历史按稳定批注 ID 保存，记录作者或读者来源；组件批注保留组件 ID，读者反馈保留来源发布版本。首次发布携带应随包发布的作者批注；重发按 Page ID 与批注 ID 合并作者批注并保留已有读者批注；发布重试不得重复写入。作者可在对应 Page 查看读者反馈。正式声明的历史、比较与回退由 Git 管理，新流程不再维护 `draft.json` 镜像、批注 JSON 镜像、文件式修订快照或 `backups/` 自动备份。

## 正式页切换与查询历史

| 入口 | 使用方式 |
| --- | --- |
| 作者编辑页 | 打开作者项目，按 `charts-project.json` 声明顺序切换 Dashboard 内的 Page。筛选栏里的命名查询保存在作者项目。 |
| 临时预览 | 用 `page_preview` 查看已保存版本，或用 `workspace_preview` 核对待发布清单和发布令牌。 |
| 工作区正式页 | 打开 `workspace_publish` 回执中的 `viewUrl`。单 Page 直接显示该页；多 Page 打开默认页，按声明顺序切换。筛选栏的「保存」和「历史」由发布工作区提供。 |

单 Page 与多 Page 使用同一标准作者项目结构。改标题、调整页面顺序或从单 Page 增加到多 Page 后重发，继续沿用 Dashboard 的固定读者链接；页面与组件关联始终使用稳定 ID。

为 Dashboard 设置定时刷新时，调用 `workspace_schedule`，传入 `targetWorkspace` 和 Dashboard 的正式标识。发布工作区在 `current.sqlite3` 维护固定链接、访问权限、当前发布版本和采集计划，一次采集覆盖整张 Dashboard 并在全部校验通过后统一切换所有 Page 的数据版本。

同一正式 Dashboard 的授权读者共享其查询历史。页面筛选栏与各表格筛选栏分别保存记录。

用正式发布回执验收。

1. 打开 `viewUrl`，确认单 Page 直接展示该页；扩充为多 Page 重发后用原链接确认默认页、页面顺序与切换，并用无效签名验证服务拒绝访问。
2. 调整筛选，点「保存」并输入名称。在另一个浏览器或设备打开同一正式链接，进入「历史」，按名称搜索并应用。检查条件和数据同步恢复，并确认其他 Dashboard 和筛选栏查不到该记录。
3. 修改标题、调整页面顺序或更新数据后重新发布。打开原固定链接，确认原查询仍可应用。修改同一筛选栏的字段或规则后再次发布，选择旧查询时应看到规则变更提示。要记录新规则下的条件，另取名称保存。

## Diagnose a failed delivery

| 回执 | 下一步 |
| --- | --- |
| `REVISION_CONFLICT` 或写入结果不明 | 用 `page_get` 读取当前 Page 声明 |
| `DOCTOR_FAILED` | 按返回问题和修订修正声明 |
| `SNAPSHOT_REQUIRED` | 在原项目准备固定数据，再预览并发布 |
| `PREVIEW_CHANGED` | 用当前修订重新预览并确认 |
| `transport.resourceUri` | 读取返回的完整资源，沿用项目路由 |
| `UI_UNAVAILABLE` 或服务故障 | 检查 UI 安装并按请求 ID 定位；慢查询见[性能排查](#性能排查) |

## 读取和核对看板

同一服务版本复用已读取的声明。

| 查什么 | 调用 | 取什么 |
| --- | --- | --- |
| Dashboard 清单 | `dashboard_get` | `dashboardId`、标题、页面顺序、默认页、发布与采集配置 |
| 已有页面 | `page_get` | 当前修订、组件 ID、数据引用、筛选消费者 |
| 字段与样本 | `dataset_preview(datasetId)` | 沿用写入回执的 `nextCalls`。默认 20 行，最多 100 行；行数看回执，分布查全量统计 |
| 可绑定的图形 | `chart_recommend` | 要求筛选时传 `requiresFilterBinding: true`，检查 `requirements`、`cautions`、`bindingMode` |
| 预设声明 | `chart_declarations` | 单项传 `code`，批量传 `codes`（1–8 项）。按声明填写 encoding |
| 筛选结果 | `page_view` | 传 `responseMode: "patch"`、`componentIds`、`includeEvidence: true`；临时条件复制完整筛选数组，仅改 `values` |
| 明细、选项 | `component_data`、`page_filter_options` | 按需分页。全部匹配行用 `dataset_export` |

图表与卡型的字段及绑定目标取当前连接的 `chart_declarations`。自动求和指标标为 `unverified`，绑定前确认业务含义。

## 指标定义

`manifest.metrics[id].definition` 写业务对象、行粒度、时间归属、纳入与排除条件；解释“净”“有效”等限定词。公式使用业务名称，与 `aggregation`、`field` 或 `numerator/denominator` 对应。说明去重、基期、单位、缩放、缺失、零分母与阈值依据。未知规则列出具体待确认项，保留 `unverified`。

## 信息图标内的说明

`config.explanation.overview` 只写影响解读的条件，例如“按付款月汇总，取消订单除外”。指标名、定义、公式、判定分别写入 `metrics[].name/definition/formula/rule`；范围和限制放 `notes` 或 `limitations`。SQL 在专用弹窗展示，数据来源与合成标识留在来源记录。

## 数据版本与查询

- SQLite 表挂接使用已配置的只读来源别名。日期和布尔值需要时显式声明字段类型。
- 发布前确认原项目的固定数据版本。发布后如需定期更新，在原项目维护可选采集脚本，由目标工作区运行。
- 配置编辑沿用不可变数据引用。数据集自身的 `version` 与看板的 `dataVersion` 分开；预览传回执中的 `expectedRevision`、`dataVersion`。恢复历史配置时使用该版引用。
- `page_view.tableStates` 按组件设置页码、页长、排序、关键词；`granularities` 设置粒度。完整表格导出传 `componentId`、筛选及列、排序、搜索条件。统计组件最多 5,000 条原始观测。
- 标准作者项目中，`charts-project.json` 保存 Dashboard ID、页面顺序、默认页、发布与采集配置；`pages/<pageId>/page.json` 保存布局、组件、筛选、绑定及显式文件引用；保存指标、数据集定义与 SQL 时，Runtime 默认分别写入 `pages/<pageId>/metrics/<metricId>.json`、`datasets/<datasetId>.json`、`sql/<sourceId>.sql`（读取自动回填、发布自动随包交付）；`data/data.sqlite3` 记录 Dashboard 数据版本清单；`data/data.duckdb` 为所有 Page 共享的查询库。多个 Page 可直接查询同一 DuckDB 表，不新增 `shared/`。`assets/`、`collector/`、`scripts/` 和 `docs/` 按需维护，产品不自动整理、搬移或清理未引用文件。

## 原生筛选器配置

用 `page_get` 读取当前配置，再通过 `page_submit` 的 `set_filters` 整体提交。保留未修改的筛选器、稳定 ID 和 `componentIds`。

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
- 筛选栏至少有一项配置了可用的固定值 `values` 时，显示「恢复默认」。点击后恢复该栏配置的固定值，其余项恢复为空。`defaultExpression` 用于打开看板时计算初始值。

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

本机进程正在使用 DuckDB 时，可在已连接的 MCP 会话做同样的对照。用 `page_get` 确定绑定，向 `page_view` 传同一 `expectedRevision`、`dataVersion` 和目标 `componentIds`。保留其他筛选条件，第一次将目标筛选器的 `values` 设为 `[]` 并临时设 `required: false`，第二次传实际测试值。用 `computed.filterUnavailable` 和计算结果确认生效情况。

| 现象 | 快速检查 |
| --- | --- |
| 改筛选后某张图不动 | 用 `inspect-filters --filter … --component … --check` 查该图的声明和实际变化。结果相同可换一个能区分数据范围的测试值。 |
| 搜不到一个筛选值 | 用 `page_filter_options` 传相同的 `filters` 和搜索词。再用 `filters: []` 查看没有其他条件时是否存在；同时检查 `hiddenOptions` 和用户可选值清单。 |
| 点图后联动范围不对 | 查源图的 `binding.categoryField`，再查目标图的数据集、字段类型和 `linkGroup`。页面筛选的 `componentIds` 只描述该筛选器的作用范围。 |
| 筛选选项正常，结果为空 | 用 `page_view` 带当前条件，只查受影响的 `componentIds`，查看 `computed.filterUnavailable`。有数据和布局问题时，再用 `page_doctor` 查诊断。 |

### 检查项目文件和数据来源

怀疑项目混入异常文件、来源不明的数据或未登记的实时连接时，运行 `charts-design-core --project-root "/absolute/project" audit-project`。按 `findings` 中的路径、看板 ID 和声明位置定位。优先处理越界路径、登记不一致和清单缺失。只有来源声明时，向数据负责人核对原始材料和授权，再决定是否补录来源。检查使用当前本地看板声明和实时数据源配置，无须查询业务数据。

## 性能排查

固定数据版本、筛选、入口和缓存状态。分别记录首屏、首次筛选及重复筛选耗时，区分预计算与浏览器查询。文件快照按 `staticFiles[datasetId]` 统计实际请求的 Parquet 文件，`staticOptions` 单独计数；同源图表复用数据引用。

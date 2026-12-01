---
name: executive-charts
description: 使用 Charts Design MCP 或 CLI 创建、修改、刷新和迁移经营看板、KPI 记分卡及交互式图表。叙述性分析报告使用 analytical-reports。
argument-hint: "<best|read|write|deliver|migrate> [任务或文件]"
---

# Executive Charts

在 Charts Design 中保存可编辑看板。每次项目调用都传 `projectRoot`，本地传资产目录绝对路径，远程传已配置的项目名。后续修改沿用同一项目和 `dashboardId`。

## 按任务执行

- **新建**：确定读者要判断的业务问题、数据粒度和指标口径，按下方布局选卡、选图。数据已知时，用一次 `dashboard_submit` 提交 `createTitle` 和全部声明。需先查数据时，用 `dashboard_create` 建空看板，导入后用 `dataset_preview` 核对字段与样本。
- **修改或刷新**：用 `dashboard_get` 读取当前草稿、修订和受影响组件的完整声明。只改指定内容，保留原顺序、稳定 ID、统计口径和筛选联动。提交时传 `expectedRevision`；若修订冲突，重新读取后合并。收到导出网页的改稿请求时，定位来源看板，在看板上修改后重新导出。
- **迁移历史页面**：先列出范围内的页面和入口。逐页按“原区块或操作 → 目标组件 ID → 对照结果”登记布局、指标与基期、图表系列、筛选、下钻、明细列与导出。按原顺序制作，在相同期间和筛选条件下逐项比对。交付时列出每页已核对数、总数和具体差异。有缺项或未核实项，标为未完成；缩减范围须由用户确认。

## 新建经营看板

标题和全局筛选在最上方。内容依次放 **一行核心指标卡 → 趋势与差异 → 分类拆解 → 通栏明细**。六卡桌面用 12 列网格，每卡宽 2 列，同处 `y=0`。窄屏可换行，所有指标卡排完再放图表。

卡型取决于可用数据。有实际值和目标时可展示目标线或达成率；有连续月份时展示走势；有可比基期时展示同比、环比及各自期间。同一筛选范围内先汇总本期和基期，再算增长率。基期缺失或为零时比较值留空。金额、比例和百分点分别标明单位。

同比使用上年同一期间，环比使用上一等长期间。卡面分别标注比较期间；累计指标与单期指标使用各自的基期。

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

用随 Skill 提供的 [指标卡 CLI](scripts/card.py) 按名称或编号取 JSON。下面的命令从本 Skill 目录执行；在其他目录执行时，将脚本路径指向本 Skill。默认输出一条 `put_component` 操作，可直接用管道或重定向接收。

```sh
python3 scripts/card.py 同环比波动卡
python3 scripts/card.py mc02 --info
python3 scripts/card.py --list
```

`--info` 同时给出用途、所需数据、字段和可绑定目标。名称片段只在唯一匹配时返回组件。把操作中的演示值、来源、数据集和指标 ID 换成项目实际值，再加入 `dashboard_submit.operations`。需要联动时检查 `filterBinding`；`mc07/08/09/10/15` 只支持快照。

## 按问题选图表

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

需要联动时查 `filterModes`。含 `preset` 时，把 `presetBinding` 放入组件的 `value.binding`，设置对应的 `value.datasetId`，并映射到真实维度和指标。含 `encoding` 时，可直接采用该条目的 `encodingOperation`。空数组表示固定快照。原始观测统计图使用固定数据集，每图最多 5,000 行。

## 组件制作与保存

1. **定义指标。** 声明来源、行粒度、统计期间、聚合方式、单位与精度。比率保留分子和分母。用 `put_source`、`put_dataset` 或 `put_dataset_ref`、`put_metric` 建立可追溯的引用。
2. **选图选卡。** 新增图表或 KPI 时，用 `chart_recommend` 传业务问题和数据形态；需随筛选重算时传 `requiresFilterBinding: true`。对选定 code 调用 `chart_declarations`，核对所需字段和绑定能力。迁移时按原图查声明，保留系列、单位及交互。仅在预设确有能力缺口时使用工具支持的自定义组件。
3. **写入看板。** 在 `dashboard_submit.operations` 中用 `put_component` 写卡、图、表，用 `set_filters` 指定筛选字段及受影响组件，用 `set_layout` 写各屏布局。这些是提交操作。组件和筛选采用整体替换，更新时带齐已有绑定、详情和未改的筛选条件。
4. **核对保存结果。** 从成功回执取修订。用 `dashboard_view` 对受影响组件传 `responseMode: "patch"` 和 `includeEvidence: true`，对照数据复算主值与比较值。筛选改动要核对选择和清除后的结果，以及哪些组件应保持原值。若返回 `DOCTOR_FAILED`，按返回修订修正草稿并重新提交。

## 交付

预览已保存版本用 `dashboard_preview`。交付 HTML 时，用 `dashboard_export` 指定已核对的修订和所需筛选状态，直接交付返回的文件或下载链接。**禁止手改导出 HTML、CSS、JS 或另套页面。** 后续调整回到来源看板，保存后重新导出。发布和分享按用户指定的版本、受众和访问权限执行。

## MCP 工具速查

当前连接用 `tools/list` 查可调用工具及参数，用 `charts://contract` 查提交操作和字段。下表覆盖本地 MCP 向 Agent 提供的创作工具。

| 环节 | 工具 | 何时使用 |
| --- | --- | --- |
| 查找 | `dashboard_list` | 列出当前项目的看板和报告，取得 ID。 |
| 读取 | `dashboard_get` | 读可编辑草稿、修订、组件和数据引用，作为修改起点。 |
| 创建 | `dashboard_create` | 建空看板，或导入已检查的完整 v2 声明。 |
| 保存 | `dashboard_submit` | 一次应用相关操作、检查组件并保存一个版本。 |
| 导入 | `dataset_import` | 用 JSON 行或 CSV 文本替换目标数据集，两种输入择一。 |
| 挂接 | `dataset_attach` | 从已配置的 SQLite 表导入不可变数据版本。 |
| 查询 | `query_execute` | 通过已配置连接运行只读 SQL，保存数据快照或实时查询定义。 |
| 查样本 | `dataset_preview` | 查字段、原始样本和总行数；读取范围独立于页面筛选。 |
| 分区 | `dataset_repartition` | 已确认需调整私有 COS 数据分区时生成候选版本；检查后显式绑定。 |
| 选型 | `chart_recommend` | 按业务问题、数据形态和联动要求返回候选、适用条件及限制。 |
| 查声明 | `chart_declarations` | 查图表和卡型的字段、可绑定项及示例，支持按 code 批查。 |
| 统计图 | `statistical_render` | 把已声明的统计组件从原始观测渲染为 SVG 或 PNG，取得来源信息。 |
| 算结果 | `dashboard_view` | 按指定筛选计算图表汇总和表格分页；临时筛选仅用于此次读取。 |
| 查明细 | `component_data` | 查绑定组件筛选后的底层记录，支持搜索、排序和分页。 |
| 查选项 | `dashboard_filter_options` | 搜索或分页读取某个筛选器的候选值。 |
| 读批注 | `dashboard_annotations` | 查原始批注及其指向的组件或选区。 |
| 改批注 | `dashboard_annotations_update` | 按稳定 ID 追加；编辑或删除时提交原列表和替换列表。 |
| 预览 | `dashboard_preview` | 打开最近一次成功保存的看板，获取预览入口。 |
| 导出配置或网页 | `dashboard_export` | 导出指定修订的 JSON 配置或当前阅读状态的 HTML 快照。 |
| 导出数据 | `dataset_export` | 按筛选、列和排序导出全部匹配行的 CSV。 |
| 导出站点 | `dashboard_export_site` | 打包独立静态站点 ZIP，包含使用的数据分片。 |
| 正式发布 | `dashboard_publish` | 将指定已保存修订设为正式发布版。 |
| 分享固定版本 | `dashboard_share_publish` | 为指定已保存修订创建独立访问链接，重试沿用同一 `requestId`。 |
| 查分享状态 | `dashboard_share_status` | 查分享记录、对应修订、到期及清理状态。 |

自托管端另有客户端工具 `dashboard_share` 和 `dashboard_share_revoke`，用于创建或撤销项目看板的访问链接，按宿主暴露的能力使用。

## Save structure diagrams

组件详情中的结构图标注字段、系列与指标的对应关系。随 `put_component` 保存；几何、字段绑定或系列含义变化时同步更新。[结构图字段](references/mcp-authoring.md#组件结构图)

## 专项命令

| 命令 | 进一步查阅 |
| --- | --- |
| `executive-charts best` | [布局尺寸、卡型与选图依据](references/best.md) |
| `executive-charts read` | [数据版本、查询和指标定义](references/mcp-read.md) |
| `executive-charts write` | [组件声明、导入和 CLI 参数](references/mcp-authoring.md) |
| `executive-charts migrate` | [逐页迁移对照与验收](references/existing-project-checklist.md) |
| `executive-charts deliver` | [导出、分享与失败处理](references/mcp-delivery.md) |

# 标准工作树与发布流程规范

本文定义 Charts Design 新版作者项目、发布工作区、MCP/CLI 边界、采集与批注规则，以及退役的旧文件机制。

## 产品边界

1. **一个 Dashboard 对应一个标准作者项目目录**：该目录即 MCP 调用的 `projectRoot`。
2. **Page 是最小创作单位**：每个 Page 可以从空白开始，具有稳定 ID，独立管理布局、组件、筛选、数据集定义、SQL、指标、资源和批注。
3. **Dashboard 是最小发布和采集单位**：一个 Dashboard 共享一套采集任务、一份查询 DuckDB（`data/data.duckdb`）和一个固定读者入口。
4. **单 Page 与多 Page 使用同一结构**：单 Page 直接显示该页；多 Page 打开默认页，按 `charts-project.json` 声明顺序切换。从单 Page 增加到多 Page、修改标题或调整页面顺序后，原固定链接继续使用。
5. **Git 管理正式看板声明**：MCP 保存直接更新正式声明，Git 差异直接反映页面、指标与绑定变更。Git 配置和 `.gitignore` 由用户维护。

## MCP 与 CLI 职责

| 入口 | 职责范围 | 边界约束 |
| --- | --- | --- |
| **MCP** | 日常创作、编辑、查询、发布和批注（`dashboard_init`/`dashboard_get`/`dashboard_update`、`page_*`、`workspace_*`） | 仅面向新版标准工作树；不暴露 `dashboard_migrate`、`dashboard_migration_rollback`、`backupId` 及旧草稿/文件快照工具。输入旧目录或非标准目录时返回 `INVALID_PROJECT_FORMAT`，原目录保持不变。 |
| **CLI** | 与 MCP 共用同一 Rust Runtime，提供命令行初始化、查询、校验、导出、项目审计与服务启动 | 统一使用新版标准工作树模型，不维护旧目录或旧发布工作区迁移兼容层。 |

### 图表色盘

在 `dashboard_init` 或 `dashboard_update` 中传入 `"palette":"PuPk"`，设置保存到 `charts-project.json`。可用值为 `RdBu`、`BrBG`、`PuPk`、`BuCo`、`GnYl`，区分大小写。更新时省略该字段保持现状，传 `null` 恢复默认。非法值会被拒绝。

各页读取时从 Dashboard 继承色盘，作者端不把继承值写回各页。单图 `config.palette` 优先，其次是 Dashboard 色盘，均省略时使用项目默认颜色。动态编码显式分类色和 ECharts 显式配置优先。原生 ECharts 使用默认分类序列，HTML 自行控制颜色。

### 图表悬停字段

在图表的 `config.tooltipFields` 中按显示顺序列出字段。默认在原提示后追加。将 `config.tooltipMode` 设为 `replace` 可只显示类别和所选字段。通过 `chart_declarations` 查看图表配置结构。

```json
{
  "tooltipFields": [
    { "key": "city", "field": "city", "label": "城市" },
    { "key": "sales", "metricId": "net_sales", "label": "净销量", "decimals": 0 },
    { "key": "share", "metricId": "sales_share", "label": "销售份额", "format": "percent", "decimals": 1 }
  ]
}
```

- `metricId` 引用图表数据集中的已定义指标。提示采用当前筛选及时间粒度，默认继承指标名称、单位和格式。百分比以小数比例为输入，比如 `0.125` 显示为 `12.5%`。
- `field` 引用同一数据集的字段。按悬停类别取唯一值。当前筛选下有多个值或值缺失时，显示「缺失」。零值按指定格式显示，无法计算的比率显示「不可比」。
- 使用显式数据的预设和自由 ECharts 可在 `config.tooltipData` 中按类别提供字段值，例如 `{"上海":{"sales":80}}`。也可用从零起算的 `系列索引:数据项索引` 指定单个数据项，例如 `{"0:2":{"sales":80}}`。自由 ECharts 还可直接读取数据项上的同名属性。

## 目标工作树

### 作者项目

```text
sales-overview/                              ← 一个 Dashboard，也是 MCP 的 projectRoot
├── charts-project.json                      Dashboard ID、页面顺序、默认页、发布和采集配置
├── pages/
│   ├── overview/
│   │   ├── page.json                        总览页：布局、组件、筛选和数据绑定
│   │   ├── annotations.sqlite3              按需生成：本页批注、历史和同步回来的读者反馈
│   │   ├── datasets/                        按需：本页的数据集定义
│   │   │   └── monthly-sales.json
│   │   ├── sql/                             按需：本页的 SQL
│   │   │   └── monthly-sales.sql
│   │   ├── metrics/                         按需：本页的指标定义
│   │   │   └── net-revenue.json
│   │   └── assets/                          按需：本页引用的资源
│   │       └── region-map.geojson
│   └── detail/
│       ├── page.json                        明细页：布局、组件、筛选和数据绑定
│       ├── annotations.sqlite3              按需生成：本页批注、历史和同步回来的读者反馈
│       ├── datasets/
│       │   └── orders.json
│       ├── sql/
│       │   └── orders.sql
│       ├── metrics/
│       │   └── order-count.json
│       └── assets/
│           └── airport-map.geojson
├── collector/                               按需：一套采集覆盖整个 Dashboard
│   ├── collect.py                           Dashboard 采集入口
│   └── contract.json                        采集脚本的配套配置
├── data/                                    导入或采集时生成
│   ├── data.sqlite3                         Dashboard 的数据版本清单
│   └── data.duckdb                          所有 Page 查询同一份数据
├── scripts/                                 按需：用户维护的项目脚本
│   └── check-data.py
└── docs/                                    按需：用户维护的项目文档
    └── data-contract.md
```

### 发布工作区与发布运行目录

```text
发布工作区/
├── current.sqlite3                           固定链接、访问权限、当前发布版本和采集计划
└── dashboards/
    └── sales-overview/                       按稳定 Dashboard ID 定位
        ├── dashboard.json                    Dashboard ID、页面顺序、默认页和采集配置
        ├── pages/
        │   ├── overview/
        │   │   ├── page.json                 已发布的总览页
        │   │   ├── annotations.sqlite3       该 Page 的作者批注和读者批注
        │   │   ├── datasets/
        │   │   │   └── monthly-sales.json
        │   │   ├── sql/
        │   │   │   └── monthly-sales.sql
        │   │   ├── metrics/
        │   │   │   └── net-revenue.json
        │   │   └── assets/
        │   │       └── region-map.geojson
        │   └── detail/
        │       ├── page.json                 已发布的明细页
        │       ├── annotations.sqlite3       该 Page 的作者批注和读者批注
        │       ├── datasets/
        │       │   └── orders.json
        │       ├── sql/
        │       │   └── orders.sql
        │       ├── metrics/
        │       │   └── order-count.json
        │       └── assets/
        │           └── airport-map.geojson
        ├── collector/                       启用发布后采集时随包发布
        │   ├── collect.py
        │   └── contract.json
        └── data/
            ├── data.sqlite3                 Dashboard 当前发布的数据版本清单
            └── data.duckdb                  所有已发布 Page 查询同一份数据

发布运行目录/
└── operations.sqlite3                        Dashboard 采集执行记录
```

`overview` 和 `detail` 为并列的示例 Page ID；单 Page 时，`pages/` 下仅有一个 Page 目录。项目与页面均按稳定 ID 定位，标题与顺序可独立修改。

## 产品管理职责

### 作者项目与按需目录

- **初始化与新增 Page**：初始化空白 Dashboard 时，MCP 只生成 `charts-project.json` 和首个 `pages/<pageId>/page.json`，不建空目录。新增 Page 时创建该页声明，并更新 Dashboard 页面清单。保存直接更新正式声明。
- **指标、数据集定义与 SQL 默认独立存放**：保存包含指标、数据集或查询 SQL 的 Page 时，Runtime 默认将其分别写入 `pages/<pageId>/metrics/<metricId>.json`、`pages/<pageId>/datasets/<datasetId>.json` 与 `pages/<pageId>/sql/<sourceId>.sql`，`page.json` 仅保留显式 `definitionFile` / `sqlFile` 引用。读取时自动按引用回填（直接编辑这些独立文件即生效），发布时自动随包交付。
- **按需目录原则**：`assets/`、`collector/`、`scripts/` 和 `docs/` 由用户按需维护；产品只解析、检查和使用明确声明的引用，不自动整理、搬移或清理未引用文件。`scripts/` 和 `docs/` 保留在作者项目，不随发布包交付。
- **SQL 与共享数据**：Page 的 SQL 独立存放在 `pages/<pageId>/sql/`，与数据集定义分离。多个 Page 可以各自查询 Dashboard `data/data.duckdb` 中的同一张表，不引入 `shared/` 或第二级共享机制。
- **数据与口径**：`data/` 在实际导入或采集时生成，保留统计口径、数据来源、单位、数据版本和筛选联动。缺失或未核实信息保持 `unverified`。

### Dashboard 发布与采集

- **保存与发布分离**：作者保存与正式发布是独立动作。发布按 Dashboard 页面清单打包，随包交付用到的页面声明、SQL、指标、资源和采集文件（启用发布后采集时）。
- **状态存储分工**：
  - `current.sqlite3`：工作区的固定链接、访问权限、当前发布版本和采集计划。
  - `operations.sqlite3`：Dashboard 采集执行记录。
  - `dashboards/<dashboardId>/data/`：单个 Dashboard 的当前发布数据版本清单（`data.sqlite3`）与查询库（`data.duckdb`）。
  - `dashboards/<dashboardId>/pages/<pageId>/annotations.sqlite3`：单个 Page 的批注库。
- **整张 Dashboard 原子切换**：一次采集覆盖整张 Dashboard。全部所需数据检查通过后，所有 Page 一起切换到同一新数据版本。采集或发布中途失败时，读者继续访问上一次成功的内容和数据。
- **稳定标识**：改标题、调整 Page 顺序或新增 Page 时，沿用 Dashboard 固定入口；页面和组件关联始终使用稳定 ID。

### Page 批注

- **存储与标识**：作者端和发布端均使用 Page 级 `annotations.sqlite3`。批注及历史按稳定批注 ID 保存，记录作者或读者来源；组件批注保留组件 ID，读者反馈保留来源发布版本。
- **发布合并与幂等重试**：首次发布携带应随包发布的作者批注；重发时按 Page ID 和批注 ID 合并作者批注，同时保留已产生的读者批注。发布重试不得重复写入。
- **反馈回看与批注策略**：作者批注默认私有（`visibility: "private"`），显式标为 `visibility: "public"` 的作者批注随包发布；作者通过 `page_feedback_sync` 按需拉取发布端读者反馈并幂等写入对应 Page 的 `annotations.sqlite3`。

## 退役旧自动副本与备份管理

- **退役镜像与文件快照**：新流程退役 `draft.json` 镜像、批注 JSON 镜像、文件式修订快照，以及专用于同步这些镜像的锁。正式看板定义的历史、比较和回退交由 Git 承担。
- **退役旧备份管理**：移除 `backups/` 自动写入、`backupId` 和依赖旧备份文件的迁移回滚管理，并同步移除相关工具声明、调用入口、文档与测试。工作目录中已存在的旧文件和备份由用户自行决定去留。
- **运行态与作者文件隔离**：数据库事务、发布暂存和必要的并发控制继续由 Runtime 管理，其生命周期与 Git 管理的作者文件分开。

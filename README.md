# Charts Design

通过 MCP 创建、维护和交付经营看板与分析报告。Rust 运行时统一负责数据、计算、版本、导出和服务；共享 React 界面用于 MCP App、本机编辑器、在线预览与独立网页。

## 开始使用

本地 MCP 客户端通过 stdio 启动一个入口，在每次调用中传入原项目的资产目录 `projectRoot`。

```sh
npx --package charts-design charts-design-runtime mcp --runtime-root /absolute/path/runtime-cache
```

单一连接可处理多个项目。`projectRoot` 使用绝对目录，每次调用独立选择项目。

npm 首次安装会下载并校验对应平台的 Rust 程序；已有同版本程序直接复用。npm 启动器使用 Node.js，运行 MCP 不需要 Python、Bun 或本地 Rust 工具链。直接使用已下载的二进制时，将命令名换为 `charts-design-core`。

在原项目编辑看板或报告，通过同一流程发布到配置好的本机或云端工作区。每个工作区为每张看板保留一份当前发布包。产品使用固定链接预览，读者可筛选、查看图表和明细并添加位置批注。工作区可选配置数据采集。查地址、已发布项目或看板链接时，可用[工作区运维 Skill](skills/workspace-operations/SKILL.md)。

## 从数据到可交付成果

1. **找到项目与数据。** 修改已有成果先用 `dashboard_get` 读取草稿。新成果在数据和声明已经明确时，可直接用 `dashboard_submit` 的 `createTitle + operations` 初始化；需要先看数据时，创建空容器后调用 `dataset_import`。
2. **检查数据。** 导入回执包含字段、来源、实际指标 ID、修订号和 `nextCalls`。直接执行其中的 `dataset_preview`，无需先创建组件。样本保留空值与字段类型，明确标识完整行数、分页和读取范围。
3. **选择呈现。** 用 `chart_recommend` 的数据形态、绑定要求与设计提示确定候选，再用 `chart_declarations` 批量获取所选图表/KPI 的结构与示例。推荐保留未知条件，自动生成的指标标记为待核实。
4. **保存。** 用一次 `dashboard_submit` 提交相关改动。文案修改确认保存回执即可交付，指标或筛选改变时查看受影响结果。
5. **按需交付。** 在原项目打开发布面板，核对目标工作区和同步清单后发布，获取固定链接。也可以按需提供临时预览或导出文件。

JSON 对象直接作为 MCP 参数，文件不是创作前提。完整示例和恢复规则见[原生创作](skills/executive-charts/references/mcp-authoring.md)与[共享交付](skills/executive-charts/references/mcp-authoring.md#保存与交付)。

## 能力

| 需求 | 支持方式 |
| --- | --- |
| 经营看板 | 指标卡、图表、表格、[原生筛选器](skills/executive-charts/references/mcp-authoring.md#原生筛选器配置)、联动、粒度切换、稳定布局 |
| 分析报告 | Markdown 正文、图注、来源、交叉引用、脚注与内嵌组件；可选筛选控件 |
| 图形表达 | 40 种预设图表、16 种 KPI 形态、完整 ECharts、自定义 HTML/JavaScript |
| 统计分析图 | 原始观测的直方图、箱线图和 OLS 回归图；Rust 输出 SVG/PNG |
| 数据 | 有界 JSON/CSV 导入、已配置 SQLite 表挂接、不可变数据版本、可选发布后采集 |
| 查看性能 | 按可见组件计算、精确分页、筛选候选项分页、查询缓存、共享 Worker 与 Parquet 分片 |
| 版本与协作 | 原项目草稿、发布前校验、工作区当前内容与位置批注 |
| 交付 | 原项目编辑与预览、发布到本机或服务器工作区、产品内嵌预览 |

数据、指标口径、比较基准与来源由项目保存。图表推荐和布局用于辅助选型，作者可根据业务判断选择预设或自定义图形。视觉与交互判断见[设计规范](AGENTS.md#视觉与交互)。

## CLI

CLI 与 MCP 调用同一 Rust 服务。创建空白成果或打开已有项目：

```sh
charts-design-runtime --project-root /absolute/path/project init overview --title "月度经营"
charts-design-runtime --project-root /absolute/path/project serve --dashboard overview
```

启动回执提供本机编辑页与已保存版本预览页。创建合成演示必须显式加 `--demo`；创建报告用 `--mode report`。

已有声明文件可以直接审阅、导入、提交和导出：

```sh
charts-design-runtime --project-root /absolute/path/project get overview
charts-design-runtime --project-root /absolute/path/project call dashboard_submit --json-file submit.json
charts-design-runtime --project-root /absolute/path/project validate overview
charts-design-runtime --project-root /absolute/path/project export overview --format json --output overview.json
```

`call` 支持 `--json-file -` 从标准输入读取参数；所有原子操作以 `contract` 或连接中的 `charts://contract` 为准。外部工作区导入和文件修改见[声明文件](skills/executive-charts/references/mcp-authoring.md#声明文件与-cli)。

## Skills 与开发

- [executive-charts](skills/executive-charts/SKILL.md)：从决策问题、数据口径到图表选型、筛选和看板交付。
- [analytical-reports](skills/analytical-reports/SKILL.md)：以证据组织 Markdown 报告，保持正文、图表和指标定义一致。
- [开发入口](AGENTS.md)：源码职责、变更边界与验证要求。

首次开发用 `bun run setup`。本地预览用 `bun run build:quick` 一次准备 Rust Runtime 和页面资源，两步都复用已有构建缓存。只改前端时用 `bun run ui:prepare`。已知受影响的用例时用 `bun test <测试文件>`。

## DuckDB 看板性能实测

同一张看板用 10,000,000 行合成数据。数据覆盖七个月，默认月 5,714,288 行，切换目标月 714,286 行。首屏显示两个汇总指标和明细第一页。

测试使用 Apple M4、24 GB 内存、macOS 27.2.1、Chromium 148 和本地 Rust 调试构建。作者页和固定读者页各测三次，每轮新建浏览器上下文，服务进程与数据库没有在轮次间重启。页面耗时从导航或点击开始，到目标数据可见且经过两帧浏览器渲染。表中数值为中位数，响应大小为解码后字节数。

| 操作 | 作者页可见 / 后端 | 读者页可见 / 后端 | 作者页 / 读者页业务数据 |
| --- | ---: | ---: | ---: |
| 首屏含两个汇总 | 325 / 87 ms | 292 / 85 ms | 3,861 / 3,498 B |
| 切换到二月 | 325 / 124 ms | 308 / 137 ms | 3,128 / 3,024 B |
| 明细排序 | 249 / 171 ms | 232 / 158 ms | 1,206 / 1,151 B |
| 明细下一页 | 249 / 163 ms | 233 / 158 ms | 1,198 / 1,159 B |

首屏作者页 6 个请求、读者页 5 个请求，含 HTML、脚本和样式。含静态资源的首屏响应分别约 2.59 MB 和 2.95 MB。切月记录到 2 个请求，排序与翻页各 1 个。作者首次打开 505 ms，首次切月 683 ms。读者首次打开 291 ms，首次切月 631 ms。

两页的默认月和二月汇总分别为 2,860,000,856 和 357,143,144，明细总数与数据生成时的统计一致。读者二月导出完整 714,286 行，15 MB，下载和逐行核对合计约 3.18 秒。把一个发布链接的密钥用在另一看板上返回 404。此次测量的权限边界是看板链接。

同样本的首次 gzip 发布，原逐行 JSON 方式约 230 秒，DuckDB 文件包方式两次为 **6.35 秒**和 **6.36 秒**。计时范围包含作者打包、上传和工作区校验入库。本次发布目标是新建的本地工作区。

同一份约 41 MB 的发布数据改用本地磁盘交接后，首次发布实测 **5.77 秒**，含打包、校验和工作区入库。固定读者页的两个月汇总及二月 714,286 行导出与之前一致。发布完成后暂存目录为空。

用同一份千万行项目从冷启动打开 MCP，完成初始化并取得 `dashboard_preview` 结果用时 **270 ms**。固定读者链接获取配置并查询首屏两个汇总及明细第一页，HTTP 用时 **87 ms**。这两项计时分别覆盖 MCP 和读者 HTTP 请求。

### 复现

在仓库根目录构建页面、Runtime 和测试数据生成程序。使用本机已有的 Playwright 与 Chromium。本地启动和浏览器测量分别在独立终端运行。

```sh
bun run ui:prepare
cargo build --locked --manifest-path runtime-core/Cargo.toml --bin charts-design-core --example workspace_duckdb_fixture

run_dir=$(mktemp -d /private/tmp/charts-duckdb-bench.XXXXXX)
CHARTS_STORAGE_BACKEND=local runtime-core/target/debug/examples/workspace_duckdb_fixture "$run_dir" 10000000 > "$run_dir/fixture.json"
python3 tests/integration/fixtures/workspace-duckdb-serve.py "$run_dir"
```

服务输出 `Both page servers ready` 后，在另一个终端使用同一路径运行。

```sh
NODE_PATH="$(npm root -g)" node tests/integration/fixtures/workspace-duckdb-browser.cjs "$run_dir" "$run_dir/browser-results.json"
python3 tests/integration/fixtures/workspace-duckdb-verify.py "$run_dir"
python3 tests/integration/fixtures/workspace-mcp-preview-timing.py "$run_dir"
```

### MCP 看板创作

使用 Apple M4、24 GB 内存、macOS 27.2.1 和 Rust 调试构建，对比基线 `44df93b` 与 `08843ee`。每个版本测五轮，每轮建一个独立项目，导入同样的 6,000 行销售数据，保存一个指标卡和一个表格，然后在新 MCP 连接中对同一看板改标题。每次保存后用 `dashboard_get` 核对标题与组件 ID。

| 操作 | MCP 声明加提交中位耗时 | 声明 token | 声明、提交参数和回执 token |
| --- | ---: | ---: | ---: |
| 新建看板 | 189.63 → 101.49 ms | 42,718 → 4,290 | 121,367 → 82,940 |
| 修改标题 | 34.51 → 14.80 ms | 42,718 → 544 | 43,186 → 1,013 |

基线读取完整声明，当前版按本次操作读取声明。计时从 MCP 初始化完成后开始，包含两次 RPC 的往返耗时。token 按 `tiktoken` 的 `o200k_base` 统计实际载荷，模型思考、代理运行和人工操作未纳入。新建提交的 6,000 行数据计入 token。逐轮记录保存在 [MCP 原始结果](docs/performance/mcp-authoring-results.json)。

```sh
baseline=$(mktemp -d)
git archive 44df93b | tar -xf - -C "$baseline"
cargo build --locked --manifest-path "$baseline/runtime-core/Cargo.toml" --bin charts-design-core
cargo build --locked --manifest-path runtime-core/Cargo.toml --bin charts-design-core
python3 tests/integration/fixtures/measure-mcp-authoring.py \
  "$baseline/runtime-core/target/debug/charts-design-core" \
  runtime-core/target/debug/charts-design-core --runs 5
python3 bin/measure-repository.py 44df93b HEAD
```

使用安装了 `tiktoken 0.12.0` 的 Python 环境。仓库统计按 Git 中已提交的文件计算。自有代码按非测试的 Rust、JS、TS、Python、Shell、SQL 和 CSS 物理行数计算，排除生成的设计参考和发布产物。测试文件统计含测试声明的 Rust 文件、带测试命名的 JS、TS 和 Python 文件。Markdown 统计所有已提交的 `.md` 文件。

#### 从项目文件新建

`1083109` 新增 `put_dataset_file`。对同样的 6,000 行再测五轮，基线内嵌 JSON 行，当前版 `2083cd5` 直接读项目中的 JSONL 文件。合成输入准备完成后开始计时。每次提交后核对看板标题、组件 ID 和行数，并比较两版及两次操作的内容版本。逐轮记录见 [JSONL 实测结果](docs/performance/mcp-project-file-results.json)。

| 操作 | MCP 声明加提交中位耗时 | 声明、提交参数和回执 token |
| --- | ---: | ---: |
| 新建看板 | 190.99 → 62.31 ms | 121,367 → 4,944 |
| 修改标题 | 34.82 → 14.71 ms | 43,185 → 1,010 |

在上一组复现命令中给 `measure-mcp-authoring.py` 加 `--project-file` 即可。文件内容由 Runtime 读取，token 计入传送给 MCP 的文件路径、字段、指标、组件和回执。

### DuckDB 查询数据迁移

在原项目或发布工作区停止写入后，从仓库目录执行。第二、第三个参数使用绝对路径。输出目录须尚未存在。

```sh
sh docs/migrations/duckdb/migrate.sh author "/absolute/old/project" "/absolute/new/project"
sh docs/migrations/duckdb/migrate.sh publication "/absolute/old/workspace" "/absolute/new/workspace"
```

作者模式读取 `dashboards/dashboards.sqlite3` 和当前看板引用的 `data/data.sqlite3`。发布模式读取 `current.sqlite3`，保留发布 ID、访问密钥、批注、筛选历史和采集计划。两种模式都在输出目录写入 SQLite 配置和 `data/data.duckdb`，只处理当前看板数据，并输出 JSON 统计。发生错误时，原目录仍可继续使用。

迁移结果使用独立的 DuckDB 查询数据引用。先确认目标 Runtime 已支持该格式，再用副本验证。已有分享包无需通过本工具迁移。发布运行目录中单独保存的执行日志和采集环境凭据需要随部署配置独立交接。

#### 历史数据迁移提示词

> 将指定旧作者项目或旧发布工作区的当前数据迁移到一个新的目录。先查看输入目录类型和目标 Runtime 支持的数据库格式，再运行上面的 `migrate.sh`。原目录只读。DuckDB 保存查询明细，SQLite 保存看板配置和业务状态。保留看板、组件、数据集和发布 ID，保留固定读者链接的授权、批注以及用户保存的筛选和列设置。无需迁移历史快照和检查点。
>
> 迁移后核对看板数、数据集数、行数、字段顺序和统计结果。作者项目检查打开看板和明细分页。发布区在隔离环境检查固定读者链接、读者权限、已保存筛选和导出。交付实际路径、迁移统计和失败原因。只有在目标 Runtime 能读取输出且检查通过后，才建议切换正式目录。

## 开源协议

MIT License

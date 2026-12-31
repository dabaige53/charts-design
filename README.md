# Charts Design

通过 MCP 创建、维护和交付经营看板与分析报告。Rust 运行时统一负责数据、计算、版本、导出和服务；共享 React 界面用于 MCP App、本机编辑器、在线预览与独立网页。

## CLI 安装手册

### 安装到 Apple Silicon Mac

从 [GitHub Releases](https://github.com/dabaige53/charts-design/releases/latest) 下载 `macos-arm64.zip` 安装包和同一版本的 `SHA256SUMS`，放在「下载」目录。安装包已包含 `charts-design-core`、预览页面和 Skills。

下面以 `v1.2.66` 为例。安装其他版本时，替换第一行的版本号。

```sh
charts_release="charts-design-v1.2.66-macos-arm64"
charts_install="$HOME/.local/opt/charts-design"
(
  set -e
  cd "$HOME/Downloads"
  awk -v file="$charts_release.zip" '$2 == file' SHA256SUMS | shasum -a 256 -c -
  mkdir -p "$charts_install"
  ditto -x -k "$charts_release.zip" "$charts_install"
  "$charts_install/$charts_release/charts-design-core" --version
  ln -sfn "$charts_install/$charts_release" "$charts_install/current"
)
```

要在任意目录使用 `charts-design-core`，把这一行加入 `~/.zshrc`，再新开终端运行 `charts-design-core --version`。

```sh
export PATH="$HOME/.local/opt/charts-design/current:$PATH"
```

也可以直接用 `"$HOME/.local/opt/charts-design/current/charts-design-core"`。升级 CLI 时，校验并解压新版，再将 `current` 指向新版。原项目路径、发布工作区路径和 MCP 启动命令继续沿用。

### 从源码构建

需要使用工作区中的新功能时，在仓库根目录运行下列命令。依赖版本以 [Bun 版本](.bun-version) 和 [Rust 工具链](runtime-core/rust-toolchain.toml) 为准。`build:quick` 会打印原生程序路径，用该路径运行 `--version` 和 `--help` 检查所需命令。筛选联动检查的用法见[排查指南](skills/executive-charts/SKILL.md#快速排查筛选与联动)。

```sh
bun run setup
bun run build:quick
```

### 连接 Codex 或其他 Agent

已有 `charts-design` MCP 配置时，沿用原配置中的 `--runtime-root`。首次配置可用下列命令。其他支持 stdio 的客户端使用同一可执行文件及启动参数。

```sh
codex mcp add charts-design -- \
  "$HOME/.local/opt/charts-design/current/charts-design-core" \
  --runtime-root "$HOME/.local/state/charts-design/runtime" mcp
codex mcp list
```

从源码构建时，将命令中的可执行文件换成构建输出的绝对路径。新开 Codex 会话后，在已确认的标准作者项目上调用 `dashboard_get` 或 `page_list`，用 `projectRoot` 传原项目目录的绝对路径。一个本地 MCP 连接可以按请求读取多个原项目。[Codex MCP 配置说明](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configure-with-the-cli)

## 可复制的 Agent 配置提示词

将下面整段复制到需要使用 Charts Design 的 Agent 会话中。

```text
请为当前任务配置并验证 Charts Design。

1. 先检查是否已有可用的 Charts Design MCP 连接或 CLI。有 CLI 时，用 charts-design-core --version 和 --help 核对版本及所需命令。任务需要安装 CLI 时，按项目 README 的「CLI 安装手册」使用官方安装包。需要未发布功能且已有源码时，在该仓库构建。
2. 已有 MCP 连接时沿用。需要新增连接时，使用原生程序的绝对路径，通过 stdio 启动，参数为 --runtime-root、运行缓存的绝对路径、mcp。保留已有的原项目目录、运行缓存路径和发布工作区路径。
3. 确认作者项目目录。一个 Dashboard 对应一个标准作者项目目录，对本地 MCP 调用传该目录的绝对路径 projectRoot，对 CLI 传 --project-root。MCP 与 CLI 统一面向新版标准工作树（charts-project.json + pages/<pageId>/page.json）。路径无法从现有配置或用户消息确认时，先询问项目路径。
4. 按任务读取安装包或仓库中的 Skill。经营看板读 skills/executive-charts/SKILL.md，分析报告读 skills/analytical-reports/SKILL.md，发布工作区读 skills/workspace-operations/SKILL.md。
5. 修改已有看板前先用 page_get 读取当前正式声明。沿用 Dashboard、Page 和组件稳定 ID，保留指标口径、数据来源与筛选联动。筛选故障先查筛选字段及其 componentIds，再按同一数据版本对照目标筛选应用前后的组件结果。CLI 支持 inspect-filters --check 时可用它做对照，也可使用 page_view。
6. 本次先完成只读自检。交代实际使用的 CLI 或 MCP 入口、原项目路径、可读取的看板及待解决的配置问题。迁移、写入和发布按后续任务授权执行。
```

## 从数据到可交付成果

一个 Dashboard 对应一个标准作者项目目录（即 MCP 的 `projectRoot`）。Page 是最小创作单位，各自维护布局、组件、筛选、数据集定义、SQL、指标、资源和 Page 级批注；Dashboard 是最小发布与采集单位，共享一套采集任务、一份查询 DuckDB 和一个固定读者入口。单 Page 与多 Page 使用同一结构，保存直接更新正式声明，由 Git 管理历史和差异。完整目录结构与规则见[标准工作树与发布流程规范](docs/reference/project-and-publication.md)。查地址、已发布项目或看板链接时，可用[工作区运维 Skill](skills/workspace-operations/SKILL.md)。

1. **找到项目与数据。** 初始化空白 Dashboard 时只生成 `charts-project.json` 与首个 `pages/<pageId>/page.json`。修改已有成果先读取当前正式声明；新成果在数据和声明明确时可直接提交，需先看数据时导入后调用 `dataset_preview`。
2. **检查数据。** 导入回执包含字段、来源、实际指标 ID、修订号和 `nextCalls`。直接执行其中的 `dataset_preview`，无需先创建组件。样本保留空值与字段类型，明确标识完整行数、分页和读取范围。
3. **选择呈现。** 用 `chart_recommend` 的数据形态、绑定要求与设计提示确定候选，再用 `chart_declarations` 批量获取所选图表/KPI 的结构与示例。推荐保留未知条件，自动生成的指标标记为待核实。
4. **保存。** 一次提交相关改动并直接更新正式声明，Git 差异清晰呈现页面、指标与绑定变更。文案修改确认保存回执即可交付，指标或筛选改变时查看受影响结果。
5. **按需交付。** 保存与正式发布分离。按 Dashboard 页面清单打包发布到本机或云端工作区，获取固定链接；扩页、改标题或调顺序后重发继续沿用原固定链接。也可以按需提供临时预览或导出文件。

部署云端发布工作区参见[配置云端发布工作区](docs/reference/cloud-publication.md)。

JSON 对象直接作为 MCP 参数，文件不是创作前提。完整示例和恢复规则见[原生创作](skills/executive-charts/SKILL.md#write--写入与保存)与[共享交付](skills/executive-charts/SKILL.md#保存与交付)。

## 能力

| 需求 | 支持方式 |
| --- | --- |
| 经营看板 | 指标卡、图表、表格、[原生筛选器](skills/executive-charts/SKILL.md#原生筛选器配置)、联动、粒度切换、稳定布局 |
| 分析报告 | Markdown 正文、图注、来源、交叉引用、脚注与内嵌组件；可选筛选控件 |
| 图形表达 | 40 种预设图表、16 种 KPI 形态、完整 ECharts、自定义 HTML/JavaScript |
| 统计分析图 | 原始观测的直方图、箱线图和 OLS 回归图；Rust 输出 SVG/PNG |
| 数据 | 有界 JSON/CSV 导入、已配置 SQLite 表挂接、不可变数据版本、可选发布后采集 |
| 查看性能 | 按可见组件计算、精确分页、筛选候选项分页、查询缓存、共享 Worker 与 Parquet 分片 |
| 版本与协作 | Git 管理的正式声明、发布前校验、工作区当前发布版本与 Page 级 `annotations.sqlite3` 批注 |
| 交付 | 原项目编辑与预览、发布到本机或服务器工作区、产品内嵌预览 |

预设图表根据卡片画布调整字号和留白。柱状图和箱线图按可用空间与分组数量确定首屏容量，放不下时使用 ECharts 分类轴滑条。折线图默认仅在单线时显示数值标签。热力图格子过小时隐藏内部文字，悬停仍可查看数值。散点和气泡的尺寸随绘图区调整。完整 ECharts 配置和自定义 HTML 保留作者指定的布局。

数据、指标口径、比较基准与来源由项目保存。图表推荐和布局用于辅助选型，作者可根据业务判断选择预设或自定义图形。视觉与交互判断见[设计规范](AGENTS.md#视觉与交互)。

## CLI

CLI 与 MCP 调用同一 Rust 服务，统一面向新版标准工作树。创建空白成果或打开已有项目：

```sh
charts-design-core --project-root /absolute/path/project init overview --title "月度经营"
charts-design-core --project-root /absolute/path/project serve --dashboard overview
```

启动回执提供本机编辑页与已保存版本预览页。创建合成演示必须显式加 `--demo`；创建报告用 `--mode report`。

已有声明文件可以直接审阅、导入、提交和导出：

```sh
charts-design-core --project-root /absolute/path/project get overview
charts-design-core --project-root /absolute/path/project call page_submit --json-file submit.json
charts-design-core --project-root /absolute/path/project validate overview
charts-design-core --project-root /absolute/path/project export overview --format json --output overview.json
```

`call` 支持 `--json-file -` 从标准输入读取参数；所有原子操作以 `contract` 或连接中的 `charts://contract` 为准。外部工作区导入和文件修改见[声明文件](skills/executive-charts/SKILL.md#声明文件与-cli)。

### 检查项目文件和数据来源

```sh
charts-design-core --project-root "/absolute/project" audit-project
```

命令检查原项目文件、当前本地看板声明、数据版本目录和发布清单。它会找出越界或断开的文件链接、发布清单错误、未登记的数据版本和实时数据源。只有来源声明、缺少可核对材料的记录标为 `review`。报告按文件路径、看板 ID 和声明位置定位问题。

输出为 JSON。查看 `status`，`clear` 表示检查范围内未发现问题，`review` 表示有待核实项，`issues` 表示存在已确认的配置问题。文件扫描跳过 `.git` 和 `node_modules`。实时数据源按当前运行环境的 `CHARTS_LIVE_SOURCES` 核对连接别名，无须连接数据库或执行 SQL。

## Skills 与开发

- [标准工作树与发布流程规范](docs/reference/project-and-publication.md)：作者项目、发布工作区、MCP/CLI 分工、采集与批注规则。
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

用同一份千万行项目从冷启动打开 MCP，完成初始化并取得 `page_preview` 结果用时 **270 ms**。固定读者链接获取配置并查询首屏两个汇总及明细第一页，HTTP 用时 **87 ms**。这两项计时分别覆盖 MCP 和读者 HTTP 请求。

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

## 开源协议

MIT License

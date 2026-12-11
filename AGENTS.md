# Charts Design

Rust Runtime (`runtime-core/`) + React 共享界面 (`runtime-ui/`)。标准工作树与发布流程完整规范见 [docs/reference/project-and-publication.md](docs/reference/project-and-publication.md)。

## 产品边界与工作树
- **Dashboard 与 Page**：一个 Dashboard 对应一个标准作者项目目录，即 MCP 的 `projectRoot`。Page 是最小创作单位，拥有稳定 ID，独立管理布局、组件、筛选、数据集定义、SQL、指标、资源和批注。Dashboard 是最小发布和采集单位，共享一套采集任务、一份查询 DuckDB（`data/data.duckdb`）和一个固定读者入口。
- **单页与多页同构**：单 Page 与多 Page 使用同一目录结构（`charts-project.json` + `pages/<pageId>/page.json`）。单 Page 直接展示该页；多 Page 打开默认页并按声明顺序切换。单页扩成多页、修改标题或调整顺序后，原固定链接继续生效。
- **正式声明与 Git**：初始化空白 Dashboard 只生成 `charts-project.json` 与首个 `pages/<pageId>/page.json`；保存直接更新正式声明，Git 负责历史、比较与回退。Git 配置和 `.gitignore` 由用户维护。
- **独立声明文件与按需目录**：初始化空白 Dashboard / Page 时只生成 `charts-project.json` 与 `pages/<pageId>/page.json`；保存指标、数据集定义与 SQL 时，Runtime 默认分别写入 `pages/<pageId>/metrics/<metricId>.json`、`datasets/<datasetId>.json`、`sql/<sourceId>.sql`，`page.json` 只保留显式 `definitionFile`/`sqlFile` 引用，读取与发布自动回填和随包交付。`assets/`、`collector/`、`scripts/`、`docs/` 由用户按需维护；产品只解析明确声明的引用，不自动整理、搬移或清理未引用文件。`scripts/` 和 `docs/` 留在作者项目。多个 Page 可直接共查 Dashboard DuckDB 中的表，不引入 `shared/` 或第二级共享机制。
- **数据口径保真**：`data/` 在实际导入或采集时生成。修改已有成果时保留稳定 ID、统计口径、数据来源、单位、数据版本与筛选联动；缺失或未核实的指标和来源保持 `unverified`，不得推造定义或基期。

## MCP 与 CLI 边界
- **统一面向新版标准工作树**：MCP 与 CLI 共用新版标准工作树模型（`dashboard_init`/`dashboard_get`/`dashboard_update` + `page_*` + Dashboard 级 `workspace_*`）。彻底退役 `dashboard_migrate`、`dashboard_migration_rollback`、`backupId` 及旧格式兼容/迁移层。打开非标准或旧格式目录时返回明确错误 `INVALID_PROJECT_FORMAT`，保持目录原样。

## 发布、采集、批注与退役机制
- **发布与采集**：保存与发布分离。发布按 Dashboard 页面清单打包，随包交付用到的页面声明、SQL、指标、资源与采集文件。发布工作区用 `current.sqlite3` 管理固定链接、访问权限、当前发布版本与采集计划，发布运行目录用 `operations.sqlite3` 记录采集执行。一次采集覆盖整张 Dashboard，全部数据校验通过后各 Page 一起切换至同一新数据版本；采集或发布中途失败时，读者继续访问上一次成功的内容与数据。
- **Page 级批注**：作者端和发布端都使用 Page 级 `annotations.sqlite3`，按稳定批注 ID 记录作者/读者来源、组件 ID 和读者反馈来源发布版本。首次发布携带应发布的作者批注；重发按 Page ID 与批注 ID 合并作者批注并保留已有读者批注；发布重试不得重复写入。
- **退役旧镜像与备份**：新流程退役 `draft.json` 镜像、批注 JSON 镜像、文件式修订快照、专用于同步镜像的锁，以及 `backups/` 自动写入、`backupId` 与旧迁移回滚管理；已存在的旧文件与备份保留由用户决定。数据库事务、发布暂存与必要并发控制继续由 Runtime 管理，生命周期与 Git 作者文件隔离。

## 视觉与交互

运行变量在 `runtime-ui/src/styles.css`，基础组件在 `runtime-ui/src/components/ui`；令牌同步、Lucide 图标与禁止 `eval` 由 `check-repo-invariants.mjs` 检查。

- **Source Separation Rule**：操作变量、图表数据色和归档参考分开维护；参考历史页面时不覆盖当前运行 CSS 变量。不使用硬编码十六进制色值，复用现有语义颜色 token。
- **Title Role Rule**：新组件复用既有组件标题角色；图表标题不显示 `C01` 等内部注册代码。
- **Stable Update Rule**：查询和局部刷新期间保留已有组件内容，更新提示不挤占卡片正文空间，失败时保留错误说明与可执行的恢复动作。
- **UI 克制**：优先通过布局和文字建立层级，不添加无语义装饰、渐变、发光或嵌套卡片；只给浮层加阴影；指标定义面板不泄露底层 SQL 或数据源连接信息。
- **迁移保真**：导入或重构时逐项保留原有图表类型、几何、比例、排序、单位、Tooltip 与联动语义，缺失的历史字段保持未核实状态。

## 开发与验证
- 脚本入口见 `package.json`（`setup`、`ui:prepare`、`native:dev`、`check`）。仓库结构、UI 边界、设计令牌、图表注册、Rust 格式与单元测试位置、`@wu-test` 格式均由 `bun bin/check-repo-invariants.mjs` 强制检查。
- 只跑直接受影响的定向测试：`bun test <测试文件>` 或在 `runtime-core/` 跑 `cargo test --locked --test <目标> <用例> -- --exact`。未经明确授权不运行全量测试。
- 新增或修改测试前加 `@wu-test type=<类型> | scope=<范围> | protects=<失败后果>`。

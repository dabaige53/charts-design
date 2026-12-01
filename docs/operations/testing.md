# 开发检查与 GitHub CI

Rust 运行后端与原生 CLI，Bun 管理前端和开发脚本。完整检查在 GitHub Actions 执行；本地选保护本次行为的定向检查，通过后停止，没有新变更或失败证据不重复运行。

## 统一开发环境

```sh
bun run setup
bun run native:dev
```

本地 MCP 调试使用 `bun run native:dev`。它只构建当前平台的 `charts-design-core`，使用 Cargo 的 dev 配置和增量编译，成功后原子替换此工作树的原生程序。重新启动本项目的 MCP 或预览进程即可使用。已有运行进程继续使用启动时的程序。

Cargo 自动在 `runtime-core/target/debug` 复用依赖、SQLite 的本机编译产物和增量状态。切换工作树时，可为这些工作树设置同一个绝对路径 `CARGO_TARGET_DIR`，安装出的程序仍属于各自工作树。锁文件、工具链、编译参数或原生依赖改变时，Cargo 会刷新受影响的缓存。只调整网页用 `bun run ui:prepare`；修改看板数据或布局可直接通过 MCP 保存并预览。

macOS 的 `native:build` 使用独立的 Apple Command Line Tools，仅对本次构建设置 `DEVELOPER_DIR`。默认复用 `runtime-core/target` 下的 Cargo 产物；跨工作树复用时可将 `CARGO_TARGET_DIR` 设为固定的绝对路径。发布构建与开发测试分别使用 `release` 和 `debug` 子目录。

Rust 工具链由 `runtime-core/rust-toolchain.toml` 固定，依赖由 `runtime-core/Cargo.lock` 锁定；前端依赖使用各包的 `package.json` 和 Bun 锁文件。修改依赖时同时提交声明与锁文件。普通安装使用锁定模式，不依赖系统 Python。

发布用户可以安装预编译原生程序，无需本地 Rust 工具链。源码开发用 Cargo 构建。各工作树保留自己的依赖和产物，缓存可按环境指定可写路径。Docker 在 GitHub 或部署平台构建，运行镜像只保留原生程序、共享 UI 和必要系统库。

## 按改动选择检查

在仓库根目录运行 `bun run verify:local`。它检查当前工作区相对 `HEAD` 的变更，包含暂存、新建且未忽略的文件。检查已提交的分支改动时，用 `bun run verify:local --base <分支起点提交>`。没有改动时会明确提示。

本地反馈目标是依赖就绪后几秒。入口解析改动的 JS、TS、JSX、TSX、CSS、JSON、YAML 和 TOML。Rust 源文件改动运行 crate 的 `cargo fmt --check`，文档改动或文件删除检查链接和锚点，Skill 正文改动同时检查 Skill 引用。其他文件会列出，供开发者选择相应检查。首次准备依赖、Rust 编译和需要外部服务的用例单独计时。

行为改动要验证具体结果。Bun 用例可随快速检查一起运行，每次指定一个测试文件。组件用例会从 UI 目录启动并加载 DOM 环境。Rust 改动单独运行受影响的用例，复用 Cargo 调试缓存。纯文字修改在链接检查通过后即可结束。

| 改动 | 本地定向检查 | CI |
| --- | --- | --- |
| 文档、导航、Skills 说明 | `bun run verify:local` | 链接、锚点、打包引用 |
| Rust 服务、数据、版本或协议 | 对应 Cargo 测试；必要时 `cargo check` | 格式、Clippy、Rust 测试与原生构建 |
| React、样式、Worker | 对应 Bun 用例；需要时类型检查 | 类型、组件、共享数据与 UI 构建 |
| CLI、安装、部署、构建脚本 | 相关脚本行为检查 | 安装产物、协议和镜像冒烟 |
| Parquet 与静态导出 | 实际编码/解码和相关页面数据用例 | 同一原生产物的 Rust→浏览器互操作 |

以下示例各对应一次独立改动，按实际涉及的行为选一条。

```sh
# 共享请求队列
bun run verify:local tests/runtime/request-queue.test.mjs

# 筛选参数组件
bun run verify:local runtime-ui/src/filter-parameters.test.tsx

# Rust 导入类型与精度，快速检查后运行
(cd runtime-core && cargo test --locked --test runtime_authoring csv_initialization_preserves_types_and_rejects_lossy_input -- --exact)
```

测试名与工作流以当前源码为准。不要通过放宽断言、跳过或删除仍有用的行为检查来得到绿色结果。本地全量套件、浏览器自动化和目标宿主验收需要当前任务授权。

完整 Rust 套件包含既有 PostgreSQL 存储兼容场景。运行前启动本机临时 PostgreSQL 17，并将 `CHARTS_TEST_DATABASE_URL` 指向回环地址上的测试管理员连接，例如 `postgresql://postgres:charts-ci-password@127.0.0.1:5432/postgres?sslmode=disable`。每个场景创建独立数据库和受限运行角色，执行正式迁移，再清理测试资产。缺少测试连接时，数据库验证返回失败。无需数据库的定向检查可使用 `--test runtime_authoring` 等单个目标。

获准运行本地全量后，准备好依赖、共享 UI 和测试数据库，在仓库根目录执行 `bun run test`。入口先由 Cargo 编译全部测试目标，再并行运行 Rust 单元、集成和文档测试、根目录 Bun 测试和 UI 组件测试。Bun 用例默认使用 Cargo 此次构建的原生程序，包含 Rust→Parquet→网页的数据校验。任一组失败都会保留诊断并使完整命令以非零状态退出。

在 macOS 或 Linux 上，用 `/usr/bin/time -p bun run test` 的 `real` 值记录完整耗时。Rust 编译、测试进程启动、等待和退出都计入。对比时记录改动的文件类型和编译缓存状态；服务准备或首次安装依赖的时间另记。

## 本地准备与构建条件

需要预览、静态导出或安装更新时运行 `bun run ui:prepare`。它核对源码、脚本、配置、锁文件及完整产物；输入不变且产物有效时复用，否则构建一次。唯一应用产物目录为 `runtime-ui/dist/`。

`bun run ui:build` 强制构建；`ui:prepare -- --force` 用于明确排错。设计系统和画布仅在要求更新设计资源时运行 `ui:package:design`。生产构建不从设计归档提取源码。

前端测试使用 Bun，React 用例通过配置加载 DOM 环境。启用真实 Rust→Parquet→浏览器用例时提供 `CHARTS_CORE_BIN`；CI 必须传入同次构建的原生程序。数据正确性检查实际行、类型、缺失值、筛选范围与顺序，不只信任导出回执中的行数。

## CI 作业与产物

PR 新建或更新、推送到 `main` 时自动运行 [Dashboard runtime](../../.github/workflows/dashboard-runtime.yml)。在 GitHub Actions 中查看对应提交。仅改 `docs/`、根目录 README、AGENTS 或 LICENSE 时，CI 运行静态、开发与部署脚本检查。其他改动走完整流程，包括 Skills 改动。

代码改动以该提交的静态检查、UI 类型与构建、Rust 与组件测试、84% 后端行覆盖率、容器冒烟和看板验收均通过为准。性能验收在 PR 使用 10 万行，在 `main` 使用 100 万行，报告在 `dashboard-acceptance` 中。需要确认生产部署时，另看 `main` 对应提交的部署作业。

工作流定义在 `.github/workflows/`。主 CI 固定使用 Ubuntu 24.04；`Prepare reusable CI environment` 先通过 [共享环境动作](../../.github/actions/ci-environment/action.yml) 准备可直接运行的环境快照。后续作业恢复已安装好的工具与依赖，命中时不执行安装。首次使用、环境配置或锁文件变化、缓存被淘汰时，才重新准备缺失部分并立即保存；后续测试失败不影响已保存的环境。

环境按职责分别缓存：

| 快照 | 内容与失效条件 |
| --- | --- |
| JavaScript 工具 | 固定 Bun 与 Node 24；环境配置、操作系统或架构变化时更新 |
| Rust 工具 | 固定编译器、rustfmt、Clippy、LLVM 工具及 cargo-llvm-cov；工具链或环境配置变化时更新 |
| 根目录依赖 | production `node_modules`；根包声明、锁文件或 Bun 版本变化时更新 |
| UI 依赖 | 完整 `runtime-ui/node_modules`；UI 包声明、锁文件或 Bun 版本变化时更新 |

环境版本集中在 `.github/ci/environment.json`，Bun 和 Rust 分别沿用仓库版本文件。Node 24 的补丁版本由首次生成的快照固定。需要刷新工具时递增环境 `revision`。锁文件精确匹配时才能复用依赖快照。纯文档改动仅恢复 JavaScript 工具和根目录依赖。快照只保存构建工具和锁定的依赖。

普通 Rust 测试和覆盖率使用 release 配置，关闭跨 crate 链接时优化，以缩短多个测试程序的链接时间。生产镜像与 macOS 发布包继续使用 ThinLTO。

共享 UI 由独立作业构建一次并按提交上传。Rust 预览测试、覆盖率和协议与性能验收下载同一份 UI；验收继续复用本次构建的原生程序。覆盖率与普通 Rust 构建并行运行，使用各自独立的编译缓存和原生产物，不混用插桩结果。

Rust 编译依赖与 Docker 层使用独立缓存。工作区镜像使用 Debian Bookworm，编译原生程序并打包预览 UI。容器冒烟检查发布、目录权限与预览资源。

后端行覆盖率使用 `cargo-llvm-cov` 测量。Cargo 用例和使用同次构建的端到端用例共同生成报告，保留 84% 硬门槛。覆盖率报告包含所有运行时模块；单元测试正文统一放在 `runtime-core/tests/unit/`，由源模块通过 `#[cfg(test)]` 引用，避免把测试代码本身计入运行时覆盖率。更换实现后，用新版本重新测量，并继续检查行为用例。

主 CI 的原生测试与覆盖率作业各自启动独立 PostgreSQL 服务。覆盖率作业在执行门槛前输出逐文件摘要，并将 `coverage-summary.txt` 与 `coverage.lcov` 一起上传，失败时可直接定位未覆盖路径。

PR 的自动测试在 Linux 执行。产品版本 `vX.Y.Z` 的发布工作流编译和打包 Apple Silicon macOS 程序，发布 ZIP、原生程序和 SHA-256 校验文件。原生程序与 npm 包使用同一产品版本。发布工作区镜像使用独立标签 `server-vX.Y.Z`，包含镜像归档、工作区配置模板与校验文件。主分支也会上传已通过冒烟检查的镜像，并通过 `production` 环境的 SSH 配置部署。部署模板见[工作区预览服务](self-hosted-server.md)。

`main` 上的 Rust 清单、锁文件或工具链变化会触发 Apple Silicon 缓存预热。缓存键忽略产品版本号，保留依赖、编译配置和工具链。已有对应缓存时跳过编译。新键先恢复可用的构建文件，再编译并保存到 `main`。产品标签发布读取同一缓存，继续构建和校验对应版本的程序与安装包。

## 测试维护

使用 `bun test tests/integration/neon-workspace.test.mjs` 检查已有 Neon 工作区的版本保存。提供 `CHARTS_CORE_BIN` 和指向已迁移、可丢弃 PostgreSQL 测试库的 `CHARTS_TEST_NEON_DATABASE_URL`。用例使用测试库的运行账号并创建独立的测试项目。

新增用例优先保护真实失败后果：修订冲突、数据丢失、权限越界、查询范围、传输完整性和渲染声明。每个用例在定义前保留 `@wu-test type=<类型> | scope=<范围> | protects=<失败后果>`。可逆文字改动不另写镜像实现的测试。

文档只记录可复现的现行入口。执行记录由 CI 产物与 Git 历史保存，不维护重复的日期报告。交付说明实际执行的检查与具体未验证边界。

## 性能记录

汇报正文用「功能／阶段／耗时」三列。每个阶段说明起点、完成条件和实际处理量。对照前后版本时，使用同一数据、入口和环境，在耗时列并排写两次结果。另记行数、请求数和传输字节数。传输量区分 HTTP 响应体、解码后的内容和导出文件大小。

网页预览从浏览器导航开始计时。分别记录页面首次绘制、KPI 值可见、图表首次绘制、首批明细行可见以及三个组件全部可用。筛选和翻页单独计时，记录是否追加数据请求。工作区功能验收使用 `bun run test:function`，需要已构建的原生程序、预览资源和 Docker。预览性能按同一数据量和页面环境分别测量。需要比较用户等到内容可见的时间时，在真实浏览器里采样。

原始样本用 `report.json` 或浏览器采样 JSON 保存。记录提交、输入行数、浏览器与运行环境、缓存状态、原始样本和错误。汇总写中位数与最小、最大值。少量样本使用范围。CI 将验收 JSON 上传为 `dashboard-acceptance`，适合跨提交追查。需要定位请求顺序或传输差异时，保留浏览器网络记录中必要的时间、大小和状态。公网测量和真实云端写入需要对应环境的明确授权。

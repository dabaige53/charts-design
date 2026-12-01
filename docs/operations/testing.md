# 快速开发与 CI

## 按改动选择检查

从目标文件开始，完成改动后选一项能确认结果的检查。失败时处理当前问题，通过即可交付。

| 改动 | 最短路径 |
| --- | --- |
| 文案、注释、局部样式 | 检查改动处；改链接或导航时运行 `bun run check:docs`，改 Skill 引用时运行 `bun run check:skills` |
| 已知 Bun 或 Rust 集成测试文件 | `bun run test <测试文件>`，只运行该文件；UI 用例自带 DOM 环境 |
| 已知 Rust 用例 | 在 `runtime-core/` 运行 `cargo test --locked --test <目标> <用例> -- --exact`，复用调试缓存 |
| 涉及多个文件，需要快速反馈 | `bun run test` 检查 Git 改动，并运行改动或同目录同名的用例 |
| 数据、权限、保存、协议或发布行为 | 按变化选一条调用真实边界的定向用例，例如 [双工作区验收](#本地准备与构建条件) |

`bun run verify:local` 只做静态检查。无参数的 `test` 和 `verify:local` 都包含暂存和未忽略的新文件，已提交改动可加 `--base <分支起点>`。跨模块和 Rust 实现变更按具体行为显式选测。

新增或修改测试时，把 `@wu-test type=<类型> | scope=<范围> | protects=<失败后果>` 放在用例定义前。Rust 单元测试正文放在 `runtime-core/tests/unit/`，由源码模块通过 `#[cfg(test)]` 引用。全量测试、浏览器自动化和真实宿主验收需要当前任务授权。本地获准跑全量时用 `bun run test:full`，依赖和共享 UI 提前准备。

## 本地准备与构建条件

首次安装使用 `bun run setup`。前端预览用 `bun run ui:prepare`，有有效产物就复用 `runtime-ui/dist/`。Rust 源码需要实际启用时用 `bun run native:dev`，它增量构建并替换当前工作树的程序，再重启 MCP 或预览进程。多个工作树可共用绝对路径 `CARGO_TARGET_DIR`。macOS 的构建入口使用 Apple Command Line Tools。`native:build` 用于发布配置构建。

只改看板内容或报告正文时，通过 MCP 保存并按需预览。Rust 到浏览器的 Parquet 定向用例用 `CHARTS_CORE_BIN` 指向对应原生产物。

改双工作区发布或采集行为时，可复用已有原生程序与共享 UI，从仓库根目录运行：

```sh
CHARTS_CORE_BIN="$PWD/runtime-core/target/debug/charts-design-core" \
CHARTS_UI_DIST="$PWD/runtime-ui/dist" bun run test:function
```

本地用例启动两个发布服务，通过 Shell 验证发布、批注权限、手动和定时采集，并检查失败时保留旧数据。

## CI 作业与产物

[Dashboard runtime](../../.github/workflows/dashboard-runtime.yml) 按[变更范围](../../bin/ci-scope.mjs)运行。

- 纯文档检查文档与 Skill 链接。代码改动同时检查开发脚本语法与 CI 作业选择逻辑。
- Rust 改动在 Apple Silicon 上跑格式检查和 Clippy。共享 UI 改动在同一类执行器上检查类型和构建共享包。
- 手动运行选 `quick` 可执行两类检查。选 `acceptance` 可构建 macOS 程序并验收两个发布工作区，采集使用本地 Docker 命令替身。选 `full` 会额外运行 Rust、React 和 JavaScript 全量测试。
- `main` 上影响工作区镜像的改动会并行构建实际交付的 Linux 镜像。镜像通过冒烟并生成校验和，相关 CI 检查也通过后，才进入[生产部署](self-hosted-server.md)。镜像构建在源码改动时复用已编译的 Rust 依赖。服务器标签发布复用同一套构建缓存。

`vX.Y.Z` 发布 Apple Silicon 安装包、原生程序和 SHA-256 校验文件，版本与 npm 包一致。发布任务可复用由相同源码和工作流编译出的程序。发布工作区镜像使用 `server-vX.Y.Z`。

## 性能记录

性能任务用同一数据、入口、环境与缓存状态比较耗时。记录输入行数、请求次数和传输量。网页按实际任务记录首屏指标、图表、明细或筛选结果何时可用，保留原始样本和运行环境。需要比较真实等待时间时在获准使用的目标宿主测量。

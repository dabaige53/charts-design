# Charts Design 工作入口

## 项目基础

Charts Design 通过 MCP 创建和维护经营看板及 Markdown 分析报告。Rust Runtime 负责数据、计算、保存、导出和发布，React 共享界面用于编辑和预览。涉及项目的 MCP 调用传原项目 `projectRoot`。原项目保存草稿、数据和历史，发布工作区提供面向读者的固定链接。修改已有成果时保留稳定 ID 和指标口径。

源码开发用 `bun run setup`。前端预览用 `bun run ui:prepare`；Rust 改动需要启用时用 `bun run native:dev`，再重连项目的 MCP。公开 MCP 下载包包含 Apple Silicon 原生程序、共享 UI 和 Skills。

## 验证规则

- 局部文案、注释、样式和规则检查差异后直接交付。改链接或导航用 `bun run check:docs`，改 Skill 文件引用用 `bun run check:skills`。
- 行为改动先说明要验证的结果，只运行直接相关的现有用例。`bun run test <测试文件>` 只跑指定文件。Rust 可在 `runtime-core/` 用 `cargo test --locked --test <目标> <用例> -- --exact`。保护范围通过后即可交付。
- 权限、数据、保存或发布改动，通过受影响的实际入口检查结果。发布 MCP 需确认待发布程序的版本、MCP 能连接、包内 UI 可读取及下载校验值。
- 全量测试须获本次任务明确授权，包括主动触发 GitHub 全量 CI。只有新增改动、失败或新证据才扩大检查。新增或修改用例时更新 `@wu-test` 标记。

## 按需查阅

- 开发、预览、定向测试与 CI → [开发检查](docs/operations/testing.md)
- 改产品行为 → [产品约定](docs/agent/PRODUCT.md)；改界面 → [共享设计规范](docs/reference/DESIGN.md)与 `runtime-ui/src/`
- 改 Rust、CLI 或 MCP → `runtime-core/src/runtime/`、`runtime-core/resources/` 与 [Runtime](docs/implementation/dashboard-runtime.md)
- 创作或修改成果 → [看板](skills/executive-charts/SKILL.md)、[报告](skills/analytical-reports/SKILL.md)；发布和导出 → [共享交付](skills/executive-charts/references/mcp-delivery.md)
- 查发布目标或链接 → [工作区运维](skills/workspace-operations/SKILL.md)；部署工作区 → [工作区预览服务](docs/operations/self-hosted-server.md)
- 其他实现、专项运维与设计资产 → [文档目录](docs/README.md)；改目录结构 → [文件管理](docs/agent/file-management.md)

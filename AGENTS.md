# Charts Design

Rust Runtime (`runtime-core/`) + React 共享界面 (`runtime-ui/`)。

## 领域约定
- 涉及项目的 MCP 调用传原项目绝对路径 `projectRoot`；原项目保存草稿、数据与历史，发布工作区提供只读固定预览链接。
- 修改已有成果时保留稳定 ID、指标口径和筛选联动；未核实的指标和来源保持 `unverified`，不得推造定义或基期。
- 视觉与交互判断见 [DESIGN.md](docs/reference/DESIGN.md)。

## 开发与验证
- 脚本入口见 `package.json`（`setup`、`ui:prepare`、`native:dev`、`check`）。仓库结构、UI 边界、设计令牌、图表注册、Rust 格式与单元测试位置、`@wu-test` 格式均由 `bun bin/check-repo-invariants.mjs` 强制检查。
- 只跑直接受影响的定向测试：`bun test <测试文件>` 或在 `runtime-core/` 跑 `cargo test --locked --test <目标> <用例> -- --exact`。未经明确授权不运行全量测试。
- 新增或修改测试前加 `@wu-test type=<类型> | scope=<范围> | protects=<失败后果>`。

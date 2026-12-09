# Charts Design

Rust Runtime (`runtime-core/`) + React 共享界面 (`runtime-ui/`)。

## 领域约定
- 涉及项目的 MCP 调用传原项目绝对路径 `projectRoot`；原项目保存草稿、数据与历史，发布工作区提供只读固定预览链接。
- 修改已有成果时保留稳定 ID、指标口径和筛选联动；未核实的指标和来源保持 `unverified`，不得推造定义或基期。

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

# Charts Design 视觉与交互判断

运行变量在 `runtime-ui/src/styles.css`，基础组件在 `runtime-ui/src/components/ui`；令牌同步、Lucide 图标与禁止 `eval` 由 `check-repo-invariants.mjs` 检查。

- **Source Separation Rule**：操作变量、图表数据色和归档参考分开维护；参考历史页面时不覆盖当前运行 CSS 变量。不使用硬编码十六进制色值，复用现有语义颜色 token。
- **Title Role Rule**：新组件复用既有组件标题角色；图表标题不显示 `C01` 等内部注册代码。
- **Stable Update Rule**：查询和局部刷新期间保留已有组件内容，更新提示不挤占卡片正文空间，失败时保留错误说明与可执行的恢复动作。
- **UI 克制**：优先通过布局和文字建立层级，不添加无语义装饰、渐变、发光或嵌套卡片；只给浮层加阴影；指标定义面板不泄露底层 SQL 或数据源连接信息。
- **迁移保真**：导入或重构时逐项保留原有图表类型、几何、比例、排序、单位、Tooltip 与联动语义，缺失的历史字段保持未核实状态。

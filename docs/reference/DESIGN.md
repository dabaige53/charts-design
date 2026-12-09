# Charts Design 视觉与交互判断

运行变量在 `runtime-ui/src/styles.css`，基础组件在 `runtime-ui/src/components/ui`；令牌同步、Lucide 图标与禁止 `eval` 由 `check-repo-invariants.mjs` 检查。

- **Source Separation Rule**：操作变量、图表数据色和归档参考分开维护；参考历史页面时不覆盖当前运行 CSS 变量。不使用硬编码十六进制色值，复用现有语义颜色 token。
- **Title Role Rule**：新组件复用既有组件标题角色；图表标题不显示 `C01` 等内部注册代码。
- **Stable Update Rule**：查询和局部刷新期间保留已有组件内容，更新提示不挤占卡片正文空间，失败时保留错误说明与可执行的恢复动作。
- **UI 克制**：优先通过布局和文字建立层级，不添加无语义装饰、渐变、发光或嵌套卡片；只给浮层加阴影；指标定义面板不泄露底层 SQL 或数据源连接信息。
- **迁移保真**：导入或重构时逐项保留原有图表类型、几何、比例、排序、单位、Tooltip 与联动语义，缺失的历史字段保持未核实状态。

## 原生筛选器配置

用 `dashboard_get` 读取当前配置，再通过 `dashboard_submit` 的 `set_filters` 整体提交。保留未修改的筛选器、稳定 ID 和 `componentIds`。

```json
{
  "id": "businessDay",
  "label": "业务日期",
  "field": "day",
  "op": "in",
  "selectionMode": "single",
  "values": [],
  "componentIds": ["orders"],
  "hiddenOptions": ["2026-12-01"],
  "optionOrder": ["2026-12-07", "2026-12-06"],
  "defaultExpression": "addDays(today(), -1)"
}
```

- `hiddenOptions` 从候选项、搜索结果和全选中排除指定值。数据及已有筛选条件保持原样。
- `optionOrder` 把已存在且可见的指定值按配置顺序排在前面，其余值按原顺序显示。两个字段均适用于 `op: "in"`，值类型须与数据字段一致。
- `defaultExpression` 用于日期字段。读者打开看板时，按 `manifest.meta.timeZone` 求值。通过 `set_meta` 设置 IANA 时区，例如 `Asia/Shanghai`。默认使用 UTC。
- `today()` 返回当天。`startOf(date, "week")` 和 `endOf(date, "week")` 返回所在周期的首末日。周期可以是 `"week"`、`"month"`、`"quarter"` 或 `"year"`。周从周一开始。
- `add(date, -1, "month")` 按周期偏移日期。单位也可以是 `"day"`、`"week"`、`"quarter"` 或 `"year"`。目标月没有对应日期时取月末。已有的 `addDays(date, n)` 和 `startOfMonth(date)` 可继续使用。
- 表达式在打开时取代固定的 `values`。求值失败、日期范围颠倒，或选择结果不在可见候选项中时，此筛选器保持未选中。读者可以手动更改或清空默认值。

| 默认范围 | 表达式 |
| --- | --- |
| 过去 7 天（含今天） | `dateRange(add(today(), -6, "day"), today())` |
| 上个自然月 | `dateRange(startOf(add(today(), -1, "month"), "month"), endOf(add(today(), -1, "month"), "month"))` |
| 本季度至今 | `dateRange(startOf(today(), "quarter"), today())` |

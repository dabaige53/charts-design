# 原生筛选器配置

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

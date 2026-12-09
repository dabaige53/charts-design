import { revenueComparison } from "./comparison/revenue";

export default revenueComparison({
  code: "c07",
  fields: ["base2024", "curr2025"],
  labels: ["2024同期", "2025当期"],
  axisTitle: "运力营收 (亿元)",
  max: 6,
  baselineStyle: () => ({ barWidth: 26, barGap: "-100%", itemStyle: { color: "#CBD5E1" } }),
  differenceHeader: "净增额 (亿元)",
  percentHeader: "增长率",
  percent: (baseline, current) => ((current - baseline) / baseline) * 100,
  tooltipSummary: (baseline, current) => ["净增量", `+¥${(current - baseline).toFixed(1)} 亿`],
});

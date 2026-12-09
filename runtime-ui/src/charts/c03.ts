import { revenueComparison } from "./comparison/revenue";

export default revenueComparison({
  code: "c03",
  fields: ["budget", "actual"],
  labels: ["预算配额", "实际创收"],
  axisTitle: "客运规模 (亿元)",
  max: 6.5,
  baselineStyle: (tokens) => ({ barWidth: 16, itemStyle: { color: tokens.palette.primarySoft } }),
  differenceHeader: "超额收益 (亿元)",
  percentHeader: "达成率",
  percent: (budget, actual) => (actual / budget) * 100,
  tooltipSummary: (budget, actual) => ["达成率", `${((actual / budget) * 100).toFixed(1)}%`],
});

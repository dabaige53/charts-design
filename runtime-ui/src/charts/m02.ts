// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import type { Config } from "../types";
import { presentedPreset, presetTooltipStyle } from "./presentation";

// Public positional overrides predate the MCP order: optimistic, baseline, pessimistic.
export const legacyIndex = (index: number) => index === 0 ? 1 : index === 1 ? 0 : index;

export function scenarioOverrides(overrides?: Config) {
  if (!overrides?.series) return overrides;
  const series: Config[] = [];
  [overrides.series].flat().forEach((entry, index) => {
    series[legacyIndex(index)] = entry;
  });
  return { ...overrides, series };
}

// Match the MCP binding order for series, legend, tooltips and table columns.
const scenarios = [
  { field: "baseline", name: "基准预测", role: "primaryStrong" },
  { field: "optimistic", name: "乐观情景", role: "positive" },
  { field: "pessimistic", name: "悲观情景", role: "negative" },
] as const;

export default presentedPreset({
  code: "m02",
  optionBuilder: (d, gran, tokens) => {
    return {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        ...presetTooltipStyle(tokens.palette.rule),
      },
      legend: {
        top: 0,
        right: 12,
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 12,
        data: scenarios.map(s => s.name),
        textStyle: { color: tokens.palette.inkMuted },
      },
      xAxis: { type: "category", data: d.quarters },
      yAxis: {
        type: "value",
        min: 6.0,
        max: 17.0,
        name: "客运营收 (亿元)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value} 亿" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: scenarios.map(({ field, name, role }) => {
        const color = tokens.palette[role];
        const baseline = field === "baseline";
        return {
          id: field,
          name,
          type: "line",
          data: d[field],
          lineStyle: { color, width: baseline ? 2.5 : 2, type: baseline ? "solid" : "dashed" },
          itemStyle: baseline ? { color, borderColor: "#FFF", borderWidth: 2 } : { color },
        };
      }),
    };
  },
  tableDataExtractor: (d, gran, { axisLabels }) => {
    return {
      headers: [axisLabels.x || "预测周期", ...scenarios.map(s => s.name)],
      rows: d.quarters.map((q: string, i: number) => [
        q,
        ...scenarios.map(s => d[s.field][i]),
      ]),
    };
  },
});

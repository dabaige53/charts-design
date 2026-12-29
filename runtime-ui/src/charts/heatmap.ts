import { registerLayout } from "echarts";
import { createTextMeasure } from "./typography";
import type { Config } from "../types";

type Heatmap = {
  columns: string[];
  rows: string[];
  cells: unknown[];
  heading: (column: string, row: string) => string;
  format?: (value: number) => string;
  suffix?: string;
  lowColor?: string;
};

export function heatmapOption(
  { columns, rows, cells, heading, format = String, suffix = "", lowColor = "#F0F5F9" }: Heatmap,
  tokens: Config,
  presentation: Config = {},
): Config {
  const { domains = {}, axisLabels = {}, seriesLabels = [], units = [] } = presentation;
  const tooltipLabel = presentation.tooltipValueLabels?.[0] ?? seriesLabels[0] ?? "数值";
  function axis(key: "x" | "y", data: string[]) {
    const result: Config = { type: "category", data, axisTick: { show: false } };
    if (axisLabels[key]) result.name = axisLabels[key];
    const range = domains[key];
    const domain = Array.isArray(range?.[0]) ? range[0] : range;
    if (Array.isArray(domain)) [result.min, result.max] = domain;
    return result;
  }
  const visualMap: Config = {
    show: false,
    inRange: { color: [lowColor, "#8EA4B8", "#123B5D", "#0B2A42"] },
  };
  if (Array.isArray(domains.visualMap))
    [visualMap.min, visualMap.max] = domains.visualMap;

  return {
    tooltip: {
      position: "top",
      backgroundColor: "rgba(255, 255, 255, 0.98)",
      borderColor: tokens.palette.rule,
      borderWidth: 1,
      padding: [8, 12],
      extraCssText: "box-shadow: 0 4px 14px rgba(18, 59, 93, 0.08); border-radius: 6px;",
      formatter: ({ value: [x, y, value] }: Config) =>
        `<div class="font-bold text-primary-strong mb-1">${heading(columns[x], rows[y])}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">${tooltipLabel}:</span><span class="font-mono font-bold text-primary">${format(value)}${units[0] || ""}</span></div>`,
    },
    grid: { top: 20, bottom: 38, left: 10, right: 18, containLabel: true },
    xAxis: axis("x", columns),
    yAxis: axis("y", rows),
    visualMap,
    series: [{
      type: "heatmap",
      ...(seriesLabels[0] ? { name: seriesLabels[0] } : {}),
      data: cells,
      label: {
        show: true,
        formatter: ({ value }: Config) => format(value[2]) + (units[0] || suffix),
        color: "#FFFFFF",
      },
      itemStyle: { borderColor: "#FFFFFF", borderWidth: 2 },
    }],
  };
}

// Read the native band sizes after axis layout, before ECharts draws any cells.
// This runs again on zoom and resize without a second setOption.
registerLayout({
  seriesType: "heatmap",
  reset(series, model) {
    const option: Config = series.option;
    const grid = series.coordinateSystem;
    if (!option.fitCellLabels || grid?.type !== "cartesian2d" || !grid.getAxis) return;
    const label = option.label;
    const width = grid.getAxis("x").getBandWidth() - 5;
    const height = grid.getAxis("y").getBandWidth() - 3;
    // ECharts copies label.show into emphasis before layout. Keep hover tooltip-only when hidden.
    function showLabels(show: boolean) {
      label.show = show;
      option.emphasis.label.show = show && option.cellLabelEmphasis;
    }
    showLabels(label.fontSize <= height);
    if (!label.show) return;

    const data = series.getData();
    const dim = data.mapDimension("value");
    if (dim == null) return;
    let min = Infinity, max = -Infinity, low = -1, high = -1;
    for (let i = 0; i < data.count(); i++) {
      const value = Number(data.get(dim, i));
      if (!Number.isFinite(value)) continue;
      if (value < min) { min = value; low = i; }
      if (value > max) { max = value; high = i; }
    }
    if (low < 0) return;
    const measure = createTextMeasure(model.get("textStyle") ?? {});
    for (const index of new Set([low, high])) {
      const item = data.getRawDataItem(index) as Config;
      const style = item?.label ? { ...label, ...item.label } : label;
      const text = series.getFormattedLabel(index, "normal") ?? data.get(dim, index);
      if (style.fontSize > height || measure(text, style) > width) {
        showLabels(false);
        break;
      }
    }
  },
});

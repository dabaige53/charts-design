import { format } from "echarts";
import type { Config } from "../types";

export const chartFontFamily = "Arial, PingFang SC, sans-serif";
export const plainValueLabel = ({ value }: Config) => String(value);

// CSS pixels. Geometry may grow much faster than type on expanded canvases.
export const chartTypeSizes = {
  tick:    { min: 11, base: 13, max: 15, weight: 400 },
  radar:   { min: 12, base: 13, max: 15, weight: 400 },
  title:   { min: 12, base: 14, max: 16, weight: 500 },
  legend:  { min: 12, base: 13, max: 15, weight: 400 },
  label:   { min: 10, base: 11, max: 14, weight: 400 },
  tooltip: { min: 12, base: 13, max: 15, weight: 400 },
  gauge:   { min: 24, base: 28, max: 36, weight: 600 },
} as const;

type Role = keyof typeof chartTypeSizes;
const items = (value: Config | Config[] | undefined): Config[] =>
  value == null ? [] : Array.isArray(value) ? value : [value];

// Apply to the working copy before measuring labels, legends and tick spacing.
export function fitTypography(option: Config, width: number, height: number) {
  const ratio = Math.min(width / 640, height / 304);
  const scale = 1 + 0.35 * (ratio - 1);
  function style(role: Role, original?: Config, floor = 0, ceiling = Infinity) {
    const { min, base, max, weight } = chartTypeSizes[role];
    const explicit = original?.fontSize;
    const size = Number.isFinite(explicit) ? explicit : Math.round(base * scale);
    return {
      ...original,
      fontWeight: original?.fontWeight ?? weight,
      fontSize: Math.max(min, floor, Math.min(max, ceiling, size)),
    };
  }

  // Use the smallest tick as the label ceiling and the largest as the
  // legend floor. This also handles different font overrides on dual axes.
  const axes = [...items(option.xAxis), ...items(option.yAxis)];
  const ticks: number[] = [];
  for (const axis of axes) {
    axis.axisLabel = style("tick", axis.axisLabel);
    ticks.push(axis.axisLabel.fontSize);
  }
  for (const radar of items(option.radar)) {
    radar.axisName = style("radar", radar.axisName);
    ticks.push(radar.axisName.fontSize);
  }
  const legendFloor = Math.max(0, ...ticks);
  let titleFloor = legendFloor;
  let labelCeiling = Math.min(...ticks);
  for (const legend of items(option.legend)) {
    legend.textStyle = style("legend", legend.textStyle, legendFloor);
    legend.pageTextStyle = style("legend", legend.pageTextStyle, legendFloor);
    titleFloor = Math.max(titleFloor, legend.textStyle.fontSize, legend.pageTextStyle.fontSize);
    labelCeiling = Math.min(labelCeiling, legend.textStyle.fontSize, legend.pageTextStyle.fontSize);
  }
  for (const axis of axes)
    axis.nameTextStyle = style("title", axis.nameTextStyle, titleFloor);
  const labelStyle = (original?: Config) => style("label", original, 0, labelCeiling);
  option.textStyle = labelStyle(option.textStyle);
  for (const tooltip of items(option.tooltip)) tooltip.textStyle = style("tooltip", tooltip.textStyle);
  for (const series of items(option.series)) {
    if (series.type === "gauge") {
      series.title = style("title", series.title);
      series.detail = style("gauge", series.detail);
    }
    series.label ??= {};
    fitLabels(series);
    for (const key of ["markLine", "markPoint", "markArea"])
      if (series[key]) fitLabels(series[key] = { ...series[key] });
  }
  function fitLabels(target: Config) {
    const insideCell = ["heatmap", "sunburst", "treemap"].includes(target.type);
    const textBorderWidth = insideCell ? target.label?.textBorderWidth ?? 0 : 2;
    function outlinedLabel(label: Config) {
      return { textBorderColor: "#fff", textBorderWidth, ...labelStyle(label) };
    }
    if (target.label) target.label = outlinedLabel(target.label);
    const data = target.data;
    if (!Array.isArray(data)) return;
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      if (!item?.label || typeof item.label !== "object") continue;
      if (target.data === data) target.data = data.slice();
      target.data[i] = { ...item, label: outlinedLabel(item.label) };
    }
  }
}

// Keep measurements local to one layout, using the resolved font of each element.
export function createTextMeasure(base: Config) {
  const widths = new Map<string, number>();
  return (text: unknown, style: Config) => {
    const font = [style.fontStyle ?? base.fontStyle ?? "normal", style.fontWeight ?? base.fontWeight ?? "normal",
      (style.fontSize ?? base.fontSize ?? 12) + "px", style.fontFamily ?? base.fontFamily ?? "sans-serif"].join(" ");
    const value = String(text ?? "");
    const key = font + "\n" + value;
    const cached = widths.get(key);
    if (cached != null) return cached;
    const width = format.getTextRect(value, font).width;
    widths.set(key, width);
    return width;
  };
}
export type MeasureText = ReturnType<typeof createTextMeasure>;

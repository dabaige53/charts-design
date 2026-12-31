// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presetValueTooltip } from "./presentation";
import type { ChartDefinition } from "./types";
import { plainValueLabel } from "./typography";
const definition: ChartDefinition = {
  code: "c02",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabel = (presentation.seriesLabels || ["数值"])[0];
    const tooltipLabel = (presentation.tooltipValueLabels || [seriesLabel])[0];
    const detailUnit = (presentation.units || [cfg.unit || ""])[0];
    const zoom = cfg.echarts?.dataZoom;
    return {
      ...tokens.commonOption,
      // Partial overrides historically address the inside control, then the slider.
      // Leave the automatic layout and explicit [] untouched.
      ...(zoom && {
        dataZoom: [zoom].flat().map((entry, i) => {
          if (i > 1 || entry?.xAxisIndex != null) return {};
          return { type: i ? "slider" : "inside", yAxisIndex: 0 };
        }),
      }),
      tooltip: presetValueTooltip(tokens.palette.rule, tooltipLabel, detailUnit),
      xAxis: {
        type: "value",
        splitNumber: 3,
        name: axisLabels.x || seriesLabel,
        nameLocation: "middle",
        nameGap: 24,
        nameTextStyle: tokens.axisTitleStyleX,
        axisLabel: { hideOverlap: true, formatter: (value: any) => `${value}` },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      yAxis: {
        type: "category",
        inverse: true,
        name: axisLabels.y || "类别",
        nameLocation: "start",
        nameTextStyle: tokens.axisTitleStyleY,
        data: d.categories,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "#94A3B8", width: 1.2 } },
        axisLabel: {
          color: "#0F172A",
          interval: "auto",
          width: 160,
          overflow: "truncate",
        },
      },
      series: [
        {
          name: seriesLabel,
          type: "bar",
          data: d.values,
          itemStyle: { color: tokens.palette.primary },
          label: {
            show: true,
            position: "right",
            distance: 6,
            formatter: plainValueLabel,
            color: tokens.palette.ink,
          },
        },
      ],
    };
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabel = (presentation.seriesLabels || ["数值"])[0];
    const unit = (presentation.units || [cfg.unit || ""])[0];
    return {
      headers: presentation.tableHeaders || [
        axisLabels.y || "类别",
        `${seriesLabel}${unit ? ` (${unit})` : ""}`,
      ],
      rows: d.categories.map((c: any, i: any) => [
        c,
        `${d.values[i]}${unit ? ` ${unit}` : ""}`,
      ]),
    };
  },
};
export default definition;

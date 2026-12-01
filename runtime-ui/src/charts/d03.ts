// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import * as echarts from "echarts";
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "d03",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabels = presentation.seriesLabels || [];
    const tooltipLabels = presentation.tooltipValueLabels || seriesLabels;
    const units = presentation.units || [];
    const labels = presentation.labels || [];
    const domains = presentation.domains || {};
    const option: Config = {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        backgroundColor: "rgba(255, 255, 255, 0.98)",
        borderColor: tokens.palette.rule,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText:
          "box-shadow: 0 4px 14px rgba(18, 59, 93, 0.08); border-radius: 6px;",
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">客座率水位: ${params[0].name}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">分布密度系数:</span><span class="font-mono font-bold text-primary">${params[0].value}</span></div>`,
      },
      xAxis: { type: "category", data: d.plfRange, axisTick: { show: false } },
      yAxis: {
        type: "value",
        max: 0.8,
        name: "概率密度",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value}" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "客座率分布拟合",
          type: "line",
          smooth: true,
          data: d.density,
          lineStyle: { color: tokens.palette.primary, width: 2.5 },
          itemStyle: { color: tokens.palette.primary },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: "rgba(18, 59, 93, 0.3)" },
              { offset: 1, color: "rgba(18, 59, 93, 0.02)" },
            ]),
          },
        },
      ],
    };
    return applyPresetPresentation(option, cfg, presentation, {
      axisLabels, seriesLabels, tooltipLabels, units, labels, domains,
    });
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabels = presentation.seriesLabels || [];
    const tooltipLabels = presentation.tooltipValueLabels || seriesLabels;
    const units = presentation.units || [];
    const labels = presentation.labels || [];
    const thresholds = presentation.thresholds || {};
    const totals = presentation.totals || {};
    const table = {
      headers: ["客座率区间", "概率密度拟合值", "特征判定"],
      rows: d.plfRange.map((r: any, i: any) => [
        r,
        d.density[i],
        i === d.density.indexOf(Math.max(...d.density))
          ? labels[0] || ""
          : labels[1] || "",
      ]),
    };
    const configuredHeaders = presentation.tableHeaders || [
      axisLabels.y || axisLabels.x,
      ...(tooltipLabels.length ? tooltipLabels : seriesLabels),
    ];
    table.headers = table.headers.map(
      (header: any, index: any) => configuredHeaders[index] || header,
    );
    table.rows = table.rows.map((row: any) =>
      row.map((value: any, index: any) => {
        if (!units[index - 1] || index === 0 || typeof value !== "string")
          return value;
        const numeric = value.match(/[+-]?(?:[0-9]+[.]?[0-9]*|[.][0-9]+)/);
        return numeric ? `${numeric[0]} ${units[index - 1]}`.trim() : value;
      }),
    );
    return table;
  },
};
export default definition;

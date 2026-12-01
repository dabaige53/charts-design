// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "r03",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabels = presentation.seriesLabels || [];
    const tooltipLabels = presentation.tooltipValueLabels || seriesLabels;
    const units = presentation.units || [];
    const labels = presentation.labels || [];
    const domains = presentation.domains || {};
    const option: Config = {
      tooltip: {
        position: "top",
        backgroundColor: "rgba(255, 255, 255, 0.98)",
        borderColor: tokens.palette.rule,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText:
          "box-shadow: 0 4px 14px rgba(18, 59, 93, 0.08); border-radius: 6px;",
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${d.dimensions[params.value[0]]} ✕ ${d.dimensions[params.value[1]]}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">${tooltipLabels[0]}:</span><span class="font-mono font-bold text-primary">${params.value[2].toFixed(2)}${units[0] || ""}</span></div>`,
      },
      grid: { top: 20, bottom: 38, left: 10, right: 18, containLabel: true },
      xAxis: {
        type: "category",
        data: d.dimensions,
        axisTick: { show: false },
      },
      yAxis: {
        type: "category",
        data: d.dimensions,
        axisTick: { show: false },
      },
      visualMap: {
        min: 0.3,
        max: 1.0,
        show: false,
        inRange: { color: ["#F0F5F9", "#8EA4B8", "#123B5D", "#0B2A42"] },
      },
      series: [
        {
          type: "heatmap",
          data: d.matrix,
          label: {
            show: true,
            formatter: (params: any) => params.value[2].toFixed(2),
            color: "#FFFFFF",
            fontSize: 10,
            fontWeight: 600,
          },
          itemStyle: { borderColor: "#FFFFFF", borderWidth: 2 },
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
      headers: ["行维度", "列维度", "数值"],
      rows: d.matrix.map((cell: any) => [
        d.dimensions[cell[1]],
        d.dimensions[cell[0]],
        cell[2],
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

// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "r02",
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
        backgroundColor: "rgba(255, 255, 255, 0.98)",
        borderColor: tokens.palette.rule,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText:
          "box-shadow: 0 4px 14px rgba(18, 59, 93, 0.08); border-radius: 6px;",
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${params.data[3]}</div><div class="space-y-0.5 text-xs">${params.data
            .slice(0, 3)
            .map(
              (value: any, index: any) =>
                `<div class="flex justify-between gap-4"><span class="text-ink-muted">${tooltipLabels[index]}:</span><span class="font-mono font-bold text-primary">${value}${units[index] || ""}</span></div>`,
            )
            .join(
              "",
            )}<div class="flex justify-between gap-4"><span class="text-ink-muted">${tooltipLabels[3]}:</span><span class="font-mono font-bold text-primary">${params.data[0] ? (params.data[1] / params.data[0]).toFixed(1) : "0.0"}${units[3] || ""}</span></div></div>`,
      },
      xAxis: {
        type: "value",
        min: 0,
        max: 4.5,
        name: "获客成本 CAC (万元)",
        nameLocation: "middle",
        nameGap: 24,
        nameTextStyle: tokens.axisTitleStyleX,
        axisLabel: { formatter: "¥{value}万" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 35,
        name: "生命周期价值 LTV (万元)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "¥{value}万" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          type: "scatter",
          data: d.clusters,
          symbolSize: (val: any) => Math.sqrt(val[2]) * 4 + 8,
          itemStyle: {
            color: tokens.palette.primary,
            borderColor: "#FFF",
            borderWidth: 2,
          },
          label: {
            show: true,
            position: "top",
            formatter: (params: any) => params.data[3],
            color: tokens.palette.ink,
            fontSize: 10,
            fontWeight: 600,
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
      headers: [
        "客群分类",
        "获客成本 CAC (万元)",
        "生命周期价值 LTV (万元)",
        "LTV/CAC 倍数",
        "规模人数 (万人)",
      ],
      rows: d.clusters.map((c: any) => [
        c[3],
        c[0],
        c[1],
        c[0] ? `${(c[1] / c[0]).toFixed(1)}x` : "0.0x",
        c[2],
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

// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "c05",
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
          `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">NPS 满意度得分:</span><span class="font-mono font-bold text-primary">${params[0].value} 分</span></div>`,
      },
      grid: { top: 38, bottom: 38, left: 10, right: 25, containLabel: true },
      xAxis: {
        type: "value",
        min: 60,
        max: 100,
        name: "满意度 (分)",
        nameLocation: "middle",
        nameGap: 24,
        nameTextStyle: tokens.axisTitleStyleX,
        axisLabel: { formatter: "{value}分" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      yAxis: {
        type: "category",
        inverse: true,
        name: "服务触点",
        nameLocation: "start",
        nameTextStyle: tokens.axisTitleStyleY,
        data: d.categories,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "#94A3B8", width: 1.2 } },
        axisLabel: { color: "#0F172A", fontSize: 12, fontWeight: 700 },
      },
      series: [
        {
          name: "满意度基准杆",
          type: "bar",
          barWidth: 3,
          data: d.scores,
          itemStyle: { color: tokens.palette.primarySoft },
          z: 1,
        },
        {
          name: "NPS 满意度得分",
          type: "scatter",
          symbolSize: 14,
          data: d.scores,
          itemStyle: {
            color: tokens.palette.primary,
            borderColor: "#FFF",
            borderWidth: 2,
          },
          label: {
            show: true,
            position: "right",
            distance: 6,
            formatter: "{c}分",
            color: tokens.palette.ink,
            fontSize: 10,
            fontWeight: 600,
          },
          z: 2,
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
      headers: ["服务环节触点", "NPS 满意度得分", "服务评级"],
      rows: d.categories.map((c: any, i: any) => [
        c,
        `${d.scores[i]} 分`,
        d.scores[i] >= (thresholds.high ?? Infinity)
          ? labels[0] || ""
          : d.scores[i] >= (thresholds.medium ?? Infinity)
            ? labels[1] || ""
            : labels[2] || "",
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

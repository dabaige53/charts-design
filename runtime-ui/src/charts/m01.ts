// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "m01",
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
          `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">战略达成进度:</span><span class="font-mono font-bold ${params[0].value >= 100 ? "text-positive" : "text-negative"}">${params[0].value}%</span></div>`,
      },
      grid: { top: 38, bottom: 38, left: 10, right: 25, containLabel: true },
      xAxis: {
        type: "value",
        max: 130,
        name: "达成率 (%)",
        nameLocation: "middle",
        nameGap: 24,
        nameTextStyle: tokens.axisTitleStyleX,
        axisLabel: { formatter: "{value}%" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      yAxis: {
        type: "category",
        inverse: true,
        name: "考核指标",
        nameLocation: "start",
        nameTextStyle: tokens.axisTitleStyleY,
        data: d.metrics,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "#94A3B8", width: 1.2 } },
        axisLabel: { color: "#0F172A", fontSize: 12, fontWeight: 700 },
      },
      series: [
        {
          name: "实际完成达成率",
          type: "bar",
          barWidth: 18,
          data: d.actual,
          itemStyle: { color: tokens.palette.primary },
          label: {
            show: true,
            position: "right",
            distance: 6,
            formatter: "{c}%",
            color: tokens.palette.ink,
            fontSize: 10,
            fontWeight: 600,
          },
          markLine: {
            symbol: "none",
            lineStyle: { type: "dashed", color: tokens.palette.ink, width: 2 },
            data: [
              {
                xAxis: 100,
                label: {
                  formatter: "100% 目标线",
                  position: "start",
                  color: tokens.palette.ink,
                  fontSize: 10,
                  fontWeight: 600,
                  padding: [2, 6],
                  backgroundColor: "#FFFFFF",
                  borderColor: tokens.palette.ink,
                  borderWidth: 1,
                  borderRadius: 4,
                },
              },
            ],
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
      headers: ["战略考核指标", "实际达成率 (%)", "考核基准线", "达标状态"],
      rows: d.metrics.map((m: any, i: any) => [
        m,
        `${d.actual[i]}%`,
        `${thresholds.target ?? d.target}${units[0] || ""}`,
        d.actual[i] >= (thresholds.target ?? d.target)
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

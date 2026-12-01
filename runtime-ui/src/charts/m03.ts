// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "m03",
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
        formatter: (params: any) => {
          const val = params[0].value;
          return `<div class="font-bold text-primary-strong mb-1">${params[0].name} 地面保障</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">费用超支率:</span><span class="font-mono font-bold ${val > 5.0 ? "text-positive" : "text-negative"}">${val}% ${val > 5.0 ? "(超红线)" : "(合规)"}</span></div>`;
        },
      },
      xAxis: { type: "category", data: d.airports, axisTick: { show: false } },
      yAxis: {
        type: "value",
        max: 10.0,
        name: "超支率 (%)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value}%" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "地面费用超支率",
          type: "bar",
          barMaxWidth: 36,
          barMinWidth: 6,
          data: d.overage.map((v: any) => ({
            value: v,
            itemStyle: {
              color:
                v > (presentation.thresholds?.warning ?? Infinity)
                  ? tokens.palette.positive
                  : tokens.palette.primary,
            },
          })),
          label: {
            show: true,
            position: "top",
            distance: 6,
            formatter: "{c}%",
            color: tokens.palette.ink,
            fontSize: 10,
            fontWeight: 600,
          },
          markLine: {
            symbol: "none",
            lineStyle: {
              type: "dashed",
              color: tokens.palette.positive,
              width: 1.5,
            },
            data: [
              {
                yAxis: 5.0,
                label: {
                  formatter: "  5% 预警红线",
                  position: "insideStartTop",
                  color: tokens.palette.positive,
                  fontSize: 10,
                  fontWeight: 600,
                  padding: [2, 6],
                  backgroundColor: "#FFFFFF",
                  borderColor: tokens.palette.positive,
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
      headers: ["机场港口", "超支率 (%)", "5% 红线状态"],
      rows: d.airports.map((a: any, i: any) => [
        a,
        `${d.overage[i]}%`,
        d.overage[i] > (thresholds.warning ?? Infinity)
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

// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "c03",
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
          let res = `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div>`;
          res += `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">预算配额:</span><span class="font-mono font-bold text-ink-muted">¥${params[0].value} 亿</span></div>`;
          res += `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">实际创收:</span><span class="font-mono font-bold text-primary">¥${params[1].value} 亿</span></div>`;
          const rate = ((params[1].value / params[0].value) * 100).toFixed(1);
          res += `<div class="flex items-center justify-between gap-4 py-0.5 border-t border-slate-100 mt-1 pt-1"><span class="text-ink-muted">达成率:</span><span class="font-mono font-bold text-positive">${rate}%</span></div>`;
          return res;
        },
      },
      legend: {
        top: 0,
        right: 12,
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 14,
        data: ["预算配额", "实际创收"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      xAxis: { type: "category", data: d.clusters, axisTick: { show: false } },
      yAxis: {
        type: "value",
        max: 6.5,
        name: "客运规模 (亿元)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value} 亿" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "预算配额",
          type: "bar",
          barWidth: 16,
          data: d.budget,
          itemStyle: { color: tokens.palette.primarySoft },
        },
        {
          name: "实际创收",
          type: "bar",
          barWidth: 16,
          data: d.actual,
          itemStyle: { color: tokens.palette.primary },
          label: {
            show: true,
            position: "top",
            distance: 6,
            formatter: "¥{c}亿",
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
        "航线集群",
        "预算配额 (亿元)",
        "实际创收 (亿元)",
        "超额收益 (亿元)",
        "达成率",
      ],
      rows: d.clusters.map((c: any, i: any) => [
        c,
        d.budget[i],
        d.actual[i],
        d.actual[i] - d.budget[i],
        d.budget[i]
          ? `${((d.actual[i] / d.budget[i]) * 100).toFixed(1)}%`
          : "0.0%",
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

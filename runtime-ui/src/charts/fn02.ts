// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "fn02",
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
          let res = `<div class="font-bold text-primary-strong mb-1">${params[0].name} 财务收支</div>`;
          res += `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">客运总收入:</span><span class="font-mono font-bold text-primary">¥${params[0].value} 亿元</span></div>`;
          res += `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">运营总成本:</span><span class="font-mono font-bold text-ink-muted">¥${params[1].value} 亿元</span></div>`;
          const profit = (params[0].value - params[1].value).toFixed(1);
          res += `<div class="flex items-center justify-between gap-4 py-0.5 border-t border-slate-100 mt-1 pt-1"><span class="text-ink-muted">净利润剪刀差:</span><span class="font-mono font-bold ${Number(profit) >= 0 ? "text-positive" : "text-negative"}">${Number(profit) >= 0 ? "+" : ""}¥${profit} 亿</span></div>`;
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
        data: ["客运总收入", "运营总成本"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      xAxis: { type: "category", data: d.quarters, axisTick: { show: false } },
      yAxis: {
        type: "value",
        max: 2.8,
        name: "金额 (亿元)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value} 亿" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "客运总收入",
          type: "line",
          data: d.revenue,
          lineStyle: { color: tokens.palette.primary, width: 2.5 },
          itemStyle: {
            color: tokens.palette.primary,
            borderColor: "#FFF",
            borderWidth: 2,
          },
          label: {
            show: true,
            position: "top",
            formatter: "¥{c}亿",
            color: tokens.palette.ink,
            fontSize: 10,
            fontWeight: 600,
          },
        },
        {
          name: "运营总成本",
          type: "line",
          data: d.cost,
          lineStyle: {
            color: tokens.palette.inkSubtle,
            width: 2,
            type: "dashed",
          },
          itemStyle: { color: tokens.palette.inkSubtle },
          label: {
            show: true,
            position: "bottom",
            formatter: "¥{c}亿",
            color: tokens.palette.inkMuted,
            fontSize: 10,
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
        "季度",
        "客运总收入 (亿元)",
        "运营总成本 (亿元)",
        "当季净利润 (亿元)",
      ],
      rows: d.quarters.map((q: any, i: any) => [
        q,
        `¥${d.revenue[i]} 亿`,
        `¥${d.cost[i]} 亿`,
        `${d.revenue[i] >= d.cost[i] ? "+" : ""}¥${(d.revenue[i] - d.cost[i]).toFixed(1)} 亿`,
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

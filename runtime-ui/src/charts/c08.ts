// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "c08",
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
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: "rgba(255, 255, 255, 0.98)",
        borderColor: tokens.palette.rule,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText:
          "box-shadow: 0 4px 14px rgba(18, 59, 93, 0.08); border-radius: 6px;",
        formatter: (params: any) => {
          let res = `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div>`;
          params.forEach((p: any) => {
            res += `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">${p.seriesName}:</span><span class="font-mono font-bold text-primary">¥${Math.abs(p.value)} 亿元</span></div>`;
          });
          return res;
        },
      },
      legend: {
        top: 0,
        left: "center",
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 20,
        data: ["国内航线", "国际及地区航线"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      grid: [
        { top: 40, bottom: 38, left: 15, width: "42%", containLabel: true },
        { top: 40, bottom: 38, right: 15, width: "42%", containLabel: true },
      ],
      xAxis: [
        {
          gridIndex: 0,
          type: "value",
          inverse: true,
          max: 6.0,
          axisLabel: { formatter: "¥{value}亿" },
          splitLine: { lineStyle: { color: tokens.palette.gridline } },
        },
        {
          gridIndex: 1,
          type: "value",
          max: 3.0,
          axisLabel: { formatter: "¥{value}亿" },
          splitLine: { lineStyle: { color: tokens.palette.gridline } },
        },
      ],
      yAxis: [
        {
          gridIndex: 0,
          type: "category",
          position: "right",
          data: d.categories,
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: { show: true, color: "#0F172A", fontWeight: 700 },
        },
        {
          gridIndex: 1,
          type: "category",
          position: "left",
          data: d.categories,
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: { show: false },
        },
      ],
      series: [
        {
          name: "国内航线",
          type: "bar",
          xAxisIndex: 0,
          yAxisIndex: 0,
          barMaxWidth: 26,
          barMinWidth: 4,
          data: d.domestic,
          itemStyle: { color: tokens.palette.primary },
          label: {
            show: true,
            position: "insideLeft",
            formatter: "¥{c}亿",
            color: "#FFF",
            fontSize: 10,
            fontWeight: 600,
          },
        },
        {
          name: "国际及地区航线",
          type: "bar",
          xAxisIndex: 1,
          yAxisIndex: 1,
          barMaxWidth: 26,
          barMinWidth: 4,
          data: d.intl,
          itemStyle: { color: tokens.palette.inkMuted },
          label: {
            show: true,
            position: "insideRight",
            formatter: "¥{c}亿",
            color: "#FFF",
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
        "基地枢纽",
        "国内航线营收 (亿元)",
        "国际航线营收 (亿元)",
        "国际化占比",
      ],
      rows: d.categories.map((c: any, i: any) => [
        c,
        d.domestic[i],
        d.intl[i],
        d.domestic[i] + d.intl[i]
          ? `${((d.intl[i] / (d.domestic[i] + d.intl[i])) * 100).toFixed(1)}%`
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

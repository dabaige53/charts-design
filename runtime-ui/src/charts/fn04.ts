// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "fn04",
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
      },
      legend: {
        top: 0,
        right: 12,
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 12,
        data: ["华东基地", "华南基地", "北方基地", "西南基地"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      xAxis: { type: "category", data: d.nodes, axisTick: { show: false } },
      yAxis: {
        type: "value",
        min: 80,
        max: 240,
        name: "增长指数 (Base=100)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value}" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "华东基地",
          type: "line",
          data: d.east,
          lineStyle: { color: tokens.palette.primary, width: 2.5 },
          itemStyle: { color: tokens.palette.primary },
        },
        {
          name: "华南基地",
          type: "line",
          data: d.south,
          lineStyle: { color: tokens.palette.tertiary, width: 2 },
          itemStyle: { color: tokens.palette.tertiary },
        },
        {
          name: "北方基地",
          type: "line",
          data: d.north,
          lineStyle: { color: tokens.palette.inkMuted, width: 1.8 },
          itemStyle: { color: tokens.palette.inkMuted },
        },
        {
          name: "西南基地",
          type: "line",
          data: d.west,
          lineStyle: {
            color: tokens.palette.inkSubtle,
            width: 1.5,
            type: "dashed",
          },
          itemStyle: { color: tokens.palette.inkSubtle },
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
        "报告周期",
        "华东 (虹桥/浦东)",
        "华南 (白云/宝安)",
        "北方 (大兴/首都)",
        "西南 (天府/双流)",
      ],
      rows: d.nodes.map((n: any, i: any) => [
        n,
        `${d.east[i]} 指数`,
        `${d.south[i]} 指数`,
        `${d.north[i]} 指数`,
        `${d.west[i]} 指数`,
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

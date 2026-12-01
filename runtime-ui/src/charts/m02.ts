// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "m02",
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
        data: ["乐观情景", "基准预测", "悲观情景"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      xAxis: { type: "category", data: d.quarters, axisTick: { show: false } },
      yAxis: {
        type: "value",
        min: 6.0,
        max: 17.0,
        name: "客运营收 (亿元)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value} 亿" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "乐观情景",
          type: "line",
          data: d.optimistic,
          lineStyle: {
            color: tokens.palette.positive,
            width: 2,
            type: "dashed",
          },
          itemStyle: { color: tokens.palette.positive },
        },
        {
          name: "基准预测",
          type: "line",
          data: d.baseline,
          lineStyle: { color: tokens.palette.primary, width: 2.5 },
          itemStyle: {
            color: tokens.palette.primary,
            borderColor: "#FFF",
            borderWidth: 2,
          },
        },
        {
          name: "悲观情景",
          type: "line",
          data: d.pessimistic,
          lineStyle: {
            color: tokens.palette.negative,
            width: 2,
            type: "dashed",
          },
          itemStyle: { color: tokens.palette.negative },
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
        "预测周期",
        "悲观情景 (亿元)",
        "基准预测 (亿元)",
        "乐观情景 (亿元)",
      ],
      rows: d.quarters.map((q: any, i: any) => [
        q,
        `¥${d.pessimistic[i]} 亿`,
        `¥${d.baseline[i]} 亿`,
        `¥${d.optimistic[i]} 亿`,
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

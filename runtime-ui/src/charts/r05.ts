// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "r05",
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
        itemGap: 14,
        data: ["当期实测效能", "行业基准参考"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      radar: {
        indicator: d.indicators,
        shape: "polygon",
        radius: "65%",
        center: ["50%", "55%"],
        axisName: { color: tokens.palette.ink, fontSize: 10, fontWeight: 600 },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
        splitArea: { show: true, areaStyle: { color: ["#F8FAFC", "#FFFFFF"] } },
      },
      series: [
        {
          type: "radar",
          data: [
            {
              value: d.seriesData[0].value,
              name: d.seriesData[0].name,
              itemStyle: { color: tokens.palette.primary },
              areaStyle: { color: "rgba(18, 59, 93, 0.25)" },
            },
            {
              value: d.seriesData[1].value,
              name: d.seriesData[1].name,
              itemStyle: { color: tokens.palette.inkSubtle },
              lineStyle: { type: "dashed" },
            },
          ],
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
      headers: ["评估维度", "当期实测得分", "行业基准参考", "能力偏离"],
      rows: d.indicators.map((ind: any, i: any) => [
        ind.name,
        `${d.seriesData[0].value[i]} 分`,
        `${d.seriesData[1].value[i]} 分`,
        `+${d.seriesData[0].value[i] - d.seriesData[1].value[i]} 分`,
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

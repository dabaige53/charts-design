// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import {
  applyPresetPresentation,
  applyPresetTablePresentation,
  presetTooltipStyle,
  readPresetOptionPresentation,
  readPresetTablePresentation,
} from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "t02",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const settings = readPresetOptionPresentation(cfg);
    const option: Config = {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        ...presetTooltipStyle(tokens.palette.rule),
      },
      legend: {
        top: 0,
        right: 12,
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 14,
        data: ["历史实测运力", "未来预测走廊"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      xAxis: { type: "category", data: d.quarters, axisTick: { show: false } },
      yAxis: {
        type: "value",
        min: 30,
        max: 75,
        name: "ASK 运力 (亿座公里)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value}" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "历史实测运力",
          type: "line",
          data: d.actual,
          lineStyle: { color: tokens.palette.primary, width: 2.5 },
          itemStyle: {
            color: tokens.palette.primary,
            borderColor: "#FFF",
            borderWidth: 2,
          },
        },
        {
          name: "未来预测走廊",
          type: "line",
          data: d.forecast,
          lineStyle: {
            color: tokens.palette.tertiary,
            width: 2.5,
            type: "dashed",
          },
          itemStyle: {
            color: tokens.palette.tertiary,
            borderColor: "#FFF",
            borderWidth: 2,
          },
        },
      ],
    };
    return applyPresetPresentation(option, cfg, settings);
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const settings = readPresetTablePresentation(cfg);
    const { labels, thresholds } = settings;
    const table = {
      headers: ["季度", "可用座公里 ASK (亿座公里)", "性质"],
      rows: d.quarters.map((q: any, i: any) => [
        q,
        `${d.actual[i] || d.forecast[i]} 亿座公里`,
        i < (thresholds.forecastStartIndex ?? d.quarters.length)
          ? labels[0] || ""
          : labels[1] || "",
      ]),
    };
    return applyPresetTablePresentation(table, settings);
  },
};
export default definition;

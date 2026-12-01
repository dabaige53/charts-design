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
  code: "d02",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const settings = readPresetOptionPresentation(cfg);
    const { tooltipLabels, units } = settings;
    const option: Config = {
      ...tokens.commonOption,
      tooltip: {
        trigger: "item",
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) => {
          const v = params.value;
          return `<div class="font-bold text-primary-strong mb-1">${params.name}</div><div class="space-y-0.5 text-xs">${[5, 4, 3, 2, 1].map((valueIndex: any, index: any) => `<div class="flex justify-between gap-4"><span class="text-ink-muted">${tooltipLabels[4 - index]}:</span><span class="font-mono font-bold text-primary">${v[valueIndex]}${units[4 - index] || ""}</span></div>`).join("")}</div>`;
        },
      },
      xAxis: {
        type: "category",
        data: d.categories,
        axisTick: { show: false },
      },
      yAxis: {
        type: "value",
        min: 200,
        max: 1000,
        name: "单座收益 (元)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "¥{value}" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "票价收益箱体",
          type: "boxplot",
          data: d.boxData,
          itemStyle: {
            color: tokens.palette.primarySoft,
            borderColor: tokens.palette.primary,
            borderWidth: 1.5,
          },
        },
      ],
    };
    return applyPresetPresentation(option, cfg, settings);
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const settings = readPresetTablePresentation(cfg);
    const table = {
      headers: ["基地枢纽", "最低单座 (元)", "中位数 (元)", "最高单座 (元)"],
      rows: d.categories.map((c: any, i: any) => [
        c,
        `¥${d.boxData[i][0]}`,
        `¥${d.boxData[i][2]}`,
        `¥${d.boxData[i][4]}`,
      ]),
    };
    return applyPresetTablePresentation(table, settings);
  },
};
export default definition;

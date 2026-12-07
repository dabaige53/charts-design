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
  code: "t03",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const settings = readPresetOptionPresentation(cfg);
    const option: Config = {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">积分兑换单价:</span><span class="font-mono font-bold text-primary">¥${params[0].value} / 航段</span></div>`,
      },
      xAxis: { type: "category", data: d.segments, axisTick: { show: false } },
      yAxis: {
        type: "value",
        min: 0.15,
        max: 0.5,
        name: "积分兑换单价 (元/段)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "¥{value}" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "阶梯回馈率",
          type: "line",
          step: "start",
          data: d.rates,
          lineStyle: { color: tokens.palette.primary, width: 2.5 },
          itemStyle: {
            color: tokens.palette.primary,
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
    const table = {
      headers: ["定级航段阶梯", "会员等级", "单航段积分兑换率"],
      rows: d.segments.map((s: any, i: any) => [
        String(s).split(" ")[0],
        (String(s).split(" ")[1] || "").replace(/[()]/g, ""),
        `¥${d.rates[i]} / 段`,
      ]),
    };
    return applyPresetTablePresentation(table, settings);
  },
};
export default definition;

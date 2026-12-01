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
  code: "d04",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const settings = readPresetOptionPresentation(cfg);
    const { tooltipLabels, units } = settings;
    const option: Config = {
      tooltip: {
        position: "top",
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${d.days[params.value[1]]} · ${d.hours[params.value[0]]}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">${tooltipLabels[0]}:</span><span class="font-mono font-bold text-primary">${params.value[2]}${units[0] || ""}</span></div>`,
      },
      grid: { top: 20, bottom: 38, left: 10, right: 18, containLabel: true },
      xAxis: { type: "category", data: d.hours, axisTick: { show: false } },
      yAxis: { type: "category", data: d.days, axisTick: { show: false } },
      visualMap: {
        min: 0,
        max: 100,
        show: false,
        inRange: { color: ["#F0F5F9", "#8EA4B8", "#123B5D", "#0B2A42"] },
      },
      series: [
        {
          type: "heatmap",
          data: d.data,
          label: {
            show: true,
            formatter: (params: any) => params.value[2],
            color: "#FFFFFF",
            fontSize: 10,
            fontWeight: 600,
          },
          itemStyle: { borderColor: "#FFFFFF", borderWidth: 2 },
        },
      ],
    };
    return applyPresetPresentation(option, cfg, settings);
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const settings = readPresetTablePresentation(cfg);
    const table = {
      headers: ["纵向维度", "横向维度", "数值"],
      rows: d.data.map((cell: any) => [
        d.days[cell[1]],
        d.hours[cell[0]],
        cell[2],
      ]),
    };
    return applyPresetTablePresentation(table, settings);
  },
};
export default definition;

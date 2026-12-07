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
  code: "r02",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const settings = readPresetOptionPresentation(cfg);
    const { tooltipLabels, units } = settings;
    const option: Config = {
      ...tokens.commonOption,
      tooltip: {
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) => {
          const row = Array.isArray(params.data) ? params.data : params.value;
          return `<div class="font-bold text-primary-strong mb-1">${row[3]}</div><div class="space-y-0.5 text-xs">${row
            .slice(0, 3)
            .map(
              (value: any, index: any) =>
                `<div class="flex justify-between gap-4"><span class="text-ink-muted">${tooltipLabels[index]}:</span><span class="font-mono font-bold text-primary">${value}${units[index] || ""}</span></div>`,
            )
            .join(
              "",
            )}<div class="flex justify-between gap-4"><span class="text-ink-muted">${tooltipLabels[3]}:</span><span class="font-mono font-bold text-primary">${row[0] ? (row[1] / row[0]).toFixed(1) : "0.0"}${units[3] || ""}</span></div></div>`;
        },
      },
      xAxis: {
        type: "value",
        min: 0,
        max: 4.5,
        name: "获客成本 CAC (万元)",
        nameLocation: "middle",
        nameGap: 24,
        nameTextStyle: tokens.axisTitleStyleX,
        axisLabel: { formatter: "¥{value}万" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 35,
        name: "生命周期价值 LTV (万元)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "¥{value}万" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          type: "scatter",
          data: d.clusters,
          symbolSize: (val: any) => Math.sqrt(val[2]) * 4 + 8,
          itemStyle: {
            color: tokens.palette.primary,
            borderColor: "#FFF",
            borderWidth: 2,
          },
          label: {
            show: true,
            position: "top",
            formatter: (params: any) =>
              (Array.isArray(params.data) ? params.data : params.value)[3],
            color: tokens.palette.ink,
            fontSize: 10,
            fontWeight: 600,
          },
        },
      ],
    };
    return applyPresetPresentation(option, cfg, settings);
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const settings = readPresetTablePresentation(cfg);
    const table = {
      headers: [
        "客群分类",
        "获客成本 CAC (万元)",
        "生命周期价值 LTV (万元)",
        "LTV/CAC 倍数",
        "规模人数 (万人)",
      ],
      rows: d.clusters.map((c: any) => [
        c[3],
        c[0],
        c[1],
        c[0] ? `${(c[1] / c[0]).toFixed(1)}x` : "0.0x",
        c[2],
      ]),
    };
    return applyPresetTablePresentation(table, settings);
  },
};
export default definition;

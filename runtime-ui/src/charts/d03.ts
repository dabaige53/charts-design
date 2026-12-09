// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import * as echarts from "echarts";
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "d03",
  optionBuilder: (d, gran, tokens) => {
    return {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">客座率水位: ${params[0].name}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">分布密度系数:</span><span class="font-mono font-bold text-primary">${params[0].value}</span></div>`,
      },
      xAxis: { type: "category", data: d.plfRange, axisTick: { show: false } },
      yAxis: {
        type: "value",
        max: 0.8,
        name: "概率密度",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value}" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "客座率分布拟合",
          type: "line",
          smooth: true,
          data: d.density,
          lineStyle: { color: tokens.palette.primary, width: 2.5 },
          itemStyle: { color: tokens.palette.primary },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: "rgba(18, 59, 93, 0.3)" },
              { offset: 1, color: "rgba(18, 59, 93, 0.02)" },
            ]),
          },
        },
      ],
    };
  },
  tableDataExtractor: (d, gran, settings) => {
    const { labels } = settings;
    return {
      headers: ["客座率区间", "概率密度拟合值", "特征判定"],
      rows: d.plfRange.map((r: any, i: any) => [
        r,
        d.density[i],
        d.density.length && i === d.density.indexOf(Math.max(...d.density))
          ? labels[0] || ""
          : labels[1] || "",
      ]),
    };
  },
});

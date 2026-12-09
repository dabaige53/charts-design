// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "d01",
  optionBuilder: (d, gran, tokens) => {
    return {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${params[0].name} 票价区间</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">购票频数:</span><span class="font-mono font-bold text-primary">${params[0].value} 万张</span></div>`,
      },
      xAxis: { type: "category", data: d.brackets, axisTick: { show: false } },
      yAxis: {
        type: "value",
        max: 600,
        name: "出票量 (万张)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value}万" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "出票频数",
          type: "bar",
          barWidth: 26,
          data: d.counts,
          itemStyle: { color: tokens.palette.primary },
          label: {
            show: true,
            position: "top",
            distance: 6,
            formatter: "{c}万",
            color: tokens.palette.ink,
            fontSize: 10,
            fontWeight: 600,
          },
        },
      ],
    };
  },
  tableDataExtractor: (d, gran) => {
    return {
      headers: ["票价区间", "出票量 (万张)", "出票占比"],
      rows: d.brackets.map((b: any, i: any) => {
        const total = d.counts.reduce((sum: any, value: any) => sum + value, 0);
        return [
          b,
          d.counts[i],
          total ? `${((d.counts[i] / total) * 100).toFixed(1)}%` : "0.0%",
        ];
      }),
    };
  },
});

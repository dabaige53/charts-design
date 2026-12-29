import { lineTone } from "./palettes";
// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "k04",
  optionBuilder: (d, gran, tokens) => {
    const lineColor = lineTone(tokens.palette.attention);
    return {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div><div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">延误频次:</span><span class="font-mono font-bold text-primary">${params[0].value} 架次</span></div><div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">累计贡献率:</span><span class="font-mono font-bold" style="color:${lineColor}">${params[1].value}%</span></div>`,
      },
      legend: {
        top: 0,
        left: "center",
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 20,
        data: ["延误架次", "累计占比曲线"],
        textStyle: { color: tokens.palette.inkMuted },
      },
      xAxis: { type: "category", data: d.causes },
      yAxis: [
        {
          type: "value",
          max: 600,
          name: "延误架次",
          nameLocation: "end",
          nameTextStyle: tokens.axisTitleStyleY,
          axisLabel: { formatter: "{value}" },
          splitLine: { lineStyle: { color: tokens.palette.gridline } },
        },
        {
          type: "value",
          min: 0,
          max: 115,
          name: "累计 (%)",
          nameLocation: "end",
          nameTextStyle: {
            color: tokens.palette.inkSubtle,
            align: "right",
            padding: [0, 0, 6, 0],
          },
          axisLabel: { formatter: "{value}%" },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: "延误架次",
          type: "bar",
          data: d.counts,
          itemStyle: { color: tokens.palette.primary },
        },
        {
          name: "累计占比曲线",
          type: "line",
          yAxisIndex: 1,
          data: d.cumPercent,
          lineStyle: { color: lineColor, width: 2.5 },
          itemStyle: {
            color: lineColor,
            borderColor: "#FFF",
            borderWidth: 2,
          },
          label: {
            position: "top",
            formatter: "{c}%",
            color: lineColor,
          },
          markLine: {
            symbol: "none",
            lineStyle: {
              type: "dashed",
              color: lineColor,
              width: 1.5,
            },
            data: [
              {
                yAxis: 80,
                label: {
                  formatter: "  80% 核心诱因界线",
                  position: "insideStartTop",
                  color: tokens.palette.ink,
                  padding: [2, 6],
                  backgroundColor: "#FFFFFF",
                  borderColor: lineColor,
                  borderWidth: 1,
                  borderRadius: 4,
                },
              },
            ],
          },
        },
      ],
    };
  },
  tableDataExtractor: (d, gran, settings) => {
    const { labels, thresholds } = settings;
    return {
      headers: [
        "延误主因分类",
        "发生频次 (架次)",
        "累计占比 (%)",
        "帕累托判定",
      ],
      rows: d.causes.map((c: any, i: any) => [
        c,
        `${d.counts[i]} 架次`,
        `${d.cumPercent[i]}%`,
        d.cumPercent[i] <= (thresholds.primaryShare ?? -Infinity)
          ? labels[0] || ""
          : labels[1] || "",
      ]),
    };
  },
});

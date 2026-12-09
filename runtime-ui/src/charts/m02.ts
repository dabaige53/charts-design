// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "m02",
  optionBuilder: (d, gran, tokens) => {
    return {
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
  },
  tableDataExtractor: (d, gran) => {
    return {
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
  },
});
